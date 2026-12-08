/**
 * Drag-and-drop layout editor.
 *
 * Each monitor is drawn at its physical size (mm). Dragging a monitor moves
 * its whole PC group; hold Shift (or switch the mode) to move one monitor
 * inside its PC. Edges snap to other monitors (including bezels). The scene
 * is rendered behind the monitors as a live preview.
 *
 * In zones mode the monitors are fixed and the owner draws, moves and resizes
 * zones instead; zone edges snap to monitor edges and to other zones.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canvasBounds,
  displayRect,
  dragRect,
  snapZone,
  type ZoneHandle,
  outerRect,
  snapOffset,
  viewRect,
  type ClientMessage,
  type ClockSync,
  type Rect,
  type WallState,
} from '@kashi/core';
import { Stage } from '../stage/Stage';

export type Selection = { kind: 'display'; id: string } | { kind: 'zone'; id: string } | null;
export type EditorMode = 'layout' | 'zones';

interface ZoneDrag {
  /** null while drawing a new zone */
  id: string | null;
  handle: ZoneHandle;
  startPointer: { x: number; y: number };
  startRect: Rect;
  rect: Rect;
  frame: Frame;
  lastSent: number;
  moved: boolean;
}

const HANDLES: ZoneHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

interface Props {
  state: WallState;
  clock: ClockSync;
  send: (m: ClientMessage) => void;
  selected: Selection;
  onSelect: (s: Selection) => void;
  singleMode: boolean;
  mode: EditorMode;
}

interface Drag {
  kind: 'node' | 'display';
  id: string;
  startPointer: { x: number; y: number };
  startPos: { x: number; y: number };
  pos: { x: number; y: number };
  frame: Frame;
  lastSent: number;
  moved: boolean;
}

interface Frame {
  /** px per mm */
  k: number;
  /** canvas mm shown at the top-left pixel */
  x: number;
  y: number;
}

