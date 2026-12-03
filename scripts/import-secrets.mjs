import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

try {
  const vars = parseEnv(await readFile(".dev.vars", "utf8"));
  const keys = ["XSEARCH_POOL_KEY", "XSEARCH_ADMIN_PASSWORD"];
  if (keys.some(k => !vars[k]?.trim())) throw new Error();
  // Feed only required secrets to Wrangler through stdin, never command arguments or logs.
  const cli = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "secret", "bulk"], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.on("error", () => { process.exitCode = 1; });
  child.stdin.end(JSON.stringify(Object.fromEntries(keys.map(k => [k, vars[k]]))));
  child.on("error", () => { console.error("无法启动 Wrangler"); process.exitCode = 1; });
  child.on("exit", code => { process.exitCode = code ?? 1; });
} catch {
  console.error("读取本地密钥失败，请先运行 npm run prepare:local 或填写 .dev.vars。");
  process.exitCode = 1;
}
