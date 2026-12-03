import worker, { AccountPool } from "../../src/index";
import { accountPool } from "../../src/pool";
export { AccountPool };

// Test-only fixture endpoint; never part of the production entrypoint.
export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === "/__fixture" && request.method === "POST") {
      const data = await request.json<{ blob: string }>();
      await env.ACCOUNTS.put("accounts.enc", data.blob);
      const pool = accountPool(env);
      const accounts = await pool.acquire(2, [], 5000);
      if (accounts[0]) await pool.finish(accounts[0].id, accounts[0].lease, "fail");
      if (accounts[1]) await pool.finish(accounts[1].id, accounts[1].lease, "ok");
      for (let i = 0; i < 6; i++) await pool.recordRequest({ id: crypto.randomUUID(), timestamp: Date.now(),
        tool: i % 2 ? "x_search" : "x_user", source: "MCP", outcome: i === 5 ? "empty" : "success",
        duration_ms: 1400 + i * 100, attempts: 2, count: i === 5 ? 0 : 10, cached: false, code: "" });
      return Response.json({ ok: true });
    }
    return worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
