# Kashi

**Many screens, one picture.** Kashi turns the monitors of several PCs into one big video wall, using nothing but a
browser. Every monitor opens a web page, joins a wall, and the owner arranges the monitors on a canvas and shows text,
images, video or live demos across all of them, as if they were one huge screen.

> *Kashi* (کاشی) means "tile": every monitor is a tile, together they form the picture.

- Any number of PCs, each with any number of monitors of different sizes, resolutions and arrangements
- Layout in real millimetres, with drag-and-drop, edge snapping and bezel compensation
- Shared clock: animations and video stay in sync across PCs
- Runs on your LAN (one small server, no internet needed) or online on Cloudflare Workers
- Free and open source (MIT)

## How it works

No pixels travel over the network. Every screen gets the same *scene* (what to show) and the same *clock*, and renders
only the part of the wall that is behind it. The server only coordinates state and time.

```
packages/core     shared logic: protocol (zod), room, layout math, clock sync, balls demo, video timing
apps/web          React app: home, /w/CODE/screen (a monitor), /w/CODE/control (the owner's panel)
apps/server       LAN server (Node): HTTP + WebSocket + media uploads, serves the web app
apps/server-cf    online server: Cloudflare Worker + one Durable Object per wall (+ optional R2 for uploads)
```

The `Room` class in `packages/core` holds all wall logic. The Node server and the Durable Object are thin adapters
around it, so both behave the same.

## Using it

1. Start the server (see below) and open `http://<server-ip>:8080` on the PC you control from. Log in as the admin
   (default **admin / admin**, change it right away under **Account settings**) and create a wall.
2. On every monitor of every PC, open the join link (or the home page and type the code) in **Chrome or Edge** and click
   **Start fullscreen**. On a PC with several monitors, **Open on all monitors** opens a window on each one.
3. In the control panel, drag the PC groups next to each other. Enter each monitor's diagonal (inches) or size (mm) and
   bezel for a perfect fit, or let a phone do it: **Calibrate** turns every screen a different colour, you take a photo
   of the wall and Kashi measures every monitor's position and size from it (enter one monitor's diagonal first for real
   millimetres; more than 6 screens take a few photos). **Identify screens** shows each monitor's name on the real
   screen, and the **Test patterns** (grid, rings, lines, rulers, checker, color bars) reveal layout errors.
4. Pick content: balls demo, text (static or ticker), image, video, web page, live share, clock.

### Zones, web pages and live sharing

In the **Content** tab you can split the wall into **zones**: drag on the wall to draw one, drag it to move, drag the
yellow handles to resize (edges snap to monitor edges; **Zone per monitor** makes one zone over each monitor). A zone
can span several monitors. Each zone has its own content; the whole-wall content stays behind the zones.

- **Web page**: every screen loads the URL itself at the same virtual page width and shows its part. Many sites
  (Google, YouTube, banks, anything behind a login) forbid being embedded and stay blank; use live share for those.
- **Live share**: share a browser tab, a window or a whole screen from the control panel's computer (WebRTC). You log
  in to sites on your own computer; the screens only receive the picture. When a screen cannot get a direct connection (firewall, blocked UDP, NAT), it receives the picture through the server instead (about 8 frames per second), automatically. Several shares can run at once, each in its
  own zone. On a LAN the video goes directly from your computer to the screens, without internet and without a STUN
  server. Browsers only allow sharing on a secure page, so open the control panel either over **https** (set
  `TLS_CERT` / `TLS_KEY`), or as `http://localhost:8080` on the server machine, or start that Chrome with
  `--unsafely-treat-insecure-origin-as-secure=http://<server-ip>:8080`. The screens need nothing special. Keep the
  control panel open while sharing; if it closes, the zone shows "not live" and **Share again here** restarts it in
  the same place. The sharing computer encodes one stream per screen, so many screens on one share need a decent CPU.
