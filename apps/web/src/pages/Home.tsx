import { useCallback, useEffect, useState } from 'react';
import { normalizeCode } from '@kashi/core';
import { api, session, type Me, type ServerInfo, type WallSummary } from '../api';
import { AccountForm, LoginForm, useMe } from '../auth';
import { navigate } from '../router';

export function Home() {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const { me, loading, setMe } = useMe();

  useEffect(() => {
    api.info().then(setInfo, (e) => setInfoError(String(e.message ?? e)));
  }, []);

  return (
    <div className="home">
      <header className="home-header">
        <Logo />
        <div className="grow">
          <h1>Kashi</h1>
          <p className="tagline">Many screens, one picture. Turn the monitors of several PCs into one video wall.</p>
        </div>
        {me && (
          <button
            onClick={async () => {
              await api.logout().catch(() => {});
              session.set(null);
            }}
          >
            Log out {me.username}
          </button>
        )}
      </header>

      {infoError && <p className="error">Cannot reach the Kashi server: {infoError}</p>}

      {loading ? (
        <p className="muted">Loading…</p>
      ) : me ? (
        <Dashboard me={me} setMe={setMe} />
      ) : (
        <div className="home-grid">
          <JoinCard />
          <LoginForm onDone={setMe} />
        </div>
      )}

      <footer className="home-footer">
        {info && (
          <span>
            {info.mode === 'lan' ? 'LAN server' : 'Online server'} · v{info.version}
          </span>
        )}
        <a href="https://github.com/nos486/kashi" target="_blank" rel="noreferrer">
          Free and open source on GitHub
        </a>
      </footer>
    </div>
  );
}

/** Screens join with the wall code only, no login needed on every monitor. */
function JoinCard() {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        const c = normalizeCode(code);
        if (!c) return;
        setError(null);
        try {
          await api.wall(c);
          navigate(`/w/${c}/screen`);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <h2>Use this window as a screen</h2>
      <p>Open this page on every monitor, enter the wall code and go fullscreen.</p>
      <input className="code-input" placeholder="CODE" value={code} maxLength={12} onChange={(e) => setCode(normalizeCode(e.target.value))} />
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!code}>
        Join wall
      </button>
    </form>
  );
}

function Dashboard({ me, setMe }: { me: Me; setMe: (m: Me) => void }) {
  const [walls, setWalls] = useState<WallSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [account, setAccount] = useState(me.defaultPassword);

  const load = useCallback(() => {
    api.walls().then(setWalls, (e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const w = await api.createWall(name.trim());
      navigate(`/w/${w.code}/control`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (code: string) => {
    setError(null);
    try {
      await api.deleteWall(code);
      setConfirm(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="dashboard">
      {me.defaultPassword && (
        <div className="banner">
          You are using the default password. Anyone on the network can log in with it, so change it now.
        </div>
      )}
      {error && <p className="error">{error}</p>}

      <div className="home-grid">
        <form className="card" onSubmit={create}>
          <h2>Create a wall</h2>
          <p>You get a code for the screens and a panel to arrange them and choose what they show.</p>
          <input placeholder="Wall name (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create wall'}
          </button>
        </form>
        {account ? (
          <AccountForm me={me} onSaved={setMe} onClose={() => setAccount(false)} />
        ) : (
          <JoinCard />
        )}
      </div>

      <div className="card walls-card">
        <div className="row">
          <h2 className="grow">Walls</h2>
          {!account && <button onClick={() => setAccount(true)}>Account settings</button>}
        </div>
        {walls === null ? (
          <p className="muted">Loading…</p>
        ) : walls.length === 0 ? (
          <p className="muted">No walls yet. Create one above.</p>
        ) : (
          <table className="walls-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Code</th>
                <th>Screens</th>
                <th>Created</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {walls.map((w) => (
                <tr key={w.code}>
                  <td>{w.name}</td>
                  <td>
                    <code>{w.code}</code>
                  </td>
                  <td>{w.displays === undefined ? '–' : `${w.online ?? 0} / ${w.displays} online`}</td>
                  <td className="muted">{new Date(w.createdAt).toLocaleDateString()}</td>
                  <td className="actions">
                    {confirm === w.code ? (
                      <>
                        <span className="warn small">Delete for good, with its uploads?</span>
                        <button className="danger" onClick={() => remove(w.code)}>
                          Delete
                        </button>
                        <button onClick={() => setConfirm(null)}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button className="primary" onClick={() => navigate(`/w/${w.code}/control`)}>
                          Control
                        </button>
                        <button onClick={() => navigate(`/w/${w.code}/screen`)}>Screen</button>
                        <button className="danger" onClick={() => setConfirm(w.code)}>
                          Delete
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function Logo({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect x="2" y="6" width="13" height="9" rx="1.5" fill="#e74c3c" />
      <rect x="17" y="6" width="13" height="9" rx="1.5" fill="#3498db" />
      <rect x="2" y="17" width="13" height="9" rx="1.5" fill="#2ecc71" />
      <rect x="17" y="17" width="13" height="9" rx="1.5" fill="#f1c40f" />
    </svg>
  );
}
