import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { createQualysDb } from './qualys-db.js';

const tick = () => new Promise((resolve) => { setImmediate(resolve); });
const SQL = { sql: 'select 1' };

// answer(q, client) gives the rows or throws.
function fakePool(answer, sent = [], released = [], made = []) {
  return class extends EventEmitter {
    constructor(config) {
      super();
      made.push(Object.assign(this, { config, totalCount: 0, idleCount: 0 }));
    }

    async connect() {
      const client = new EventEmitter();
      const stream = new EventEmitter();
      // As pg does: a closed socket fails the running query.
      stream.destroy = () => client.emit('closed');
      return Object.assign(client, {
        processID: 42,
        connection: { stream },
        query: async (q) => {
          sent.push(q);
          return { rows: typeof q === 'string' ? [] : await answer(q, client) };
        },
        release: (error) => released.push(error?.message),
      });
    }
  };
}

function captureLog(t, method) {
  const lines = [];
  t.mock.method(console, method, (line) => lines.push(line));
  return lines;
}

test('only one SELECT, inside a read-only transaction, with a row limit', async () => {
  const sent = [];
  const released = [];
  const answer = (q) => {
    if (q.text.includes('boom')) throw new Error('boom');
    return Array(201).fill({ a: 1 });
  };
  const { tools } = createQualysDb({}, fakePool(answer, sent, released));
  for (const sql of ['delete from tags', 'COMMIT', 'do $$ begin end $$', 'selected', '']) {
    await assert.rejects(tools.qualys_db_query.execute({ sql }), /Só SELECT/);
  }
  assert.equal(sent.length, 0);

  const out = JSON.parse((await tools.qualys_db_query.execute({ sql: 'select 1; ' })).content[0].text);
  assert.equal(out.linhas.length, 200);
  assert.equal(out.incompleto, true);
  assert.equal(sent[0], 'BEGIN READ ONLY');
  assert.equal(sent[1].queryMode, 'extended');
  assert.equal(sent[2], 'ROLLBACK');

  await assert.rejects(tools.qualys_db_query.execute({ sql: 'select boom' }), /boom/);
  assert.deepEqual(released, [undefined, 'boom']);
});

test('stop cancels the running query by pid and discards the connection', async () => {
  const released = [];
  const cancels = [];
  const configs = [];
  let ended = 0;
  class Client extends EventEmitter {
    constructor(config) { super(); configs.push(config); }
    async connect() {}
    async query(text, values) { cancels.push([text, values]); }
    async end() { ended++; }
  }
  const answer = (_, client) => new Promise((_resolve, reject) => { client.once('closed', () => reject(new Error('closed'))); });
  const { tools } = createQualysDb({ ca: '-----BEGIN x' }, fakePool(answer, [], released), Client);
  const abort = new AbortController();
  const running = assert.rejects(tools.qualys_db_query.execute(SQL, { abortSignal: abort.signal }), { name: 'AbortError' });
  await tick();
  abort.abort();
  await running;
  assert.deepEqual(cancels, [['select pg_cancel_backend($1)', [42]]]);
  assert.equal(ended, 1);
  assert.equal(configs[0].ssl.rejectUnauthorized, true);
  assert.equal(released.length, 1);
  assert.ok(released[0]);

  await assert.rejects(tools.qualys_db_query.execute(SQL, { abortSignal: abort.signal }), { name: 'AbortError' });
  assert.equal(released.length, 1); // never took a connection
});

test('a third query of the same person waits, others do not, and stopping leaves the line', async () => {
  const pending = [];
  const Pool = fakePool((q) => (q.text.includes('pg_roles') ? [] : new Promise((resolve) => { pending.push(() => resolve([])); })));
  const db = createQualysDb({}, Pool);
  const [ana, bia] = [await db.open('ana'), await db.open('bia')];
  const first = [ana.qualys_db_query.execute(SQL), ana.qualys_db_schema.execute({})];
  const abort = new AbortController();
  const stopped = assert.rejects(ana.qualys_db_query.execute(SQL, { abortSignal: abort.signal }), { name: 'AbortError' });
  const fourth = ana.qualys_db_query.execute(SQL);
  await tick();
  assert.equal(pending.length, 2);

  const other = bia.qualys_db_query.execute(SQL);
  await tick();
  assert.equal(pending.length, 3);

  abort.abort();
  await stopped;
  pending[0]();
  await first[0];
  await tick();
  assert.equal(pending.length, 4); // the fourth took the place, not the one that left

  pending.forEach((done) => done());
  await Promise.all([first[1], fourth, other]);
  const again = [1, 2, 3].map(() => ana.qualys_db_query.execute(SQL));
  await tick();
  assert.equal(pending.length, 6); // still two at a time after the line emptied
  pending.forEach((done) => done());
  await tick();
  pending.forEach((done) => done());
  await Promise.all(again);
});

