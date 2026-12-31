import type { SearchInput } from "./schema";
import { record, text } from "./utils";

export interface Post {
  id: string; url: string; author: string; handle: string; text: string; created_at: string | null;
  likes?: number; views?: number; replies?: number;
}

export function isoTime(value: unknown): string | null {
  const timestamp = typeof value === "number" ? value * 1000 : Date.parse(text(value));
  return Number.isFinite(timestamp) && timestamp >= 0 && timestamp <= 8.64e15
    ? new Date(timestamp).toISOString().replace(/\.\d{3}Z$/, "Z") : null;
}

export function toPost(raw: unknown): Post | null {
  const value = record(raw);
  const id = text(value.post_id);
  const handle = text(value.userhandle).replace(/^@/, "");
  if (!/^\d{10,25}$/.test(id) || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
  const post: Post = {
    id, url: `https://x.com/${handle}/status/${id}`, handle,
    author: text(value.name) || handle,
    // The upstream readers already bound the input. Preserve the original text,
    // including whitespace and surrogate pairs, for every accepted post.
    text: typeof value.text === "string" ? value.text : "", created_at: isoTime(value.create_time),
  };
  for (const [key, field] of [["likes", "favorite_count"], ["views", "view_count"], ["replies", "reply_count"]] as const) {
    const n = value[field];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) post[key] = Math.trunc(n);
  }
  return post;
}

export function relevanceTokens(query: string): string[] {
  const cleaned = query.replace(/\b(?:from|to|since|until|lang|min_faves|min_retweets|filter):\S+/gi, "");
  const stop = new Set(["the", "and", "for", "with", "from", "about", "latest", "recent", "twitter", "posts", "最近", "推文", "搜索", "检索", "发布", "讨论", "相关", "什么", "请问", "一下", "关于"]);
  const tokens = cleaned.toLowerCase().match(/[a-z][a-z0-9_.-]{1,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  return [...new Set(tokens.flatMap(token => {
    const t = token.replace(/^[._-]+|[._-]+$/g, "");
    if (/^[\u4e00-\u9fff]+$/.test(t) && t.length > 2) {
      return Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2));
    }
    return [t];
  }).filter(t => t.length >= 2 && !stop.has(t)))];
}

export function normalize(raw: unknown[], input: SearchInput, now = Date.now()): Post[] {
  const seen = new Set<string>();
  const handles = new Set(input.handles.map(h => h.toLowerCase()));
  const tokens = input.strict ? relevanceTokens(input.query) : [];
  const cutoff = input.days ? now - input.days * 86_400_000 : 0;
  const posts: Post[] = [];
  for (const value of raw) {
    const post = toPost(value);
    if (!post || seen.has(post.id)) continue;
    if (handles.size && !handles.has(post.handle.toLowerCase())) continue;
    const time = post.created_at ? Date.parse(post.created_at) : null;
    if (cutoff && (time === null || time < cutoff)) continue;
    if (time !== null && time > now + 300_000) continue;
    if (tokens.length) {
      const haystack = `${post.text} ${post.author} ${post.handle}`.toLowerCase();
      if (!tokens.some(t => haystack.includes(t))) continue;
    }
    seen.add(post.id);
    posts.push(post);
  }
  return posts.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "")).slice(0, input.limit);
}
