import { generateId } from 'ai';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import './app.css';
import Chat from './Chat.jsx';
import { Icon } from './Icon.jsx';
import { mergeChats, textOnly } from './tools.js';

const newChat = () => ({ id: generateId(), title: 'Nova conversa', messages: [] });
const isPart = (p) => typeof p?.type === 'string' && (p.type !== 'text' || typeof p.text === 'string');
const isChat = (c) => c?.id && typeof c.title === 'string' && Array.isArray(c.messages) && c.messages.every((m) => Array.isArray(m?.parts) && m.parts.every(isPart));

// Each login has its own history in this browser. 'chats' is from before there were logins: the first to enter keeps it.
const keyOf = (email) => `chats:${email}`;
// The logins ended in @demo.local for a short time.
const oldKeyOf = (email) => keyOf(`${email}@demo.local`);

function loadChats(email) {
  try {
    const stored = localStorage.getItem(keyOf(email)) ?? localStorage.getItem(oldKeyOf(email)) ?? localStorage.getItem('chats');
    const saved = JSON.parse(stored).filter(isChat);
    if (saved.length) return saved;
  } catch {}
  return [newChat()];
}

export default function App({ email }) {
  const [chats, setChats] = useState(() => loadChats(email));
  const [activeId, setActiveId] = useState(chats[0].id);
  const [models, setModels] = useState(null);
  const [model, setModel] = useState('');
  const panel = useRef(null);
  const field = useRef(null);
  const synced = useRef(new WeakSet()); // lists that the browser storage already has
  const erased = useRef(false);
  const active = chats.find((c) => c.id === activeId) ?? chats[0];

  async function loadModels() {
    setModels(null);
    try {
      const r = await api('/api/models');
      const list = await r.json();
      if (!r.ok || !list.length || !list.every((m) => m.id)) throw new Error('invalid model list');
      setModels(list);
      setModel(list[0].id);
    } catch {
      setModels([]); // the dock shows the failure
    }
  }

  useEffect(() => { loadModels(); }, []);

  useEffect(() => {
    if (erased.current || synced.current.has(chats)) return;
    try {
      // Query results stay out of the browser storage: only the conversation text is saved.
      localStorage.setItem(keyOf(email), JSON.stringify(chats.map((c) => ({ ...c, messages: c.messages.map(textOnly) }))));
      synced.current.add(chats);
      localStorage.removeItem('chats');
      localStorage.removeItem(oldKeyOf(email)); // or its deleted chats would come back
    } catch (e) {
      console.warn('Histórico não salvo', e);
    }
  }, [chats]);

  useEffect(() => {
    function follow({ key, newValue }) {
      if (key !== keyOf(email) || newValue === null) return;
      let incoming;
      try {
        incoming = JSON.parse(newValue).filter(isChat);
      } catch {
        return;
      }
      const empty = newChat();
      setActiveId(active.id); // it may be only the first of the list, and the order can change
      setChats((all) => {
        const merged = mergeChats(all, incoming, active.id);
        const next = merged.length ? merged : [empty];
        // Saving it back would make the tabs answer each other forever.
        if (synced.current.has(all)) synced.current.add(next);
        return next;
      });
    }
    addEventListener('storage', follow);
    return () => removeEventListener('storage', follow);
  }, [active.id]);

  useEffect(() => {
    // Deleting the current chat also changes the id, but the list stays open and keeps the focus.
    if (!panel.current.matches(':popover-open')) field.current?.focus();
  }, [active.id]);

  // Also called after the chat was closed or deleted: it must never add a chat back.
  function save(id, messages, unfinished) {
    const question = messages.find((m) => m.role === 'user');
    const title = question?.parts.find((p) => p.type === 'text')?.text.slice(0, 120) ?? 'Conversa';
    setChats((all) => all.map((c) => (c.id === id ? { ...c, title, messages, unfinished } : c)));
  }

  async function logout() {
    const erase = confirm('Apagar as conversas salvas neste navegador?\n\nOK: apaga e sai.\nCancelar: sai e mantém as conversas.');
    const r = await api('/api/logout', { method: 'POST' }).catch(() => null);
    if (!r?.ok) return alert('Não consegui sair. Tente de novo.');
    if (erase) {
      erased.current = true; // a save still waiting must not write them again
      localStorage.removeItem(keyOf(email));
      localStorage.removeItem(oldKeyOf(email));
    }
    dispatchEvent(new Event('signedout'));
  }

  function open(id) {
    panel.current.hidePopover(); // first: it moves the focus
    setActiveId(id);
    field.current?.focus(); // same chat: no remount, so the effect does not run
  }

  function create() {
    const empty = chats.find((c) => !c.messages.length) ?? newChat();
    setChats((all) => [empty, ...all.filter((c) => c.id !== empty.id)]);
    open(empty.id);
  }

  function remove(id) {
    const empty = newChat();
    setChats((all) => {
      const rest = all.filter((c) => c.id !== id);
      return rest.length ? rest : [empty];
    });
    panel.current.focus();
  }

  return (
    <div className="app">
      <nav className="side" id="chats" popover="auto" tabIndex={-1} ref={panel} aria-label="Conversas">
        <div className="brand">Watchtower</div>
        <button type="button" className="new" onClick={create}><Icon name="plus" />Nova conversa</button>
        <h2>Recentes</h2>
        <ul>
          {chats.map((c) => (
            <li key={c.id} className={c.id === active.id ? 'current' : undefined}>
              <button type="button" className="open" onClick={() => open(c.id)} aria-current={c.id === active.id ? 'true' : undefined}>{c.title}</button>
              <button type="button" className="tap" onClick={() => remove(c.id)} aria-label={`Apagar ${c.title}`}><Icon name="close" /></button>
            </li>
          ))}
        </ul>
        <div className="account">
          <span title={email}>{email}</span>
          <button type="button" className="line" onClick={logout}>Sair</button>
        </div>
      </nav>
      <div className="page">
        <header className={active.messages.length ? 'bar' : 'bar empty'}>
          <button type="button" className="tap" popoverTarget="chats" aria-label="Conversas"><Icon name="menu" /></button>
          <h1>{active.title}</h1>
          <button type="button" className="tap" onClick={create} aria-label="Nova conversa"><Icon name="plus" /></button>
        </header>
        <Chat key={active.id} chat={active} models={models} model={model} onModel={setModel} onReloadModels={loadModels} onSave={save} fieldRef={field} />
      </div>
    </div>
  );
}
