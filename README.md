# xsearch-mcp · Cloudflare Workers 版

将原 Python 服务改写为 TypeScript，部署到 **Cloudflare Workers + SQLite Durable Objects + R2**。保留 `x_search`、`x_user`、`x_thread` 和原 AES-256-GCM 加密账号池格式，不需要 VPS、Python、systemd、Caddy 或常驻进程。

> 这是对原项目的运行时迁移，不是 X 官方 API。Grok WebSocket 是非公开接口，可能变更或拒绝 Cloudflare 出口 IP。自动测试使用模拟上游，不能保证线上账号有效或绕过上游风控。只使用你有权使用的账号，并遵守上游条款。

## 快速开始

要求 Node.js 22.13+、npm，以及可使用 Workers / Durable Objects / R2 的 Cloudflare 账号。云资源是否收费以你的套餐和实际用量为准，本项目不承诺零成本。

本仓库不包含原项目及账号数据。如果已有原项目，将其放在本地 `xsearch-mcp/` 目录，再执行以下步骤；否则请按 [部署说明](./DEPLOY.md) 自行准备兼容的加密账号池和密钥。

```sh
npm ci

# 从已解压的原项目读取密钥，验证加密池，并生成独立管理密码。
# 仅在本机生成 .dev.vars，不联网，不输出密钥，也不会覆盖已有文件。
npm run prepare:local

# 将原加密文件写入 Wrangler 本地 R2 模拟器，不上传云端。
npx wrangler r2 object put xsearch-accounts/accounts.enc --file xsearch-mcp/accounts.enc --local

npm run dev
```

本地 MCP URL：`http://localhost:8787/mcp`。先在 `/admin` 使用 `.dev.vars` 的 `XSEARCH_ADMIN_PASSWORD` 登录，再到“调用密钥”页面创建密钥；客户端用 `Authorization: Bearer <调用密钥>`。管理密码不能调用 MCP，调用密钥也不能登录后台。

原项目压缩包和解压目录 `xsearch-mcp/` 可能包含真实密钥及账号材料，**不要上传 Git 仓库、工单或公开网盘**。`.gitignore` 已排除这些文件，本仓库不包含账号池或密钥。

云端部署见 **[DEPLOY.md](./DEPLOY.md)**。

## 管理控制台 `/admin`

启动后打开 `http://localhost:8787/admin`，使用 `.dev.vars` 中的 `XSEARCH_ADMIN_PASSWORD` 登录；线上同样访问 Worker 域名下的 `/admin`。

界面参考本地 Exa 后台，采用紫色 Material Design 3 风格，支持深浅色主题和手机布局：

- **运行概览**：今日调用、原始结果返回率、平均耗时、缓存命中、真实请求趋势、账号池健康环图和最近调用。
- **账号池**：按状态或摘要 ID 筛选、分页查看连续失败和冷却时间；确认后可解除冷却，不能释放正在使用的租约。不展示或导出 SSO / UID / 邮箱。
- **请求记录**：按 MCP / Playground、工具、结果状态筛选；仅保留安全元数据，不记录搜索内容、推文正文或访问令牌。
- **Playground**：直接运行三个工具，支持参数设置、取消、推文卡片 / JSON 切换和复制。使用真实上游账号额度，缓存 / 校验逻辑与 MCP 相同。
- **调用密钥**：创建、修改备注、停用 / 启用、删除独立 MCP 密钥。完整密钥仅在创建时显示一次；数据库只保存 SHA-256 哈希，之后只能查看摘要。最多 100 把，停用 / 删除立即影响新的请求（包含缓存请求），不终止已受理的检索。
- **连接与配置**：复制 MCP 地址和客户端配置模板，查看当前非敏感配置。配置为只读，修改仍使用 Wrangler。

