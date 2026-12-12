import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// Sign-up to a first pursuit (funnel.ts): when each workspace first reached each step, kept once, and filled in for
// workspaces from before it was kept.

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2026, 9, 30, 12);
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const [a, b] = await t.run(async (ctx) => {
    const a = await ctx.db.insert("users", { email: "a@example.com" });
    const b = await ctx.db.insert("users", { email: "b@example.com" });
    return [
      { u: a, w: await ensureWorkspace(ctx, a) },
      { u: b, w: await ensureWorkspace(ctx, b) },
    ];
  });
  return { t, a: { ...a, as: t.withIdentity({ subject: `${a.u}|s` }) }, b: { ...b, as: t.withIdentity({ subject: `${b.u}|s` }) } };
}

const stepsOf = (t: TestConvex<typeof schema>, workspaceId: Id<"workspaces">) =>
  t.run(async (ctx) => Object.fromEntries((await ctx.db.query("funnel").collect()).filter((r) => r.workspaceId === workspaceId).map((r) => [r.step, r.at])));

test("a first story is kept when it first has words in it, once: later stories don't move it, and each workspace has its own", async () => {
  const { t, a, b } = await setup();
  await a.as.mutation(api.narratives.create, { kind: "career", title: "Acme", body: "  " });
  expect(await stepsOf(t, a.w)).toEqual({});

  vi.setSystemTime(NOW + DAY);
  await a.as.mutation(api.narratives.create, { kind: "career", title: "Beta", body: "I ran sales." });
  vi.setSystemTime(NOW + 2 * DAY);
  const id = await a.as.mutation(api.narratives.create, { kind: "career", title: "Gamma", body: "I led support." });
  await a.as.mutation(api.narratives.save, { id, title: "Gamma", body: "I led support for three years." });
  expect(await stepsOf(t, a.w)).toEqual({ firstStory: NOW + DAY });
  expect(await t.run((ctx) => ctx.db.query("funnel").collect())).toHaveLength(1);

  await b.as.mutation(api.narratives.create, { kind: "career", title: "Delta", body: "I taught." });
  expect(await stepsOf(t, b.w)).toEqual({ firstStory: NOW + 2 * DAY });
});

test("a step reached again keeps when it was first reached", async () => {
  const { t, a } = await setup();
  await t.mutation(internal.funnel.reached, { workspaceId: a.w, step: "checkoutStarted" });
  vi.setSystemTime(NOW + DAY);
  await t.mutation(internal.funnel.reached, { workspaceId: a.w, step: "checkoutStarted" });
  expect(await stepsOf(t, a.w)).toEqual({ checkoutStarted: NOW });
});

test("the backfill fills in what a workspace already holds, keeps steps already kept, and can't know a plan chosen or checkout opened", async () => {
  const { t, a, b } = await setup();
  const made = await t.run(async (ctx) => (await ctx.db.get(a.w))!._creationTime);
  await t.run(async (ctx) => {
    await ctx.db.insert("narratives", { workspaceId: a.w, kind: "career", title: "Empty", body: "", version: 1, updatedAt: 0 });
    await ctx.db.insert("narratives", { workspaceId: a.w, kind: "career", title: "Acme", body: "I ran sales.", version: 1, updatedAt: 0 });
    await ctx.db.insert("items", { workspaceId: a.w, kind: "fact", status: "approved", roleKey: "acme", data: { text: "Cut churn." }, sources: [], at: NOW - 5 * DAY });
    await ctx.db.insert("items", { workspaceId: a.w, kind: "fact", status: "approved", roleKey: "acme", data: { text: "Hired four." }, sources: [], at: NOW - 3 * DAY });
    await ctx.db.insert("items", { workspaceId: a.w, kind: "fact", status: "proposed", roleKey: "acme", data: { text: "Not yet." }, sources: [], at: NOW - 9 * DAY });
    await ctx.db.insert("resumes", { workspaceId: a.w, model: "test/model", at: NOW - DAY });
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", a.w)).unique();
    const paid = { status: "active" as const, stripe: { customerId: "cus_a", subscriptionId: "sub_a" }, at: NOW - 2 * DAY };
    if (sub) await ctx.db.patch(sub._id, paid);
    else await ctx.db.insert("subscriptions", { workspaceId: a.w, ...paid });
    // B already has its sign-up kept, from when it happened.
    await ctx.db.insert("funnel", { workspaceId: b.w, step: "signedUp", at: NOW - 30 * DAY });
    // The demo's workspace isn't anyone signing up.
    await ctx.db.insert("workspaces", { name: "Demo", demo: true });
  });

  await t.mutation(internal.funnel.backfill, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const story = await t.run(async (ctx) => (await ctx.db.query("narratives").collect()).find((n) => n.title === "Acme")!._creationTime);
  const resume = await t.run(async (ctx) => (await ctx.db.query("resumes").first())!._creationTime);
  expect(await stepsOf(t, a.w)).toEqual({ signedUp: made, paid: NOW - 2 * DAY, firstStory: story, firstFact: NOW - 5 * DAY, firstResume: resume });
  expect(await stepsOf(t, b.w)).toEqual({ signedUp: NOW - 30 * DAY });
  expect(await t.run((ctx) => ctx.db.query("funnel").collect())).toHaveLength(6);

  // Run again: nothing changes.
  await t.mutation(internal.funnel.backfill, {});
  expect(await t.run((ctx) => ctx.db.query("funnel").collect())).toHaveLength(6);
});
