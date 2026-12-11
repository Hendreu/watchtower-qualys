import { generateId } from 'ai';
import { useEffect, useState } from 'react';
import Chat from './Chat.jsx';

const newChat = () => ({ id: generateId(), title: 'Nova conversa', messages: [] });

function loadChats() {
  try {
    const saved = JSON.parse(localStorage.getItem('chats'));
    if (saved?.length) return saved;
  } catch {}
  return [newChat()];
}

const textOnly = (m) => ({ ...m, parts: m.parts.filter((p) => p.type === 'text') });

export default function App() {
  const [chats, setChats] = useState(loadChats);
  const [activeId, setActiveId] = useState(chats[0].id);
  const [models, setModels] = useState([]);
  const [model, setModel] = useState('');
  const active = chats.find((c) => c.id === activeId) ?? chats[0];

  useEffect(() => {
    fetch('/api/models')
      .then((r) => r.json())
      .then((list) => {
        setModels(list);
        setModel(list[0].id);
      });
  }, []);

  useEffect(() => {
    try {
      // Query results stay out of the browser storage: only the conversation text is saved.
      localStorage.setItem('chats', JSON.stringify(chats.map((c) => ({ ...c, messages: c.messages.map(textOnly) }))));
    } catch (e) {
      console.warn('Histórico não salvo', e);
    }
  }, [chats]);

  function save(id, messages) {
    const title = messages[0].parts.find((p) => p.type === 'text')?.text.slice(0, 60) ?? 'Conversa';
    setChats((all) => all.map((c) => (c.id === id ? { ...c, title, messages } : c)));
  }

  function create() {
    const empty = chats.find((c) => !c.messages.length) ?? newChat();
    setChats((all) => [empty, ...all.filter((c) => c.id !== empty.id)]);
    setActiveId(empty.id);
  }

  function remove(id) {
    const rest = chats.filter((c) => c.id !== id);
    setChats(rest.length ? rest : [newChat()]);
  }

  return (
    <div className="app">
      <aside>
        <h1>Qualys Chat</h1>
        <button className="new" onClick={create}>+ Nova conversa</button>
        <nav aria-label="Conversas">
          {chats.map((c) => (
            <div key={c.id} className={c.id === active.id ? 'item active' : 'item'}>
              <button onClick={() => setActiveId(c.id)} aria-current={c.id === active.id}>{c.title}</button>
              <button className="delete" onClick={() => remove(c.id)} aria-label={`Apagar ${c.title}`}>×</button>
            </div>
          ))}
        </nav>
        <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Modelo">
          {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </aside>
      <Chat key={active.id} chat={active} model={model} onSave={save} />
    </div>
  );
}