登录后使用 8 小时有效的 HttpOnly / SameSite=Strict 会话，HTTPS 下启用 Secure。管理密码与调用密钥不保存到 localStorage / sessionStorage；更换 `XSEARCH_ADMIN_PASSWORD` 会使原管理会话失效，但不会影响 MCP 调用密钥。管理 API 仅接受管理凭据或管理会话，不继承 MCP 的跨源白名单。公网部署建议再加 Cloudflare Access / 速率限制。

旧版本升级先执行 `npm run prepare:admin`，会在已有 `.dev.vars` 中追加独立随机管理密码，不覆盖原调用密钥。原 `XSEARCH_HTTP_TOKEN` 不再被运行代码读取；可通过经过管理认证的 `POST /admin/api/keys/import-legacy`（JSON：`{"token":"原调用密钥","source":"original-service"}`）迁移一次，迁移后可像其他密钥一样停用或删除，删除后不会重新恢复。来源 `local`（默认）用于本地生成的令牌，`original-service` 用于原服务令牌，两者分别只允许迁移一次。不要将真实凭据写到命令参数或日志里。

统计从新版本开始采集，不回填历史数据；按北京时间分桶。请求明细保留最近 7 天且最多 5,000 条，小时聚合保留约 31 天。协议握手和管理刷新不计入业务调用；有结果、空结果、失败 / 取消分开统计，不把空结果伪装成有结果。对冲计入上游尝试数，不等同于重试次数。

UI 自动测试使用隔离的内存数据库、虚构账号和模拟结果，不读取本地生产密钥：

```sh
npm run test:ui
```

Windows 默认使用已安装的 Microsoft Edge；其他系统先运行 `npx playwright install chromium`。截图保存在 `test-results/`，示例数据仅存在于测试服务，不进入正式后台。

## 改了什么

| 部分 | Workers 版本 |
|---|---|
| MCP | 官方 MCP SDK，原生 Web `Request` / `Response`，无状态 Streamable HTTP |
| 上游 | Workers `fetch` + `Upgrade: websocket`；保留自定义认证 Cookie |
| 账号池 | R2 仅保存原加密文件，Web Crypto 解密；邮箱不进入返回结果或状态库 |
| 并发协调 | 每个账号池一个 Durable Object，SQLite 持久化轮换顺序、独占租约、失败冷却 |
| 对冲 | 先拿到**可用且通过筛选**的结果者获胜；取消、关闭并等待其他请求结束 |
| 预算 | 全局超时 + 单账号超时；严格限制尝试次数，不因 hedge 向上取整超发 |
| 早退 | 推文和读帖结果都可早退，不等待无用的总结生成 |
| 缓存 | Cache API 短时缓存成功结果，默认 60 秒；不缓存空结果或错误 |
| 筛选 | 本地强制校验作者、时间、精确帖子 ID、去重；严格模式不回退到无关结果 |
| 安全 | 默认强制 Bearer 认证、定时安全比较、Origin 白名单、64 KiB 请求上限、上游大小上限 |
| 兼容修复 | `x_user(days=0)` 真正不限时间；修复两字中文关键词过滤；镜像来源准确标注 |

## 三个工具

### `x_search`

```json
{
  "query": "Cloudflare Workers",
  "days": 7,
  "handles": ["Cloudflare"],
  "limit": 20,
  "strict": true
}
```

- `query`：必填，1–2000 字符。
- `days`：整数，默认 `7`，范围 `0–3650`；`0` 不限时间。
- `handles`：最多 20 个，可带 `@`；本地强制检查作者。账号名 1–15 位字母、数字或下划线。
- `limit`：整数，`1–40`，默认 `20`。
- `strict`：默认 `true`，本地关键词粗筛。自然语言和跨语言语义可能漏召回，可传 `false`；不会禁用作者和时间校验。

有时间限制时，缺少可解析时间的推文会被排除，避免把无法验证时间的帖子混入最近结果。

### `x_user`

```json
{ "handle": "Cloudflare", "days": 7, "limit": 20 }
```

只返回该作者的原始推文。`days=0` 不限时间，不再用自然语言关键词误筛作者推文。

