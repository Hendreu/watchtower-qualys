import { dynamicTool, jsonSchema } from 'ai';
import pg from 'pg';

const MAX_ROWS = 200;
// JSON takes many times its size in memory once parsed. The model gets at most 150 thousand characters anyway.
const MAX_BYTES = 2_000_000;
const MAX_CONNECTIONS = 4;
const MAX_READS_PER_USER = 2;

const GUIDE = `Consulta com SQL (PostgreSQL) o banco com a cópia dos dados do Qualys. Prefira esta ferramenta para contagens, rankings e cruzamentos; use as outras do Qualys para dados ao vivo. Somente leitura, um SELECT por vez, até ${MAX_ROWS} linhas: agregue no SQL em vez de trazer linhas. Nomes com maiúscula exigem aspas duplas.
Tabelas principais (as demais estão em qualys_db_schema):
- vulnerabilities (2,5 milhões de linhas): "Host_ID", "IP_Address", "DNS_Name", "Operating_System", "QID", "Title", "Status" (Active, New, Re-Opened, Fixed), "Severity" (texto, '1' a '5'), "Type" (Confirmed, Potential), "QDS", "First_Found_Datetime", "Last_Found_Datetime", "Last_Fixed_Datetime" (texto ISO: use nullif(coluna,'')::timestamptz). Em aberto = lower("Status") in ('active','new','re-opened'); a maioria das linhas é Fixed, então filtre sempre.
- "All_Assets": "ID", "IP", "DNS", "OS", "TruRisk_Score", team, is_cloud, "Last_Activity". Liga com "All_Assets"."ID"::text = vulnerabilities."Host_ID".
- "KnowledgeBase": "QID", "Title", "CVE_ID", "Severity", "Solution", patchable, "CVSS3_1_Base". kb_summary: qid, cisa_kev, ransomware, has_solution. Ligam pelo QID.
- asset_tags (asset_id, tag_id) e tags (id, name).
- Resumos prontos: mv_team_overview, mv_team_sla, mv_top_qids, mv_top_assets. Neles a severidade é texto em português ('Crítica', 'Alta', 'Média', 'Baixa') e os valores de scope se sobrepõem: filtre um só, nunca some. sync_status.last_refresh é a última atualização deles. Na dúvida, conte direto em vulnerabilities.
Exemplo, abertas de severidade 5 por time (team nulo = sem time):
select a.team, count(*) from vulnerabilities v join "All_Assets" a on a."ID"::text = v."Host_ID" where lower(v."Status") in ('active','new','re-opened') and v."Severity" = '5' group by 1 order by 2 desc`;

const SCHEMA_SQL = `select c.relname as tabela, string_agg(quote_ident(a.attname) || ' ' || format_type(a.atttypid, null), ', ' order by a.attnum) as colunas
  from pg_class c join pg_attribute a on a.attrelid = c.oid
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p') and a.attnum > 0 and not a.attisdropped
    and has_table_privilege(c.oid, 'SELECT') and c.relname ilike '%' || $1 || '%'
  group by 1 order by 1`;

// These let whoever can write SQL here read or change the database server itself, not just the tables.
const SERVER_ROLES = ['pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program'];
const WIDE_ROLES = ['pg_signal_backend', 'pg_read_all_data', 'pg_write_all_data'];
const WIDE_ATTRIBUTES = ['rolcreaterole', 'rolcreatedb', 'rolreplication', 'rolbypassrls'];
const ROLE_SQL = `select r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls,
    array(select m.rolname::text from pg_roles m where m.rolname::text = any($1::text[]) and pg_has_role(current_user, m.oid, 'member')) as member_of
  from pg_roles r where r.rolname = current_user`;

// Never the message: it can carry query results, SQL or addresses.
export function logError(event, source, error) {
  const code = error?.code ?? error?.statusCode ?? error?.cause?.code;
  console.error(JSON.stringify({ time: new Date().toISOString(), event, source, name: error?.name, code }));
}

