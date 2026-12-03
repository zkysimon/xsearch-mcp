import { cachedResult } from "./cache";
import { config } from "./config";
import { XSearchError } from "./errors";
import { accountPool } from "./pool";
import { search, thread, type SearchResult } from "./search";
import { parseStatus, searchSchema, threadSchema, userSchema } from "./schema";
import { metricCodes, type RequestMetric, type RequestSource, type ToolName } from "./metrics";

/** The admin playground and MCP share validation, cache, cancellation and telemetry. */
export async function executeTool(
  request: Request, env: Env, ctx: ExecutionContext, name: ToolName,
  args: unknown, source: RequestSource, parentSignal = request.signal,
): Promise<SearchResult> {
  // Validate before starting or recording a business call.
  let run: (signal: AbortSignal) => Promise<SearchResult>;
  let parsed: unknown;
  if (name === "x_search") {
    const input = searchSchema.parse(args);
    parsed = input;
    run = signal => search(env, input, signal);
  } else if (name === "x_user") {
    const input = userSchema.parse(args);
    parsed = input;
    run = signal => search(env, { query: `from:${input.handle}`, handles: [input.handle],
      days: input.days, limit: input.limit, strict: false }, signal);
  } else {
    const input = threadSchema.parse(args);
    try { parseStatus(input.url); }
    catch { throw new XSearchError("请传入合法的 X 推文链接或 status id", "INVALID_INPUT"); }
    parsed = input;
    run = signal => thread(env, input.url, input.limit, signal);
  }
  const started = Date.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), config(env).timeoutMs);
  const signal = AbortSignal.any([request.signal, parentSignal, deadline.signal]);
  const metric: RequestMetric = {
    id: crypto.randomUUID(), timestamp: started, source, tool: name, outcome: "error",
    duration_ms: 0, attempts: 0, count: 0, cached: false, code: "",
  };
  try {
    signal.throwIfAborted();
    const result = await cachedResult(request, env, ctx, name, parsed, () => run(signal));
    metric.outcome = result.count ? "success" : signal.aborted || result.error_code === "CANCELLED" ? "cancelled" : result.error_code ? "error" : "empty";
    metric.code = result.error_code && metricCodes.has(result.error_code) ? result.error_code : "";
    metric.attempts = result.attempts;
    metric.count = result.count;
    metric.cached = result.cached ?? false;
    return result;
  } catch (error) {
    const code = error instanceof XSearchError ? error.code : signal.aborted ? "CANCELLED" : "INTERNAL_ERROR";
    metric.outcome = code === "CANCELLED" ? "cancelled" : "error";
    metric.code = metricCodes.has(code) ? code : "INTERNAL_ERROR";
    throw error;
  } finally {
    clearTimeout(timer);
    metric.duration_ms = Date.now() - started;
    metric.timestamp = Date.now();
    ctx.waitUntil(accountPool(env).recordRequest(metric).catch(() => {
      console.warn(JSON.stringify({ event: "metrics_write_failed" }));
    }));
  }
}
