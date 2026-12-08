import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { ServerInfo } from '../api';

/** How to get more screens (and other control devices) onto this wall. */
export function ConnectPanel({ code, token, info }: { code: string; token: string; info: ServerInfo | null }) {
  const origin = window.location.origin;
  const isLocal = /^(localhost|127\.|\[::1\])/.test(window.location.hostname);
  // When the panel is opened on the server PC itself (localhost), other PCs need the LAN address.
  const bases = isLocal && info?.lanUrls.length ? info.lanUrls : [origin];
  const joinUrl = `${bases[0]}/w/${code}/screen`;
  const controlUrl = `${bases[0]}/w/${code}/control#t=${encodeURIComponent(token)}`;

  return (
    <div className="panel">
      <h4>1. Open on every monitor</h4>
      <p className="muted small">On each PC open this address in Chrome or Edge, once per monitor (or use “Open on all monitors”), then go fullscreen.</p>
      <CopyLine text={joinUrl} />
      {bases.slice(1).map((b) => (
        <CopyLine key={b} text={`${b}/w/${code}/screen`} />
      ))}
      <p className="muted small">
        Or open <code>{bases[0]}</code> and type the code <b>{code}</b>.
      </p>
      <Qr text={joinUrl} />

      <h4>2. Kiosk mode (optional)</h4>
      <p className="muted small">
        Starts fullscreen without clicks and allows video with sound. Run one command per monitor: set the window position to
        that monitor's top-left corner, give each monitor its own <code>d</code> and profile folder, and use the same{' '}
        <code>node</code> for all monitors of one PC.
      </p>
      <pre className="cmd">{`chrome --kiosk --autoplay-policy=no-user-gesture-required \\
  --window-position=1920,0 --user-data-dir=/tmp/kashi-2 \\
  "${joinUrl}?kiosk&node=pc1&d=2"`}</pre>

      <h4>Control from another device</h4>
      <p className="muted small">This link includes the owner key. Anyone with it can control the wall.</p>
      <CopyLine text={controlUrl} secret />
    </div>
  );
}

function CopyLine({ text, secret }: { text: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(!secret);
  return (
    <div className="copy-line">
      <input readOnly value={shown ? text : '•'.repeat(32)} onFocus={(e) => e.target.select()} />
      {secret && !shown && <button onClick={() => setShown(true)}>Show</button>}
      <button
        onClick={async () => {
          await navigator.clipboard?.writeText(text).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function Qr({ text }: { text: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(text, { margin: 1, width: 220, color: { dark: '#0b0d12', light: '#ffffff' } }).then(setSrc, () => {});
  }, [text]);
  return src ? <img className="qr" src={src} alt="QR code of the join link" /> : null;
}
