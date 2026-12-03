export async function sealedPool(accounts = [
  { uid: "user-a", sso: "test-sso-a", email: "a@example.invalid" },
  { uid: "user-b", sso: "test-sso-b", email: "b@example.invalid" },
]): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
    new TextEncoder().encode(JSON.stringify({ version: 1, accounts })));
  const buffer = new Uint8Array(12 + bytes.byteLength);
  buffer.set(iv);
  buffer.set(new Uint8Array(bytes), 12);
  return btoa(String.fromCharCode(...buffer));
}

export function rawPost(overrides: Record<string, unknown> = {}) {
  return {
    post_id: "1990000000000000001", userhandle: "Cloudflare", name: "Cloudflare",
    text: "Cloudflare Workers 新功能上线", create_time: new Date().toISOString(),
    favorite_count: 12, view_count: 100, ...overrides,
  };
}
