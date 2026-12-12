import { convexTest, type TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ALLOWANCE_USED_UP, HELD_BY_RUNNING, HELD_BY_UNSETTLED, monthStart } from "./budgets";
import { chat, spendingFor } from "./metering";
import { seedModelPrices } from "./modelPrices.testing";
import { addTopUp, allowanceOf, EMAIL_NOT_VERIFIED, HELD_BY_PLATFORM, NOT_ON_PLATFORM, platformMonth, setAllowance, setPlan } from "./plan";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
// The first recommended model: what a workspace on CareerBot's AI uses until it chooses another.
const MODEL = "deepseek/deepseek-v4.1-flash";
const reply = (cost = 0.5) => Response.json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost } });
const ENV = ["MASTER_KEY_V1", "PLATFORM_OPENROUTER_API_KEY", "PLATFORM_AI_LIMIT_USD", "PLATFORM_AI_ALLOWANCE_USD", "CAREERBOT_MODE"];

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "3a".repeat(32);
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-or-platform";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  // The allowance these tests count on, where no plan says one (plan.builtInPlan).
  process.env.PLATFORM_AI_ALLOWANCE_USD = "5";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
  vi.stubGlobal("fetch", vi.fn(async () => reply()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ENV) delete process.env[key];
});

type T = TestConvex<typeof schema>;

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t, [MODEL, "test/model"]);
  return { t };
}

// A person and their workspace, with their own OpenRouter key when `ownKey` is given. Their sign-in email is verified
// unless `unverified`.
async function person(t: T, email: string, ownKey?: string, unverified = false) {
  const sealed = ownKey ? await seal(ownKey) : null;
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, ...(unverified ? {} : { emailVerificationTime: 0 }) });
    const w = await ensureWorkspace(ctx, u);
    if (sealed) await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    return { u, w };
  });
  const as = t.withIdentity({ subject: `${u}|s` });
  const runJob = async () => {
    await as.mutation(api.jobs.start, { prompt: "hi" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return as.query(api.jobs.latest, {});
  };
  return { w, as, runJob };
}

const keyUsed = (call: Parameters<typeof fetch>) => new Headers(call[1]?.headers).get("Authorization");
const refusal = (e: unknown) => (e instanceof ConvexError && e.data && typeof e.data === "object" && "message" in e.data ? e.data.message : undefined);
const usage = (t: T, w: Id<"workspaces">) => t.run((ctx) => ctx.db.query("usage").withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", w).eq("service", "openrouter")).collect());
const platformSpent = (t: T) => t.run((ctx) => platformMonth(ctx, monthStart()));
const budget = (aiMonthlyUsd: number) => ({ aiMonthlyUsd, apolloMonthlyCredits: 0, apolloMode: "paused" as const });

test("CareerBot's key is used only by a workspace with no key of its own", async () => {
  const { t } = await setup();
  const platform = await person(t, "a@example.com");
  const own = await person(t, "b@example.com", "sk-or-own");
  await own.as.mutation(api.budgets.set, budget(10));
  await own.as.mutation(api.aiSettings.setDefault, { model: "test/model" });

  // No budget set: the allowance is theirs to use, on the first recommended model.
  expect(await platform.runJob()).toMatchObject({ status: "done", result: { text: "ok" } });
  expect(keyUsed(vi.mocked(fetch).mock.calls[0])).toBe("Bearer sk-or-platform");
  expect((await usage(t, platform.w)).map((u) => [u.platform, u.model, u.costUsd])).toEqual([[true, MODEL, 0.5]]);

  // Their own key: any model, paid by them, not counted on CareerBot's key.
  expect(await own.runJob()).toMatchObject({ status: "done" });
  expect(keyUsed(vi.mocked(fetch).mock.calls[1])).toBe("Bearer sk-or-own");
  expect((await usage(t, own.w)).map((u) => u.platform)).toEqual([undefined]);
  expect(await platformSpent(t)).toMatchObject({ spentUsd: 0.5, heldUsd: 0, limitUsd: 100 });
  expect(await platform.as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 5, aiOwnUsd: null, aiSpentUsd: 0.5, plan: { source: "platform", allowanceUsd: 5 } });
  expect(await own.as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 10, plan: { source: "own key" } });
});

