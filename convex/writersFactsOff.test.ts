import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { seedModelPrices } from "./modelPrices.testing";
import { FACTS_OFF } from "./recordContext";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

// Facts switched off: every writer works from their stories alone.
vi.mock("./factsSwitch", () => ({ factsOn: () => false }));

const modules = import.meta.glob("./**/*.ts");
const reply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "77".repeat(32);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const STORY_BODY = "At Acme I cut churn by a fifth in one year, and ran 40 implementations for mid-market customers.";

// One workspace with a role and a story, and no facts at all; a pursuit of a posting at Beta.
async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    for (const task of ["resume", "letter", "ask", "extract"] as const) await ctx.db.insert("aiSettings", { workspaceId: w, task, model: "test/model" });
    return { u, w };
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  const ids = await t.run(async (ctx) => {
    const roleId = await ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey: "acme", sources: [], at: 0, data: { employer: "Acme", title: "Head of CS", start: "2021-01" } });
    const storyId = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "My career", body: STORY_BODY, version: 1, updatedAt: 0 });
    await ctx.db.insert("narrativeVersions", { workspaceId: w, narrativeId: storyId, version: 1, title: "My career", body: STORY_BODY, at: 0 });
    const c = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const postingId = await ctx.db.insert("postings", { workspaceId: w, companyId: c, provider: "lever", externalId: "1", url: "https://jobs.lever.co/beta/1", title: "Onboarding Manager", remote: false, firstSeen: 0, lastSeen: 0 });
    await ctx.db.insert("postingTexts", { workspaceId: w, postingId, text: "Run onboarding for mid-market customers." });
    return { roleId, storyId, postingId };
  });
  // Runs what's scheduled with the model replying `content`; returns the user messages sent to it.
  const run = async (content: unknown) => {
    const f = vi.fn(async () => reply(content));
    vi.stubGlobal("fetch", f);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return f.mock.calls.map((c) => (JSON.parse((c as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] }).messages[1].content);
  };
  const facts = () => t.run(async (ctx) => (await ctx.db.query("items").collect()).filter((i) => i.kind === "fact").length);
  return { t, w, asA, run, facts, ...ids };
}

test("with facts off, a base resume and a cover letter are written from a story alone, each line and paragraph quoting it", async () => {
  const { t, asA, run, facts, storyId, postingId } = await setup();
  const cites = (quote: string) => [{ story: storyId, quote }];
  const source = (quote: string) => [{ narrativeId: storyId, version: 1, quotes: [quote] }];

  await asA.mutation(api.resume.start, {});
  const [resumePrompt] = await run({
    summary: "A CS lead.", summaryQuotes: [{ story: storyId, quote: "cut churn by a fifth" }],
    experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by a fifth in a year.", quotes: cites("cut churn by a fifth") }, { text: "Ran 40 implementations.", quotes: cites("ran 40 implementations") }] }],
    skills: [],
  });
  expect(resumePrompt).toContain(STORY_BODY);
  const resume = await t.run(async (ctx) => (await ctx.db.query("resumes").collect())[0]);
  const doc = resume.doc!;
  expect(doc.experience[0].bullets.map((b) => [b.text, b.factIds, b.sources])).toEqual([
    ["Cut churn by a fifth in a year.", [], source("cut churn by a fifth")],
    ["Ran 40 implementations.", [], source("ran 40 implementations")],
  ]);
  // A letter goes with the resume tailored to the role: here, the base resume's words.
  await t.run(async (ctx) => ctx.db.insert("resumes", { workspaceId: resume.workspaceId, doc, model: "m", posting: "Onboarding Manager", postingId, at: 2 }));

  const pursuitId = await asA.mutation(api.pursuits.start, { postingId });
  await asA.mutation(api.letters.write, { pursuitId });
  const [letterPrompt] = await run({ paragraphs: [{ text: "I cut churn by a fifth at Acme.", quotes: cites("cut churn by a fifth") }, { text: "Thanks, Sam", framing: true, quotes: [] }] });
  expect(letterPrompt).toContain(STORY_BODY);
  const letters = await asA.query(api.letters.forPursuit, { pursuitId });
  expect(letters.versions[0].paragraphs).toEqual([{ text: "I cut churn by a fifth at Acme.", factIds: [], sources: source("cut churn by a fifth") }, { text: "Thanks, Sam", factIds: [] }]);
  expect(await facts()).toBe(0);
});

