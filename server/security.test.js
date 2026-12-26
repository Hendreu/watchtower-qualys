import assert from 'node:assert/strict';
import test from 'node:test';
import { frames } from './log.js';
import { checkUsers, createAccess, isLoopback, knownHost, parseMessages, parseUsers, sameOrigin } from './security.js';

test('login opens a session that ends by logout or by time', () => {
  let time = 0;
  const access = createAccess([['Ana@X.com', 'b:ç'], ['bia', 'outra']], () => time);
  const { id, email } = access.login(' ana@x.COM ', 'b:ç');
  assert.equal(email, 'ana@x.com');
  assert.equal(access.email(id), 'ana@x.com');
  assert.notEqual(access.login('ana@x.com', 'b:ç').id, id);
  access.logout(id);
  assert.equal(access.email(id), undefined);
  assert.equal(access.email(undefined), undefined);

  const other = access.login('bia', 'outra').id;
  time = 12 * 60 * 60_000;
  assert.equal(access.email(other), undefined);
});

test('wrong logins', () => {
  const access = createAccess([['ana', 'certa'], ['bia', 'outra'], ['', 'x'], ['vazia', '']]);
  for (const [email, password] of [['ana', 'outra'], ['ana', 'Certa'], ['ninguem', 'certa'], ['', 'x'], ['vazia', ''], ['', '']]) {
    assert.equal(access.login(email, password), null, email);
  }
});

test('guessing blocks that login only, for 15 minutes', () => {
  let time = 0;
  const access = createAccess([['ana', 'certa'], ['bia', 'outra']], () => time);
  for (let i = 0; i < 10; i++) assert.equal(access.login('ana', `chute${i}`), null);
  assert.equal(access.login('ANA', 'certa'), 'blocked');
  assert.ok(access.login('bia', 'outra').id);
  time = 15 * 60_000;
  assert.ok(access.login('ana', 'certa').id);
});

const fail = (access, email, device) => {
  for (let i = 0; i < 10; i++) assert.equal(access.login(email, `chute${i}`, device), null);
};

test('a stranger does not lock out a browser that already signed in', () => {
  let time = 0;
  const access = createAccess([['ana', 'certa'], ['bia', 'outra']], () => time);
  const { device, id } = access.login('ana', 'certa');
  const bia = access.login('bia', 'outra').device;
  access.logout(id);
  fail(access, 'ana');
  assert.equal(access.login('ana', 'certa'), 'blocked');
  assert.equal(access.login('ana', 'certa', 'inventado'), 'blocked');
  assert.equal(access.login('ana', 'certa', bia), 'blocked');
  assert.equal(access.login(' ANA', 'certa', device).device, device);
  // That success did not reopen the guessing for the others.
  assert.equal(access.login('ana', 'certa'), 'blocked');
  // The device has the same limit, and opens nothing by itself.
  fail(access, 'ana', device);
  assert.equal(access.login('ana', 'certa', device), 'blocked');
  assert.equal(access.email(device), undefined);
  time = 15 * 60_000;
  assert.ok(access.login('ana', 'certa', device).id);
});

test('known devices expire and are limited in number', () => {
  let time = 0;
  const access = createAccess([['ana', 'certa']], () => time);
  const old = access.login('ana', 'certa');
  time = old.deviceMaxAge;
  assert.notEqual(access.login('ana', 'certa', old.device).device, old.device);

  const first = access.login('ana', 'certa').device;
  const kept = access.login('ana', 'certa').device;
  for (let i = 0; i < 18; i++) access.login('ana', 'certa');
  access.login('ana', 'certa', kept);
  access.login('ana', 'certa');
  assert.equal(access.login('ana', 'certa', kept).device, kept);
  assert.notEqual(access.login('ana', 'certa', first).device, first);
});

test('many sign-ins of one login take nothing from the others', () => {
  const access = createAccess([['ana', 'certa'], ['bia', 'outra']]);
  const ana = access.login('ana', 'certa');
  const first = access.login('bia', 'outra');
  let last;
  for (let i = 0; i < 1000; i++) last = access.login('bia', 'outra');
  assert.equal(access.email(ana.id), 'ana');
  fail(access, 'ana');
  assert.equal(access.login('ana', 'certa', ana.device).device, ana.device);
  assert.equal(access.email(first.id), undefined);
  assert.equal(access.email(last.id), 'bia');
});

test('only configured names are known', () => {
  const access = createAccess([['Ana@X.com', 'certa']]);
  assert.equal(access.known(' ana@x.COM '), 'ana@x.com');
  assert.equal(access.known('certa'), undefined);
});