test("a self-hosted copy, a deployment without the platform's limit, and the demo never use CareerBot's key", async () => {
  const { t } = await setup();
  const { w } = await person(t, "a@example.com");
  const call = () => t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: MODEL, messages: [{ role: "user", content: "hi" }] }));

  process.env.CAREERBOT_MODE = "self-hosted";
  await expect(call()).rejects.toThrow("Add your OpenRouter key in settings first.");
  delete process.env.CAREERBOT_MODE;
  delete process.env.PLATFORM_AI_LIMIT_USD;
  await expect(call()).rejects.toThrow("Add your OpenRouter key in settings first.");
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  await t.run((ctx) => ctx.db.patch(w, { demo: true }));
  await expect(call()).rejects.toThrow("Add your OpenRouter key in settings first.");
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("on CareerBot's key only the recommended models can be used", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "a@example.com");
  await expect(as.mutation(api.aiSettings.setDefault, { model: "test/model" })).rejects.toThrow(NOT_ON_PLATFORM);
  await expect(as.mutation(api.aiSettings.set, { task: "resume", model: "test/model" })).rejects.toThrow(NOT_ON_PLATFORM);
  await as.mutation(api.aiSettings.setDefault, { model: "anthropic/claude-sonnet-5.5" });
  // A choice made before (with a key of their own) isn't sent on CareerBot's key.
  await t.run((ctx) => ctx.db.insert("aiSettings", { workspaceId: w, task: "firstCall", model: "test/model" }));
  await expect(t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: "test/model", messages: [{ role: "user", content: "hi" }] }))).rejects.toThrow(NOT_ON_PLATFORM);
  expect(fetch).not.toHaveBeenCalled();
});

test("the person can't raise the allowance; their own budget only lowers it, and an operator can raise it", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "a@example.com");
  await expect(as.mutation(api.budgets.set, budget(6))).rejects.toThrow("Your AI allowance is $5 a month");
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 5, aiOwnUsd: null });
  await as.mutation(api.budgets.set, budget(2));
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 2, aiOwnUsd: 2 });
  // A budget set higher before (with their own key, since removed) doesn't raise it either.
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", w)).unique())!;
    await ctx.db.patch(row._id, { aiMonthlyUsd: 50 });
  });
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 5, aiOwnUsd: 50 });
  await expect(t.mutation(internal.budgets.reserve, { workspaceId: w, service: "openrouter", automated: true, amount: 5.01, purpose: "x", platform: true })).rejects.toThrow(
    "This call could cost more than what's left of this month's AI allowance.",
  );

  // The operator's allowance; a budget at the old allowance follows it up, a lower one stays.
  await as.mutation(api.budgets.set, budget(5));
  await t.run((ctx) => setAllowance(ctx, w, 20));
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 20, plan: { allowanceUsd: 20 } });
  await as.mutation(api.budgets.set, budget(8));
  await t.run((ctx) => setAllowance(ctx, w, 30));
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 8, plan: { allowanceUsd: 30 } });
  await t.run((ctx) => setAllowance(ctx, w, null));
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toEqual({ source: "platform", allowanceUsd: 5, baseUsd: 5, creditUsd: 0, topUps: [], topUpMarginPct: 0, override: false, planId: null, planName: "Beta", needsPayment: false, needsVerifiedEmail: false });
  await expect(t.run((ctx) => setAllowance(ctx, w, -1))).rejects.toThrow();
});

test("work pauses at the allowance, and an operator raising it picks it up", async () => {
  process.env.PLATFORM_AI_ALLOWANCE_USD = "1";
  const { t } = await setup();
  const { w, as, runJob } = await person(t, "a@example.com");
  expect(await runJob()).toMatchObject({ status: "done" });
  expect(await runJob()).toMatchObject({ status: "done" });
  // $0.50 + $0.50: the allowance is used up.
  expect(await runJob()).toMatchObject({ status: "paused", pausedFor: "openrouter", error: ALLOWANCE_USED_UP });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 1, aiSpentUsd: 1, plan: { source: "platform", allowanceUsd: 1 } });
  await t.run((ctx) => setAllowance(ctx, w, 2));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "done" });
});

