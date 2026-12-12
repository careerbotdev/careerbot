// Chats (Claude, ChatGPT) reach CareerBot's MCP server and its sign-in at the site's own address (careerbot.dev/mcp),
// and these routes pass each request on to the Convex deployment's HTTP actions, where they run (convex/mcp.ts,
// convex/mcpAuth.ts), and the answer back unchanged. Only the headers the MCP and OAuth exchanges use go either way.
// The Convex deployment's HTTP address: CONVEX_SITE_URL when set, else the cloud deployment's own (….convex.cloud's
// ….convex.site). A copy running its own Convex has neither, and its chats use its Convex address directly (Convex
// advertises that one then).

import { REGISTER_BYTES, REQUEST_BYTES, TOKEN_BYTES, requestBytes } from "../../convex/mcpLimits";

const ASKED = ["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-session-id"];
const ANSWERED = [
  "content-type",
  "cache-control",
  "www-authenticate",
  "retry-after",
  "allow",
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-expose-headers",
];

export function convexSite() {
  const explicit = process.env.CONVEX_SITE_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  const cloud = (process.env.NEXT_PUBLIC_CONVEX_URL ?? "").replace(/\/$/, "");
  return cloud.endsWith(".convex.cloud") ? cloud.replace(/\.convex\.cloud$/, ".convex.site") : null;
}

export async function passOn(req: Request, path: string) {
  const site = convexSite();
  if (!site) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  for (const h of ASKED) {
    const value = req.headers.get(h);
    if (value) headers.set(h, value);
  }
  const limit = path === "/mcp-auth/register" ? REGISTER_BYTES : path === "/mcp-auth/token" ? TOKEN_BYTES : REQUEST_BYTES;
  const body = req.method === "POST" ? await requestBytes(req, limit) : undefined;
  if (body === null) return new Response("Request too large.", { status: 413, headers: { "Access-Control-Allow-Origin": "*" } });
  const res = await fetch(`${site}${path}`, { method: req.method, headers, body, redirect: "manual" });
  const out = new Headers();
  for (const h of ANSWERED) {
    const value = res.headers.get(h);
    if (value) out.set(h, value);
  }
  return new Response(res.status === 204 || res.status === 202 ? null : res.body, { status: res.status, headers: out });
}
