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
  makeBalls,
  videoPosition,
  type BallsScene,
  type ClockScene,
  type ClockSync,
  type Fit,
  type ImageScene,
  type Rect,
  type TestPatternScene,
  type TextScene,
  type VideoScene,
  type WallState,
} from '@kashi/core';
import { mediaUrl } from '../api';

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

export function Stage(props: StageProps) {
  const { state } = props;
  const scene = state.scene;
  const bg = 'background' in scene ? scene.background : '#000';
  return (
    <div className="stage" style={{ width: props.width, height: props.height, background: bg }}>
      {scene.kind === 'balls' && <BallsLayer {...props} scene={scene} />}
      {scene.kind === 'testpattern' && <TestPatternLayer {...props} scene={scene} />}
      {scene.kind === 'text' && <TextLayer {...props} scene={scene} />}
      {scene.kind === 'image' && <ImageLayer {...props} scene={scene} />}
      {scene.kind === 'video' && <VideoLayer {...props} scene={scene} />}
      {scene.kind === 'clock' && <ClockLayer {...props} scene={scene} />}
    </div>
  );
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
function useWorldCanvas({ view, width, height }: StageProps) {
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

function BallsLayer(props: StageProps & { scene: BallsScene }) {
  const { scene, state, clock, view } = props;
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
    const bounds = canvasBounds(state);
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
    if (scene.outlines && !props.preview) drawOutlines(ctx, state, s);
  });

  return <canvas ref={cv.canvasRef} style={cv.style} className="layer" />;
}

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + (amount < 0 ? v * amount : (255 - v) * amount))));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

// ---------------------------------------------------------------- test pattern

function TestPatternLayer(props: StageProps & { scene: TestPatternScene }) {
  const { state, clock, scene } = props;
  const cv = useWorldCanvas(props);
  useFrame(() => {
    const g = cv.begin();
    if (!g) return;
    const { ctx, c, s, apply } = g;
    ctx.fillStyle = '#101418';
    ctx.fillRect(0, 0, c.width, c.height);
    apply();
    const b = canvasBounds(state);
    const px = 1 / s;

    // 50 mm grid, with every 500 mm highlighted
    for (let x = Math.ceil(b.x / 50) * 50; x <= b.x + b.w; x += 50) {
      ctx.strokeStyle = x % 500 === 0 ? '#4a5866' : '#26303a';
      ctx.lineWidth = (x % 500 === 0 ? 2 : 1) * px;
      ctx.beginPath();
      ctx.moveTo(x, b.y);
      ctx.lineTo(x, b.y + b.h);
      ctx.stroke();
    }
    for (let y = Math.ceil(b.y / 50) * 50; y <= b.y + b.h; y += 50) {
      ctx.strokeStyle = y % 500 === 0 ? '#4a5866' : '#26303a';
      ctx.lineWidth = (y % 500 === 0 ? 2 : 1) * px;
      ctx.beginPath();
      ctx.moveTo(b.x, y);
      ctx.lineTo(b.x + b.w, y);
      ctx.stroke();
    }
    // Diagonals and a circle: straight lines across monitors reveal layout errors.
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 3 * px;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x + b.w, b.y + b.h);
    ctx.moveTo(b.x + b.w, b.y);
    ctx.lineTo(b.x, b.y + b.h);
    ctx.stroke();
    ctx.strokeStyle = '#00e5ff';
    ctx.beginPath();
    ctx.arc(b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) * 0.45, 0, Math.PI * 2);
    ctx.stroke();
    // A sweeping bar shows timing differences between screens.
    const t = (clock.serverNow() - scene.startedAt) / 1000;
    const sweep = b.x + ((t * 0.25) % 1) * b.w;
    ctx.fillStyle = 'rgba(255,60,90,0.85)';
    ctx.fillRect(sweep - 10, b.y, 20, b.h);
    if (!props.preview) drawOutlines(ctx, state, s);
  });
  return <canvas ref={cv.canvasRef} style={cv.style} className="layer" />;
}

// ---------------------------------------------------------------- text

function TextLayer(props: StageProps & { scene: TextScene }) {
  const { scene, state, view, width, clock } = props;
  const bounds = canvasBounds(state);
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

function ClockLayer(props: StageProps & { scene: ClockScene }) {
  const { scene, state, view, width, clock } = props;
  const bounds = canvasBounds(state);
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

function ImageLayer(props: StageProps & { scene: ImageScene }) {
  const { scene, state, view, width } = props;
  const bounds = canvasBounds(state);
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
function VideoLayer(props: StageProps & { scene: VideoScene }) {
  const { scene, state, view, width, clock, displayId, preview } = props;
  const bounds = canvasBounds(state);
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
