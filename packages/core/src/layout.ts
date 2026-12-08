import type { Display, Rect, Viewport, WallNode, WallState } from './types';

/** Fallback physical size of one CSS pixel (mm) when the owner has not entered a monitor size. */
export const DEFAULT_MM_PER_PX = 0.27;

export const NODE_COLORS = [
  '#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22', '#1abc9c', '#ec407a',
];

/** Physical width/height (mm) of a monitor from its diagonal (inches) and pixel aspect ratio. */
export function sizeFromDiagonal(diagonalIn: number, pxW: number, pxH: number): { w: number; h: number } {
  const diagMm = diagonalIn * 25.4;
  const d = Math.hypot(pxW, pxH);
  return { w: (diagMm * pxW) / d, h: (diagMm * pxH) / d };
}

/** Physical size of a monitor from what we know about it. */
export function displaySize(d: Pick<Display, 'diagonalIn' | 'w' | 'h'>, vp: Viewport): { w: number; h: number } {
  if (d.diagonalIn) return sizeFromDiagonal(d.diagonalIn, vp.screenW, vp.screenH);
  return { w: vp.screenW * DEFAULT_MM_PER_PX, h: vp.screenH * DEFAULT_MM_PER_PX };
}

/** Absolute rectangle of a display's active area on the canvas (mm). */
export function displayRect(d: Display, node: WallNode | undefined): Rect {
  return { x: (node?.x ?? 0) + d.x, y: (node?.y ?? 0) + d.y, w: d.w, h: d.h };
}

/** Rectangle including the bezel. */
export function outerRect(d: Display, node: WallNode | undefined): Rect {
  const r = displayRect(d, node);
  return { x: r.x - d.bezel, y: r.y - d.bezel, w: r.w + 2 * d.bezel, h: r.h + 2 * d.bezel };
}

/**
 * The part of the canvas a window actually shows (mm). A fullscreen window
 * shows its whole monitor; a smaller window shows only the part of the canvas
 * that is behind it, like a hole in the monitor.
 */
export function viewRect(d: Display, node: WallNode | undefined): Rect {
  const r = displayRect(d, node);
  const vp = d.viewport;
  if (!vp) return r;
  const kx = r.w / vp.screenW;
  const ky = r.h / vp.screenH;
  return { x: r.x + vp.offX * kx, y: r.y + vp.offY * ky, w: vp.innerW * kx, h: vp.innerH * ky };
}

/** Bounding box of all displays: this is the "one big screen" content is laid out on. */
export function canvasBounds(state: Pick<WallState, 'displays' | 'nodes'>): Rect {
  const ds = Object.values(state.displays);
  if (ds.length === 0) return { x: 0, y: 0, w: 1600, h: 900 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const d of ds) {
    const r = displayRect(d, state.nodes[d.nodeId]);
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/**
 * Lay out the displays of one PC from the operating system's monitor
 * arrangement. Only displays that were not moved by hand are touched.
 * Positions use the average mm-per-pixel of the PC's monitors so the
 * relative arrangement matches the OS settings.
 */
export function autoArrangeNode(displays: Display[]): Map<string, { x: number; y: number }> {
  const withVp = displays.filter((d) => d.viewport);
  const out = new Map<string, { x: number; y: number }>();
  if (withVp.length === 0) return out;
  const k = withVp.reduce((s, d) => s + d.w / d.viewport!.screenW, 0) / withVp.length;
  const minL = Math.min(...withVp.map((d) => d.viewport!.osLeft));
  const minT = Math.min(...withVp.map((d) => d.viewport!.osTop));
  const placed: Rect[] = withVp.filter((d) => d.manual).map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h }));
  const auto = withVp
    .filter((d) => !d.manual)
    .sort((a, b) => a.viewport!.osLeft - b.viewport!.osLeft || a.viewport!.osTop - b.viewport!.osTop || a.id.localeCompare(b.id));
  for (const d of auto) {
    const r = { x: (d.viewport!.osLeft - minL) * k, y: (d.viewport!.osTop - minT) * k, w: d.w, h: d.h };
    // Browsers that do not expose monitor positions report every monitor at
    // 0,0. Put overlapping monitors side by side instead; the owner can then
    // drag them where they really are.
    while (placed.some((p) => overlaps(p, r))) {
      r.x = Math.max(...placed.filter((p) => overlaps(p, r)).map((p) => p.x + p.w));
    }
    placed.push(r);
    out.set(d.id, { x: r.x, y: r.y });
  }
  return out;
}

function overlaps(a: Rect, b: Rect): boolean {
  const e = 0.5;
  return a.x < b.x + b.w - e && b.x < a.x + a.w - e && a.y < b.y + b.h - e && b.y < a.y + a.h - e;
}

/**
 * Edge snapping for the layout editor.
 * Given the rectangles being dragged (already offset by the drag) and the
 * other rectangles, returns the correction (dx, dy) that makes the closest
 * edges touch, if they are within `threshold`.
 */
export function snapOffset(moving: Rect[], others: Rect[], threshold: number): { dx: number; dy: number } {
  let bestX = { d: threshold, v: 0 };
  let bestY = { d: threshold, v: 0 };
  const consider = (best: { d: number; v: number }, delta: number) => {
    const a = Math.abs(delta);
    if (a < best.d) {
      best.d = a;
      best.v = delta;
    }
  };
  for (const m of moving) {
    for (const o of others) {
      const overlapY = m.y < o.y + o.h + threshold && o.y < m.y + m.h + threshold;
      const overlapX = m.x < o.x + o.w + threshold && o.x < m.x + m.w + threshold;
      if (overlapY) {
        consider(bestX, o.x + o.w - m.x); // left edge to other's right edge
        consider(bestX, o.x - (m.x + m.w)); // right edge to other's left edge
        consider(bestX, o.x - m.x); // align left edges
        consider(bestX, o.x + o.w - (m.x + m.w)); // align right edges
      }
      if (overlapX) {
        consider(bestY, o.y + o.h - m.y);
        consider(bestY, o.y - (m.y + m.h));
        consider(bestY, o.y - m.y);
        consider(bestY, o.y + o.h - (m.y + m.h));
      }
    }
  }
  return { dx: bestX.v, dy: bestY.v };
}