test("adding their own key takes the allowance away: their own budget applies, on their key", async () => {
  process.env.PLATFORM_AI_ALLOWANCE_USD = "0.5";
  const { t } = await setup();
  const { w, as, runJob } = await person(t, "a@example.com");
  expect(await runJob()).toMatchObject({ status: "done" });
  expect(await runJob()).toMatchObject({ status: "paused", error: ALLOWANCE_USED_UP });

  await as.mutation(internal.openrouterKey.store, { sealed: await seal("sk-or-own"), last4: "-own" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  // No budget of their own yet, so it waits for one; the allowance no longer counts.
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "paused", error: "Set a monthly AI budget to continue." });
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 0, plan: { source: "own key" } });
  await as.mutation(api.budgets.set, budget(10));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "done" });
  expect(keyUsed(vi.mocked(fetch).mock.calls.at(-1)!)).toBe("Bearer sk-or-own");
  expect((await usage(t, w)).map((u) => u.platform)).toEqual([true, undefined]);
  expect(await platformSpent(t)).toMatchObject({ spentUsd: 0.5 });

  // Removing it again brings the allowance back, used up for this month.
  await as.mutation(api.openrouterKey.remove, {});
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiMonthlyUsd: 0.5, plan: { source: "platform" } });
  expect(await runJob()).toMatchObject({ status: "paused", error: ALLOWANCE_USED_UP });
});

test("workspaces calling at once can't jointly spend past the platform's limit", async () => {
  // Each call holds about $0.08 (32,000 reply tokens at $2 per million, with a margin): one fits the platform's $0.10,
  // two don't, though each workspace's own allowance has room for many.
  process.env.PLATFORM_AI_LIMIT_USD = "0.1";
  const { t } = await setup();
  const a = await person(t, "a@example.com");
  const b = await person(t, "b@example.com");
  let answerRunning!: () => void;
  const fetchMock = vi.fn(async () => reply(0.01));
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answerRunning = () => resolve(reply(0.01)))));
  vi.stubGlobal("fetch", fetchMock);
  const running = t.action((ctx) => chat(ctx, { workspaceId: a.w, purpose: "running", model: MODEL, messages: [{ role: "user", content: "hi" }] }));
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  // B's call would fit B's allowance, but A's running call holds what's left of the platform's limit.
  expect(await b.runJob()).toMatchObject({ status: "paused", pausedFor: "openrouter", error: HELD_BY_PLATFORM });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect((await platformSpent(t)).heldUsd).toBeGreaterThan(0.05);

  // A's call settles and gives back what it didn't spend: B's work picks up.
  answerRunning();
  await running;
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await b.as.query(api.jobs.latest, {})).toMatchObject({ status: "done" });
  expect(await platformSpent(t)).toMatchObject({ spentUsd: 0.02, heldUsd: 0 });
  // Each workspace's spending stays its own.
  expect((await a.as.query(api.budgets.status, {})).aiSpentUsd).toBeCloseTo(0.01);
  expect((await b.as.query(api.budgets.status, {})).aiSpentUsd).toBeCloseTo(0.01);
});

