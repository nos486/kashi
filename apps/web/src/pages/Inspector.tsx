import { useState } from 'react';
import { NODE_COLORS, type ClientMessage, type WallState } from '@kashi/core';
import type { Selection } from './LayoutEditor';

interface Props {
  state: WallState;
  send: (m: ClientMessage) => void;
  selected: Selection;
  onSelect: (s: Selection) => void;
}

export function Inspector({ state, send, selected, onSelect }: Props) {
  const d = selected?.kind === 'display' ? state.displays[selected.id] : null;
  const displays = Object.values(state.displays);

  if (!d) {
    return (
      <div className="panel">
        <p className="muted">Select a monitor in the layout to set its real size, bezel and position.</p>
        <ul className="mon-list">
          {displays.map((x) => {
            const n = state.nodes[x.nodeId];
            return (
              <li key={x.id} onClick={() => onSelect({ kind: 'display', id: x.id })}>
                <span className="swatch" style={{ background: n?.color }} />
                <b>{x.label}</b> {n?.name}
                <span className={`dot ${x.online ? 'ok' : 'bad'}`} />
                {x.viewport && (
                  <span className="muted small">
                    {x.viewport.screenW}×{x.viewport.screenH}
                    {x.viewport.fullscreen ? '' : ' · windowed'}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  const node = state.nodes[d.nodeId];
  const vp = d.viewport;
  const upd = (patch: Extract<ClientMessage, { type: 'display.update' }>['patch']) =>
    send({ type: 'display.update', displayId: d.id, patch });
  const updNode = (patch: Extract<ClientMessage, { type: 'node.update' }>['patch']) =>
    send({ type: 'node.update', nodeId: node.id, patch });

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="swatch big" style={{ background: node?.color }} />
        <div>
          <h3>
            {d.label} <span className="muted">on {node?.name}</span>
          </h3>
          <div className="muted small">
            <span className={`dot ${d.online ? 'ok' : 'bad'}`} /> {d.online ? 'online' : 'offline'}
            {vp && (
              <>
                {' '}
                · {vp.screenW}×{vp.screenH} CSS px{vp.dpr !== 1 ? ` @${vp.dpr}x` : ''} ·{' '}
                {vp.fullscreen ? 'fullscreen' : <span className="warn">window {vp.innerW}×{vp.innerH}, not fullscreen</span>}
              </>
            )}
          </div>
        </div>
      </div>

      <Identity state={state} send={send} displayId={d.id} />

      <h4>Monitor</h4>
      <div className="form-grid">
        <label>Label</label>
        <TextField value={d.label} onCommit={(v) => upd({ label: v })} />
        <label>Diagonal (inch)</label>
        <NumberField value={d.diagonalIn} placeholder="auto" onCommit={(v) => upd({ diagonalIn: v })} />
        <label>Width × height (mm)</label>
        <div className="pair">
          <NumberField value={round(d.w)} onCommit={(v) => v && upd({ w: v, diagonalIn: null, manual: true })} />
          <NumberField value={round(d.h)} onCommit={(v) => v && upd({ h: v, diagonalIn: null, manual: true })} />
        </div>
        <label>Bezel (mm)</label>
        <div className="pair">
          <NumberField value={d.bezel} onCommit={(v) => upd({ bezel: v ?? 0 })} />
          <button
            type="button"
            title="Use this bezel for every monitor"
            onClick={() =>
              displays.filter((x) => x.id !== d.id && x.bezel !== d.bezel).forEach((x) => send({ type: 'display.update', displayId: x.id, patch: { bezel: d.bezel } }))
            }
          >
            All
          </button>
        </div>
        <label>Position in PC (mm)</label>
        <div className="pair">
          <NumberField value={round(d.x)} onCommit={(v) => upd({ x: v ?? 0, manual: true })} />
          <NumberField value={round(d.y)} onCommit={(v) => upd({ y: v ?? 0, manual: true })} />
        </div>
      </div>
      <p className="muted small">
        Enter the diagonal of the visible picture (or measure width and height with a ruler). The bezel is the frame
        thickness: neighbours move away to make room for it, so lines continue straight behind the frames.
      </p>

      <h4>PC</h4>
      <div className="form-grid">
        <label>Name</label>
        <TextField value={node.name} onCommit={(v) => updNode({ name: v })} />
        <label>Color</label>
        <div className="colors">
          {NODE_COLORS.map((c) => (
            <button
              key={c}
              className={`color ${c === node.color ? 'active' : ''}`}
              style={{ background: c }}
              onClick={() => updNode({ color: c })}
              aria-label={c}
            />
          ))}
        </div>
        <label>Position (mm)</label>
        <div className="pair">
          <NumberField value={round(node.x)} onCommit={(v) => updNode({ x: v ?? 0 })} />
          <NumberField value={round(node.y)} onCommit={(v) => updNode({ y: v ?? 0 })} />
        </div>
      </div>
      <div className="row">
        <button onClick={() => send({ type: 'node.autoArrange', nodeId: node.id })}>Re-arrange from OS layout</button>
        {!d.online && (
          <button
            className="danger"
            onClick={() => {
              send({ type: 'display.remove', displayId: d.id });
              onSelect(null);
            }}
          >
            Remove monitor
          </button>
        )}
      </div>
    </div>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Which machine is in this slot. Every screen keeps a stable id in its
 * browser; a screen that comes back with a new id (new browser profile,
 * cleared data) can be put back into its old, saved slot here.
 */
function Identity({ state, send, displayId }: { state: WallState; send: Props['send']; displayId: string }) {
  const d = state.displays[displayId];
  const aliases = Object.entries(state.aliases ?? {}).filter(([, to]) => to === displayId).map(([from]) => from);
  const free = Object.values(state.displays).filter((x) => !x.online && x.id !== displayId);
  return (
    <>
      <h4>Identity</h4>
      <div className="form-grid">
        <label>Screen ID</label>
        <code className="small ellipsis" title={d.id}>{d.id}</code>
        {aliases.length > 0 && (
          <>
            <label>Also joins as</label>
            <code className="small ellipsis" title={aliases.join('\n')}>{aliases.join(', ')}</code>
          </>
        )}
        {d.online && free.length > 0 && (
          <>
            <label>This is really…</label>
            <select
              value=""
              onChange={(e) => e.target.value && send({ type: 'display.reassign', displayId, toId: e.target.value })}
            >
              <option value="">choose a saved offline screen</option>
              {free.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label} · {state.nodes[x.nodeId]?.name} (offline)
                </option>
              ))}
            </select>
          </>
        )}
      </div>
      {d.online && aliases.length > 0 && (
        <div className="row">
          <button onClick={() => send({ type: 'display.reassign', displayId, toId: null })}>Make it a new screen</button>
        </div>
      )}
      <p className="muted small">
        A screen that reloads or restarts comes back to this slot by itself. If a machine shows up as a new screen (new
        browser profile or cleared data), pick its old slot under “This is really…”: it moves there with all saved
        settings and stays there next time.
      </p>
    </>
  );
}

export function NumberField({
  value,
  onCommit,
  placeholder,
  step = 'any',
}: {
  value: number | null;
  onCommit: (v: number | null) => void;
  placeholder?: string;
  step?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const v = text.trim() === '' ? null : Number(text);
    if (v === null || isFinite(v)) onCommit(v);
    setText(null);
  };
  return (
    <input
      type="number"
      step={step}
      placeholder={placeholder}
      value={text ?? (value ?? '')}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}

export function TextField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null && text.trim() && text !== value) onCommit(text.trim());
    setText(null);
  };
  return (
    <input
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}
