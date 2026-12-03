import { readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { randomBytes, createDecipheriv } from "node:crypto";

try {
  const file = process.argv[2] || "xsearch-mcp/.env";
  const original = parseEnv(await readFile(file, "utf8"));
  const key = original.XSEARCH_POOL_KEY?.trim();
  if (!key || Buffer.from(key, "base64").length !== 32) throw new Error("原配置缺少有效的 XSEARCH_POOL_KEY");
  const blob = Buffer.from((await readFile("xsearch-mcp/accounts.enc", "utf8")).trim(), "base64");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), blob.subarray(0, 12));
  decipher.setAuthTag(blob.subarray(-16));
  const payload = JSON.parse(Buffer.concat([decipher.update(blob.subarray(12, -16)), decipher.final()]).toString("utf8"));
  if (payload.version !== 1 || !payload.accounts?.length) throw new Error("账号池格式不合法");
  const password = randomBytes(24).toString("base64url");
  await writeFile(".dev.vars", `XSEARCH_POOL_KEY=${JSON.stringify(key)}\nXSEARCH_ADMIN_PASSWORD=${JSON.stringify(password)}\n`, { flag: "wx", mode: 0o600 });
  console.log("已验证原加密账号池并生成 .dev.vars（含独立管理密码）；请登录后台创建调用密钥。未输出任何密钥。");
} catch (error) {
  console.error(error?.code === "EEXIST" ? ".dev.vars 已存在，未覆盖。" : "迁移失败：请检查原 .env、accounts.enc 和解密密钥；没有输出敏感内容。");
  process.exitCode = 1;
}
