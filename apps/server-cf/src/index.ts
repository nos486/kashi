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
  createWall,
  isValidCode,
  normalizeCode,
  randomCode,
  randomId,
  Room,
  type Conn,
  type ConnMeta,
  type StoredWall,
} from '@kashi/core';

export interface Env {
  WALLS: DurableObjectNamespace<WallRoom>;
  MEDIA?: R2Bucket;
  ALLOWED_ORIGINS?: string;
  MAX_UPLOAD_MB?: string;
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

  if (path === '/' || path === '/api/info') {
    return json({ name: 'kashi', mode: 'cloud', version: VERSION, uploads: !!env.MEDIA, maxUploadMb, lanUrls: [] });
  }

  if (path === '/api/walls' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { name?: unknown };
    const name = String(body.name ?? '').slice(0, 80);
    const token = randomId(24);
    for (let i = 0; i < 10; i++) {
      const code = randomCode(6);
      const res = await stub(env, code).init(code, name, token);
      if (res) return json({ code, token }, 201);
    }
    return json({ error: 'Could not allocate a wall code' }, 503);
  }

  const ws = path.match(/^\/ws\/([^/]+)$/);
  if (ws) {
    const code = normalizeCode(ws[1]);
    if (!isValidCode(code)) return json({ error: 'Invalid code' }, 400);
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected WebSocket' }, 426);
    return stub(env, code).fetch(req);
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
    if (wall[2] && req.method === 'POST') {
      if (!env.MEDIA) return json({ error: 'Uploads are not enabled on this server. Use a URL instead.' }, 501);
      if (!(await room.checkToken(req.headers.get('x-kashi-token') ?? ''))) return json({ error: 'Wrong owner token' }, 403);
      const type = (req.headers.get('content-type') ?? '').split(';')[0].trim();
      const ext = UPLOAD_TYPES[type];
      if (!ext) return json({ error: `Unsupported file type: ${type || 'unknown'}` }, 415);
      const size = Number(req.headers.get('content-length') ?? 0);
      if (!size || size > maxUploadMb * 1024 * 1024) return json({ error: `File must be smaller than ${maxUploadMb} MB` }, 413);
      const key = `${code}/${randomId(12)}${ext}`;
      await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type } });
      return json({ url: `${url.origin}/media/${key}`, size }, 200);
    }
    return json({ error: 'Method not allowed' }, 405);
  }

  if (path.startsWith('/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
    if (!env.MEDIA) return json({ error: 'Not found' }, 404);
    return serveMedia(req, env.MEDIA, path.slice('/media/'.length));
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
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, x-kashi-token',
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
    return { id: a.id, meta: { role: a.role, displayId: a.displayId } };
  }

  private socketOf(conn: Conn): WebSocket | undefined {
    return this.ctx.getWebSockets(conn.id)[0];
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

  async checkToken(token: string): Promise<boolean> {
    const room = await this.load();
    return !!room && token === room.wall.ownerToken;
  }

  // ---- WebSockets

  async fetch(_req: Request): Promise<Response> {
    const room = await this.load();
    if (!room) return json({ error: 'Wall not found' }, 404);
    const pair = new WebSocketPair();
    const id = randomId(10);
    // The tag lets us find this socket again from its connection id.
    this.ctx.acceptWebSocket(pair[1], [id]);
    pair[1].serializeAttachment({ id, role: 'pending' } satisfies Attachment);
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
