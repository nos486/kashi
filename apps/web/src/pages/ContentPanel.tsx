import { useContext, useEffect, useState } from 'react';
import {
  displayRect,
  videoPosition,
  type ClientMessage,
  type ClockSync,
  type Fit,
  type SceneInput,
  type SceneKind,
  type TestPattern,
  type VideoScene,
  type WallState,
  type Zone,
} from '@kashi/core';
import { api, type ServerInfo } from '../api';
import { canShare, randomShareId, ShareHubContext, useHubVersion } from '../rtc';
import { RemoteBrowser } from './RemoteBrowser';
import type { Selection } from './LayoutEditor';
import { NumberField, TextField } from './Inspector';

type Send = (m: ClientMessage) => void;

interface Props {
  state: WallState;
  send: Send;
  clock: ClockSync;
  code: string;
  info: ServerInfo | null;
  selected: Selection;
  onSelect: (s: Selection) => void;
}

const KINDS: { kind: SceneKind; label: string; icon: string }[] = [
  { kind: 'balls', label: 'Balls demo', icon: '●' },
  { kind: 'text', label: 'Text', icon: 'T' },
  { kind: 'image', label: 'Image', icon: '▣' },
  { kind: 'video', label: 'Video', icon: '▶' },
  { kind: 'web', label: 'Web page', icon: '◎' },
  { kind: 'share', label: 'Live share', icon: '⧉' },
  { kind: 'clock', label: 'Clock', icon: '◷' },
  { kind: 'testpattern', label: 'Test pattern', icon: '▦' },
  { kind: 'blank', label: 'Blank', icon: '□' },
];

export function ContentPanel({ state, send, clock, code, info, selected, onSelect }: Props) {
  const zoneId = selected?.kind === 'zone' ? selected.id : undefined;
  const zone = zoneId ? state.zones.find((z) => z.id === zoneId) : undefined;
  const current = zone ? zone.content : state.scene;
  const [kind, setKind] = useState<SceneKind>(current.kind);
  useEffect(() => setKind(current.kind), [zoneId]);
  const show = (scene: SceneInput) => send({ type: 'scene.set', scene, zoneId: zone?.id });
  const cta = zone ? `Show in ${zone.name}` : 'Show on whole wall';
  const formKey = zone?.id ?? 'wall';

  return (
    <div className="panel">
      <ZonesBar state={state} send={send} zone={zone} onSelect={onSelect} />
      {zone && <ZoneDetails zone={zone} send={send} onSelect={onSelect} />}

      <h4>{zone ? `Content of ${zone.name}` : 'Whole-wall content (behind the zones)'}</h4>
      <div className="kind-grid">
        {KINDS.map((k) => (
          <button key={k.kind} className={`kind ${kind === k.kind ? 'active' : ''} ${current.kind === k.kind ? 'live' : ''}`} onClick={() => setKind(k.kind)}>
            <span className="kind-icon">{k.icon}</span>
            {k.label}
          </button>
        ))}
      </div>

      <div key={formKey + kind}>
        {kind === 'balls' && <BallsForm cta={cta} show={show} initial={current.kind === 'balls' ? current : undefined} />}
        {kind === 'text' && <TextForm cta={cta} show={show} initial={current.kind === 'text' ? current : undefined} />}
        {kind === 'image' && <MediaForm cta={cta} kind="image" show={show} code={code} info={info} />}
        {kind === 'video' && <MediaForm cta={cta} kind="video" show={show} code={code} info={info} />}
        {kind === 'web' && <WebForm cta={cta} show={show} initial={current.kind === 'web' ? current : undefined} />}
        {kind === 'share' && (
          <ShareForm cta={cta} show={show} state={state} send={send} info={info} current={current.kind === 'share' ? current : undefined} />
        )}
        {kind === 'clock' && <ClockForm cta={cta} show={show} />}
        {kind === 'testpattern' && <TestPatternForm show={show} current={current.kind === 'testpattern' ? current.pattern : undefined} />}
        {kind === 'blank' && (
          <div className="form">
            <button className="primary" onClick={() => show({ kind: 'blank' })}>
              {zone ? `Blank ${zone.name}` : 'Blank the wall'}
            </button>
          </div>
        )}
      </div>

      {current.kind === 'video' && <VideoTransport state={state} scene={current} zoneId={zone?.id} send={send} clock={clock} />}
      {current.kind === 'web' && (
        <div className="transport">
          <div className="muted small ellipsis">{current.url}</div>
          <button onClick={() => send({ type: 'web.reload', zoneId: zone?.id })}>⟳ Reload on all screens</button>
        </div>
      )}

      <ScenesSection state={state} send={send} />
    </div>
  );
}

