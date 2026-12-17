// Builds the API server for local end-to-end runs, with Clerk swapped for a
// stub so test scripts can sign in as any name. Output: e2e/dist/index.mjs.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const stub = path.join(here, "clerk-stub.mjs");

await build({
  entryPoints: [path.resolve(here, "../src/index.ts")],
  platform: "node",
  bundle: true,
  format: "esm",
  outdir: path.join(here, "dist"),
  outExtension: { ".js": ".mjs" },
  logLevel: "warning",
  external: ["*.node", "pg-native", "bufferutil", "utf-8-validate", "pino-pretty", "thread-stream"],
  sourcemap: "linked",
  plugins: [
    {
      name: "clerk-stub",
      setup(b) {
        b.onResolve({ filter: /^@clerk\/(express|backend)$/ }, () => ({ path: stub }));
      },
    },
  ],
  banner: {
    js: `import { createRequire as __r } from 'node:module';
import __p from 'node:path';
import __u from 'node:url';
globalThis.require = __r(import.meta.url);
globalThis.__filename = __u.fileURLToPath(import.meta.url);
globalThis.__dirname = __p.dirname(globalThis.__filename);`,
  },
});
console.log("built e2e/dist/index.mjs");
