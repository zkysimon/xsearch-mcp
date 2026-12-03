# 部署到 Cloudflare Workers

以下操作在项目根目录执行。项目已适配，但不会自动登录你的 Cloudflare、创建付费资源或发布服务。

本仓库不包含原项目、加密账号池或密钥。以下迁移命令假设你已自行将原项目解压到本地 `xsearch-mcp/`；没有原项目时，请自行准备兼容格式的加密账号池和匹配的密钥，并按下文手动配置。

## 1. 安装并准备密钥

```sh
npm ci
npm run prepare:local
```

脚本从 `xsearch-mcp/.env` 读取 `XSEARCH_POOL_KEY`，验证 `xsearch-mcp/accounts.enc` 可解密，生成 `.dev.vars` 和独立随机管理密码 `XSEARCH_ADMIN_PASSWORD`。不会显示或输出密钥，不会覆盖已有 `.dev.vars`。若已有旧版 `.dev.vars`，执行 `npm run prepare:admin` 追加独立管理密码。

如不使用原包，可复制 `.dev.vars.example` 为 `.dev.vars`，自行填写两个密钥。加密账号池格式与原项目完全相同。

> 原 `.env` 和加密池一起打包，任何取得原包的人都可能恢复账号。不要公开这些材料；如果它们曾泄露，建议更新账号会话和相关密钥。单独换 AES 密钥不能撤销已泄露的 SSO。

## 2. 登录并创建 R2 桶

```sh
npx wrangler login
npx wrangler r2 bucket create xsearch-accounts
```

如桶名被占用或已有同用途桶，请改 `wrangler.jsonc` 的 `r2_buckets[0].bucket_name`，后续命令一并替换。桶应保持私有，不开启公开访问或自定义公开域名。

上传**加密文件**，不是 `.env` 或明文账号：

```sh
npx wrangler r2 object put xsearch-accounts/accounts.enc --file xsearch-mcp/accounts.enc --remote
```

没有原项目时，将 `--file` 的路径换成你自行准备的加密账号池路径。`--remote` 表示线上桶；本地测试则使用 `--local`。两者不互通。

## 3. 导入 secrets

```sh
npm run secrets:import
```

该命令仅把 `.dev.vars` 中的 `XSEARCH_POOL_KEY`、`XSEARCH_ADMIN_PASSWORD` 通过标准输入传给 `wrangler secret bulk`，不把密钥放到命令参数或临时 JSON 文件中。首次可能提示创建 Worker，按提示确认。MCP 调用密钥部署后在后台创建，不再通过 Worker Secret 设置。

也可分别使用交互方式：

```sh
npx wrangler secret put XSEARCH_POOL_KEY
npx wrangler secret put XSEARCH_ADMIN_PASSWORD
```

不要用 `echo <密钥>`，不要把真实值写到 `wrangler.jsonc`。

## 4. 验证并发布

```sh
npm run cf-typegen
npm run typecheck
npm test
npm run build
npm run deploy
```

Wrangler 会部署 `xsearch-mcp` 并创建 SQLite-backed `AccountPool` Durable Object 命名空间。最终地址类似：

```text
https://xsearch-mcp.YOUR-SUBDOMAIN.workers.dev/mcp
```

建议先访问 `/healthz`，再用 MCP 客户端测试 `tools/list` 和一次真实 `x_search`。健康检查不验证账号池或上游连接。真实搜索失败时，先看结果中的 `warnings` 和 Workers 日志。

## 5. 配置客户端

传输类型选 **HTTP / Streamable HTTP**：

```text
URL:           https://xsearch-mcp.YOUR-SUBDOMAIN.workers.dev/mcp
Authorization: Bearer <后台“调用密钥”页面创建的密钥>
```

当前为兼容原服务，`wrangler.jsonc` 已设置 `XSEARCH_ALLOW_URL_TOKEN="true"`，不支持设置 Header 的客户端可使用 `/mcp/<调用密钥>`。这会把令牌暴露在 URL、客户端记录和可能的访问日志中，优先使用 Header。不需要兼容时可改为 `false` 并重新部署。

浏览器客户端还需要将其 Origin（例如 `https://your-client.example`）加入 `XSEARCH_ALLOWED_ORIGINS`。不要填写 `*`。

## 6. 打开管理控制台

访问 `https://你的 Worker 域名/admin`，使用 `XSEARCH_ADMIN_PASSWORD` 登录。管理页与静态资源会随 `npm run deploy` 一起发布，不需要额外部署前端。

