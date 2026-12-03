import { readFile, appendFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";

try {
  const vars = parseEnv(await readFile(".dev.vars", "utf8"));
  if (vars.XSEARCH_ADMIN_PASSWORD) {
    const hash = value => createHash("sha256").update(value).digest();
    if (vars.XSEARCH_HTTP_TOKEN && timingSafeEqual(hash(vars.XSEARCH_ADMIN_PASSWORD), hash(vars.XSEARCH_HTTP_TOKEN))) {
      throw new Error("Credentials must differ");
    }
    console.log("独立管理密码已配置，未覆盖。");
  } else {
    await appendFile(".dev.vars", `\nXSEARCH_ADMIN_PASSWORD=${JSON.stringify(randomBytes(24).toString("base64url"))}\n`, { mode: 0o600 });
    console.log("已在 .dev.vars 中生成独立管理密码；原调用密钥保持不变，未输出敏感值。");
  }
} catch {
  console.error("配置失败，请检查 .dev.vars；管理密码与调用密钥必须不同。");
  process.exitCode = 1;
}