test('an administrator role is reported once, and refused in strict mode', async (t) => {
  const warnings = captureLog(t, 'warn');
  const withRole = (role, strict) => createQualysDb({ strict }, fakePool(() => [role]));

  for (const role of [{ rolsuper: true }, { member_of: ['pg_execute_server_program'] }]) {
    await assert.rejects(withRole(role, true).open(), { code: 'ROLE' });
    const db = withRole(role, false);
    await db.open();
    assert.ok((await db.open()).qualys_db_query);
  }
  assert.deepEqual(warnings.map((w) => JSON.parse(w).privileges), [['rolsuper'], ['pg_execute_server_program']]);

  await withRole({ rolbypassrls: true, member_of: ['pg_read_all_data'] }, true).open();
  assert.deepEqual(JSON.parse(warnings[2]).privileges, ['rolbypassrls', 'pg_read_all_data']);
  await withRole({ rolsuper: false, member_of: [] }, true).open();
  assert.equal(warnings.length, 3);
});

test('a busy pool is not reported as offline once the role was checked', async () => {
  const sent = [];
  const made = [];
  const db = createQualysDb({}, fakePool(() => [], sent, [], made));
  Object.assign(made[0], { totalCount: 4, idleCount: 0 });
  await db.open();
  const checked = sent.length;
  assert.ok(checked);
  await db.open();
  assert.equal(sent.length, checked);
  made[0].idleCount = 1;
  await db.open();
  assert.ok(sent.length > checked);
});

test('TLS is verified when there is a CA, and absent without one', () => {
  const made = [];
  const pem = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n';
  for (const ca of [pem, Buffer.from(pem).toString('base64'), '', undefined]) createQualysDb({ ca }, fakePool(() => [], [], [], made));
  const ssl = { ca: pem, rejectUnauthorized: true };
  assert.deepEqual(made.map((p) => p.config.ssl), [ssl, ssl, undefined, undefined]);
  assert.ok(!('ssl' in made[2].config));
});

// Just enough of the PostgreSQL protocol for the real pg driver to connect and run a query.
async function fakePostgres(t, onQuery) {
  const message = (type, body = Buffer.alloc(0)) => {
    const head = Buffer.from(`${type}0000`);
    head.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([head, body]);
  };
  const ready = message('Z', Buffer.from('I'));
  const done = Buffer.concat([message('C', Buffer.from('OK\0')), ready]);
  const seen = { connections: 0, last: undefined };
  const server = net.createServer((socket) => {
    seen.connections++;
    seen.last = socket;
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write(Buffer.concat([message('R', Buffer.alloc(4)), message('K', Buffer.alloc(8)), ready]));
      socket.on('data', (data) => {
        if (data[0] === 0x51) socket.write(done); // 'Q': BEGIN and ROLLBACK
        else if (data.includes('select')) onQuery(socket, { message, done });
      });
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  return Object.assign(seen, { config: { host: '127.0.0.1', port: server.address().port, user: 'u', password: 'p', database: 'd' } });
}

test('a dropped connection and a huge value are tool errors, not the end of the process', async (t) => {
  const log = captureLog(t, 'error');
  let mode = 'drop';
  const seen = await fakePostgres(t, (socket, { message, done }) => {
    if (mode === 'drop') return socket.destroy();
    if (mode === 'ok') return socket.write(done);
    const value = Buffer.alloc(9_000_000, 'x');
    const row = Buffer.alloc(6);
    row.writeInt16BE(1, 0);
    row.writeInt32BE(value.length, 2);
    socket.write(Buffer.concat([message('D', Buffer.concat([row, value])), done]));
  });
  const { tools } = createQualysDb(seen.config);
  await assert.rejects(tools.qualys_db_query.execute(SQL), /terminated|ECONNRESET/);
  mode = 'huge';
  await assert.rejects(tools.qualys_db_query.execute(SQL), /^Error: Resultado grande demais\. Agregue ou filtre mais\.$/);
  mode = 'ok';
  assert.match((await tools.qualys_db_query.execute(SQL)).content[0].text, /"linhas":\[\]/);
  await tools.qualys_db_query.execute(SQL);
  assert.equal(seen.connections, 3); // each failed connection was discarded, the good one was reused

  log.length = 0;
  seen.last.destroy(); // the database restarting while the connection is idle
  while (!log.length) await tick();
  assert.equal(JSON.parse(log[0]).event, 'db_pool_error');
});

test('the size limit still holds after a stop, while the cancel request is not answered', async (t) => {
  const abort = new AbortController();
  let sent = 0;
  let closed;
  const seen = await fakePostgres(t, (socket) => {
    closed = new Promise((resolve) => { socket.once('close', resolve); });
    const head = Buffer.alloc(11);
    head.write('D');
    head.writeInt32BE(60_000_010, 1);
    head.writeInt16BE(1, 5);
    head.writeInt32BE(60_000_000, 7);
    socket.write(head);
    abort.abort();
    const more = () => {
      if (socket.destroyed || sent >= 60_000_000) return;
      sent += 1_000_000;
      socket.write(Buffer.alloc(1_000_000, 'x'), more);
    };
    more();
  });
  let answer;
  class SlowClient extends EventEmitter {
    connect() { return new Promise((resolve) => { answer = resolve; }); }
    async query() {}
    async end() {}
  }
  const { tools } = createQualysDb(seen.config, undefined, SlowClient);
  await assert.rejects(tools.qualys_db_query.execute(SQL, { abortSignal: abort.signal }), { name: 'AbortError' });
  await closed;
  assert.ok(sent < 60_000_000, `${sent} bytes sent`);
  answer();
});
