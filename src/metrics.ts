export type ToolName = "x_search" | "x_user" | "x_thread";
export type RequestSource = "MCP" | "ADMIN";
export type RequestOutcome = "success" | "empty" | "error" | "cancelled";
export interface RequestMetric {
  id: string; timestamp: number; source: RequestSource; tool: ToolName; outcome: RequestOutcome;
  duration_ms: number; attempts: number; count: number; cached: boolean; code: string;
}
export type MetricRow = {
  id: string; timestamp: number; source: string; tool: string; outcome: string;
  duration_ms: number; attempts: number; count: number; cached: number; code: string;
};
export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const TIMEZONE = 8 * HOUR;
export const metricCodes = new Set([
  "SEARCH_FAILED", "POOL_CONFIG", "POOL_BUSY", "CANCELLED", "INTERNAL_ERROR", "UPSTREAM_HANDSHAKE",
  "UPSTREAM_TIMEOUT", "UPSTREAM_CLOSED", "UPSTREAM_SOCKET", "UPSTREAM_SIZE", "UPSTREAM_EVENT", "UPSTREAM_PROTOCOL",
]);
