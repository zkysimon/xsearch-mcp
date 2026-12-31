import { describe, expect, it } from "vitest";
import { searchSchema, userSchema, parseStatus } from "../src/schema";
import { normalize, relevanceTokens, toPost } from "../src/posts";
import { decryptPool } from "../src/pool-crypto";
import { emptyResult, extractChunk } from "../src/grok";
import { raceUseful } from "../src/race";
import { mirrorPost } from "../src/mirrors";
import { boundedText, tokenMatches } from "../src/utils";
import { rawPost, sealedPool } from "./helpers";

describe("input validation", () => {
  it("keeps days=0 and normalizes handles", () => {
    expect(userSchema.parse({ handle: " @User_1 ", days: 0 }).days).toBe(0);
    expect(searchSchema.parse({ query: "workers", handles: ["@USER", "user"] }).handles).toEqual(["user"]);
  });
  it("rejects coercion, out of range values and injected handles", () => {
    for (const bad of [
      { query: "" }, { query: "ok", days: -1 }, { query: "ok", days: "7" },
      { query: "ok", limit: 41 }, { query: "ok", strict: "false" },
      { query: "ok", handles: ["a OR from:b"] }, { query: "ok", handles: Array(21).fill("a") },
    ]) expect(searchSchema.safeParse(bad).success).toBe(false);
  });
  it("checks exact hosts and preserves string snowflakes", () => {
    const id = "1990000000000000001";
    expect(parseStatus(`https://x.com/test/status/${id}?s=20`)).toEqual({ id, handle: "test" });
    expect(parseStatus(`https://twitter.com/i/web/status/${id}`)).toEqual({ id, handle: "" });
    expect(parseStatus(id).id).toBe(id);
    for (const url of [`https://x.com.evil.test/a/status/${id}`, `https://evil.test/x.com/a/status/${id}`,
      `https://x.com@evil.test/a/status/${id}`, "file:///etc/passwd", "123"]) expect(() => parseStatus(url)).toThrow();
  });
});

describe("normalization", () => {
  it("strict=true never falls back to unrelated posts", () => {
    const input = searchSchema.parse({ query: "unrelated" });
    expect(normalize([rawPost()], input)).toEqual([]);
    expect(normalize([rawPost()], { ...input, strict: false })).toHaveLength(1);
  });
  it("enforces author, date, deduplication and limit locally", () => {
    const input = searchSchema.parse({ query: "Workers", handles: ["cloudflare"], limit: 1 });
    const raw = rawPost();
    const results = normalize([
      rawPost({ post_id: "1990000000000000002", userhandle: "other" }),
      rawPost({ post_id: "1990000000000000003", create_time: "2020-01-01T00:00:00Z" }), raw, raw,
    ], input);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(raw.post_id);
    expect(results[0]?.likes).toBe(12);
  });
  it("days=0 retains historical posts", () => {
    expect(normalize([rawPost({ create_time: "2020-01-01T00:00:00Z" })], searchSchema.parse({ query: "Workers", days: 0 }))).toHaveLength(1);
  });
  it("excludes unknown dates when a time window is required", () => {
    const raw = rawPost({ create_time: "unparseable" });
    expect(normalize([raw], searchSchema.parse({ query: "Workers" }))).toEqual([]);
    expect(normalize([raw], searchSchema.parse({ query: "Workers", days: 0 }))).toHaveLength(1);
  });
  it("supports Chinese keywords and removes advanced search operators", () => {
    expect(relevanceTokens("最近搜索人工智能的讨论 from:someone since:2026-01-01")).toContain("智能");
    expect(relevanceTokens("from:someone since:2026-01-01")).toEqual([]);
    expect(normalize([rawPost({ text: "人工智能发布新进展" })], searchSchema.parse({ query: "人工智能的最近讨论" }))).toHaveLength(1);
  });
  it("does not accept numeric snowflakes or malformed authors", () => {
    expect(toPost(rawPost({ post_id: 1990000000000000001 }))).toBeNull();
    expect(toPost(rawPost({ userhandle: "a/b" }))).toBeNull();
  });
});

