/**
 * Where the Kashi server is.
 *
 * - LAN / Docker: the server also serves this app, so it is the same origin.
 * - Cloudflare: the app is on Pages and the server is a Worker; set
 *   VITE_KASHI_SERVER=https://kashi.<account>.workers.dev at build time.
 */
const configured = (import.meta.env.VITE_KASHI_SERVER as string | undefined)?.replace(/\/+$/, '') ?? '';

export const SERVER = configured || window.location.origin;

export function wsUrl(code: string, withSession = false): string {
  const base = SERVER.replace(/^http/, 'ws') + `/ws/${encodeURIComponent(code)}`;
  const s = session.get();
  return withSession && s ? `${base}?session=${encodeURIComponent(s)}` : base;
}

// ---- admin session (kept in this browser)

const SESSION_KEY = 'kashi.session';
const listeners = new Set<() => void>();
export const session = {
  get: () => localStorage.getItem(SESSION_KEY),
  set: (s: string | null) => {
    if (s) localStorage.setItem(SESSION_KEY, s);
    else localStorage.removeItem(SESSION_KEY);
    listeners.forEach((l) => l());
  },
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

export class HttpError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** Turn a media path stored in the scene ("/media/x.mp4") into a URL. */
export function mediaUrl(src: string): string {
  if (/^(https?:|data:|blob:)/.test(src)) return src;
  return SERVER + (src.startsWith('/') ? src : '/' + src);
}

export interface ServerInfo {
  name: string;
  mode: 'lan' | 'cloud';
  version: string;
  uploads: boolean;
  maxUploadMb: number;
  lanUrls: string[];
  iceServers?: RTCIceServer[];
  /** The self-hosted server can render pages in its own browser. */
  serverBrowser?: boolean;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const s = session.get();
  if (s) headers.set('authorization', `Bearer ${s}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(SERVER + path, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && s && path !== '/api/login') session.set(null);
  if (!res.ok) throw new HttpError(body.error ?? `HTTP ${res.status}`, res.status);
  return body as T;
}

export interface Me {
  username: string;
  defaultPassword: boolean;
}

export interface WallSummary {
  code: string;
  name: string;
  createdAt: number;
  displays?: number;
  online?: number;
}

export const api = {
  info: () => request<ServerInfo>('/api/info'),
  embedCheck: (url: string) => request<{ embeddable: boolean; reason?: string }>(`/api/embed-check?url=${encodeURIComponent(url)}`),
  login: (username: string, password: string) =>
    request<Me & { session: string }>('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request('/api/logout', { method: 'POST' }),
  me: () => request<Me>('/api/me'),
  changeAccount: (currentPassword: string, username: string, newPassword: string) =>
    request<Me>('/api/account', { method: 'POST', body: JSON.stringify({ currentPassword, username, newPassword }) }),
  walls: () => request<{ walls: WallSummary[] }>('/api/walls').then((r) => r.walls),
  deleteWall: (code: string) => request(`/api/walls/${encodeURIComponent(code)}`, { method: 'DELETE' }),
  createWall: (name: string) =>
    request<{ code: string; token: string }>('/api/walls', { method: 'POST', body: JSON.stringify({ name }) }),
  wall: (code: string) => request<{ code: string; name: string }>(`/api/walls/${encodeURIComponent(code)}`),
  upload: (code: string, file: File, onProgress?: (p: number) => void) =>
    new Promise<{ url: string }>((resolve, reject) => {
      // XHR instead of fetch so we can show upload progress.
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${SERVER}/api/walls/${encodeURIComponent(code)}/media`);
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('authorization', `Bearer ${session.get() ?? ''}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        let body: any = {};
        try {
          body = JSON.parse(xhr.responseText);
        } catch {}
        xhr.status < 300 ? resolve(body) : reject(new Error(body.error ?? `HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('Network error'));
      xhr.send(file);
    }),
};

/** One id per PC (browser profile): all windows of this browser belong to the same node. */
export function nodeId(): string {
  // Kiosk launchers may run each monitor in its own browser profile; `?node=` ties them to one PC.
  const forced = new URLSearchParams(location.search).get('node')?.replace(/[^\w-]/g, '').slice(0, 40);
  if (forced) return forced;
  let id = localStorage.getItem('kashi.node');
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('kashi.node', id);
  }
  return id;
}
