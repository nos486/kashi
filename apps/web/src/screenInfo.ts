import type { Viewport } from '@kashi/core';

type ScreenExt = Screen & { left?: number; top?: number; availLeft?: number; availTop?: number; isExtended?: boolean };

export function isFullscreen(): boolean {
  if (document.fullscreenElement) return true;
  // Kiosk mode / F11 fullscreen does not set fullscreenElement.
  return Math.abs(window.innerWidth - screen.width) <= 2 && Math.abs(window.innerHeight - screen.height) <= 2;
}

/** Monitor position in the OS desktop (Chrome exposes it; other browsers give 0). */
function screenOrigin(): { left: number; top: number } {
  const s = screen as ScreenExt;
  return { left: s.left ?? s.availLeft ?? 0, top: s.top ?? s.availTop ?? 0 };
}

/** Everything the server needs to know about this window and its monitor. */
export function measureViewport(): Viewport {
  const { left, top } = screenOrigin();
  const fullscreen = isFullscreen();
  const innerW = window.innerWidth;
  const innerH = window.innerHeight;
  let offX = 0;
  let offY = 0;
  if (!fullscreen) {
    // Browsers do not tell where the page content starts inside the window,
    // so estimate: side borders are symmetric, the rest of the height is
    // toolbars at the top. Good to a few pixels.
    const border = Math.max(0, (window.outerWidth - innerW) / 2);
    offX = window.screenX - left + border;
    offY = window.screenY - top + Math.max(0, window.outerHeight - innerH - border);
    offX = Math.max(0, Math.min(offX, screen.width - innerW));
    offY = Math.max(0, Math.min(offY, screen.height - innerH));
  }
  return {
    screenW: screen.width,
    screenH: screen.height,
    dpr: window.devicePixelRatio || 1,
    osLeft: left,
    osTop: top,
    innerW,
    innerH,
    offX: Math.round(offX),
    offY: Math.round(offY),
    fullscreen,
  };
}

export function sameViewport(a: Viewport | null, b: Viewport): boolean {
  return !!a && (Object.keys(b) as (keyof Viewport)[]).every((k) => a[k] === b[k]);
}

/**
 * A stable key for this window inside its PC. Windows opened by the
 * multi-monitor launcher get `?d=`; otherwise the monitor's position in the
 * OS layout is used, so a browser restarted on the same monitor gets its old
 * place on the wall back.
 */
export function displayKey(): string {
  const fromUrl = new URLSearchParams(location.search).get('d');
  if (fromUrl) return fromUrl.slice(0, 60);
  const saved = sessionStorage.getItem('kashi.displayKey');
  if (saved) return saved;
  const { left, top } = screenOrigin();
  const key = `m${left}x${top}`;
  sessionStorage.setItem('kashi.displayKey', key);
  return key;
}

// ---- Window Management API (Chrome / Edge)

export interface ScreenDetailed {
  left: number;
  top: number;
  width: number;
  height: number;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  label?: string;
  isPrimary?: boolean;
}
interface ScreenDetails {
  screens: ScreenDetailed[];
  currentScreen: ScreenDetailed;
}

export const hasWindowManagement = () => 'getScreenDetails' in window;

export async function getScreens(): Promise<ScreenDetails | null> {
  if (!hasWindowManagement()) return null;
  try {
    return await (window as unknown as { getScreenDetails(): Promise<ScreenDetails> }).getScreenDetails();
  } catch {
    return null;
  }
}

export const keyForScreen = (s: ScreenDetailed) => `m${s.left}x${s.top}`;

let wakeLock: { release(): Promise<void> } | null = null;
export async function keepAwake() {
  try {
    wakeLock = await (navigator as any).wakeLock?.request('screen');
  } catch {
    /* not available on insecure origins; kiosk flags or OS settings cover it */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wakeLock) void keepAwake();
});