test("a lower platform limit and a lower allowance apply to workers even while their leases have room", async () => {
  const { t } = await setup();
  const a = await person(t, "a@example.com");
  const b = await person(t, "b@example.com");
  vi.stubGlobal("fetch", vi.fn(async () => reply(0.01)));
  const call = () => t.action((ctx) => chat(spendingFor(ctx, {}, "worker"), { workspaceId: a.w, purpose: "role fit", model: MODEL, messages: [] }));
  await call();
  const other = await t.mutation(internal.budgets.reserve, { workspaceId: b.w, service: "openrouter", automated: true, amount: 0.1, purpose: "x", platform: true });
  process.env.PLATFORM_AI_LIMIT_USD = "0.15";
  await expect(call()).rejects.toMatchObject({ data: { message: HELD_BY_PLATFORM } });
  expect(await platformSpent(t)).toMatchObject({ spentUsd: 0.01, heldUsd: expect.closeTo(0.1, 10) });
  await t.mutation(internal.metering.settle, { usageId: other, ok: true, costUsd: 0.02 });
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  await call();
  await t.run((ctx) => setAllowance(ctx, a.w, 0.05));
  await expect(call()).rejects.toMatchObject({ data: { code: "BUDGET_REACHED" } });
  expect(await platformSpent(t)).toMatchObject({ spentUsd: expect.closeTo(0.04, 10), heldUsd: 0 });
  expect((await a.as.query(api.budgets.status, {})).aiSpentUsd).toBeCloseTo(0.02, 10);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("reservations from many workspaces at once are summed against the platform's limit", async () => {
  process.env.PLATFORM_AI_LIMIT_USD = "1";
  const { t } = await setup();
  const people = await Promise.all(Array.from({ length: 6 }, (_, i) => person(t, `p${i}@example.com`)));
  const tries = await Promise.allSettled(
    people.map(({ w }) => t.mutation(internal.budgets.reserve, { workspaceId: w, service: "openrouter", automated: true, amount: 0.3, purpose: "x", platform: true })),
  );
  // $0.30 each: three fit $1, the rest are told to wait.
  expect(tries.filter((r) => r.status === "fulfilled")).toHaveLength(3);
  expect(tries.flatMap((r) => (r.status === "rejected" ? [refusal(r.reason)] : []))).toEqual(Array(3).fill(HELD_BY_PLATFORM));
  expect((await platformSpent(t)).heldUsd).toBeCloseTo(0.9);
  // Once the platform's limit is spent, it's used up for the month for everyone.
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query("platformAiSpend").collect()) await ctx.db.patch(row._id, { usd: row.held, held: 0 });
    await ctx.db.insert("platformAiSpend", { month: monthStart(), shard: 99, usd: 0.1, held: 0 });
  });
  await expect(people[5].runJob()).resolves.toMatchObject({ status: "paused", error: "CareerBot's AI has reached its limit for this month." });
});

test("Getting started counts CareerBot's AI as the key and budget step", async () => {
  const { t } = await setup();
  const onPlatform = await person(t, "a@example.com");
  expect((await onPlatform.as.query(api.today.setup, {})).steps.key).toMatchObject({ done: true, detail: "CareerBot’s AI · $5 a month" });
  // Their own key without a budget isn't done, as on a self-hosted copy.
  const own = await person(t, "b@example.com", "sk-or-own");
  expect((await own.as.query(api.today.setup, {})).steps.key).toMatchObject({ done: false });
});

test("a top-up adds its AI once, picks up paused work, is used only past the allowance, and what's left carries into next month", async () => {
  const { t } = await setup();
  await t.run(async (ctx) => {
    const planId = await ctx.db.insert("plans", {
      name: "Beta",
      visibility: "private",
      order: 1,
      at: 0,
      ai: { monthlyUsd: 1, startUsd: 0, ownKey: "optional", topUps: [1, 5], topUpMarginPct: 20 },
      apollo: "ownKey",
      models: { choice: "listed", listed: [MODEL], tasks: [] },
      price: null,
    });
    await ctx.db.insert("platform", { signups: "invite", defaultPlanId: planId, at: 0 });
  });
  const { w, as, runJob } = await person(t, "a@example.com");
  const buyer = t.withIdentity({ subject: `${(await t.run((ctx) => ctx.db.query("users").first()))!._id}|s` });
  await expect(buyer.query(internal.stripe.topUpInput, { usd: 3 })).rejects.toThrow("doesn’t offer");
  // $5 of AI sells for $6 with the plan's 20% margin; $5 of AI is what's added.
  expect(await buyer.query(internal.stripe.topUpInput, { usd: 5 })).toMatchObject({ cents: 600 });
  expect(await runJob()).toMatchObject({ status: "done" });
  expect(await runJob()).toMatchObject({ status: "done" });
  expect(await runJob()).toMatchObject({ status: "paused", error: ALLOWANCE_USED_UP });

  // Paid: the paused work picks up on the $1 bought, which it uses half of. The same session again adds nothing.
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_1" });
  const purchase = { workspaceId: w, customerId: "cus_1", usd: 1, cents: 120, sessionId: "cs_1" };
  expect(await t.mutation(internal.stripe.applyTopUp, purchase)).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await as.query(api.jobs.latest, {})).toMatchObject({ status: "done" });
  expect(await t.mutation(internal.stripe.applyTopUp, purchase)).toBe(false);
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiSpentUsd: 1.5, plan: { allowanceUsd: 2, baseUsd: 1, creditUsd: 0.5, topUps: [1, 5] } });
  expect(await as.query(api.plans.mine, {})).toMatchObject({ creditUsd: 0.5, topUps: [1, 5] });

  // Next month: the $0.50 left carries over and is used only once the month's own $1 is.
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiSpentUsd: 0, plan: { allowanceUsd: 1.5, creditUsd: 0.5 } });
  expect(await runJob()).toMatchObject({ status: "done" });
  expect(await runJob()).toMatchObject({ status: "done" });
  expect((await as.query(api.budgets.status, {})).plan).toMatchObject({ allowanceUsd: 1.5, creditUsd: 0.5 });
  expect(await runJob()).toMatchObject({ status: "done" });
  expect((await as.query(api.budgets.status, {})).plan).toMatchObject({ creditUsd: 0 });
  expect(await runJob()).toMatchObject({ status: "paused", error: ALLOWANCE_USED_UP });
  expect(await t.run(async (ctx) => (await ctx.db.query("subscriptions").first())?.credit)).toMatchObject({ usd: 0.5, baseUsd: 1, platform: true });
});

