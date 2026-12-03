import type { Account } from "./pool-crypto";
import { XSearchError } from "./errors";
import { record, text } from "./utils";

export interface GrokResult {
  queries: string[];
  posts: Record<string, unknown>[];
  threadRoot: Record<string, unknown> | null;
  threadReplies: Record<string, unknown>[];
}

export function emptyResult(): GrokResult {
  return { queries: [], posts: [], threadRoot: null, threadReplies: [] };
}

/** Only tool_result is trusted. Generated assistant text is deliberately ignored. */
export function extractChunk(event: Record<string, unknown>, acc: GrokResult): void {
  const chunk = record(event.chunk);
  const card = record(chunk.tool_usage_card);
  for (const kind of ["x_search", "x_thread_fetch", "x_thread"]) {
    const query = text(record(record(card[kind]).args).query).slice(0, 2000);
    if (query && !acc.queries.includes(query) && acc.queries.length < 40) acc.queries.push(query);
  }
  const result = record(chunk.tool_result);
  const posts = record(result.x_post).posts;
  if (Array.isArray(posts)) {
    const byId = new Map(acc.posts.map(p => [text(p.post_id), p]));
    for (const raw of posts.slice(0, 500)) {
      const post = record(raw);
      const id = text(post.post_id);
      if (id && byId.size < 500) byId.set(id, post);
    }
    acc.posts = [...byId.values()];
  }
  const thread = record(result.x_thread);
  const body = record(thread.thread ?? thread);
  const root = record(body.root);
  if (text(root.post_id)) acc.threadRoot = root;
  // Handle nested reply trees without recursion/unbounded accumulation.
  const queue = Array.isArray(body.children) ? body.children.slice(0, 500) : [];
  const byId = new Map(acc.threadReplies.map(p => [text(p.post_id), p]));
  for (let i = 0; i < queue.length && i < 500; i++) {
    const child = record(queue[i]);
    const node = record(child.root);
    if (text(node.post_id) && byId.size < 500) byId.set(text(node.post_id), node);
    if (Array.isArray(child.children)) queue.push(...child.children.slice(0, Math.max(0, 500 - queue.length)));
  }
  acc.threadReplies = [...byId.values()];
}

function sessionPayload(model: string) {
  return { event: {
    type: "session.create", event_id: `evt_init_${crypto.randomUUID()}`,
    session: { model, x_grok: {
      protocol_capabilities: ["conversation_attached", "custom_methods_v1"],
      use_chunk: true, enable_side_by_side: true, force_side_by_side: false,
      enable_image_generation: false, image_generation_count: 0,
      disable_text_follow_ups: true, disable_artifact: true, force_concise: true,
      keep_context: false, is_temporary: true, disable_memory: true,
    } },
  } };
}

function sendTurn(ws: WebSocket, sessionId: string, prompt: string): void {
  ws.send(JSON.stringify({ session_id: sessionId, event: {
    type: "conversation.item.create", event_id: `evt_msg_${crypto.randomUUID()}`,
    item: { type: "message", role: "user", x_grok: {
      client_message_id: crypto.randomUUID(), input_chunks: [{ text: { text: prompt } }],
    } },
  } }));
  ws.send(JSON.stringify({ session_id: sessionId,
    event: { type: "response.create", event_id: `evt_resp_${crypto.randomUUID()}` },
  }));
}

export interface GrokOptions {
  model: string;
  timeoutMs: number;
  idleMs: number;
  signal: AbortSignal;
  useful: (result: GrokResult) => boolean;
}

