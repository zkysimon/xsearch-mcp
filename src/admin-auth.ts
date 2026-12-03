import { tokenMatches } from "./utils";

const SESSION_SECONDS = 8 * 60 * 60;
const encoder = new TextEncoder();

function cookieName(request: Request): string {
  return new URL(request.url).protocol === "https:" ? "__Host-xsearch-admin" : "xsearch-admin";
}

async function sessionKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(env.XSEARCH_ADMIN_PASSWORD),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return (!origin || origin === new URL(request.url).origin)
    && request.headers.get("Sec-Fetch-Site") !== "cross-site";
}

export async function adminAuthorized(request: Request, env: Env): Promise<boolean> {
  if (!env.XSEARCH_ADMIN_PASSWORD?.trim()) return false;
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1]?.trim();
  if (bearer) return tokenMatches(bearer, env.XSEARCH_ADMIN_PASSWORD);
  const cookie = (request.headers.get("Cookie") ?? "").split(";")
    .map(x => x.trim()).find(x => x.startsWith(`${cookieName(request)}=`))?.split("=")[1] ?? "";
  const match = /^(\d{10,13})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(cookie);
  if (!match?.[1] || !match[2] || !match[3]) return false;
  const expiry = Number(match[1]);
  if (expiry <= Date.now() || expiry > Date.now() + SESSION_SECONDS * 1000 + 5000) return false;
  const signature = Uint8Array.from(match[3].match(/../g) ?? [], h => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", await sessionKey(env), signature,
    encoder.encode(`xsearch-admin:v2:${new URL(request.url).origin}:${match[1]}.${match[2]}`));
}

export async function sessionCookie(request: Request, env: Env): Promise<string> {
  const payload = `${Date.now() + SESSION_SECONDS * 1000}.${crypto.randomUUID()}`;
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(env),
    encoder.encode(`xsearch-admin:v2:${new URL(request.url).origin}:${payload}`));
  return `${cookieName(request)}=${payload}.${hex(signature)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
}

export function clearSessionCookie(request: Request): string {
  return `${cookieName(request)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
}
