/**
 * Live screen sharing with WebRTC.
 *
 * A control browser captures a tab, window or screen (getDisplayMedia) and
 * announces it as a "share". Every browser that renders a zone showing that
 * share asks for it (`want`); the sharer answers with an offer and the video
 * flows peer to peer. Signalling goes over the wall's WebSocket. ICE
 * candidates are gathered before sending (no trickle), which keeps the
 * protocol to one offer and one answer. On a LAN no STUN server is needed.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { ClientMessage, WallState } from '@kashi/core';
import { api } from './api';
import type { RtcMessage, WallConnection } from './useWall';

const RETRY_MS = 8000;

interface Hosted {
  stream: MediaStream;
  label: string;
  peers: Map<string, RTCPeerConnection>;
  announcedAt: number;
}

interface Viewing {
  /** `${sharer conn}|${own conn}`: when either changes, the connection is redone. */
  key: string;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  askedAt: number;
}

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

  constructor(private send: (m: ClientMessage) => void) {
    api.info().then((i) => (this.ice = i.iceServers ?? []), () => {});
    this.timer = window.setInterval(() => this.reconcile(), 2000);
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

  /** The stream for a share: the local capture if this browser shares it, otherwise the received one. */
  stream(shareId: string): MediaStream | null {
    return this.hosted.get(shareId)?.stream ?? this.viewing.get(shareId)?.stream ?? null;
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
    const old = this.hosted.get(shareId);
    if (old) this.stop(shareId, false);
    const surface = (track?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface;
    const kind = surface === 'browser' ? 'Tab' : surface === 'window' ? 'Window' : surface === 'monitor' ? 'Screen' : 'Share';
    const name = label || `${kind} ${++this.counter}`;
    this.hosted.set(shareId, { stream, label: name, peers: new Map(), announcedAt: Date.now() });
    track?.addEventListener('ended', () => this.stop(shareId));
    this.send({ type: 'share.start', shareId, label: name.slice(0, 80) });
    this.emit();
    return shareId;
  }

  stop(shareId: string, announce = true) {
    const h = this.hosted.get(shareId);
    if (!h) return;
    this.hosted.delete(shareId);
    h.peers.forEach((pc) => pc.close());
    h.stream.getTracks().forEach((t) => t.stop());
    if (announce) this.send({ type: 'share.stop', shareId });
    this.emit();
  }

  /** Handle a signalling message from the server. */
  async handle(msg: RtcMessage) {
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
        };
        await pc.setLocalDescription(await pc.createOffer());
        await gathered(pc);
        if (h.peers.get(from) !== pc) return;
        this.send({ type: 'rtc', to: from, shareId, data: { kind: 'offer', sdp: pc.localDescription!.sdp } });
      } else if (data.kind === 'answer' && data.sdp) {
        await h.peers.get(from)?.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(() => {});
      } else if (data.kind === 'bye') {
        h.peers.get(from)?.close();
        h.peers.delete(from);
      }
      return;
    }
    const v = this.viewing.get(shareId);
    if (!v || data.kind !== 'offer' || !data.sdp) return;
    if (this.state?.shares[shareId]?.connId !== from) return;
    v.pc?.close();
    const pc = this.peer();
    v.pc = pc;
    pc.ontrack = (e) => {
      if (v.pc !== pc) return;
      v.stream = e.streams[0] ?? new MediaStream([e.track]);
      this.emit();
    };
    pc.onconnectionstatechange = () => {
      if (v.pc === pc && pc.connectionState === 'failed') {
        // Ask again on the next round.
        v.stream = null;
        v.askedAt = 0;
        this.emit();
      }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    if (v.pc !== pc) return;
    this.send({ type: 'rtc', to: from, shareId, data: { kind: 'answer', sdp: pc.localDescription!.sdp } });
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
        v = { key, pc: null, stream: null, askedAt: 0 };
        this.viewing.set(id, v);
      }
      const live = v.stream && v.pc && ['connected', 'connecting', 'new'].includes(v.pc.connectionState);
      if (!live && Date.now() - v.askedAt > RETRY_MS) {
        v.askedAt = Date.now();
        this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'want' } });
      }
    }
  }

  private closeView(id: string) {
    const v = this.viewing.get(id);
    if (!v) return;
    v.pc?.close();
    this.viewing.delete(id);
    const share = this.state?.shares[id];
    if (share && this.connId) this.send({ type: 'rtc', to: share.connId, shareId: id, data: { kind: 'bye' } });
    this.emit();
  }

  localShares(): { id: string; label: string; viewers: number }[] {
    return [...this.hosted].map(([id, h]) => ({ id, label: h.label, viewers: [...h.peers.values()].filter((p) => p.connectionState === 'connected').length }));
  }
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
  const [hub] = useState(() => new ShareHub(wall.send));
  useEffect(() => wall.onRtc((m) => void hub.handle(m).catch((e) => console.warn('rtc', e))), [hub, wall.onRtc]);
  useEffect(() => hub.update(wall.state, wall.connId), [hub, wall.state, wall.connId]);
  useEffect(() => () => hub.dispose(), [hub]);
  return hub;
}

/** The stream of a share while the calling component is mounted. */
export function useShareStream(shareId: string): MediaStream | null {
  const hub = useContext(ShareHubContext);
  useEffect(() => hub?.acquire(shareId), [hub, shareId]);
  return useSyncExternalStore(hub?.subscribe ?? noopSubscribe, () => hub?.stream(shareId) ?? null);
}

/** Re-render when shares start or stop in this browser. */
export function useHubVersion(hub: ShareHub) {
  return useSyncExternalStore(hub.subscribe, () => hub.localShares().map((s) => s.id).join(','));
}

const noopSubscribe = () => () => {};
