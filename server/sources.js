import { createMCPClient } from '@ai-sdk/mcp';
import { dynamicTool, jsonSchema } from 'ai';
import { createGuardicore } from './guardicore.js';
import { createQualysDb, logError } from './qualys-db.js';

const { MCP_URL, FALCON_MCP_URL, GUARDICORE_URL, GUARDICORE_USERNAME, GUARDICORE_PASSWORD } = process.env;
const { QUALYS_DB_HOST, QUALYS_DB_PORT, QUALYS_DB_NAME, QUALYS_DB_USER, QUALYS_DB_PASSWORD, QUALYS_DB_CA, COOKIE_SECURE } = process.env;

const CONNECT_MS = 10_000;
const TOOL_MS = 120_000;
// In characters. The models take 262k tokens in total, about 3 characters each.
const MAX_RESULT = 150_000;
const MAX_QUESTION = 450_000;
// Per question: the model can ask for any number at once, and the sources' quotas are shared.
const MAX_CALLS = 40;

// Para ligar outra ferramenta, basta uma entrada aqui. Sem URL, a fonte fica desligada.
// `usage` é a instrução de uso que o modelo recebe quando a fonte está no ar.
export const sources = [
  { id: 'qualys', name: 'Qualys', url: MCP_URL },
  {
    id: 'qualys_db',
    name: 'Banco do Qualys',
    url: QUALYS_DB_PASSWORD && QUALYS_DB_HOST,
    open: createQualysDb({
      host: QUALYS_DB_HOST, port: QUALYS_DB_PORT, database: QUALYS_DB_NAME, user: QUALYS_DB_USER, password: QUALYS_DB_PASSWORD,
      ca: QUALYS_DB_CA,
      // With HTTPS on, the chat is open to the network: an administrator role is then refused, not only reported.
      strict: COOKIE_SECURE === '1',
    }).open,
  },
  {
    id: 'falcon',
    name: 'CrowdStrike Falcon',
    url: FALCON_MCP_URL,
    guides: true,
    readOnly: true,
    usage: `Use para saber se um servidor ou estação tem o sensor do CrowdStrike, a versão, o último contato e as políticas aplicadas.
Procure com falcon_search_hosts, filtrando por hostname; para vários de uma vez, use hostname:['SRV1','SRV2'].
A chave de acesso pode liberar só parte do Falcon. Se não houver ferramenta de detecções, vulnerabilidades ou inteligência, diga que a chave não tem essa permissão, e não que o CrowdStrike está desconectado.`,
  },
  {
    id: 'guardicore',
    name: 'Akamai Guardicore',
    url: GUARDICORE_USERNAME && GUARDICORE_PASSWORD && GUARDICORE_URL,
    // Not MCP: Akamai's hosted server needs an approved account, so this talks to the console API.
    open: createGuardicore({ url: GUARDICORE_URL, username: GUARDICORE_USERNAME, password: GUARDICORE_PASSWORD }).open,
    usage: `Use para saber se um servidor tem agente (guardicore_search_agents), quais labels e IPs ele tem (guardicore_search_assets), que regras de segmentação existem (guardicore_search_rules) e que conexões ele recebe ou faz (guardicore_search_connections, com o id do ativo).
Procure pelo nome curto do servidor, sem o domínio, ou pelo IP.`,
  },
].filter((s) => s.url);

async function listTools(client) {
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools({ params: cursor ? { cursor } : undefined, options: { timeout: CONNECT_MS } });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

// Only what the server itself declares as read-only. A tool that says nothing counts as one that writes.
function onlyReadOnly(definitions) {
  const kept = definitions.filter((d) => d.annotations?.readOnlyHint === true);
  if (!kept.length) throw Object.assign(new Error('nenhuma ferramenta somente leitura'), { code: 'NO_READONLY_TOOLS' });
  return kept;
}

// Falcon explains its filter syntax in MCP resources, which the model cannot open by itself.
const guideTool = (client) => dynamicTool({
  description: 'Lê um guia de filtros (FQL) do Falcon. Use antes de filtrar, com o endereço falcon://... citado na descrição da ferramenta de busca. Um campo errado no filtro volta vazio, sem erro.',
  inputSchema: jsonSchema({
    type: 'object',
    properties: { uri: { type: 'string', description: 'Ex.: falcon://detections/search/fql-guide' } },
    required: ['uri'],
  }),
  execute: async ({ uri }, { abortSignal }) => {
    const { contents } = await client.readResource({ uri, options: { signal: abortSignal } });
    return { content: contents.map((c) => ({ type: 'text', text: c.text ?? '' })) };
  },
  toModelOutput: ({ output }) => ({ type: 'text', value: output.content.map((c) => c.text).join('\n') }),
});

function cap(result, budget) {
  const text = result.content?.length
    ? result.content.map((p) => (p.type === 'text' ? p.text : JSON.stringify(p))).join('\n')
    : JSON.stringify(result);
  const limit = Math.min(MAX_RESULT, budget.left);
  budget.left -= Math.min(text.length, limit);
  if (text.length <= limit) return result;
  const note = `\n[Resultado cortado: ${limit} de ${text.length} caracteres. A lista está incompleta; peça menos registros ou filtre mais.]`;
  return { content: [{ type: 'text', text: text.slice(0, limit) + note }], ...(result.isError && { isError: true }) };
}

const guard = (tool, budget) => ({
  ...tool,
  execute: async (args, options) => {
    if (++budget.calls > MAX_CALLS) throw new Error('Consultas demais nesta pergunta. Responda com o que já tem.');
    const signals = [options?.abortSignal, AbortSignal.timeout(TOOL_MS)].filter(Boolean);
    return cap(await tool.execute(args, { ...options, abortSignal: AbortSignal.any(signals) }), budget);
  },
});

// One source being down or stuck must not take the others with it.
export async function openSources(list, user, connect = createMCPClient) {
  const clients = [];
  const results = await Promise.allSettled(list.map(async ({ url, guides, readOnly, open }) => {
    if (open) return open(user);
    const client = await connect({
      transport: { type: 'http', url },
      initializationOptions: { timeout: CONNECT_MS },
    });
    clients.push(client);
    const definitions = await listTools(client);
    const tools = client.toolsFromDefinitions({ tools: readOnly ? onlyReadOnly(definitions) : definitions });
    return { ...tools, ...(guides && { falcon_read_guide: guideTool(client) }) };
  }));

  const tools = {};
  const budget = { left: MAX_QUESTION, calls: 0 };
  results.forEach((r, i) => {
    if (r.status === 'rejected') return logError('source_down', list[i].name, r.reason);
    for (const [name, tool] of Object.entries(r.value)) {
      tools[Object.hasOwn(tools, name) ? `${list[i].id}_${name}` : name] = guard(tool, budget);
    }
  });
  const names = (status) => list.filter((_, i) => results[i].status === status).map((s) => s.name);
  return {
    tools,
    online: names('fulfilled'),
    offline: names('rejected'),
    close: () => Promise.allSettled(clients.map((c) => c.close())),
  };
}
