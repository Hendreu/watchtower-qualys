import { dynamicTool, jsonSchema } from 'ai';

// Direct client for the Guardicore API: apart from the login, it only sends GET.
// The API silently ignores parameters it does not know, so only filters checked against the console are offered.
const LOGIN_PAUSE_MS = 15 * 60_000;
const REQUEST_MS = 60_000;

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const labels = (list) => (list ?? []).map((l) => (typeof l === 'string' ? l : `${l.key}: ${l.value}`));
const vmName = (side) => side?.vm?.name;
// The log only keeps the code of an error, never its message.
const httpError = (message, status) => Object.assign(new Error(message), { code: `HTTP ${status}` });

const asset = (a) => ({
  id: a.id, name: a.name, status: a.status, ips: a.ip_addresses, labels: labels(a.labels),
  os: a.guest_agent_details?.os_details?.os_display_name, agent_installed: a.is_agent_installed,
  agent_version: a.guest_agent_details?.agent_version, first_seen: iso(a.first_seen), last_seen: iso(a.last_seen),
});
const agent = (a) => ({
  id: a.id ?? a._id, hostname: a.hostname, status: a.status, ips: a.ip_addresses, os: a.os, version: a.version, labels: labels(a.labels),
  problems: (a.status_flags ?? []).map((f) => f.description ?? f.flag_type), first_seen: iso(a.first_seen), last_seen: iso(a.last_seen),
});
const incident = (i) => ({
  id: i.id, type: i.incident_type, severity: i.severity, start: iso(i.start_time), end: iso(i.end_time), ended: i.ended, direction: i.direction,
  source: { name: vmName(i.source_asset), ip: i.source_asset?.ip },
  destination: { name: vmName(i.destination_asset), ip: i.destination_asset?.ip, country: i.destination_asset?.country },
  tags: (i.concatenated_tags ?? []).map((t) => t.display_name),
});
const connection = (c) => ({
  time: iso(c.slot_start_time), count: c.count, verdict: c.policy_verdict, ruleset: c.policy_ruleset, protocol: c.ip_protocol,
  source: { name: vmName(c.source), ip: c.source_ip, process: c.source_process_name, user: c.source_username },
  destination: { name: vmName(c.destination), ip: c.destination_ip, domain: c.destination_domain, port: c.destination_port, process: c.destination_process_name },
});
const rule = (r) => ({
  id: r.id, ruleset: r.ruleset_name, action: r.action, enabled: r.enabled, state: r.state, section: r.section_position,
  source: r.source, destination: r.destination, ports: r.ports, port_ranges: r.port_ranges, protocols: r.ip_protocols,
  hits: r.hit_count, comments: r.comments,
});

