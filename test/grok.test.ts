import { afterEach, describe, expect, it, vi } from "vitest";
import { grokSearch } from "../src/grok";
import { rawPost } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

function mockUpstream(mode: "search" | "thread" | "error" | "idle" | "waiting", onTurn?: () => void) {
  let closed = false;
  const events: string[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).get("Upgrade")).toBe("websocket");
    const pair = new WebSocketPair();
    const server = pair[1];
    server.accept();
    server.addEventListener("close", () => { closed = true; });
    const emit = (event: unknown, session_id = "session-1") => server.send(JSON.stringify({ session_id, event }));
    server.addEventListener("message", message => {
      const payload = JSON.parse(String(message.data));
      events.push(payload.event.type);
      if (payload.event.type === "session.create") {
        emit({ type: "session.created" });
        emit({ type: "conversation.attached", conversation: { id: "session-1" } });
      } else if (payload.event.type === "response.create") {
        onTurn?.();
        if (mode === "waiting") return;
        if (mode === "error") {
          emit({ type: "response.grok.output", output: { stream_error: { kind: "model_unavailable", details: { reason: "entitlement" } } } });
          return;
        }
        const result = mode === "thread" ? { x_thread: { thread: { root: rawPost(), children: [] } } } : { x_post: { posts: [rawPost()] } };
        emit({ type: "response.chunk", chunk: { tool_result: result } });
        if (mode !== "idle" && mode !== "thread") emit({ type: "response.done" });
      }
    });
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  return { events, get closed() { return closed; } };
}

const account = { id: "test", uid: "test-user", sso: "fake-test-sso" };
const options = () => ({ model: "fast", timeoutMs: 2000, idleMs: 10, signal: new AbortController().signal, useful: (r: { posts: unknown[] }) => r.posts.length > 0 });

describe("Workers outgoing WebSocket", () => {
  it("performs the original handshake and extracts raw results", async () => {
    const upstream = mockUpstream("search");
    const result = await grokSearch(account, "test prompt", options());
    expect(result.posts).toHaveLength(1);
    expect(upstream.events).toEqual(["session.create", "conversation.item.create", "response.create"]);
  });
  it("early-exits after useful data even if answer generation stalls", async () => {
    mockUpstream("idle");
    const result = await grokSearch(account, "test", options());
    expect(result.posts).toHaveLength(1);
    expect(result.earlyStop).toBe("idle");
  });
  it("also early-exits for thread-only tool results", async () => {
    mockUpstream("thread");
    const result = await grokSearch(account, "test", { ...options(), useful: r => r.threadRoot?.post_id === "1990000000000000001" });
    expect(result.threadRoot?.post_id).toBe("1990000000000000001");
  });
  it("classifies entitlement failures without leaking raw upstream events", async () => {
    mockUpstream("error");
    await expect(grokSearch(account, "test", options())).rejects.toMatchObject({ permanent: true, code: "UPSTREAM_EVENT" });
  });
  it("cancels an active upstream connection", async () => {
    let turnSent!: () => void;
    const ready = new Promise<void>(resolve => { turnSent = resolve; });
    const upstream = mockUpstream("waiting", () => turnSent());
    const controller = new AbortController();
    const job = grokSearch(account, "test", { ...options(), signal: controller.signal });
    const assertion = expect(job).rejects.toMatchObject({ code: "CANCELLED" });
    await ready;
    controller.abort();
    await assertion;
    expect(upstream.events).toContain("response.create");
  });
});
