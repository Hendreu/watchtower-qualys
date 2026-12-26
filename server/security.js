import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const SESSION_MS = 12 * 60 * 60_000;
const BLOCK_MS = 15 * 60_000;
const MAX_FAILURES = 10;
// All logins together, from browsers that never signed in: one password tried on many people stays under the limit of each.
const MAX_STRANGER_FAILURES = 50;
const DEVICE_MS = 30 * 24 * 60 * 60_000;
// Per login, so that one person's sign-ins never push out another's.
const MAX_DEVICES = 20;
const MAX_SESSIONS = 20;
const MIN_PASSWORD = 12;

const hash = (text) => createHash('sha256').update(text).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));
const normal = (email) => email.trim().toLowerCase();
// The Maps are ordered by age, so the first ones are the oldest.
const oldest = (map, email, max) => [...map].filter(([, entry]) => entry.email === email).slice(0, -max).map(([key]) => key);

// shortcut: sessions live in memory, so a restart signs everyone out; store them if the chat ever runs in two copies.
// The known devices are lost too: until the next sign-in, a stranger's failures can block everyone's login again.
export function createAccess(users, now = Date.now) {
  const sessions = new Map();
  const failures = new Map();
  const devices = new Map();
  let strangers = { count: 0, until: 0 };
  const logins = users.filter(([email, password]) => email.trim() && password).map(([email, password]) => [normal(email), password]);

  const forget = (token) => {
    devices.delete(token);
    failures.delete(`device:${token}`);
  };
  const remember = (email, known) => {
    for (const [token, { until }] of devices) if (until <= now()) forget(token);
    const token = known ?? randomBytes(32).toString('base64url');
    // Deleting first moves a reused one to the end: the Map stays ordered by age.
    devices.delete(token);
    devices.set(token, { email, until: now() + DEVICE_MS });
    oldest(devices, email, MAX_DEVICES).forEach(forget);
    return token;
  };

  return {
    // 'blocked', null (wrong) or the new session.
    // `device` marks a browser that already signed in with this login. It authenticates nothing: it only
    // gives that browser its own failure count, so that a stranger's guesses cannot lock its owner out.
    login(typed, password, device) {
      const email = normal(typed);
      const seen = devices.get(device);
      const known = seen?.email === email && seen.until > now() ? device : undefined;
      // Two bytes of the hash: made-up emails cannot fill the memory.
      const key = known ? `device:${known}` : hash(email).readUInt16BE();
      const failed = failures.get(key);
      const count = failed?.until > now() ? failed.count : 0;
      if (strangers.until <= now()) strangers = { count: 0, until: now() + BLOCK_MS };
      if (count >= MAX_FAILURES || (!known && strangers.count >= MAX_STRANGER_FAILURES)) return 'blocked';
      // Compares with every login, so that the time does not tell which emails exist.
      if (!logins.filter(([e, p]) => same(e, email) & same(p, password)).length) {
        failures.set(key, { count: count + 1, until: now() + BLOCK_MS });
        if (!known) strangers.count++;
        return null;
      }
      failures.delete(key);
      for (const [id, { until }] of sessions) if (until <= now()) sessions.delete(id);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, { email, until: now() + SESSION_MS });
      for (const old of oldest(sessions, email, MAX_SESSIONS)) sessions.delete(old);
      return { id, email, maxAge: SESSION_MS, device: remember(email, known), deviceMaxAge: DEVICE_MS };
    },
    // The configured login that was typed, if any.
    known(typed) {
      const email = normal(typed);
      return logins.some(([e]) => e === email) ? email : undefined;
    },
    email(id) {
      const session = sessions.get(id);
      return session?.until > now() ? session.email : undefined;
    },
    logout: (id) => sessions.delete(id),
  };
}

// 'ana@x.com:senha1,bia@x.com:senha2' -> [['ana@x.com','senha1'], ['bia@x.com','senha2']]; passwords may contain ':' but not ','.
export function parseUsers(text) {
  return (text ?? '').split(',').filter((pair) => pair.includes(':')).map((pair) => {
    const i = pair.indexOf(':');
    return [pair.slice(0, i), pair.slice(i + 1)];
  });
}

// What is wrong in CHAT_USERS, by position only: the text holds the passwords.
export function checkUsers(text) {
  const problems = [];
  const positions = new Map();
  (text ?? '').split(',').forEach((pair, i) => {
    if (!pair.trim()) return;
    const at = `entrada ${i + 1}`;
    if (!pair.includes(':')) return problems.push(`${at}: falta o ':' entre usuário e senha (a senha não pode ter vírgula)`);
    const [[name, password]] = parseUsers(pair);
    if (!name.trim() || !password) return problems.push(`${at}: usuário ou senha em branco`);
    const first = positions.get(normal(name));
    if (first) problems.push(`entradas ${first} e ${i + 1}: usuário repetido`);
    else positions.set(normal(name), i + 1);
    if (password.length < MIN_PASSWORD) problems.push(`${at}: senha com menos de ${MIN_PASSWORD} caracteres`);
  });
  return { count: positions.size, problems };
}

// Whether the page was opened by an address that is ours. A hostile site can point its own name at this
// server (DNS rebinding), but never an IP address or localhost.
export function knownHost(host, allowed) {
  try {
    const { hostname } = new URL(`http://${host}`);
    return hostname === 'localhost' || isIP(hostname.replace(/^\[|\]$/g, '')) > 0 || hostname === allowed?.trim().toLowerCase();
  } catch {
    return false;
  }
}

export const isLoopback = (ip) => ip === 'localhost' || ip === '::1' || /^127\./.test(ip);

// Whether a request that changes something came from the chat's own page.
// Browsers send Sec-Fetch-Site only over HTTPS or on localhost; it comes first because proxies may rewrite Host.
export function sameOrigin({ 'sec-fetch-site': site, origin, host }) {
  if (site !== undefined) return site === 'same-origin' || site === 'none';
  // Neither header: not a browser, so there is no one else's cookie to abuse.
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Keeps only user/assistant text: the browser cannot forge system messages or Qualys results,
// and old query results are not paid for again on every question.
export function parseMessages(input) {
  if (!Array.isArray(input)) return null;
  const messages = input
    .filter((m) => m?.role === 'user' || m?.role === 'assistant')
    .map((m) => ({
      role: m.role,
      content: (Array.isArray(m.parts) ? m.parts : [])
        .filter((p) => p?.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n\n')
        .trim(),
    }))
    .filter((m) => m.content);
  return messages.at(-1)?.role === 'user' ? messages : null;
}
