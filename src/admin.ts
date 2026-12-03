import { z } from "zod";
import { adminAuthorized, clearSessionCookie, sameOrigin, sessionCookie } from "./admin-auth";
import { config } from "./config";
import { HttpError, XSearchError } from "./errors";
import { accountPool } from "./pool";
import { executeTool } from "./tools";
import { boundedText, tokenMatches } from "./utils";
import { clientKeys } from "./client-keys";

const json = (status: number, error: string) => Response.json({ error }, { status });
const pageSchema = z.coerce.number().int().min(0).max(10000).default(0);

async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") throw new HttpError(415, "需要 application/json 请求体");
  if (Number(request.headers.get("Content-Length")) > 64 * 1024) throw new HttpError(413, "请求体过大");
  try { return JSON.parse(await boundedText(request.body, 64 * 1024)); }
  catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, "JSON 格式不合法"); }
}

export async function handleAdmin(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "/admin" || ["/admin/app.js", "/admin/style.css"].includes(path)) {
    if (!["GET", "HEAD"].includes(request.method)) return json(405, "Method not allowed");
    const assetUrl = new URL(path === "/admin" ? "/admin/index.html" : path, url);
    return env.ASSETS.fetch(new Request(assetUrl, { method: request.method }));
  }
  if (!path.startsWith("/admin/api/")) return json(404, "Not found");
  if (!sameOrigin(request)) return json(403, "管理接口仅允许同源请求");
  if (!env.XSEARCH_ADMIN_PASSWORD?.trim()) return json(503, "独立管理密码未配置，管理接口已禁用");
  try {
    if (path === "/admin/api/login" && request.method === "POST") {
      const { password } = z.object({ password: z.string().min(1).max(4096) }).strict().parse(await readJson(request));
      if (!await tokenMatches(password, env.XSEARCH_ADMIN_PASSWORD)) return json(401, "管理密码无效");
      return Response.json({ ok: true }, { headers: { "Set-Cookie": await sessionCookie(request, env) } });
    }
    if (path === "/admin/api/logout" && request.method === "POST") {
      return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSessionCookie(request) } });
    }
    if (!await adminAuthorized(request, env)) return json(401, "请先登录管理控制台");
    const pool = accountPool(env);
    if (path === "/admin/api/keys/import-legacy" && request.method === "POST") {
      const { token, source } = z.object({ token: z.string().min(1).max(4096), source: z.enum(["local", "original-service"]).default("local") })
        .strict().parse(await readJson(request));
      if (await tokenMatches(token, env.XSEARCH_ADMIN_PASSWORD)) return json(400, "调用密钥不能与管理密码相同");
      return await clientKeys(env).importLegacyClientKey(token, source) ? Response.json({ ok: true }) : json(409, "此来源的旧密钥已迁移过，不会重新导入");
    }
    if (path === "/admin/api/keys") {
      const store = clientKeys(env);
      if (request.method === "GET") return Response.json({ keys: await store.listClientKeys() });
      if (request.method === "POST") {
        const { name } = z.object({ name: z.string().trim().min(1).max(80) }).strict().parse(await readJson(request));
        const created = await store.createClientKey(name);
        return created ? Response.json(created, { status: 201 }) : json(409, "最多保留 100 把调用密钥，请先删除不用的密钥");
      }
      if (request.method === "PATCH") {
        const { id, ...changes } = z.object({ id: z.string().uuid(), name: z.string().trim().min(1).max(80).optional(), enabled: z.boolean().optional() })
          .strict().refine(x => x.name !== undefined || x.enabled !== undefined).parse(await readJson(request));
        return await store.updateClientKey(id, changes) ? Response.json({ ok: true }) : json(404, "调用密钥不存在");
      }
      if (request.method === "DELETE") {
        const { id } = z.object({ id: z.string().uuid() }).strict().parse(await readJson(request));
        return await store.deleteClientKey(id) ? Response.json({ ok: true }) : json(404, "调用密钥不存在");
      }
      return json(405, "Method not allowed");
    }
    if (path === "/admin/api/overview" && request.method === "GET") {
      const cfg = config(env);
      const range = z.enum(["24h", "7d", "30d"]).parse(url.searchParams.get("range") ?? "7d");
      const [stats, analytics, recent] = await Promise.all([
        pool.stats().catch(() => null), pool.analytics(range),
        pool.recentRequests({ page: 0, source: "", outcome: "", tool: "" }),
      ]);
      return Response.json({ stats, analytics, recent: recent.requests.slice(0, 6),
        pool_error: stats ? null : "无法读取账号池，请检查 R2 加密文件及匹配的密钥。",
        server: { name: "xsearch", version: "2.0.0", endpoint: `${url.origin}/mcp`, transport: "Streamable HTTP" },
        config: { model: cfg.model, timeout_seconds: cfg.timeoutMs / 1000, attempt_seconds: cfg.attemptMs / 1000,
          max_attempts: cfg.maxAttempts, hedge: cfg.hedge, idle_seconds: cfg.idleMs / 1000,
          cooldown_base_seconds: cfg.cooldownBaseMs / 1000, cooldown_max_seconds: cfg.cooldownMaxMs / 1000,
          cache_ttl: cfg.cacheTtl, mirrors: cfg.mirrors, url_token: cfg.urlToken, origins: cfg.origins,
          pool_object: env.XSEARCH_POOL_OBJECT, authentication: "Bearer", secrets_configured: Boolean(env.XSEARCH_POOL_KEY) },
        now: Date.now(),
      });
    }
    if (path === "/admin/api/accounts" && request.method === "GET") {
      const options = z.object({ page: pageSchema, status: z.enum(["", "available", "cooling", "busy"]), search: z.string().max(64).regex(/^[a-f0-9]*$/) })
        .parse({ page: url.searchParams.get("page") ?? 0, status: url.searchParams.get("status") ?? "", search: url.searchParams.get("search") ?? "" });
      return Response.json(await pool.listAccounts(options));
    }
    if (path === "/admin/api/accounts/reset-cooldown" && request.method === "POST") {
      const { id } = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(await readJson(request));
      return await pool.resetCooldown(id) ? Response.json({ ok: true }) : json(409, "账号不存在或仍在使用中，未重置租约");
    }
    if (path === "/admin/api/requests" && request.method === "GET") {
      const options = z.object({ page: pageSchema, source: z.enum(["", "MCP", "ADMIN"]), outcome: z.enum(["", "success", "empty", "error", "cancelled"]), tool: z.enum(["", "x_search", "x_user", "x_thread"]) })
        .parse({ page: url.searchParams.get("page") ?? 0, source: url.searchParams.get("source") ?? "", outcome: url.searchParams.get("outcome") ?? "", tool: url.searchParams.get("tool") ?? "" });
      return Response.json(await pool.recentRequests(options));
    }
    if (path === "/admin/api/playground" && request.method === "POST") {
      const body = z.object({ tool: z.enum(["x_search", "x_user", "x_thread"]), arguments: z.record(z.string(), z.unknown()) }).strict().parse(await readJson(request));
      return Response.json(await executeTool(request, env, ctx, body.tool, body.arguments, "ADMIN"));
    }
    return json(404, "管理接口不存在或请求方法不支持");
  } catch (error) {
    if (error instanceof z.ZodError) return json(400, "参数不合法，请检查格式及取值范围");
    if (error instanceof HttpError) return json(error.status, error.message);
    if (error instanceof XSearchError) return json(error.code === "INVALID_INPUT" ? 400 : 502, error.message);
    console.warn(JSON.stringify({ event: "admin_request_failed" }));
    return json(503, "暂时无法读取服务数据，请检查配置或稍后重试");
  }
}
