/**
 * A Chromium running on the server, for pages the screens should not open
 * themselves (sites that block embedding, sites that need a login).
 *
 * Every page is a share: Chromium renders it, the DevTools screencast gives
 * JPEG frames whenever the page changes, and the frames go to the screens
 * (and control panels) that asked for them over their wall WebSocket. The
 * owner clicks and types into the page from the control panel. The browser
 * profile lives in DATA_DIR, so logins survive restarts.
 *
 * puppeteer-core is loaded on demand; without it or without a Chromium
 * binary the feature is simply off.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserInput, ServerBrowser } from '@kashi/core';

type Puppeteer = typeof import('puppeteer-core');
type Browser = import('puppeteer-core').Browser;
type Page = import('puppeteer-core').Page;
type CDPSession = import('puppeteer-core').CDPSession;

const MAX_FPS = 12;
const WATCH_TTL_MS = 10_000;

interface Entry {
  key: string;
  shareId: string;
  page: Page | null;
  cdp: CDPSession | null;
  ready: Promise<void>;
  watchers: Map<string, number>;
  lastFrame: string | null;
  lastSentAt: number;
  timer: NodeJS.Timeout | null;
  closed: boolean;
  deliver: (connIds: string[], raw: string) => void;
  onNavigate: (url: string) => void;
}

const CANDIDATES = [
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/pw-browsers/chromium/chrome-linux/chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export class BrowserManager {
  private browser: Promise<Browser> | null = null;
  private entries = new Map<string, Entry>();

  private constructor(
    private readonly puppeteer: Puppeteer,
    private readonly executablePath: string,
    private readonly profileDir: string,
  ) {}

  /** Returns null when puppeteer-core or a Chromium binary is missing, or KASHI_BROWSER=off. */
  static async create(dataDir: string): Promise<BrowserManager | null> {
    const env = process.env.KASHI_BROWSER;
    if (env === 'off' || env === '0') return null;
    const exe = env && env !== 'auto' ? env : CANDIDATES.find((p) => existsSync(p));
    if (!exe || !existsSync(exe)) return null;
    let puppeteer: Puppeteer;
    try {
      puppeteer = (await import('puppeteer-core')).default as unknown as Puppeteer;
    } catch {
      return null;
    }
    return new BrowserManager(puppeteer, exe, join(dataDir, 'browser-profile'));
  }

  get exe() {
    return this.executablePath;
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = this.puppeteer
        .launch({
          executablePath: this.executablePath,
          headless: true,
          userDataDir: this.profileDir,
          defaultViewport: null,
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--no-first-run',
            '--no-default-browser-check',
            '--hide-scrollbars',
            '--autoplay-policy=no-user-gesture-required',
            // Every page is shown on the wall, so none may be treated as a background tab.
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
          ],
        })
        .then((b) => {
          b.on('disconnected', () => {
            // Crashed or killed: start again (and reopen pages) on next use.
            this.browser = null;
            for (const e of this.entries.values()) {
              e.page = null;
              e.cdp = null;
            }
          });
          return b;
        });
      this.browser.catch((err) => {
        console.error('  Server browser failed to start:', err.message);
        this.browser = null;
      });
    }
    return this.browser;
  }

  /** The ServerBrowser for one wall. */
  forWall(code: string, deliver: Entry['deliver'], onNavigate: (shareId: string, url: string) => void): ServerBrowser {
    const key = (id: string) => `${code}/${id}`;
    return {
      open: (shareId, url, width, height) => {
        this.close(key(shareId));
        const entry: Entry = {
          key: key(shareId),
          shareId,
          page: null,
          cdp: null,
          ready: Promise.resolve(),
          watchers: new Map(),
          lastFrame: null,
          lastSentAt: 0,
          timer: null,
          closed: false,
          deliver,
          onNavigate: (u) => onNavigate(shareId, u),
        };
        this.entries.set(entry.key, entry);
        entry.ready = this.openPage(entry, url, width, height).catch((err) => {
          console.error(`  Server browser: could not open ${url}: ${err.message}`);
        });
      },
      navigate: (shareId, url, action) => {
        const e = this.entries.get(key(shareId));
        if (!e) return;
        void e.ready.then(async () => {
          const p = e.page;
          if (!p) return;
          const opts = { waitUntil: 'domcontentloaded' as const, timeout: 30_000 };
          if (url) await p.goto(url, opts).catch(() => {});
          else if (action === 'back') await p.goBack(opts).catch(() => {});
          else if (action === 'forward') await p.goForward(opts).catch(() => {});
          else if (action === 'reload') await p.reload(opts).catch(() => {});
        });
      },
      input: (shareId, input) => {
        const e = this.entries.get(key(shareId));
        if (e?.page) void this.input(e.page, input).catch(() => {});
      },
      close: (shareId) => this.close(key(shareId)),
      watch: (shareId, connId) => {
        const e = this.entries.get(key(shareId));
        if (!e) return;
        const isNew = !e.watchers.has(connId);
        e.watchers.set(connId, Date.now());
        // A new viewer gets the current picture right away (static pages send no new frames).
        if (isNew && e.lastFrame) e.deliver([connId], frameMessage(e.shareId, e.lastFrame));
      },
    };
  }

  /** Close every page of a wall (the wall was deleted). */
  closeWall(code: string) {
    for (const k of [...this.entries.keys()]) if (k.startsWith(`${code}/`)) this.close(k);
  }

  async shutdown() {
    const b = await this.browser?.catch(() => null);
    await b?.close().catch(() => {});
  }

  private close(k: string) {
    const e = this.entries.get(k);
    if (!e) return;
    e.closed = true;
    this.entries.delete(k);
    if (e.timer) clearTimeout(e.timer);
    void e.ready.then(() => e.page?.close().catch(() => {}));
  }

  private async openPage(e: Entry, url: string, width: number, height: number) {
    const browser = await this.getBrowser();
    // A window of its own per page, so every page keeps painting.
    const page = await browser.newPage({ type: 'window', windowBounds: { width, height } });
    if (e.closed) return void page.close().catch(() => {});
    e.page = page;
    await page.setViewport({ width, height });
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) e.onNavigate(f.url());
    });
    const cdp = await page.createCDPSession();
    e.cdp = cdp;
    cdp.on('Page.screencastFrame', (ev: { data: string; sessionId: number }) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
      e.lastFrame = ev.data;
      this.schedule(e);
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: width, maxHeight: height, everyNthFrame: 1 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  }

  /** Send the latest frame to the watchers, at most MAX_FPS times a second. */
  private schedule(e: Entry) {
    if (e.timer || e.closed) return;
    const wait = Math.max(0, 1000 / MAX_FPS - (Date.now() - e.lastSentAt));
    e.timer = setTimeout(() => {
      e.timer = null;
      const now = Date.now();
      for (const [id, t] of e.watchers) if (now - t > WATCH_TTL_MS) e.watchers.delete(id);
      if (!e.lastFrame || !e.watchers.size) return;
      e.lastSentAt = now;
      e.deliver([...e.watchers.keys()], frameMessage(e.shareId, e.lastFrame));
    }, wait);
  }

  private async input(page: Page, i: BrowserInput) {
    switch (i.kind) {
      case 'mouse':
        if (i.action === 'move') await page.mouse.move(i.x, i.y);
        else {
          await page.mouse.move(i.x, i.y);
          await (i.action === 'down' ? page.mouse.down({ button: i.button }) : page.mouse.up({ button: i.button }));
        }
        return;
      case 'wheel':
        await page.mouse.move(i.x, i.y);
        await page.mouse.wheel({ deltaX: i.dx, deltaY: i.dy });
        return;
      case 'key':
        type Key = Parameters<Page['keyboard']['down']>[0];
        await (i.action === 'down' ? page.keyboard.down(i.key as Key) : page.keyboard.up(i.key as Key));
        return;
      case 'text':
        await page.keyboard.sendCharacter(i.text);
        return;
    }
  }
}

function frameMessage(shareId: string, jpeg: string) {
  return JSON.stringify({ type: 'share.frame', shareId, jpeg });
}
