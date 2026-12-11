import { createHash, timingSafeEqual } from 'node:crypto';

const hash = (text) => createHash('sha256').update(text).digest();

export function validLogin(header, user, password) {
  if (!user || !password) return false;
  const expected = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
  return timingSafeEqual(hash(header ?? ''), hash(expected));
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
