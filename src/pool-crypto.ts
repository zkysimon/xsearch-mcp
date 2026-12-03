import { XSearchError } from "./errors";
import { record, sha256, text } from "./utils";

export interface Account { id: string; uid: string; sso: string }
export const MAX_POOL_BYTES = 4 * 1024 * 1024;

/** Compatible with Python AESGCM: base64(nonce[12] + ciphertext + tag[16]). */
export async function decryptPool(blob: string, keyBase64: string): Promise<Account[]> {
  try {
    const decode = (s: string) => Uint8Array.from(atob(s.trim()), c => c.charCodeAt(0));
    const keyBytes = decode(keyBase64);
    const bytes = decode(blob);
    if (keyBytes.length !== 32 || bytes.length < 29 || bytes.length > MAX_POOL_BYTES) throw new Error();
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12));
    const payload = record(JSON.parse(new TextDecoder().decode(plain)));
    if (payload.version !== 1 || !Array.isArray(payload.accounts) || payload.accounts.length > 10000) throw new Error();
    const unique = new Map<string, Account>();
    // Process in bounded batches rather than spawning thousands of crypto operations.
    for (const raw of payload.accounts) {
      const item = record(raw);
      const uid = text(item.uid);
      const sso = text(item.sso);
      if (!uid || !sso) continue;
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !/^[A-Za-z0-9._~+\/-]{1,4096}={0,2}$/.test(sso)) throw new Error();
      const id = await sha256(`${uid}:${sso}`);
      unique.set(id, { id, uid, sso });
    }
    if (!unique.size) throw new Error();
    return [...unique.values()];
  } catch {
    throw new XSearchError("账号池解密或校验失败，请检查 R2 文件与 XSEARCH_POOL_KEY", "POOL_CONFIG");
  }
}
