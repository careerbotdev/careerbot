import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { seedModelPrices } from "./modelPrices.testing";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

// With facts off, reading a repository gives the project its story (theirs to edit) instead of facts.
vi.mock("./factsSwitch", () => ({ factsOn: () => false }));

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "66".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const REPO: Record<string, string> = { "README.md": "# Trail\nTrail maps for hikers.", "docs/PRD.md": "Offline maps; share routes." };

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", key.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
  await t.mutation(internal.githubApp.save, { appId: 42, slug: "careerbot-dev", clientId: "Iv1.abc", owner: "owner", sealedPem: await seal(pem), sealedClientSecret: await seal("cs"), sealedWebhookSecret: await seal("wh") });
  const sealed = await seal("sk-or-test");
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    await ctx.db.insert("aiSettings", { workspaceId: w, task: "projects", model: "test/model" });
    await ctx.db.insert("githubInstalls", { workspaceId: w, installationId: 77, account: "octo", selection: "selected", settingsUrl: "https://github.com/settings/installations/77", at: 0 });
    await ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey: "acme", data: { employer: "Acme", title: "Head of CS", start: "2021-01" }, sources: [], at: 0 });
    return { u, w };
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  // Which reply each call asked for: the story, or the summary and stack alone.
  const sent: { system: string; user: string; asks: "story" | "details" | "facts" }[] = [];
  let reply: (n: number) => unknown = () => ({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const p = url.pathname;
      if (url.host === "openrouter.ai") {
        const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
        const system = body.messages[0].content;
        sent.push({ system, user: body.messages[1].content, asks: system.includes("and the project's story") ? "story" : system.includes("and its stack.") ? "details" : "facts" });
        return Response.json({ choices: [{ message: { content: JSON.stringify(reply(sent.length - 1)) } }], usage: { cost: 0.002 } });
      }
      if (p === "/app/installations/77/access_tokens") return Response.json({ token: "ghs_read" });
      if (p === "/repos/octo/trail") return Response.json({ full_name: "octo/trail", name: "trail", html_url: "https://github.com/octo/trail", private: false, fork: false, description: "Trail maps", default_branch: "main" });
      if (p === "/repos/octo/trail/languages") return Response.json({ TypeScript: 10 });
      if (p === "/repos/octo/trail/git/trees/main") return Response.json({ tree: Object.entries(REPO).map(([path, text]) => ({ path, type: "blob", size: text.length })), truncated: false });
      if (p === "/repos/octo/trail/commits") return Response.json([{ commit: { author: { name: "Octo", date: "2026-08-10T00:00:00Z" }, message: "Share routes" }, author: { login: "octo" } }]);
      const file = p.match(/^\/repos\/octo\/trail\/contents\/(.+)$/);
      if (file && REPO[decodeURIComponent(file[1])] !== undefined) return new Response(REPO[decodeURIComponent(file[1])]);
      return new Response("not found", { status: 404 });
    }),
  );
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const read = async () => {
    await asA.mutation(api.projects.read, { repos: ["octo/trail"] });
    await settle();
  };
  const stories = () => t.run(async (ctx) => (await ctx.db.query("narratives").collect()).filter((n) => n.projectKey));
  const items = () => asA.query(api.extract.items, {});
  return { t, w, asA, sent, read, settle, stories, items, setReply: (r: (n: number) => unknown) => (reply = r) };
}

const STORY = "I built Trail, offline trail maps for hikers.\n\nI wrote the plan for offline maps and route sharing.";