test("with facts off, something new said in Ask becomes a note story and is never read into facts", async () => {
  const { t, w, asA, run, facts, postingId } = await setup();
  const pursuitId = await asA.mutation(api.pursuits.start, { postingId });
  const said = "Do I mention that I also ran the Zendesk migration at Acme?";
  await asA.mutation(api.ask.ask, { pursuitId, text: said });
  await run({ answer: "Yes, once it's in your record.", framing: true, quotes: [], learned: ["ran the Zendesk migration at Acme"] });
  expect((await asA.query(api.ask.conversation, { pursuitId })).messages[0].learned).toBe(true);
  const [notes, extracts] = await t.run(async (ctx) => [
    (await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", w).eq("kind", "note")).collect()).map((n) => n.body),
    (await ctx.db.query("jobs").collect()).filter((j) => j.kind === "extract").length,
  ]);
  expect(notes).toEqual([said]);
  expect(extracts).toBe(0);
  expect(await facts()).toBe(0);
});

test("with facts off, Add a line and Add what's new refuse: the stories are the record", async () => {
  const { t, asA, run, storyId, roleId } = await setup();
  await asA.mutation(api.resume.start, {});
  await run({ summary: "A CS lead.", summaryQuotes: [{ story: storyId, quote: "cut churn by a fifth" }], experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by a fifth.", quotes: [{ story: storyId, quote: "cut churn by a fifth" }] }] }], skills: [] });
  const resume = await t.run(async (ctx) => (await ctx.db.query("resumes").collect())[0]);
  await expect(asA.mutation(api.resume.addLine, { id: resume._id, factId: roleId })).rejects.toThrow(FACTS_OFF);
  await expect(asA.mutation(api.resume.whatsNew, {})).rejects.toThrow(FACTS_OFF);
});

test("their goals in their own words reach the resume and letter writers with no direction approved, and nothing quotes them", async () => {
  const { t, w, asA, run, storyId, postingId } = await setup();
  const GOALS = "Next I want to move into solutions engineering at climate software companies, remote.";
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "goals", title: "What I want next", body: GOALS, version: 1, updatedAt: 0 }));
  expect(await t.run(async (ctx) => (await ctx.db.query("items").collect()).filter((i) => i.kind === "direction").length)).toBe(0);

  await asA.mutation(api.resume.start, {});
  const [resumePrompt] = await run({
    summary: "A CS lead moving into solutions engineering.", summaryQuotes: [{ story: storyId, quote: "cut churn by a fifth" }],
    // A line that tries to quote the goals rests on nothing it can cite, so it's dropped.
    experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by a fifth.", quotes: [{ story: storyId, quote: "cut churn by a fifth" }] }, { text: "Wants climate work.", quotes: [{ story: storyId, quote: "climate software companies" }] }] }],
    skills: [],
  });
  expect(resumePrompt).toContain(GOALS);
  const resume = await t.run(async (ctx) => (await ctx.db.query("resumes").collect())[0]);
  expect(resume.doc!.experience[0].bullets.map((b) => b.text)).toEqual(["Cut churn by a fifth."]);

  await t.run(async (ctx) => ctx.db.insert("resumes", { workspaceId: w, doc: resume.doc, model: "m", posting: "Onboarding Manager", postingId, at: 2 }));
  const pursuitId = await asA.mutation(api.pursuits.start, { postingId });
  await asA.mutation(api.letters.write, { pursuitId });
  const [letterPrompt] = await run({ paragraphs: [{ text: "I cut churn by a fifth at Acme.", quotes: [{ story: storyId, quote: "cut churn by a fifth" }] }] });
  expect(letterPrompt).toContain(GOALS);
});
