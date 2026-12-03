import { config } from "./config";
import { HttpError } from "./errors";
import { handleMcp } from "./mcp";
import { tokenMatches } from "./utils";
import { handleAdmin } from "./admin";
import { verifyClientKey } from "./client-keys";
export { AccountPool } from "./pool";

function json(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin" || path.startsWith("/admin/")) return handleAdmin(request, env, ctx);
  if (path === "/healthz") {
    if (!["GET", "HEAD"].includes(request.method)) return json(405, "Method not allowed");
    return new Response(request.method === "HEAD" ? null : JSON.stringify({ ok: true, server: "xsearch", version: "2.0.0" }), {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
  const cfg = config(env);
  const pathToken = cfg.urlToken && /^\/mcp\/[^/]+$/.test(path);
  if (path !== "/mcp" && !pathToken) return json(404, "Not found");
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin && !cfg.origins.includes(origin)) return json(403, "Origin not allowed");
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version",
      "Access-Control-Max-Age": "600",
    } });
  }
  const header = request.headers.get("Authorization") ?? "";
  let token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? "";
  if (!token && cfg.urlToken) {
    try { token = pathToken ? decodeURIComponent(path.slice(5)) : url.searchParams.get("token") ?? ""; }
    catch { return json(401, "Unauthorized"); }
  }
  // Admin credentials are never valid MCP keys, including during legacy migration.
  if (!token || token.length > 4096 || (env.XSEARCH_ADMIN_PASSWORD && await tokenMatches(token, env.XSEARCH_ADMIN_PASSWORD))
    || !await verifyClientKey(env, token)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" },
    });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Stateless Streamable HTTP: use POST /mcp; standalone SSE and sessions are not supported" }), {
      status: 405, headers: { Allow: "POST, OPTIONS", "Content-Type": "application/json" },
    });
  }
  const length = Number(request.headers.get("Content-Length"));
  if (length > 64 * 1024) return json(413, "Body too large");
  return handleMcp(request, env, ctx);
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const requestId = crypto.randomUUID();
    let response: Response;
    try { response = await route(request, env, ctx); }
    catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      console.error(JSON.stringify({ event: "request_failed", request_id: requestId, status }));
      response = json(status, status === 500 ? "Internal server error" : "Request rejected");
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Request-Id", requestId);
    headers.set("Vary", "Origin");
    const isAdmin = new URL(request.url).pathname === "/admin" || new URL(request.url).pathname.startsWith("/admin/");
    if (isAdmin) {
      headers.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Cross-Origin-Resource-Policy", "same-origin");
      headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    const origin = request.headers.get("Origin");
    if (!isAdmin && origin && (origin === new URL(request.url).origin || config(env).origins.includes(origin))) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Expose-Headers", "X-Request-Id, MCP-Protocol-Version");
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
} satisfies ExportedHandler<Env>;
