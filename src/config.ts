function number(value: string, fallback: number, min: number, max: number): number {
  const n = Number(value);
  return Number.isFinite(n) && value.trim() ? Math.max(min, Math.min(max, n)) : fallback;
}

export function config(env: Env) {
  return {
    model: ["fast", "auto", "expert", "heavy"].includes(env.XSEARCH_MODEL) ? env.XSEARCH_MODEL : "fast",
    timeoutMs: number(env.XSEARCH_TIMEOUT, 90, 5, 180) * 1000,
    attemptMs: number(env.XSEARCH_ATTEMPT_TIMEOUT, 30, 2, 60) * 1000,
    maxAttempts: Math.floor(number(env.XSEARCH_MAX_ATTEMPTS, 4, 1, 8)),
    hedge: Math.floor(number(env.XSEARCH_HEDGE, 2, 1, 3)),
    idleMs: number(env.XSEARCH_EARLY_EXIT_IDLE, 1.5, 0.1, 10) * 1000,
    cooldownBaseMs: number(env.XSEARCH_COOLDOWN_BASE, 30, 1, 600) * 1000,
    cooldownMaxMs: number(env.XSEARCH_COOLDOWN_MAX, 300, 1, 3600) * 1000,
    cacheTtl: Math.floor(number(env.XSEARCH_CACHE_TTL, 60, 0, 3600)),
    mirrors: env.XSEARCH_ENABLE_MIRRORS === "true",
    urlToken: env.XSEARCH_ALLOW_URL_TOKEN === "true",
    origins: env.XSEARCH_ALLOWED_ORIGINS.split(",").map(x => x.trim()).filter(Boolean),
  };
}
