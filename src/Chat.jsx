import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const transport = new DefaultChatTransport({ api: '/api/chat' });

const SUGGESTIONS = [
  'Quantos ativos temos no Qualys?',
  'Quais são os 5 ativos com maior risco?',
  'O que é a CVE-2021-44228 e como corrigir?',
  'Mostre os últimos jobs de patch',
];

const isTool = (p) => p.type === 'dynamic-tool' || p.type.startsWith('tool-');

function Part({ part, role }) {
  if (isTool(part)) {
    const name = part.toolName ?? part.type.slice(5);
    const state = { 'output-available': '✓', 'output-error': '✕' }[part.state] ?? '…';
    return <div className="tool">{state} Qualys: {name}</div>;
  }
  if (part.type !== 'text') return null;
  if (role === 'user') return <p>{part.text}</p>;
  // A remote image URL could leak Qualys data, so images never load.
  return <Markdown remarkPlugins={[remarkGfm]} disallowedElements={['img']}>{part.text}</Markdown>;
}

export default function Chat({ chat, model, onSave }) {
  const [input, setInput] = useState('');
  const end = useRef(null);
  const { messages, sendMessage, status, stop, error, regenerate } = useChat({
    id: chat.id,
    messages: chat.messages,
    transport,
    onFinish: ({ messages }) => onSave(chat.id, messages),
  });
  const busy = status === 'submitted' || status === 'streaming';

  useEffect(() => {
    if (status === 'submitted') onSave(chat.id, messages);
  }, [status]);

  useEffect(() => {
    end.current.scrollIntoView();
  }, [messages, status]);

  function send(text) {
    if (!text.trim() || busy || !model) return;
    sendMessage({ text }, { body: { model } });
    setInput('');
  }

  return (
    <main>
      <div className="messages">
        {!messages.length && (
          <div className="welcome">
            <h2>O que você quer saber do Qualys?</h2>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`message ${m.role}`}>
            {m.parts.map((p, i) => <Part key={i} part={p} role={m.role} />)}
          </div>
        ))}
        <div role="status">{busy && <span className="thinking">Pensando…</span>}</div>
        {error && (
          <div className="error" role="alert">
            Não consegui responder. <button onClick={() => regenerate({ body: { model } })}>Tentar de novo</button>
          </div>
        )}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea
          rows={2}
          autoFocus
          value={input}
          placeholder="Pergunte sobre o Qualys"
          aria-label="Mensagem"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(input);
            }
          }}
        />
        {busy
          ? <button type="button" onClick={stop}>Parar</button>
          : <button disabled={!input.trim()}>Enviar</button>}
      </form>
    </main>
  );
}
