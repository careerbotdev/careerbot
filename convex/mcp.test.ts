// @vitest-environment node
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { allowedRedirect } from "./mcpAuth";
import { sha256 } from "./secretBox";
import type { Permission } from "./mcpTypes";
import schema from "./schema";

// Connecting a chat (mcpAuth.ts) and what it reads (mcp.ts): the whole OAuth round trip a chat app makes, that a
// connection reads only its own workspace, and that it stops the moment it may no longer read.

const modules = import.meta.glob("./**/*.ts");
type T = TestConvex<typeof schema>;
const SITE = "https://deploy.example.convex.site";
// On Convex's cloud, chats reach CareerBot at the site's own address, which passes requests on (src/app/chatProxy.ts).
const APP = "https://app.example.com";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

beforeEach(() => {
  process.env.CONVEX_SITE_URL = SITE;
  process.env.SITE_URL = APP;
  vi.stubEnv("MASTER_KEY_V1", "a1".repeat(32));
});
afterEach(() => {
  delete process.env.CONVEX_SITE_URL;
  delete process.env.SITE_URL;
  vi.unstubAllEnvs();
});

// A person and their workspace, with one approved role, one waiting for review and one story, every string marked with
// `mark`. Facts are off: the story is what they told.
async function person(t: T, mark: string) {
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { name: mark });
    const workspaceId = await ctx.db.insert("workspaces", { name: mark });
    await ctx.db.insert("memberships", { workspaceId, userId });
    const at = Date.now();
    await ctx.db.insert("items", { workspaceId, kind: "role", status: "approved", roleKey: "r1", data: { employer: `${mark} Corp`, title: `${mark} lead`, start: "2020-01" }, sources: [], at });
    await ctx.db.insert("items", { workspaceId, kind: "role", status: "proposed", roleKey: "r2", data: { employer: `Unreviewed ${mark} Inc`, title: `${mark} intern`, start: "2018-01" }, sources: [], at });
    await ctx.db.insert("narratives", { workspaceId, kind: "career", title: `${mark} years`, body: `What I did at ${mark} Corp.\n\nShipped the ${mark} billing rebuild.`, version: 1, updatedAt: at });
    return { userId, workspaceId };
  });
  return { ...ids, as: t.withIdentity({ subject: `${ids.userId}|s` }) };
}

const verifier = "v".repeat(50);
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

