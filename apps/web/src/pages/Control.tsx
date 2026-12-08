/**
 * Control panel for the wall's owner: arrange the screens and choose what they show.
 */
import { useEffect, useState } from 'react';
import { api, tokens, type ServerInfo } from '../api';
import { navigate } from '../router';
import { useWall } from '../useWall';
import { LayoutEditor, type Selection } from './LayoutEditor';
import { Inspector } from './Inspector';
import { ContentPanel } from './ContentPanel';
import { ConnectPanel } from './ConnectPanel';
import { Logo } from './Home';

type Tab = 'content' | 'screen' | 'connect';

export function Control({ code }: { code: string }) {
  // A control link can carry the token in the hash: /w/CODE/control#t=TOKEN
  const [token, setToken] = useState(() => {
    const fromHash = new URLSearchParams(location.hash.slice(1)).get('t');
    if (fromHash) {
      tokens.set(code, fromHash);
      history.replaceState(null, '', location.pathname);
    }
    return tokens.get(code);
  });

  if (!token) return <TokenPrompt code={code} onToken={(t) => (tokens.set(code, t), setToken(t))} />;
  return <ControlPanel code={code} token={token} onBadToken={() => (tokens.forget(code), setToken(null))} />;
}

function ControlPanel({ code, token, onBadToken }: { code: string; token: string; onBadToken: () => void }) {
  const wall = useWall(code, () => ({ type: 'hello', role: 'control', token }));
  const { state, send, clock } = wall;
  const [selected, setSelected] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>('content');
  const [singleMode, setSingleMode] = useState(false);
  const [info, setInfo] = useState<ServerInfo | null>(null);

  useEffect(() => {
    api.info().then(setInfo, () => {});
  }, []);

  useEffect(() => {
    if (selected) setTab('screen');
  }, [selected?.id]);

  useEffect(() => {
    if (state && Object.keys(state.displays).length === 0) setTab('connect');
  }, [!!state]);

  if (wall.fatal) {
    return (
      <div className="screen-msg">
        <h1>Cannot control wall {code}</h1>
        <p>{wall.error}</p>
        <button className="primary" onClick={onBadToken}>
          Enter another token
        </button>
      </div>
    );
  }
  if (!state) return <div className="screen-msg">Connecting to wall {code}…</div>;

  const displays = Object.values(state.displays);
  const online = displays.filter((d) => d.online).length;

  return (
    <div className="control">
      <header className="topbar">
        <a href="/" className="brand" onClick={(e) => (e.preventDefault(), navigate('/'))}>
          <Logo size={28} />
          <span>Kashi</span>
        </a>
        <input
          className="wall-name"
          defaultValue={state.name}
          key={state.name}
          onBlur={(e) => e.target.value.trim() && e.target.value !== state.name && send({ type: 'wall.rename', name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <div className="code-pill" title="Join code for screens">
          {code}
        </div>
        <div className="status">
          <span className={`dot ${wall.status === 'open' ? 'ok' : 'bad'}`} />
          {online}/{displays.length} screens online
        </div>
        <div className="spacer" />
        <button onClick={() => send({ type: 'identify' })} disabled={displays.length === 0}>
          Identify screens
        </button>
      </header>

      <main className="control-main">
        <section className="editor-wrap">
          <LayoutEditor state={state} clock={clock} send={send} selected={selected} onSelect={setSelected} singleMode={singleMode} />
          <div className="editor-bar">
            <label className="check">
              <input type="checkbox" checked={singleMode} onChange={(e) => setSingleMode(e.target.checked)} />
              Move single monitors
            </label>
            <span className="hint">
              Drag a monitor to move its PC (hold Shift for just that monitor). Edges snap, hold Alt to disable. Arrow keys
              nudge by 1 mm (Shift: 10 mm).
            </span>
          </div>
        </section>

        <aside className="sidebar">
          <nav className="tabs">
            <button className={tab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>
              Content
            </button>
            <button className={tab === 'screen' ? 'active' : ''} onClick={() => setTab('screen')}>
              Monitor
            </button>
            <button className={tab === 'connect' ? 'active' : ''} onClick={() => setTab('connect')}>
              Add screens
            </button>
          </nav>
          <div className="tab-body">
            {tab === 'content' && <ContentPanel state={state} send={send} clock={clock} code={code} token={token} info={info} />}
            {tab === 'screen' && <Inspector state={state} send={send} selected={selected} onSelect={setSelected} />}
            {tab === 'connect' && <ConnectPanel code={code} token={token} info={info} />}
          </div>
        </aside>
      </main>
    </div>
  );
}

function TokenPrompt({ code, onToken }: { code: string; onToken: (t: string) => void }) {
  const [t, setT] = useState('');
  return (
    <div className="screen-msg">
      <h1>Control wall {code}</h1>
      <p>This browser does not have the owner key for this wall. Open the control link from the device that created it, or paste the key.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const v = t.trim();
          const m = v.match(/#t=([^&]+)/);
          if (v) onToken(m ? decodeURIComponent(m[1]) : v);
        }}
      >
        <input placeholder="Owner key or control link" value={t} onChange={(e) => setT(e.target.value)} />
        <button className="primary">Continue</button>
      </form>
    </div>
  );
}
