import { v } from "convex/values";
import { internal } from "./_generated/api";
import { httpAction, internalQuery } from "./_generated/server";
import { json, resourceMetadataUrl } from "./mcpAuth";
import { sha256 } from "./secretBox";
import { instructions, prompt, prompts, resourceRequest, resources, templates, tools } from "./mcpCatalog";
import { readContext } from "./mcpContext";
import type { McpResult } from "./mcpTypes";
import { mcpPermissions } from "./schema";
import { VERSION } from "./version";
import { retryConflicts } from "./metering";
import { BATCH_LIMIT, REQUEST_BYTES, RESULT_BYTES, requestBytes } from "./mcpLimits";

// Stateless Streamable HTTP. Tools and resources share a single workspace- and grant-scoped read path.
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export const read = internalQuery({
  args: { workspaceId: v.id("workspaces"), permissions: v.optional(mcpPermissions), tool: v.string(), args: v.any() },
  handler: async (ctx, { workspaceId, permissions, tool, args }): Promise<McpResult> => {
    if (!args || typeof args !== "object" || Array.isArray(args)) return { text: "Supply an object of arguments.", error: true };
    return readContext(ctx, workspaceId, permissions ?? [], tool, args);
  },
});

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const answer = (id: Message["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const failure = (id: Message["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

const signIn = (invalid: boolean) =>
  json({ error: invalid ? "invalid_token" : "unauthorized" }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl()}"${invalid ? ', error="invalid_token"' : ""}`,
  });

export const handle = httpAction(async (ctx, req) => {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!bearer) return signIn(false);
  const bytes = await requestBytes(req, REQUEST_BYTES);
  if (!bytes) return json(failure(null, -32600, "Request too large."), 413);

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(failure(null, -32700, "Not JSON."), 400);
  }
  const batch = Array.isArray(body);
  const messages = (batch ? body : [body]) as Message[];
  if (!messages.length || messages.length > BATCH_LIMIT) return json(failure(null, -32600, "Send one to ten messages."), 400);
  for (const message of messages) {
    if (message?.params?.arguments !== undefined && JSON.stringify(message.params.arguments).length > 32_768) {
      return json(failure(null, -32602, "Send shorter arguments."), 400);
    }
  }
  const accessHash = await sha256(bearer);
  let grant;
  try {
    grant = await retryConflicts(() => ctx.runMutation(internal.mcpAuth.grantFor, { accessHash, count: messages.length }), 3);
  } catch {
    return json(failure(null, -32603, "Could not check the connection."), 503);
  }
  if (!grant) return signIn(true);
  if (grant.limited) return json(failure(null, -32000, "Too many calls. Try again next minute."), 429, { "Retry-After": String(60 - Math.floor(Date.now() / 1000) % 60) });
  const { permissions, workspaceId } = grant;
  const replies: unknown[] = [];
  const one = async (m: Message) => {
    const params = m.params ?? {};
    if (m.method === "initialize") {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      replies.push(answer(m.id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
        serverInfo: { name: "careerbot", title: "CareerBot", version: VERSION },
        instructions: instructions(permissions),
      }));
    } else if (m.method === "ping") replies.push(answer(m.id, {}));
    else if (m.method === "tools/list") {
      replies.push(answer(m.id, { tools: tools(permissions).map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) }));
    } else if (m.method === "tools/call") {
      const tool = typeof params.name === "string" ? params.name : "";
      const got = await ctx.runQuery(internal.mcp.read, { workspaceId, permissions, tool, args: params.arguments === undefined ? {} : params.arguments });
      replies.push(answer(m.id, { content: [{ type: "text", text: got.text }], structuredContent: got.data, isError: got.error === true }));
    } else if (m.method === "resources/list") replies.push(answer(m.id, { resources }));
    else if (m.method === "resources/templates/list") replies.push(answer(m.id, { resourceTemplates: templates(permissions) }));
    else if (m.method === "resources/read") {
      const request = resourceRequest(params.uri, permissions);
      const got = request && await ctx.runQuery(internal.mcp.read, { workspaceId, permissions, tool: request.tool, args: request.args });
      replies.push(!request || !got || got.error ? failure(m.id, -32002, "Resource not found.") : answer(m.id, { contents: [{ uri: params.uri, mimeType: request.mimeType, text: got.text }] }));
    } else if (m.method === "prompts/list") replies.push(answer(m.id, { prompts }));
    else if (m.method === "prompts/get") {
      const args = params.arguments as Record<string, unknown> | undefined;
      const recipe = typeof args?.focus === "string" && args.focus.length > 8000 ? null : prompt(params.name, args?.focus);
      replies.push(recipe ? answer(m.id, recipe) : failure(m.id, -32602, "Unknown prompt or invalid focus."));
    } else replies.push(failure(m.id, -32601, "Unknown method."));
  };
  let remaining = 4 * RESULT_BYTES;
  for (const m of messages) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string" || !m.method || (m.id != null && typeof m.id !== "number" && typeof m.id !== "string")) {
      replies.push(failure(null, -32600, "Invalid request."));
      continue;
    }
    if (m.id === undefined) continue;
    if (m.params !== undefined && (!m.params || typeof m.params !== "object" || Array.isArray(m.params))) {
      replies.push(failure(m.id, -32602, "Supply named parameters."));
      continue;
    }
    const index = replies.length;
    try {
      await one(m);
      const size = new TextEncoder().encode(JSON.stringify(replies[index])).length;
      if (size > RESULT_BYTES || size > remaining) {
        replies[index] = failure(m.id, -32001, "Result too large. Request a smaller page, a single item or focused evidence.");
      } else remaining -= size;
    } catch {
      // Never pass internal errors or other workspace details through to a chat.
      replies[index] = failure(m.id, -32603, "CareerBot could not complete that request.");
    }
  }
  if (!replies.length) return new Response(null, { status: 202, headers: { "Access-Control-Allow-Origin": "*" } });
  return json(batch ? replies : replies[0]);
});

// No stream to open: every answer comes back with its request.
export const noStream = httpAction(async () => new Response(null, { status: 405, headers: { Allow: "POST", "Access-Control-Allow-Origin": "*" } }));
