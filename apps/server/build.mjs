// Bundles the server and all its dependencies into one file: dist/server.mjs
import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: true,
  // ws has optional native add-ons; it works without them.
  // puppeteer-core is optional and loaded at runtime (server browser).
  external: ['bufferutil', 'utf-8-validate', 'puppeteer-core'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});