- **Browser on the server** (self-hosted server / Docker only): the server opens the page in its own Chromium and
  sends the picture to the screens, so the screens never open the site and nothing has to stay open on your computer.
  In **Live share → Browser on the server** enter the address and press **Open on the server**; **Control** opens the
  page in the panel, where you click, scroll and type (log in to Google and co. once, the server's browser profile in
  `DATA_DIR/browser-profile` keeps the login). Pages come back after a restart. The Docker image includes Chromium;
  without Docker the server uses an installed Chrome/Chromium if it finds one (or the path in `KASHI_BROWSER`).
  Not available on Cloudflare: Workers cannot run a browser, use the tab share there.
- **Saved scenes**: save the current zones and their content under a name and load it later to switch the whole wall
  at once (videos and tickers restart).

### Saved layout and screen identity

Everything about a wall is saved on the server and comes back after a restart: monitor positions, sizes, bezels, PC
names and colours, zones, content and saved scenes. Every screen keeps a stable id in its browser (a PC id plus a
per-monitor key), so a screen that reloads, restarts or loses its connection lands in its old slot by itself. For kiosk
PCs put the id in the URL (`?node=pc1&d=2`, see **Add screens**) so it survives even a wiped browser profile; `?name=`
gives a new PC a friendly name.

If a machine still shows up as a new screen (new browser profile, cleared data), select it in the **Monitor** tab and
pick its old slot under **This is really…**. It moves there with all the saved settings and is recognised next time.
**Identify screens** shows every screen's id on the screen itself.

Walls are saved on the server. The dashboard lists them; **Delete** removes a wall for good, together with its uploaded
files, and disconnects its screens.

### Login

Creating, controlling, listing and deleting walls need the admin login. Screens only need the wall code, so you do not
have to log in on every monitor. There is one admin account per server; the first start creates `admin` / `admin`
(or the values of `KASHI_ADMIN_USER` / `KASHI_ADMIN_PASSWORD`). Passwords are stored as PBKDF2 hashes. Changing the
password logs out every other device. Forgot it? On the LAN server delete `DATA_DIR/auth.json` and restart; it is
created again with the default (or the environment values).

A window that is not fullscreen shows only the part of the wall that is behind it, and the panel warns about it.

## Development

Requirements: Node.js 20+ (22 recommended).

```bash
npm install
npm run dev        # LAN server on :8080 (auto-reload) + Vite on :5173 (hot reload)
```

Open http://localhost:5173. Vite proxies `/api`, `/media` and `/ws` to the server. To try several "screens" on one
machine, open several browser windows (each window becomes a monitor of the same PC) or use another browser profile to
simulate another PC.

```bash
npm test           # unit tests (vitest) for the core logic
npm run typecheck  # all workspaces
npm run build      # builds apps/web/dist and apps/server/dist/server.mjs
npm start          # runs the built server on :8080, serving the built app
```

### With Docker Compose

```bash
docker compose up -d --build   # build from this source and run on http://localhost:8080 (data kept in a volume)
docker compose up dev          # development with hot reload on http://localhost:5173
```

Inside Docker the server cannot see the host's LAN address, so set it for the join links:
`PUBLIC_URL=http://192.168.1.20:8080 docker compose up -d`.

## Releases and the Docker image

GitHub Actions only builds the Docker image, and only when a version is released (or when started by hand from the
Actions tab). Tests run locally (`npm test`), not on GitHub.

To release a version:

```bash
npm version 0.2.0 --no-git-tag-version   # optional: bump package.json
git tag v0.2.0 && git push origin v0.2.0
```

The workflow then publishes `ghcr.io/nos486/kashi:0.2.0` and `:latest` (amd64 + arm64) and creates a GitHub Release
with `kashi-0.2.0-amd64.tar.gz`, `kashi-0.2.0-arm64.tar.gz` and `docker-compose.yml`.

**Machine with internet:** copy `docker-compose.yml` and run `docker compose up -d` (it pulls the image).

**Offline machine:** download the `.tar.gz` for its CPU and `docker-compose.yml` from the release, copy them over, then:

```bash
docker load -i kashi-0.2.0-amd64.tar.gz
docker compose up -d
```

Without Compose: `docker run -d -p 8080:8080 -v kashi-data:/data ghcr.io/nos486/kashi:latest`.

### Server settings (environment variables)

