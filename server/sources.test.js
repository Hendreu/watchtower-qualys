import assert from 'node:assert/strict';
import test from 'node:test';
import { openSources } from './sources.js';

const closed = [];
const servers = {
  a: { tools: [{ name: 'search' }, { name: 'big' }] },
  denied: { fail: '401' },
  mixed: { tools: [
    { name: 'read', annotations: { readOnlyHint: true } },
    { name: 'write', annotations: { readOnlyHint: false } },
    { name: 'unknown' },
  ] },
  writes: { tools: [{ name: 'write', annotations: { readOnlyHint: false } }, { name: 'unknown' }] },
};
const connect = async ({ transport: { url } }) => {
  if (url === 'down') throw new Error('refused');
  return {
    // One tool per page, to cover pagination.
    listTools: async ({ params }) => {
      if (servers[url].fail) throw new Error(servers[url].fail);
      const i = Number(params?.cursor ?? 0);
      const { tools } = servers[url];
      return { tools: [tools[i]], nextCursor: i + 1 < tools.length ? String(i + 1) : undefined };
    },
    toolsFromDefinitions: ({ tools }) => Object.fromEntries(tools.map(({ name }) => [name, {
      execute: async () => ({ content: [{ type: 'text', text: name === 'big' ? 'x'.repeat(200_000) : url }] }),
    }])),
    readResource: async ({ uri }) => ({ contents: [{ uri, text: 'guia' }] }),
    close: async () => closed.push(url),
  };
};
const text = (result) => result.content[0].text;

test('failures are isolated, names do not collide, clients are closed', async () => {
  const opened = await openSources([
    { id: 'a', name: 'A', url: 'a', guides: true },
    { id: 'b', name: 'B', url: 'down' },
    { id: 'c', name: 'C', url: 'denied' },
    { id: 'g', name: 'G', url: 'g', open: async (user) => ({ search: { execute: async () => ({ content: [{ type: 'text', text: user }] }) } }) },
  ], 'ana', connect);
  assert.deepEqual(Object.keys(opened.tools), ['search', 'big', 'falcon_read_guide', 'g_search']);
  assert.equal(text(await opened.tools.g_search.execute({})), 'ana');
  assert.equal(text(await opened.tools.falcon_read_guide.execute({ uri: 'falcon://x' })), 'guia');
  assert.deepEqual(opened.online, ['A', 'G']);
  assert.deepEqual(opened.offline, ['B', 'C']);
  await opened.close();
  assert.deepEqual(closed.sort(), ['a', 'denied']);
});

test('results are capped one by one and in total', async () => {
  const { tools } = await openSources([{ id: 'a', name: 'A', url: 'a' }], 'ana', connect);
  const sizes = [];
  for (let i = 0; i < 4; i++) sizes.push(text(await tools.big.execute({})).replace(/\n\[Resultado cortado.*/, '').length);
  assert.deepEqual(sizes, [150_000, 150_000, 150_000, 0]);
});

test('a question has a limited number of calls, over all its tools', async () => {
  const { tools } = await openSources([{ id: 'a', name: 'A', url: 'a' }], 'ana', connect);
  const calls = Array.from({ length: 50 }, (_, i) => tools[i % 2 ? 'search' : 'big'].execute({}));
  const results = await Promise.allSettled(calls);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 40);
  assert.match(results.at(-1).reason.message, /^Consultas demais/);
});

test('a read-only source offers only tools declared read-only, and is offline without any', async (t) => {
  t.mock.method(console, 'error', () => {});
  const opened = await openSources([
    { id: 'm', name: 'M', url: 'mixed', readOnly: true, guides: true },
    { id: 'w', name: 'W', url: 'writes', readOnly: true, guides: true },
  ], 'ana', connect);
  assert.deepEqual(Object.keys(opened.tools), ['read', 'falcon_read_guide']);
  assert.deepEqual(opened.offline, ['W']);
  assert.equal(JSON.parse(console.error.mock.calls[0].arguments[0]).code, 'NO_READONLY_TOOLS');
});

test('a source that is down is logged with its code and without the message', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (line) => lines.push(JSON.parse(line)));
  const failing = (error) => ({ id: 'x', name: 'X', url: 'x', open: async () => { throw error; } });
  await openSources([
    failing(Object.assign(new Error('segredo'), { code: 'HTTP 503' })),
    failing(Object.assign(new Error('segredo'), { statusCode: 401 })),
    failing(new TypeError('segredo', { cause: { code: 'ECONNREFUSED' } })),
  ], 'ana', connect);
  assert.deepEqual(lines.map((l) => [l.event, l.source, l.name, l.code]), [
    ['source_down', 'X', 'Error', 'HTTP 503'], ['source_down', 'X', 'Error', 401], ['source_down', 'X', 'TypeError', 'ECONNREFUSED'],
  ]);
  assert.ok(!JSON.stringify(lines).includes('segredo'));
});