export function createGuardicore({ url, username, password }, fetcher = fetch, now = Date.now) {
  let token;
  let loginError;
  let loginRetryAt = 0;

  // Repeated wrong logins could lock the account, so a refusal is remembered for a while.
  async function login() {
    if (now() < loginRetryAt) throw loginError;
    const res = await fetcher(`${url}/api/v3.0/authenticate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      loginError = httpError(`login recusado pelo Guardicore (HTTP ${res.status})`, res.status);
      loginRetryAt = now() + LOGIN_PAUSE_MS;
      throw loginError;
    }
    return (await res.json()).access_token;
  }
  // Questions asked at the same time share one login.
  const getToken = () => (token ??= login().catch((error) => {
    token = undefined;
    throw error;
  }));

  async function get(path, params, signal) {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ''));
    const signals = [signal, AbortSignal.timeout(REQUEST_MS)].filter(Boolean);
    for (let attempt = 0; ; attempt++) {
      const current = getToken();
      const res = await fetcher(`${url}/api/${path}?${query}`, {
        headers: { Authorization: `Bearer ${await current}` },
        signal: AbortSignal.any(signals),
      });
      if (res.ok) return res.json();
      if (res.status !== 401 || attempt) throw httpError(`Guardicore respondeu HTTP ${res.status} em ${path}`, res.status);
      if (token === current) token = undefined; // expired
    }
  }

  const page = ({ limit, offset }) => ({ limit: Math.min(Math.max(limit ?? 10, 1), 100), offset: Math.max(offset ?? 0, 0) });
  const window = ({ hours }) => ({ from_time: now() - Math.min(Math.max(hours ?? 24, 1), 720) * 3_600_000, to_time: now() });
  const list = (data, map) => ({ total: data.total_count ?? data.total, returned: data.objects.length, items: data.objects.map(map) });

  const paging = {
    limit: { type: 'integer', description: 'Quantidade, de 1 a 100. Padrão 10.' },
    offset: { type: 'integer', description: 'Quantos registros pular, para paginar.' },
  };
  const hours = { type: 'integer', description: 'Quantas horas para trás, até 720. Padrão 24.' };
  const define = (description, properties, run) => dynamicTool({
    description: `${description} Somente leitura.`,
    inputSchema: jsonSchema({ type: 'object', properties, additionalProperties: false }),
    execute: async (args, options) => ({ content: [{ type: 'text', text: JSON.stringify(await run(args ?? {}, options?.abortSignal)) }] }),
    toModelOutput: ({ output }) => ({ type: 'text', value: output.content[0].text }),
  });

  const tools = {
    guardicore_search_assets: define(
      'Lista ativos do Guardicore com IPs, labels, sistema e último contato. total é a contagem completa.',
      { search: { type: 'string', description: 'Nome (completo ou parte) ou IP.' }, only_on: { type: 'boolean', description: 'Só ativos ligados.' }, ...paging },
      async (a, signal) => list(await get('v3.0/assets', { search: a.search, status: a.only_on ? 'on' : undefined, ...page(a) }, signal), asset),
    ),
    guardicore_search_agents: define(
      'Lista agentes do Guardicore: status, versão, problemas e último contato. Use para saber se um servidor tem agente.',
      { search: { type: 'string', description: 'Hostname (completo ou parte) ou IP.' }, status: { type: 'string', enum: ['ONLINE', 'MISSING', 'ASSET_SHUTDOWN'] }, ...paging },
      async (a, signal) => list(await get('v3.0/agents', { gc_filter: a.search, status: a.status, ...page(a) }, signal), agent),
    ),
    guardicore_search_incidents: define(
      'Lista incidentes do Guardicore no período. severity é o número que a API devolve.',
      { hours, ...paging },
      async (a, signal) => list(await get('v3.0/incidents', { ...window(a), ...page(a) }, signal), incident),
    ),
    guardicore_search_connections: define(
      'Lista conexões de rede vistas pelo Guardicore no período. A API para de contar em 200000: esse total significa "200 mil ou mais".',
      {
        hours,
        asset_id: { type: 'string', description: 'id vindo de guardicore_search_assets; traz conexões de entrada e saída dele.' },
        port: { type: 'integer', description: 'Porta de destino.' },
        verdict: { type: 'string', enum: ['allowed', 'blocked', 'alerted_by_management'] },
        ...paging,
      },
      async (a, signal) => list(await get('v3.0/connections', {
        any_side: a.asset_id && `assets:${a.asset_id}`, port: a.port, policy_verdict: a.verdict, ...window(a), ...page(a),
      }, signal), connection),
    ),
    guardicore_search_rules: define(
      'Lista regras de segmentação do Guardicore. total é a contagem depois dos filtros.',
      {
        text: { type: 'string', description: 'Texto em qualquer campo da regra: ruleset, label, comentário ou porta.' },
        action: { type: 'string', enum: ['ALLOW', 'ALERT', 'BLOCK', 'BLOCK_AND_ALERT'] },
        enabled: { type: 'boolean' },
        ...paging,
      },
      async (a, signal) => {
        // The API ignores filters on rules, so they are all read and filtered here.
        const rules = [];
        for (let total = 1; rules.length < total;) {
          const data = await get('v4.0/visibility/policy/rules', { max_results: 500, start_at: rules.length }, signal);
          if (!data.objects.length) break;
          rules.push(...data.objects.map(rule));
          total = data.total;
        }
        const text = a.text?.toLowerCase();
        const found = rules.filter((r) => (!a.action || r.action === a.action)
          && (a.enabled === undefined || r.enabled === a.enabled)
          && (!text || JSON.stringify(r).toLowerCase().includes(text)));
        const { limit, offset } = page(a);
        const items = found.slice(offset, offset + limit);
        return { total: found.length, returned: items.length, items };
      },
    ),
    guardicore_list_labels: define(
      'Lista as labels do Guardicore (chave e valor).',
      { key: { type: 'string', description: 'Só esta chave, escrita exatamente como no console.' } },
      async (a, signal) => list(await get('v4.0/labels', { key: a.key, max_results: 1000, fields: 'key,value' }, signal), (l) => `${l.key}: ${l.value}`),
    ),
  };

  return { open: async () => { await getToken(); return tools; }, tools };
}
