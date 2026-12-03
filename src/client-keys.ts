import { sha256 } from "./utils";

export type ClientKeyRow = {
  id: string; digest: string; name: string; hint: string; enabled: number;
  created_at: number; last_used: number | null; requests: number;
};
export type ClientKeyInfo = Omit<ClientKeyRow, "digest">;

export function keyInfo(row: ClientKeyRow): ClientKeyInfo {
  const { digest: _digest, ...info } = row;
  return info;
}

export function clientKeys(env: Env) {
  // Credential administration is independent of R2 account-pool availability or object name.
  return env.ACCOUNT_POOL.getByName("client-keys:v1");
}

export async function verifyClientKey(env: Env, token: string): Promise<boolean> {
  if (!token || token.length > 4096) return false;
  return clientKeys(env).authenticateClientKey(await sha256(token));
}
