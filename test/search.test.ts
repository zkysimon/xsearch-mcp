import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { search, thread } from "../src/search";
import { searchSchema } from "../src/schema";
import { accountPool } from "../src/pool";
import { cachedResult } from "../src/cache";
import { rawPost, sealedPool } from "./helpers";

let bindings: Env;
beforeEach(async () => {
  await env.ACCOUNTS.put("accounts.enc", await sealedPool());
  const scope = crypto.randomUUID();
  const namespace = new Proxy(env.ACCOUNT_POOL, {
    get(target, key) {
      if (key === "getByName") return (name: string) => target.getByName(`${scope}:${name}`);
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  bindings = { ...env, ACCOUNT_POOL: namespace, XSEARCH_EARLY_EXIT_IDLE: "0.1", XSEARCH_MAX_ATTEMPTS: "2", XSEARCH_HEDGE: "2", XSEARCH_ENABLE_MIRRORS: "false" };
});
afterEach(() => vi.unstubAllGlobals());

function mockResult(result: unknown) {
  let calls = 0;
  vi.stubGlobal("fetch", async () => {
    calls++;
    const pair = new WebSocketPair();
    const upstream = pair[1];
    upstream.accept();
    const emit = (event: unknown) => upstream.send(JSON.stringify({ session_id: "test-session", event }));
    upstream.addEventListener("message", message => {
      const payload = JSON.parse(String(message.data));
      if (payload.event.type === "session.create") {
        emit({ type: "session.created" });
        emit({ type: "conversation.attached", conversation: { id: "test-session" } });
      } else if (payload.event.type === "response.create") {
        emit({ type: "response.chunk", chunk: { tool_result: result } });
        emit({ type: "response.done" });
      }
    });
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  return () => calls;
}

describe("end-to-end search orchestration", () => {
  it("searches with hedging and releases every account", async () => {
    mockResult({ x_post: { posts: [rawPost()] } });
    const result = await search(bindings, searchSchema.parse({ query: "Workers" }), new AbortController().signal);
    expect(result.count).toBe(1);
    expect(result.attempts).toBe(2);
    expect(result.posts[0]?.text).toBe("Cloudflare Workers 新功能上线");
    expect(result.pool).toEqual({ total: 2, cooling: 0, busy: 0, available: 2 });
  });
  it("never exceeds MAX_ATTEMPTS even if hedge is larger", async () => {
    const count = mockResult({ x_post: { posts: [rawPost()] } });
    const result = await search({ ...bindings, XSEARCH_MAX_ATTEMPTS: "1", XSEARCH_HEDGE: "3" },
      searchSchema.parse({ query: "Workers" }), new AbortController().signal);
    expect(result.attempts).toBe(1);
    expect(count()).toBe(1);
  });
  it("rejects irrelevant results without cooling healthy accounts", async () => {
    mockResult({ x_post: { posts: [rawPost({ text: "unrelated", userhandle: "another", name: "Other" })] } });
    const result = await search(bindings, searchSchema.parse({ query: "Workers" }), new AbortController().signal);
    expect(result.count).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect((await accountPool(bindings).stats()).cooling).toBe(0);
  });
  it("reads exact root and deduplicates replies without generated text", async () => {
    mockResult({ x_thread: { thread: { root: rawPost(), children: [
      { root: rawPost({ post_id: "1990000000000000002" }) },
      { root: rawPost({ post_id: "1990000000000000002" }) },
    ] } } });
    const result = await thread(bindings, "1990000000000000001", 2, new AbortController().signal);
    expect(result.exact_match).toBe(true);
    expect(result.source).toBe("grok");
    expect(result.count).toBe(2);
    expect(result).not.toHaveProperty("model_answer");
  });
  it("does not substitute the wrong root or search results", async () => {
    mockResult({ x_post: { posts: [rawPost()] }, x_thread: { thread: { root: rawPost({ post_id: "1990000000000000002" }) } } });
    const result = await thread(bindings, "1990000000000000001", 2, new AbortController().signal);
    expect(result.count).toBe(0);
    expect(result.exact_match).toBeUndefined();
  });
  it("falls back to the exact mirror and reports the actual source", async () => {
    const id = "1990000000000000001";
    vi.stubGlobal("fetch", async (url: string | URL) => {
      const target = String(url);
      if (target.startsWith("https://api.vxtwitter.com/")) return Response.json({
        id_str: id, text: "exact mirror text", user_screen_name: "test", user_name: "Test", date_epoch: 1700000000,
      });
      return new Response("Unavailable", { status: 403 });
    });
    const result = await thread({ ...bindings, XSEARCH_ENABLE_MIRRORS: "true" }, id, 20, new AbortController().signal);
    expect(result.exact_match).toBe(true);
    expect(result.source).toBe("vxtwitter");
    expect(result.posts[0]?.id).toBe(id);
    expect(result.posts[0]?.text).toBe("exact mirror text");
    expect(result.count).toBe(1);
    expect(result.warnings.join(" ")).toContain("vxtwitter");
  });
  it("loads once when opening the cache fails", async () => {
    const open = vi.fn().mockRejectedValue(new Error("cache unavailable"));
    vi.stubGlobal("caches", { open });
    mockResult({ x_post: { posts: [rawPost()] } });
    const args = searchSchema.parse({ query: "Workers" });
    const ctx = createExecutionContext();
    const load = vi.fn(() => search(bindings, args, new AbortController().signal));
    const result = await cachedResult(new Request("https://example.com/mcp"), bindings, ctx, "x_search", args, load);
    await waitOnExecutionContext(ctx);
    expect(result).toMatchObject({ cached: false, count: 1 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("caches successful responses after auth, but not empty results", async () => {
    mockResult({ x_post: { posts: [rawPost()] } });
    const args = searchSchema.parse({ query: "Workers" });
    const ctx = createExecutionContext();
    const request = new Request("https://example.com/mcp");
    const load = vi.fn(() => search(bindings, args, new AbortController().signal));
    await cachedResult(request, bindings, ctx, "x_search", args, load);
    await waitOnExecutionContext(ctx);
    const secondCtx = createExecutionContext();
    const hit = await cachedResult(request, bindings, secondCtx, "x_search", args, load);
    await waitOnExecutionContext(secondCtx);
    expect(hit.cached).toBe(true);
    expect(hit.attempts).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
    const empty = vi.fn(async () => ({ ...hit, count: 0, posts: [] }));
    for (let i = 0; i < 2; i++) {
      const emptyCtx = createExecutionContext();
      await cachedResult(request, bindings, emptyCtx, "x_search", { different: true }, empty);
      await waitOnExecutionContext(emptyCtx);
    }
    expect(empty).toHaveBeenCalledTimes(2);
  });
});
