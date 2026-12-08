import { useEffect, useState } from 'react';
import { normalizeCode } from '@kashi/core';
import { api, tokens, type ServerInfo } from '../api';
import { navigate } from '../router';

export function Home() {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = tokens.walls();

  useEffect(() => {
    api.info().then(setInfo, (e) => setInfoError(String(e.message ?? e)));
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const w = await api.createWall(name.trim());
      tokens.set(w.code, w.token);
      navigate(`/w/${w.code}/control`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const join = async (e: React.FormEvent) => {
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
  };

  return (
    <div className="home">
      <header className="home-header">
        <Logo />
        <div>
          <h1>Kashi</h1>
          <p className="tagline">Many screens, one picture. Turn the monitors of several PCs into one video wall.</p>
        </div>
      </header>

      {infoError && <p className="error">Cannot reach the Kashi server: {infoError}</p>}
      {error && <p className="error">{error}</p>}

      <div className="home-grid">
        <form className="card" onSubmit={join}>
          <h2>Use this window as a screen</h2>
          <p>Open this page on every monitor, enter the wall code and go fullscreen.</p>
          <input
            className="code-input"
            placeholder="CODE"
            value={code}
            maxLength={12}
            onChange={(e) => setCode(normalizeCode(e.target.value))}
            autoFocus
          />
          <button className="primary" disabled={!code}>
            Join wall
          </button>
        </form>

        <form className="card" onSubmit={create}>
          <h2>Create a wall</h2>
          <p>You will get a code for the screens and a control panel to arrange them and choose what they show.</p>
          <input placeholder="Wall name (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create wall'}
          </button>
        </form>

        {mine.length > 0 && (
          <div className="card">
            <h2>Your walls</h2>
            <ul className="wall-list">
              {mine.map((c) => (
                <li key={c}>
                  <code>{c}</code>
                  <a href={`/w/${c}/control`} onClick={(e) => (e.preventDefault(), navigate(`/w/${c}/control`))}>
                    Control
                  </a>
                  <a href={`/w/${c}/screen`} onClick={(e) => (e.preventDefault(), navigate(`/w/${c}/screen`))}>
                    Screen
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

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
