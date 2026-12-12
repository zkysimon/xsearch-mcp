import { sha256 } from "./utils";
import { config } from "./config";
import type { SearchResult } from "./search";

export async function cachedResult(
  request: Request, env: Env, ctx: ExecutionContext,
  name: string, args: unknown, load: () => Promise<SearchResult>,
): Promise<SearchResult> {
  const ttl = config(env).cacheTtl;
  const started = Date.now();
  if (!ttl) return load();
  // Invalidate on credential/pool/model changes; cache URL never contains query or tokens.
  const hash = await sha256(JSON.stringify([
    "v3", name, args, env.XSEARCH_MODEL, env.XSEARCH_POOL_OBJECT, env.XSEARCH_POOL_KEY,
    request.headers.get("Authorization") ?? (new URL(request.url).pathname.startsWith("/admin/") ? "admin-playground" : request.url),
    env.XSEARCH_ENABLE_MIRRORS, ttl,
  ]));
  const cacheKey = new Request(`${new URL(request.url).origin}/__internal_cache/${hash}`);
  let cache: Cache;
  try { cache = await caches.open("xsearch-v2"); }
  catch { return { ...await load(), cached: false }; }
  try {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const stored = await hit.json<{ at: number; value: SearchResult }>();
      if (Date.now() - stored.at < ttl * 1000) {
        return { ...stored.value, cached: true, cache_age_ms: Date.now() - stored.at, attempts: 0, elapsed_ms: Date.now() - started };
      }
    }
  } catch { /* Cache is an optimization, not a prerequisite. */ }
  const value = await load();
  if (value.count > 0) {
    ctx.waitUntil(cache.put(cacheKey, Response.json({ at: Date.now(), value }, {
      headers: { "Cache-Control": `public, max-age=${ttl}` },
    })).catch(() => { console.warn(JSON.stringify({ event: "cache_write_failed" })); }));
  }
  return { ...value, cached: false };
}
