import { DurableObject } from "cloudflare:workers";
import { config } from "./config";
import { XSearchError } from "./errors";
import { decryptPool, MAX_POOL_BYTES, type Account } from "./pool-crypto";
import { DAY, HOUR, TIMEZONE, metricCodes, type MetricRow, type RequestMetric } from "./metrics";
import { keyInfo, type ClientKeyRow } from "./client-keys";
import { sha256 } from "./utils";

export interface Lease extends Account { lease: string }
export interface PoolStats { total: number; available: number; cooling: number; busy: number }
type StateRow = { id: string; failures: number; cooldown: number; lease: string; lease_until: number; last_used: number };
export type Outcome = "ok" | "fail" | "permanent" | "cancelled";

/** One coordinator per encrypted pool, not per request. Upstream work stays in the Worker. */
export class AccountPool extends DurableObject<Env> {
  private accounts: Account[] = [];
  private loadedAt = 0;
  private etag?: string;
  private loading?: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0,
      cooldown REAL NOT NULL DEFAULT 0, lease TEXT NOT NULL DEFAULT '',
      lease_until REAL NOT NULL DEFAULT 0, last_used REAL NOT NULL DEFAULT 0
    )`);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, timestamp REAL NOT NULL, source TEXT NOT NULL, tool TEXT NOT NULL,
        outcome TEXT NOT NULL, duration_ms INTEGER NOT NULL, attempts INTEGER NOT NULL,
        count INTEGER NOT NULL, cached INTEGER NOT NULL, code TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS requests_time ON requests(timestamp DESC, id DESC);
      CREATE TABLE IF NOT EXISTS hourly (
        timestamp REAL PRIMARY KEY, total INTEGER NOT NULL DEFAULT 0,
        success INTEGER NOT NULL DEFAULT 0, empty INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
        posts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS counters (id INTEGER PRIMARY KEY CHECK(id=1), total INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO counters(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS client_keys (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        hint TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL,
        last_used REAL, requests INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS auth_metadata (id TEXT PRIMARY KEY);
    `);
  }

  private async load(): Promise<void> {
    if (this.accounts.length && Date.now() - this.loadedAt < 60_000) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const object = await this.env.ACCOUNTS.get(this.env.XSEARCH_POOL_OBJECT,
        this.etag ? { onlyIf: { etagDoesNotMatch: this.etag } } : undefined);
      if (!object) throw new XSearchError("R2 中缺少加密账号池文件", "POOL_CONFIG");
      if (!("body" in object)) {
        this.loadedAt = Date.now();
        return;
      }
      if (object.size > MAX_POOL_BYTES) {
        await object.body.cancel();
        throw new XSearchError("账号池文件过大", "POOL_CONFIG");
      }
      const accounts = await decryptPool(await object.text(), this.env.XSEARCH_POOL_KEY);
      this.ctx.storage.transactionSync(() => {
        const valid = new Set(accounts.map(a => a.id));
        const existing = new Set<string>();
        for (const row of this.ctx.storage.sql.exec<{ id: string }>("SELECT id FROM accounts").toArray()) {
          if (!valid.has(row.id)) this.ctx.storage.sql.exec("DELETE FROM accounts WHERE id = ?", row.id);
          else existing.add(row.id);
        }
        for (const account of accounts) {
          if (!existing.has(account.id)) this.ctx.storage.sql.exec("INSERT INTO accounts (id) VALUES (?)", account.id);
        }
      });
      this.accounts = accounts;
      this.etag = object.etag;
      this.loadedAt = Date.now();
    })();
    try { await this.loading; } finally { this.loading = undefined; }
  }

  async acquire(count: number, exclude: string[], leaseMs: number): Promise<Lease[]> {
    await this.load();
    const excluded = new Set(exclude);
    const lookup = new Map(this.accounts.map(a => [a.id, a]));
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      const rows = this.ctx.storage.sql.exec<StateRow>(
        "SELECT * FROM accounts WHERE cooldown <= ? AND lease_until <= ? ORDER BY last_used, id", now, now,
      ).toArray();
      const leases: Lease[] = [];
      for (const row of rows) {
        const account = lookup.get(row.id);
        if (!account || excluded.has(row.id)) continue;
        const lease = crypto.randomUUID();
        this.ctx.storage.sql.exec("UPDATE accounts SET lease = ?, lease_until = ?, last_used = ? WHERE id = ?",
          lease, now + Math.min(65_000, Math.max(1000, leaseMs)), now, row.id);
        leases.push({ ...account, lease });
        if (leases.length >= Math.max(1, Math.min(3, count))) break;
      }
      return leases;
    });
  }

  finish(id: string, lease: string, outcome: Outcome): void {
    const row = this.ctx.storage.sql.exec<StateRow>("SELECT * FROM accounts WHERE id = ? AND lease = ?", id, lease).toArray()[0];
    if (!row) return; // Late/cancelled calls cannot release a newer lease.
    const cfg = config(this.env);
    const failures = outcome === "ok" ? 0 : row.failures + (outcome === "cancelled" ? 0 : 1);
    const cooldown = outcome === "ok" ? 0 : outcome === "cancelled" ? row.cooldown : Date.now() +
      Math.min(cfg.cooldownMaxMs, outcome === "permanent" ? cfg.cooldownMaxMs : cfg.cooldownBaseMs * 2 ** Math.min(failures - 1, 20));
    this.ctx.storage.sql.exec("UPDATE accounts SET failures = ?, cooldown = ?, lease = '', lease_until = 0 WHERE id = ?",
      failures, cooldown, id);
  }

  async stats(): Promise<PoolStats> {
    await this.load();
    const now = Date.now();
    const rows = this.ctx.storage.sql.exec<StateRow>("SELECT * FROM accounts").toArray();
    const cooling = rows.filter(r => r.cooldown > now).length;
    const busy = rows.filter(r => r.cooldown <= now && r.lease_until > now).length;
    return { total: rows.length, available: rows.length - cooling - busy, cooling, busy };
  }

  async listAccounts(options: { page: number; status: string; search: string }) {
    await this.load();
    const now = Date.now();
    const rows = this.ctx.storage.sql.exec<StateRow>("SELECT * FROM accounts ORDER BY id").toArray();
    const accounts = rows.map(row => ({
      id: row.id,
      status: row.cooldown > now ? "cooling" : row.lease_until > now ? "busy" : "available",
      failures: row.failures, cooldown_until: row.cooldown > now ? row.cooldown : null,
      lease_until: row.lease_until > now ? row.lease_until : null, last_used: row.last_used || null,
    })).filter(row => (!options.status || row.status === options.status) && row.id.includes(options.search));
    const page = Math.max(0, Math.min(Math.max(0, Math.ceil(accounts.length / 50) - 1), options.page));
    return { accounts: accounts.slice(page * 50, (page + 1) * 50), total: accounts.length, page, page_size: 50 };
  }

  async resetCooldown(id: string): Promise<boolean> {
    await this.load();
    // Do not clear an active lease: that could allow the same account to be used concurrently.
    return this.ctx.storage.sql.exec("UPDATE accounts SET failures = 0, cooldown = 0 WHERE id = ? AND lease_until <= ?",
      id, Date.now()).rowsWritten > 0;
  }

  recordRequest(input: RequestMetric): void {
    if (!["x_search", "x_user", "x_thread"].includes(input.tool) || !["MCP", "ADMIN"].includes(input.source)
      || !["success", "empty", "error", "cancelled"].includes(input.outcome) || !/^[a-f0-9-]{36}$/.test(input.id)) return;
    const now = Date.now();
    const duration = Math.max(0, Math.min(300_000, Math.trunc(input.duration_ms) || 0));
    const attempts = Math.max(0, Math.min(8, Math.trunc(input.attempts) || 0));
    const count = Math.max(0, Math.min(40, Math.trunc(input.count) || 0));
    const code = metricCodes.has(input.code) ? input.code : "";
    const hour = Math.floor(now / HOUR) * HOUR;
    this.ctx.storage.transactionSync(() => {
      const inserted = this.ctx.storage.sql.exec("INSERT OR IGNORE INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        input.id, now, input.source, input.tool, input.outcome, duration, attempts, count, input.cached ? 1 : 0, code).rowsWritten;
      if (!inserted) return;
      this.ctx.storage.sql.exec(`INSERT INTO hourly(timestamp,total,success,empty,errors,cached,duration_ms,attempts,posts)
        VALUES(?,1,?,?,?,?,?,?,?) ON CONFLICT(timestamp) DO UPDATE SET
        total=total+1,success=success+excluded.success,empty=empty+excluded.empty,errors=errors+excluded.errors,
        cached=cached+excluded.cached,duration_ms=duration_ms+excluded.duration_ms,attempts=attempts+excluded.attempts,posts=posts+excluded.posts`,
      hour, input.outcome === "success" ? 1 : 0, input.outcome === "empty" ? 1 : 0,
      ["error", "cancelled"].includes(input.outcome) ? 1 : 0, input.cached ? 1 : 0, duration, attempts, count);
      this.ctx.storage.sql.exec("UPDATE counters SET total=total+1 WHERE id=1");
      this.ctx.storage.sql.exec("DELETE FROM requests WHERE timestamp < ?", now - 7 * DAY);
      // rowid increases with each insert. Avoid scanning 5,000 retained rows on
      // every call just to enforce the cap; both pruning predicates are indexed.
      this.ctx.storage.sql.exec("DELETE FROM requests WHERE rowid <= (SELECT MAX(rowid) FROM requests) - 5000");
      this.ctx.storage.sql.exec("DELETE FROM hourly WHERE timestamp < ?", now - 31 * DAY);
    });
  }

  analytics(range: "24h" | "7d" | "30d") {
    const now = Date.now();
    const today = Math.floor((now + TIMEZONE) / DAY) * DAY - TIMEZONE;
    const step = range === "24h" ? HOUR : DAY;
    const length = range === "24h" ? 24 : range === "7d" ? 7 : 30;
    const end = step === HOUR ? Math.floor(now / HOUR) * HOUR : today;
    const start = end - (length - 1) * step;
    type HourRow = { timestamp: number; total: number; success: number; empty: number; errors: number; cached: number; duration_ms: number; attempts: number; posts: number };
    const rows = this.ctx.storage.sql.exec<HourRow>("SELECT * FROM hourly WHERE timestamp >= ? ORDER BY timestamp", Math.min(start, today)).toArray();
    const zero = () => ({ total: 0, success: 0, empty: 0, errors: 0, cached: 0, duration_ms: 0, attempts: 0, posts: 0 });
    const daily = zero();
    const totals = zero();
    const points = Array.from({ length }, (_, i) => ({ timestamp: start + i * step, ...zero() }));
    const keys = Object.keys(daily) as Array<keyof typeof daily>;
    for (const row of rows) {
      if (row.timestamp >= today) for (const key of keys) daily[key] += row[key];
      const point = points[Math.floor((row.timestamp - start) / step)];
      if (point) for (const key of keys) { point[key] += row[key]; totals[key] += row[key]; }
    }
    return { range, timezone: "Asia/Shanghai", points, totals, today: daily,
      total: this.ctx.storage.sql.exec<{ total: number }>("SELECT total FROM counters WHERE id=1").one().total };
  }

  recentRequests(options: { page: number; source: string; outcome: string; tool: string }) {
    const conditions = ["timestamp >= ?"];
    const values: (string | number)[] = [Date.now() - 7 * DAY];
    for (const field of ["source", "outcome", "tool"] as const) {
      if (options[field]) { conditions.push(`${field} = ?`); values.push(options[field]); }
    }
    const where = conditions.join(" AND ");
    const total = this.ctx.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) n FROM requests WHERE ${where}`, ...values).one().n;
    const page = Math.max(0, Math.min(Math.max(0, Math.ceil(total / 25) - 1), options.page));
    const requests = this.ctx.storage.sql.exec<MetricRow>(`SELECT * FROM requests WHERE ${where} ORDER BY timestamp DESC,id DESC LIMIT 25 OFFSET ?`,
      ...values, page * 25).toArray();
    return { requests, total, page, page_size: 25 };
  }

  async importLegacyClientKey(token: string, source: "local" | "original-service" = "local"): Promise<boolean> {
    if (!token || token.length > 4096) return false;
    const marker = source === "original-service" ? "original-service-v1" : "legacy-v1";
    const name = source === "original-service" ? "原服务调用密钥" : "迁移的本地调用密钥";
    const digest = await sha256(token);
    return this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec("SELECT id FROM auth_metadata WHERE id=?", marker).toArray().length) return false;
      // One-time migration, never a parallel secret-based authentication fallback.
      // Deleting/pausing the migrated row really revokes the old credential.
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO client_keys(id,digest,name,hint,created_at) VALUES(?,?,?,?,?)",
        crypto.randomUUID(), digest, name, token.slice(0, 4) + "…" + token.slice(-4), Date.now());
      this.ctx.storage.sql.exec("INSERT INTO auth_metadata(id) VALUES(?)", marker);
      return true;
    });
  }

  async listClientKeys() {
    return this.ctx.storage.sql.exec<ClientKeyRow>("SELECT * FROM client_keys ORDER BY created_at DESC,id").toArray().map(keyInfo);
  }

  async createClientKey(name: string) {
    if (!name.trim() || name.length > 80) throw new Error("Invalid key name");
    if (this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) n FROM client_keys").one().n >= 100) return null;
    const token = "xsk_" + Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
    const digest = await sha256(token);
    // Recheck after async crypto so concurrent creates cannot exceed the limit.
    if (this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) n FROM client_keys").one().n >= 100) return null;
    const id = crypto.randomUUID();
    this.ctx.storage.sql.exec("INSERT INTO client_keys(id,digest,name,hint,created_at) VALUES(?,?,?,?,?)",
      id, digest, name.trim(), token.slice(0, 8) + "…" + token.slice(-4), Date.now());
    const key = keyInfo(this.ctx.storage.sql.exec<ClientKeyRow>("SELECT * FROM client_keys WHERE id=?", id).one());
    return { token, key }; // Plaintext exists only in this creation response.
  }

  async updateClientKey(id: string, changes: { name?: string; enabled?: boolean }): Promise<boolean> {
    if (changes.name !== undefined && (!changes.name.trim() || changes.name.length > 80)) throw new Error("Invalid key name");
    const row = this.ctx.storage.sql.exec<ClientKeyRow>("SELECT * FROM client_keys WHERE id=?", id).toArray()[0];
    if (!row) return false;
    return this.ctx.storage.sql.exec("UPDATE client_keys SET name=?,enabled=? WHERE id=?",
      changes.name?.trim() ?? row.name, changes.enabled === undefined ? row.enabled : Number(changes.enabled), id).rowsWritten > 0;
  }

  async deleteClientKey(id: string): Promise<boolean> {
    return this.ctx.storage.sql.exec("DELETE FROM client_keys WHERE id=?", id).rowsWritten > 0;
  }

  async authenticateClientKey(digest: string): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/.test(digest)) return false;
    return this.ctx.storage.sql.exec(
      "UPDATE client_keys SET last_used=?,requests=requests+1 WHERE digest=? AND enabled=1", Date.now(), digest).rowsWritten > 0;
  }
}

export function accountPool(env: Env) {
  return env.ACCOUNT_POOL.getByName(`pool:${env.XSEARCH_POOL_OBJECT}`);
}