export function LayoutEditor({ state, clock, send, selected, onSelect, singleMode, mode }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 800, h: 450 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [zdrag, setZdrag] = useState<ZoneDrag | null>(null);
  const zones = state.zones ?? [];
  const selDisplay = selected?.kind === 'display' ? selected.id : null;
  const selZone = selected?.kind === 'zone' ? selected.id : null;

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Apply the in-progress drag on top of the server state.
  const view = useMemo<WallState>(() => {
    if (!drag && !zdrag?.id) return state;
    const s = structuredClone(state);
    if (drag?.kind === 'node' && s.nodes[drag.id]) Object.assign(s.nodes[drag.id], drag.pos);
    if (drag?.kind === 'display' && s.displays[drag.id]) Object.assign(s.displays[drag.id], drag.pos);
    if (zdrag?.id) s.zones = (s.zones ?? []).map((z) => (z.id === zdrag.id ? { ...z, ...zdrag.rect } : z));
    return s;
  }, [state, drag, zdrag]);

  const frame: Frame = useMemo(() => {
    if (drag) return drag.frame; // keep the view still while dragging
    if (zdrag) return zdrag.frame;
    const b = unionRects([canvasBounds(state), ...zones]);
    const pad = Math.max(b.w, b.h) * 0.08 + 40;
    const vb = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
    const k = Math.min(box.w / vb.w, box.h / vb.h);
    return { k, x: vb.x - (box.w / k - vb.w) / 2, y: vb.y - (box.h / k - vb.h) / 2 };
  }, [state, box, drag, zdrag]);

  const toMm = (e: { clientX: number; clientY: number }) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: frame.x + (e.clientX - r.left) / frame.k, y: frame.y + (e.clientY - r.top) / frame.k };
  };

  const displays = Object.values(view.displays);

  const startDrag = (e: React.PointerEvent, displayId: string) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    onSelect({ kind: 'display', id: displayId });
    const d = state.displays[displayId];
    const single = singleMode || e.shiftKey;
    const kind = single ? 'display' : 'node';
    const id = single ? displayId : d.nodeId;
    const startPos = single ? { x: d.x, y: d.y } : { x: state.nodes[d.nodeId].x, y: state.nodes[d.nodeId].y };
    setDrag({ kind, id, startPointer: toMm(e), startPos, pos: startPos, frame, lastSent: 0, moved: false });
  };

  const commit = (d: Drag) => {
    if (d.kind === 'node') send({ type: 'node.update', nodeId: d.id, patch: { x: round(d.pos.x), y: round(d.pos.y) } });
    else send({ type: 'display.update', displayId: d.id, patch: { x: round(d.pos.x), y: round(d.pos.y), manual: true } });
  };

  // ---- zones

  const snapLines = (exceptZone: string | null) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const d of Object.values(state.displays)) {
      const r = displayRect(d, state.nodes[d.nodeId]);
      xs.push(r.x, r.x + r.w);
      ys.push(r.y, r.y + r.h);
    }
    for (const z of zones) {
      if (z.id === exceptZone) continue;
      xs.push(z.x, z.x + z.w);
      ys.push(z.y, z.y + z.h);
    }
    return { xs, ys };
  };

  const startZone = (e: React.PointerEvent, id: string, handle: ZoneHandle) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    onSelect({ kind: 'zone', id });
    const z = zones.find((x) => x.id === id);
    if (!z) return;
    const rect = { x: z.x, y: z.y, w: z.w, h: z.h };
    setZdrag({ id, handle, startPointer: toMm(e), startRect: rect, rect, frame, lastSent: 0, moved: false });
  };

  const startDraw = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    const p = toMm(e);
    const rect = { x: p.x, y: p.y, w: 0, h: 0 };
    setZdrag({ id: null, handle: 'se', startPointer: p, startRect: rect, rect, frame, lastSent: 0, moved: false });
  };

  const commitZone = (z: ZoneDrag) => {
    if (z.id) send({ type: 'zone.update', zoneId: z.id, patch: roundRect(z.rect) });
  };

  const moveZone = (e: React.PointerEvent) => {
    if (!zdrag) return;
    const p = toMm(e);
    const dx = p.x - zdrag.startPointer.x;
    const dy = p.y - zdrag.startPointer.y;
    let rect: Rect;
    let handle = zdrag.handle;
    if (zdrag.id === null) {
      const x2 = zdrag.startPointer.x + dx;
      const y2 = zdrag.startPointer.y + dy;
      rect = { x: Math.min(zdrag.startPointer.x, x2), y: Math.min(zdrag.startPointer.y, y2), w: Math.abs(dx), h: Math.abs(dy) };
      handle = ((dy < 0 ? 'n' : 's') + (dx < 0 ? 'w' : 'e')) as ZoneHandle;
    } else {
      rect = dragRect(zdrag.startRect, handle, dx, dy);
    }
    if (!e.altKey) {
      const { xs, ys } = snapLines(zdrag.id);
      rect = snapZone(rect, handle, xs, ys, 12 / zdrag.frame.k);
      if (zdrag.id === null) {
        // A new zone also snaps its starting corner.
        const opposite = ((handle.includes('n') ? 's' : 'n') + (handle.includes('w') ? 'e' : 'w')) as ZoneHandle;
        rect = snapZone(rect, opposite, xs, ys, 12 / zdrag.frame.k);
      }
    }
    const next = { ...zdrag, rect, moved: true };
    if (next.id && performance.now() - zdrag.lastSent > 100) {
      commitZone(next);
      next.lastSent = performance.now();
    }
    setZdrag(next);
  };

  const endZone = () => {
    const z = zdrag;
    setZdrag(null);
    if (!z) return;
    if (z.id) {
      if (z.moved) commitZone(z);
      return;
    }
    if (z.rect.w * z.frame.k > 12 && z.rect.h * z.frame.k > 12) {
      send({ type: 'zone.add', rect: roundRect(z.rect) });
    } else {
      onSelect(null);
    }
  };

  const onMove = (e: React.PointerEvent) => {
    if (zdrag) return moveZone(e);
    if (!drag) return;
    const p = toMm(e);
    let pos = { x: drag.startPos.x + p.x - drag.startPointer.x, y: drag.startPos.y + p.y - drag.startPointer.y };
    // Snap the moved rectangles (with bezels) to everyone else.
    const movingIds = new Set(
      Object.values(state.displays)
        .filter((d) => (drag.kind === 'node' ? d.nodeId === drag.id : d.id === drag.id))
        .map((d) => d.id),
    );
    const moving: Rect[] = [];
    const others: Rect[] = [];
    for (const d of Object.values(state.displays)) {
      const node = state.nodes[d.nodeId];
      if (movingIds.has(d.id)) {
        const n = drag.kind === 'node' ? { ...node, ...pos } : node;
        const dd = drag.kind === 'display' ? { ...d, ...pos } : d;
        moving.push(outerRect(dd, n));
      } else {
        others.push(outerRect(d, node));
      }
    }
    if (!e.altKey) {
      const snap = snapOffset(moving, others, 12 / drag.frame.k);
      pos = { x: pos.x + snap.dx, y: pos.y + snap.dy };
    }
    const next = { ...drag, pos, moved: true };
    // Stream the move so the real screens follow live.
    if (performance.now() - drag.lastSent > 100) {
      commit(next);
      next.lastSent = performance.now();
    }
    setDrag(next);
  };

  const onUp = () => {
    if (zdrag) return endZone();
    if (drag?.moved) commit(drag);
    setDrag(null);
  };

  // A zone created by drawing gets selected as soon as it exists.
  const zoneCount = useRef(zones.length);
  useEffect(() => {
    if (zones.length > zoneCount.current && mode === 'zones') onSelect({ kind: 'zone', id: zones[zones.length - 1].id });
    zoneCount.current = zones.length;
  }, [zones.length]);

  // Keyboard nudging of the selection.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!selected || (e.target as HTMLElement).closest('input, textarea, select')) return;
      const dirs: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const dir = dirs[e.key];
      if (!dir) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      if (selected.kind === 'zone') {
        const z = zones.find((x) => x.id === selected.id);
        if (z) send({ type: 'zone.update', zoneId: z.id, patch: { x: z.x + dir[0] * step, y: z.y + dir[1] * step } });
        return;
      }
      const d = state.displays[selected.id];
      if (!d) return;
      if (singleMode || e.altKey) {
        send({ type: 'display.update', displayId: d.id, patch: { x: d.x + dir[0] * step, y: d.y + dir[1] * step, manual: true } });
      } else {
        const n = state.nodes[d.nodeId];
        send({ type: 'node.update', nodeId: n.id, patch: { x: n.x + dir[0] * step, y: n.y + dir[1] * step } });
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [selected, state, send, singleMode]);

  const px = (r: Rect) => ({ x: (r.x - frame.x) * frame.k, y: (r.y - frame.y) * frame.k, w: r.w * frame.k, h: r.h * frame.k });
  const previewView = { x: frame.x, y: frame.y, w: box.w / frame.k, h: box.h / frame.k };


  return (
    <div
      className={`editor ${mode === 'zones' ? 'zones-mode' : ''}`}
      ref={boxRef}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerDown={(e) => (mode === 'zones' ? startDraw(e) : onSelect(null))}
    >
      <div className="editor-preview">
        <Stage state={view} view={previewView} width={box.w} height={box.h} clock={clock} preview />
      </div>
      <svg width={box.w} height={box.h} className="editor-svg">
        {/* Darken everything that is not a monitor: content only shows "through" the screens. */}
        <mask id="kashi-holes">
          <rect width={box.w} height={box.h} fill="white" />
          {displays.map((d) => {
            const r = px(displayRect(d, view.nodes[d.nodeId]));
            return <rect key={d.id} x={r.x} y={r.y} width={r.w} height={r.h} fill="black" />;
          })}
        </mask>
        <rect width={box.w} height={box.h} fill="rgba(14,17,23,0.88)" mask="url(#kashi-holes)" />
        {displays.length === 0 && (
          <text x={box.w / 2} y={box.h / 2} textAnchor="middle" className="editor-empty">
            No screens yet. Open the join link on each monitor.
          </text>
        )}
        {displays.map((d) => {
          const node = view.nodes[d.nodeId];
          const r = px(displayRect(d, node));
          const o = px(outerRect(d, node));
          const isSel = selDisplay === d.id;
          const nodeSel = selDisplay && view.displays[selDisplay]?.nodeId === d.nodeId;
          const vp = d.viewport;
          const windowed = vp && !vp.fullscreen;
          const vr = windowed ? px(viewRect(d, node)) : null;
          const fs = Math.max(10, Math.min(18, r.h / 6));
          return (
            <g
              key={d.id}
              className={`mon ${d.online ? '' : 'offline'} ${isSel ? 'selected' : ''} ${mode === 'zones' ? 'locked' : ''}`}
              onPointerDown={mode === 'layout' ? (e) => startDrag(e, d.id) : undefined}
            >
              {d.bezel > 0 && (
                // A frame around the screen; the inside stays clear so the preview shows through.
                <path
                  className="bezel"
                  fillRule="evenodd"
                  d={`M${o.x} ${o.y}h${o.w}v${o.h}h${-o.w}Z M${r.x} ${r.y}v${r.h}h${r.w}v${-r.h}Z`}
                />
              )}
              <rect
                x={r.x}
                y={r.y}
                width={r.w}
                height={r.h}
                className="active"
                stroke={node?.color}
                strokeWidth={isSel ? 4 : nodeSel ? 2.5 : 1.5}
              />
              {vr && <rect x={vr.x} y={vr.y} width={vr.w} height={vr.h} className="window-area" />}
              <text x={r.x + 8} y={r.y + fs + 4} fontSize={fs} fill={node?.color} className="mon-label">
                {d.label}
              </text>
              <text x={r.x + 8} y={r.y + fs * 2 + 8} fontSize={fs * 0.75} className="mon-sub">
                {node?.name}
                {!d.online ? ' · offline' : windowed ? ' · ⚠ not fullscreen' : ''}
              </text>
            </g>
          );
        })}
        {(view.zones ?? []).map((z) => {
          const r = px(z);
          const sel = selZone === z.id;
          const editable = mode === 'zones';
          return (
            <g
              key={z.id}
              className={`zone ${editable ? 'editable' : ''} ${sel ? 'selected' : ''}`}
              onPointerDown={editable ? (e) => startZone(e, z.id, 'move') : undefined}
            >
              <rect x={r.x} y={r.y} width={r.w} height={r.h} className="zone-rect" />
              <text x={r.x + 6} y={r.y + 16} className="zone-label">
                {z.name} · {z.content.kind}
              </text>
              {sel &&
                editable &&
                HANDLES.map((h) => {
                  const hx = r.x + (h.includes('w') ? 0 : h.includes('e') ? r.w : r.w / 2);
                  const hy = r.y + (h.includes('n') ? 0 : h.includes('s') ? r.h : r.h / 2);
                  return (
                    <rect
                      key={h}
                      className={`zone-handle h-${h}`}
                      x={hx - 6}
                      y={hy - 6}
                      width={12}
                      height={12}
                      onPointerDown={(e) => startZone(e, z.id, h)}
                    />
                  );
                })}
            </g>
          );
        })}
        {zdrag && zdrag.id === null && zdrag.moved && (() => {
          const r = px(zdrag.rect);
          return <rect x={r.x} y={r.y} width={r.w} height={r.h} className="zone-draw" />;
        })()}
      </svg>
    </div>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;
const roundRect = (r: Rect) => ({ x: round(r.x), y: round(r.y), w: Math.max(1, round(r.w)), h: Math.max(1, round(r.h)) });

function unionRects(rs: Rect[]): Rect {
  const valid = rs.filter((r) => r.w > 0 && r.h > 0);
  if (!valid.length) return rs[0];
  const x = Math.min(...valid.map((r) => r.x));
  const y = Math.min(...valid.map((r) => r.y));
  return { x, y, w: Math.max(...valid.map((r) => r.x + r.w)) - x, h: Math.max(...valid.map((r) => r.y + r.h)) - y };
}
