import assert from 'node:assert/strict';
import test from 'node:test';
import { hugeTable, isTool, linkKind, mergeChats, progressText, readOutput, requestText, sourceOf, textOnly, toolName, toolState, tooNested } from './tools.js';

const text = (t) => ({ type: 'text', text: t });
const tool = (toolName, state, more) => ({ type: 'dynamic-tool', toolName, state, ...more });
const mcp = (value) => ({ content: [text(typeof value === 'string' ? value : JSON.stringify(value))] });

test('tool parts and names, dynamic or static', () => {
  assert.ok(isTool(tool('a_b')) && isTool({ type: 'tool-a_b' }));
  assert.ok(!isTool(text('x')) && !isTool({ type: 'step-start' }));
  assert.equal(toolName(tool('a_b')), 'a_b');
  assert.equal(toolName({ type: 'tool-a_b' }), 'a_b');
});

test('source comes from the name prefix, never a guess', () => {
  const expected = {
    qualys_db_query: 'qualys_db', vm_host_list: 'qualys', qualys_cli: 'qualys', csam_x: 'qualys', falcon_search_hosts: 'falcon',
    guardicore_search_agents: 'guardicore', acme_lookup: 'other', query_qualys_db: 'other', vmware_list: 'other',
  };
  for (const [name, source] of Object.entries(expected)) assert.equal(sourceOf(name), source, name);
});

test('only text parts are kept', () => {
  const message = { id: 'm', role: 'assistant', parts: [tool('vm_x', 'output-available', { output: 1 }), text('a')] };
  assert.deepEqual(textOnly(message), { id: 'm', role: 'assistant', parts: [text('a')] });
});

test('progress', () => {
  assert.equal(progressText([]), 'Pensando…');
  assert.equal(progressText([text(' ')]), 'Pensando…');
  assert.equal(progressText([text('a')]), '');
  assert.equal(progressText([text('a'), { type: 'step-start' }]), 'Pensando…');
  assert.equal(progressText([text('a'), tool('falcon_x', 'output-available')]), 'Pensando…');
  assert.equal(progressText([tool('falcon_x', 'input-streaming')]), 'Consultando CrowdStrike Falcon…');
  const open = ['vm_a', 'falcon_x', 'pm_b'].map((name) => tool(name, 'input-available'));
  assert.equal(progressText(open), 'Consultando Qualys e CrowdStrike Falcon…');
});

test('state', () => {
  assert.equal(toolState(tool('a', 'input-available'), true), 'running');
  assert.equal(toolState(tool('a', 'input-streaming'), false), 'stopped');
  assert.equal(toolState(tool('a', 'output-available', { output: mcp({}) }), true), 'done');
  assert.equal(toolState(tool('a', 'output-available', { output: { ...mcp('x'), isError: true } })), 'failed');
  assert.equal(toolState(tool('a', 'output-error')), 'failed');
});

test('request: SQL as is, the rest as JSON', () => {
  assert.equal(requestText({ input: { sql: 'select 1\nfrom x' } }), 'select 1\nfrom x');
  assert.equal(requestText({ input: { a: 1 } }), '{\n  "a": 1\n}');
  assert.equal(requestText({ rawInput: '{"a":' }), '{"a":');
  assert.equal(requestText({}), '');
});

test('count', () => {
  const count = (value) => readOutput(mcp(value)).count;
  assert.equal(count({ linhas: [] }), '0 linhas');
  assert.equal(count({ linhas: [1], incompleto: false }), '1 linha');
  assert.equal(count({ linhas: [1, 2, 3, 4, 5], incompleto: true }), '5 linhas, incompleto');
  assert.equal(count({ returned: 10, total: 37 }), '10 de 37');
  assert.equal(count({ returned: 0, total: 0 }), '0 de 0');
  for (const none of [{ returned: 10 }, { total: 3 }, { returned: 1, total: null }, [], 'texto', 'null', '{"linhas":[1\n[Resultado cortado…]']) assert.equal(count(none), '');
  assert.equal(readOutput({ linhas: [1] }).count, '1 linha');
});

