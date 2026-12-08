/**
 * Control panel for the wall's owner: arrange the screens and choose what they show.
 */
import { useEffect, useState } from 'react';
import { api, type ServerInfo } from '../api';
import { LoginForm, useSession } from '../auth';
import { navigate } from '../router';
import { useWall } from '../useWall';
import { LayoutEditor, type Selection } from './LayoutEditor';
import { Inspector } from './Inspector';
import { ContentPanel } from './ContentPanel';
import { ConnectPanel } from './ConnectPanel';
import { CalibratePanel } from './CalibratePanel';
import { Logo } from './Home';
import { ShareHubContext, useShareHub } from '../rtc';

type Tab = 'content' | 'screen' | 'calibrate' | 'connect';

export function Control({ code }: { code: string }) {
  const sess = useSession();
  if (!sess) {
    return (
      <div className="screen-msg">
        <LoginForm />
      </div>
    );
  }
  return <ControlPanel key={sess} code={code} />;
}

function ControlPanel({ code }: { code: string }) {
  const wall = useWall(code, () => ({ type: 'hello', role: 'control' }), { admin: true });
  const { state, send, clock } = wall;
  const hub = useShareHub(wall);
  const [selected, setSelected] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>('content');
  const [singleMode, setSingleMode] = useState(false);
  const [info, setInfo] = useState<ServerInfo | null>(null);

  useEffect(() => {
    api.info().then(setInfo, () => {});
  }, []);

  useEffect(() => {
    if (selected?.kind === 'display') setTab('screen');
    if (selected?.kind === 'zone') setTab('content');
  }, [selected?.id]);

  // Forget a selected zone or monitor that was deleted.
  useEffect(() => {
    if (!state || !selected) return;
    if (selected.kind === 'zone' && !state.zones.some((z) => z.id === selected.id)) setSelected(null);
    if (selected.kind === 'display' && !state.displays[selected.id]) setSelected(null);
  }, [state, selected]);

  useEffect(() => {
    if (state && Object.keys(state.displays).length === 0) setTab('connect');
  }, [!!state]);

  if (wall.fatal) {
    return (
      <div className="screen-msg">
        <h1>Cannot control wall {code}</h1>
        <p>{wall.error}</p>
        <button className="primary" onClick={() => navigate('/')}>
          Back to walls
        </button>
      </div>
    );
  }
  if (!state) return <div className="screen-msg">Connecting to wall {code}…</div>;

  const displays = Object.values(state.displays);
  const online = displays.filter((d) => d.online).length;

  const mode = tab === 'content' ? 'zones' : 'layout';

  return (
    <ShareHubContext.Provider value={hub}>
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
          <span className="muted small" title="Version of this app"> · build {__KASHI_BUILD__}</span>
        </div>
        <div className="spacer" />
        <button onClick={() => send({ type: 'identify' })} disabled={displays.length === 0}>
          Identify screens
        </button>
      </header>

      <main className="control-main">
        <section className="editor-wrap">
          <LayoutEditor state={state} clock={clock} send={send} selected={selected} onSelect={setSelected} singleMode={singleMode} mode={mode} />
          <div className="editor-bar">
            {mode === 'zones' ? (
              <span className="hint">
                Zones: drag on the wall to draw a zone, drag a zone to move it, drag its yellow handles to resize. Edges
                snap to monitors (Alt disables). To move monitors, open the Monitor tab.
              </span>
            ) : (
              <>
                <label className="check">
                  <input type="checkbox" checked={singleMode} onChange={(e) => setSingleMode(e.target.checked)} />
                  Move single monitors
                </label>
                <span className="hint">
                  Drag a monitor to move its PC (hold Shift for just that monitor). Edges snap, hold Alt to disable. Arrow
                  keys nudge by 1 mm (Shift: 10 mm).
                </span>
              </>
            )}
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
            <button className={tab === 'calibrate' ? 'active' : ''} onClick={() => setTab('calibrate')}>
              Calibrate
            </button>
            <button className={tab === 'connect' ? 'active' : ''} onClick={() => setTab('connect')}>
              Add screens
            </button>
          </nav>
          <div className="tab-body">
            {tab === 'content' && (
              <ContentPanel state={state} send={send} clock={clock} code={code} info={info} selected={selected} onSelect={setSelected} />
            )}
            {tab === 'screen' && <Inspector state={state} send={send} selected={selected} onSelect={setSelected} />}
            {tab === 'calibrate' && <CalibratePanel state={state} send={send} />}
            {tab === 'connect' && <ConnectPanel code={code} info={info} />}
          </div>
        </aside>
      </main>
    </div>
    </ShareHubContext.Provider>
  );
}
