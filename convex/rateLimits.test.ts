import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedModelPrices } from "./modelPrices.testing";
import { AI_WAITING, JOBS_WAITING, LIMITS, take } from "./rateLimits";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const reply = () => Response.json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.01 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "44".repeat(32);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-13T12:00:10Z"));
  vi.stubGlobal("fetch", vi.fn(async () => reply()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

// A workspace on its own OpenRouter key with a budget, so its test call can run.
async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("aiSettings", { workspaceId: w, task: "firstCall", model: "test/model" });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 100, apolloMonthlyCredits: 0, apolloMode: "paused" });
    return { u, w };
  });
  const as = t.withIdentity({ subject: `${u}|s` });
  // The rest of this minute's limit used up, as by a runaway script.
  const useUp = async (kind: "ai" | "jobs") => expect(await t.run((ctx) => take(ctx, w, kind, LIMITS[kind]))).toBe(true);
  return { t, w, as, useUp };
}

test("a workspace can't start more than its limit a minute, and gets it back when the minute turns", async () => {
  const { t, w, useUp } = await setup();
  await useUp("ai");
  expect(await t.run((ctx) => take(ctx, w, "ai"))).toBe(false);
  // Another workspace isn't held to this one's.
  const other = await t.run(async (ctx) => ensureWorkspace(ctx, await ctx.db.insert("users", { email: "b@example.com" })));
  expect(await t.run((ctx) => take(ctx, other, "ai"))).toBe(true);
  vi.setSystemTime(new Date("2026-10-13T12:01:00Z"));
  expect(await t.run((ctx) => take(ctx, w, "ai"))).toBe(true);
  // One row per workspace and kind: the last minute's went.
  expect((await t.run((ctx) => ctx.db.query("rateLimits").collect())).filter((r) => r.workspaceId === w)).toHaveLength(1);
});

test("a job started past the limit on jobs waits with why, then starts on its own once the minute turns", async () => {
  const { t, as, useUp } = await setup();
  await useUp("jobs");
  await as.mutation(api.jobs.start, { prompt: "hi" });
  vi.runOnlyPendingTimers();
  await t.finishInProgressScheduledFunctions();
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "paused", error: JOBS_WAITING });
  expect(fetch).not.toHaveBeenCalled();
  expect(await as.query(api.activity.list, {})).toContainEqual(expect.objectContaining({ detail: JOBS_WAITING }));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "done", result: { text: "ok" } });
});

test("an AI call past the limit pauses its job with why, without calling the AI, and the job finishes once the minute turns", async () => {
  const { t, as, useUp } = await setup();
  await useUp("ai");
  await as.mutation(api.jobs.start, { prompt: "hi" });
  vi.runOnlyPendingTimers();
  await t.finishInProgressScheduledFunctions();
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "paused", pausedFor: "openrouter", error: AI_WAITING });
  expect(fetch).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.query("usage").collect())).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "done", result: { text: "ok" } });
  expect(fetch).toHaveBeenCalledTimes(1);
});