export function createQualysDb({ host, port, database, user, password, ca, strict }, Pool = pg.Pool, Client = pg.Client) {
  const connection = {
    host, port: Number(port) || 5432, database, user, password, connectionTimeoutMillis: 5_000, application_name: 'qualys-chat',
    ...(ca && { ssl: { ca: ca.includes('-----BEGIN') ? ca : Buffer.from(ca, 'base64').toString(), rejectUnauthorized: true } }),
  };
  const pool = new Pool({ ...connection, max: MAX_CONNECTIONS, statement_timeout: 30_000, query_timeout: 35_000 });
  // Without a listener, a dropped idle connection would end the whole server.
  pool.on('error', (error) => logError('db_pool_error', 'Banco do Qualys', error));
  // The pool takes its own listener off just before handing the connection over; this one covers that gap.
  pool.on('connect', (client) => client.on('error', () => {}));

  // Closing the connection does not stop a running query; the database has to be asked, from another connection.
  async function cancel(pid) {
    const client = new Client({ ...connection, query_timeout: 5_000 });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query('select pg_cancel_backend($1)', [pid]);
    } finally {
      client.end().catch(() => {});
    }
  }

  // Viewing only: SELECT/WITH is all that is accepted, the extended protocol runs a single statement,
  // and the read-only transaction makes the database itself refuse any change.
  async function read(text, values = [], signal) {
    signal?.throwIfAborted();
    const client = await pool.connect();
    let failed;
    const lost = (error) => { failed ??= error; };
    client.on('error', lost);
    const { stream } = client.connection;
    // The row limit does not limit the size of a row, and pg keeps the whole answer in memory.
    let bytes = 0;
    const count = (chunk) => {
      bytes += chunk.length;
      if (bytes <= MAX_BYTES) return;
      // Also after a stop: until the cancel request is answered, the result keeps coming.
      failed ??= new Error('Resultado grande demais. Agregue ou filtre mais.');
      stream.destroy(failed);
    };
    stream.prependListener('data', count);
    // The connection is only closed after the cancel request, so its pid cannot belong to someone else by then.
    const stop = () => {
      failed ??= signal.reason;
      cancel(client.processID).catch(() => {}).then(() => stream.destroy());
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      signal?.throwIfAborted();
      await client.query('BEGIN READ ONLY');
      if (failed) throw failed;
      const { rows } = await client.query({ text, values, queryMode: 'extended' });
      if (failed) throw failed;
      return rows;
    } catch (error) {
      failed ??= error;
      throw failed;
    } finally {
      signal?.removeEventListener('abort', stop);
      // A connection that failed is discarded: it may still be running the query.
      if (!failed) await client.query('ROLLBACK').catch((error) => { failed ??= error; });
      stream.off('data', count);
      client.release(failed);
      client.off('error', lost);
    }
  }

  // One person asking for a lot waits in their own line instead of taking every connection.
  const lines = new Map();
  async function readFor(login, text, values, signal) {
    signal?.throwIfAborted();
    const line = lines.get(login) ?? { running: 0, waiting: [] };
    lines.set(login, line);
    if (line.running < MAX_READS_PER_USER) line.running++;
    else {
      await new Promise((resolve, reject) => {
        const enter = () => {
          signal?.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          line.waiting.splice(line.waiting.indexOf(enter), 1);
          reject(signal.reason);
        };
        line.waiting.push(enter);
        signal?.addEventListener('abort', leave, { once: true });
      });
    }
    try {
      return await read(text, values, signal);
    } finally {
      const next = line.waiting.shift();
      if (next) next(); // takes over this place, so running stays the same
      else if (!--line.running) lines.delete(login);
    }
  }

  const define = (description, properties, required, run) => dynamicTool({
    description,
    inputSchema: jsonSchema({ type: 'object', properties, required, additionalProperties: false }),
    execute: async (args, options) => ({ content: [{ type: 'text', text: JSON.stringify(await run(args ?? {}, options?.abortSignal)) }] }),
    toModelOutput: ({ output }) => ({ type: 'text', value: output.content[0].text }),
  });

  const toolsFor = (login) => ({
    qualys_db_query: define(GUIDE, { sql: { type: 'string', description: 'Um único SELECT (ou WITH ... SELECT).' } }, ['sql'], async ({ sql }, signal) => {
      const query = String(sql).trim().replace(/;\s*$/, '');
      if (!/^(select|with)\b/i.test(query)) throw new Error('Só SELECT ou WITH ... SELECT é aceito.');
      const rows = await readFor(login, `select * from (\n${query}\n) consulta limit ${MAX_ROWS + 1}`, [], signal);
      return { linhas: rows.slice(0, MAX_ROWS), incompleto: rows.length > MAX_ROWS };
    }),
    qualys_db_schema: define(
      'Lista tabelas e colunas do banco do Qualys. Use antes de consultar uma tabela que você não conhece.',
      { search: { type: 'string', description: 'Parte do nome da tabela. Vazio lista todas.' } },
      [],
      ({ search }, signal) => readFor(login, SCHEMA_SQL, [search ?? ''], signal),
    ),
  });

  let roleChecked = false;
  let warned = false;
  async function checkRole() {
    const [role = {}] = await read(ROLE_SQL, [[...SERVER_ROLES, ...WIDE_ROLES]]);
    const memberOf = role.member_of ?? [];
    const privileges = [...['rolsuper', ...WIDE_ATTRIBUTES].filter((a) => role[a]), ...memberOf];
    if (strict && (role.rolsuper || SERVER_ROLES.some((r) => memberOf.includes(r)))) {
      throw Object.assign(new Error('o usuário do banco é administrador'), { code: 'ROLE' });
    }
    if (privileges.length && !warned) {
      warned = true;
      console.warn(JSON.stringify({
        time: new Date().toISOString(), event: 'db_role_warning', source: 'Banco do Qualys', privileges,
        message: 'O usuário do banco tem mais poder que o necessário. Use um só com leitura nas tabelas do chat.',
      }));
    }
    roleChecked = true;
  }

  async function open(login) {
    // With every connection in use the check would time out and report a busy database as offline.
    const busy = pool.totalCount >= MAX_CONNECTIONS && pool.idleCount === 0;
    if (!(busy && roleChecked)) await checkRole();
    return toolsFor(login);
  }

  return { open, tools: toolsFor() };
}
