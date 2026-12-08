/**
 * Kashi online server for Cloudflare Workers.
 *
 * The Worker routes requests; every wall lives in its own Durable Object
 * (named by the wall code), which runs the same `Room` logic as the LAN
 * server. WebSockets use the Hibernation API, so idle walls cost nothing.
 * The web app itself is deployed separately to Cloudflare Pages.
 */
import { DurableObject } from 'cloudflare:workers';
import {
  Auth,
  AuthError,
  bearer,
  createAuth,
  createWall,
  isValidCode,
  normalizeCode,
  randomCode,
  randomId,
  checkEmbed,
  Room,
  type Conn,
  type ConnMeta,
  type AuthData,
  type StoredWall,
  type WallSummary,
} from '@kashi/core';

export interface Env {
  WALLS: DurableObjectNamespace<WallRoom>;
  REGISTRY: DurableObjectNamespace<Registry>;
  /** Optional first-start admin credentials (default admin/admin). */
  KASHI_ADMIN_USER?: string;
  KASHI_ADMIN_PASSWORD?: string;
  MEDIA?: R2Bucket;
  ALLOWED_ORIGINS?: string;
  MAX_UPLOAD_MB?: string;
  /** WebRTC ICE servers as JSON (STUN/TURN for screen sharing across networks). */
  ICE_SERVERS?: string;
}

const DEFAULT_ICE = [{ urls: 'stun:stun.cloudflare.com:3478' }];

function iceServers(env: Env): unknown[] {
  if (!env.ICE_SERVERS) return DEFAULT_ICE;
  try {
    const v = JSON.parse(env.ICE_SERVERS);
    return Array.isArray(v) ? v : DEFAULT_ICE;
  } catch {
    return DEFAULT_ICE;
  }
}

const VERSION = '0.1.0';

const UPLOAD_TYPES: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/svg+xml': '.svg', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/ogg': '.ogv',
};

