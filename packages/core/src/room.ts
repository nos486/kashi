/**
 * The room: all the logic of one wall, independent of where it runs.
 *
 * The Node LAN server and the Cloudflare Durable Object both wrap this class
 * with a small `RoomHost` adapter that knows how to send to sockets, list
 * them and persist the wall.
 */
import {
  clientMessageSchema,
  type ParsedClientMessage,
  type ServerMessage,
} from './protocol';
import type { Display, Scene, StoredWall, WallState } from './types';
import { autoArrangeNode, displaySize, NODE_COLORS, placeNewNode, pushApart } from './layout';
import { randomCode } from './random';
import { applyVideoAction, VIDEO_START_DELAY_MS } from './video';

export type Role = 'pending' | 'screen' | 'control';

export interface ConnMeta {
  role: Role;
  displayId?: string;
  /** Set by the server when the socket was opened with a valid admin session. */
  admin?: boolean;
}

export interface Conn {
  id: string;
  meta: ConnMeta;
}

export interface RoomHost {
  send(conn: Conn, msg: ServerMessage): void;
  /** All currently open connections of this wall. */
  connections(): Conn[];
  /** Store connection metadata (the Durable Object keeps it on the socket). */
  setMeta(conn: Conn, meta: ConnMeta): void;
  /** Save the wall. Called after every change; the host may debounce. */
  persist(wall: StoredWall): void;
  now(): number;
}

export const MAX_DISPLAYS = 64;
export const IDENTIFY_MS = 6000;

export function createWall(code: string, name: string, ownerToken: string, now: number): StoredWall {
  return {
    ownerToken,
    state: {
      code,
      name: name || `Wall ${code}`,
      createdAt: now,
      nodes: {},
      displays: {},
      scene: defaultScene(now),
      rev: 1,
    },
  };
}

export function defaultScene(now: number): Scene {
  return {
    kind: 'balls',
    seed: Math.floor(Math.random() * 2 ** 31),
    count: 30,
    size: 0.04,
    speed: 0.12,
    trails: false,
    outlines: true,
    background: '#000000',
    startedAt: now,
  };
}

export class Room {
  constructor(
    public wall: StoredWall,
    private readonly host: RoomHost,
  ) {}

  get state(): WallState {
    return this.wall.state;
  }