test("live platform leases move only paid dollars out of held, including a lease from before the payer split", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "payer@example.com");
  await t.run(async (ctx) => {
    await setAllowance(ctx, w, 0);
    await addTopUp(ctx, w, 5, "credit");
  });
  const args = { workspaceId: w, service: "openrouter" as const, automated: true, amount: 1, purpose: "fit", platform: true, holder: "worker" };
  const status = () => as.query(api.budgets.status, {});
  const check = async (spent: number, held: number) => {
    expect(await status()).toMatchObject({ aiSpentUsd: spent, aiHeldUsd: held, aiAvailableUsd: 5 - spent - held, plan: { creditUsd: 5 - spent } });
    expect(await platformSpent(t)).toMatchObject({ spentUsd: spent, heldUsd: held });
  };
  await check(0, 0);
  const usageId = await t.mutation(internal.budgets.reserve, args);
  await check(0, 4);
  await t.mutation(internal.metering.settle, { usageId, ok: true, costUsd: 0.25 });
  await check(0.25, 3.75);
  await expect(t.mutation(internal.budgets.reserve, { ...args, holder: "other", amount: 2 })).rejects.toMatchObject({ data: { message: HELD_BY_RUNNING } });
  await t.mutation(internal.budgets.giveBack, { workspaceId: w, holder: args.holder });
  await check(0.25, 0);
  await t.run(async (ctx) => {
    const month = monthStart();
    for (const r of await ctx.db.query("aiSpend").collect()) await ctx.db.patch(r._id, { platformUsd: undefined, platformHeld: undefined });
    await ctx.db.insert("aiSpend", { workspaceId: w, month, shard: 22, usd: 0, held: 2 });
    await ctx.db.insert("platformAiSpend", { month, shard: 22, usd: 0, held: 2 });
    await ctx.db.insert("aiLeases", { workspaceId: w, month, holder: args.holder, spent: 0.75, left: 1.25, platform: true });
    await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose: "old worker", platform: true, at: Date.now(), costUsd: 0.75, ok: true });
  });
  await check(1, 1.25);
  await t.mutation(internal.budgets.giveBack, { workspaceId: w, holder: args.holder });
  await check(1, 0);
});

test("only the outstanding call, not the spare starts in a live lease, can hold credit across months", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "worker@example.com");
  await t.run(async (ctx) => {
    await setAllowance(ctx, w, 0);
    await addTopUp(ctx, w, 4, "credit");
  });
  const args = { workspaceId: w, service: "openrouter" as const, automated: true, amount: 1, purpose: "fit", platform: true, holder: "worker" };
  const first = await t.mutation(internal.budgets.reserve, args);
  await t.mutation(internal.metering.settle, { usageId: first, ok: true, costUsd: 0.5 });
  const pending = await t.mutation(internal.budgets.reserve, args);
  vi.setSystemTime(Date.parse("2026-11-01T00:00:00Z"));
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiSpentUsd: 0, aiHeldUsd: 1, aiAvailableUsd: 2.5, plan: { creditUsd: 3.5 } });
  const next = await t.mutation(internal.budgets.reserve, { ...args, amount: 2.5 });
  await t.mutation(internal.metering.settle, { usageId: pending, ok: true, costUsd: 0.75 });
  await t.mutation(internal.metering.settle, { usageId: next, ok: true, costUsd: 1 });
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiSpentUsd: 1, aiHeldUsd: 0, aiAvailableUsd: 1.75, plan: { creditUsd: 1.75 } });
});

