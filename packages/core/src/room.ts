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
  type BrowserInput,
  type ServerMessage,
} from './protocol';
import type { Display, Scene, StoredWall, Viewport, WallState, Zone } from './types';
import { autoArrangeNode, displaySize, NODE_COLORS, placeNewNode, pushApart } from './layout';
import { randomCode, randomId } from './random';
import { applyVideoAction, VIDEO_START_DELAY_MS } from './video';

export type Role = 'pending' | 'screen' | 'control';

export interface ConnMeta {
  role: Role;
  displayId?: string;
  /** For screens: the identity the window reported (`nodeId:displayKey`). */
  origin?: string;
  /** Set by the server when the socket was opened with a valid admin session. */
  admin?: boolean;
}

export interface Conn {
  id: string;
  meta: ConnMeta;
}

export interface RoomHost {
  send(conn: Conn, msg: ServerMessage): void;
  /** Send an already serialised message (used to fan out big frames without re-encoding). */
  sendRaw?(conn: Conn, data: string): void;
  /** All currently open connections of this wall. */
  connections(): Conn[];
  /** Store connection metadata (the Durable Object keeps it on the socket). */
  setMeta(conn: Conn, meta: ConnMeta): void;
  /** A browser running on the server, when the host has one (the self-hosted server). */
  browser?: ServerBrowser;
  /** Save the wall. Called after every change; the host may debounce. */
  persist(wall: StoredWall): void;
  now(): number;
}

/** Pages rendered by a browser on the server, offered to the wall as shares. */
export interface ServerBrowser {
  open(shareId: string, url: string, width: number, height: number): void;
  navigate(shareId: string, url?: string, action?: 'back' | 'forward' | 'reload'): void;
  input(shareId: string, input: BrowserInput): void;
  close(shareId: string): void;
  /** A connection wants the page's frames (renewed every few seconds). */
  watch(shareId: string, connId: string): void;
}

