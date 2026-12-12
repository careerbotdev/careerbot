import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { monthStart } from "./budgets";
import { builtInPlan } from "./plan";
import schema, { FUNNEL_STEPS } from "./schema";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const now = Date.UTC(2026, 8, 10);
const month = monthStart(now);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("CAREERBOT_MODE", "");
  vi.stubEnv("PLATFORM_OPENROUTER_API_KEY", "sk-test");
  vi.stubEnv("PLATFORM_AI_LIMIT_USD", "100");
  vi.stubEnv("PLATFORM_AI_ALLOWANCE_USD", "5");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const op = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { name: "Olive" });
    await ctx.db.insert("operators", { userId, role: "owner" });
    return userId;
  });
  return { t, operator: t.withIdentity({ subject: `${op}|s` }) };
}

const call = { service: "openrouter" as const, purpose: "rank: private detail", model: "model", at: now, ok: true };
const paginationOpts = { numItems: 25, cursor: null };

test("old charges, skewed call history and late settlement: no partial, missing or doubled money", async () => {
  const { t, operator } = await setup();
  const workspaceId = await t.run(async (ctx) => {
    const id = await ensureWorkspace(ctx, await ctx.db.insert("users", { name: "Ada", emailVerificationTime: now }));
    await ctx.db.insert("charges", { workspaceId: id, kind: "plan", cents: 1000, feeCents: 59, stripeId: "invoice", at: now });
    await ctx.db.insert("usage", { ...call, workspaceId: id, at: month - 1, platform: true, costUsd: 500 });
    await ctx.db.insert("usage", { ...call, workspaceId: id, at: Date.UTC(2026, 9, 1), platform: true, costUsd: 500 });
    await ctx.db.insert("usage", { ...call, workspaceId: id, service: "apollo", costUsd: 500 });
    await ctx.db.insert("usage", { ...call, workspaceId: id, costUsd: 20, inTotals: true });
    return id;
  });
  expect((await operator.query(api.adminPeople.people, { invites: false, paginationOpts })).page[0].margin).toBeNull();
  await expect(operator.action(api.adminPeople.spending, {})).rejects.toThrow("aren’t ready");
  const backfill = async () => {
    await t.mutation(internal.adminTotals.backfill, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const measure = (history: number) => operator.query(async (ctx) => {
    const result = await ctx.runQuery(api.adminPeople.people, { invites: false, paginationOpts });
    const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics();
    console.info("People", { history, queries: databaseQueries.used, bytes: bytesRead.used });
    expect(databaseQueries.used).toBeLessThan(35);
    expect(bytesRead.used).toBeLessThan(6000);
    return result.page[0];
  });
  await backfill();
  expect((await measure(1)).margin).toMatchObject({ paidCents: 1000, feeCents: 59, aiCents: 0 });
  await t.run(async (ctx) => {
    for (let i = 0; i < 400; i++) await ctx.db.insert("usage", { ...call, workspaceId, platform: true, costUsd: 0.004 });
  });
  const usageId = await t.run((ctx) => ctx.db.insert("usage", { ...call, workspaceId, platform: true, state: "reserved", reservedUsd: 4 }));
  await t.mutation(internal.metering.settle, { usageId, ok: false, state: "indeterminate", costUsd: 1, remainingUsd: 3 });
  await backfill();
  expect((await measure(402)).margin).toMatchObject({ aiCents: 260, marginCents: 681 });
  expect((await operator.action(api.adminPeople.spending, {})).near).toEqual([]);
  expect((await operator.action(api.adminPeople.costByStep, {})).person.totalUsd).toBeCloseTo(21.6);
  for (let i = 0; i < 2; i++) await t.mutation(internal.metering.resolve, { usageId, addUsd: 2, unresolved: false });
  await backfill();
  const spending = await operator.action(api.adminPeople.spending, {});
  expect(spending.margin).toEqual({ paidCents: 1000, feeCents: 59, aiCents: 460, marginCents: 481 });
  expect(spending.near).toMatchObject([{ name: "Ada", spentUsd: expect.closeTo(4.6), allowanceUsd: 5 }]);
  expect(spending.byStep).toEqual([{ step: "rank", model: "model", calls: 402, usd: expect.closeTo(24.6) }]);
  expect((await operator.action(api.adminPeople.costByStep, {})).person.totalUsd).toBeCloseTo(24.6);
  expect((await measure(402)).spentUsd).toBeCloseTo(24.6);
  const unresolved = await t.run((ctx) => ctx.db.insert("usage", { ...call, workspaceId, platform: true, state: "indeterminate", costUsd: 0.25 }));
  await backfill();
  await t.mutation(internal.metering.resolve, { usageId: unresolved, addUsd: 0.5, unresolved: true });
  const after = await operator.action(api.adminPeople.spending, {});
  expect(after.margin.aiCents).toBe(535);
  expect(after.byStep).toMatchObject([{ calls: 403, usd: expect.closeTo(25.35) }]);
  expect((await operator.action(api.adminPeople.costByStep, {})).person.totalUsd).toBeCloseTo(24.6);
});

test("every people, step and funnel page agrees with one account per workspace, across plans and duplicate memberships", async () => {
  const { t, operator } = await setup();
  const ids = await t.run(async (ctx) => {
    const planId = await ctx.db.insert("plans", { ...builtInPlan(), name: "Pro", order: 1, at: now, visibility: "public" });
    const ids = [];
    for (let i = 0; i < 52; i++) {
      const userId = await ctx.db.insert("users", { name: `User ${i}`, emailVerificationTime: now });
      const workspaceId = await ensureWorkspace(ctx, userId);
      ids.push(userId);
      await ctx.db.insert("memberships", { userId, workspaceId });
      if (i % 2) {
        await ctx.db.insert("subscriptions", { workspaceId, planId, at: now, status: "active" });
        await ctx.db.insert("charges", { workspaceId, kind: "plan", stripeId: String(i), at: now, cents: 1600, feeCents: 76 });
      }
      for (const step of FUNNEL_STEPS) await ctx.db.insert("funnel", { workspaceId, step, at: step === "signedUp" && i % 2 ? now - 40 * 86_400_000 : now });
      // More distinct steps/models than fit in a page. Each person spent exactly (i + 1) dollars.
      for (let j = 0; j < 8; j++) await ctx.db.insert("usage", { ...call, workspaceId, model: `model${j}`, costUsd: (i + 1) / 8, platform: j < 4 ? true : undefined });
    }
    const demo = await ensureWorkspace(ctx, await ctx.db.insert("users", { name: "Demo" }));
    await ctx.db.patch(demo, { demo: true });
    await ctx.db.insert("usage", { ...call, workspaceId: demo, costUsd: 900 });
    return ids;
  });
  await t.mutation(internal.adminTotals.backfill, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const seen: Id<"users">[] = [];
  let cursor: string | null = null;
  do {
    const start: string | null = cursor;
    const result = await operator.query(async (ctx): Promise<FunctionReturnType<typeof api.adminPeople.people>> => {
      const page = await ctx.runQuery(api.adminPeople.people, { invites: false, paginationOpts: { cursor: start, numItems: 5000 } });
      const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics();
      console.info("People", { rows: page.page.length, queries: databaseQueries.used, bytes: bytesRead.used });
      expect(databaseQueries.used).toBeLessThan(650);
      expect(bytesRead.used).toBeLessThan(150_000);
      return page;
    });
    for (const row of result.page) {
      const i = ids.indexOf(row.userId!);
      expect(row.margin).toMatchObject({ paidCents: i % 2 ? 1600 : 0, aiCents: (i + 1) * 50, feeCents: i % 2 ? 76 : 0 });
      expect(row.spentUsd).toBe(i + 1);
      seen.push(row.userId!);
    }
    cursor = result.isDone ? null : result.continueCursor;
  } while (cursor);
  expect(seen).toEqual([...ids].reverse());
  for (const query of [internal.adminPeople.accountsPage, internal.adminPeople.stepsPage]) {
    await operator.query(async (ctx) => {
      const page = await ctx.runQuery(query, { cursor: null, month });
      const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics();
      console.info("Spending", { rows: page.rows.length, queries: databaseQueries.used, bytes: bytesRead.used });
      expect(page.cursor).not.toBeNull();
      expect(databaseQueries.used).toBeLessThan(1100);
      expect(bytesRead.used).toBeLessThan(200_000);
    });
  }
  const sum = 52 * 53 / 2;
  const counts = await operator.query(api.plans.counts, { paginationOpts: { numItems: 100, cursor: null } });
  expect(counts.page).toMatchObject([{ n: 26 }]);
  const spending = await operator.action(api.adminPeople.spending, {});
  expect(spending.margin).toEqual({ paidCents: 26 * 1600, feeCents: 26 * 76, aiCents: sum * 50, marginCents: 26 * (1600 - 76) - sum * 50 });
  expect(spending.byPlan).toMatchObject([{ plan: "Pro", people: 26, aiCents: 26 * 27 * 50 }, { plan: "Beta", people: 26, aiCents: 26 * 26 * 50 }]);
  expect(spending.byStep.sort((a, b) => a.model.localeCompare(b.model))).toEqual(Array.from({ length: 8 }, (_, j) => ({ step: "rank", model: `model${j}`, calls: 52, usd: sum / 8 })));
  const costs = await operator.action(api.adminPeople.costByStep, {});
  expect(costs.person).toEqual({ people: 52, medianUsd: 26, p95Usd: 50, totalUsd: sum });
  expect(costs.steps).toEqual([{ step: "rank", ...costs.person }]);
  expect((await operator.action(api.adminPeople.funnel, {})).steps).toEqual(FUNNEL_STEPS.map((step) => ({ step, all: 52, recent: 26 })));
});

test("operator waitlist pages cross a fully invited page without truncating or miscounting the rest", async () => {
  const { t, operator } = await setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 240; i++) {
      const email = `${i}@example.com`;
      await ctx.db.insert("waitlist", { email, at: now - i });
      if (i < 50) await ctx.db.insert("invites", { email, token: String(i), expiresAt: now + 10, status: "open" });
    }
  });
  const emails = [];
  let cursor: string | null = null;
  do {
    const start: string | null = cursor;
    const page: FunctionReturnType<typeof api.platform.waitlist> = await operator.query(api.platform.waitlist, { paginationOpts: { cursor: start, numItems: 50 } });
    emails.push(...page.page.map((r) => r.email));
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor);
  expect(emails).toEqual(Array.from({ length: 190 }, (_, i) => `${i + 50}@example.com`));
  await operator.query(async (ctx) => {
    const result = await ctx.runQuery(internal.waitlist.openingCounts, { cursor: null, through: now });
    const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics();
    console.info("Opening preview", { queries: databaseQueries.used, bytes: bytesRead.used });
    expect(databaseQueries.used).toBeLessThan(310);
    expect(bytesRead.used).toBeLessThan(24_000);
    expect(result.counts.waiting).toBe(100);
  });
  expect(await operator.action(api.waitlist.opening, {})).toMatchObject({ waiting: 190, emailed: 0 });
  await operator.query(async (ctx) => {
    const result = await ctx.runQuery(api.platform.waitlist, { paginationOpts: { cursor: null, numItems: 500 } });
    const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics();
    console.info("Waitlist", { queries: databaseQueries.used, bytes: bytesRead.used });
    expect(databaseQueries.used).toBeLessThan(60);
    expect(bytesRead.used).toBeLessThan(20_000);
    expect(result.page).toEqual([]);
    expect(result.isDone).toBe(false);
  });
});

test("purging a trial story sees only that workspace and continues past a full page of unrelated items", async () => {
  const { t } = await setup();
  const { id, otherId } = await t.run(async (ctx) => {
    const workspaceId = await ensureWorkspace(ctx, await ctx.db.insert("users", {}));
    const other = await ensureWorkspace(ctx, await ctx.db.insert("users", {}));
    const id = await ctx.db.insert("narratives", { workspaceId, title: "Trial", kind: "career", body: "Trial", version: 1, updatedAt: now });
    const fact = { workspaceId, kind: "fact" as const, status: "approved" as const, data: { text: "Hi" }, at: now };
    for (let i = 0; i < 110; i++) await ctx.db.insert("items", { ...fact, sources: [] });
    const sources = [{ narrativeId: id, version: 1, quotes: [] }];
    await ctx.db.insert("items", { ...fact, sources });
    const otherId = await ctx.db.insert("items", { ...fact, workspaceId: other, sources });
    return { id, otherId };
  });
  expect(await t.action(internal.admin.purgeNarrative, { id })).toBe(1);
  expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(otherId))).not.toBeNull();
});
