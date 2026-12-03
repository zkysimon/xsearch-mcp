import { z } from "zod";

export const handleSchema = z.string().trim().transform(s => s.replace(/^@/, ""))
  .pipe(z.string().regex(/^[A-Za-z0-9_]{1,15}$/, "账号名必须为 1–15 位字母、数字或下划线"));
const days = z.number().int().min(0).max(3650).default(7);
const limit = z.number().int().min(1).max(40).default(20);
export const searchSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  days,
  handles: z.array(handleSchema).max(20).default([]).transform(h => [...new Set(h.map(x => x.toLowerCase()))]),
  limit,
  strict: z.boolean().default(true),
}).strict();
export const userSchema = z.object({ handle: handleSchema, days, limit }).strict();
export const threadSchema = z.object({ url: z.string().trim().min(1).max(2048), limit }).strict();
export type SearchInput = z.infer<typeof searchSchema>;

export function parseStatus(value: string): { id: string; handle: string } {
  if (/^\d{10,25}$/.test(value)) return { id: value, handle: "" };
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("请传入完整的 X 推文链接或 status id"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port ||
      !["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "mobile.x.com"].includes(url.hostname)) {
    throw new Error("只接受 x.com / twitter.com 的推文链接");
  }
  const match = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{10,25})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(url.pathname);
  // The i/web/status form has no author handle.
  const web = /^\/i\/web\/status\/(\d{10,25})\/?$/.exec(url.pathname);
  if (web?.[1]) return { id: web[1], handle: "" };
  if (!match?.[1] || !match[2]) throw new Error("推文链接格式不合法");
  return { id: match[2], handle: match[1] === "i" ? "" : match[1] };
}
