/**
 * Live screen sharing.
 *
 * A control browser captures a tab, window or screen (getDisplayMedia) and
 * announces it as a "share". Every browser that renders a zone showing that
 * share asks for it (`want`); the sharer answers with a WebRTC offer and the
 * video flows peer to peer. Signalling goes over the wall's WebSocket. ICE
 * candidates are gathered before sending (no trickle), which keeps the
 * protocol to one offer and one answer. On a LAN no STUN server is needed.
 *
 * When a direct connection cannot be made (firewalls, blocked UDP, NAT, mDNS
 * not resolving), the viewer falls back to the relay: it asks the sharer for
 * JPEG frames, which travel through the server over the same WebSocket. The
 * viewer keeps retrying WebRTC now and then and switches back when it works.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { ClientMessage, WallState } from '@kashi/core';
import { api } from './api';
import type { RtcMessage, WallConnection } from './useWall';

/** Ask again for a direct connection after this long without one. */
const RETRY_MS = 8000;
/** While on the relay, try a direct connection again this often. */
const RETRY_RELAYED_MS = 45000;
/** Give WebRTC this long before falling back to the relay. */
const RELAY_AFTER_MS = 6000;
/** Viewers renew their relay request this often; the sharer forgets them after RELAY_TTL_MS. */
const RELAY_PING_MS = 3000;
const RELAY_TTL_MS = 10000;
const RELAY_FPS = 8;
const RELAY_MAX_W = 1280;

export type ShareStatus = 'none' | 'local' | 'connecting' | 'direct' | 'relay';

interface Hosted {
  stream: MediaStream;
  label: string;
  peers: Map<string, RTCPeerConnection>;
  announcedAt: number;
  /** Viewers on the relay, with the time of their last request. */
  relays: Map<string, number>;
  pumping: boolean;
  stopped: boolean;
}

interface Viewing {
  /** `${sharer conn}|${own conn}`: when either changes, the connection is redone. */
  key: string;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  createdAt: number;
  askedAt: number;
  relay: boolean;
  relayPingAt: number;
  frameUrl: string | null;
  /** Counters shown on the screen while it waits, to diagnose connection problems. */
  stats: { wants: number; offers: number; relays: number; frames: number };
}

const isConnected = (pc: RTCPeerConnection | null) =>
  !!pc && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');

export class ShareHub {
  private hosted = new Map<string, Hosted>();
  private viewing = new Map<string, Viewing>();
  private refs = new Map<string, number>();
  private listeners = new Set<() => void>();
  private state: WallState | null = null;
  private connId: string | null = null;
  private ice: RTCIceServer[] = [];
  private timer = 0;
  private counter = 0;

  constructor(
    private send: (m: ClientMessage) => void,
    private buffered: () => number = () => 0,
  ) {
    api.info().then((i) => (this.ice = i.iceServers ?? []), () => {});
    this.timer = window.setInterval(() => this.reconcile(), 1000);
  }

  dispose() {
    clearInterval(this.timer);
    for (const id of [...this.hosted.keys()]) this.stop(id);
    for (const id of [...this.viewing.keys()]) this.closeView(id);
  }

  // ---- store for React

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  /** The video stream for a share: the local capture, or the received one once it is connected. */
  stream(shareId: string): MediaStream | null {
    const h = this.hosted.get(shareId);
    if (h) return h.stream;
    const v = this.viewing.get(shareId);
    return v && v.stream && isConnected(v.pc) ? v.stream : null;
  }

  /** The latest relayed frame (object URL) while the share comes through the server. */
  frame(shareId: string): string | null {
    const v = this.viewing.get(shareId);
    return v && !isConnected(v.pc) ? v.frameUrl : null;
  }

  status(shareId: string): ShareStatus {
    if (this.hosted.has(shareId)) return 'local';
    const v = this.viewing.get(shareId);
    if (!v) return 'none';
    if (v.stream && isConnected(v.pc)) return 'direct';
    if (v.relay) return 'relay';
    return 'connecting';
  }

