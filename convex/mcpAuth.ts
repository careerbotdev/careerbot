import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction, internalMutation, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { mcpPermissions } from "./schema";
import { digest } from "./secretBox";
import { CALLS_PER_MINUTE, REGISTER_BYTES, TOKEN_BYTES, requestBytes } from "./mcpLimits";
import { suspended } from "./suspensions";
import { requireWorkspace } from "./workspaces";

// Connecting a chat (Claude or ChatGPT) to a person's CareerBot, so it can read their record through CareerBot's MCP
// server (mcp.ts). Standard OAuth 2.1, as those apps expect of a connector: they find CareerBot's sign-in from its
// metadata, register themselves (dynamic client registration), send the person to CareerBot's Connect screen (the app's
// /connect, signed in) to Allow, and exchange the one-time code for tokens with their PKCE verifier. Only hashes of codes
// and tokens are kept. A connection reads its workspace as the person who allowed it, and stops working the moment they
// disconnect it (Settings, Connections), leave the workspace, are suspended, or the workspace is the demo.

const site = () => (process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "");
const app = () => (process.env.SITE_URL || "https://careerbot.dev").replace(/\/$/, "");
// Where chats reach all this: on Convex's cloud, the site's own address (careerbot.dev/mcp), whose web app passes each
// request on to these HTTP actions (src/app/chatProxy.ts); a copy running its own Convex, its Convex address.
const front = () => (site().endsWith(".convex.site") ? app() : site());
// The MCP server's address, as a person enters it in Claude or ChatGPT.
export const mcpUrl = () => `${front()}/mcp`;
// CareerBot's sign-in for chats, apart from Convex Auth's own (/.well-known/openid-configuration at the site's root).
export const issuer = () => `${front()}/mcp-auth`;
export const resourceMetadataUrl = () => `${front()}/.well-known/oauth-protected-resource/mcp`;

export const SCOPE = "read";
const ACCESS_MS = 60 * 60_000;
const CODE_MS = 10 * 60_000;
// A client nobody ever connected is deleted after a day (forgetUnused), so registering costs nothing lasting. One that
// was connected stays: a chat app registers once and reuses its client, even after a disconnect.
const UNUSED_CLIENT_MS = 24 * 60 * 60_000;
// Works for old clients too: accessUntil advances exactly when a token is issued or refreshed.
const REFRESH_WINDOW_MS = 90 * 24 * 60 * 60_000 - ACCESS_MS;

// Where a chat app may send the person back to: the Claude apps' callback, Claude Code's loopback on any port, and
// ChatGPT's connector callbacks. Nothing else, so an Allow can only ever hand a code to one of them.
export function allowedRedirect(uri: string) {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (uri === "https://claude.ai/api/mcp/auth_callback") return true;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return true;
  if (uri === "https://chatgpt.com/connector_platform_oauth_redirect") return true;
  return /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(uri);
}

// ---- Tokens ----

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const newToken = (prefix: string) => `${prefix}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
export async function sha256(text: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}
// PKCE S256: the challenge is the verifier's SHA-256, base64url without padding.
export const pkceMatches = async (verifier: string, challenge: string) => /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && (await sha256(verifier)) === challenge;

// ---- HTTP: discovery, registration, tokens ----

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "Access-Control-Expose-Headers": "www-authenticate, mcp-session-id, retry-after",
};
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...headers } });
const oauthError = (error: string, description: string, status = 400) => json({ error, error_description: description }, status);

export const preflight = httpAction(async () => new Response(null, { status: 204, headers: CORS }));

// RFC 9728: what protects the MCP server, and where to sign in.
export const protectedResource = httpAction(async () =>
  json({ resource: mcpUrl(), authorization_servers: [issuer()], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "CareerBot" }),
);

// RFC 8414: CareerBot's sign-in for chats. Approving happens in the app (/connect), where the person is signed in.
export const authorizationServer = httpAction(async () =>
  json({
    issuer: issuer(),
    authorization_endpoint: `${app()}/connect`,
    token_endpoint: `${issuer()}/token`,
    registration_endpoint: `${issuer()}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  }),
);