test('result text', () => {
  assert.equal(readOutput(mcp({ a: 1 })).text, '{\n  "a": 1\n}');
  const big = readOutput(mcp('{"linhas":[{"id":12345678901234567890,"cvss":10.0}]}'));
  assert.match(big.text, /"id": 12345678901234567890,\n +"cvss": 10\.0\n/);
  assert.equal(big.count, '1 linha');
  assert.equal(readOutput(mcp('[1,\n[Resultado cortado…]')).text, '[1,\n[Resultado cortado…]');
  assert.equal(readOutput({ content: [text('a'), text('b')] }).text, 'a\nb');
  assert.equal(readOutput({ a: 1 }).text, '{\n  "a": 1\n}');
  assert.equal(readOutput('<b>x</b>').text, '<b>x</b>');
  assert.equal(readOutput(undefined).text, '');
});

test('links: only a footnote or a trusted https site is clickable', () => {
  assert.equal(linkKind('#user-content-fn-1'), 'page');
  for (const href of ['https://nvd.nist.gov/vuln/detail/CVE-2021-44228', 'https://www.cisa.gov:443/x', 'HTTPS://NVD.NIST.GOV/']) assert.equal(linkKind(href), 'site', href);
  for (const href of [
    'http://nvd.nist.gov/', 'https://nvd.nist.gov@evil.example/', 'https://u:p@nvd.nist.gov/', 'https://nvd.nist.gov.evil.example/',
    'https://evil.nvd.nist.gov/', 'https://nvd.nist.gov./', 'https://nvd.nist.gov:8443/', 'https://evil.example/?d=nvd.nist.gov',
    '//nvd.nist.gov/', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.c', '/api/logout', 'x', 'https://', '',
  ]) assert.equal(linkKind(href), 'text', href);
});

test('only extreme nesting is shown raw', () => {
  for (const text of ['>'.repeat(1500), `ok\n\n${'- '.repeat(60)}x`, '1. '.repeat(60), '> * '.repeat(30)]) assert.ok(tooNested(text), text.slice(0, 20));
  for (const text of ['-'.repeat(300), '*'.repeat(300), '- - -', '- a\n'.repeat(200), '> a\n> > b\n'.repeat(200), '1. a\n   - b', '']) assert.ok(!tooNested(text), text.slice(0, 20));
  const started = performance.now();
  tooNested(' '.repeat(200_000) + '1'.repeat(200_000));
  assert.ok(performance.now() - started < 500);
});

test('only a table with too many cells is shown raw', () => {
  const table = (columns, rows, row) => `${'|a'.repeat(columns)}|\n${'|-'.repeat(columns)}|\n${`${row}\n`.repeat(rows)}`;
  for (const text of [table(1000, 3000, '|'), table(1000, 3000, 'x'), table(1000, 3000, '|').replaceAll('\n', '\r'), `${table(300, 100, '|')}\n`.repeat(3)]) assert.ok(hugeTable(text));
  for (const text of [table(10, 200, '|a'.repeat(10)), table(20, 1000, '|a'.repeat(20)), 'a | b\n\n'.repeat(5000), 'linha\n'.repeat(60_000), '']) assert.ok(!hugeTable(text));
});

test('chats from another tab', () => {
  const chat = (id, n, more) => ({ id, title: id, messages: Array(n).fill({ parts: [] }), ...more });
  const mine = [chat('a', 2), chat('b', 2, { unfinished: false }), chat('c', 2), chat('d', 2, { unfinished: true })];
  const incoming = [chat('new', 1), chat('a', 4), chat('b', 2), chat('d', 2, { unfinished: false })];
  const merged = mergeChats(mine, incoming, 'a');
  assert.deepEqual(merged.map((c) => c.id), ['new', 'a', 'b', 'd']);
  assert.equal(merged[1], mine[0], 'the active chat stays ours');
  assert.equal(merged[2], mine[1], 'unchanged: ours still has the query results');
  assert.equal(merged[3], incoming[3]);
  assert.deepEqual(mergeChats(mine, [chat('b', 2)], 'a').map((c) => c.id), ['b'], 'deleted there, even if active here');
  assert.deepEqual(mergeChats([chat('e', 0), ...mine], [chat('b', 2)], 'e').map((c) => c.id), ['e', 'b'], 'an empty active chat may have typed text');
  assert.deepEqual(mergeChats(mine, [], 'a'), []);
});