// ---------------------------------------------------------------- worker

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const res = await route(req, env, url);
      if (res.status === 101) return res;
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    } catch (err) {
      console.error(err);
      return json({ error: 'Internal error' }, 500, cors);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  const path = decodeURIComponent(url.pathname);
  const maxUploadMb = Number(env.MAX_UPLOAD_MB ?? 95);
  const registry = env.REGISTRY.get(env.REGISTRY.idFromName('registry'));
  const session = bearer(req.headers.get('authorization'));
  const isAdmin = () => registry.check(session ?? '');
  const unauthorized = () => json({ error: 'Please log in' }, 401);

  if (path === '/' || path === '/api/info') {
    return json({ name: 'kashi', mode: 'cloud', version: VERSION, uploads: true, maxUploadMb, lanUrls: [], iceServers: iceServers(env) });
  }

  if (path === '/api/embed-check' && req.method === 'GET') {
    if (!(await isAdmin())) return unauthorized();
    return json(await checkEmbed(url.searchParams.get('url') ?? ''));
  }

  // ---- account
  if (path === '/api/login' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { username?: unknown; password?: unknown };
    const res = await registry.login(String(body.username ?? ''), String(body.password ?? ''));
    return 'error' in res ? json({ error: res.error }, res.status) : json(res);
  }
  if (path === '/api/logout' && req.method === 'POST') {
    if (session) await registry.logout(session);
    return json({ ok: true });
  }
  if (path === '/api/me' && req.method === 'GET') {
    const me = await registry.me(session ?? '');
    return me ? json(me) : unauthorized();
  }
  if (path === '/api/account' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const res = await registry.change(
      session ?? '',
      String(body.currentPassword ?? ''),
      body.username === undefined ? undefined : String(body.username),
      body.newPassword === undefined ? undefined : String(body.newPassword),
    );
    return 'error' in res ? json({ error: res.error }, res.status) : json(res);
  }

  // ---- walls
  if (path === '/api/walls' && req.method === 'GET') {
    if (!(await isAdmin())) return unauthorized();
    return json({ walls: await registry.listWalls() });
  }

  if (path === '/api/walls' && req.method === 'POST') {
    if (!(await isAdmin())) return unauthorized();
    const body = (await req.json().catch(() => ({}))) as { name?: unknown };
    const name = String(body.name ?? '').slice(0, 80);
    const token = randomId(24);
    for (let i = 0; i < 10; i++) {
      const code = randomCode(6);
      const created = await stub(env, code).init(code, name, token);
      if (created) {
        await registry.addWall({ code, name: name || `Wall ${code}`, createdAt: Date.now() });
        return json({ code, token }, 201);
      }
    }
    return json({ error: 'Could not allocate a wall code' }, 503);
  }

  const ws = path.match(/^\/ws\/([^/]+)$/);
  if (ws) {
    const code = normalizeCode(ws[1]);
    if (!isValidCode(code)) return json({ error: 'Invalid code' }, 400);
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected WebSocket' }, 426);
    // Only the Worker may vouch for an admin; never trust this header from outside.
    const headers = new Headers(req.headers);
    headers.delete('x-kashi-admin');
    if (await registry.check(url.searchParams.get('session') ?? '')) headers.set('x-kashi-admin', '1');
    return stub(env, code).fetch(new Request(req, { headers }));
  }

  const wall = path.match(/^\/api\/walls\/([^/]+)(\/media)?$/);
  if (wall) {
    const code = normalizeCode(wall[1]);
    if (!isValidCode(code)) return json({ error: 'Invalid code' }, 400);
    const room = stub(env, code);
    if (!wall[2] && req.method === 'GET') {
      const info = await room.info();
      return info ? json(info) : json({ error: 'Wall not found' }, 404);
    }
    if (!wall[2] && req.method === 'DELETE') {
      if (!(await isAdmin())) return unauthorized();
      const existed = await room.destroy();
      await registry.removeWall(code);
      if (env.MEDIA) {
        // Remove the wall's uploads too.
        let cursor: string | undefined;
        do {
          const list = await env.MEDIA.list({ prefix: `${code}/`, cursor });
          if (list.objects.length) await env.MEDIA.delete(list.objects.map((o) => o.key));
          cursor = list.truncated ? list.cursor : undefined;
        } while (cursor);
      }
      return existed ? json({ ok: true }) : json({ error: 'Wall not found' }, 404);
    }
    if (wall[2] && req.method === 'POST') {
      if (!(await isAdmin()) && !(await room.checkToken(req.headers.get('x-kashi-token') ?? ''))) return unauthorized();
      const type = (req.headers.get('content-type') ?? '').split(';')[0].trim();
      const ext = UPLOAD_TYPES[type];
      if (!ext) return json({ error: `Unsupported file type: ${type || 'unknown'}` }, 415);
      const size = Number(req.headers.get('content-length') ?? 0);
      if (!size || size > maxUploadMb * 1024 * 1024) return json({ error: `File must be smaller than ${maxUploadMb} MB` }, 413);
      const name = `${randomId(12)}${ext}`;
      const key = `${code}/${name}`;
      if (env.MEDIA) {
        await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type } });
      } else {
        // No R2 bucket: keep the file in the wall's own Durable Object storage.
        const res = await room.fetch(`https://wall/__media/${name}`, { method: 'PUT', body: req.body, headers: { 'content-type': type, 'content-length': String(size) } });
        if (!res.ok) return json({ error: (await res.json<{ error?: string }>().catch(() => ({}) as { error?: string })).error ?? 'Upload failed' }, res.status);
      }
      return json({ url: `${url.origin}/media/${key}`, size }, 200);
    }
    return json({ error: 'Method not allowed' }, 405);
  }

  if (path.startsWith('/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const key = path.slice('/media/'.length);
    if (env.MEDIA) {
      const res = await serveMedia(req, env.MEDIA, key);
      if (res.status !== 404) return res;
    }
    // Files uploaded without R2 live in the wall's Durable Object.
    const m = key.match(/^([A-Za-z0-9]+)\/([A-Za-z0-9]+\.[a-z0-9]+)$/);
    if (!m || !isValidCode(m[1])) return json({ error: 'Not found' }, 404);
    const headers = new Headers();
    const range = req.headers.get('range');
    if (range) headers.set('range', range);
    return stub(env, m[1]).fetch(`https://wall/__media/${m[2]}`, { method: req.method, headers });
  }

  return json({ error: 'Not found' }, 404);
}

function stub(env: Env, code: string) {
  return env.WALLS.get(env.WALLS.idFromName(code));
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '*').split(',').map((s) => s.trim());
  const ok = origin && (allowed.includes('*') || allowed.includes(origin));
  return ok
    ? {
        'access-control-allow-origin': origin!,
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, authorization, x-kashi-token',
        'access-control-max-age': '86400',
        vary: 'Origin',
      }
    : {};
}

