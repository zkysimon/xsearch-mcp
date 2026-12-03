import { boundedText, record, text } from "./utils";
import { toPost, isoTime, type Post } from "./posts";

export function mirrorPost(payload: unknown, id: string, source: "fxtwitter" | "vxtwitter"): Post | null {
  const value = source === "fxtwitter" ? record(record(payload).tweet) : record(payload);
  const rawId = value.id_str ?? value.id;
  // Never coerce a numeric snowflake: precision may already have been lost by JSON.parse.
  if (typeof rawId !== "string" || rawId !== id) return null;
  const author = record(value.author);
  const post = toPost({
    post_id: rawId,
    userhandle: source === "fxtwitter" ? author.screen_name : value.user_screen_name,
    name: source === "fxtwitter" ? author.name : value.user_name,
    text: value.text,
    create_time: isoTime(source === "fxtwitter" ? value.created_timestamp ?? value.created_at : value.date_epoch),
    favorite_count: value.likes, view_count: value.views, reply_count: value.replies,
  });
  return post;
}

export async function fetchExact(id: string, handle: string, signal: AbortSignal): Promise<{ post: Post; source: string } | null> {
  const screen = handle || "i";
  const endpoints: Array<[string, "fxtwitter" | "vxtwitter"]> = [
    [`https://api.fxtwitter.com/${screen}/status/${id}`, "fxtwitter"],
    ...(screen !== "i" ? [[`https://api.fxtwitter.com/i/status/${id}`, "fxtwitter"] as [string, "fxtwitter"]] : []),
    [`https://api.vxtwitter.com/${screen}/status/${id}`, "vxtwitter"],
  ];
  for (const [url, source] of endpoints) {
    if (signal.aborted) break;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 7000);
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "xsearch-mcp-workers/2.0" },
        signal: AbortSignal.any([signal, stop.signal]), redirect: "error",
      });
      if (!response.ok) { await response.body?.cancel(); continue; }
      const payload: unknown = JSON.parse(await boundedText(response.body, 1024 * 1024));
      const post = mirrorPost(payload, id, source);
      if (post && text(post.text)) return { post, source };
    } catch { /* Try the next fixed mirror; never fetch a user-supplied URL. */ }
    finally { clearTimeout(timer); }
  }
  return null;
}
