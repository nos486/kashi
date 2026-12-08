import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, session, type Me } from './api';

export function useSession(): string | null {
  return useSyncExternalStore(session.subscribe, session.get);
}

/** The logged-in admin, or null. Checks the stored session with the server once. */
export function useMe(): { me: Me | null; loading: boolean; refresh: () => void; setMe: (m: Me) => void } {
  const s = useSession();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(!!s);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!s) {
      setMe(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    api.me().then(
      (m) => (setMe(m), setLoading(false)),
      () => (setMe(null), setLoading(false)),
    );
  }, [s, tick]);
  return { me, loading, refresh: () => setTick((t) => t + 1), setMe };
}

export function LoginForm({ onDone }: { onDone?: (me: Me) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await api.login(username.trim(), password);
          session.set(r.session);
          onDone?.({ username: r.username, defaultPassword: r.defaultPassword });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Admin login</h2>
      <p>Log in to create walls, control them and manage this server.</p>
      <input placeholder="Username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
      <input type="password" placeholder="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={busy || !username || !password}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}

export function AccountForm({ me, onSaved, onClose }: { me: Me; onSaved: (m: Me) => void; onClose: () => void }) {
  const [username, setUsername] = useState(me.username);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const mismatch = next !== repeat;
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          const m = await api.changeAccount(current, username.trim(), next);
          setDone(true);
          setCurrent('');
          setNext('');
          setRepeat('');
          onSaved(m);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <h2>Admin account</h2>
      <label className="field">
        Username
        <input value={username} autoComplete="username" onChange={(e) => (setUsername(e.target.value), setDone(false))} />
      </label>
      <label className="field">
        New password <span className="muted small">(leave empty to keep it)</span>
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => (setNext(e.target.value), setDone(false))} />
      </label>
      <label className="field">
        Repeat new password
        <input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
      </label>
      <label className="field">
        Current password
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      {mismatch && repeat && <p className="error">The new passwords do not match.</p>}
      {error && <p className="error">{error}</p>}
      {done && <p className="ok-text">Saved. Other devices were logged out if the password changed.</p>}
      <div className="row">
        <button className="primary" disabled={!current || mismatch}>
          Save
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </form>
  );
}