### `x_thread`

```json
{ "url": "https://x.com/example/status/1990000000000000001", "limit": 20 }
```

也接受纯数字 status id。Grok 必须返回 ID 完全一致的根帖，否则回落到固定的 FxTwitter / VxTwitter 镜像。镜像仅保证尝试获取根帖，不能补齐回复。可用 `XSEARCH_ENABLE_MIRRORS=false` 禁用第三方镜像。

所有工具都保留上游实际返回的推文正文，不再按每条 30,000 个字符截断。`limit` 控制的是条数（默认 20，最多 40），不是字数。上游只提供摘要时无法还原未取得的原文。取得部分结果后提前结束读取、或候选条目超过内部收集上限时，`warnings` 会提示；Grok WebSocket 单帧预算为 2 MiB、累计为 8 MiB（文本帧按 UTF-16 内存大小估算），镜像响应限制为 1 MiB。超限不会把半条 JSON 当作成功结果。MCP 同时提供文本 JSON 和结构化结果，两者内容相同；客户端应选一份给模型。

所有工具仅返回结构化工具结果，不把模型生成的内容当作原始推文。常见结果字段：

```text
query / searched_queries / count / days / handles / attempts / elapsed_ms
posts[]: id / url / author / handle / text / created_at / likes? / views? / replies?
warnings[] / pool? / cached? / cache_age_ms?
```

`x_thread` 成功时另有 `exact_match / target_id / source`。缓存命中时 `attempts=0`，`elapsed_ms` 是本次缓存读取时间。`pool` 是快照，缓存命中时不代表当前实时池状态。

## 配置

非敏感设置写在 `wrangler.jsonc` 的 `vars` 中，修改后运行 `npm run cf-typegen`。必需密钥通过 `.dev.vars`（本地）或 Wrangler secrets（线上）设置。

| 变量 | 默认 | 说明 |
|---|---|---|
| `XSEARCH_ADMIN_PASSWORD` | 必填 secret | 独立后台管理密码，不具有 MCP 调用权限 |
| `XSEARCH_POOL_KEY` | 必填 secret | 原池密钥，base64 编码的 32 字节 AES 密钥 |
| `XSEARCH_POOL_OBJECT` | `accounts.enc` | R2 中的加密文件对象名，也是协调器隔离单位 |
| `XSEARCH_MODEL` | `fast` | `fast / auto / expert / heavy`；以账号权限为准 |
| `XSEARCH_TIMEOUT` | `90` | 每个工具的总时间预算，秒，范围 5–180 |
| `XSEARCH_ATTEMPT_TIMEOUT` | `30` | 每个账号的预算，秒，范围 2–60 |
| `XSEARCH_MAX_ATTEMPTS` | `4` | 单次最多使用几个账号，范围 1–8 |
| `XSEARCH_HEDGE` | `2` | 同轮并发账号数，范围 1–3；省额度可设为 1 |
| `XSEARCH_EARLY_EXIT_IDLE` | `1.5` | 取得可用原始结果后等待新结果的空闲秒数 |
| `XSEARCH_COOLDOWN_BASE` / `MAX` | `30` / `300` | 失败指数冷却，秒；被取消的落后请求不算失败 |
| `XSEARCH_CACHE_TTL` | `60` | 成功结果缓存秒数；`0` 禁用，最大 3600 |
| `XSEARCH_ALLOWED_ORIGINS` | 空 | 逗号分隔的浏览器 Origin 白名单；无 Origin 的原生客户端不受影响 |
| `XSEARCH_ALLOW_URL_TOKEN` | `true`（当前部署） | 为兼容原服务启用 `/mcp/<token>` 或 `?token=`；仍建议使用 Bearer Header，禁用兼容模式可改为 `false` |
| `XSEARCH_ENABLE_MIRRORS` | `true` | 允许读帖失败时请求第三方镜像 |