// Register as Claude does, Allow as the person, exchange the code: the tokens.
async function connect(t: T, as: Pick<T, "mutation">, permissions?: Permission[]) {
  const reg = await t.fetch("/mcp-auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE] }) });
  expect(reg.status).toBe(201);
  const { client_id } = (await reg.json()) as { client_id: string };
  const to = new URL(await as.mutation(api.mcpAuth.allow, { clientId: client_id, redirectUri: CLAUDE, challenge: await sha256(verifier), method: "S256", state: "s1", permissions }));
  expect(to.origin + to.pathname).toBe(CLAUDE);
  expect(to.searchParams.get("state")).toBe("s1");
  expect(to.searchParams.get("iss")).toBe(`${APP}/mcp-auth`);
  const res = await t.fetch("/mcp-auth/token", form({ grant_type: "authorization_code", code: to.searchParams.get("code")!, code_verifier: verifier, client_id, redirect_uri: CLAUDE }));
  expect(res.status).toBe(200);
  return { client_id, code: to.searchParams.get("code")!, ...((await res.json()) as { access_token: string; refresh_token: string }) };
}

const rpc = (t: T, token: string | null, body: unknown) =>
  t.fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const call = async (t: T, token: string, name: string, args: Record<string, unknown> = {}) => {
  const res = await rpc(t, token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0].text;
};

test("a chat finds where to sign in from the MCP server's 401 and the metadata", async () => {
  const t = convexTest(schema, modules);
  const res = await rpc(t, null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  expect(res.status).toBe(401);
  expect(res.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp"`);
  const resource = (await (await t.fetch("/.well-known/oauth-protected-resource/mcp")).json()) as { resource: string; authorization_servers: string[] };
  expect(resource).toMatchObject({ resource: `${APP}/mcp`, authorization_servers: [`${APP}/mcp-auth`] });
  const meta = (await (await t.fetch("/.well-known/oauth-authorization-server/mcp-auth")).json()) as Record<string, unknown>;
  expect(meta).toMatchObject({ issuer: `${APP}/mcp-auth`, authorization_endpoint: `${APP}/connect`, token_endpoint: `${APP}/mcp-auth/token`, code_challenge_methods_supported: ["S256"] });
});

test("a connected chat reads its own record and stories, approved only, and never another workspace's", async () => {
  const t = convexTest(schema, modules);
  await person(t, "ALPHA");
  const bea = await person(t, "BRAVO");
  const { access_token } = await connect(t, bea.as);

  const init = (await (await rpc(t, access_token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as { result: { protocolVersion: string } };
  expect(init.result.protocolVersion).toBe("2025-06-18");
  const list = (await (await rpc(t, access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
  expect(list.result.tools.map((x) => x.name)).toEqual(expect.arrayContaining(["record", "stories", "goals", "search", "get_context", "get_briefing", "find_evidence"]));

  const everything = [await call(t, access_token, "record"), await call(t, access_token, "stories"), await call(t, access_token, "stories", { title: "BRAVO years" }), await call(t, access_token, "goals"), await call(t, access_token, "search", { words: "billing" })].join("\n");
  expect(everything).toContain("Shipped the BRAVO billing rebuild");
  expect(everything).toContain("What I did at BRAVO Corp.");
  expect(everything).not.toContain("Unreviewed");
  expect(everything).not.toContain("ALPHA");
});

test("a connected chat stops reading a goal when it is rejected", async () => {
  const t = convexTest(schema, modules);
  const ada = await person(t, "ALPHA");
  const { access_token } = await connect(t, ada.as);
  const id = await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: ada.workspaceId, kind: "goals", title: "Next", body: "Switch to training", version: 1, updatedAt: 1 }));
  expect(await call(t, access_token, "goals")).toContain("Switch to training");
  await t.run((ctx) => ctx.db.patch(id, { rejectedAt: 2 }));
  for (const name of ["goals", "get_briefing", "get_context"]) {
    const result = await rpc(t, access_token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: name === "get_context" ? { task: "resume" } : {} } });
    const body = await result.json();
    expect(body).toMatchObject({ result: { isError: false } });
    expect(JSON.stringify(body)).not.toContain("Switch to training");
  }
});

async function request(t: T, token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await rpc(t, token, { jsonrpc: "2.0", id: 1, method, params });
  expect(response.status).toBe(200);
  return response.json();
}

test("the briefing and every task include the full goals narrative, including long-term ambitions at the end", async () => {
  const t = convexTest(schema, modules);
  const a = await person(t, "ALPHA");
  const { access_token } = await connect(t, a.as);
  const narrative = "I want to coach people while still writing software. ".repeat(20) + "\nLong term I want to run a technical school.";
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: a.workspaceId, kind: "goals", title: "Next", body: narrative, version: 1, updatedAt: 1 }));
  for (const task of [null, "resume", "interview", "transition", "role", "outreach"]) {
    const params = task ? { name: "get_context", arguments: { task } } : { name: "get_briefing", arguments: {} };
    const { result } = await request(t, access_token, "tools/call", params);
    expect(result.structuredContent.goals.narrative).toBe(narrative);
    expect(JSON.parse(result.content[0].text).goals.narrative).toBe(narrative);
  }
});

test("prompts, resources and focused tasks use current story IDs, never a similarly named or foreign story", async () => {
  const t = convexTest(schema, modules);
  const a = await person(t, "ALPHA");
  const b = await person(t, "BRAVO");
  const { access_token } = await connect(t, a.as);
  const read = (method: string, params?: Record<string, unknown>) => request(t, access_token, method, params);
  const run = (name: string, args = {}) => read("tools/call", { name, arguments: args });
  const story = (await run("get_briefing")).result.structuredContent.stories[0];
  const foreign = await t.run((ctx) => ctx.db.query("narratives").withIndex("by_workspace", (q) => q.eq("workspaceId", b.workspaceId)).first());
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: a.workspaceId, kind: "career", title: story.title, version: 2, updatedAt: 2, body: "Same title, other employer" }));
  expect((await run("stories", { title: story.title })).result.isError).toBe(true);
  expect((await run("stories", { id: story.id })).result.structuredContent.body).toContain("billing rebuild");
  expect((await run("stories", { id: foreign!._id })).result.isError).toBe(true);
  expect((await read("resources/read", { uri: `careerbot://stories/${foreign!._id}` })).error.code).toBe(-32002);
  expect((await read("resources/read", { uri: story.uri })).result.contents[0].text).toContain("billing rebuild");
  for (const { uri } of (await read("resources/list")).result.resources) {
    const resource = await read("resources/read", { uri });
    expect(resource.result.contents[0].uri).toBe(uri);
    expect(resource.result.contents[0].text).not.toContain("BRAVO");
  }
  for (const task of ["resume", "interview", "transition", "role", "outreach"]) {
    const context = (await run("get_context", { task, query: "billing" })).result.structuredContent;
    expect(context.passages[0]).toMatchObject({ storyId: story.id, version: 1, quote: "Shipped the ALPHA billing rebuild." });
    expect(JSON.stringify(context)).not.toContain("BRAVO");
  }
  expect((await run("find_evidence", { query: "  " })).result.isError).toBe(true);
  expect((await run("get_context", { task: "toString" })).result.isError).toBe(true);
  const recipes = (await read("prompts/list")).result.prompts;
  expect(recipes).toHaveLength(7);
  for (const { name } of recipes) {
    const got = await read("prompts/get", { name, arguments: { focus: "Fintech" } });
    expect(got.result.messages[0].content.text).toContain("Fintech");
    expect(JSON.stringify(got)).not.toContain("ALPHA");
  }
  expect((await read("prompts/get", { name: "unknown" })).error.code).toBe(-32602);
  await t.run((ctx) => ctx.db.patch(story.id, { rejectedAt: 3 }));
  expect((await read("resources/read", { uri: story.uri })).error.code).toBe(-32002);
  expect((await run("find_evidence", { query: "billing" })).result.structuredContent.passages).toEqual([]);
});