export const MAX_DISPLAYS = 64;
export const IDENTIFY_MS = 6000;
export const MAX_ZONES = 32;
export const MAX_PRESETS = 50;
export const MAX_SHARES = 16;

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
      zones: [],
      presets: [],
      shares: {},
      aliases: {},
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
  ) {
    // Walls saved by older versions lack the newer fields.
    const s = wall.state;
    s.zones ??= [];
    s.presets ??= [];
    s.shares ??= {};
    s.aliases ??= {};
    // Shares and online flags belong to live connections only.
    const live = host.connections();
    for (const sh of Object.values(s.shares)) {
      if (sh.source === 'browser') {
        // Pages of the server's browser come back after a restart (with their logins, from its profile).
        if (host.browser) host.browser.open(sh.id, sh.url ?? 'about:blank', sh.width ?? 1920, sh.height ?? 1080);
        else delete s.shares[sh.id];
      } else if (!live.some((c) => c.id === sh.connId)) {
        delete s.shares[sh.id];
      }
    }
    const screens = new Set(live.filter((c) => c.meta.role === 'screen').map((c) => c.meta.displayId));
    for (const d of Object.values(s.displays)) d.online = screens.has(d.id);
  }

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

  /** The server browser's page moved to another address (link clicked): remember it for restarts. */
  browserNavigated(shareId: string, url: string): void {
    const sh = this.state.shares[shareId];
    if (sh?.source !== 'browser' || sh.url === url || !/^https?:/.test(url)) return;
    sh.url = url;
    this.changed();
  }

  /** A connection closed. */
  disconnected(conn: Conn): void {
    let dirty = false;
    for (const sh of Object.values(this.state.shares)) {
      if (sh.connId === conn.id) {
        delete this.state.shares[sh.id];
        dirty = true;
      }
    }
    if (conn.meta.role === 'screen' && conn.meta.displayId) this.refreshOnline(conn.id);
    else if (dirty) this.changed(conn.id);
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
        return this.host.send(conn, { type: 'welcome', role: 'control', connId: conn.id, serverTime: now, state: this.state });
      }
      // Every browser window is its own screen. Two windows that report the same key (same
      // browser, same monitor) get numbered keys; the window keeps its key for reloads.
      const displayKey = this.freeKey(msg.nodeId, msg.displayKey, conn.id);
      const origin = `${msg.nodeId}:${displayKey}`;
      const displayId = this.registerScreen(msg.nodeId, displayKey, msg.viewport, msg.name);
      if (!displayId) {
        return this.host.send(conn, { type: 'error', message: `This wall already has ${MAX_DISPLAYS} screens`, fatal: true });
      }
      conn.meta = { role: 'screen', displayId, origin, admin: conn.meta.admin };
      this.host.setMeta(conn, conn.meta);
      this.host.send(conn, { type: 'welcome', role: 'screen', displayId, displayKey, connId: conn.id, serverTime: now, state: this.state });
      this.refreshOnline();
      return;
    }

    if (msg.type === 'rtc') {
      // Signalling only between a share's sender and its viewers.
      const share = this.state.shares[msg.shareId];
      if (share?.source === 'browser') {
        if (msg.to === share.connId && conn.meta.role !== 'pending' && msg.data.kind === 'relay') this.host.browser?.watch(share.id, conn.id);
        return;
      }
      const to = this.host.connections().find((c) => c.id === msg.to);
      if (!share || !to || to.meta.role === 'pending' || conn.meta.role === 'pending') return;
      if (share.connId !== conn.id && share.connId !== to.id) return;
      return this.host.send(to, { type: 'rtc', from: conn.id, shareId: msg.shareId, data: msg.data });
    }

    if (msg.type === 'share.frame') {
      const share = this.state.shares[msg.shareId];
      if (!share || share.connId !== conn.id) return;
      const targets = new Set(msg.to);
      const out: ServerMessage = { type: 'share.frame', shareId: msg.shareId, jpeg: msg.jpeg };
      const raw = this.host.sendRaw ? JSON.stringify(out) : '';
      for (const c of this.host.connections()) {
        if (!targets.has(c.id) || c.meta.role === 'pending') continue;
        if (this.host.sendRaw) this.host.sendRaw(c, raw);
        else this.host.send(c, out);
      }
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
        if (!this.setContent(msg.zoneId, this.buildScene(msg.scene, now))) return;
        return this.changed();
      }
      case 'video.control': {
        const s = this.content(msg.zoneId);
        if (s?.kind !== 'video') return;
        this.setContent(msg.zoneId, applyVideoAction(s, msg.action, now, msg.position));
        return this.changed();
      }
      case 'video.audio': {
        const s = this.content(msg.zoneId);
        if (s?.kind !== 'video') return;
        // One sound source on the whole wall: mute every other video.
        if (msg.displayId) for (const o of this.allContent()) if (o.kind === 'video') o.audioDisplayId = null;
        s.audioDisplayId = msg.displayId;
        return this.changed();
      }
      case 'web.reload': {
        const s = this.content(msg.zoneId);
        if (s?.kind !== 'web') return;
        s.startedAt = now;
        return this.changed();
      }
      case 'zone.add': {
        if (this.state.zones.length >= MAX_ZONES) {
          return this.host.send(conn, { type: 'error', message: `At most ${MAX_ZONES} zones` });
        }
        const zone: Zone = {
          id: randomId(8),
          name: msg.name || this.nextZoneName(),
          ...msg.rect,
          content: { kind: 'blank', background: '#1b2230' },
        };
        this.state.zones.push(zone);
        return this.changed();
      }
      case 'zone.update': {
        const z = this.zone(msg.zoneId);
        if (!z) return;
        Object.assign(z, msg.patch);
        return this.changed();
      }
      case 'zone.remove': {
        this.state.zones = this.state.zones.filter((z) => z.id !== msg.zoneId);
        return this.changed();
      }
      case 'zone.order': {
        const z = this.zone(msg.zoneId);
        if (!z) return;
        const rest = this.state.zones.filter((x) => x !== z);
        this.state.zones = msg.to === 'front' ? [...rest, z] : [z, ...rest];
        return this.changed();
      }
      case 'zone.clear': {
        this.state.zones = [];
        return this.changed();
      }
      case 'preset.save': {
        const existing = msg.presetId ? this.state.presets.find((p) => p.id === msg.presetId) : undefined;
        if (!existing && this.state.presets.length >= MAX_PRESETS) {
          return this.host.send(conn, { type: 'error', message: `At most ${MAX_PRESETS} saved scenes` });
        }
        const snap = clone({ scene: this.state.scene, zones: this.state.zones });
        if (existing) Object.assign(existing, { name: msg.name, savedAt: now, ...snap });
        else this.state.presets.push({ id: randomId(8), name: msg.name, savedAt: now, ...snap });
        return this.changed();
      }
      case 'preset.load': {
        const p = this.state.presets.find((x) => x.id === msg.presetId);
        if (!p) return;
        const snap = clone({ scene: p.scene, zones: p.zones });
        this.state.scene = restamp(snap.scene, now);
        this.state.zones = snap.zones.map((z) => ({ ...z, content: restamp(z.content, now) }));
        return this.changed();
      }
      case 'preset.remove': {
        this.state.presets = this.state.presets.filter((p) => p.id !== msg.presetId);
        return this.changed();
      }
      case 'share.start': {
        const shares = this.state.shares;
        if (!shares[msg.shareId] && Object.keys(shares).length >= MAX_SHARES) {
          return this.host.send(conn, { type: 'error', message: `At most ${MAX_SHARES} live shares` });
        }
        shares[msg.shareId] = { id: msg.shareId, label: msg.label, connId: conn.id, startedAt: now };
        return this.changed();
      }
      case 'share.stop': {
        const sh = this.state.shares[msg.shareId];
        if (!sh) return;
        if (sh.source === 'browser') this.host.browser?.close(sh.id);
        delete this.state.shares[msg.shareId];
        return this.changed();
      }
      case 'browser.open': {
        if (!this.host.browser) {
          return this.host.send(conn, { type: 'error', message: 'The server browser is only available on the self-hosted (Docker/LAN) server' });
        }
        const shares = this.state.shares;
        if (!shares[msg.shareId] && Object.keys(shares).length >= MAX_SHARES) {
          return this.host.send(conn, { type: 'error', message: `At most ${MAX_SHARES} live shares` });
        }
        let label = msg.label;
        if (!label) {
          try {
            label = new (globalThis as unknown as { URL: new (u: string) => { hostname: string } }).URL(msg.url).hostname;
          } catch {
            label = 'Page';
          }
        }
        shares[msg.shareId] = {
          id: msg.shareId,
          label,
          connId: `server:${msg.shareId}`,
          startedAt: now,
          source: 'browser',
          url: msg.url,
          width: msg.width,
          height: msg.height,
        };
        this.host.browser.open(msg.shareId, msg.url, msg.width, msg.height);
        return this.changed();
      }
      case 'browser.navigate': {
        const sh = this.state.shares[msg.shareId];
        if (sh?.source !== 'browser') return;
        this.host.browser?.navigate(sh.id, msg.url, msg.action);
        if (msg.url) {
          sh.url = msg.url;
          return this.changed();
        }
        return;
      }
      case 'browser.input': {
        const sh = this.state.shares[msg.shareId];
        if (sh?.source === 'browser') this.host.browser?.input(sh.id, msg.input);
        return;
      }
      case 'display.reassign': {
        const err = this.reassign(msg.displayId, msg.toId);
        if (err) return this.host.send(conn, { type: 'error', message: err });
        return;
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
      case 'web':
        return { ...input, startedAt: now };
      default:
        return input;
    }
  }

  /** `key`, or `key-2`, `key-3`… if another open window already shows that screen. */
  private freeKey(nodeId: string, key: string, connId: string): string {
    const taken = new Set(
      this.host
        .connections()
        .filter((c) => c.id !== connId && c.meta.role === 'screen')
        .flatMap((c) => [c.meta.origin, c.meta.displayId]),
    );
    const base = key.replace(/-\d+$/, '');
    const free = (k: string) => {
      const origin = `${nodeId}:${k}`;
      return !taken.has(origin) && !taken.has(this.state.aliases[origin] ?? origin);
    };
    if (free(key)) return key;
    for (let i = 2; i < 100; i++) if (free(`${base}-${i}`)) return `${base}-${i}`;
    return key;
  }

  private zone(id: string): Zone | undefined {
    return this.state.zones.find((z) => z.id === id);
  }

  /** The content of a zone, or the background scene without a zone id. */
  private content(zoneId?: string): Scene | undefined {
    return zoneId ? this.zone(zoneId)?.content : this.state.scene;
  }

  private setContent(zoneId: string | undefined, scene: Scene): boolean {
    if (!zoneId) {
      this.state.scene = scene;
      return true;
    }
    const z = this.zone(zoneId);
    if (z) z.content = scene;
    return !!z;
  }

  private allContent(): Scene[] {
    return [this.state.scene, ...this.state.zones.map((z) => z.content)];
  }

  private nextZoneName(): string {
    const used = new Set(this.state.zones.map((z) => z.name));
    for (let i = 1; ; i++) if (!used.has(`Zone ${i}`)) return `Zone ${i}`;
  }

  /**
   * Find or create the display for a screen window. Returns null when the wall is full.
   *
   * A window is identified by `nodeId:displayKey`, both kept by the browser
   * (or given in the URL). If the browser lost them (new profile, cleared
   * data), the owner can point the new identity at the old slot: an alias.
   */
  private registerScreen(nodeId: string, displayKey: string, viewport: Viewport, name?: string): string | null {
    const s = this.state;
    const origin = `${nodeId}:${displayKey}`;
    let id: string | undefined = s.aliases[origin];
    if (id && !s.displays[id]) {
      delete s.aliases[origin];
      id = undefined;
    }
    id ??= origin;
    let d = s.displays[id];
    if (!d) {
      if (Object.keys(s.displays).length >= MAX_DISPLAYS) return null;
      if (!s.nodes[nodeId]) {
        const index = Object.keys(s.nodes).length;
        s.nodes[nodeId] = {
          id: nodeId,
          name: name || `PC ${index + 1}`,
          color: NODE_COLORS[index % NODE_COLORS.length],
          ...placeNewNode(s),
        };
      }
      const displayId = id;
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
      this.attach(d, viewport);
    }
    this.arrange(d.nodeId);
    return d.id;
  }

  private attach(d: Display, viewport: Viewport): void {
    d.viewport = viewport;
    if (!d.manual || d.diagonalIn) Object.assign(d, displaySize(d, viewport));
  }

  /** Owner action: the screen showing `displayId` is really the saved slot `toId` (or a new screen if null). */
  private reassign(displayId: string, toId: string | null): string | null {
    const s = this.state;
    const conns = this.host.connections().filter((c) => c.meta.role === 'screen' && c.meta.displayId === displayId);
    if (!conns.length) return 'That screen is not online';
    if (toId === displayId) return null;
    if (toId) {
      const target = s.displays[toId];
      if (!target) return 'Unknown slot';
      if (target.online) return `${target.label} is online already`;
    }
    const old = s.displays[displayId];
    const now = this.host.now();
    for (const c of conns) {
      const origin = c.meta.origin ?? displayId;
      let id: string;
      if (toId) {
        s.aliases[origin] = toId;
        id = toId;
      } else {
        delete s.aliases[origin];
        if (origin === displayId || !old?.viewport) continue;
        const sep = origin.indexOf(':');
        id = this.registerScreen(origin.slice(0, sep), origin.slice(sep + 1), old.viewport) ?? displayId;
      }
      if (old?.viewport && s.displays[id]) {
        this.attach(s.displays[id], old.viewport);
        this.arrange(s.displays[id].nodeId);
      }
      c.meta = { ...c.meta, displayId: id };
      this.host.setMeta(c, c.meta);
    }
    // The slot the screen used before is dropped unless it is a saved slot that something still points to.
    if (old && toId && !Object.values(s.aliases).includes(old.id)) {
      delete s.displays[old.id];
      if (!Object.values(s.displays).some((d) => d.nodeId === old.nodeId)) delete s.nodes[old.nodeId];
    }
    for (const c of conns) {
      this.host.send(c, { type: 'welcome', role: 'screen', displayId: c.meta.displayId, connId: c.id, serverTime: now, state: s });
    }
    this.refreshOnline();
    return null;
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

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Restart time-based content when a saved scene is loaded. */
export function restamp(scene: Scene, now: number): Scene {
  switch (scene.kind) {
    case 'balls':
    case 'text':
    case 'testpattern':
    case 'web':
      return { ...scene, startedAt: now };
    case 'video':
      return { ...scene, startedAt: now + VIDEO_START_DELAY_MS, paused: false, pausedAt: 0 };
    default:
      return scene;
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