// Sign short-lived registration metadata instead of allocating a row and consuming a shared
// registration quota. Only a signed-in Allow persists a client. PKCE is still required.
export const register = httpAction(async (_ctx, req) => {
  const raw = await requestBytes(req, REGISTER_BYTES);
  if (!raw) return oauthError("invalid_client_metadata", "Too large.", 413);
  let body: { redirect_uris?: unknown; client_name?: unknown };
  try {
    body = JSON.parse(new TextDecoder().decode(raw)) as typeof body;
  } catch {
    return oauthError("invalid_client_metadata", "Not JSON.");
  }
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10 || uris.length !== (body.redirect_uris as unknown[]).length) return oauthError("invalid_redirect_uri", "Give one to ten redirect_uris.");
  if (!uris.every(allowedRedirect)) return oauthError("invalid_redirect_uri", "CareerBot connects only to Claude and ChatGPT.");
  const name = (typeof body.client_name === "string" ? body.client_name.trim() : "").slice(0, 80) || nameFor(uris[0]);
  const at = Date.now();
  const encoded = base64url(new TextEncoder().encode(JSON.stringify({ name, redirectUris: uris, at, nonce: newToken("n") })));
  const id = `cbc2.${encoded}.${await digest("mcp-client", encoded)}`;
  return json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(at / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    },
    201,
  );
});

// A name for a client that didn't give one, from where it goes back to.
function nameFor(uri: string) {
  const host = new URL(uri).hostname;
  return host === "claude.ai" ? "Claude" : host === "chatgpt.com" ? "ChatGPT" : host === "localhost" || host === "127.0.0.1" ? "Claude Code" : host;
}

async function authentic(purpose: string, data: string, mac: string) {
  if (mac.length !== 64) return false;
  const expected = await digest(purpose, data);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ mac.charCodeAt(i);
  return difference === 0;
}

// Signed registration IDs may be too long for an index. Keep the key space separate
// from the legacy cbc_ IDs, and never accept a storage key as a client ID.
async function clientKey(id: string) {
  if (id.startsWith("cbc2.")) return ":" + await sha256(id);
  return /^cbc_[\w-]{1,100}$/.test(id) ? id : "";
}

async function registered(ctx: QueryCtx, clientId: string) {
  if (clientId.length > 8192) return null;
  const key = await clientKey(clientId);
  if (!key) return null;
  const saved = await ctx.db.query("mcpClients").withIndex("by_client", (q) => q.eq("clientId", key)).unique();
  if (saved) return saved;
  const match = /^cbc2\.([\w-]+)\.([a-f0-9]{64})$/.exec(clientId);
  if (!match || !await authentic("mcp-client", match[1], match[2])) return null;
  const bytes = Uint8Array.from(atob(match[1].replaceAll("-", "+").replaceAll("_", "/")), (s) => s.charCodeAt(0));
  const info: { name: string; redirectUris: string[]; at: number } = JSON.parse(new TextDecoder().decode(bytes));
  return info.at + UNUSED_CLIENT_MS > Date.now() ? { clientId: key, name: info.name, redirectUris: info.redirectUris } : null;
}

// The token endpoint: a one-time code (with the PKCE verifier) or a refresh token for a new pair. Form-encoded, as
// OAuth sends it.
export const token = httpAction(async (ctx, req) => {
  const bytes = await requestBytes(req, TOKEN_BYTES);
  if (!bytes) return oauthError("invalid_request", "Too large.", 413);
  const form = new URLSearchParams(new TextDecoder().decode(bytes));
  const grant = form.get("grant_type");
  const clientId = form.get("client_id") ?? "";
  if (grant === "authorization_code") {
    const code = form.get("code") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    if (!code || !verifier) return oauthError("invalid_request", "code and code_verifier are required.");
    const issued = await ctx.runMutation(internal.mcpAuth.exchange, { codeHash: await sha256(code), clientId, redirectUri, verifier });
    return issued.ok ? json(issued.tokens) : oauthError("invalid_grant", issued.why);
  }
  if (grant === "refresh_token") {
    const refresh = form.get("refresh_token") ?? "";
    if (!refresh) return oauthError("invalid_request", "refresh_token is required.");
    const hash = await sha256(refresh);
    const parts = refresh.split(".");
    if (parts.length !== 1 && (parts.length !== 3 || !await authentic("mcp-refresh", `${parts[0]}.${parts[1]}`, parts[2]))) {
      return oauthError("invalid_grant", "Invalid refresh token.");
    }
    const issued = await ctx.runMutation(internal.mcpAuth.refresh, { family: parts.length === 1 ? hash : parts[0], refreshHash: hash, clientId });
    return issued.ok ? json(issued.tokens) : oauthError("invalid_grant", issued.why);
  }
  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
});

