// Isolated in-memory UI test server: no .dev.vars, no real accounts, no external upstream.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCipheriv, randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const wranglerRequire = createRequire(require.resolve("wrangler/package.json"));
const { build } = wranglerRequire("esbuild");
const { Miniflare, convertV4MiniflareOptions } = wranglerRequire("miniflare");
const config = JSON.parse(await readFile(new URL("../../wrangler.jsonc", import.meta.url), "utf8"));
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./worker.ts", import.meta.url))],
  bundle: true, format: "esm", platform: "browser", target: "es2022", write: false,
  external: ["cloudflare:*", "node:*"],
});
const assets = {
  "/admin/index.html": ["text/html; charset=utf-8", "../../public/admin/index.html"],
  "/admin/style.css": ["text/css; charset=utf-8", "../../public/admin/style.css"],
  "/admin/app.js": ["text/javascript; charset=utf-8", "../../public/admin/app.js"],
};
const mf = new Miniflare(convertV4MiniflareOptions({
  name: "xsearch-ui-test", modules: true, script: outputFiles[0].text,
  host: "127.0.0.1", port: 8791, cf: false,
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  bindings: { ...config.vars, XSEARCH_ADMIN_PASSWORD: "ui-admin-password-only", XSEARCH_POOL_KEY: Buffer.alloc(32).toString("base64") },
  durableObjects: { ACCOUNT_POOL: { className: "AccountPool", useSQLite: true } },
  r2Buckets: ["ACCOUNTS"],
  serviceBindings: { ASSETS: async request => {
    const asset = assets[new URL(request.url).pathname];
    if (!asset) return new Response("Not found", { status: 404 });
    return new Response(await readFile(new URL(asset[1], import.meta.url)), { headers: { "Content-Type": asset[0] } });
  } },
  outboundService: () => new Response("External requests disabled in UI tests", { status: 503 }),
}));
await mf.ready;
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", Buffer.alloc(32), iv);
const payload = { version: 1, accounts: Array.from({ length: 8 }, (_, i) => ({ uid: `demo-user-${i}`, sso: `demo-sso-${i}` })) };
const blob = Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]).toString("base64");
await mf.dispatchFetch("http://localhost/__fixture", { method: "POST", body: JSON.stringify({ blob }) });
console.log("Isolated XSearch UI test server: http://127.0.0.1:8791/admin");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await mf.dispose(); process.exit(0); });