async function serveMedia(req: Request, bucket: R2Bucket, key: string): Promise<Response> {
  const obj = await bucket.get(key, { range: req.headers, onlyIf: req.headers });
  if (!obj) return json({ error: 'Not found' }, 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  const range = obj.range as { offset?: number; length?: number } | undefined;
  if (range && req.headers.has('range')) {
    const offset = range.offset ?? 0;
    const length = range.length ?? obj.size - offset;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set('content-length', String(length));
    return new Response(req.method === 'HEAD' ? null : obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(obj.size));
  return new Response(req.method === 'HEAD' ? null : obj.body, { status: 200, headers });
}

// ---------------------------------------------------------------- durable object

const MEDIA_CHUNK = 1024 * 1024;

interface MediaMeta {
  type: string;
  size: number;
  chunks: number;
}

interface Attachment extends ConnMeta {
  id: string;
}

export class WallRoom extends DurableObject<Env> {
  private room: Room | null = null;

  /** Load the wall (the object may have been evicted while sockets hibernated). */
  private async load(): Promise<Room | null> {
    if (this.room) return this.room;
    const stored = await this.ctx.storage.get<StoredWall>('wall');
    if (!stored) return null;
    this.room = new Room(stored, {
      send: (conn, msg) => {
        try {
          this.socketOf(conn)?.send(JSON.stringify(msg));
        } catch {
          /* socket already closed */
        }
      },
      sendRaw: (conn, data) => {
        try {
          this.socketOf(conn)?.send(data);
        } catch {
          /* socket already closed */
        }
      },
      connections: () => this.ctx.getWebSockets().map((ws) => this.connOf(ws)),
      setMeta: (conn, meta) => {
        const ws = this.socketOf(conn);
        ws?.serializeAttachment({ ...meta, id: conn.id } satisfies Attachment);
      },
      persist: (wall) => void this.ctx.storage.put('wall', wall),
      now: () => Date.now(),
    });
    return this.room;
  }

  private connOf(ws: WebSocket): Conn {
    const a = (ws.deserializeAttachment() ?? { id: 'unknown', role: 'pending' }) as Attachment;
    const { id, ...meta } = a;
    return { id, meta };
  }

  private socketOf(conn: Conn): WebSocket | undefined {
    return this.ctx.getWebSockets(conn.id)[0];
  }

  // ---- uploaded files (when there is no R2 bucket)
  // Stored in chunks, because one storage value is limited to 2 MB.

  private async media(req: Request, name: string): Promise<Response> {
    if (req.method === 'PUT') {
      if (!(await this.ctx.storage.get('wall'))) return json({ error: 'Wall not found' }, 404);
      const type = req.headers.get('content-type') ?? 'application/octet-stream';
      const reader = req.body!.getReader();
      let buf = new Uint8Array(MEDIA_CHUNK);
      let fill = 0;
      let chunks = 0;
      let size = 0;
      const flush = async () => {
        if (!fill) return;
        await this.ctx.storage.put(`media:${name}:${chunks++}`, buf.slice(0, fill));
        fill = 0;
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        let off = 0;
        size += value.length;
        while (off < value.length) {
          const n = Math.min(MEDIA_CHUNK - fill, value.length - off);
          buf.set(value.subarray(off, off + n), fill);
          fill += n;
          off += n;
          if (fill === MEDIA_CHUNK) {
            await flush();
            buf = new Uint8Array(MEDIA_CHUNK);
          }
        }
      }
      await flush();
      await this.ctx.storage.put(`mediameta:${name}`, { type, size, chunks } satisfies MediaMeta);
      return json({ ok: true, size });
    }

    const meta = await this.ctx.storage.get<MediaMeta>(`mediameta:${name}`);
    if (!meta) return json({ error: 'Not found' }, 404);
    const headers = new Headers({
      'content-type': meta.type,
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    let start = 0;
    let end = meta.size - 1;
    let status = 200;
    const range = req.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/);
    if (range && meta.size > 0) {
      if (range[1] === '') {
        start = Math.max(0, meta.size - Number(range[2]));
      } else {
        start = Number(range[1]);
        if (range[2] !== '') end = Math.min(end, Number(range[2]));
      }
      if (start > end || start >= meta.size) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${meta.size}` } });
      }
      status = 206;
      headers.set('content-range', `bytes ${start}-${end}/${meta.size}`);
    }
    headers.set('content-length', String(end - start + 1));
    if (req.method === 'HEAD') return new Response(null, { status, headers });
    const storage = this.ctx.storage;
    let pos = start;
    const body = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        if (pos > end) return ctrl.close();
        const i = Math.floor(pos / MEDIA_CHUNK);
        const chunk = await storage.get<Uint8Array>(`media:${name}:${i}`);
        if (!chunk) return ctrl.close();
        const from = pos - i * MEDIA_CHUNK;
        const to = Math.min(chunk.length, end - i * MEDIA_CHUNK + 1);
        ctrl.enqueue(new Uint8Array(chunk.subarray(from, to)));
        pos = i * MEDIA_CHUNK + to;
      },
    });
    // A fixed-length stream keeps the Content-Length header, which video players like.
    const fixed = new FixedLengthStream(end - start + 1);
    void body.pipeTo(fixed.writable);
    return new Response(fixed.readable, { status, headers });
  }

  // ---- RPC from the Worker

  async init(code: string, name: string, token: string): Promise<boolean> {
    if (await this.ctx.storage.get('wall')) return false;
    await this.ctx.storage.put('wall', createWall(code, name, token, Date.now()));
    return true;
  }

  async info(): Promise<{ code: string; name: string } | null> {
    const room = await this.load();
    return room ? { code: room.state.code, name: room.state.name } : null;
  }

  /** Delete the wall for good and disconnect everyone. */
  async destroy(): Promise<boolean> {
    const existed = !!(await this.ctx.storage.get('wall'));
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(JSON.stringify({ type: 'error', message: 'This wall was deleted', fatal: true }));
        ws.close(4404, 'deleted');
      } catch {
        /* already closed */
      }
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
    return existed;
  }

  async checkToken(token: string): Promise<boolean> {
    const room = await this.load();
    return !!room && token === room.wall.ownerToken;
  }

  // ---- WebSockets

  async fetch(req: Request): Promise<Response> {
    const mediaPath = new URL(req.url).pathname.match(/^\/__media\/([A-Za-z0-9]+\.[a-z0-9]+)$/);
    if (mediaPath) return this.media(req, mediaPath[1]);
    const room = await this.load();
    if (!room) return json({ error: 'Wall not found' }, 404);
    const pair = new WebSocketPair();
    const id = randomId(10);
    // The tag lets us find this socket again from its connection id.
    this.ctx.acceptWebSocket(pair[1], [id]);
    const admin = req.headers.get('x-kashi-admin') === '1';
    pair[1].serializeAttachment({ id, role: 'pending', admin } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const room = await this.load();
    if (!room) return ws.close(1011, 'Wall not found');
    room.handle(this.connOf(ws), typeof message === 'string' ? message : new TextDecoder().decode(message));
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    const room = await this.load();
    room?.disconnected(this.connOf(ws));
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1011);
  }
}

// ---------------------------------------------------------------- registry

/**
 * One Durable Object for the whole deployment: the admin account and the
 * list of walls (wall state itself lives in each wall's own object).
 */
export class Registry extends DurableObject<Env> {
  private auth: Auth | null = null;

  private async getAuth(): Promise<Auth> {
    if (this.auth) return this.auth;
    let data = await this.ctx.storage.get<AuthData>('auth');
    if (!data) {
      data = await createAuth(this.env.KASHI_ADMIN_USER || undefined, this.env.KASHI_ADMIN_PASSWORD || undefined);
      await this.ctx.storage.put('auth', data);
    }
    this.auth = new Auth(data, (d) => this.ctx.storage.put('auth', d));
    return this.auth;
  }

  async login(username: string, password: string) {
    try {
      return await (await this.getAuth()).login(username, password);
    } catch (e) {
      return { error: (e as Error).message, status: e instanceof AuthError ? e.status : 500 };
    }
  }

  async check(session: string): Promise<boolean> {
    return (await this.getAuth()).check(session);
  }

  async me(session: string) {
    const auth = await this.getAuth();
    return auth.check(session) ? auth.me() : null;
  }

  async logout(session: string): Promise<void> {
    await (await this.getAuth()).logout(session);
  }

  async change(session: string, currentPassword: string, username?: string, newPassword?: string) {
    try {
      return await (await this.getAuth()).change(session, currentPassword, username, newPassword);
    } catch (e) {
      return { error: (e as Error).message, status: e instanceof AuthError ? e.status : 500 };
    }
  }

  async listWalls(): Promise<WallSummary[]> {
    const walls = await this.ctx.storage.list<WallSummary>({ prefix: 'wall:' });
    return [...walls.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  async addWall(w: WallSummary): Promise<void> {
    await this.ctx.storage.put(`wall:${w.code}`, w);
  }

  async removeWall(code: string): Promise<void> {
    await this.ctx.storage.delete(`wall:${code}`);
  }
}