test("late charges and releases after rollover adjust carried credit once, not this month's spending", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "late@example.com");
  await t.run(async (ctx) => {
    await setAllowance(ctx, w, 1);
    await addTopUp(ctx, w, 4, "credit");
  });
  const reserve = (amount: number) => t.mutation(internal.budgets.reserve, { workspaceId: w, service: "openrouter", automated: true, amount, purpose: "fit", platform: true });
  const status = () => as.query(api.budgets.status, {});
  const late = await reserve(2);
  const lost = await reserve(2);
  await t.mutation(internal.metering.settle, { usageId: lost, ok: false, state: "indeterminate", costUsd: 0, unseen: 1 });
  vi.setSystemTime(Date.parse("2026-11-01T00:01:00Z"));
  expect(await status()).toMatchObject({ aiSpentUsd: 0, aiHeldUsd: 3, aiAvailableUsd: 2, plan: { creditUsd: 4 } });
  const fresh = await reserve(2);
  await t.mutation(internal.metering.settle, { usageId: fresh, ok: true, costUsd: 2 });
  await t.mutation(internal.metering.settle, { usageId: late, ok: true, costUsd: 1.5 });
  expect(await status()).toMatchObject({ aiSpentUsd: 2, aiHeldUsd: 2, aiAvailableUsd: 0.5, plan: { creditUsd: 2.5, allowanceUsd: 4.5 } });
  await expect(reserve(1)).rejects.toMatchObject({ data: { message: HELD_BY_UNSETTLED } });
  await t.run((ctx) => addTopUp(ctx, w, 1, "second"));
  await t.mutation(internal.metering.resolve, { usageId: lost, addUsd: 0.5, unresolved: false });
  expect(await status()).toMatchObject({ aiSpentUsd: 2, aiHeldUsd: 0, aiAvailableUsd: 3, plan: { creditUsd: 3, allowanceUsd: 5 } });
  vi.setSystemTime(Date.parse("2026-12-01T00:01:00Z"));
  expect(await status()).toMatchObject({ aiSpentUsd: 0, aiHeldUsd: 0, aiAvailableUsd: 4, plan: { creditUsd: 3 } });
});

test("pre-shard spend follows its payer across plan and key switches; a lower plan never bills previously included calls", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "switch@example.com");
  const status = () => as.query(api.budgets.status, {});
  await t.run(async (ctx) => {
    await addTopUp(ctx, w, 4, "credit");
    await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose: "earlier", platform: true, at: Date.now(), costUsd: 6, ok: true });
    await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose: "own", at: Date.now(), costUsd: 10, ok: true });
  });
  expect(await status()).toMatchObject({ aiSpentUsd: 6, aiAvailableUsd: 3, plan: { creditUsd: 3 } });
  expect(await as.query(api.plans.mine, {})).toMatchObject({ includedUsd: 5, creditUsd: 3 });
  await t.run(async (ctx) => {
    const plan = await ctx.db.insert("plans", { name: "Lower", visibility: "private", order: 1, at: 0, ai: { monthlyUsd: 1, startUsd: 0, ownKey: "optional" }, apollo: "ownKey", models: { choice: "any", listed: [], tasks: [] }, price: null });
    await setPlan(ctx, w, plan);
  });
  expect(await status()).toMatchObject({ aiSpentUsd: 6, aiAvailableUsd: 3, plan: { baseUsd: 1, creditUsd: 3 } });
  await as.mutation(internal.openrouterKey.store, { sealed: await seal("sk-or-own"), last4: "-own" });
  await as.mutation(api.budgets.set, budget(19));
  const args = { workspaceId: w, service: "openrouter" as const, automated: true, amount: 2, purpose: "fit" };
  const own = await t.mutation(internal.budgets.reserve, args);
  expect(await status()).toMatchObject({ aiSpentUsd: 16, aiAvailableUsd: 1, plan: { source: "own key" } });
  await as.mutation(api.openrouterKey.remove, {});
  await expect(t.mutation(internal.budgets.reserve, { ...args, platform: true })).rejects.toMatchObject({ data: { message: HELD_BY_RUNNING } });
  await t.mutation(internal.metering.settle, { usageId: own, ok: true, costUsd: 1 });
  expect(await status()).toMatchObject({ aiSpentUsd: 6, aiAvailableUsd: 2, plan: { source: "platform", creditUsd: 3 } });
  const platform = await t.mutation(internal.budgets.reserve, { ...args, platform: true });
  await as.mutation(internal.openrouterKey.store, { sealed: await seal("sk-or-own"), last4: "-own" });
  await t.mutation(internal.metering.settle, { usageId: platform, ok: true, costUsd: 1 });
  vi.setSystemTime(Date.parse("2026-11-01T12:00:00Z"));
  await t.mutation(internal.budgets.reserve, args);
  await as.mutation(api.openrouterKey.remove, {});
  expect(await status()).toMatchObject({ aiSpentUsd: 0, aiAvailableUsd: 3, plan: { creditUsd: 2 } });
});

