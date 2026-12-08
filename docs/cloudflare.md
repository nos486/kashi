# Deploying the online version to Cloudflare

The online version has two parts:

- **Worker** (`apps/server-cf`): API and WebSockets. Each wall is one Durable Object, named by its code.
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

### Optional: uploads with R2

Without R2, image and video can still be shown from any public URL. To allow uploads:

```bash
npx wrangler r2 bucket create kashi-media
```

then uncomment the `r2_buckets` block in `wrangler.jsonc` and deploy again.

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
