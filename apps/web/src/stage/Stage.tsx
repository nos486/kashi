/**
 * Renders the wall's scene for one view rectangle of the canvas.
 *
 * Every screen renders the *same* scene; only the view rectangle differs.
 * `view` is in canvas millimetres, `width`/`height` in CSS pixels, so the
 * scale is `width / view.w` CSS px per mm. The control panel uses the same
 * component (with a view of the whole wall) as its live preview.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ballAt,
  canvasBounds,
  displayRect,
  intersectRect,
  makeBalls,
  videoPosition,
  type BallsScene,
  type ClockScene,
  type ClockSync,
  type Fit,
  type ImageScene,
  type Rect,
  type Scene,
  type ShareScene,
  type WebScene,
  type TestPatternScene,
  type TextScene,
  type VideoScene,
  type WallState,
} from '@kashi/core';
import { mediaUrl } from '../api';
import { useShareView } from '../rtc';

export interface StageProps {
  state: WallState;
  view: Rect;
  width: number;
  height: number;
  clock: ClockSync;
  /** The display this stage is drawn for (decides who plays audio). */
  displayId?: string | null;
  preview?: boolean;
}

/**
 * The background scene covers the whole wall; zones are drawn on top, each
 * clipped to its rectangle. A zone that does not touch this view is not
 * rendered at all, so a screen only loads the media it actually shows.
 */
export function Stage(props: StageProps) {
  const { state, view, width } = props;
  const s = width / view.w;
  return (
    <div className="stage" style={{ width: props.width, height: props.height, background: bgOf(state.scene) }}>
      <Content {...props} scene={state.scene} bounds={canvasBounds(state)} outlines />
      {(state.zones ?? []).map((z) => {
        const iv = intersectRect(z, view);
        if (!iv) return null;
        return (
          <div
            key={z.id}
            className="zone-box"
            style={{ left: (iv.x - view.x) * s, top: (iv.y - view.y) * s, width: iv.w * s, height: iv.h * s, background: bgOf(z.content) }}
          >
            <Content {...props} scene={z.content} bounds={z} view={iv} width={iv.w * s} height={iv.h * s} />
          </div>
        );
      })}
    </div>
  );
}

const bgOf = (scene: Scene) => ('background' in scene ? scene.background : scene.kind === 'testpattern' ? '#101418' : '#000');

interface LayerProps extends StageProps {
  /** The area (mm) the content fills: the whole wall or a zone. */
  bounds: Rect;
  /** Draw monitor outlines (background scene only). */
  outlines?: boolean;
}

