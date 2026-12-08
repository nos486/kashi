/**
 * Remote control for a page in the server's browser: shows the page's frames
 * and sends clicks, scrolling and typing back to the server.
 */
import { useEffect, useRef, useState } from 'react';
import type { ClientMessage, Share } from '@kashi/core';

type BrowserInput = Extract<ClientMessage, { type: 'browser.input' }>['input'];
import { useShareView } from '../rtc';

export function RemoteBrowser({ share, send, onClose }: { share: Share; send: (m: ClientMessage) => void; onClose: () => void }) {
  const { frame } = useShareView(share.id);
  const [url, setUrl] = useState(share.url ?? '');
  const imgRef = useRef<HTMLImageElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const lastMove = useRef(0);
  const width = share.width ?? 1920;
  const height = share.height ?? 1080;

  useEffect(() => setUrl(share.url ?? ''), [share.url]);
  useEffect(() => boxRef.current?.focus(), []);

  const input = (i: BrowserInput) => send({ type: 'browser.input', shareId: share.id, input: i });
  const pos = (e: { clientX: number; clientY: number }) => {
    const r = imgRef.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * width), y: Math.round(((e.clientY - r.top) / r.height) * height) };
  };
  const button = (b: number) => (b === 2 ? 'right' : b === 1 ? 'middle' : 'left') as 'left' | 'right' | 'middle';

  const go = () => {
    let u = url.trim();
    if (u && !/^https?:\/\//i.test(u)) u = `https://${u}`;
    if (u) send({ type: 'browser.navigate', shareId: share.id, url: u });
  };

  return (
    <div className="rb-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rb">
        <div className="rb-bar">
          <button title="Back" onClick={() => send({ type: 'browser.navigate', shareId: share.id, action: 'back' })}>←</button>
          <button title="Forward" onClick={() => send({ type: 'browser.navigate', shareId: share.id, action: 'forward' })}>→</button>
          <button title="Reload" onClick={() => send({ type: 'browser.navigate', shareId: share.id, action: 'reload' })}>⟳</button>
          <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
          <button onClick={go}>Go</button>
          <button className="primary" onClick={onClose}>Done</button>
        </div>
        <div
          className="rb-view"
          ref={boxRef}
          tabIndex={0}
          onKeyDown={(e) => {
            e.preventDefault();
            if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) input({ kind: 'text', text: e.key });
            else input({ kind: 'key', action: 'down', key: e.key });
          }}
          onKeyUp={(e) => {
            e.preventDefault();
            if (!(e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) input({ kind: 'key', action: 'up', key: e.key });
          }}
          onPaste={(e) => {
            e.preventDefault();
            const t = e.clipboardData.getData('text');
            if (t) input({ kind: 'text', text: t.slice(0, 2000) });
          }}
        >
          {frame ? (
            <img
              ref={imgRef}
              src={frame}
              alt=""
              draggable={false}
              style={{ aspectRatio: `${width} / ${height}` }}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                boxRef.current?.focus();
                (e.target as Element).setPointerCapture(e.pointerId);
                input({ kind: 'mouse', action: 'down', ...pos(e), button: button(e.button) });
              }}
              onPointerUp={(e) => input({ kind: 'mouse', action: 'up', ...pos(e), button: button(e.button) })}
              onPointerMove={(e) => {
                const now = performance.now();
                if (now - lastMove.current < 40) return;
                lastMove.current = now;
                input({ kind: 'mouse', action: 'move', ...pos(e) });
              }}
              onWheel={(e) => input({ kind: 'wheel', ...pos(e), dx: e.deltaX, dy: e.deltaY })}
            />
          ) : (
            <div className="rb-wait">Opening the page on the server…</div>
          )}
        </div>
        <p className="muted small">
          Click into the page to type. What you do here is what the screens show. Logins stay in the server's browser
          profile.
        </p>
      </div>
    </div>
  );
}
