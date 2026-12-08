/**
 * Drag-and-drop layout editor.
 *
 * Each monitor is drawn at its physical size (mm). Dragging a monitor moves
 * its whole PC group; hold Shift (or switch the mode) to move one monitor
 * inside its PC. Edges snap to other monitors (including bezels). The scene
 * is rendered behind the monitors as a live preview.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canvasBounds,
  displayRect,
  outerRect,
  snapOffset,
  viewRect,
  type ClientMessage,
  type ClockSync,
  type Rect,
  type WallState,
} from '@kashi/core';
import { Stage } from '../stage/Stage';

export type Selection = { kind: 'display'; id: string } | null;

interface Props {
  state: WallState;
  clock: ClockSync;
  send: (m: ClientMessage) => void;
  selected: Selection;
  onSelect: (s: Selection) => void;
  singleMode: boolean;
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

export function LayoutEditor({ state, clock, send, selected, onSelect, singleMode }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 800, h: 450 });
  const [drag, setDrag] = useState<Drag | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Apply the in-progress drag on top of the server state.
  const view = useMemo<WallState>(() => {
    if (!drag) return state;
    const s = structuredClone(state);
    if (drag.kind === 'node' && s.nodes[drag.id]) Object.assign(s.nodes[drag.id], drag.pos);
    if (drag.kind === 'display' && s.displays[drag.id]) Object.assign(s.displays[drag.id], drag.pos);
    return s;
  }, [state, drag]);

  const frame: Frame = useMemo(() => {
    if (drag) return drag.frame; // keep the view still while dragging
    const b = canvasBounds(state);
    const pad = Math.max(b.w, b.h) * 0.08 + 40;
    const vb = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad };
    const k = Math.min(box.w / vb.w, box.h / vb.h);
    return { k, x: vb.x - (box.w / k - vb.w) / 2, y: vb.y - (box.h / k - vb.h) / 2 };
  }, [state, box, drag]);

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

  const onMove = (e: React.PointerEvent) => {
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
    if (drag?.moved) commit(drag);
    setDrag(null);
  };

  // Keyboard nudging of the selection.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!selected || (e.target as HTMLElement).closest('input, textarea, select')) return;
      const dirs: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const dir = dirs[e.key];
      if (!dir) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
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
      className="editor"
      ref={boxRef}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerDown={() => onSelect(null)}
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
          const isSel = selected?.id === d.id;
          const nodeSel = selected && view.displays[selected.id]?.nodeId === d.nodeId;
          const vp = d.viewport;
          const windowed = vp && !vp.fullscreen;
          const vr = windowed ? px(viewRect(d, node)) : null;
          const fs = Math.max(10, Math.min(18, r.h / 6));
          return (
            <g
              key={d.id}
              className={`mon ${d.online ? '' : 'offline'} ${isSel ? 'selected' : ''}`}
              onPointerDown={(e) => startDrag(e, d.id)}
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
      </svg>
    </div>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;
