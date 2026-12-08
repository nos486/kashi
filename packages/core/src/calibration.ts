/**
 * Camera calibration.
 *
 * Every screen fills itself with a strong, distinct colour. The admin takes a
 * photo of the whole wall with a phone; the browser finds each colour in the
 * photo, measures the screen's quadrilateral and turns all of them into
 * positions and sizes in millimetres.
 *
 * Only 6 colours are used (red, green, blue, yellow, magenta, cyan) because
 * cameras tell them apart reliably even when overexposed. Walls with more
 * screens take several photos ("rounds"): in every round after the first,
 * red is the same "anchor" screen as in round 1, so the photos can be lined
 * up with each other.
 */
import type { Rect, WallState } from './types';

export interface CalibrationState {
  /** 0-based round being photographed. */
  round: number;
}

export const CAL_COLORS = [
  { name: 'red', rgb: [255, 0, 0], hue: 0 },
  { name: 'yellow', rgb: [255, 255, 0], hue: 60 },
  { name: 'green', rgb: [0, 255, 0], hue: 120 },
  { name: 'cyan', rgb: [0, 255, 255], hue: 180 },
  { name: 'blue', rgb: [0, 0, 255], hue: 240 },
  { name: 'magenta', rgb: [255, 0, 255], hue: 300 },
] as const;

export const calColorCss = (i: number) => `rgb(${CAL_COLORS[i].rgb.join(',')})`;

/** Displays in a stable order: the order screens get their colours in. */
export function calibrationOrder(state: Pick<WallState, 'displays'>): string[] {
  return Object.keys(state.displays).sort();
}

export function calibrationRounds(count: number): number {
  return count <= CAL_COLORS.length ? 1 : 1 + Math.ceil((count - CAL_COLORS.length) / (CAL_COLORS.length - 1));
}

/** Which displays are lit in a round, and with which colour index. */
export function calibrationAssignment(state: Pick<WallState, 'displays'>, round: number): Map<string, number> {
  const ids = calibrationOrder(state);
  const out = new Map<string, number>();
  if (round === 0) {
    ids.slice(0, CAL_COLORS.length).forEach((id, i) => out.set(id, i));
    return out;
  }
  // Later rounds: the anchor (first screen) stays red, five new screens get the other colours.
  if (ids[0]) out.set(ids[0], 0);
  const per = CAL_COLORS.length - 1;
  const start = CAL_COLORS.length + (round - 1) * per;
  ids.slice(start, start + per).forEach((id, i) => out.set(id, i + 1));
  return out;
}

// ---------------------------------------------------------------- detection

export interface Pt {
  x: number;
  y: number;
}
/** Corners in the photo: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Pt, Pt, Pt, Pt];

export interface ImageLike {
  width: number;
  height: number;
  /** RGBA bytes */
  data: Uint8ClampedArray | Uint8Array;
}

function hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max / 255];
}

/**
 * Find the screens of the given colour indexes in a photo.
 * Returns the corners of the largest region of each colour.
 */
export function detectScreens(img: ImageLike, colors: number[]): Map<number, Quad> {
  const { width: W, height: H, data } = img;
  const labels = new Int8Array(W * H).fill(-1);
  const wanted = new Set(colors);
  for (let i = 0; i < W * H; i++) {
    const [h, s, v] = hsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    if (s < 0.4 || v < 0.3) continue;
    let best = -1;
    let bestD = 25; // degrees
    CAL_COLORS.forEach((c, ci) => {
      if (!wanted.has(ci)) return;
      const dh = Math.min(Math.abs(h - c.hue), 360 - Math.abs(h - c.hue));
      if (dh < bestD) {
        bestD = dh;
        best = ci;
      }
    });
    labels[i] = best;
  }

  // Largest 4-connected component per colour.
  const seen = new Uint8Array(W * H);
  const bestComp = new Map<number, number[]>();
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    const l = labels[i];
    if (l < 0 || seen[i]) continue;
    const comp: number[] = [];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      const x = p % W;
      const y = (p - x) / W;
      if (x > 0 && !seen[p - 1] && labels[p - 1] === l) (seen[p - 1] = 1), stack.push(p - 1);
      if (x < W - 1 && !seen[p + 1] && labels[p + 1] === l) (seen[p + 1] = 1), stack.push(p + 1);
      if (y > 0 && !seen[p - W] && labels[p - W] === l) (seen[p - W] = 1), stack.push(p - W);
      if (y < H - 1 && !seen[p + W] && labels[p + W] === l) (seen[p + W] = 1), stack.push(p + W);
    }
    const prev = bestComp.get(l);
    if (!prev || comp.length > prev.length) bestComp.set(l, comp);
  }

  const out = new Map<number, Quad>();
  const minArea = W * H * 0.001;
  for (const [l, comp] of bestComp) {
    if (comp.length < minArea) continue;
    // Extreme points along the diagonals are the corners of a (roughly) axis-aligned quad.
    let tl = comp[0], tr = comp[0], br = comp[0], bl = comp[0];
    let mTl = Infinity, mTr = -Infinity, mBr = -Infinity, mBl = Infinity;
    for (const p of comp) {
      const x = p % W;
      const y = (p - x) / W;
      if (x + y < mTl) (mTl = x + y), (tl = p);
      if (x + y > mBr) (mBr = x + y), (br = p);
      if (x - y > mTr) (mTr = x - y), (tr = p);
      if (x - y < mBl) (mBl = x - y), (bl = p);
    }
    const pt = (p: number): Pt => ({ x: p % W, y: Math.floor(p / W) });
    out.set(l, [pt(tl), pt(tr), pt(br), pt(bl)]);
  }
  return out;
}