test("with facts off, reading a repository writes the project's story and no facts; reading it again keeps the story as they left it", async () => {
  const { asA, sent, read, stories, items, setReply } = await setup();
  setReply(() => ({ summary: "Trail maps for hikers, offline.", stack: ["TypeScript"], story: STORY, facts: [{ text: "Built Trail.", files: ["README.md"] }] }));
  await read();
  expect(sent.map((s) => s.asks)).toEqual(["story"]);
  expect((await items()).filter((i) => i.kind === "fact")).toEqual([]);
  expect((await items()).find((i) => i.kind === "project")).toMatchObject({ status: "proposed", data: { summary: "Trail maps for hikers, offline.", stack: ["TypeScript"] } });
  const [story] = await stories();
  expect(story).toMatchObject({ kind: "career", title: "trail", body: STORY, version: 1, projectKey: "github:octo/trail" });
  expect((await asA.query(api.narratives.list, {})).map((n) => n.projectKey)).toEqual(["github:octo/trail"]);

  // They edit it; a later read asks only for the summary and stack, and the story stays theirs.
  await asA.mutation(api.narratives.save, { id: story._id, title: "Trail", body: "I made Trail for my hiking club." });
  setReply(() => ({ summary: "Something else", stack: [], story: "A different story." }));
  await read();
  expect(sent.slice(1).map((s) => s.asks)).toEqual(["details"]);
  expect((await stories()).map((n) => [n.title, n.body, n.version])).toEqual([["Trail", "I made Trail for my hiking club.", 2]]);
  expect((await items()).filter((i) => i.kind === "fact")).toEqual([]);
});

test("a repository read in parts builds one story, each part given the story so far", async () => {
  const docs = Array.from({ length: 5 }, (_, n) => `docs/plan-${n}.md`);
  for (const d of docs) REPO[d] = `# ${d}\n`.padEnd(39_000, "x");
  try {
    const { sent, read, stories, setReply } = await setup();
    setReply((n) => ({ summary: "Trail", stack: [], story: `Story after part ${n + 1}.` }));
    await read();
    expect(sent.length).toBeGreaterThan(1);
    expect(sent[0].user).not.toContain("The story so far");
    expect(sent[1].user).toContain("The story so far, from the parts before:\nStory after part 1.");
    expect((await stories()).map((s) => s.body)).toEqual([`Story after part ${sent.length}.`]);
  } finally {
    for (const d of docs) delete REPO[d];
  }
});

test("with facts off, linking an approved project to a role starts no look for the same work", async () => {
  const { t, asA, read, items, setReply } = await setup();
  setReply(() => ({ summary: "Trail", stack: [], story: STORY }));
  await read();
  const project = (await items()).find((i) => i.kind === "project")!;
  await asA.mutation(api.extract.review, { id: project.id, status: "approved" });
  await asA.mutation(api.projects.link, { id: project.id, roleKey: "acme" });
  expect(await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).filter((j) => j.kind === "sameWork"))).toEqual([]);
});

test("the backfill gives each approved project without a story one, and run again queues nothing", async () => {
  const { t, w, sent, settle, stories, items, setReply } = await setup();
  await t.run(async (ctx) => {
    // Named by them: the story takes the project's name.
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey: "github:octo/trail", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail", private: false, languages: [], commits: 1, summary: "Mine.", edited: true }, sources: [], at: 0 });
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "proposed", projectKey: "github:octo/other", data: { name: "Other", repo: "octo/other", url: "https://github.com/octo/other", private: false, languages: [], commits: 1 }, sources: [], at: 0 });
  });
  setReply(() => ({ summary: "Trail maps.", stack: [], story: STORY }));
  expect(await t.mutation(internal.projects.backfillStories, {})).toEqual({ queued: 1, skipped: 0 });
  // Queued and not yet run: a second run doesn't queue it twice.
  expect(await t.mutation(internal.projects.backfillStories, { workspaceId: w })).toEqual({ queued: 0, skipped: 0 });
  await settle();
  expect((await stories()).map((s) => [s.title, s.projectKey])).toEqual([["Trail", "github:octo/trail"]]);
  // What they approved stays: the summary isn't replaced.
  const approved = (await items()).flatMap((i) => (i.kind === "project" && i.status === "approved" ? [i.data.summary] : []));
  expect(approved).toEqual(["Mine."]);
  expect(await t.mutation(internal.projects.backfillStories, {})).toEqual({ queued: 0, skipped: 0 });
  await settle();
  expect(sent).toHaveLength(1);
  expect(await stories()).toHaveLength(1);
});
