/**
 * Kashi LAN server.
 *
 * One Node process that serves the web app, the WebSocket rooms (one per
 * wall) and uploaded media. Walls are saved as JSON files in DATA_DIR so they
 * survive restarts. Run it on any PC of the network (or in Docker) and open
 * http://<that-pc>:8080 on every screen.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  Auth,
  AuthError,
  bearer,
  checkEmbed,
  createAuth,
  createWall,
  freshCode,
  isValidCode,
  normalizeCode,
  randomId,
  Room,
  type Conn,
  type AuthData,
  type StoredWall,
  type WallSummary,
} from '@kashi/core';
import { serveFile, MIME } from './static';
import { BrowserManager } from './browser';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATA_DIR = resolve(process.env.DATA_DIR ?? './data');
const WEB_DIR = resolve(process.env.WEB_DIR ?? findWebDir());
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB ?? 2048);
const PUBLIC_URL = process.env.PUBLIC_URL ?? '';
const VERSION = process.env.KASHI_VERSION ?? '0.1.0';
/** Optional HTTPS (needed by browsers for screen sharing from other machines). */
const TLS_CERT = process.env.TLS_CERT ?? '';
const TLS_KEY = process.env.TLS_KEY ?? '';
const SCHEME = TLS_CERT && TLS_KEY ? 'https' : 'http';
/** WebRTC ICE servers as JSON, e.g. [{"urls":"stun:stun.example.org"}]. None by default: on a LAN they are not needed. */
const ICE_SERVERS = parseIce(process.env.ICE_SERVERS);

function parseIce(raw: string | undefined): unknown[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v;
  } catch {
    /* fall through */
  }
  console.warn('  ICE_SERVERS is not a JSON array; ignoring it.');
  return [];
}

const WALLS_DIR = join(DATA_DIR, 'walls');
const MEDIA_DIR = join(DATA_DIR, 'media');
const AUTH_FILE = join(DATA_DIR, 'auth.json');

// ---------------------------------------------------------------- admin account

let auth: Auth;

async function loadAuth(): Promise<Auth> {
  let data: AuthData;
  try {
    data = JSON.parse(await readFile(AUTH_FILE, 'utf8'));
  } catch {
    // First start: admin/admin unless KASHI_ADMIN_USER / KASHI_ADMIN_PASSWORD say otherwise.
    data = await createAuth(process.env.KASHI_ADMIN_USER || undefined, process.env.KASHI_ADMIN_PASSWORD || undefined);
    await writeFile(AUTH_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
    console.log(`  Created admin account "${data.username}"${data.isDefault ? ' with the default password "admin". Change it after logging in.' : '.'}`);
  }
  return new Auth(data, async (d) => {
    const tmp = `${AUTH_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify(d, null, 2), { mode: 0o600 });
    await rename(tmp, AUTH_FILE);
  });
}

function sessionOf(req: IncomingMessage, url?: URL): string | null {
  return bearer(req.headers.authorization) ?? url?.searchParams.get('session') ?? null;
}

function requireAdmin(req: IncomingMessage, res: ServerResponse): boolean {
  if (auth.check(sessionOf(req))) return true;
  json(res, 401, { error: 'Please log in' });
  return false;
}

function findWebDir(): string {
  for (const p of [join(here, 'web'), join(here, '../../web/dist'), join(process.cwd(), 'apps/web/dist')]) {
    if (existsSync(join(p, 'index.html'))) return p;
  }
  return join(here, '../../web/dist');
}

// ---------------------------------------------------------------- walls

interface SocketConn extends Conn {
  ws: WebSocket;
}

interface LiveWall {
  room: Room;
  sockets: Map<WebSocket, Conn>;
  saveTimer?: NodeJS.Timeout;
}

const walls = new Map<string, LiveWall>();

const wallFile = (code: string) => join(WALLS_DIR, `${code}.json`);

async function loadWall(code: string): Promise<LiveWall | null> {
  const live = walls.get(code);
  if (live) return live;
  try {
    const stored = JSON.parse(await readFile(wallFile(code), 'utf8')) as StoredWall;
    for (const d of Object.values(stored.state.displays)) d.online = false;
    // Another request may have loaded it while we were reading.
    return walls.get(code) ?? openWall(stored);
  } catch {
    return null;
  }
}

function openWall(stored: StoredWall): LiveWall {
  const sockets = new Map<WebSocket, Conn>();
  const code = stored.state.code;
  // Frames from the server browser, serialised once, to the connections that watch a page.
  const deliver = (connIds: string[], raw: string) => {
    const want = new Set(connIds);
    for (const [ws, conn] of sockets) {
      if (want.has(conn.id) && ws.readyState === ws.OPEN && ws.bufferedAmount < 4 * 1024 * 1024) ws.send(raw);
    }
  };
  const live: LiveWall = {
    sockets,
    room: new Room(stored, {
      browser: browserMgr?.forWall(code, deliver, (id, url) => walls.get(code)?.room.browserNavigated(id, url)),
      send: (conn, msg) => {
        const ws = (conn as SocketConn).ws;
        if (ws?.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
      sendRaw: (conn, data) => {
        const ws = (conn as SocketConn).ws;
        // Drop frames for a slow screen instead of queueing them up.
        if (ws?.readyState === ws.OPEN && ws.bufferedAmount < 4 * 1024 * 1024) ws.send(data);
      },
      connections: () => [...sockets.values()],
      setMeta: () => {},
      persist: (wall) => scheduleSave(live, wall),
      now: () => Date.now(),
    }),
  };
  walls.set(stored.state.code, live);
  return live;
}

function scheduleSave(live: LiveWall, wall: StoredWall) {
  clearTimeout(live.saveTimer);
  live.saveTimer = setTimeout(() => void saveWall(wall), 500);
}

const deletedWalls = new Set<string>();

async function listWalls(): Promise<WallSummary[]> {
  const files = (await readdir(WALLS_DIR).catch(() => [])).filter((f) => f.endsWith('.json'));
  const out: WallSummary[] = [];
  for (const f of files) {
    const code = f.slice(0, -5);
    const live = walls.get(code);
    let state = live?.room.state;
    if (!state) {
      try {
        state = (JSON.parse(await readFile(join(WALLS_DIR, f), 'utf8')) as StoredWall).state;
      } catch {
        continue;
      }
    }
    const ds = Object.values(state.displays);
    out.push({
      code,
      name: state.name,
      createdAt: state.createdAt,
      displays: ds.length,
      online: live ? ds.filter((d) => d.online).length : 0,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** Delete a wall for good: disconnect its screens, remove its file and its uploads. */
async function deleteWall(code: string): Promise<boolean> {
  const live = walls.get(code);
  const exists = live || existsSync(wallFile(code));
  if (!exists) return false;
  deletedWalls.add(code);
  if (live) {
    clearTimeout(live.saveTimer);
    for (const ws of live.sockets.keys()) {
      ws.send(JSON.stringify({ type: 'error', message: 'This wall was deleted', fatal: true }));
      ws.close(4404, 'deleted');
    }
    walls.delete(code);
  }
  browserMgr?.closeWall(code);
  await unlink(wallFile(code)).catch(() => {});
  for (const f of await readdir(MEDIA_DIR).catch(() => [])) {
    if (f.startsWith(`${code}-`)) await unlink(join(MEDIA_DIR, f)).catch(() => {});
  }
  return true;
}

async function saveWall(wall: StoredWall) {
  if (deletedWalls.has(wall.state.code)) return;
  const file = wallFile(wall.state.code);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(wall));
  await rename(tmp, file);
}

// ---------------------------------------------------------------- http

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Body too large');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function lanUrls(): string[] {
  if (PUBLIC_URL) return [PUBLIC_URL];
  const urls: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) urls.push(`${SCHEME}://${a.address}:${PORT}`);
    }
  }
  return urls;
}

const EXT_BY_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(MIME).map(([ext, type]) => [type, ext]),
);