  /** One line for the screen while a share is not showing yet. */
  diagnose(shareId: string): string {
    const v = this.viewing.get(shareId);
    const st = v?.stats;
    const pc = v?.pc;
    return [
      `build ${__KASHI_BUILD__}`,
      `socket ${this.connId ? 'ok' : 'none'}`,
      st ? `asked ${st.wants}, offers ${st.offers}, relay requests ${st.relays}, frames ${st.frames}` : 'not requested',
      pc ? `webrtc ${pc.connectionState}/${pc.iceConnectionState}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  isLocal(shareId: string) {
    return this.hosted.has(shareId);
  }

  /** A zone that shows this share is on screen. Returns the release function. */
  acquire(shareId: string): () => void {
    this.refs.set(shareId, (this.refs.get(shareId) ?? 0) + 1);
    this.reconcile();
    return () => {
      const n = (this.refs.get(shareId) ?? 1) - 1;
      if (n > 0) this.refs.set(shareId, n);
      else this.refs.delete(shareId);
      this.reconcile();
    };
  }

  update(state: WallState | null, connId: string | null) {
    const reconnected = connId !== this.connId;
    this.state = state;
    this.connId = connId;
    // After our socket reconnects the server has forgotten our shares: announce them again.
    if (reconnected && connId) {
      for (const [id, h] of this.hosted) {
        h.peers.forEach((pc) => pc.close());
        h.peers.clear();
        h.relays.clear();
        h.announcedAt = Date.now();
        this.send({ type: 'share.start', shareId: id, label: h.label });
      }
    }
    // Someone else stopped one of our shares.
    if (state && connId) {
      for (const [id, h] of this.hosted) {
        if (!state.shares[id] && Date.now() - h.announcedAt > 3000) this.stop(id, false);
      }
    }
    this.reconcile();
  }

  // ---- sharing

  /** Ask the user what to share and announce it. Reusing an id puts the new capture where the old one was shown. */
  async start(label: string, shareId = randomShareId()): Promise<string> {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 60 } },
      audio: false,
    });
    const track = stream.getVideoTracks()[0];
    if (track && 'contentHint' in track) track.contentHint = 'detail';
    if (this.hosted.has(shareId)) this.stop(shareId, false);
    const surface = (track?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface;
    const kind = surface === 'browser' ? 'Tab' : surface === 'window' ? 'Window' : surface === 'monitor' ? 'Screen' : 'Share';
    const name = label || `${kind} ${++this.counter}`;
    this.hosted.set(shareId, { stream, label: name, peers: new Map(), announcedAt: Date.now(), relays: new Map(), pumping: false, stopped: false });
    track?.addEventListener('ended', () => this.stop(shareId));
    this.send({ type: 'share.start', shareId, label: name.slice(0, 80) });
    this.emit();
    return shareId;
  }

  stop(shareId: string, announce = true) {
    const h = this.hosted.get(shareId);
    if (!h) return;
    this.hosted.delete(shareId);
    h.stopped = true;
    h.peers.forEach((pc) => pc.close());
    h.stream.getTracks().forEach((t) => t.stop());
    if (announce) this.send({ type: 'share.stop', shareId });
    this.emit();
  }

  /** Handle a signalling message or relayed frame from the server. */
  async handle(msg: RtcMessage) {
    if (msg.type === 'share.frame') return this.onFrame(msg.shareId, msg.jpeg);
    const { from, shareId, data } = msg;
    const h = this.hosted.get(shareId);
    if (h) {
      if (data.kind === 'want') {
        h.peers.get(from)?.close();
        const pc = this.peer();
        h.peers.set(from, pc);
        h.stream.getTracks().forEach((t) => pc.addTrack(t, h.stream));
        pc.onconnectionstatechange = () => {
          if (['failed', 'closed'].includes(pc.connectionState) && h.peers.get(from) === pc) {
            pc.close();
            h.peers.delete(from);
          }
          this.emit();
        };
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc);
        if (h.peers.get(from) !== pc) return;
        this.send({ type: 'rtc', to: from, shareId, data: { kind: 'offer', sdp: pc.localDescription!.sdp } });
      } else if (data.kind === 'answer' && data.sdp) {
        await h.peers.get(from)?.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(() => {});
      } else if (data.kind === 'relay') {
        const isNew = !h.relays.has(from);
        h.relays.set(from, Date.now());
        if (isNew) this.emit();
        void this.pump(shareId, h);
      } else if (data.kind === 'bye') {
        h.peers.get(from)?.close();
        h.peers.delete(from);
        h.relays.delete(from);
      }
      return;
    }
    const v = this.viewing.get(shareId);
    if (!v || data.kind !== 'offer' || !data.sdp) return;
    v.stats.offers++;
    if (this.state?.shares[shareId]?.connId !== from) return;
    v.pc?.close();
    const pc = this.peer();
    v.pc = pc;
    pc.ontrack = (e) => {
      if (v.pc !== pc) return;
      v.stream = e.streams[0] ?? new MediaStream([e.track]);
      this.emit();
    };
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
      if (v.pc === pc) this.emit();
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    if (v.pc !== pc) return;
    this.send({ type: 'rtc', to: from, shareId, data: { kind: 'answer', sdp: pc.localDescription!.sdp } });
  }

  private onFrame(shareId: string, jpeg: string) {
    const v = this.viewing.get(shareId);
    if (!v) return;
    v.stats.frames++;
    const bin = atob(jpeg);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const old = v.frameUrl;
    v.frameUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    // Keep the previous frame alive a moment so the <img> never shows a broken link.
    if (old) setTimeout(() => URL.revokeObjectURL(old), 1500);
    this.emit();
  }

  /**
   * Send JPEG frames of a local share to the viewers on the relay, about
   * RELAY_FPS per second, until none is left. Uses MediaStreamTrackProcessor
   * where available (not slowed down when this tab is in the background).
   */
  private async pump(shareId: string, h: Hosted) {
    if (h.pumping) return;
    h.pumping = true;
    const track = h.stream.getVideoTracks()[0];
    let quality = 0.7;
    let lastSent = 0;
    let busy = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;

    const active = () => {
      const now = Date.now();
      for (const [id, t] of h.relays) if (now - t > RELAY_TTL_MS) h.relays.delete(id);
      return !h.stopped && h.relays.size > 0 && track?.readyState === 'live';
    };

    const sendFrame = async (src: CanvasImageSource, w: number, h0: number) => {
      const now = performance.now();
      if (busy || now - lastSent < 1000 / RELAY_FPS || this.buffered() > 1_500_000 || !w || !h0) return;
      busy = true;
      lastSent = now;
      try {
        const scale = Math.min(1, RELAY_MAX_W / w);
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h0 * scale);
        ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
        if (!blob) return;
        const b64 = toBase64(new Uint8Array(await blob.arrayBuffer()));
        // Stay well below WebSocket message limits.
        if (b64.length > 900_000) quality = Math.max(0.3, quality - 0.1);
        else if (b64.length < 300_000 && quality < 0.7) quality += 0.05;
        if (b64.length > 1_300_000 || !active()) return;
        this.send({ type: 'share.frame', shareId, to: [...h.relays.keys()], jpeg: b64 });
      } finally {
        busy = false;
      }
    };

    try {
      const Processor = (window as unknown as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
      if (Processor && track) {
        const copy = track.clone();
        const reader = new Processor({ track: copy }).readable.getReader();
        while (active()) {
          const { value: frame, done } = await reader.read();
          if (done || !frame) break;
          try {
            if (!busy && performance.now() - lastSent >= 1000 / RELAY_FPS) {
              // Copy into an ImageBitmap so the frame can be closed right away.
              const bmp = await createImageBitmap(frame);
              frame.close();
              await sendFrame(bmp, bmp.width, bmp.height);
              bmp.close();
              continue;
            }
          } catch {
            /* ignore one bad frame */
          }
          frame.close();
        }
        await reader.cancel().catch(() => {});
        copy.stop();
      } else {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = h.stream;
        await video.play().catch(() => {});
        while (active()) {
          await sendFrame(video, video.videoWidth, video.videoHeight);
          await new Promise((r) => setTimeout(r, 1000 / RELAY_FPS));
        }
        video.srcObject = null;
      }
    } finally {
      h.pumping = false;
      // A viewer may have asked again while we were stopping.
      if (active()) void this.pump(shareId, h);
    }
  }

  private peer() {
    return new RTCPeerConnection({ iceServers: this.ice });
  }

  /** Open or close incoming connections to match what is on screen. */
  private reconcile() {
    const state = this.state;
    for (const id of [...this.viewing.keys()]) {
      if (!this.refs.has(id) || !state?.shares[id] || this.hosted.has(id)) this.closeView(id);
    }
    if (!state || !this.connId) return;
    const now = Date.now();
    for (const id of this.refs.keys()) {
      const share = state.shares[id];
      if (!share || this.hosted.has(id)) continue;
      const key = `${share.connId}|${this.connId}`;
      let v = this.viewing.get(id);
      if (v && v.key !== key) {
        this.closeView(id);
        v = undefined;
      }
      if (!v) {
        v = { key, pc: null, stream: null, createdAt: now, askedAt: 0, relay: false, relayPingAt: 0, frameUrl: null, stats: { wants: 0, offers: 0, relays: 0, frames: 0 } };
        this.viewing.set(id, v);
      }
      if (share.source === 'browser') {
        // A page rendered by the server: frames only come through the server.
        if (!v.relay) {
          v.relay = true;
          this.emit();
        }
        if (now - v.relayPingAt > RELAY_PING_MS) {
          v.relayPingAt = now;
          v.stats.relays++;
          this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'relay' } });
        }
        continue;
      }
      if (v.stream && isConnected(v.pc)) {
        if (v.relay) {
          // Direct connection works now: stop asking for relayed frames.
          v.relay = false;
          this.emit();
        }
        continue;
      }
      if (now - v.askedAt > (v.relay ? RETRY_RELAYED_MS : RETRY_MS)) {
        v.askedAt = now;
        v.stats.wants++;
        this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'want' } });
      }
      if (!v.relay && now - v.createdAt > RELAY_AFTER_MS) {
        v.relay = true;
        this.emit();
      }
      if (v.relay && now - v.relayPingAt > RELAY_PING_MS) {
        v.relayPingAt = now;
        v.stats.relays++;
        this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'relay' } });
      }
    }
  }

  private closeView(id: string) {
    const v = this.viewing.get(id);
    if (!v) return;
    v.pc?.close();
    if (v.frameUrl) URL.revokeObjectURL(v.frameUrl);
    this.viewing.delete(id);
    const share = this.state?.shares[id];
    if (share && this.connId) this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'bye' } });
    this.emit();
  }

  localShares(): { id: string; label: string; direct: number; relayed: number }[] {
    return [...this.hosted].map(([id, h]) => ({
      id,
      label: h.label,
      direct: [...h.peers.values()].filter((p) => p.connectionState === 'connected').length,
      relayed: h.relays.size,
    }));
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, 2500);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

export function randomShareId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether this page may capture the screen (needs https or localhost). */
export const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

// ---- React glue

export const ShareHubContext = createContext<ShareHub | null>(null);

/** One hub per wall connection, kept in sync with its state and signalling. */
export function useShareHub(wall: WallConnection): ShareHub {
  const [hub] = useState(() => new ShareHub(wall.send, wall.buffered));
  useEffect(() => wall.onRtc((m) => void hub.handle(m).catch((e) => console.warn('rtc', e))), [hub, wall.onRtc]);
  useEffect(() => hub.update(wall.state, wall.connId), [hub, wall.state, wall.connId]);
  useEffect(() => () => hub.dispose(), [hub]);
  return hub;
}

/** What a zone showing this share should display, while the calling component is mounted. */
export function useShareView(shareId: string): { stream: MediaStream | null; frame: string | null; status: ShareStatus; diag: string } {
  const hub = useContext(ShareHubContext);
  useEffect(() => hub?.acquire(shareId), [hub, shareId]);
  const sub = hub?.subscribe ?? noopSubscribe;
  const stream = useSyncExternalStore(sub, () => hub?.stream(shareId) ?? null);
  const frame = useSyncExternalStore(sub, () => hub?.frame(shareId) ?? null);
  const status = useSyncExternalStore(sub, () => hub?.status(shareId) ?? 'none');
  // Re-read the counters every second while waiting.
  const [, tick] = useState(0);
  useEffect(() => {
    if (stream || frame) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [stream, frame]);
  return { stream, frame, status, diag: hub?.diagnose(shareId) ?? 'no share hub' };
}

/** Re-render when shares start or stop in this browser. */
export function useHubVersion(hub: ShareHub | null) {
  return useSyncExternalStore(hub?.subscribe ?? noopSubscribe, () => hub?.localShares().map((s) => `${s.id}:${s.direct}:${s.relayed}`).join(',') ?? '');
}

const noopSubscribe = () => () => {};
