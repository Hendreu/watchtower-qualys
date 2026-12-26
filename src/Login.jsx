import { useState } from 'react';
import './login.css';

export default function Login({ onLogin }) {
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    setFailure('');
    setBusy(true);
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      if (res.ok) return onLogin((await res.json()).email);
      setFailure([400, 401, 429].includes(res.status) ? await res.text() : 'O servidor não respondeu. Tente de novo.');
      form.elements.password.select();
    } catch {
      setFailure('O servidor não respondeu. Tente de novo.');
    }
    setBusy(false);
  }

  return (
    <main className="login">
      <form onSubmit={submit}>
        <h1>Watchtower</h1>
        <p>Entre para consultar o ambiente.</p>
        <label>Usuário<input name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus /></label>
        <label>Senha<input name="password" type="password" autoComplete="current-password" required /></label>
        <p className="failure" role="alert">{failure}</p>
        <button disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
      </form>
    </main>
  );
}