export async function grokSearch(account: Account, prompt: string, options: GrokOptions): Promise<GrokResult> {
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), options.timeoutMs);
  const signal = AbortSignal.any([options.signal, deadline.signal]);
  let ws: WebSocket | null = null;
  try {
    signal.throwIfAborted();
    const url = new URL("https://grok.com/ws/mgw/");
    url.searchParams.set("uid", account.uid);
    const response = await fetch(url, {
      headers: {
        Upgrade: "websocket", Origin: "https://grok.com",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
        Cookie: `sso=${account.sso}; sso-rw=${account.sso}; x-userid=${account.uid}`,
      },
      redirect: "manual", signal,
    });
    ws = response.webSocket;
    if (response.status !== 101 || !ws) {
      await response.body?.cancel();
      throw new XSearchError(`上游 WebSocket 握手失败（HTTP ${response.status}）`, "UPSTREAM_HANDSHAKE", response.status === 401);
    }
    const socket = ws;
    socket.binaryType = "arraybuffer";
    return await new Promise<GrokResult>((resolve, reject) => {
      const acc = emptyResult();
      let settled = false;
      let created = false;
      let attached = false;
      let sent = false;
      let sessionId = "";
      let totalBytes = 0;
      let idle: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (idle !== undefined) clearTimeout(idle);
        signal.removeEventListener("abort", onAbort);
        socket.removeEventListener("message", onMessage);
        socket.removeEventListener("close", onClose);
        socket.removeEventListener("error", onError);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error); else resolve(acc);
      };
      const onAbort = () => {
        if (options.signal.aborted) finish(new XSearchError("请求已取消", "CANCELLED"));
        else if (options.useful(acc)) finish();
        else finish(new XSearchError("上游连接或读取超时", "UPSTREAM_TIMEOUT"));
      };
      const onClose = () => {
        if (options.useful(acc)) finish();
        else finish(new XSearchError("上游连接提前关闭", "UPSTREAM_CLOSED"));
      };
      const onError = () => finish(new XSearchError("上游 WebSocket 连接异常", "UPSTREAM_SOCKET"));
      const onMessage = (message: MessageEvent) => {
        try {
          const data: unknown = message.data;
          const size = typeof data === "string" ? data.length * 2 : data instanceof ArrayBuffer ? data.byteLength : Infinity;
          totalBytes += size;
          if (size > 2 * 1024 * 1024 || totalBytes > 8 * 1024 * 1024) {
            finish(new XSearchError("上游响应超出大小限制", "UPSTREAM_SIZE"));
            return;
          }
          const raw = typeof data === "string" ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : "";
          const envelope = record(JSON.parse(raw));
          const event = record(envelope.event);
          const type = text(event.type);
          if (type === "session.created") {
            created = true;
            sessionId = text(envelope.session_id) || sessionId;
          } else if (type === "conversation.attached") {
            attached = true;
            sessionId = text(record(event.conversation).id) || text(envelope.session_id) || sessionId;
          } else if (type === "error" || type === "response.grok.output") {
            const error = type === "error" ? record(event.error ?? event) : record(record(event.output).stream_error);
            if (Object.keys(error).length) {
              const kind = text(error.kind) || text(error.code);
              const permanent = ["model_unavailable", "entitlement", "unauthorized"].includes(kind)
                || record(error.details).reason === "entitlement";
              finish(new XSearchError("上游返回错误事件", "UPSTREAM_EVENT", permanent));
              return;
            }
          } else if (type === "response.chunk") {
            const before = acc.posts.length + acc.threadReplies.length + (acc.threadRoot ? 1 : 0);
            extractChunk(event, acc);
            const after = acc.posts.length + acc.threadReplies.length + (acc.threadRoot ? 1 : 0);
            if (after > before && options.useful(acc)) {
              if (idle !== undefined) clearTimeout(idle);
              idle = setTimeout(() => finish(), options.idleMs);
            }
          }
          if (created && attached && !sent) {
            if (!sessionId) throw new Error();
            sent = true;
            sendTurn(socket, sessionId, prompt);
          }
          if (type === "response.done") finish();
        } catch {
          finish(new XSearchError("上游 WebSocket 数据格式异常", "UPSTREAM_PROTOCOL"));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", onError);
      try {
        socket.accept();
        if (signal.aborted) { onAbort(); return; }
        socket.send(JSON.stringify(sessionPayload(options.model)));
      }
      catch { finish(new XSearchError("发送上游请求失败", "UPSTREAM_SOCKET")); }
    });
  } catch (error) {
    if (error instanceof XSearchError) throw error;
    if (options.signal.aborted) throw new XSearchError("请求已取消", "CANCELLED");
    if (deadline.signal.aborted) throw new XSearchError("上游连接或读取超时", "UPSTREAM_TIMEOUT");
    throw new XSearchError("无法连接上游 WebSocket", "UPSTREAM_SOCKET");
  } finally {
    clearTimeout(timeout);
    try { if (ws && ws.readyState < WebSocket.CLOSING) ws.close(1000, "done"); }
    catch { /* Cleanup must not replace the actual upstream result or error. */ }
  }
}