原 `XSEARCH_HTTP_TOKEN`、`XSEARCH_HTTP_HOST/PORT`、`XSEARCH_POOL_FILE`、`XSEARCH_ENDPOINT`、`XSEARCH_API_KEY` 已不再用于运行时鉴权或配置。调用密钥在后台创建并持久化为哈希。Workers 本身不提供 stdio，客户端应选 HTTP / Streamable HTTP。

## 传输与客户端

- MCP 入口：`POST /mcp`，Bearer 认证。
- `Content-Type: application/json`，`Accept: application/json, text/event-stream`。
- 通过官方 SDK 协商协议版本；响应为 JSON，不分配 `Mcp-Session-Id`。
- 通知返回 HTTP `202`；`GET /mcp` / `DELETE /mcp` 返回 `405`，不保持空 SSE 心跳。
- 仅支持旧式 `GET /sse` 的客户端需要升级或使用本地 MCP 桥接工具。
- `GET /healthz` 只检查 Worker 可响应，**不表示 Grok、账号池或 R2 已配置成功**。

通用客户端配置示例（具体字段以客户端文档为准）：

```json
{
  "mcpServers": {
    "xsearch": {
      "type": "http",
      "url": "https://xsearch-mcp.YOUR-SUBDOMAIN.workers.dev/mcp",
      "headers": { "Authorization": "Bearer <填入后台创建的调用密钥>" }
    }
  }
}
```

## 开发与验证

```sh
npm run cf-typegen
npm run typecheck
npm test
npm run build
```

自动测试运行于 Workers runtime，使用虚构账号及模拟 Grok WebSocket，不消耗真实账号请求。覆盖 MCP 初始化、工具清单、认证 / Origin / 请求大小、参数边界、过滤、精确读帖、AES-GCM、账号并发租约 / 冷却、对冲取消、早退和缓存。

`npm run build` 仅做部署 dry-run，不创建云资源、不发布服务。构建目录 `dist/` 不应包含 `.dev.vars` 或账号池。

## 结构

```text
src/index.ts         路由、鉴权、Origin、响应安全头
src/mcp.ts           官方 SDK 和三个工具
src/grok.ts          Workers 出站 WebSocket、协议和结构化结果提取
src/search.ts        检索 / 读帖编排
src/pool.ts          Durable Object 协调器（一个加密池对应一个实例）
src/pool-crypto.ts   兼容原格式的 Web Crypto 解密
src/posts.ts         字段规范化、过滤、去重
src/mirrors.ts       固定镜像精确读帖
src/cache.ts         已认证请求的成功结果缓存
src/admin.ts         管理 API、配置与账号状态
src/admin-auth.ts    同源校验和 HttpOnly 管理会话
src/client-keys.ts   独立 MCP 调用密钥鉴权和摘要
src/tools.ts         MCP / Playground 共享执行入口和安全统计
public/admin/        MD3 管理页面、样式和交互
scripts/             本地安全迁移和密钥导入
test/                Workers 运行时测试
wrangler.jsonc       部署配置
xsearch-mcp/         可选：本地原项目，含敏感文件，不包含在仓库中
```

## 限制

1. 不能在 Workers 中模拟浏览器 TLS 指纹，不能保证 Grok 接受云端出口。握手 `403` / `429` 不一定是移植问题，也可能是账号或上游策略。
2. X 搜索由模型触发，不保证完整召回、稳定条数、真正按相关度排序或抓取全部回复。
3. 一个池一个协调器适合个人或中等并发使用；大量并发应拆分独立池、对象名及对应资源，而不是把所有上游 I/O 放入一个全局 DO。
4. Cache API 按数据中心缓存，并非全局共享；缓存 TTL 内可能看到旧推文或互动数。
5. Bearer 认证不等于速率限制。公开分发令牌前应额外配置 Cloudflare 速率限制 / Access 等保护。
6. 更新 R2 文件后，账号池最多约 60 秒重新校验；未变化文件通过 ETag 跳过重复解密。更换密钥需同时更换匹配的密文。