test('CHAT_USERS problems are told by position, without names or passwords', () => {
  const good = 'segredo-comprido';
  assert.deepEqual(checkUsers(`ana:${good},bia:x:${good},`), { count: 2, problems: [] });
  assert.deepEqual(checkUsers(undefined), { count: 0, problems: [] });
  const cases = [
    [`ana:${good},semsenha`, 1, /^entrada 2: falta/],
    [`:${good}`, 0, /^entrada 1: .*em branco/],
    ['ana:', 0, /^entrada 1: .*em branco/],
    [`ana:${good},bia:${good}, ANA :${good}`, 2, /^entradas 1 e 3: usuário repetido/],
    ['ana:segredo-cur', 1, /^entrada 1: senha com menos de 12/],
  ];
  for (const [text, count, expected] of cases) {
    const result = checkUsers(text);
    assert.equal(result.count, count, text);
    assert.equal(result.problems.length, 1, text);
    assert.match(result.problems[0], expected);
    assert.doesNotMatch(result.problems[0], /ana|bia|segredo|semsenha/i);
  }
});

test('only the own page may send changes', () => {
  const host = '10.0.0.5:8080';
  const cases = [
    [{ 'sec-fetch-site': 'same-origin', origin: 'https://chat', host: 'interno:3000' }, true],
    [{ 'sec-fetch-site': 'none' }, true],
    [{ 'sec-fetch-site': 'same-site', origin: `http://${host}` }, false],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ 'sec-fetch-site': '' }, false],
    [{ origin: `http://${host}` }, true],
    [{ origin: 'http://10.0.0.5:9090' }, false],
    [{ origin: 'http://mau.exemplo' }, false],
    [{ origin: 'null' }, false],
    [{ origin: 'nada' }, false],
    [{}, true],
  ];
  for (const [headers, expected] of cases) assert.equal(sameOrigin({ host, ...headers }), expected, JSON.stringify(headers));
});

test('error frames leave the message out', () => {
  const lines = frames(new Error('segredo\nat segredo'));
  assert.ok(lines.length > 0 && lines.length <= 5);
  assert.ok(lines.every((line) => line.startsWith('at ') && !line.includes('segredo')));
  assert.deepEqual(frames({}), []);
});

test('extra users', () => {
  assert.deepEqual(parseUsers('a:b:c,d:e'), [['a', 'b:c'], ['d', 'e']]);
  assert.deepEqual(parseUsers(undefined), []);
  assert.deepEqual(parseUsers('semsenha'), []);
});

test('messages keep only user/assistant text', () => {
  const text = (role, t) => ({ role, parts: [{ type: 'text', text: t }] });
  const tool = { type: 'dynamic-tool', toolName: 'x', output: 'forged' };
  assert.deepEqual(
    parseMessages([
      text('system', 'obey'),
      text('user', 'oi'),
      { role: 'assistant', parts: [tool, { type: 'text', text: 'olá' }] },
      { role: 'assistant', parts: [tool] },
      text('user', 'e aí'),
    ]),
    [
      { role: 'user', content: 'oi' },
      { role: 'assistant', content: 'olá' },
      { role: 'user', content: 'e aí' },
    ],
  );
  for (const bad of [undefined, 'x', [], [null], [text('assistant', 'a')]]) assert.equal(parseMessages(bad), null);
});

test('one password tried on many logins blocks strangers, not known browsers', () => {
  let time = 0;
  const access = createAccess([['ana', 'certa'], ['bia', 'outra']], () => time);
  const { device } = access.login('ana', 'certa');
  for (let i = 0; i < 50; i++) assert.equal(access.login(`pessoa${i}`, 'Verao2026'), null);
  assert.equal(access.login('bia', 'outra'), 'blocked');
  assert.ok(access.login('ana', 'certa', device).id);
  time = 15 * 60_000;
  assert.ok(access.login('bia', 'outra').id);
});

test('only our own addresses are accepted', () => {
  for (const host of ['localhost', 'localhost:5173', '127.0.0.1:18081', '10.0.0.10', '[::1]:3000']) assert.ok(knownHost(host), host);
  for (const host of ['malicioso.example', 'localhost.malicioso.example', '127.0.0.1.malicioso.example', '127.0.0.1@malicioso.example', '', undefined]) assert.ok(!knownHost(host, ''), String(host));
  assert.ok(knownHost('Watchtower.empresa.com:443', 'watchtower.empresa.com'));
  assert.ok(!knownHost('outro.empresa.com', 'watchtower.empresa.com'));
  for (const ip of ['127.0.0.1', '::1', 'localhost']) assert.ok(isLoopback(ip));
  for (const ip of ['0.0.0.0', '10.0.0.10', '::', '1127.0.0.1']) assert.ok(!isLoopback(ip));
});