// ---------------------------------------------------------------- zones

function wallBounds(state: WallState) {
  const ds = Object.values(state.displays).map((d) => displayRect(d, state.nodes[d.nodeId]));
  if (!ds.length) return { x: 0, y: 0, w: 1000, h: 600 };
  const x = Math.min(...ds.map((r) => r.x));
  const y = Math.min(...ds.map((r) => r.y));
  return { x, y, w: Math.max(...ds.map((r) => r.x + r.w)) - x, h: Math.max(...ds.map((r) => r.y + r.h)) - y };
}

function ZonesBar({ state, send, zone, onSelect }: { state: WallState; send: Send; zone?: Zone; onSelect: Props['onSelect'] }) {
  const [confirm, setConfirm] = useState(false);
  const perMonitor = () => {
    for (const d of Object.values(state.displays)) {
      const r = displayRect(d, state.nodes[d.nodeId]);
      send({ type: 'zone.add', rect: { x: r.x, y: r.y, w: r.w, h: r.h }, name: d.label });
    }
  };
  const addCentered = () => {
    const b = wallBounds(state);
    send({ type: 'zone.add', rect: { x: Math.round(b.x + b.w / 3), y: Math.round(b.y + b.h / 3), w: Math.round(b.w / 3), h: Math.round(b.h / 3) } });
  };
  return (
    <div className="zones-bar">
      <div className="chips">
        <button className={`chip ${!zone ? 'active' : ''}`} onClick={() => onSelect(null)}>
          Whole wall
        </button>
        {state.zones.map((z) => (
          <button key={z.id} className={`chip ${zone?.id === z.id ? 'active' : ''}`} onClick={() => onSelect({ kind: 'zone', id: z.id })}>
            {z.name}
          </button>
        ))}
      </div>
      <div className="row">
        <button onClick={addCentered}>+ Zone</button>
        <button onClick={perMonitor} disabled={Object.keys(state.displays).length === 0} title="One zone exactly over each monitor">
          Zone per monitor
        </button>
        {state.zones.length > 0 &&
          (confirm ? (
            <>
              <button className="danger" onClick={() => (send({ type: 'zone.clear' }), setConfirm(false), onSelect(null))}>
                Remove all zones
              </button>
              <button onClick={() => setConfirm(false)}>Cancel</button>
            </>
          ) : (
            <button onClick={() => setConfirm(true)}>Clear zones</button>
          ))}
      </div>
      {state.zones.length === 0 && (
        <p className="muted small">
          Split the wall: drag on the wall on the left to draw a zone. Each zone shows its own picture, video, text, web
          page or live share; zones can span several monitors.
        </p>
      )}
    </div>
  );
}