/** Where to put a PC that just joined: to the right of everything else. */
export function placeNewNode(state: Pick<WallState, 'displays' | 'nodes'>): { x: number; y: number } {
  if (Object.keys(state.displays).length === 0) return { x: 0, y: 0 };
  const b = canvasBounds(state);
  return { x: b.x + b.w + 20, y: b.y };
}

/**
 * After a display grew (size or bezel), move whatever now overlaps it just
 * far enough to touch again: other PCs move as a group, monitors of the same
 * PC move alone. Overlaps are resolved along the axis with the smaller
 * overlap, away from the grown display.
 */
export function pushApart(state: Pick<WallState, 'displays' | 'nodes'>, displayId: string): void {
  const d = state.displays[displayId];
  if (!d) return;
  const a = outerRect(d, state.nodes[d.nodeId]);
  const push = (rects: Rect[]): { dx: number; dy: number } => {
    let dx = 0;
    let dy = 0;
    for (const r of rects) {
      const ox = Math.min(a.x + a.w, r.x + r.w) - Math.max(a.x, r.x);
      const oy = Math.min(a.y + a.h, r.y + r.h) - Math.max(a.y, r.y);
      if (ox <= 0.01 || oy <= 0.01) continue;
      if (ox <= oy) {
        const dir = r.x + r.w / 2 >= a.x + a.w / 2 ? 1 : -1;
        if (Math.abs(ox) > Math.abs(dx)) dx = dir * ox;
      } else {
        const dir = r.y + r.h / 2 >= a.y + a.h / 2 ? 1 : -1;
        if (Math.abs(oy) > Math.abs(dy)) dy = dir * oy;
      }
    }
    return { dx, dy };
  };
  // Monitors of the same PC.
  for (const o of Object.values(state.displays)) {
    if (o.id === d.id || o.nodeId !== d.nodeId) continue;
    const { dx, dy } = push([outerRect(o, state.nodes[o.nodeId])]);
    if (dx || dy) {
      o.x += dx;
      o.y += dy;
      o.manual = true;
    }
  }
  // Other PCs, as a whole.
  for (const n of Object.values(state.nodes)) {
    if (n.id === d.nodeId) continue;
    const rects = Object.values(state.displays)
      .filter((o) => o.nodeId === n.id)
      .map((o) => outerRect(o, n));
    const { dx, dy } = push(rects);
    n.x += dx;
    n.y += dy;
  }
}

/** The overlap of two rectangles, or null. */
export function intersectRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w);
  const bt = Math.min(a.y + a.h, b.y + b.h);
  return r - x > 1e-6 && bt - y > 1e-6 ? { x, y, w: r - x, h: bt - y } : null;
}

/** Which edges a zone drag moves: 'move' moves all, otherwise a combination of n/s/e/w. */
export type ZoneHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Apply a pointer delta (mm) to a rectangle for a zone drag handle. */
export function dragRect(r: Rect, handle: ZoneHandle, dx: number, dy: number, min = 10): Rect {
  if (handle === 'move') return { ...r, x: r.x + dx, y: r.y + dy };
  let { x, y } = r;
  let x2 = r.x + r.w;
  let y2 = r.y + r.h;
  if (handle.includes('w')) x = Math.min(x + dx, x2 - min);
  if (handle.includes('e')) x2 = Math.max(x2 + dx, x + min);
  if (handle.includes('n')) y = Math.min(y + dy, y2 - min);
  if (handle.includes('s')) y2 = Math.max(y2 + dy, y + min);
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Snap the moved edges of a zone to the given vertical (xs) and horizontal
 * (ys) lines, e.g. monitor edges, when they are within `threshold` mm.
 */
export function snapZone(r: Rect, handle: ZoneHandle, xs: number[], ys: number[], threshold: number): Rect {
  const near = (v: number) => {
    let best: number | null = null;
    for (const c of xsOrYs) if (Math.abs(c - v) <= threshold && (best === null || Math.abs(c - v) < Math.abs(best - v))) best = c;
    return best;
  };
  let xsOrYs = xs;
  const left = handle === 'move' || handle.includes('w');
  const right = handle === 'move' || handle.includes('e');
  const top = handle === 'move' || handle.includes('n');
  const bottom = handle === 'move' || handle.includes('s');
  let { x, y, w, h } = r;
  const l = left ? near(x) : null;
  const rr = right ? near(x + w) : null;
  xsOrYs = ys;
  const t = top ? near(y) : null;
  const b = bottom ? near(y + h) : null;
  if (handle === 'move') {
    const dx = [l === null ? null : l - x, rr === null ? null : rr - (x + w)].filter((v): v is number => v !== null);
    const dy = [t === null ? null : t - y, b === null ? null : b - (y + h)].filter((v): v is number => v !== null);
    if (dx.length) x += dx.reduce((a, c) => (Math.abs(c) < Math.abs(a) ? c : a));
    if (dy.length) y += dy.reduce((a, c) => (Math.abs(c) < Math.abs(a) ? c : a));
    return { x, y, w, h };
  }
  if (l !== null) (w += x - l), (x = l);
  if (rr !== null) w = rr - x;
  if (t !== null) (h += y - t), (y = t);
  if (b !== null) h = b - y;
  return { x, y, w: Math.max(1, w), h: Math.max(1, h) };
}
