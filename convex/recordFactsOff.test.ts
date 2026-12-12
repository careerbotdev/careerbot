import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { freshLook } from "./freshLook";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

// The record side with facts switched off (convex/factsSwitch): a story read proposes roles and context only, the
// fresh look it takes cites the story's own words, and the fact-only actions are refused.
vi.mock("./factsSwitch", () => ({ factsOn: () => false }));

const modules = import.meta.glob("./**/*.ts");
const modelReply = (content: unknown) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.001 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "44".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const BODY = "At Acme I rebuilt onboarding from scratch, and churn fell from 9% to 4% in two quarters. I hold a PMP from PMI.";

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const u = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    for (const task of ["extract", "insights", "skills"] as const) await ctx.db.insert("aiSettings", { workspaceId: w, task, model: "test/model" });
    return u;
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  const story = await asA.mutation(api.narratives.create, { kind: "career", title: "Acme", body: BODY });
  // Each step answers by its own prompt: the read, the insights look and the skills gathering.
  const replies = (id: Id<"narratives">) => ({
    read: {
      roles: [{ key: "acme-cs", employer: "Acme", title: "Head of CS", quotes: ["At Acme"] }],
      // A model that still writes facts: they're ignored.
      facts: [{ roleKey: "acme-cs", text: "Cut churn from 9% to 4%", quotes: ["churn fell"] }],
      context: [{ roleKey: "acme-cs", text: "Onboarding had no owner", quotes: [] }],
    },
    insights: {
      insights: [
        { text: "You fix retention at its root.", quotes: [{ story: id, quote: "churn fell from 9% to 4% in two quarters" }] },
        // Words the story never says: nothing to rest on, so it's dropped.
        { text: "You doubled revenue.", quotes: [{ story: id, quote: "doubled revenue every year" }] },
      ],
    },
    skills: {
      items: [{ id: "", kind: "certification", name: "PMP", group: "Project management", from: { roles: [], projects: [] }, quotes: [{ story: id, quote: "I hold a PMP from PMI" }], lowValue: "", issuer: "PMI", earned: "", sameAs: "", sameWhy: "" }],
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const system = String(JSON.parse(String(init?.body)).messages[0].content);
      const r = replies(story);
      return modelReply(system.startsWith("You gather") ? r.skills : system.startsWith("You are a great career editor") ? r.insights : r.read);
    }),
  );
  const items = () => t.run(async (ctx) => ctx.db.query("items").collect());
  return { t, asA, story, items };
}

test("a story read proposes roles and context, no facts, and its fresh look cites the story's own words", async () => {
  const { t, asA, story, items } = await setup();
  await asA.mutation(api.extract.start, { narrativeId: story });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const all = await items();
  expect(all.filter((i) => i.kind === "fact")).toEqual([]);
  expect(all.filter((i) => i.kind === "role" && i.status === "proposed")).toHaveLength(1);
  expect(all.filter((i) => i.kind === "context")).toHaveLength(1);
  // The read took a fresh look on its own: one insight, resting on the story's words at this version; the made-up one
  // is dropped.
  const insights = all.filter((i) => i.kind === "insight");
  expect(insights.map((i) => i.data)).toEqual([{ text: "You fix retention at its root.", factIds: [] }]);
  expect(insights[0].sources).toEqual([{ narrativeId: story, version: 1, quotes: ["churn fell from 9% to 4% in two quarters"] }]);
  // A certification is found in the story itself.
  const pmp = all.find((i) => i.kind === "certification");
  expect(pmp?.sources).toEqual([{ narrativeId: story, version: 1, quotes: ["I hold a PMP from PMI"] }]);
  // Review shows no fact surfaces, and the insight is built on the quote.
  const summary = await asA.query(api.review.summary, {});
  expect(summary.groups.find((g) => g.kind === "facts")?.label).toBe("From your stories");
  expect(summary.groups.map((g) => g.kind)).not.toContain("rewrites");
  const facts = await asA.query(api.review.items, { kind: "facts" });
  expect(facts.cards.map((c) => c.type)).toEqual(["role"]);
  const cards = await asA.query(api.review.items, { kind: "insights" });
  expect(cards.cards[0].sources).toMatchObject([{ kind: "quote", text: "churn fell from 9% to 4% in two quarters", from: "Acme story" }]);
  // Rejecting the story sets the waiting insight aside, and the approved certification stops counting with it.
  await asA.mutation(api.extract.review, { id: pmp!._id, status: "approved" });
  await asA.mutation(api.sources.reject, { source: { narrativeId: story } });
  expect((await items()).find((i) => i.kind === "insight")?.status).toBe("setAside");
  const skills = await asA.query(api.skills.list, {});
  expect(skills.items.find((s) => s.name === "PMP")).toMatchObject({ counts: false, blockedBy: ["Acme story"] });
});

test("approving a role or a project takes the fresh look; the review step is done once a story is read", async () => {
  const open = { stories: {}, projects: {}, approvedFacts: 0 };
  expect(freshLook([{ kind: "role", narrativeId: "n", was: "proposed", to: "approved" }], open)).toEqual({ gathers: true, insights: true });
  expect(freshLook([{ kind: "project", projectKey: "p", was: "proposed", to: "approved" }], open)).toEqual({ gathers: true, insights: true });
  expect(freshLook([{ kind: "role", narrativeId: "n", was: "proposed", to: "rejected" }], open)).toEqual({ gathers: false, insights: false });
  const { t, asA, story } = await setup();
  expect((await asA.query(api.today.setup, {})).steps.review.done).toBe(false);
  await asA.mutation(api.extract.start, { narrativeId: story });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await asA.query(api.today.setup, {})).steps.review).toMatchObject({ done: true, detail: "Story read" });
});

test("fact-only actions are refused with a plain message", async () => {
  const { t, asA, story } = await setup();
  await asA.mutation(api.extract.start, { narrativeId: story });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const off = /Facts are switched off/;
  await expect(asA.mutation(api.extract.addFact, { roleKey: "acme-cs", text: "Ran the night shift" })).rejects.toThrow(off);
  await expect(asA.mutation(api.duplicates.start, {})).rejects.toThrow(off);
  await expect(asA.mutation(api.combine.start, { ids: [] })).rejects.toThrow(off);
  await expect(asA.mutation(api.storyUpdate.start, { id: story })).rejects.toThrow(off);
  expect(await asA.query(api.storyUpdate.forStory, { id: story })).toBeNull();
});
