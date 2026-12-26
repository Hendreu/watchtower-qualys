import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useLayoutEffect, useRef, useState } from 'react';
import { Answer, Query } from './Evidence.jsx';
import { Icon } from './Icon.jsx';
import { api } from './api.js';
import { isTool, progressText, SOURCES, textOnly } from './tools.js';
import './chat.css';

// The server says in plain text when it refuses a question for passing a limit.
async function ask(url, options) {
  const res = await api(url, options);
  if (![413, 429].includes(res.status) || !res.headers.get('content-type')?.startsWith('text/plain')) return res;
  throw Object.assign(new Error(await res.text()), { refusal: true });
}

const transport = new DefaultChatTransport({
  api: '/api/chat',
  fetch: ask,
  // The server ignores query results; sending them back would pass its 2 MB limit and block every retry.
  prepareSendMessagesRequest: ({ id, messages, body }) => ({ body: { ...body, id, messages: messages.map(textOnly) } }),
});

const SUGGESTIONS = [
  ['qualys_db', 'Quais times têm mais vulnerabilidades críticas em aberto?'],
  ['qualys', 'O que é a CVE-2021-44228 e como corrigir?'],
  ['falcon', 'Quais domain controllers estão no Falcon?'],
  ['guardicore', 'Quais incidentes o Guardicore teve nas últimas 24 horas?'],
];

const NOTICES = {
  error: ['A resposta não chegou ao fim', 'Sua pergunta continua aqui. Tente de novo ou escolha outro modelo antes.'],
  empty: ['Esta pergunta ficou sem resposta', 'Tente de novo com o modelo selecionado.'],
  cut: ['Resposta interrompida', 'O texto acima pode estar incompleto.'],
};

const hasText = (part) => part.type === 'text' && part.text.trim() !== '';

// A turn is a question plus every assistant message up to the next question.
function toTurns(messages) {
  const turns = [];
  for (const m of messages) {
    if (m.role === 'user' || !turns.length) turns.push({ id: m.id, question: '', parts: [] });
    const turn = turns.at(-1);
    if (m.role === 'user') turn.question = m.parts.filter(hasText).map((p) => p.text).join('\n');
    else turn.parts.push(...m.parts);
  }
  return turns;
}

function Turn({ question, parts, busy, children }) {
  const long = question.length > 400;
  return (
    <article className="turn">
      {question && <div className="ask"><h2 className={long ? 'long' : undefined} tabIndex={long ? 0 : undefined}>{question}</h2></div>}
      {parts.map((p, i) => {
        if (isTool(p)) return <Query key={p.toolCallId} part={p} busy={busy} />;
        return hasText(p) && <div key={i} className="answer"><Answer text={p.text} /></div>;
      })}
      {children}
    </article>
  );
}

export default function Chat({ chat, models, model, onModel, onReloadModels, onSave, fieldRef }) {
  const [input, setInput] = useState('');
  const [finished, setFinished] = useState(false);
  const log = useRef(null);
  const { messages, sendMessage, status, error, stop, regenerate } = useChat({
    id: chat.id,
    messages: chat.messages,
    transport,
    throttle: 50,
    onFinish: ({ messages, finishReason }) => {
      setFinished(finishReason === 'stop');
      onSave(chat.id, messages, finishReason !== 'stop');
    },
  });
  const busy = status === 'submitted' || status === 'streaming';
  const turns = toTurns(messages);
  const parts = turns.at(-1)?.parts ?? [];
  const notice = busy ? null
    : status === 'error' ? 'error'
    : !parts.some(hasText) ? 'empty'
    : chat.unfinished ? 'cut' : null;

  const toTop = () => {
    const last = log.current?.lastElementChild; // no log in a new chat
    if (last) log.current.scrollTop = last.offsetTop;
  };
  useLayoutEffect(toTop, []);
  useLayoutEffect(() => {
    if (!busy) return;
    // Saved as unfinished from the start: a reload mid-answer runs no code.
    onSave(chat.id, messages, true);
    toTop();
  }, [busy]);

  function send(text) {
    if (!text.trim() || busy || !model) return false;
    sendMessage({ text }, { body: { model } });
    return true;
  }
  const submit = () => { if (send(input)) setInput(''); };
  const focusField = () => fieldRef.current?.focus();

  return (
    <main className={turns.length ? 'chat' : 'chat start'}>
      {!turns.length ? <h2>O que você quer saber do ambiente?</h2> : (
        <div className="log" ref={log} tabIndex={0} role="region" aria-label="Conversa">
          {turns.map((turn, i) => {
            const last = i === turns.length - 1;
            return (
              <Turn key={turn.id} question={turn.question} parts={turn.parts} busy={busy && last}>
                {last && (
                  <p role="status" className={busy ? 'status' : 'sr'}>
                    {busy ? progressText(parts) : finished && 'Resposta concluída'}
                  </p>
                )}
                {last && notice && (
                  <div className="notice" role={notice === 'error' ? 'alert' : undefined}>
                    <div>
                      <strong>{NOTICES[notice][0]}</strong>
                      <p>{(notice === 'error' && error?.refusal && error.message) || NOTICES[notice][1]}</p>
                    </div>
                    <button className="line" type="button" disabled={!model} onClick={() => { regenerate({ body: { model } }); focusField(); }}>
                      Tentar de novo
                    </button>
                  </div>
                )}
              </Turn>
            );
          })}
        </div>
      )}
      <form className="dock" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <textarea
          ref={fieldRef}
          rows={1}
          value={input}
          placeholder="Pergunte sobre um host, uma CVE ou um incidente"
          aria-label="Pergunta"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {models?.length === 0 ? (
          <div className="nomodel" role="alert">
            Não consegui carregar os modelos.
            <button className="line" type="button" onClick={onReloadModels}>Tentar de novo</button>
          </div>
        ) : (
          <div className="row">
            <select value={model} disabled={!models} onChange={(e) => onModel(e.target.value)} aria-label="Modelo">
              {models ? models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>) : <option value="">Carregando modelos</option>}
            </select>
            {/* The keys keep a click on one button from landing on the other. */}
            {busy
              ? <button key="stop" className="tap go" type="button" aria-label="Parar" onClick={() => { stop(); focusField(); }}><Icon name="stop" /></button>
              : <button key="send" className="tap go" type="submit" aria-label="Enviar" disabled={!input.trim() || !model}><Icon name="send" /></button>}
          </div>
        )}
      </form>
      {!turns.length && (
        <div className="suggestions">
          {SUGGESTIONS.map(([source, text]) => (
            <button key={source} type="button" disabled={!model} onClick={() => { send(text); focusField(); }}>
              {text}<span>{SOURCES[source]}</span>
            </button>
          ))}
        </div>
      )}
    </main>
  );
}
