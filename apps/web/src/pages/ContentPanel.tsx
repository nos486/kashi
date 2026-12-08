import { useEffect, useState } from 'react';
import { videoPosition, type TestPattern, type ClientMessage, type ClockSync, type Fit, type SceneInput, type SceneKind, type WallState } from '@kashi/core';
import { api, type ServerInfo } from '../api';

interface Props {
  state: WallState;
  send: (m: ClientMessage) => void;
  clock: ClockSync;
  code: string;
  info: ServerInfo | null;
}

const KINDS: { kind: SceneKind; label: string; icon: string }[] = [
  { kind: 'balls', label: 'Balls demo', icon: '●' },
  { kind: 'text', label: 'Text', icon: 'T' },
  { kind: 'image', label: 'Image', icon: '▣' },
  { kind: 'video', label: 'Video', icon: '▶' },
  { kind: 'clock', label: 'Clock', icon: '◷' },
  { kind: 'testpattern', label: 'Test pattern', icon: '▦' },
  { kind: 'blank', label: 'Blank', icon: '□' },
];

export function ContentPanel({ state, send, clock, code, info }: Props) {
  const [kind, setKind] = useState<SceneKind>(state.scene.kind);
  const show = (scene: SceneInput) => send({ type: 'scene.set', scene });
  const current = state.scene;

  return (
    <div className="panel">
      <div className="kind-grid">
        {KINDS.map((k) => (
          <button key={k.kind} className={`kind ${kind === k.kind ? 'active' : ''} ${current.kind === k.kind ? 'live' : ''}`} onClick={() => setKind(k.kind)}>
            <span className="kind-icon">{k.icon}</span>
            {k.label}
          </button>
        ))}
      </div>

      {kind === 'balls' && <BallsForm show={show} initial={current.kind === 'balls' ? current : undefined} />}
      {kind === 'text' && <TextForm show={show} initial={current.kind === 'text' ? current : undefined} />}
      {kind === 'image' && <MediaForm kind="image" show={show} code={code} info={info} />}
      {kind === 'video' && <MediaForm kind="video" show={show} code={code} info={info} />}
      {kind === 'clock' && <ClockForm show={show} />}
      {kind === 'testpattern' && <TestPatternForm show={show} current={current.kind === 'testpattern' ? current.pattern : undefined} />}
      {kind === 'blank' && (
        <div className="form">
          <button className="primary" onClick={() => show({ kind: 'blank' })}>Blank the wall</button>
        </div>
      )}

      {current.kind === 'video' && <VideoTransport state={state} send={send} clock={clock} />}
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

function BallsForm({ show, initial }: { show: (s: SceneInput) => void; initial?: { count: number; size: number; speed: number; trails: boolean; outlines: boolean } }) {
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
      <button className="primary" onClick={() => show({ kind: 'balls', count, size, speed, trails, outlines })}>Show on wall</button>
    </div>
  );
}

function TextForm({ show, initial }: { show: (s: SceneInput) => void; initial?: { text: string; color: string; background: string; size: number; ticker: boolean; speed: number } }) {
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
      <button className="primary" disabled={!text.trim()} onClick={() => show({ kind: 'text', text, color, background, size, ticker, speed })}>Show on wall</button>
    </div>
  );
}

function ClockForm({ show }: { show: (s: SceneInput) => void }) {
  const [color, setColor] = useState('#ffffff');
  const [background, setBackground] = useState('#000000');
  return (
    <div className="form">
      <p className="muted">A big clock across the wall, driven by the shared server clock.</p>
      <div className="row">
        <label className="color-field">Text <input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
        <label className="color-field">Background <input type="color" value={background} onChange={(e) => setBackground(e.target.value)} /></label>
      </div>
      <button className="primary" onClick={() => show({ kind: 'clock', color, background, utcOffsetMin: null })}>Show on wall</button>
    </div>
  );
}

function MediaForm({ kind, show, code, info }: { kind: 'image' | 'video'; show: (s: SceneInput) => void; code: string; info: ServerInfo | null }) {
  const [url, setUrl] = useState('');
  const [fit, setFit] = useState<Fit>('cover');
  const [loop, setLoop] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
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
        <label className="file">
          <input type="file" accept={`${kind}/*`} disabled={progress !== null} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <span>{progress !== null ? `Uploading ${Math.round(progress * 100)}%` : `Upload ${kind}…`}</span>
        </label>
      ) : (
        <p className="muted small">Uploads are not enabled on this server; use a URL.</p>
      )}
      <input placeholder={`or ${kind} URL (https://…)`} value={url} onChange={(e) => setUrl(e.target.value)} />
      <div className="row">
        <label>Fit</label>
        <select value={fit} onChange={(e) => setFit(e.target.value as Fit)}>
          <option value="cover">Fill wall (crop)</option>
          <option value="contain">Fit inside</option>
          <option value="fill">Stretch</option>
        </select>
        {kind === 'video' && (
          <label className="check"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop</label>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!url.trim()} onClick={() => showSrc(url.trim())}>Show on wall</button>
    </div>
  );
}

function VideoTransport({ state, send, clock }: { state: WallState; send: (m: ClientMessage) => void; clock: ClockSync }) {
  const scene = state.scene;
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);
  if (scene.kind !== 'video') return null;
  const pos = Math.max(0, videoPosition(scene, clock.serverNow()));
  const displays = Object.values(state.displays);
  return (
    <div className="transport">
      <h4>Now playing</h4>
      <div className="muted small ellipsis">{scene.src}</div>
      <div className="row">
        <button onClick={() => send({ type: 'video.control', action: scene.paused ? 'play' : 'pause' })}>{scene.paused ? '▶ Play' : '❚❚ Pause'}</button>
        <button onClick={() => send({ type: 'video.control', action: 'restart' })}>⟲ Restart</button>
        <span className="muted">{fmt(pos)}</span>
      </div>
      <div className="row">
        <label>Seek (s)</label>
        <input type="number" min={0} step={1} placeholder="seconds" onKeyDown={(e) => {
          if (e.key === 'Enter') send({ type: 'video.control', action: 'seek', position: Number((e.target as HTMLInputElement).value) || 0 });
        }} />
      </div>
      <div className="row">
        <label>Sound from</label>
        <select value={scene.audioDisplayId ?? ''} onChange={(e) => send({ type: 'video.audio', displayId: e.target.value || null })}>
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
