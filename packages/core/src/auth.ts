/**
 * Admin account: one username/password for the whole server, kept by the
 * server (a JSON file on the LAN, a Durable Object on Cloudflare).
 * Passwords are stored as PBKDF2-SHA256 hashes (WebCrypto, available in Node
 * and Workers). A successful login returns a random session token.
 */
import { randomId } from './random';

export const DEFAULT_ADMIN_USER = 'admin';
export const DEFAULT_ADMIN_PASSWORD = 'admin';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
/** Workers allow at most 100k PBKDF2 iterations. */
const ITERATIONS = 100_000;

export interface AuthData {
  username: string;
  salt: string;
  hash: string;
  iterations: number;
  /** True while the password is still the default one. */
  isDefault: boolean;
  /** session token -> expiry (ms) */
  sessions: Record<string, number>;
}

export interface Me {
  username: string;
  defaultPassword: boolean;
}

type Subtle = {
  importKey(...a: unknown[]): Promise<unknown>;
  deriveBits(...a: unknown[]): Promise<ArrayBuffer>;
};
const subtle = () => (globalThis as unknown as { crypto: { subtle: Subtle } }).crypto.subtle;

const encode = (s: string): Uint8Array =>
  new (globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } }).TextEncoder().encode(s);

const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export async function hashPassword(password: string, salt: string, iterations = ITERATIONS): Promise<string> {
  const key = await subtle().importKey('raw', encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encode(salt), iterations }, key, 256);
  return toHex(bits);
}

/** Compare without stopping at the first difference. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createAuth(username = DEFAULT_ADMIN_USER, password = DEFAULT_ADMIN_PASSWORD): Promise<AuthData> {
  const salt = randomId(16);
  return {
    username,
    salt,
    hash: await hashPassword(password, salt),
    iterations: ITERATIONS,
    isDefault: username === DEFAULT_ADMIN_USER && password === DEFAULT_ADMIN_PASSWORD,
    sessions: {},
  };
}

export class AuthError extends Error {
  constructor(message: string, public status = 401) {
    super(message);
  }
}

/** Account logic; `save` is called after every change. */
export class Auth {
  constructor(
    public data: AuthData,
    private readonly save: (data: AuthData) => void | Promise<void>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  me(): Me {
    return { username: this.data.username, defaultPassword: this.data.isDefault };
  }

  async login(username: string, password: string): Promise<{ session: string } & Me> {
    const ok = await this.checkPassword(password);
    if (!ok || username !== this.data.username) throw new AuthError('Wrong username or password');
    this.prune();
    const session = randomId(32);
    this.data.sessions[session] = this.now() + SESSION_TTL_MS;
    await this.save(this.data);
    return { session, ...this.me() };
  }

  /** True if the session token is valid. */
  check(session: string | null | undefined): boolean {
    if (!session) return false;
    const exp = this.data.sessions[session];
    return !!exp && exp > this.now();
  }

  async logout(session: string): Promise<void> {
    if (this.data.sessions[session]) {
      delete this.data.sessions[session];
      await this.save(this.data);
    }
  }

  /** Change username and/or password. Ends every other session. */
  async change(session: string, currentPassword: string, username?: string, newPassword?: string): Promise<Me> {
    if (!this.check(session)) throw new AuthError('Not logged in');
    if (!(await this.checkPassword(currentPassword))) throw new AuthError('Current password is wrong', 403);
    const u = (username ?? this.data.username).trim();
    if (!/^[\w.@-]{1,40}$/.test(u)) throw new AuthError('Username: 1-40 letters, digits or . _ @ -', 400);
    if (newPassword !== undefined && newPassword !== '') {
      if (newPassword.length < 4) throw new AuthError('Password must be at least 4 characters', 400);
      this.data.salt = randomId(16);
      this.data.iterations = ITERATIONS;
      this.data.hash = await hashPassword(newPassword, this.data.salt);
      this.data.isDefault = false;
      this.data.sessions = { [session]: this.data.sessions[session] };
    }
    this.data.username = u;
    await this.save(this.data);
    return this.me();
  }

  private async checkPassword(password: string): Promise<boolean> {
    return safeEqual(await hashPassword(password, this.data.salt, this.data.iterations), this.data.hash);
  }

  private prune() {
    const now = this.now();
    for (const [s, exp] of Object.entries(this.data.sessions)) if (exp <= now) delete this.data.sessions[s];
  }
}

/** Read "Bearer <token>" from an Authorization header. */
export function bearer(header: string | null | undefined): string | null {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

/** What the admin dashboard lists. */
export interface WallSummary {
  code: string;
  name: string;
  createdAt: number;
  displays?: number;
  online?: number;
}