// Whether the person may still read this workspace through a chat: still its member, not suspended, not the demo.
async function stillAllowed(ctx: QueryCtx, userId: Id<"users">, workspaceId: Id<"workspaces">) {
  const membership = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).first();
  if (membership?.workspaceId !== workspaceId) return false;
  if (await suspended(ctx, userId)) return false;
  return (await ctx.db.get(workspaceId))?.demo !== true;
}

const tokensOut = (access: string, refresh: string) => ({ access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: SCOPE });
type Issued = { ok: true; tokens: ReturnType<typeof tokensOut> } | { ok: false; why: string };

export const exchange = internalMutation({
  args: { codeHash: v.string(), clientId: v.string(), redirectUri: v.string(), verifier: v.string() },
  handler: async (ctx, a): Promise<Issued> => {
    const code = await ctx.db.query("mcpCodes").withIndex("by_code", (q) => q.eq("codeHash", a.codeHash)).unique();
    if (!code) return { ok: false, why: "That code isn't valid." };
    // Used once, whatever happens next.
    await ctx.db.delete(code._id);
    if (code.until < Date.now()) return { ok: false, why: "That code has expired." };
    const key = await clientKey(a.clientId);
    if (code.clientId !== key || code.redirectUri !== a.redirectUri) return { ok: false, why: "That code was given to another client." };
    if (!(await pkceMatches(a.verifier, code.challenge))) return { ok: false, why: "The code_verifier doesn't match." };
    if (!(await stillAllowed(ctx, code.userId, code.workspaceId))) return { ok: false, why: "This account can't connect a chat." };
    const client = await ctx.db.query("mcpClients").withIndex("by_client", (q) => q.eq("clientId", key)).unique();
    if (client && !client.connected) await ctx.db.patch(client._id, { connected: true });
    const access = newToken("cba");
    const refresh = newToken("cbr");
    const at = Date.now();
    await ctx.db.insert("mcpGrants", {
      workspaceId: code.workspaceId,
      userId: code.userId,
      clientId: key,
      clientName: client?.name ?? "A chat",
      permissions: code.permissions ?? [],
      accessHash: await sha256(access),
      accessUntil: at + ACCESS_MS,
      refreshHash: await sha256(refresh),
      at,
    });
    return { ok: true, tokens: tokensOut(access, refresh) };
  },
});

export const refresh = internalMutation({
  args: { family: v.string(), refreshHash: v.string(), clientId: v.string() },
  handler: async (ctx, a): Promise<Issued> => {
    const grant = await ctx.db.query("mcpGrants").withIndex("by_refresh", (q) => q.eq("refreshHash", a.family)).unique();
    const key = await clientKey(a.clientId);
    if (!grant || grant.clientId !== key) return { ok: false, why: "That refresh token isn't valid. Connect CareerBot again." };
    // Only a validly signed family member (or the original opaque token) can reach this
    // branch. A replay invalidates the whole connection, even several rotations later.
    if ((grant.rotatedHash ?? grant.refreshHash) !== a.refreshHash || grant.accessUntil + REFRESH_WINDOW_MS <= Date.now()) {
      await ctx.db.delete(grant._id);
      return { ok: false, why: "This chat needs to connect again." };
    }
    if (!(await stillAllowed(ctx, grant.userId, grant.workspaceId))) return { ok: false, why: "This account can't connect a chat." };
    const access = newToken("cba");
    const member = `${grant.refreshHash}.${newToken("cbr")}`;
    const next = `${member}.${await digest("mcp-refresh", member)}`;
    await ctx.db.patch(grant._id, { accessHash: await sha256(access), accessUntil: Date.now() + ACCESS_MS, rotatedHash: await sha256(next) });
    return { ok: true, tokens: tokensOut(access, next) };
  },
});

// Charge a whole batch atomically, before its first read. Last use needs no separate write.
export const grantFor = internalMutation({
  args: { accessHash: v.string(), count: v.number() },
  handler: async (ctx, { accessHash, count }) => {
    const grant = await ctx.db.query("mcpGrants").withIndex("by_access", (q) => q.eq("accessHash", accessHash)).unique();
    const now = Date.now();
    if (!grant || grant.accessUntil <= now || !(await stillAllowed(ctx, grant.userId, grant.workspaceId))) return null;
    const minute = Math.floor(now / 60_000);
    const total = count + (grant.calls?.minute === minute ? grant.calls.count : 0);
    if (total > CALLS_PER_MINUTE) return { limited: true as const };
    await ctx.db.patch(grant._id, { usedAt: now, calls: { minute, count: total } });
    return { limited: false as const, workspaceId: grant.workspaceId, permissions: grant.permissions ?? [] };
  },
});

