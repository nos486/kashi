/**
 * Whether a web page may be shown inside our page (an iframe). Sites forbid
 * it with X-Frame-Options or the frame-ancestors rule of their
 * Content-Security-Policy; the browser then shows a broken page.
 */
export interface EmbedCheck {
  embeddable: boolean;
  reason?: string;
}

export function embedBlockReason(headers: { get(name: string): string | null }): string | null {
  const xfo = headers.get('x-frame-options')?.trim().toLowerCase();
  if (xfo && (xfo === 'deny' || xfo === 'sameorigin' || xfo.startsWith('allow-from'))) {
    return `the site sends X-Frame-Options: ${xfo.toUpperCase()}`;
  }
  const csp = headers.get('content-security-policy') ?? '';
  for (const part of csp.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name?.toLowerCase() !== 'frame-ancestors') continue;
    if (values.includes('*')) return null;
    return `the site only allows embedding by: ${values.join(' ') || 'nobody'}`;
  }
  return null;
}

interface FetchResponse {
  headers: { get(name: string): string | null };
  body?: { cancel(): Promise<void> } | null;
}
type FetchLike = (url: string, init: Record<string, unknown>) => Promise<FetchResponse>;

/** Fetch the page (following redirects) and look at its headers. */
export async function checkEmbed(url: string, fetchFn?: FetchLike): Promise<EmbedCheck> {
  const g = globalThis as unknown as {
    fetch: FetchLike;
    URL: new (u: string) => { protocol: string; toString(): string };
    AbortSignal: { timeout(ms: number): unknown };
  };
  let u: { protocol: string; toString(): string };
  try {
    u = new g.URL(url);
  } catch {
    return { embeddable: false, reason: 'not a valid address' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { embeddable: false, reason: 'only http and https pages' };
  try {
    const res = await (fetchFn ?? g.fetch)(u.toString(), {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Kashi embed check)', accept: 'text/html,*/*' },
      signal: g.AbortSignal.timeout(8000),
    });
    const reason = embedBlockReason(res.headers);
    void res.body?.cancel().catch(() => {});
    return reason ? { embeddable: false, reason } : { embeddable: true };
  } catch (e) {
    // Unknown (e.g. the server cannot reach the site): let the owner try.
    return { embeddable: true, reason: `could not check: ${(e as Error).message}` };
  }
}