  /** Handle one raw message from a connection. */
  handle(conn: Conn, raw: string): void {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return this.host.send(conn, { type: 'error', message: 'Invalid JSON' });
    }
    const parsed = clientMessageSchema.safeParse(data);
    if (!parsed.success) {
      return this.host.send(conn, { type: 'error', message: 'Invalid message: ' + parsed.error.issues[0]?.message });
    }
    this.dispatch(conn, parsed.data);
  }

  /** A connection closed. */
  disconnected(conn: Conn): void {
    if (conn.meta.role === 'screen' && conn.meta.displayId) {
      this.refreshOnline(conn.id);
    }
  }

  private dispatch(conn: Conn, msg: ParsedClientMessage): void {
    const now = this.host.now();
    if (msg.type === 'ping') {
      return this.host.send(conn, { type: 'pong', t0: msg.t0, t1: now });
    }
    if (msg.type === 'hello') {
      if (msg.role === 'control') {
        if (!conn.meta.admin && msg.token !== this.wall.ownerToken) {
          return this.host.send(conn, { type: 'error', message: 'Please log in to control this wall', fatal: true });
        }
        conn.meta = { role: 'control', admin: conn.meta.admin };
        this.host.setMeta(conn, conn.meta);
        return this.host.send(conn, { type: 'welcome', role: 'control', serverTime: now, state: this.state });
      }
      const displayId = this.registerScreen(msg.nodeId, msg.displayKey, msg.viewport);
      if (!displayId) {
        return this.host.send(conn, { type: 'error', message: `This wall already has ${MAX_DISPLAYS} screens`, fatal: true });
      }
      conn.meta = { role: 'screen', displayId, admin: conn.meta.admin };
      this.host.setMeta(conn, conn.meta);
      this.host.send(conn, { type: 'welcome', role: 'screen', displayId, serverTime: now, state: this.state });
      this.refreshOnline();
      return;
    }

    if (conn.meta.role === 'screen' && msg.type === 'viewport') {
      const d = this.state.displays[conn.meta.displayId!];
      if (!d) return;
      d.viewport = msg.viewport;
      if (!d.manual || d.diagonalIn) Object.assign(d, displaySize(d, msg.viewport));
      this.arrange(d.nodeId);
      return this.changed();
    }

    if (conn.meta.role !== 'control') {
      return this.host.send(conn, { type: 'error', message: 'Not allowed' });
    }

    switch (msg.type) {
      case 'node.update': {
        const n = this.state.nodes[msg.nodeId];
        if (!n) return;
        Object.assign(n, msg.patch);
        return this.changed();
      }
      case 'display.update': {
        const d = this.state.displays[msg.displayId];
        if (!d) return;
        Object.assign(d, msg.patch);
        if ('diagonalIn' in msg.patch && d.viewport && !('w' in msg.patch) && !('h' in msg.patch)) {
          Object.assign(d, displaySize(d, d.viewport));
          this.arrange(d.nodeId);
        }
        // A bigger bezel or screen must not overlap its neighbours: move them out of the way.
        if (['bezel', 'w', 'h', 'diagonalIn'].some((k) => k in msg.patch)) pushApart(this.state, d.id);
        return this.changed();
      }
      case 'display.remove': {
        const d = this.state.displays[msg.displayId];
        if (!d) return;
        delete this.state.displays[msg.displayId];
        if (!Object.values(this.state.displays).some((x) => x.nodeId === d.nodeId)) {
          delete this.state.nodes[d.nodeId];
        }
        return this.changed();
      }
      case 'node.autoArrange': {
        for (const d of Object.values(this.state.displays)) if (d.nodeId === msg.nodeId) d.manual = false;
        this.arrange(msg.nodeId);
        return this.changed();
      }
      case 'scene.set': {
        this.state.scene = this.buildScene(msg.scene, now);
        return this.changed();
      }
      case 'video.control': {
        const s = this.state.scene;
        if (s.kind !== 'video') return;
        this.state.scene = applyVideoAction(s, msg.action, now, msg.position);
        return this.changed();
      }
      case 'video.audio': {
        const s = this.state.scene;
        if (s.kind !== 'video') return;
        s.audioDisplayId = msg.displayId;
        return this.changed();
      }
      case 'identify': {
        const until = now + IDENTIFY_MS;
        for (const c of this.host.connections()) this.host.send(c, { type: 'identify', until });
        return;
      }
      case 'calibrate': {
        this.state.calibration = msg.round === null ? null : { round: msg.round };
        return this.changed();
      }
      case 'layout.apply': {
        // Absolute canvas rectangles (e.g. from camera calibration): each PC's
        // origin becomes the top-left of its monitors, monitors are relative to it.
        const byNode = new Map<string, typeof msg.displays>();
        for (const r of msg.displays) {
          const d = this.state.displays[r.id];
          if (!d) continue;
          byNode.set(d.nodeId, [...(byNode.get(d.nodeId) ?? []), r]);
        }
        for (const [nodeId, rects] of byNode) {
          const node = this.state.nodes[nodeId];
          if (!node) continue;
          // Monitors of this PC that were not measured keep their place on the canvas.
          const others = Object.values(this.state.displays).filter((d) => d.nodeId === nodeId && !rects.some((r) => r.id === d.id));
          const abs = others.map((d) => ({ d, x: node.x + d.x, y: node.y + d.y }));
          node.x = Math.min(...rects.map((r) => r.x));
          node.y = Math.min(...rects.map((r) => r.y));
          for (const r of rects) {
            Object.assign(this.state.displays[r.id], { x: r.x - node.x, y: r.y - node.y, w: r.w, h: r.h, manual: true });
          }
          for (const o of abs) Object.assign(o.d, { x: o.x - node.x, y: o.y - node.y });
        }
        return this.changed();
      }
      case 'wall.rename': {
        this.state.name = msg.name;
        return this.changed();
      }
    }
  }

  private buildScene(input: Extract<ParsedClientMessage, { type: 'scene.set' }>['scene'], now: number): Scene {
    switch (input.kind) {
      case 'balls':
        return { ...input, seed: input.seed ?? Math.floor(Math.random() * 2 ** 31), startedAt: now };
      case 'text':
        return { ...input, startedAt: now };
      case 'video':
        return { ...input, startedAt: now + VIDEO_START_DELAY_MS, paused: false, pausedAt: 0 };
      case 'testpattern':
        return { kind: 'testpattern', pattern: input.pattern, startedAt: now };
      default:
        return input;
    }
  }

  /** Find or create the display for a screen window. Returns null when the wall is full. */
  private registerScreen(nodeId: string, displayKey: string, viewport: Display['viewport'] & object): string | null {
    const s = this.state;
    const displayId = `${nodeId}:${displayKey}`;
    if (!s.nodes[nodeId]) {
      const index = Object.keys(s.nodes).length;
      s.nodes[nodeId] = {
        id: nodeId,
        name: `PC ${index + 1}`,
        color: NODE_COLORS[index % NODE_COLORS.length],
        ...placeNewNode(s),
      };
    }
    let d = s.displays[displayId];
    if (!d) {
      if (Object.keys(s.displays).length >= MAX_DISPLAYS) return null;
      d = {
        id: displayId,
        nodeId,
        label: this.nextLabel(),
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        bezel: 0,
        diagonalIn: null,
        manual: false,
        viewport,
        online: true,
      };
      Object.assign(d, displaySize(d, viewport));
      s.displays[displayId] = d;
    } else {
      d.viewport = viewport;
      if (!d.manual || d.diagonalIn) Object.assign(d, displaySize(d, viewport));
    }
    this.arrange(nodeId);
    return displayId;
  }

  private nextLabel(): string {
    const used = new Set(Object.values(this.state.displays).map((d) => d.label));
    for (let i = 1; ; i++) if (!used.has(`S${i}`)) return `S${i}`;
  }

  private arrange(nodeId: string): void {
    const ds = Object.values(this.state.displays).filter((d) => d.nodeId === nodeId);
    for (const [id, pos] of autoArrangeNode(ds)) Object.assign(this.state.displays[id], pos);
  }

  /** Recompute which displays have an open socket, then broadcast. */
  private refreshOnline(excludeConnId?: string): void {
    const live = new Set<string>();
    for (const c of this.host.connections()) {
      if (c.id !== excludeConnId && c.meta.role === 'screen' && c.meta.displayId) live.add(c.meta.displayId);
    }
    for (const d of Object.values(this.state.displays)) d.online = live.has(d.id);
    this.changed(excludeConnId);
  }

  private changed(excludeConnId?: string): void {
    this.state.rev++;
    this.host.persist(this.wall);
    const msg: ServerMessage = { type: 'state', state: this.state };
    for (const c of this.host.connections()) {
      if (c.id !== excludeConnId && c.meta.role !== 'pending') this.host.send(c, msg);
    }
  }
}

/** Generate a code that is not taken yet. */
export function freshCode(taken: (code: string) => boolean, length = 6): string {
  for (let i = 0; i < 100; i++) {
    const c = randomCode(length);
    if (!taken(c)) return c;
  }
  throw new Error('Could not generate a free wall code');
}
