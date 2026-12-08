/**
 * Camera calibration: screens show colours, the admin takes a photo with a
 * phone, Kashi finds every screen in it and lays the wall out to match.
 */
import { useEffect, useRef, useState } from 'react';
import {
  alignToAnchor,
  CAL_COLORS,
  calColorCss,
  calibrationAssignment,
  calibrationOrder,
  calibrationRounds,
  detectScreens,
  solveLayout,
  type ClientMessage,
  type Quad,
  type WallState,
} from '@kashi/core';

const MAX_SIDE = 1200;

interface Shot {
  url: string;
  width: number;
  height: number;
  /** displayId -> quad in this photo */
  found: Map<string, Quad>;
  missing: string[];
}

export function CalibratePanel({ state, send }: { state: WallState; send: (m: ClientMessage) => void }) {
  const cal = state.calibration ?? null;
  const ids = calibrationOrder(state);
  const rounds = calibrationRounds(ids.length);
  const [quads, setQuads] = useState<Map<string, Quad>>(new Map());
  const [anchor, setAnchor] = useState<Quad | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Stop calibration if the panel goes away.
  const activeRef = useRef(!!cal);
  activeRef.current = !!cal;
  useEffect(() => () => void (activeRef.current && send({ type: 'calibrate', round: null })), [send]);

  const label = (id: string) => {
    const d = state.displays[id];
    return d ? `${state.nodes[d.nodeId]?.name ?? ''} · ${d.label}` : id;
  };

  const start = () => {
    setQuads(new Map());
    setAnchor(null);
    setShot(null);
    setApplied(false);
    setError(null);
    send({ type: 'calibrate', round: 0 });
  };
  const stop = () => {
    send({ type: 'calibrate', round: null });
    setShot(null);
  };

  const onPhoto = async (file: File) => {
    if (!cal) return;
    setBusy(true);
    setError(null);
    try {
      const img = await loadImage(file);
      const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, w, h);
      const assignment = calibrationAssignment(state, cal.round);
      const colorToId = new Map([...assignment].map(([id, c]) => [c, id]));
      const detected = detectScreens(ctx.getImageData(0, 0, w, h), [...colorToId.keys()]);
      const found = new Map<string, Quad>();
      for (const [c, q] of detected) found.set(colorToId.get(c)!, q);
      const missing = [...assignment.keys()].filter((id) => !found.has(id));
      setShot({ url: canvas.toDataURL('image/jpeg', 0.8), width: w, height: h, found, missing });

      // Bring this photo into the first photo's coordinates using the anchor (red) screen.
      const next = new Map(cal.round === 0 ? [] : quads);
      if (cal.round === 0) {
        const a = found.get(ids[0]);
        setAnchor(a ?? null);
        for (const [id, q] of found) next.set(id, q);
      } else {
        const now = found.get(ids[0]);
        if (!anchor || !now) throw new Error('The red screen must be in every photo. Take the photo again.');
        for (const [id, q] of found) if (id !== ids[0]) next.set(id, alignToAnchor(anchor, now, q));
      }
      setQuads(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const apply = () => {
    const rects = solveLayout(quads, state);
    send({ type: 'layout.apply', displays: [...rects].map(([id, r]) => ({ id, ...r })) });
    send({ type: 'calibrate', round: null });
    setApplied(true);
    setShot(null);
  };

  const done = ids.filter((id) => quads.has(id)).length;
  const hasDiagonal = ids.some((id) => state.displays[id]?.diagonalIn);

  if (!cal) {
    return (
      <div className="panel">
        <h4>Calibrate with a phone camera</h4>
        <p className="muted small">
          Every screen turns a different colour, you take a photo of the whole wall, and Kashi measures where each monitor is
          and how big it is. Open this panel on your phone (log in on the same address) to use its camera.
        </p>
        <ol className="steps small">
          <li>Make every screen fullscreen.</li>
          <li>
            For real sizes, enter the diagonal of at least one monitor first (Monitor tab).
            {!hasDiagonal && <span className="warn"> None entered yet: the wall keeps its current overall size.</span>}
          </li>
          <li>Stand in front of the wall, as straight on as possible, with all screens in the picture. Dim lights help.</li>
        </ol>
        {applied && <p className="ok-text">Layout updated from the photo. Check it with a test pattern.</p>}
        <button className="primary" disabled={ids.length === 0} onClick={start}>
          Start calibration
        </button>
        {rounds > 1 && <p className="muted small">With {ids.length} screens this takes {rounds} photos (6 colours per photo).</p>}
      </div>
    );
  }

  const assignment = calibrationAssignment(state, cal.round);
  const lastRound = cal.round >= rounds - 1;

  return (
    <div className="panel">
      <h4>
        Photo {cal.round + 1} of {rounds}
      </h4>
      <ul className="cal-list">
        {[...assignment].map(([id, c]) => (
          <li key={id}>
            <span className="swatch" style={{ background: calColorCss(c) }} /> {label(id)}
            <span className="muted small">{CAL_COLORS[c].name}</span>
            {shot && (shot.found.has(id) ? <span className="ok-text">found</span> : <span className="warn">not found</span>)}
          </li>
        ))}
      </ul>
      {cal.round > 0 && <p className="muted small">The red screen is in every photo so the photos can be lined up.</p>}

      <label className="file">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" disabled={busy} onChange={(e) => e.target.files?.[0] && onPhoto(e.target.files[0])} />
        <span>{busy ? 'Finding screens…' : shot ? 'Take the photo again' : 'Take photo'}</span>
      </label>
      {error && <p className="error">{error}</p>}

      {shot && <ShotPreview shot={shot} state={state} />}
      {shot && shot.missing.length > 0 && (
        <p className="warn small">
          Not found: {shot.missing.map(label).join(', ')}. Make sure they are fullscreen and in the photo, avoid glare, then
          take the photo again.
        </p>
      )}

      <div className="row">
        {shot && !lastRound && (
          <button className="primary" onClick={() => (send({ type: 'calibrate', round: cal.round + 1 }), setShot(null))}>
            Next photo
          </button>
        )}
        {lastRound && (
          <button className="primary" disabled={done === 0} onClick={apply}>
            Apply layout ({done}/{ids.length} screens)
          </button>
        )}
        <button onClick={stop}>Cancel</button>
      </div>
    </div>
  );
}

function ShotPreview({ shot, state }: { shot: Shot; state: WallState }) {
  return (
    <svg className="shot" viewBox={`0 0 ${shot.width} ${shot.height}`}>
      <image href={shot.url} width={shot.width} height={shot.height} />
      {[...shot.found].map(([id, q]) => {
        const d = state.displays[id];
        const cx = (q[0].x + q[2].x) / 2;
        const cy = (q[0].y + q[2].y) / 2;
        return (
          <g key={id}>
            <polygon points={q.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#fff" strokeWidth={Math.max(2, shot.width / 300)} />
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize={shot.width / 25} fill="#fff" stroke="#000" strokeWidth={shot.width / 400} paintOrder="stroke">
              {d?.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the photo'));
    img.src = url;
  });
}
