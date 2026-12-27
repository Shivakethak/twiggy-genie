/** Bundles the backend, MCP server and agent into one file. npm packages stay external. */
import { build } from "esbuild";
const common = { bundle: true, platform: "node", target: "node22", format: "esm", sourcemap: true, logLevel: "info",
  plugins: [{ name: "external-packages", setup(b: { onResolve: Function }) {
    b.onResolve({ filter: /^[^./]/ }, (a: { path: string; kind: string }) => (a.kind === "entry-point" || a.path.startsWith("@twiggy/") || /^[A-Za-z]:/.test(a.path) ? undefined : { path: a.path, external: true }));
  } }] } as const;
await build({ ...common, entryPoints: ["backend/src/server.ts"], outfile: "dist/server.js" } as never);