async function handleUpload(req: IncomingMessage, res: ServerResponse, code: string) {
  const live = await loadWall(code);
  if (!live) return json(res, 404, { error: 'Wall not found' });
  if (!auth.check(sessionOf(req)) && req.headers['x-kashi-token'] !== live.room.wall.ownerToken) {
    return json(res, 401, { error: 'Please log in' });
  }
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim();
  const ext = EXT_BY_TYPE[type];
  if (!ext || !/^(image|video)\//.test(type)) return json(res, 415, { error: `Unsupported file type: ${type || 'unknown'}` });
  const max = MAX_UPLOAD_MB * 1024 * 1024;
  if (Number(req.headers['content-length'] ?? 0) > max) return json(res, 413, { error: `File is larger than ${MAX_UPLOAD_MB} MB` });

  const name = `${code}-${randomId(12)}${ext}`;
  const file = join(MEDIA_DIR, name);
  let size = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      cb(size > max ? new Error('too large') : null, chunk);
    },
  });
  try {
    await pipeline(req, limiter, createWriteStream(file));
  } catch {
    await unlink(file).catch(() => {});
    return json(res, 413, { error: `Upload failed or larger than ${MAX_UPLOAD_MB} MB` });
  }
  json(res, 200, { url: `/media/${name}`, size });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = decodeURIComponent(url.pathname);

  if (path === '/api/info' && req.method === 'GET') {
    return json(res, 200, { name: 'kashi', mode: 'lan', version: VERSION, uploads: true, maxUploadMb: MAX_UPLOAD_MB, lanUrls: lanUrls(), iceServers: ICE_SERVERS, serverBrowser: !!browserMgr });
  }

  if (path === '/api/embed-check' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, await checkEmbed(url.searchParams.get('url') ?? ''));
  }

  // ---- account
  if (path === '/api/login' && req.method === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    try {
      return json(res, 200, await auth.login(String(body?.username ?? ''), String(body?.password ?? '')));
    } catch (e) {
      // Slow down password guessing a little.
      await new Promise((r) => setTimeout(r, 500));
      return json(res, e instanceof AuthError ? e.status : 500, { error: (e as Error).message });
    }
  }
  if (path === '/api/logout' && req.method === 'POST') {
    const s = sessionOf(req);
    if (s) await auth.logout(s);
    return json(res, 200, { ok: true });
  }
  if (path === '/api/me' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, auth.me());
  }
  if (path === '/api/account' && req.method === 'POST') {
    const body = await readJson(req).catch(() => ({}));
    try {
      const me = await auth.change(
        sessionOf(req) ?? '',
        String(body?.currentPassword ?? ''),
        body?.username === undefined ? undefined : String(body.username),
        body?.newPassword === undefined ? undefined : String(body.newPassword),
      );
      return json(res, 200, me);
    } catch (e) {
      return json(res, e instanceof AuthError ? e.status : 500, { error: (e as Error).message });
    }
  }

  // ---- walls
  if (path === '/api/walls' && req.method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, { walls: await listWalls() });
  }

  if (path === '/api/walls' && req.method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const body = await readJson(req).catch(() => ({}));
    const name = String(body?.name ?? '').slice(0, 80);
    const code = freshCode((c) => walls.has(c) || existsSync(wallFile(c)));
    const token = randomId(24);
    const stored = createWall(code, name, token, Date.now());
    deletedWalls.delete(code);
    openWall(stored);
    await saveWall(stored);
    return json(res, 201, { code, token });
  }

  const wallMatch = path.match(/^\/api\/walls\/([^/]+)(\/media)?$/);
  if (wallMatch) {
    const code = normalizeCode(wallMatch[1]);
    if (!isValidCode(code)) return json(res, 400, { error: 'Invalid code' });
    if (wallMatch[2] && req.method === 'POST') return handleUpload(req, res, code);
    if (!wallMatch[2] && req.method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      return (await deleteWall(code)) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Wall not found' });
    }
    if (!wallMatch[2] && req.method === 'GET') {
      const live = await loadWall(code);
      return live ? json(res, 200, { code, name: live.room.state.name }) : json(res, 404, { error: 'Wall not found' });
    }
    return json(res, 405, { error: 'Method not allowed' });
  }

  if (path.startsWith('/media/')) {
    const name = path.slice('/media/'.length);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return json(res, 400, { error: 'Bad name' });
    return serveFile(req, res, join(MEDIA_DIR, name), { cache: 'public, max-age=31536000, immutable' });
  }

  if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

  // Web app (single page app: unknown paths get index.html).
  const file = resolve(WEB_DIR, '.' + path);
  if (file.startsWith(WEB_DIR + sep) && path !== '/') {
    const st = await stat(file).catch(() => null);
    if (st?.isFile()) {
      const immutable = path.startsWith('/assets/');
      return serveFile(req, res, file, { cache: immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
    }
  }
  const index = join(WEB_DIR, 'index.html');
  if (!existsSync(index)) {
    res.writeHead(503, { 'content-type': 'text/plain' });
    return res.end('Web app not built. Run `npm run build` or use `npm run dev` and open the Vite URL.');
  }
  return serveFile(req, res, index, { cache: 'no-cache' });
}

// ---------------------------------------------------------------- websocket

const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

async function onUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const admin = auth.check(url.searchParams.get('session'));
  const m = url.pathname.match(/^\/ws\/([^/?#]+)/);
  const code = m ? normalizeCode(decodeURIComponent(m[1])) : '';
  const live = isValidCode(code) ? await loadWall(code) : null;
  if (!live) {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const conn: SocketConn = { id: randomId(10), meta: { role: 'pending', admin }, ws };
    live.sockets.set(ws, conn);
    let alive = true;
    ws.on('pong', () => (alive = true));
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15000);
    ws.on('message', (data) => live.room.handle(conn, data.toString()));
    ws.on('close', () => {
      clearInterval(heartbeat);
      live.sockets.delete(ws);
      live.room.disconnected(conn);
    });
    ws.on('error', () => ws.terminate());
  });
}

// ---------------------------------------------------------------- start

await mkdir(WALLS_DIR, { recursive: true });
await mkdir(MEDIA_DIR, { recursive: true });
auth = await loadAuth();
const browserMgr = await BrowserManager.create(DATA_DIR);

const onRequest = (req: IncomingMessage, res: ServerResponse) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Internal error' });
    else res.destroy();
  });
};
const server =
  SCHEME === 'https'
    ? createTlsServer({ cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) }, onRequest)
    : createServer(onRequest);
server.on('upgrade', (req, socket, head) => void onUpgrade(req, socket, head));
server.listen(PORT, HOST, () => {
  console.log(`Kashi ${VERSION} is running.`);
  console.log(`  Data:  ${DATA_DIR}`);
  console.log(`  Web:   ${WEB_DIR}`);
  console.log(`  Server browser: ${browserMgr ? browserMgr.exe : 'off (no Chromium found; set KASHI_BROWSER to its path)'}`);
  console.log(`  Open one of these on every screen:`);
  for (const u of [`${SCHEME}://localhost:${PORT}`, ...lanUrls()]) console.log(`    ${u}`);
});

async function shutdown() {
  await browserMgr?.shutdown();
  await Promise.all(
    [...walls.values()].map((w) => {
      clearTimeout(w.saveTimer);
      return saveWall(w.room.wall).catch(() => {});
    }),
  );
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