// ---------------------------------------------------------------- solving

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** Width, height and centre of a quad, in photo pixels. */
function measure(q: Quad) {
  const [tl, tr, br, bl] = q;
  return {
    w: (dist(tl, tr) + dist(bl, br)) / 2,
    h: (dist(tl, bl) + dist(tr, br)) / 2,
    cx: (tl.x + tr.x + br.x + bl.x) / 4,
    cy: (tl.y + tr.y + br.y + bl.y) / 4,
    angle: (Math.atan2(tr.y - tl.y, tr.x - tl.x) + Math.atan2(br.y - bl.y, br.x - bl.x)) / 2,
  };
}

/**
 * Map a later round's quads into round 1's photo using the anchor screen,
 * which is visible (red) in both photos.
 */
export function alignToAnchor(anchorRef: Quad, anchorNow: Quad, q: Quad): Quad {
  const a = measure(anchorRef);
  const b = measure(anchorNow);
  const s = a.w / b.w;
  const rot = a.angle - b.angle;
  const cos = Math.cos(rot) * s;
  const sin = Math.sin(rot) * s;
  return q.map((p) => {
    const x = p.x - b.cx;
    const y = p.y - b.cy;
    return { x: a.cx + x * cos - y * sin, y: a.cy + x * sin + y * cos };
  }) as Quad;
}

/**
 * Turn the quads of all screens (in one photo's coordinates) into canvas
 * rectangles in millimetres.
 *
 * Scale: monitors whose diagonal the owner entered give the true mm per photo
 * pixel; without any, the wall keeps its current overall size. The photo is
 * assumed to be taken roughly straight on; overall tilt is removed.
 */
export function solveLayout(
  quads: Map<string, Quad>,
  state: Pick<WallState, 'displays' | 'nodes'>,
): Map<string, Rect> {
  const out = new Map<string, Rect>();
  if (quads.size === 0) return out;
  const ms = new Map([...quads].map(([id, q]) => [id, measure(q)]));
  const angle = [...ms.values()].reduce((s, m) => s + m.angle, 0) / ms.size;
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);

  const known = [...ms].filter(([id]) => state.displays[id]?.diagonalIn);
  const ref = known.length ? known : [...ms];
  const k = ref.reduce((s, [id, m]) => s + (state.displays[id]?.w ?? 0) / m.w, 0) / ref.length || 0.27;

  // Keep the wall where it was on the canvas: align the top-left corners.
  let minX = Infinity;
  let minY = Infinity;
  const raw = new Map<string, Rect>();
  for (const [id, m] of ms) {
    const cx = m.cx * cos - m.cy * sin;
    const cy = m.cx * sin + m.cy * cos;
    const r = { x: (cx - m.w / 2) * k, y: (cy - m.h / 2) * k, w: m.w * k, h: m.h * k };
    raw.set(id, r);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
  }
  let ox = Infinity;
  let oy = Infinity;
  for (const id of ms.keys()) {
    const d = state.displays[id];
    if (!d) continue;
    const n = state.nodes[d.nodeId];
    ox = Math.min(ox, (n?.x ?? 0) + d.x);
    oy = Math.min(oy, (n?.y ?? 0) + d.y);
  }
  if (!isFinite(ox)) ox = oy = 0;
  for (const [id, r] of raw) {
    out.set(id, { x: round1(r.x - minX + ox), y: round1(r.y - minY + oy), w: round1(r.w), h: round1(r.h) });
  }
  return out;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