// ---- The Connect screen (/connect) and Settings ----

// What the Connect screen names: the chat asking and where it goes back to. Null when the request isn't one CareerBot
// would allow (an unknown client, or an address it didn't register).
export const request = query({
  args: { clientId: v.string(), redirectUri: v.string() },
  handler: async (ctx, { clientId, redirectUri }) => {
    await requireWorkspace(ctx);
    const client = await registered(ctx, clientId);
    if (!client || !client.redirectUris.includes(redirectUri) || !allowedRedirect(redirectUri)) return null;
    return { name: client.name, host: new URL(redirectUri).host };
  },
});

// Allow: a one-time code for the chat, and the address to send the browser back to with it.
export const allow = mutation({
  args: { clientId: v.string(), redirectUri: v.string(), challenge: v.string(), method: v.string(), state: v.optional(v.string()), permissions: v.optional(mcpPermissions) },
  handler: async (ctx, a) => {
    const { userId, workspaceId } = await requireWorkspace(ctx);
    const client = await registered(ctx, a.clientId);
    if (!client || !client.redirectUris.includes(a.redirectUri) || !allowedRedirect(a.redirectUri)) throw new ConvexError("This connection request isn't valid. Start again from your chat app.");
    if (!("_id" in client)) await ctx.db.insert("mcpClients", { ...client, at: Date.now() });
    if (a.method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(a.challenge)) throw new ConvexError("This chat app didn't send a PKCE challenge CareerBot accepts.");
    if (!(await stillAllowed(ctx, userId, workspaceId))) throw new ConvexError("This account can't connect a chat.");
    const code = newToken("cbk");
    await ctx.db.insert("mcpCodes", {
      workspaceId,
      userId,
      codeHash: await sha256(code),
      clientId: client.clientId,
      redirectUri: a.redirectUri,
      challenge: a.challenge,
      permissions: a.permissions && [...new Set(a.permissions)],
      until: Date.now() + CODE_MS,
    });
    const to = new URL(a.redirectUri);
    to.searchParams.set("code", code);
    if (a.state !== undefined) to.searchParams.set("state", a.state);
    to.searchParams.set("iss", issuer());
    return to.toString();
  },
});

// The chats the signed-in person connected, newest first, and the address to add CareerBot at.
export const connected = query({
  args: {},
  handler: async (ctx) => {
    const { userId, workspaceId } = await requireWorkspace(ctx);
    const grants = await ctx.db.query("mcpGrants").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(100);
    return {
      url: mcpUrl(),
      chats: grants.filter((g) => g.userId === userId).map((g) => ({ id: g._id, name: g.clientName, at: g.at, usedAt: g.usedAt ?? null, permissions: g.permissions ?? [] })),
    };
  },
});

export const disconnect = mutation({
  args: { id: v.id("mcpGrants") },
  handler: async (ctx, { id }) => {
    const { userId, workspaceId } = await requireWorkspace(ctx);
    const grant = await ctx.db.get(id);
    if (!grant || grant.workspaceId !== workspaceId || grant.userId !== userId) return;
    await ctx.db.delete(id);
  },
});

// Hourly: expired codes, and clients nobody connected within a day of registering.
export const forgetUnused = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const page = 500;
    const abandoned = await ctx.db.query("mcpGrants").withIndex("by_access_until", (q) => q.lte("accessUntil", now - REFRESH_WINDOW_MS)).take(page);
    for (const g of abandoned) await ctx.db.delete(g._id);
    const expired = await ctx.db.query("mcpCodes").withIndex("by_until", (q) => q.lt("until", now)).take(page);
    const unused = await ctx.db.query("mcpClients").withIndex("by_connected_at", (q) => q.eq("connected", undefined).lt("at", now - UNUSED_CLIENT_MS)).take(page);
    for (const c of expired) await ctx.db.delete(c._id);
    for (const c of unused) await ctx.db.delete(c._id);
    if (expired.length === page || unused.length === page || abandoned.length === page) await ctx.scheduler.runAfter(0, internal.mcpAuth.forgetUnused, {});
  },
});