| Variable        | Default        | Meaning                                         |
| --------------- | -------------- | ----------------------------------------------- |
| `PORT`          | `8080`         | HTTP / WebSocket port                           |
| `HOST`          | `0.0.0.0`      | Listen address                                  |
| `DATA_DIR`      | `./data`       | Walls (`walls/*.json`), uploads (`media/`), admin account (`auth.json`) |
| `WEB_DIR`       | auto           | Built web app to serve                          |
| `MAX_UPLOAD_MB` | `2048`         | Upload size limit                               |
| `PUBLIC_URL`    | auto (LAN IPs) | Address shown in join links / QR code           |
| `KASHI_ADMIN_USER` / `KASHI_ADMIN_PASSWORD` | `admin` / `admin` | Admin account created on first start |
| `TLS_CERT` / `TLS_KEY` | none | Paths to a certificate and key: serve over **https** (needed for live sharing from other PCs) |
| `KASHI_BROWSER` | auto | Chromium for the server browser: a path, `auto` (look for Chrome/Chromium), or `off` |
| `ICE_SERVERS`   | `[]`           | WebRTC STUN/TURN servers as JSON, e.g. `[{"urls":"stun:stun.example.org:3478"}]`; not needed on a LAN |

A self-signed certificate for the LAN is enough (each browser asks once to accept it):
`openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout key.pem -out cert.pem -subj "/CN=kashi"`.

## Online version (Cloudflare)

The web app goes to **Cloudflare Pages**, the server to **Cloudflare Workers**. See
[docs/cloudflare.md](docs/cloudflare.md). Locally: `npm run dev:cf` starts the Worker with `wrangler dev` on :8787; run
the web app against it with `VITE_KASHI_SERVER=http://localhost:8787 npm run dev:web`.

## Browser notes

- Use Chrome or Edge on the screens. "Open on all monitors" uses the Window Management API (Chrome/Edge only); in other
  browsers open one window per monitor by hand.
- Fullscreen and video with sound need one click per window (browser rule). For unattended walls use kiosk mode, shown
  in the panel under **Add screens**: `chrome --kiosk --autoplay-policy=no-user-gesture-required ...`
- On plain `http://` (LAN) the Wake Lock API is not available; disable screen sleep in the OS, or start Chrome with
  `--unsafely-treat-insecure-origin-as-secure=http://<server-ip>:8080`.
- Monitors refresh independently, so very fast motion can differ by up to one frame (~16 ms) between screens.
- Live share on a LAN without internet: Chrome hides local IP addresses behind `*.local` names (mDNS). If a share stays
  on "Connecting…", the network probably blocks multicast DNS; start the screens' Chrome with
  `--disable-features=WebRtcHideLocalIpsWithMdns` or set the `WebRtcLocalIpsAllowedUrls` policy for the server URL.

## Roadmap

Based on the design document: camera calibration with a phone (ArUco markers), rotated (portrait) monitors, playlists
and scheduling, per-monitor video tiles with ffmpeg, a launcher script for
kiosk start-up, phone remote control.

## License

[MIT](LICENSE)

---

### خلاصه به فارسی

کاشی مانیتورهای چند کامپیوتر را با یک مرورگر به یک دیوار نمایش بزرگ تبدیل می‌کند. برای اجرای لوکال:
`npm install` و بعد `npm run dev` (یا `docker compose up --build`) و باز کردن `http://localhost:5173` (یا `:8080`).
نسخه‌ی آنلاین روی Cloudflare Workers و Pages اجرا می‌شود؛ راهنمایش در `docs/cloudflare.md` است.
در تب Content می‌شود دیوار را به ناحیه‌ها تقسیم کرد و در هر ناحیه عکس، ویدیو، متن، صفحه‌ی وب یا اشتراک زنده‌ی یک تب
(WebRTC) نشان داد و چیدمان را به اسم یک صحنه ذخیره کرد. همه‌ی چیدمان و تنظیمات روی سرور ذخیره می‌شود و هر صفحه با
شناسه‌ی ثابتش دوباره سر جای خودش می‌نشیند.