test("extra reads require the individual grant, even with crafted arguments and after refresh", async () => {
  const t = convexTest(schema, modules);
  const a = await person(t, "ALPHA");
  const base = await connect(t, a.as);
  const access = { strategy: ["get_direction"], jobs: ["companies", "jobs"], documents: ["documents"], pursuits: ["pursuits"] };
  for (const name of Object.values(access).flat()) {
    const got = await request(t, base.access_token, "tools/call", { name, arguments: { permissions: Object.keys(access) } });
    expect(got.result.isError).toBe(true);
    expect(got.result.structuredContent).toBeUndefined();
  }
  for (const key of [undefined, ...Object.keys(access) as Permission[]]) {
    const first = key ? await connect(t, a.as, [key]) : base;
    const res = await t.fetch("/mcp-auth/token", form({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: first.client_id, scope: "read jobs documents pursuits strategy" }));
    const { access_token } = await res.json();
    const list = (await request(t, access_token, "tools/list")).result.tools.map((x: { name: string }) => x.name);
    for (const [permission, names] of Object.entries(access)) {
      for (const name of names) expect(list.includes(name)).toBe(key === permission);
    }
    for (const name of ["jobs", "companies", "documents", "pursuits"]) {
      const got = await request(t, access_token, "tools/call", { name });
      expect(got.result.isError).toBe(!list.includes(name));
    }
    const { chats } = await a.as.query(api.mcpAuth.connected, {});
    expect(chats[0].permissions).toEqual(key ? [key] : []);
  }
  const denied = await connect(t, a.as, []);
  const hidden = await request(t, denied.access_token, "tools/call", { name: "get_context", arguments: { task: "role", jobId: "any" } });
  expect(hidden.result.isError).toBe(true);
});