管理页支持真实请求统计、账号池状态 / 解除冷却、请求记录、Playground、调用密钥管理和 MCP 连接模板。完整调用密钥只在创建时显示一次，之后只能查看摘要。只读配置不包含密钥；账号数据不会解密后发送到前端。

管理密码与 MCP 调用密钥完全分离，不要把管理密码填进 MCP 客户端。每个客户端可以单独创建、备注、停用或删除密钥。管理会话保存在 HttpOnly Cookie 中，仅限同源 API，有效期 8 小时。退出会清除本机 Cookie；轮换管理密码会使已有管理会话签名失效，但不影响调用密钥。生产环境必须使用 HTTPS，可额外用 Cloudflare Access 保护 `/admin*`，并配置登录速率限制。

旧版升级时，可将原服务的 `XSEARCH_HTTP_TOKEN` 通过已管理认证的 `POST /admin/api/keys/import-legacy`（JSON：`{"token":"原调用密钥","source":"original-service"}`）一次性迁移成受后台管理的哈希密钥。来源 `local`（默认）用于本地生成的令牌，`original-service` 用于原服务令牌，每个来源最多迁移一次，删除后不会重新导入。迁移完成后可从 Cloudflare Secrets 删除旧 `XSEARCH_HTTP_TOKEN`；运行时代码不再读取或回退使用该 Secret。

新增统计表由现有 SQLite Durable Object 自动创建，不需要额外资源或手动迁移。明细不记录查询内容或凭据，最多保留 7 天 / 5,000 条；小时聚合约保留 31 天。统计写入使用 `waitUntil`，不阻塞搜索响应。

## 可选：自定义域名

在 `wrangler.jsonc` 顶层添加：

```jsonc
"routes": [{ "pattern": "xsearch.example.com", "custom_domain": true }]
```

域名须在同一 Cloudflare 账号中托管。重新运行 `npm run deploy`，不需要反代服务器。

## 更新账号池

1. 使用原项目工具或你自己的工具，生成同格式 AES-GCM 加密池。
2. 将新密文上传到相同 R2 对象名。
3. 若密钥也变更，运行 `npx wrangler secret put XSEARCH_POOL_KEY` 更新匹配密钥。
4. 更新池约 60 秒后生效；变更密钥和密文不原子，期间可能短暂解密失败。需要无缝切换时先上传到新的对象名，再同时更新配置和密钥。

轮换顺序、租约与失败冷却持久化到 DO。租约超时自动失效；Worker 中断不会永久锁住账号。

## 排错

```sh
npx wrangler tail
```

| 现象 | 排查 |
|---|---|
| HTTP 401 | 客户端 Bearer 令牌是否匹配；默认不接受 URL 令牌 |
| HTTP 403 Origin not allowed | 设置浏览器客户端的精确 Origin 白名单 |
| HTTP 405 GET /mcp | 当前为无状态 Streamable HTTP，不提供独立 SSE 通道；升级旧客户端 |
| HTTP 406 | 客户端 Accept 需同时包含 `application/json, text/event-stream` |
| HTTP 413 | 请求超过 64 KiB |
| 后台 HTTP 503 | 未设置独立的 `XSEARCH_ADMIN_PASSWORD`，后台拒绝开放 |
| 账号池配置错误 | 确认 R2 文件在线上桶、对象名匹配、两个 secrets 已设置且密钥匹配 |
| 上游握手 403 / 429 | Grok 可能拒绝 Cloudflare 出口、账号受限或触发上游速率限制；降低 hedge / 并发并检查账号。项目不实现风控绕过 |
| `count=0` | 看 warnings；可能模型没调用工具、无相关帖子、时间 / 作者 / strict 筛选排除结果 |
| 结果偏旧 | 短时缓存所致，降低 TTL 或设为 0 |

应用日志不打印账号、Cookie、令牌、查询文本或原始上游错误。不要额外添加完整请求头 / URL 日志。URL 令牌模式下仍需检查 Cloudflare 或其他代理的日志策略。

## 安全与费用

- 只上传项目源码、配置和锁文件，不上传原压缩包、原目录、`.dev.vars`。
- R2 保持私有，Cloudflare secrets 保存解密密钥。DO SQLite 只保存账号摘要 ID 和调度状态，不保存 SSO 明文。
- 缓存最多保留设置的 TTL，按服务令牌 / 池 / 模型隔离；不缓存失败与空结果。
- 默认每个搜索并发 2 个上游请求。降低 `XSEARCH_HEDGE` 和 `XSEARCH_MAX_ATTEMPTS` 可减少账号使用量。
- Durable Objects、R2、日志及 Workers 的额度 / 费用以 Cloudflare 当前文档和你的账户为准；本项目不设置强制付费 CPU 配额。
