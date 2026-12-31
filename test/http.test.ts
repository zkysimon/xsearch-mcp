import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { rawPost, sealedPool } from "./helpers";
import { clientKeys } from "../src/client-keys";

const CLIENT_TOKEN = "test-token-not-a-real-secret";
beforeAll(async () => { await clientKeys(env).importLegacyClientKey(CLIENT_TOKEN); });

async function send(body?: unknown, options: { path?: string; method?: string; headers?: Record<string, string>; bindings?: Partial<Env> } = {}) {
  const ctx = createExecutionContext();
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://example.com${options.path ?? "/mcp"}`, {
    method: options.method ?? "POST",
    headers: { Authorization: `Bearer ${CLIENT_TOKEN}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...options.headers },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const response = await worker.fetch(request, { ...env, XSEARCH_ALLOW_URL_TOKEN: "false", ...options.bindings }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

function mockUpstream(results: unknown[], failed = false) {
  vi.stubGlobal("fetch", async () => {
    if (failed) return new Response(null, { status: 503 });
    const pair = new WebSocketPair();
    const upstream = pair[1];
    upstream.accept();
    const emit = (event: unknown) => upstream.send(JSON.stringify({ session_id: "mcp-test", event }));
    upstream.addEventListener("message", message => {
      const data = JSON.parse(String(message.data));
      if (data.event.type === "session.create") {
        emit({ type: "session.created" });
        emit({ type: "conversation.attached", conversation: { id: "mcp-test" } });
      } else if (data.event.type === "response.create") {
        for (const result of results) emit({ type: "response.chunk", chunk: { tool_result: result } });
        emit({ type: "response.done" });
      }
    });
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
}

describe("HTTP and MCP", () => {
  it("serves health without exposing pool secrets or loading upstream", async () => {
    const response = await send(undefined, { method: "GET", path: "/healthz", headers: { Authorization: "" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, server: "xsearch", version: "2.0.0" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("fails closed on missing and invalid access tokens", async () => {
    expect((await send({}, { headers: { Authorization: "" } })).status).toBe(401);
    expect((await send({}, { headers: { Authorization: `Bearer ${env.XSEARCH_ADMIN_PASSWORD}` } })).status).toBe(401);
    expect((await send({}, { path: `/mcp?token=${CLIENT_TOKEN}`, headers: { Authorization: "" } })).status).toBe(401);
  });
  it("allows legacy URL tokens only when explicitly enabled", async () => {
    const response = await send({ jsonrpc: "2.0", id: 1, method: "ping" }, {
      path: `/mcp/${CLIENT_TOKEN}`, headers: { Authorization: "" }, bindings: { XSEARCH_ALLOW_URL_TOKEN: "true" },
    });
    expect(response.status).toBe(200);
  });
  it("validates Origin and supports allowlisted CORS preflight", async () => {
    expect((await send({}, { headers: { Origin: "https://evil.test" } })).status).toBe(403);
    const response = await send(undefined, { method: "OPTIONS", headers: { Origin: "https://client.test" }, bindings: { XSEARCH_ALLOWED_ORIGINS: "https://client.test" } });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://client.test");
  });
  it("negotiates MCP initialization via the official SDK", async () => {
    const response = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" },
    } });
    expect(response.status).toBe(200);
    const body = await response.json<{ result: { protocolVersion: string; serverInfo: { name: string } } }>();
    expect(body.result.protocolVersion).toBe("2025-03-26");
    expect(body.result.serverInfo.name).toBe("xsearch");
    expect(response.headers.has("mcp-session-id")).toBe(false);
  });
  it("lists all three tools without touching accounts", async () => {
    const response = await send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const body = await response.json<{ result: { tools: Array<{ name: string }> } }>();
    expect(body.result.tools.map(t => t.name)).toEqual(["x_search", "x_user", "x_thread"]);
  });
  it.each(["success", "empty", "failure"])("reports MCP tool outcome: %s", async outcome => {
    await env.ACCOUNTS.put("accounts.enc", await sealedPool());
    mockUpstream([{ x_post: { posts: outcome === "empty" ? [] : [rawPost()] } }], outcome === "failure");
    try {
      const response = await send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {
        name: "x_search", arguments: { query: "Workers", handles: ["@Cloudflare"] },
      } }, { bindings: { XSEARCH_CACHE_TTL: "0" } });
      expect(response.status).toBe(200);
      const body = await response.json<{ result: { isError: boolean; structuredContent: { count: number; error_code?: string; handles: string[] }; content: Array<{ type: string; text: string }> } }>();
      expect(body.result.isError).toBe(outcome === "failure");
      expect(!!body.result.structuredContent.error_code).toBe(outcome === "failure");
      const count = outcome === "success" ? 1 : 0;
      expect(body.result.structuredContent.count).toBe(count);
      expect(body.result.structuredContent.handles).toEqual(["cloudflare"]);
      expect(JSON.parse(body.result.content[0]?.text ?? "{}").count).toBe(count);
    } finally { vi.unstubAllGlobals(); }
  });
  it.each(["x_search", "x_user", "x_thread"])("delivers complete long Unicode text in both MCP representations for %s", async name => {
    await env.ACCOUNTS.put("accounts.enc", await sealedPool());
    // The previous 30,000-unit boundary bisected this emoji; the terminal query
    // word also proves strict search now matches text beyond the old cap.
    const original = "中".repeat(29999) + "🚀\n\t尾部 tailfilter \n";
    const root = rawPost({ text: original });
    const reply = rawPost({ post_id: "1990000000000000002", text: "second tailfilter" });
    mockUpstream([{ x_post: { posts: [root, reply] }, x_thread: { root, children: [{ root: reply }] } }]);
    try {
      const args = name === "x_thread" ? { url: root.post_id } : name === "x_user" ? { handle: root.userhandle } : { query: "tailfilter" };
      const res = await send({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name, arguments: args } }, { bindings: { XSEARCH_POOL_OBJECT: "test-" + name, XSEARCH_CACHE_TTL: "0" } });
      const { result } = await res.json<{ result: { isError: boolean; structuredContent: { posts: { id: string; text: string }[] }; content: { text: string }[] } }>();
      expect(res.status).toBe(200);
      expect(result.isError).toBe(false);
      expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
      expect(result.structuredContent.posts.find(p => p.id === root.post_id)?.text).toBe(original);
      expect(result.structuredContent.posts.find(p => p.id === reply.post_id)?.text).toBe(reply.text);
    } finally { vi.unstubAllGlobals(); }
  });
  it("returns a warning rather than silently ignoring candidates beyond the collector bound", async () => {
    await env.ACCOUNTS.put("accounts.enc", await sealedPool());
    mockUpstream([{ x_post: { posts: Array.from({ length: 501 }, (_, i) => rawPost({ post_id: String(19900000000 + i) })) } }]);
    try {
      const res = await send({ jsonrpc: "2.0", id: 13, method: "tools/call", params: {
        name: "x_search", arguments: { query: "Workers", limit: 2 },
      } }, { bindings: { XSEARCH_POOL_OBJECT: "test-bound", XSEARCH_CACHE_TTL: "0" } });
      const { result } = await res.json<{ result: { isError: boolean; structuredContent: { count: number; warnings: string[] } } }>();
      expect(result.isError).toBe(false);
      expect(result.structuredContent.count).toBe(2);
      expect(result.structuredContent.warnings.join(" ")).toContain("未检查全部条目");
    } finally { vi.unstubAllGlobals(); }
  });
  it("fails explicitly on an oversized upstream message instead of exposing a partial post", async () => {
    await env.ACCOUNTS.put("accounts.enc", await sealedPool());
    mockUpstream([{ x_post: { posts: [rawPost({ text: "x".repeat(1_048_576) })] } }]);
    try {
      const res = await send({ jsonrpc: "2.0", id: 14, method: "tools/call", params: {
        name: "x_search", arguments: { query: "test", strict: false },
      } }, { bindings: { XSEARCH_POOL_OBJECT: "test-oversize", XSEARCH_CACHE_TTL: "0", XSEARCH_MAX_ATTEMPTS: "1" } });
      const { result } = await res.json<{ result: { isError: boolean; structuredContent: { error_code?: string; posts: unknown[] } } }>();
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: "UPSTREAM_SIZE", posts: [] });
    } finally { vi.unstubAllGlobals(); }
  });
  it("rejects malformed JSON and oversized chunked bodies", async () => {
    const broken = await send("{");
    expect(broken.status).toBe(400);
    const body = await broken.json<{ error: { code: number } }>();
    expect(body.error.code).toBe(-32700);
    expect((await send("x".repeat(65537))).status).toBe(413);
  });
  it("accepts notifications without response bodies", async () => {
    const response = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });
  it("does not run invalid tool arguments or invalid thread URLs", async () => {
    for (const params of [{ name: "x_search", arguments: { query: "ok", limit: 100 } },
      { name: "x_thread", arguments: { url: "https://evil.test/x.com/a/status/1990000000000000001" } }]) {
      const response = await send({ jsonrpc: "2.0", id: 3, method: "tools/call", params });
      const body = await response.json<{ result: { isError: boolean } }>();
      expect(body.result.isError).toBe(true);
    }
  });
  it("rejects standalone GET SSE rather than keeping empty streams alive", async () => {
    const response = await send(undefined, { method: "GET" });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toContain("POST");
  });
});