test("positioning needs a separate approval and consent; citations must still match visible work", async () => {
  const t = convexTest(schema, modules);
  const a = await person(t, "ALPHA");
  const base = await connect(t, a.as);
  const plus = await connect(t, a.as, ["strategy"]);
  const { direction, narrativeId } = await t.run(async (ctx) => {
    const narrativeId = (await ctx.db.query("narratives").first())!._id;
    const direction = await ctx.db.insert("items", {
      workspaceId: a.workspaceId, status: "approved", kind: "direction", at: 1,
      sources: [{ narrativeId, version: 1, quotes: ["billing rebuild", "bogus metric"] }],
      data: { name: "Engineering", detailStatus: "approved", detail: { positioning: "Billing specialist", targetTitles: ["Manager"], vocabulary: ["payments"], carriesOver: [], reframe: [], titleMap: [] } },
    });
    return { direction, narrativeId };
  });
  const uri = `careerbot://directions/${direction}`;
  const get = (token: string) => request(t, token, "resources/read", { uri });
  expect((await get(base.access_token)).error.code).toBe(-32002);
  expect(await call(t, base.access_token, "get_briefing")).not.toContain("Billing specialist");
  expect(await call(t, base.access_token, "get_context", { task: "role", direction })).not.toContain("Billing specialist");
  expect(await call(t, plus.access_token, "get_context", { task: "role", direction })).toContain("Billing specialist");
  expect(JSON.parse((await get(plus.access_token)).result.contents[0].text).sources).toEqual([{ narrativeId, version: 1, quotes: ["billing rebuild"] }]);
  await t.run((ctx) => ctx.db.patch(narrativeId, { version: 2, body: "A different project." }));
  expect(JSON.parse(await call(t, plus.access_token, "get_direction", { direction: "Engineering" })).sources).toEqual([]);
  await t.run(async (ctx) => {
    const d = await ctx.db.get(direction);
    if (d?.kind === "direction") await ctx.db.patch(direction, { data: { ...d.data, detailStatus: "proposed" } });
  });
  expect((await get(plus.access_token)).error.code).toBe(-32002);
  expect(await call(t, plus.access_token, "get_briefing")).not.toContain("Billing specialist");
});

test("a code works once, only with its verifier, client and address", async () => {
  const t = convexTest(schema, modules);
  const ada = await person(t, "ALPHA");
  const { client_id, code } = await connect(t, ada.as);
  const again = await t.fetch("/mcp-auth/token", form({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: CLAUDE }));
  expect(again.status).toBe(400);
  expect(((await again.json()) as { error: string }).error).toBe("invalid_grant");

  const to = new URL(await ada.as.mutation(api.mcpAuth.allow, { clientId: client_id, redirectUri: CLAUDE, challenge: await sha256(verifier), method: "S256" }));
  const wrong = await t.fetch("/mcp-auth/token", form({ grant_type: "authorization_code", code: to.searchParams.get("code")!, code_verifier: "w".repeat(50), client_id, redirect_uri: CLAUDE }));
  expect(wrong.status).toBe(400);
});

