/**
 * Where the Kashi server is.
 *
 * - LAN / Docker: the server also serves this app, so it is the same origin.
 * - Cloudflare: the app is on Pages and the server is a Worker; set
 *   VITE_KASHI_SERVER=https://kashi.<account>.workers.dev at build time.
 */
const configured = (import.meta.env.VITE_KASHI_SERVER as string | undefined)?.replace(/\/+$/, '') ?? '';

export const SERVER = configured || window.location.origin;

export function wsUrl(code: string): string {
  return SERVER.replace(/^http/, 'ws') + `/ws/${encodeURIComponent(code)}`;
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
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(SERVER + path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  info: () => request<ServerInfo>('/api/info'),
  createWall: (name: string) =>
    request<{ code: string; token: string }>('/api/walls', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  wall: (code: string) => request<{ code: string; name: string }>(`/api/walls/${encodeURIComponent(code)}`),
  upload: (code: string, token: string, file: File, onProgress?: (p: number) => void) =>
    new Promise<{ url: string }>((resolve, reject) => {
      // XHR instead of fetch so we can show upload progress.
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${SERVER}/api/walls/${encodeURIComponent(code)}/media`);
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('x-kashi-token', token);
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

// ---- things remembered in this browser

const TOKEN_KEY = (code: string) => `kashi.token.${code}`;
export const tokens = {
  get: (code: string) => localStorage.getItem(TOKEN_KEY(code)),
  set: (code: string, token: string) => {
    localStorage.setItem(TOKEN_KEY(code), token);
    const walls = new Set(tokens.walls());
    walls.add(code);
    localStorage.setItem('kashi.walls', JSON.stringify([...walls]));
  },
  walls: (): string[] => {
    try {
      return JSON.parse(localStorage.getItem('kashi.walls') ?? '[]');
    } catch {
      return [];
    }
  },
  forget: (code: string) => {
    localStorage.removeItem(TOKEN_KEY(code));
    localStorage.setItem('kashi.walls', JSON.stringify(tokens.walls().filter((c) => c !== code)));
  },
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
