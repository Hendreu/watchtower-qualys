import assert from 'node:assert/strict';
import test from 'node:test';
import { createGuardicore } from './guardicore.js';

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const config = { url: 'https://gc', username: 'u', password: 'p' };
const run = async (tool, args) => JSON.parse((await tool.execute(args, {})).content[0].text);

test('only GET after login, expired token logs in again, unknown sizes are limited', async () => {
  const calls = [];
  let logins = 0;
  const { tools } = createGuardicore(config, async (url, { method = 'GET', headers }) => {
    calls.push(`${method} ${new URL(url).pathname}`);
    if (method === 'POST') return reply(200, { access_token: `t${++logins}` });
    if (headers.Authorization === 'Bearer t1') return reply(401);
    assert.equal(new URL(url).searchParams.get('limit'), '100');
    return reply(200, { total_count: 7, objects: [{ name: 'dc1', last_seen: 0, labels: [{ key: 'App', value: 'AD' }] }] });
  });
  const out = await run(tools.guardicore_search_assets, { search: 'dc1', limit: 9999 });
  assert.equal(out.total, 7);
  assert.deepEqual(out.items[0].labels, ['App: AD']);
  assert.deepEqual(calls, ['POST /api/v3.0/authenticate', 'GET /api/v3.0/assets', 'POST /api/v3.0/authenticate', 'GET /api/v3.0/assets']);
});

test('a refused login is not repeated until the pause ends', async () => {
  let logins = 0;
  let time = 0;
  const gc = createGuardicore(config, async () => (logins++, reply(401)), () => time);
  for (let i = 0; i < 3; i++) await assert.rejects(gc.open(), { code: 'HTTP 401', message: /login recusado/ });
  assert.equal(logins, 1);
  time = 16 * 60_000;
  await assert.rejects(gc.open());
  assert.equal(logins, 2);
});

test('rules are read page by page and filtered here', async () => {
  const all = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), action: i % 2 ? 'BLOCK' : 'ALLOW', enabled: true, ruleset_name: i === 1101 ? 'RDP' : 'x' }));
  const { tools } = createGuardicore(config, async (url, { method }) => {
    if (method) return reply(200, { access_token: 't' });
    const start = Number(new URL(url).searchParams.get('start_at'));
    return reply(200, { total: all.length, objects: all.slice(start, start + 500) });
  });
  assert.equal((await run(tools.guardicore_search_rules, { action: 'BLOCK' })).total, 600);
  assert.deepEqual((await run(tools.guardicore_search_rules, { text: 'rdp' })).items.map((r) => r.id), ['1101']);
});