describe("upstream parsing", () => {
  it("only extracts structured tool data and nested replies", () => {
    const acc = emptyResult();
    extractChunk({ chunk: { text: { text: "invented post" }, tool_usage_card: { x_search: { args: { query: "Workers" } } },
      tool_result: { x_post: { posts: [rawPost(), rawPost()] }, x_thread: { thread: {
        root: rawPost(), children: [{ root: rawPost({ post_id: "1990000000000000002" }), children: [{ root: rawPost({ post_id: "1990000000000000003" }) }] }],
      } } },
    } }, acc);
    expect(acc.posts).toHaveLength(1);
    expect(acc.queries).toEqual(["Workers"]);
    expect(acc.threadReplies).toHaveLength(2);
    expect(acc).not.toHaveProperty("text");
  });
  it("keeps growing snapshots, not shorter repeats, for search, roots and replies", () => {
    const acc = emptyResult();
    const feed = (body: string) => {
      const root = rawPost({ text: body }), reply = rawPost({ post_id: "1990000000000000002", text: body });
      return extractChunk({ chunk: { tool_result: { x_post: { posts: [root] }, x_thread: { root, children: [{ root: reply }] } } } }, acc);
    };
    expect(feed("abc")).toBe(true);
    expect(feed("abcdef")).toBe(true);
    expect(feed("abc")).toBe(false);
    expect([acc.posts[0]?.text, acc.threadRoot?.text, acc.threadReplies[0]?.text]).toEqual(Array(3).fill("abcdef"));
  });
  it("marks omitted candidates and still updates known IDs in a full collection", () => {
    const acc = emptyResult(), posts = Array.from({ length: 501 }, (_, i) => rawPost({ post_id: String(19900000000 + i) }));
    extractChunk({ chunk: { tool_result: { x_post: { posts } } } }, acc);
    expect(acc.candidateLimit).toBe(true);
    expect(acc.posts).toHaveLength(500);
    extractChunk({ chunk: { tool_result: { x_post: { posts: [{ ...posts[0], text: "updated" }] } } } }, acc);
    expect(acc.posts[0]?.text).toBe("updated");
    const replies = emptyResult();
    extractChunk({ chunk: { tool_result: { x_thread: { children: [{ root: posts[0], children: posts.slice(1).map(root => ({ root })) }] } } } }, replies);
    expect(replies.candidateLimit).toBe(true);
    expect(replies.threadReplies).toHaveLength(500);
  });
  it("verifies mirror IDs exactly and labels fields", () => {
    const id = "1990000000000000001";
    const original = "甲".repeat(29999) + "🚀 结尾";
    const payload = { tweet: { id, text: original, author: { screen_name: "test", name: "Test" }, created_timestamp: 1700000000 } };
    expect(mirrorPost(payload, id, "fxtwitter")?.text).toBe(original);
    expect(mirrorPost(payload, "1990000000000000002", "fxtwitter")).toBeNull();
  });
});

describe("security and cancellation", () => {
  it("decrypts original AES-GCM format and rejects wrong keys", async () => {
    const blob = await sealedPool();
    const accounts = await decryptPool(blob, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).not.toHaveProperty("email");
    await expect(decryptPool(blob, "invalid")).rejects.toThrow("账号池解密或校验失败");
  });
  it("compares tokens safely", async () => {
    expect(await tokenMatches("secret", "secret")).toBe(true);
    expect(await tokenMatches("secre", "secret")).toBe(false);
  });
  it("limits chunked bodies without Content-Length", async () => {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(10)); c.close(); } });
    await expect(boundedText(body, 5)).rejects.toThrow("Body too large");
  });
  it("cancels and settles losing hedges", async () => {
    let cancelled = false;
    const result = await raceUseful([
      async () => "winner",
      signal => new Promise<string>((_, reject) => signal.addEventListener("abort", () => { cancelled = true; reject(new Error("cancelled")); })),
    ], Boolean, new AbortController().signal);
    expect(result.result).toBe("winner");
    expect(cancelled).toBe(true);
  });
  it("does not let a fast empty hedge mask a slower useful result", async () => {
    const result = await raceUseful([async () => "", async () => "useful"], Boolean, new AbortController().signal);
    expect(result.result).toBe("useful");
  });
});
