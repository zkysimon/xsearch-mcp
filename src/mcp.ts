import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker-provider.js";
import { XSearchError } from "./errors";
import { searchSchema, threadSchema, userSchema, parseStatus } from "./schema";
import { executeTool } from "./tools";
import type { ToolName } from "./metrics";

export async function handleMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const server = new McpServer({ name: "xsearch", version: "2.0.0" }, {
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(), maxToolInputElements: 128,
  });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
  const call = async (
    name: ToolName, args: unknown, extraSignal: AbortSignal,
  ): Promise<CallToolResult> => {
    try {
      const payload = await executeTool(request, env, ctx, name, args, "MCP", extraSignal);
      return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: { ...payload }, isError: payload.count === 0 && !!payload.error_code };
    } catch (error) {
      const known = error instanceof XSearchError;
      const code = known ? error.code : "INTERNAL_ERROR";
      const message = known ? error.message : "检索失败，请检查服务配置或稍后重试";
      // No URLs, account identifiers, query text, cookies or exception stacks in logs.
      console.warn(JSON.stringify({ event: "tool_failed", tool: name, code }));
      return { content: [{ type: "text", text: JSON.stringify({ error: message, code }) }], isError: true };
    }
  };
  server.registerTool("x_search", {
    title: "搜索 X", description: "搜索 X（Twitter）实时推文，返回原始推文字段和链接，不返回模型总结。days=0 不限时间，limit 最大 40，handles 最多 20 个。strict=true 会过滤不匹配关键词的结果。",
    inputSchema: searchSchema, annotations,
  }, (input, extra) => call("x_search", input, extra.signal));
  server.registerTool("x_user", {
    title: "账号推文", description: "读取指定 X 账号最近发布的推文，本地强制校验作者。days=0 不限时间。",
    inputSchema: userSchema, annotations,
  }, (input, extra) => call("x_user", input, extra.signal));
  server.registerTool("x_thread", {
    title: "推文及回复", description: "精确读取 X 推文链接或 status id 及相关回复；核对根帖 ID，失败时仅从镜像取目标正文，不会用其他推文代替。",
    inputSchema: threadSchema, annotations,
  }, (input, extra) => {
    try { parseStatus(input.url); }
    catch (error) {
      return { content: [{ type: "text" as const, text: JSON.stringify({ error: error instanceof Error ? error.message : "推文链接不合法" }) }], isError: true };
    }
    return call("x_thread", input, extra.signal);
  });

  // Request-local transport: no in-memory MCP sessions shared between isolates.
  // JSON responses are valid Streamable HTTP; a standalone GET SSE channel is optional.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 64 * 1024,
  });
  await server.connect(transport);
  try { return await transport.handleRequest(request); }
  finally { await server.close(); }
}
