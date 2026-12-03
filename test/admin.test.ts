import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { rawPost, sealedPool } from "./helpers";
import { sessionCookie } from "../src/admin-auth";
import type { RequestMetric } from "../src/metrics";

let bindings: Env;
beforeEach(async () => {
  await env.ACCOUNTS.put("accounts.enc", await sealedPool());
  const scope = crypto.randomUUID();
  const namespace = new Proxy(env.ACCOUNT_POOL, { get(target, key) {
    if (key === "getByName") return (name: string) => target.getByName(`${scope}:${name}`);
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  bindings = { ...env, ACCOUNT_POOL: namespace, XSEARCH_CACHE_TTL: "0" };
});

async function send(path: string, options: { method?: string; body?: unknown; auth?: boolean; cookie?: string; origin?: string; token?: string; extra?: Partial<Env> } = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(`https://example.com${path}`, {
    method: options.method ?? "GET", headers: {
      ...(options.auth ? { Authorization: `Bearer ${env.XSEARCH_ADMIN_PASSWORD}` } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.origin ? { Origin: options.origin } : {}),
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(path === "/mcp" ? { Accept: "application/json, text/event-stream" } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    }, ...(options.body !== undefined ? { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) } : {}),
  }), { ...bindings, ...options.extra }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("admin authentication", () => {
  it("requires auth for every admin data endpoint", async () => {
    for (const path of ["overview", "accounts", "requests", "playground", "keys"]) {
      expect((await send("/admin/api/" + path)).status).toBe(401);
    }
    expect((await send("/admin/api/overview?token=" + env.XSEARCH_ADMIN_PASSWORD)).status).toBe(401);
    expect((await send("/admin/api/overview", { auth: true, extra: { XSEARCH_ADMIN_PASSWORD: "" } })).status).toBe(503);
  });
  it("creates HttpOnly, origin-bound sessions without disclosing access tokens", async () => {
    const response = await send("/admin/api/login", { method: "POST", body: { password: env.XSEARCH_ADMIN_PASSWORD }, origin: "https://example.com" });
    expect(response.status).toBe(200);
    const header = response.headers.get("Set-Cookie") ?? "";
    expect(header).toContain("__Host-xsearch-admin=");
    for (const flag of ["HttpOnly", "SameSite=Strict", "Secure", "Path=/", "Max-Age=28800"]) expect(header).toContain(flag);
    expect(header).not.toContain(env.XSEARCH_ADMIN_PASSWORD);
    const cookie = header.split(";")[0];
    expect((await send("/admin/api/overview", { cookie })).status).toBe(200);
    expect((await send("/admin/api/overview", { cookie: cookie + "x" })).status).toBe(401);
    expect((await send("/admin/api/overview", { cookie, extra: { XSEARCH_ADMIN_PASSWORD: "rotated" } })).status).toBe(401);
    const expiredOrigin = await sessionCookie(new Request("https://another.test/admin"), bindings);
    expect((await send("/admin/api/overview", { cookie: expiredOrigin.split(";")[0] })).status).toBe(401);
    expect((await send("/mcp", { method: "POST", cookie, body: {} })).status).toBe(401);
  });
  it("rejects invalid logins and clears sessions on logout", async () => {
    expect((await send("/admin/api/login", { method: "POST", body: { password: "wrong" } })).status).toBe(401);
    const logout = await send("/admin/api/logout", { method: "POST" });
    expect(logout.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });
  it("rejects cross-origin admin requests even if allowed for MCP", async () => {
    for (const path of ["overview", "login", "logout", "accounts/reset-cooldown"]) {
      const response = await send("/admin/api/" + path, { auth: true, origin: "https://client.test", method: path === "overview" ? "GET" : "POST", extra: { XSEARCH_ALLOWED_ORIGINS: "https://client.test" } });
      expect(response.status).toBe(403);
      expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
    }
  });
  it("serves only public UI shell and fixed assets with restrictive security headers", async () => {
    const assets: Fetcher = {
      fetch: vi.fn(async () => new Response("<html>XSearch</html>", { headers: { "Content-Type": "text/html" } })),
      connect() { throw new Error("Not used by asset tests"); },
    };
    const response = await send("/admin", { extra: { ASSETS: assets } });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await send("/admin/index.html", { extra: { ASSETS: assets } })).status).toBe(404);
    expect((await send("/admin/.dev.vars", { extra: { ASSETS: assets } })).status).toBe(404);
    expect(assets.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("admin data and metrics", () => {
  it("returns safe config, status and account hints but no credentials", async () => {
    const overview = await send("/admin/api/overview?range=7d", { auth: true });
    expect(overview.status).toBe(200);
    const body = await overview.json<{ stats: { total: number }; analytics: { total: number; points: unknown[] }; config: { model: string } }>();
    expect(body.stats.total).toBe(2);
    expect(body.analytics.total).toBe(0);
    expect(body.analytics.points).toHaveLength(7);
    expect(body.config.model).toBe("fast");
    const accounts = await send("/admin/api/accounts", { auth: true });
    const serialized = await accounts.text();
    for (const secret of ["test-sso", "user-a", "example.invalid", "lease\"", env.XSEARCH_ADMIN_PASSWORD, env.XSEARCH_POOL_KEY]) expect(serialized).not.toContain(secret);
    const parsed = JSON.parse(serialized);
    expect(parsed.accounts[0].id).toMatch(/^[a-f0-9]{64}$/);
  });
  it("keeps config accessible when encrypted account data is unavailable", async () => {
    const response = await send("/admin/api/overview", { auth: true, extra: { XSEARCH_POOL_KEY: "invalid" } });
    // The DO keeps its configured Env; a missing object exercises its own load error.
    expect(response.status).toBe(200);
    await env.ACCOUNTS.delete("accounts.enc");
    const scoped = env.ACCOUNT_POOL.getByName(crypto.randomUUID());
    const replacement = new Proxy(env.ACCOUNT_POOL, { get(target, key) { if (key === "getByName") return () => scoped; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } });
    const broken = await send("/admin/api/overview", { auth: true, extra: { ACCOUNT_POOL: replacement } });
    const body = await broken.json<{ stats: unknown; pool_error: string }>();
    expect(body.stats).toBeNull();
    expect(body.pool_error).toContain("无法读取账号池");
  });
  it("validates filters, request bodies and bounded payloads", async () => {
    for (const path of ["overview?range=bad", "accounts?page=-1", "accounts?search=not-a-hash", "requests?source=REST", "requests?outcome=failed"]) {
      expect((await send("/admin/api/" + path, { auth: true })).status).toBe(400);
    }
    expect((await send("/admin/api/login", { method: "POST", body: "{" })).status).toBe(400);
    expect((await send("/admin/api/login", { method: "POST", body: "x".repeat(65537) })).status).toBe(413);
    expect((await send("/admin/api/playground", { method: "POST", auth: true, body: { tool: "x_search", arguments: { query: "ok", limit: 100 } } })).status).toBe(400);
  });
  it("records only allowlisted metadata and excludes protocol handshakes", async () => {
    const pool = bindings.ACCOUNT_POOL.getByName("pool:accounts.enc");
    const metric: RequestMetric = { id: crypto.randomUUID(), timestamp: Date.now(), source: "ADMIN", tool: "x_search", outcome: "success", duration_ms: 180, attempts: 2, count: 4, cached: false, code: "" };
    await pool.recordRequest(metric);
    await pool.recordRequest(metric); // deduplicated
    await pool.recordRequest({ ...metric, id: crypto.randomUUID(), outcome: "empty", count: 0, cached: true, code: "sensitive text not a code" });
    const response = await send("/admin/api/overview?range=24h", { auth: true });
    const body = await response.json<{ analytics: { total: number; today: { total: number; success: number; empty: number; cached: number; attempts: number }; points: unknown[] } }>();
    expect(body.analytics.total).toBe(2);
    expect(body.analytics.today).toMatchObject({ total: 2, success: 1, empty: 1, cached: 1, attempts: 4 });
    expect(body.analytics.points).toHaveLength(24);
    const logs = await send("/admin/api/requests?outcome=empty", { auth: true });
    const rows = await logs.json<{ requests: Array<{ code: string }>; total: number }>();
    expect(rows.total).toBe(1);
    expect(rows.requests[0]?.code).toBe("");
  });
  it("resets cooldowns explicitly but does not release active leases", async () => {
    const pool = bindings.ACCOUNT_POOL.getByName("pool:accounts.enc");
    const [account] = await pool.acquire(1, [], 5000);
    if (!account) throw new Error("Missing fixture");
    const reset = () => send("/admin/api/accounts/reset-cooldown", { method: "POST", auth: true, body: { id: account.id } });
    expect((await reset()).status).toBe(409);
    await pool.finish(account.id, account.lease, "fail");
    expect((await pool.stats()).cooling).toBe(1);
    expect((await reset()).status).toBe(200);
    expect((await pool.stats()).cooling).toBe(0);
  });
  it("runs Playground through the real search path and records one metadata-only call", async () => {
    vi.stubGlobal("fetch", async () => {
      const pair = new WebSocketPair();
      const upstream = pair[1]; upstream.accept();
      const emit = (event: unknown) => upstream.send(JSON.stringify({ session_id: "admin-test", event }));
      upstream.addEventListener("message", message => {
        const data = JSON.parse(String(message.data));
        if (data.event.type === "session.create") { emit({ type: "session.created" }); emit({ type: "conversation.attached", conversation: { id: "admin-test" } }); }
        if (data.event.type === "response.create") { emit({ type: "response.chunk", chunk: { tool_result: { x_post: { posts: [rawPost()] } } } }); emit({ type: "response.done" }); }
      });
      return new Response(null, { status: 101, webSocket: pair[0] });
    });
    try {
      const response = await send("/admin/api/playground", { method: "POST", auth: true, body: { tool: "x_search", arguments: { query: "Workers private query", strict: false } } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ count: 1 });
      const logs = await send("/admin/api/requests", { auth: true });
      const serialized = await logs.text();
      expect(serialized).not.toContain("private query");
      expect(JSON.parse(serialized).requests[0]).toMatchObject({ source: "ADMIN", tool: "x_search", outcome: "success", count: 1 });
    } finally { vi.unstubAllGlobals(); }
  });
  it("classifies upstream failures separately from empty search results", async () => {
    vi.stubGlobal("fetch", async () => new Response("Blocked upstream", { status: 403 }));
    try {
      const result = await send("/admin/api/playground", { method: "POST", auth: true,
        body: { tool: "x_search", arguments: { query: "Workers" } } });
      expect(await result.json()).toMatchObject({ count: 0, error_code: "UPSTREAM_HANDSHAKE" });
      const logs = await send("/admin/api/requests?outcome=error", { auth: true });
      const body = await logs.json<{ total: number; requests: Array<{ code: string; attempts: number }> }>();
      expect(body.total).toBe(1);
      expect(body.requests[0]).toMatchObject({ code: "UPSTREAM_HANDSHAKE", attempts: 2 });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("separate admin password and client keys", () => {
  async function create(name = "Desktop") {
    const response = await send("/admin/api/keys", { method: "POST", auth: true, body: { name } });
    expect(response.status).toBe(201);
    return response.json<{ token: string; key: { id: string; name: string; hint: string } }>();
  }
  const mcp = (token: string) => send("/mcp", { method: "POST", token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  it("creates one-time keys; admin password cannot call MCP and client keys cannot administer", async () => {
    const created = await create();
    expect(created.token).toMatch(/^xsk_[a-f0-9]{64}$/);
    expect(created.key.name).toBe("Desktop");
    const list = await send("/admin/api/keys", { auth: true });
    const serialized = await list.text();
    expect(serialized).not.toContain(created.token);
    expect(serialized).not.toContain("digest");
    expect((await mcp(created.token)).status).toBe(200);
    expect((await mcp(env.XSEARCH_ADMIN_PASSWORD)).status).toBe(401);
    expect((await send("/admin/api/login", { method: "POST", body: { password: created.token } })).status).toBe(401);
    expect((await send("/admin/api/keys", { token: created.token })).status).toBe(401);
    expect((await send("/admin/api/overview", { token: created.token })).status).toBe(401);
    const pool = bindings.ACCOUNT_POOL.getByName("client-keys:v1");
    const keys = await pool.listClientKeys();
    expect(keys[0]).toMatchObject({ requests: 1, enabled: 1 });
    expect(keys[0]?.last_used).toBeGreaterThan(0);
  });
  it("renames, disables, enables and deletes keys without an authentication fallback", async () => {
    const { token, key } = await create();
    const update = (body: unknown) => send("/admin/api/keys", { method: "PATCH", auth: true, body });
    expect((await update({ id: key.id, name: "Laptop", enabled: false })).status).toBe(200);
    expect((await mcp(token)).status).toBe(401);
    expect((await update({ id: key.id, enabled: true })).status).toBe(200);
    expect((await mcp(token)).status).toBe(200);
    expect((await send("/admin/api/keys", { method: "DELETE", auth: true, body: { id: key.id } })).status).toBe(200);
    expect((await mcp(token)).status).toBe(401);
    expect(await (await send("/admin/api/keys", { auth: true })).json()).toEqual({ keys: [] });
  });
  it("imports the original key once and never resurrects it after deletion", async () => {
    const token = "old-client-key-not-an-admin-password";
    const migrate = () => send("/admin/api/keys/import-legacy", { method: "POST", auth: true, body: { token } });
    expect((await mcp(token)).status).toBe(401);
    expect((await migrate()).status).toBe(200);
    expect((await mcp(token)).status).toBe(200);
    expect((await send("/admin/api/login", { method: "POST", body: { password: token } })).status).toBe(401);
    const store = bindings.ACCOUNT_POOL.getByName("client-keys:v1");
    const keys = await store.listClientKeys();
    const id = keys[0]?.id;
    expect((await send("/admin/api/keys", { method: "DELETE", auth: true, body: { id } })).status).toBe(200);
    expect((await migrate()).status).toBe(409);
    expect((await mcp(token)).status).toBe(401);
    expect((await send("/admin/api/keys/import-legacy", { method: "POST", auth: true, body: { token: env.XSEARCH_ADMIN_PASSWORD } })).status).toBe(400);
  });
  it("rejects invalid key management bodies and never issues client-selected secrets", async () => {
    for (const body of [{ name: "" }, { name: "a".repeat(81) }, { name: "test", token: "chosen-token" }]) {
      expect((await send("/admin/api/keys", { method: "POST", auth: true, body })).status).toBe(400);
    }
    expect((await send("/admin/api/keys", { method: "PATCH", auth: true, body: { id: crypto.randomUUID() } })).status).toBe(400);
    expect((await send("/admin/api/keys", { method: "DELETE", auth: true, body: { id: "bad" } })).status).toBe(400);
  });
  it("imports the original service key separately and preserves URL-mode revocation", async () => {
    const original = "fixture-original-service-token";
    const store = bindings.ACCOUNT_POOL.getByName("client-keys:v1");
    await store.importLegacyClientKey("fixture-locally-generated-token");
    const migrate = () => send("/admin/api/keys/import-legacy", { method: "POST", auth: true,
      body: { token: original, source: "original-service" } });
    expect((await migrate()).status).toBe(200);
    expect((await mcp(original)).status).toBe(200);
    const pathCall = () => send("/mcp/" + original, { method: "POST",
      body: { jsonrpc: "2.0", id: 2, method: "ping" }, extra: { XSEARCH_ALLOW_URL_TOKEN: "true" } });
    // Supply the transport Accept header using a dedicated request below.
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>("https://example.com/mcp/" + original, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    }), { ...bindings, XSEARCH_ALLOW_URL_TOKEN: "true" }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    const keys = await store.listClientKeys();
    const key = keys.find(item => item.name === "原服务调用密钥");
    expect(key).toBeDefined();
    if (!key) throw new Error("Missing original key fixture");
    await store.deleteClientKey(key.id);
    expect((await pathCall()).status).toBe(401);
    expect((await migrate()).status).toBe(409);
    expect((await mcp(original)).status).toBe(401);
    expect((await mcp("fixture-locally-generated-token")).status).toBe(200);
  });
});