function Content(props: LayerProps & { scene: Scene }) {
  const { scene } = props;
  switch (scene.kind) {
    case 'balls':
      return <BallsLayer {...props} scene={scene} />;
    case 'testpattern':
      return <TestPatternLayer {...props} scene={scene} />;
    case 'text':
      return <TextLayer {...props} scene={scene} />;
    case 'image':
      return <ImageLayer {...props} scene={scene} />;
    case 'video':
      return <VideoLayer {...props} scene={scene} />;
    case 'clock':
      return <ClockLayer {...props} scene={scene} />;
    case 'web':
      return <WebLayer {...props} scene={scene} />;
    case 'share':
      return <ShareLayer {...props} scene={scene} />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- helpers

/** A div covering the whole wall canvas, positioned for this view. */
function WorldBox({ view, width, bounds, children, style }: { view: Rect; width: number; bounds: Rect; children?: React.ReactNode; style?: React.CSSProperties }) {
  const s = width / view.w;
  return (
    <div
      className="world"
      style={{
        left: (bounds.x - view.x) * s,
        top: (bounds.y - view.y) * s,
        width: bounds.w * s,
        height: bounds.h * s,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** requestAnimationFrame loop that stops when the component unmounts. */
function useFrame(cb: (now: number) => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    let id = 0;
    const loop = () => {
      ref.current(performance.now());
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
}

/** Canvas sized for the device pixel ratio, with the world transform applied. */
function useWorldCanvas({ view, width, height }: LayerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dpr = window.devicePixelRatio || 1;
  useLayoutEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
  }, [width, height, dpr]);
  const begin = () => {
    const c = canvasRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return null;
    const s = (width / view.w) * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return { ctx, c, s, apply: () => ctx.setTransform(s, 0, 0, s, -view.x * s, -view.y * s) };
  };
  return { canvasRef, begin, style: { width, height } };
}

function intersects(a: Rect, x: number, y: number, r: number) {
  return x + r >= a.x && x - r <= a.x + a.w && y + r >= a.y && y - r <= a.y + a.h;
}

function drawOutlines(ctx: CanvasRenderingContext2D, state: WallState, s: number) {
  ctx.lineWidth = 2 / s;
  ctx.font = `${14 / s}px system-ui, sans-serif`;
  for (const d of Object.values(state.displays)) {
    const node = state.nodes[d.nodeId];
    const r = displayRect(d, node);
    ctx.strokeStyle = node?.color ?? '#888';
    ctx.globalAlpha = 0.8;
    ctx.strokeRect(r.x + 1 / s, r.y + 1 / s, r.w - 2 / s, r.h - 2 / s);
    ctx.fillStyle = node?.color ?? '#888';
    ctx.fillText(`${node?.name ?? ''} · ${d.label}`, r.x + 10 / s, r.y + 22 / s);
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- balls

function BallsLayer(props: LayerProps & { scene: BallsScene }) {
  const { scene, state, clock, view, bounds } = props;
  const balls = useRef(makeBalls(scene.seed, scene.count));
  const key = `${scene.seed}:${scene.count}`;
  const lastKey = useRef(key);
  if (lastKey.current !== key) {
    balls.current = makeBalls(scene.seed, scene.count);
    lastKey.current = key;
  }
  const cv = useWorldCanvas(props);

  useFrame(() => {
    const g = cv.begin();
    if (!g) return;
    const { ctx, c, s, apply } = g;
    if (scene.trails) {
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = scene.background;
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.globalAlpha = 1;
    } else {
      ctx.clearRect(0, 0, c.width, c.height);
    }
    apply();
    const t = (clock.serverNow() - scene.startedAt) / 1000;
    for (const b of balls.current) {
      const p = ballAt(b, scene, bounds, t);
      if (!intersects(view, p.x, p.y, p.r)) continue;
      const grad = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.1, p.x, p.y, p.r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.25, b.color);
      grad.addColorStop(1, shade(b.color, -0.45));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (scene.outlines && props.outlines && !props.preview) drawOutlines(ctx, state, s);
  });

  return <canvas ref={cv.canvasRef} style={cv.style} className="layer" />;
}

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + (amount < 0 ? v * amount : (255 - v) * amount))));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

// ---------------------------------------------------------------- test pattern

function TestPatternLayer(props: LayerProps & { scene: TestPatternScene }) {
  const { state, clock, scene, view, bounds: b } = props;
  const cv = useWorldCanvas(props);
  useFrame(() => {
    const g = cv.begin();
    if (!g) return;
    const { ctx, c, s, apply } = g;
    ctx.fillStyle = '#101418';
    ctx.fillRect(0, 0, c.width, c.height);
    apply();
    const t = (clock.serverNow() - scene.startedAt) / 1000;
    const draw = PATTERNS[scene.pattern ?? 'grid'] ?? PATTERNS.grid;
    draw({ ctx, b, px: 1 / s, t, state, view });
    if (props.outlines && !props.preview && (scene.pattern ?? 'grid') !== 'colorbars') drawOutlines(ctx, state, s);
  });
  return <canvas ref={cv.canvasRef} style={cv.style} className="layer" />;
}

interface PatternCtx {
  ctx: CanvasRenderingContext2D;
  /** canvas bounds (mm) */
  b: Rect;
  /** one screen pixel in mm */
  px: number;
  /** seconds since the pattern started */
  t: number;
  state: WallState;
  view: Rect;
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/**
 * Test patterns. All are drawn in canvas millimetres, so a line that is
 * straight on the wall is straight across monitors only if the layout is right.
 */
const PATTERNS: Record<string, (p: PatternCtx) => void> = {
  /** 50 mm grid, diagonals, a circle and a sweeping bar for timing. */
  grid({ ctx, b, px, t }) {
    for (let x = Math.ceil(b.x / 50) * 50; x <= b.x + b.w; x += 50) {
      ctx.strokeStyle = x % 500 === 0 ? '#4a5866' : '#26303a';
      ctx.lineWidth = (x % 500 === 0 ? 2 : 1) * px;
      line(ctx, x, b.y, x, b.y + b.h);
    }
    for (let y = Math.ceil(b.y / 50) * 50; y <= b.y + b.h; y += 50) {
      ctx.strokeStyle = y % 500 === 0 ? '#4a5866' : '#26303a';
      ctx.lineWidth = (y % 500 === 0 ? 2 : 1) * px;
      line(ctx, b.x, y, b.x + b.w, y);
    }
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 3 * px;
    line(ctx, b.x, b.y, b.x + b.w, b.y + b.h);
    line(ctx, b.x + b.w, b.y, b.x, b.y + b.h);
    ctx.strokeStyle = '#00e5ff';
    ctx.beginPath();
    ctx.arc(b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) * 0.45, 0, Math.PI * 2);
    ctx.stroke();
    const sweep = b.x + ((t * 0.25) % 1) * b.w;
    ctx.fillStyle = 'rgba(255,60,90,0.85)';
    ctx.fillRect(sweep - 10, b.y, 20, b.h);
  },

  /** Concentric rings around the wall centre with a crosshair: matches sizes and positions. */
  crosshair({ ctx, b, px }) {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const maxR = Math.hypot(b.w, b.h) / 2;
    const step = Math.max(20, Math.round(Math.min(b.w, b.h) / 12 / 10) * 10);
    ctx.font = `${12 * px}px system-ui, sans-serif`;
    for (let r = step, i = 0; r < maxR; r += step, i++) {
      ctx.strokeStyle = i % 2 ? '#ff3d6e' : '#ffffff';
      ctx.lineWidth = (i % 5 === 4 ? 4 : 2) * px;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      if (i % 5 === 4) {
        ctx.fillStyle = '#9aa4b8';
        ctx.fillText(`${r} mm`, cx + r + 4 * px, cy - 4 * px);
      }
    }
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 2 * px;
    line(ctx, b.x, cy, b.x + b.w, cy);
    line(ctx, cx, b.y, cx, b.y + b.h);
    for (const a of [Math.PI / 4, -Math.PI / 4]) {
      ctx.strokeStyle = '#ffcc00';
      line(ctx, cx - Math.cos(a) * maxR, cy - Math.sin(a) * maxR, cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
    }
  },

  /** Thin horizontal lines and 45° stripes: a step at a seam shows a vertical or horizontal offset. */
  lines({ ctx, b, px }) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x, b.y + b.h / 2, b.w, b.h / 2);
    ctx.clip();
    for (let k = Math.floor((b.x - b.h - b.y) / 40) * 40, i = 0; k < b.x + b.w; k += 40, i++) {
      ctx.strokeStyle = i % 2 ? '#ffcc00' : '#00e5ff';
      ctx.lineWidth = 3 * px;
      line(ctx, k + b.y, b.y, k + b.y + b.h * 2, b.y + b.h * 2);
    }
    ctx.restore();
    for (let y = Math.ceil(b.y / 10) * 10, i = 0; y <= b.y + b.h / 2; y += 10, i++) {
      ctx.strokeStyle = y % 100 === 0 ? '#ff3d6e' : i % 2 ? '#ffffff' : '#7a8599';
      ctx.lineWidth = (y % 100 === 0 ? 3 : 1.5) * px;
      line(ctx, b.x, y, b.x + b.w, y);
    }
  },

  /** Millimetre rulers along every monitor edge, in wall coordinates: neighbours' ticks must meet. */
  rulers({ ctx, px, state }) {
    ctx.font = `${11 * px}px system-ui, sans-serif`;
    for (const d of Object.values(state.displays)) {
      const r = displayRect(d, state.nodes[d.nodeId]);
      const color = state.nodes[d.nodeId]?.color ?? '#fff';
      ctx.strokeStyle = color;
      ctx.fillStyle = '#dfe5f0';
      ctx.lineWidth = 1.5 * px;
      for (let x = Math.ceil(r.x / 10) * 10; x <= r.x + r.w; x += 10) {
        const len = x % 100 === 0 ? 30 : x % 50 === 0 ? 18 : 9;
        line(ctx, x, r.y, x, r.y + len * px * 1.5);
        line(ctx, x, r.y + r.h, x, r.y + r.h - len * px * 1.5);
        if (x % 100 === 0) {
          ctx.fillText(String(Math.round(x)), x + 3 * px, r.y + 46 * px);
          ctx.fillText(String(Math.round(x)), x + 3 * px, r.y + r.h - 50 * px);
        }
      }
      for (let y = Math.ceil(r.y / 10) * 10; y <= r.y + r.h; y += 10) {
        const len = y % 100 === 0 ? 30 : y % 50 === 0 ? 18 : 9;
        line(ctx, r.x, y, r.x + len * px * 1.5, y);
        line(ctx, r.x + r.w, y, r.x + r.w - len * px * 1.5, y);
        if (y % 100 === 0) {
          ctx.fillText(String(Math.round(y)), r.x + 50 * px, y + 4 * px);
          ctx.fillText(String(Math.round(y)), r.x + r.w - 80 * px, y + 4 * px);
        }
      }
      // Big label in the middle of each monitor.
      ctx.fillStyle = color;
      ctx.font = `bold ${Math.min(r.w, r.h) * 0.2}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(d.label, r.x + r.w / 2, r.y + r.h / 2);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `${11 * px}px system-ui, sans-serif`;
    }
  },

  /** 100 mm checkerboard from the wall origin. */
  checker({ ctx, b }) {
    const size = 100;
    for (let x = Math.floor(b.x / size) * size; x < b.x + b.w; x += size) {
      for (let y = Math.floor(b.y / size) * size; y < b.y + b.h; y += size) {
        const odd = (Math.round(x / size) + Math.round(y / size)) & 1;
        ctx.fillStyle = odd ? '#f2f2f2' : '#111111';
        ctx.fillRect(x, y, size, size);
      }
    }
  },

  /** Colour bars and a grey ramp across the wall: compare brightness and colour of the monitors. */
  colorbars({ ctx, b }) {
    const bars = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
    const w = b.w / bars.length;
    bars.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(b.x + i * w, b.y, w + 0.5, b.h * 0.6);
    });
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const v = Math.round((i / (steps - 1)) * 255);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(b.x + (i * b.w) / steps, b.y + b.h * 0.6, b.w / steps + 0.5, b.h * 0.25);
    }
    const grad = ctx.createLinearGradient(b.x, 0, b.x + b.w, 0);
    grad.addColorStop(0, '#000');
    grad.addColorStop(1, '#fff');
    ctx.fillStyle = grad;
    ctx.fillRect(b.x, b.y + b.h * 0.85, b.w, b.h * 0.15);
  },
};

// ---------------------------------------------------------------- text

function TextLayer(props: LayerProps & { scene: TextScene }) {
  const { scene, view, width, clock, bounds } = props;
  const s = width / view.w;
  const fontPx = scene.size * bounds.h * s;
  const textRef = useRef<HTMLDivElement>(null);

  useFrame(() => {
    const el = textRef.current;
    if (!el || !scene.ticker) return;
    const textW = el.offsetWidth; // px
    const totalMm = bounds.w + textW / s;
    const t = (clock.serverNow() - scene.startedAt) / 1000;
    const offsetMm = (((t * scene.speed * bounds.w) % totalMm) + totalMm) % totalMm;
    el.style.transform = `translate(${(bounds.w - offsetMm) * s}px, -50%)`;
  });

  return (
    <WorldBox view={view} width={width} bounds={bounds} style={{ overflow: 'hidden' }}>
      {scene.ticker ? (
        <div ref={textRef} className="ticker" dir="auto" style={{ color: scene.color, fontSize: fontPx }}>
          {scene.text}
        </div>
      ) : (
        <div className="text-center" dir="auto" style={{ color: scene.color, fontSize: fontPx }}>
          {scene.text}
        </div>
      )}
    </WorldBox>
  );
}

// ---------------------------------------------------------------- clock

function ClockLayer(props: LayerProps & { scene: ClockScene }) {
  const { scene, view, width, clock, bounds } = props;
  const s = width / view.w;
  const [text, setText] = useState('');
  useFrame(() => {
    const now = new Date(clock.serverNow());
    let str: string;
    if (scene.utcOffsetMin === null) {
      str = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } else {
      const d = new Date(now.getTime() + scene.utcOffsetMin * 60000);
      str = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
    }
    if (str !== text) setText(str);
  });
  const fontPx = Math.min(bounds.h * 0.6, bounds.w / 4.2) * s;
  return (
    <WorldBox view={view} width={width} bounds={bounds}>
      <div className="text-center clock" style={{ color: scene.color, fontSize: fontPx }}>
        {text}
      </div>
    </WorldBox>
  );
}

// ---------------------------------------------------------------- image

function ImageLayer(props: LayerProps & { scene: ImageScene }) {
  const { scene, view, width, bounds } = props;
  return (
    <WorldBox view={view} width={width} bounds={bounds}>
      <img className="media" src={mediaUrl(scene.src)} style={{ objectFit: fitCss(scene.fit) }} alt="" draggable={false} />
    </WorldBox>
  );
}

function fitCss(fit: Fit): React.CSSProperties['objectFit'] {
  return fit;
}

// ---------------------------------------------------------------- video

/**
 * Every screen plays the full video and shows only its part. Playback follows
 * the shared clock: small drift is corrected by nudging playbackRate, large
 * drift by seeking.
 */
function VideoLayer(props: LayerProps & { scene: VideoScene }) {
  const { scene, view, width, clock, displayId, preview, bounds } = props;
  const ref = useRef<HTMLVideoElement>(null);
  const muted = preview || !displayId || scene.audioDisplayId !== displayId;
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let lastSeek = 0;
    const tick = () => {
      const sc = sceneRef.current;
      const now = clock.serverNow();
      const dur = v.duration;
      const target = videoPosition(sc, now, dur);
      if (target < 0 || sc.paused || (!sc.loop && isFinite(dur) && target >= dur)) {
        if (!v.paused) v.pause();
        const want = Math.max(0, target);
        if (Math.abs(v.currentTime - want) > 0.05 && v.readyState > 0) v.currentTime = want;
        return;
      }
      if (v.paused) v.play().catch(() => {});
      let diff = target - v.currentTime;
      if (sc.loop && isFinite(dur) && dur > 0) diff = ((((diff + dur / 2) % dur) + dur) % dur) - dur / 2;
      const perfNow = performance.now();
      if (Math.abs(diff) > 0.5) {
        if (perfNow - lastSeek > 1500 && v.readyState > 0) {
          // Seek a little ahead: seeking itself takes time.
          v.currentTime = Math.max(0, target + 0.15);
          lastSeek = perfNow;
        }
        v.playbackRate = 1;
      } else if (Math.abs(diff) > 0.015) {
        v.playbackRate = 1 + Math.max(-0.08, Math.min(0.08, diff * 0.8));
      } else {
        v.playbackRate = 1;
      }
    };
    const id = window.setInterval(tick, 200);
    tick();
    return () => clearInterval(id);
  }, [clock, scene.src]);

  return (
    <WorldBox view={view} width={width} bounds={bounds}>
      <video
        ref={ref}
        className="media"
        src={mediaUrl(scene.src)}
        style={{ objectFit: fitCss(scene.fit) }}
        muted={muted}
        playsInline
        preload="auto"
        loop={false}
      />
    </WorldBox>
  );
}

// ---------------------------------------------------------------- web page

/**
 * Every screen loads the page itself at the same virtual size and scales it
 * to the area, so the parts line up. The page cannot be clicked on the wall.
 */
function WebLayer(props: LayerProps & { scene: WebScene }) {
  const { scene, view, width, bounds } = props;
  const s = width / view.w;
  const k = (bounds.w * s) / scene.width;
  return (
    <WorldBox view={view} width={width} bounds={bounds} style={{ background: scene.background }}>
      <iframe
        key={scene.startedAt}
        className="web-frame"
        src={scene.url}
        title="web page"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
        allow="autoplay; fullscreen"
        style={{ width: scene.width, height: (bounds.h * s) / k, transform: `scale(${k})` }}
      />
    </WorldBox>
  );
}

// ---------------------------------------------------------------- live share

function ShareLayer(props: LayerProps & { scene: ShareScene }) {
  const { scene, view, width, bounds, state } = props;
  const { stream, frame, status, diag } = useShareView(scene.shareId);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || v.srcObject === stream) return;
    v.srcObject = stream;
    if (stream) v.play().catch(() => {});
  }, [stream]);
  const live = !!state.shares?.[scene.shareId];
  const s = width / view.w;
  const fontSize = Math.max(10, Math.min(bounds.h * 0.05, bounds.w * 0.035) * s);
  return (
    <WorldBox view={view} width={width} bounds={bounds}>
      <video ref={ref} className="media" style={{ objectFit: fitCss(scene.fit), display: stream ? 'block' : 'none' }} muted autoPlay playsInline />
      {!stream && frame && <img className="media" src={frame} style={{ objectFit: fitCss(scene.fit) }} alt="" draggable={false} />}
      {!stream && !frame && (
        <div className="text-center share-wait" style={{ fontSize }}>
          {!live ? 'Shared screen is not live' : status === 'relay' ? 'Receiving the shared screen through the server…' : 'Connecting to the shared screen…'}
          {live && <div className="share-diag">{diag}</div>}
        </div>
      )}
    </WorldBox>
  );
}