function ZoneDetails({ zone, send, onSelect }: { zone: Zone; send: Send; onSelect: Props['onSelect'] }) {
  const upd = (patch: Extract<ClientMessage, { type: 'zone.update' }>['patch']) => send({ type: 'zone.update', zoneId: zone.id, patch });
  const r = (n: number) => Math.round(n * 10) / 10;
  return (
    <div className="zone-details">
      <div className="form-grid">
        <label>Name</label>
        <TextField value={zone.name} onCommit={(v) => upd({ name: v })} />
        <label>Position (mm)</label>
        <div className="pair">
          <NumberField value={r(zone.x)} onCommit={(v) => upd({ x: v ?? 0 })} />
          <NumberField value={r(zone.y)} onCommit={(v) => upd({ y: v ?? 0 })} />
        </div>
        <label>Size (mm)</label>
        <div className="pair">
          <NumberField value={r(zone.w)} onCommit={(v) => v && v > 0 && upd({ w: v })} />
          <NumberField value={r(zone.h)} onCommit={(v) => v && v > 0 && upd({ h: v })} />
        </div>
      </div>
      <div className="row">
        <button onClick={() => send({ type: 'zone.order', zoneId: zone.id, to: 'front' })}>Bring to front</button>
        <button onClick={() => send({ type: 'zone.order', zoneId: zone.id, to: 'back' })}>Send to back</button>
        <button className="danger" onClick={() => (send({ type: 'zone.remove', zoneId: zone.id }), onSelect(null))}>
          Delete zone
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- saved scenes

function ScenesSection({ state, send }: { state: WallState; send: Send }) {
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const save = () => {
    if (!name.trim()) return;
    send({ type: 'preset.save', name: name.trim() });
    setName('');
  };
  return (
    <div className="scenes">
      <h4>Saved scenes</h4>
      <p className="muted small">A scene keeps the zones and everything they show. Load one to switch the whole wall at once.</p>
      <ul className="preset-list">
        {state.presets.map((p) => (
          <li key={p.id}>
            <div className="grow">
              <b>{p.name}</b>
              <div className="muted small">
                {p.zones.length} zone{p.zones.length === 1 ? '' : 's'} · {new Date(p.savedAt).toLocaleString()}
              </div>
            </div>
            <button className="primary" onClick={() => send({ type: 'preset.load', presetId: p.id })}>
              Load
            </button>
            <button title="Replace with what the wall shows now" onClick={() => send({ type: 'preset.save', presetId: p.id, name: p.name })}>
              Update
            </button>
            {confirm === p.id ? (
              <button className="danger" onClick={() => (send({ type: 'preset.remove', presetId: p.id }), setConfirm(null))}>
                Delete?
              </button>
            ) : (
              <button onClick={() => setConfirm(p.id)} aria-label={`Delete ${p.name}`}>
                ✕
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="row">
        <input placeholder="Name for the current scene" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        <button onClick={save} disabled={!name.trim()}>
          Save
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- web page and live share

function isWebUrl(s: string) {
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

function WebForm({ cta, show, initial }: { cta: string; show: (s: SceneInput) => void; initial?: { url: string; width: number } }) {
  const [url, setUrl] = useState(initial?.url ?? 'https://');
  const [width, setWidth] = useState(initial?.width ?? 1920);
  const [checking, setChecking] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const go = () => show({ kind: 'web', url: url.trim(), width });
  const check = async () => {
    setBlocked(null);
    setChecking(true);
    try {
      const r = await api.embedCheck(url.trim());
      if (r.embeddable) go();
      else setBlocked(r.reason ?? 'the site does not allow it');
    } catch {
      go();
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="form">
      <p className="muted">
        Every screen opens the page itself, scaled so the pieces line up. Good for dashboards, status pages and sites that
        need no login.
      </p>
      <input placeholder="https://example.com" value={url} onChange={(e) => (setUrl(e.target.value), setBlocked(null))} />
      <div className="row">
        <label>Page width</label>
        <select value={width} onChange={(e) => setWidth(Number(e.target.value))}>
          {[1280, 1600, 1920, 2560, 3840].map((w) => (
            <option key={w} value={w}>
              {w} px{w === 1920 ? ' (normal)' : w < 1920 ? ' (bigger text)' : ' (smaller text)'}
            </option>
          ))}
        </select>
      </div>
      <button className="primary" disabled={!isWebUrl(url.trim()) || checking} onClick={check}>
        {checking ? 'Checking the site…' : cta}
      </button>
      {blocked && (
        <div className="notice warn-box">
          <b>This site cannot be shown as a web page</b>: {blocked}. The screens would only show a broken page. Use{' '}
          <b>Live share</b> instead: open the site in a tab here, log in if needed, and share that tab.
          <div className="row">
            <button onClick={() => (setBlocked(null), go())}>Show anyway</button>
          </div>
        </div>
      )}
      <p className="muted small">
        Many sites (Google, YouTube, banks, most sites that need a login) refuse to be shown inside another page and stay
        blank. For those use <b>Live share</b>: you log in on your own computer and the screens only get the picture.
      </p>
    </div>
  );
}

function ShareForm({
  cta,
  show,
  state,
  send,
  info,
  current,
}: {
  cta: string;
  show: (s: SceneInput) => void;
  state: WallState;
  send: Send;
  info: ServerInfo | null;
  current?: { shareId: string; fit: Fit };
}) {
  const [remote, setRemote] = useState<string | null>(null);
  const [pageUrl, setPageUrl] = useState('https://');
  const [pageSize, setPageSize] = useState('1920x1080');
  const openOnServer = () => {
    const [width, height] = pageSize.split('x').map(Number);
    const shareId = randomShareId();
    send({ type: 'browser.open', shareId, url: pageUrl.trim(), width, height, label: label.trim() || undefined });
    show({ kind: 'share', shareId, fit });
    setRemote(shareId);
  };
  const hub = useContext(ShareHubContext);
  const version = useHubVersion(hub);
  const counts = new Map((hub?.localShares() ?? []).map((x) => [x.id, x]));
  void version;
  const [fit, setFit] = useState<Fit>(current?.fit ?? 'contain');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const shares = Object.values(state.shares);
  const ok = canShare() && !!hub;

  const start = async (reuse?: string) => {
    if (!hub) return;
    setError(null);
    try {
      const id = await hub.start(label.trim(), reuse);
      show({ kind: 'share', shareId: id, fit });
    } catch (e) {
      const err = e as Error;
      if (err.name !== 'NotAllowedError') setError(err.message);
    }
  };

  const dead = current && !state.shares[current.shareId];

  return (
    <div className="form">
      <p className="muted">
        Share a browser tab, a window or your whole screen from this computer. Log in to any site here (Google, YouTube,
        …); the screens only receive the live picture. Keep this panel open while sharing.
      </p>
      {!ok && (
        <p className="warn small">
          This browser cannot share from this page. Browsers only allow screen sharing on a secure page: open the control
          panel over <b>https</b>, or as <code>http://localhost:8080</code> on the server machine, or start Chrome with{' '}
          <code>--unsafely-treat-insecure-origin-as-secure={location.origin}</code>.
        </p>
      )}
      <input placeholder="Label (optional)" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
      <div className="row">
        <label>Fit</label>
        <select value={fit} onChange={(e) => setFit(e.target.value as Fit)}>
          <option value="contain">Fit inside</option>
          <option value="cover">Fill (crop)</option>
          <option value="fill">Stretch</option>
        </select>
      </div>
      <button className="primary" disabled={!ok} onClick={() => start()}>
        Share a tab or window… ({cta.replace(/^Show /, '')})
      </button>
      {dead && (
        <button disabled={!ok} onClick={() => start(current!.shareId)}>
          Share again here (the old share ended)
        </button>
      )}
      {error && <p className="error">{error}</p>}

      {info?.serverBrowser && (
        <div className="server-browser">
          <h4>Browser on the server</h4>
          <p className="muted small">
            The server opens the page in its own Chrome and sends the picture to the screens; you click and type in it
            from here (log in once, the server remembers it). Nothing has to stay open on your computer.
          </p>
          <input placeholder="https://…" value={pageUrl} onChange={(e) => setPageUrl(e.target.value)} />
          <div className="row">
            <label>Page size</label>
            <select value={pageSize} onChange={(e) => setPageSize(e.target.value)}>
              <option value="1280x720">1280 × 720</option>
              <option value="1920x1080">1920 × 1080</option>
              <option value="2560x1440">2560 × 1440</option>
              <option value="3840x2160">3840 × 2160</option>
              <option value="1080x1920">1080 × 1920 (portrait)</option>
            </select>
          </div>
          <button className="primary" disabled={!isWebUrl(pageUrl.trim())} onClick={openOnServer}>
            Open on the server ({cta.replace(/^Show /, '')})
          </button>
        </div>
      )}

      {shares.length > 0 && (
        <>
          <h4>Live shares</h4>
          <ul className="preset-list">
            {shares.map((sh) => {
              const local = hub?.isLocal(sh.id);
              return (
                <li key={sh.id}>
                  <div className="grow">
                    <b>{sh.label}</b>
                    <div className="muted small">
                      {sh.source === 'browser'
                        ? `browser on the server · ${sh.url ?? ''}`
                        : local
                        ? `from this browser · ${counts.get(sh.id)?.direct ?? 0} direct, ${counts.get(sh.id)?.relayed ?? 0} through the server`
                        : 'from another control panel'}
                    </div>
                  </div>
                  <button onClick={() => show({ kind: 'share', shareId: sh.id, fit })}>Show here</button>
                  {sh.source === 'browser' && <button onClick={() => setRemote(sh.id)}>Control</button>}
                  <button className="danger" onClick={() => (local ? hub!.stop(sh.id) : send({ type: 'share.stop', shareId: sh.id }))}>
                    Stop
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <p className="muted small">
        Several shares can run at once, each in its own zone. On a LAN the video goes straight from this computer to the
        screens and needs no internet.
      </p>
      {remote && state.shares[remote] && <RemoteBrowser share={state.shares[remote]} send={send} onClose={() => setRemote(null)} />}
    </div>
  );
}

const PATTERN_INFO: { id: TestPattern; label: string; help: string }[] = [
  { id: 'grid', label: 'Grid', help: '50 mm grid, diagonals and a circle. The red bar shows timing differences between screens.' },
  { id: 'crosshair', label: 'Rings', help: 'Rings every few cm around the wall centre. Round rings mean the sizes are right; broken rings show which monitor is off.' },
  { id: 'lines', label: 'Lines', help: 'Horizontal lines every 10 mm and 45° stripes. A step at a seam shows exactly how many mm a monitor is shifted.' },
  { id: 'rulers', label: 'Rulers', help: 'Millimetre rulers along every monitor edge, in wall coordinates. Numbers on both sides of a seam should continue.' },
  { id: 'checker', label: 'Checker', help: '10 cm squares. Squares cut by a seam must have the same size on both sides.' },
  { id: 'colorbars', label: 'Color bars', help: 'Color bars and grey ramps to match brightness and color between monitors.' },
];

function TestPatternForm({ show, current }: { show: (s: SceneInput) => void; current?: TestPattern }) {
  const [pattern, setPattern] = useState<TestPattern>(current ?? 'grid');
  const info = PATTERN_INFO.find((p) => p.id === pattern)!;
  return (
    <div className="form">
      <div className="pattern-grid">
        {PATTERN_INFO.map((p) => (
          <button key={p.id} className={`${pattern === p.id ? 'active' : ''} ${current === p.id ? 'live' : ''}`} onClick={() => { setPattern(p.id); show({ kind: 'testpattern', pattern: p.id }); }}>
            {p.label}
          </button>
        ))}
      </div>
      <p className="muted">{info.help}</p>
      <p className="muted small">Tip: select a monitor in the layout and use the arrow keys to nudge it while the pattern is on.</p>
    </div>
  );
}

function BallsForm({ cta, show, initial }: { cta: string; show: (s: SceneInput) => void; initial?: { count: number; size: number; speed: number; trails: boolean; outlines: boolean } }) {
  const [count, setCount] = useState(initial?.count ?? 30);
  const [size, setSize] = useState(initial?.size ?? 0.04);
  const [speed, setSpeed] = useState(initial?.speed ?? 0.12);
  const [trails, setTrails] = useState(initial?.trails ?? false);
  const [outlines, setOutlines] = useState(initial?.outlines ?? true);
  return (
    <div className="form">
      <p className="muted">Colored balls bouncing across the whole wall. If a ball moves from one PC to another without jumping, layout and timing are right.</p>
      <Slider label="Balls" min={1} max={300} step={1} value={count} onChange={setCount} />
      <Slider label="Size" min={0.01} max={0.2} step={0.005} value={size} onChange={setSize} />
      <Slider label="Speed" min={0} max={0.6} step={0.01} value={speed} onChange={setSpeed} />
      <label className="check"><input type="checkbox" checked={trails} onChange={(e) => setTrails(e.target.checked)} /> Trails</label>
      <label className="check"><input type="checkbox" checked={outlines} onChange={(e) => setOutlines(e.target.checked)} /> Show monitor outlines and names</label>
      <button className="primary" onClick={() => show({ kind: 'balls', count, size, speed, trails, outlines })}>{cta}</button>
    </div>
  );
}

function TextForm({ cta, show, initial }: { cta: string; show: (s: SceneInput) => void; initial?: { text: string; color: string; background: string; size: number; ticker: boolean; speed: number } }) {
  const [text, setText] = useState(initial?.text ?? 'Hello, Kashi!');
  const [color, setColor] = useState(initial?.color ?? '#ffffff');
  const [background, setBackground] = useState(initial?.background ?? '#000000');
  const [size, setSize] = useState(initial?.size ?? 0.35);
  const [ticker, setTicker] = useState(initial?.ticker ?? false);
  const [speed, setSpeed] = useState(initial?.speed ?? 0.15);
  return (
    <div className="form">
      <textarea rows={3} value={text} dir="auto" onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <label className="color-field">Text <input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <label className="color-field">Background <input type="color" value={background} onChange={(e) => setBackground(e.target.value)} /></label>
      </div>
      <Slider label="Size" min={0.05} max={1} step={0.01} value={size} onChange={setSize} />
      <label className="check"><input type="checkbox" checked={ticker} onChange={(e) => setTicker(e.target.checked)} /> Scrolling ticker</label>
      {ticker && <Slider label="Speed" min={0.02} max={1} step={0.01} value={speed} onChange={setSpeed} />}
      <button className="primary" disabled={!text.trim()} onClick={() => show({ kind: 'text', text, color, background, size, ticker, speed })}>{cta}</button>
    </div>
  );
}

function ClockForm({ cta, show }: { cta: string; show: (s: SceneInput) => void }) {
  const [color, setColor] = useState('#ffffff');
  const [background, setBackground] = useState('#000000');
  return (
    <div className="form">
      <p className="muted">A big clock across the wall, driven by the shared server clock.</p>
      <div className="row">
        <label className="color-field">Text <input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <label className="color-field">Background <input type="color" value={background} onChange={(e) => setBackground(e.target.value)} /></label>
      </div>
      <button className="primary" onClick={() => show({ kind: 'clock', color, background, utcOffsetMin: null })}>{cta}</button>
    </div>
  );
}

function MediaForm({ cta, kind, show, code, info }: { cta: string; kind: 'image' | 'video'; show: (s: SceneInput) => void; code: string; info: ServerInfo | null }) {
  const [url, setUrl] = useState('');
  const [fit, setFit] = useState<Fit>('cover');
  const [loop, setLoop] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showSrc = (src: string) =>
    show(kind === 'image' ? { kind: 'image', src, fit } : { kind: 'video', src, fit, loop, audioDisplayId: null });

  const upload = async (file: File) => {
    setError(null);
    setProgress(0);
    try {
      const res = await api.upload(code, file, setProgress);
      setUrl(res.url);
      showSrc(res.url);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="form">
      <p className="muted">
        {kind === 'image'
          ? 'One picture stretched across every monitor as one big image.'
          : 'Every screen plays the same file and shows its part; playback follows the shared clock.'}
      </p>
      {info?.uploads !== false ? (
        <label
          className={`file ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => (e.preventDefault(), setDragging(true))}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f && progress === null) upload(f);
          }}
        >
          <input type="file" accept={`${kind}/*`} disabled={progress !== null} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <span>{progress !== null ? `Uploading ${Math.round(progress * 100)}%` : `Upload ${kind} from this computer (or drop it here)…`}</span>
        </label>
      ) : (
        <p className="muted small">Uploads are not enabled on this server; use a URL.</p>
      )}
      <input placeholder={`or ${kind} URL (https://…)`} value={url} onChange={(e) => setUrl(e.target.value)} />
      <div className="row">
        <label>Fit</label>
        <select value={fit} onChange={(e) => setFit(e.target.value as Fit)}>
          <option value="cover">Fill (crop)</option>
          <option value="contain">Fit inside</option>
          <option value="fill">Stretch</option>
        </select>
        {kind === 'video' && (
          <label className="check"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop</label>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!url.trim()} onClick={() => showSrc(url.trim())}>{cta}</button>
    </div>
  );
}

function VideoTransport({ state, scene, zoneId, send, clock }: { state: WallState; scene: VideoScene; zoneId?: string; send: Send; clock: ClockSync }) {
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);
  const pos = Math.max(0, videoPosition(scene, clock.serverNow()));
  const displays = Object.values(state.displays);
  return (
    <div className="transport">
      <h4>Now playing</h4>
      <div className="muted small ellipsis">{scene.src}</div>
      <div className="row">
        <button onClick={() => send({ type: 'video.control', action: scene.paused ? 'play' : 'pause', zoneId })}>{scene.paused ? '▶ Play' : '❚❚ Pause'}</button>
        <button onClick={() => send({ type: 'video.control', action: 'restart', zoneId })}>⟲ Restart</button>
        <span className="muted">{fmt(pos)}</span>
      </div>
      <div className="row">
        <label>Seek (s)</label>
        <input type="number" min={0} step={1} placeholder="seconds" onKeyDown={(e) => {
          if (e.key === 'Enter') send({ type: 'video.control', action: 'seek', position: Number((e.target as HTMLInputElement).value) || 0, zoneId });
        }} />
      </div>
      <div className="row">
        <label>Sound from</label>
        <select value={scene.audioDisplayId ?? ''} onChange={(e) => send({ type: 'video.audio', displayId: e.target.value || null, zoneId })}>
          <option value="">Muted</option>
          {displays.map((d) => (
            <option key={d.id} value={d.id}>{state.nodes[d.nodeId]?.name} · {d.label}</option>
          ))}
        </select>
      </div>
      <p className="muted small">Only one screen plays sound, so there is no echo. Browsers need one click on that screen before they allow sound.</p>
    </div>
  );
}

function fmt(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

function Slider({ label, value, onChange, min, max, step }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  return (
    <label className="slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="muted small">{step >= 1 ? value : value.toFixed(3)}</span>
    </label>
  );
}
