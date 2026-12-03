import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { sealedPool } from "./helpers";

beforeEach(async () => { await env.ACCOUNTS.put("accounts.enc", await sealedPool()); });

describe("Durable Object account pool", () => {
  it("leases accounts exclusively across concurrent requests", async () => {
    const pool = env.ACCOUNT_POOL.getByName(crypto.randomUUID());
    const [a, b] = await Promise.all([pool.acquire(2, [], 5000), pool.acquire(2, [], 5000)]);
    expect(a.length + b.length).toBe(2);
    const leases = [...a, ...b];
    expect(new Set(leases.map(x => x.id)).size).toBe(2);
    expect(await pool.stats()).toEqual({ total: 2, available: 0, cooling: 0, busy: 2 });
    for (const lease of leases) await pool.finish(lease.id, lease.lease, "cancelled");
    expect((await pool.stats()).available).toBe(2);
  });
  it("persists failure cooldown and ignores stale release tokens", async () => {
    const pool = env.ACCOUNT_POOL.getByName(crypto.randomUUID());
    const [account] = await pool.acquire(1, [], 5000);
    expect(account).toBeDefined();
    if (!account) return;
    await pool.finish(account.id, "stale-lease", "ok");
    expect((await pool.stats()).busy).toBe(1);
    await pool.finish(account.id, account.lease, "fail");
    expect((await pool.stats()).cooling).toBe(1);
    const next = await pool.acquire(2, [], 5000);
    expect(next).toHaveLength(1);
    expect(next[0]?.id).not.toBe(account.id);
  });
  it("does not penalize cancelled hedges and honors exclusions", async () => {
    const pool = env.ACCOUNT_POOL.getByName(crypto.randomUUID());
    const [a] = await pool.acquire(1, [], 5000);
    if (!a) throw new Error("Missing fixture account");
    await pool.finish(a.id, a.lease, "cancelled");
    const [b] = await pool.acquire(1, [a.id], 5000);
    expect(b?.id).not.toBe(a.id);
    expect((await pool.stats()).cooling).toBe(0);
  });
});