test("top-ups are sold only on CareerBot's AI: not on a key of their own", async () => {
  const { t } = await setup();
  await t.run(async (ctx) => {
    const planId = await ctx.db.insert("plans", {
      name: "Beta",
      visibility: "private",
      order: 1,
      at: 0,
      ai: { monthlyUsd: 1, startUsd: 0, ownKey: "optional", topUps: [5] },
      apollo: "ownKey",
      models: { choice: "any", listed: [], tasks: [] },
      price: null,
    });
    await ctx.db.insert("platform", { signups: "invite", defaultPlanId: planId, at: 0 });
  });
  const { w } = await person(t, "own@example.com", "sk-or-own");
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ source: "own key", topUps: [], creditUsd: 0 });
});

test("without a card on file, CareerBot's AI needs a verified email: it's refused with why until there's a card or the email is verified", async () => {
  const { t } = await setup();
  const { w, as, runJob } = await person(t, "new@example.com", undefined, true);
  expect(await runJob()).toMatchObject({ status: "paused", pausedFor: "openrouter", error: EMAIL_NOT_VERIFIED });
  expect(fetch).not.toHaveBeenCalled();
  expect(await as.query(api.budgets.status, {})).toMatchObject({ plan: { needsVerifiedEmail: true, allowanceUsd: 0, topUps: [] } });
  // A card on file (a plan paid through Stripe, or its trial) is enough without a verified email.
  await t.run(async (ctx) => {
    await ctx.db.insert("subscriptions", { workspaceId: w, status: "trialing", stripe: { customerId: "cus_1", subscriptionId: "sub_1" }, at: 0 });
  });
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ needsVerifiedEmail: false, allowanceUsd: 5 });
  // Without one, signing in again with the email verified lets it run.
  await t.run(async (ctx) => {
    for (const s of await ctx.db.query("subscriptions").collect()) await ctx.db.delete(s._id);
    const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "new@example.com")).unique();
    await ctx.db.patch(u!._id, { emailVerificationTime: Date.now() });
  });
  expect(await runJob()).toMatchObject({ status: "done", result: { text: "ok" } });
});

test("a late top-up arriving while pastDue never burns the new credit against earlier included spend", async () => {
  const { t } = await setup();
  const { w, as } = await person(t, "late-topup@example.com");
  const args = { workspaceId: w, service: "openrouter" as const, automated: true, amount: 4, purpose: "fit", platform: true };
  const u = await t.mutation(internal.budgets.reserve, args);
  await t.mutation(internal.metering.settle, { usageId: u, ok: true, costUsd: 4 });
  await t.run(async (ctx) => {
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", w)).unique();
    if (sub) await ctx.db.patch(sub._id, { status: "pastDue" });
    else await ctx.db.insert("subscriptions", { workspaceId: w, status: "pastDue", at: Date.now() });
    await addTopUp(ctx, w, 10, "late-session");
    const after = (await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", w)).unique())!;
    await ctx.db.patch(after._id, { status: "active" });
  });
  expect(await as.query(api.budgets.status, {})).toMatchObject({ aiSpentUsd: 4, plan: { creditUsd: 10 } });
});