test("refreshing replaces access; disconnect blocks reads and token renewal", async () => {
  const t = convexTest(schema, modules);
  const ada = await person(t, "ALPHA");
  const first = await connect(t, ada.as);
  const res = await t.fetch("/mcp-auth/token", form({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: first.client_id }));
  const next = (await res.json()) as { access_token: string; refresh_token: string };
  expect(next.refresh_token).not.toBe(first.refresh_token);
  expect((await rpc(t, first.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  expect((await rpc(t, next.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

  const { chats } = await ada.as.query(api.mcpAuth.connected, {});
  expect(chats.map((c) => c.name)).toEqual(["Claude"]);
  await ada.as.mutation(api.mcpAuth.disconnect, { id: chats[0].id });
  const after = await rpc(t, next.access_token, { jsonrpc: "2.0", id: 1, method: "ping" });
  expect(after.status).toBe(401);
  expect(after.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  expect((await rpc(t, next.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_context", arguments: { task: "interview", pursuitId: "a" } } })).status).toBe(401);
  expect((await t.fetch("/mcp-auth/token", form({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: first.client_id }))).status).toBe(400);
});

const renew = (t: T, client_id: string, refresh_token: string) => t.fetch("/mcp-auth/token", form({ grant_type: "refresh_token", client_id, refresh_token }));
const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

test("only authentic replays revoke a whole token family, including after multiple rotations", async () => {
  const t = convexTest(schema, modules);
  const ada = await person(t, "ALPHA");
  for (const replayFirst of [true, false]) {
    const first = await connect(t, ada.as);
    const second = await (await renew(t, first.client_id, first.refresh_token)).json();
    const third = await (await renew(t, first.client_id, second.refresh_token)).json();
    expect((await renew(t, first.client_id, second.refresh_token + "x")).status).toBe(400);
    expect((await rpc(t, third.access_token, ping)).status).toBe(200);
    expect((await renew(t, first.client_id, replayFirst ? first.refresh_token : second.refresh_token)).status).toBe(400);
    expect((await rpc(t, third.access_token, ping)).status).toBe(401);
    expect((await renew(t, first.client_id, third.refresh_token)).status).toBe(400);
  }
});

test("legacy grants rotate with no extra access and expire after 90 days without renewal", async () => {
  vi.useFakeTimers();
  try {
    const t = convexTest(schema, modules);
    const { workspaceId, userId } = await person(t, "ALPHA");
    await t.run(async (ctx) => {
      for (const token of ["renew", "idle", "cleanup"]) await ctx.db.insert("mcpGrants", {
        workspaceId, userId, clientId: "cbc_old", clientName: "Legacy", accessHash: await sha256(token + "access"),
        accessUntil: Date.now() + 3600000, refreshHash: await sha256(token), at: Date.now(),
      });
    });
    vi.advanceTimersByTime(89 * 86400000);
    const renewed = await (await renew(t, "cbc_old", "renew")).json();
    const tools = await request(t, renewed.access_token, "tools/list");
    expect(tools.result.tools.map((tool: { name: string }) => tool.name)).not.toContain("jobs");
    vi.advanceTimersByTime(2 * 86400000);
    expect((await renew(t, "cbc_old", "idle")).status).toBe(400);
    await t.mutation(internal.mcpAuth.forgetUnused, {});
    expect(await t.run((ctx) => ctx.db.query("mcpGrants").collect())).toHaveLength(1);
    expect((await renew(t, "cbc_old", renewed.refresh_token)).status).toBe(200);
  } finally {
    vi.useRealTimers();
  }
});

test("unapproved registrations never take shared slots or rows from another chat", async () => {
  const t = convexTest(schema, modules);
  const { as } = await person(t, "ALPHA");
  for (let i = 0; i < 32; i++) {
    const response = await t.fetch("/mcp-auth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["http://localhost:4010/cb"], client_name: "App " + i }) });
    expect(response.status).toBe(201);
  }
  expect(await t.run((ctx) => ctx.db.query("mcpClients").first())).toBeNull();
  const { client_id } = await connect(t, as);
  expect(await as.query(api.mcpAuth.request, { clientId: client_id + "bad", redirectUri: CLAUDE })).toBeNull();
  expect(await as.query(api.mcpAuth.request, { clientId: client_id, redirectUri: CLAUDE })).toMatchObject({ name: "Claude" });
});

test("bounded MCP work honors independent grants, fails whole oversized batches and preserves notifications", async () => {
  vi.useFakeTimers();
  try {
    const t = convexTest(schema, modules);
    const { as } = await person(t, "ALPHA");
    const one = (await connect(t, as)).access_token;
    const two = (await connect(t, as)).access_token;
    expect((await rpc(t, one, Array(11).fill(ping))).status).toBe(400);
    expect((await rpc(t, one, { ...ping, params: { arguments: "x".repeat(33_000) } })).status).toBe(400);
    expect((await rpc(t, one, { ...ping, params: { arguments: "é".repeat(33_000) } })).status).toBe(413);
    for (const path of ["/mcp-auth/token", "/mcp-auth/register"]) expect((await t.fetch(path, { method: "POST", body: "é".repeat(9000) })).status).toBe(413);
    const before = await as.query(api.mcpAuth.connected, {});
    expect(before.chats.every((c) => c.usedAt === null)).toBe(true);
    for (let i = 0; i < 11; i++) expect((await rpc(t, one, Array(10).fill(ping))).status).toBe(200);
    const concurrent = await Promise.all([rpc(t, one, Array(10).fill(ping)), rpc(t, one, Array(10).fill(ping))]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([200, 429]);
    expect((await rpc(t, two, { method: "notifications/initialized", jsonrpc: "2.0" })).status).toBe(202);
    vi.advanceTimersByTime(60000);
    const response = await rpc(t, one, [null, { ...ping, id: 2, method: "prompts/get", params: { name: "record_gaps", arguments: { focus: "x".repeat(8001) } } }, ping]);
    expect(await response.json()).toMatchObject([{ error: { code: -32600 } }, { error: { code: -32602 } }, { result: {} }]);
  } finally {
    vi.useRealTimers();
  }
});

test("a failed read is isolated from other messages and discloses no internal error", async () => {
  const t = convexTest({ schema, modules, transactionLimits: { bytesRead: 12000 } });
  const { as, workspaceId } = await person(t, "ALPHA");
  const { access_token } = await connect(t, as);
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId, kind: "career", title: "Private", body: "sensitive".repeat(4000), version: 1, updatedAt: 1 }));
  const response = await rpc(t, access_token, [{ ...ping, id: 2, method: "tools/call", params: { name: "stories" } }, ping]);
  expect(await response.json()).toEqual([
    { jsonrpc: "2.0", id: 2, error: { code: -32603, message: "CareerBot could not complete that request." } },
    { jsonrpc: "2.0", id: 1, result: {} },
  ]);
});

test("a response beyond the transport budget is an explicit error rather than a partial narrative", async () => {
  const t = convexTest(schema, modules);
  const { as, workspaceId } = await person(t, "ALPHA");
  const { access_token } = await connect(t, as);
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId, kind: "goals", title: "Later", body: "Ambition ".repeat(50000), version: 1, updatedAt: 1 }));
  const excess = await request(t, access_token, "tools/call", { name: "goals" });
  expect(excess.error.code).toBe(-32001);
  const single = await request(t, access_token, "resources/read", { uri: "careerbot://goals" });
  expect(single.result.contents[0].text).toContain("Ambition ".repeat(50000));
});

test("a person who leaves the workspace, or is suspended, reads nothing more", async () => {
  const t = convexTest(schema, modules);
  const ada = await person(t, "ALPHA");
  const bea = await person(t, "BRAVO");
  const adas = await connect(t, ada.as);
  const beas = await connect(t, bea.as);
  await t.run(async (ctx) => {
    await ctx.db.insert("suspensions", { userId: ada.userId, at: Date.now(), by: bea.userId, allowanceBefore: null });
    const m = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", bea.userId)).unique();
    await ctx.db.delete(m!._id);
  });
  expect((await rpc(t, adas.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  expect((await rpc(t, beas.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
});

test("only Claude's and ChatGPT's addresses can register", async () => {
  expect(allowedRedirect(CLAUDE)).toBe(true);
  expect(allowedRedirect("http://localhost:3118/callback")).toBe(true);
  expect(allowedRedirect("http://127.0.0.1:5555/callback")).toBe(true);
  expect(allowedRedirect("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
  expect(allowedRedirect("https://chatgpt.com/connector/oauth/abc_123")).toBe(true);
  expect(allowedRedirect("https://evil.example.com/callback")).toBe(false);
  expect(allowedRedirect("https://claude.ai.evil.example.com/api/mcp/auth_callback")).toBe(false);
  expect(allowedRedirect("http://localhost.evil.example.com/callback")).toBe(false);
  const t = convexTest(schema, modules);
  const reg = await t.fetch("/mcp-auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://evil.example.com/cb"] }) });
  expect(reg.status).toBe(400);
});

test("an access token lasts an hour; a code goes only to the client and address it was given for", async () => {
  vi.useFakeTimers();
  try {
    const t = convexTest(schema, modules);
    const ada = await person(t, "ALPHA");
    const { client_id, access_token } = await connect(t, ada.as);
    vi.advanceTimersByTime(61 * 60_000);
    expect((await rpc(t, access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);

    const to = new URL(await ada.as.mutation(api.mcpAuth.allow, { clientId: client_id, redirectUri: CLAUDE, challenge: await sha256(verifier), method: "S256" }));
    const code = to.searchParams.get("code")!;
    const other = await t.fetch("/mcp-auth/token", form({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: "cbc_someone_else", redirect_uri: CLAUDE }));
    expect(other.status).toBe(400);
  } finally {
    vi.useRealTimers();
  }
});

test("a client someone connected is kept; one nobody connected goes after a day", async () => {
  vi.useFakeTimers();
  try {
    const t = convexTest(schema, modules);
    const ada = await person(t, "ALPHA");
    const { client_id } = await connect(t, ada.as);
    const { chats } = await ada.as.query(api.mcpAuth.connected, {});
    await ada.as.mutation(api.mcpAuth.disconnect, { id: chats[0].id });
    await t.fetch("/mcp-auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE] }) });
    vi.advanceTimersByTime(25 * 60 * 60_000);
    await t.mutation(internal.mcpAuth.forgetUnused, {});
    const left = await t.run((ctx) => ctx.db.query("mcpClients").collect());
    expect(left.map((c) => c.clientId)).toEqual([":" + await sha256(client_id)]);
  } finally {
    vi.useRealTimers();
  }
});

test("each discovery URL accepts a browser preflight", async () => {
  const t = convexTest(schema, modules);
  for (const type of ["oauth-authorization-server", "openid-configuration"]) {
    for (const path of [`/.well-known/${type}/mcp-auth`, `/mcp-auth/.well-known/${type}`]) {
      const response = await t.fetch(path, { method: "OPTIONS" });
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-methods")).toContain("GET");
    }
  }
});

test("repeated choices grant a permission just once and cleanup drains both queues past a page", async () => {
  vi.useFakeTimers();
  try {
    const t = convexTest(schema, modules);
    const { as, workspaceId, userId } = await person(t, "ALPHA");
    const { client_id } = await connect(t, as, ["jobs", "jobs"]);
    expect((await as.query(api.mcpAuth.connected, {})).chats[0].permissions).toEqual(["jobs"]);
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("mcpClients", { clientId: `old${i}`, name: "Unused", redirectUris: [CLAUDE], at: 1 });
        await ctx.db.insert("mcpCodes", { workspaceId, userId, codeHash: String(i), clientId: client_id, redirectUri: CLAUDE, challenge: "unused", until: 1 });
      }
    });
    await t.mutation(internal.mcpAuth.forgetUnused, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.query("mcpCodes").first())).toBeNull();
    expect((await t.run((ctx) => ctx.db.query("mcpClients").collect())).map((c) => c.clientId)).toEqual([":" + await sha256(client_id)]);
  } finally {
    vi.useRealTimers();
  }
});

test("a copy running its own Convex advertises its Convex address", async () => {
  process.env.CONVEX_SITE_URL = "https://convex-site.example.org";
  const t = convexTest(schema, modules);
  const resource = (await (await t.fetch("/.well-known/oauth-protected-resource/mcp")).json()) as { resource: string; authorization_servers: string[] };
  expect(resource).toMatchObject({ resource: "https://convex-site.example.org/mcp", authorization_servers: ["https://convex-site.example.org/mcp-auth"] });
});
