# Deploying the online version to Cloudflare

The online version has two parts:

- **Worker** (`apps/server-cf`): API and WebSockets. Each wall is one Durable Object, named by its code. One more
  Durable Object (`Registry`) keeps the admin account and the list of walls.
- **Pages** (`apps/web`): the static web app, built with the Worker's URL baked in.

Both fit the Cloudflare free plan (Durable Objects use the SQLite backend, which the free plan supports).

## 1. Worker

```bash
npm install
npx wrangler login
npm run deploy -w @kashi/server-cf
```

Wrangler prints the Worker URL, for example `https://kashi.<account>.workers.dev`. Opening it shows `/api/info`.

Settings live in `apps/server-cf/wrangler.jsonc`:

- `ALLOWED_ORIGINS`: comma-separated origins allowed to call the API, e.g. `https://kashi.pages.dev`. `*` allows any.
- `MAX_UPLOAD_MB`: upload limit (Workers accept request bodies up to 100 MB on the free plan).
- `ICE_SERVERS` (optional, add it in the dashboard under **Settings → Variables**): WebRTC servers for live screen
  sharing as JSON. Default: Cloudflare's public STUN server `[{"urls":"stun:stun.cloudflare.com:3478"}]`, which works
  for most networks. Behind strict firewalls add a TURN server, e.g. Cloudflare Realtime TURN:
  `[{"urls":"turn:turn.cloudflare.com:3478","username":"…","credential":"…"}]`. Pages are served over https, so
  sharing works from any computer.

### Uploads (optional R2)

Uploading images and videos from the control panel works without any setup: files are stored in the wall's own
Durable Object (in 1 MB pieces) and deleted with the wall. Uploads are limited by `MAX_UPLOAD_MB` (and by the Workers
request limit of 100 MB on the free plan); Durable Object storage counts toward your account's storage quota. For many or
big files an R2 bucket is cheaper. To use one:

```bash
npx wrangler r2 bucket create kashi-media
```

then uncomment the `r2_buckets` block in `wrangler.jsonc` and deploy again.

### Admin login

The first request creates the admin account `admin` / `admin`; log in on the Pages site and change it under
**Account settings**. To start with other credentials, add `KASHI_ADMIN_USER` and `KASHI_ADMIN_PASSWORD` as Worker
secrets (`npx wrangler secret put KASHI_ADMIN_PASSWORD`) before the first login.

## 2. Pages

Create a Pages project connected to this repository (Dashboard → Workers & Pages → Create → Pages → Connect to Git):

| Setting                | Value                                   |
| ---------------------- | --------------------------------------- |
| Framework preset       | None                                    |
| Build command          | `npm run build -w @kashi/web`           |
| Build output directory | `apps/web/dist`                         |
| Root directory         | *(empty)*                               |
| Environment variables  | `VITE_KASHI_SERVER` = your Worker URL, `NODE_VERSION` = `22` |

Or deploy from your machine:

```bash
VITE_KASHI_SERVER=https://kashi.<account>.workers.dev npm run build -w @kashi/web
npx wrangler pages deploy apps/web/dist --project-name kashi
```

`apps/web/public/_redirects` makes every path serve `index.html` (single page app routing).

## Local testing

```bash
npm run dev:cf                                            # Worker on http://localhost:8787 (local Durable Objects)
VITE_KASHI_SERVER=http://localhost:8787 npm run dev:web   # web app on http://localhost:5173
```
