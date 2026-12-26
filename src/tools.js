export const SOURCES = { qualys_db: 'Banco do Qualys', qualys: 'Qualys', falcon: 'CrowdStrike Falcon', guardicore: 'Akamai Guardicore', other: 'Outra fonte' };

export const isTool = (part) => part.type === 'dynamic-tool' || part.type.startsWith('tool-');
export const toolName = (part) => part.toolName ?? part.type.slice(5);

export function sourceOf(name) {
  const own = name.match(/^(qualys_db|falcon|guardicore)_/);
  if (own) return own[1];
  // The Qualys server names most tools by module, without "qualys".
  return /^(qualys|vm|pc|pm|etm|was|tc|ca|cs|csam|fim|edr)_/.test(name) ? 'qualys' : 'other';
}

export const textOnly = (message) => ({ ...message, parts: message.parts.filter((p) => p.type === 'text') });

const LINK_HOSTS = new Set([
  'nvd.nist.gov', 'www.cve.org', 'cve.org', 'www.cisa.gov', 'msrc.microsoft.com', 'access.redhat.com',
  'ubuntu.com', 'security-tracker.debian.org', 'attack.mitre.org',
]);

// 'page': a footnote. 'site': a trusted site. 'text': not clickable, because one click could carry query results out in the address.
export function linkKind(href) {
  if (href.startsWith('#')) return 'page';
  try {
    const { protocol, username, password, port, hostname } = new URL(href);
    return protocol === 'https:' && !username && !password && !port && LINK_HOSTS.has(hostname) ? 'site' : 'text';
  } catch {
    return 'text';
  }
}

// Markdown inside this many quotes or lists overflows the stack or freezes the page.
export const tooNested = (text) => /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))){50}/m.test(text);

// Markdown fills in every missing cell, so a short text can become millions of them and freeze the page.
// Counts by block: a table ends at a blank line, and its rows do not need a '|'.
export function hugeTable(text) {
  let cells = 0;
  let columns = 0;
  let lines = 0;
  for (const line of [...text.split(/\r\n?|\n/), '']) {
    if (/^[ \t]*$/.test(line)) {
      cells += columns * lines;
      columns = lines = 0;
    } else {
      lines++;
      columns = Math.max(columns, line.split('|').length - 1);
    }
  }
  return cells > 50_000;
}

// Another tab saved its list: it decides which chats exist. Ours are kept where only we have the query results or the typed text.
export function mergeChats(mine, incoming, activeId) {
  const own = new Map(mine.map((c) => [c.id, c]));
  const merged = incoming.map((c) => {
    const ours = own.get(c.id);
    const same = ours && ours.messages.length === c.messages.length && !ours.unfinished === !c.unfinished;
    return same || (ours && c.id === activeId) ? ours : c;
  });
  const active = own.get(activeId);
  return active && !active.messages.length && !incoming.some((c) => c.id === activeId) ? [active, ...merged] : merged;
}

const names = new Intl.ListFormat('pt-BR');

export function progressText(parts) {
  const last = parts.at(-1);
  if (last?.type === 'text' && last.text.trim()) return '';
  const open = parts.filter((p) => isTool(p) && ['input-streaming', 'input-available'].includes(p.state));
  const sources = new Set(open.map((p) => SOURCES[sourceOf(toolName(p))]));
  return sources.size ? `Consultando ${names.format(sources)}…` : 'Pensando…';
}

export function toolState(part, busy) {
  if (part.state === 'output-error') return 'failed';
  // A failed MCP call arrives as a normal output with isError.
  if (part.state === 'output-available') return part.output?.isError ? 'failed' : 'done';
  return busy ? 'running' : 'stopped';
}

const show = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2)) ?? '';

export function requestText(part) {
  const input = part.input ?? part.rawInput;
  return show(input?.sql ?? input);
}

function countOf(data) {
  if (Array.isArray(data?.linhas)) {
    const n = data.linhas.length;
    return `${n} ${n === 1 ? 'linha' : 'linhas'}${data.incompleto ? ', incompleto' : ''}`;
  }
  return Number.isFinite(data?.returned) && Number.isFinite(data?.total) ? `${data.returned} de ${data.total}` : '';
}

// text: the result ready to show. count: '' when the result does not say.
export function readOutput(output) {
  const texts = Array.isArray(output?.content) ? output.content.filter((c) => c.type === 'text') : [];
  const raw = texts.length ? texts.map((c) => c.text).join('\n') : output;
  if (typeof raw !== 'string') return { text: show(raw), count: countOf(raw) };
  try {
    // Keeps the original digits of numbers JavaScript would round.
    const data = JSON.parse(raw, (key, value, { source }) => (typeof value === 'number' && String(value) !== source ? JSON.rawJSON(source) : value));
    return { text: show(data), count: countOf(data) };
  } catch {
    return { text: raw, count: '' };
  }
}
