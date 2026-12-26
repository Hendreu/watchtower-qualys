import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './base.css';
import App from './App.jsx';
import Login from './Login.jsx';

// Tells the other tabs that the login changed; each one then asks the server.
const tabs = new BroadcastChannel('watchtower-session');

function Root() {
  const [email, setEmail] = useState(); // undefined: still checking; null: signed out
  const latest = useRef(0); // an older answer must not undo a newer login or sign-out

  function change(next) {
    latest.current++;
    setEmail(next);
    tabs.postMessage('changed');
  }

  async function recheck() {
    const turn = ++latest.current;
    try {
      const r = await fetch('/api/session');
      const next = r.status === 401 ? null : r.status === 200 ? (await r.json()).email : undefined;
      if (next !== undefined && turn === latest.current) setEmail(next);
    } catch {} // a short outage must not unmount a running answer
  }

  useEffect(() => {
    const signedOut = () => change(null);
    const visible = () => { if (document.visibilityState === 'visible') recheck(); };
    addEventListener('signedout', signedOut);
    addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', visible);
    tabs.addEventListener('message', recheck);
    const first = (next) => setEmail((now) => (now === undefined ? next : now));
    fetch('/api/session')
      .then((r) => (r.ok ? r.json() : { email: null }))
      .then((session) => first(session.email), () => first(null));
    return () => {
      removeEventListener('signedout', signedOut);
      removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', visible);
      tabs.removeEventListener('message', recheck);
    };
  }, []);

  if (email === undefined) return null;
  return email ? <App key={email} email={email} /> : <Login onLogin={change} />;
}

createRoot(document.getElementById('root')).render(<Root />);
