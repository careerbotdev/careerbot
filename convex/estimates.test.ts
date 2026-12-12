import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { monthStart } from "./budgets";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// The estimate beside a button that starts AI work: what that step costs others until the person's own first call of
// it, then the average of their own.

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2026, 9, 14, 12);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

test("someone new sees what a step costs others, then their own average once they've made calls of it", async () => {
  const t = convexTest(schema, modules);
  const lastMonth = Date.UTC(2026, 8, 1);
  const { newcomer } = await t.run(async (ctx) => {
    // Three people's cover letters: 2¢ a call, 3¢ (6¢ over two calls, one of them last month) and 5¢. The demo's 90¢
    // ones and an older month's don't count.
    const spent = async (email: string, rows: { month: number; usd: number; calls: number }[], demo = false) => {
      const w = await ensureWorkspace(ctx, await ctx.db.insert("users", { email }));
      if (demo) await ctx.db.patch(w, { demo: true });
      for (const r of rows) await ctx.db.insert("spendTotals", { workspaceId: w, service: "openrouter", task: "cover letter", shard: 0, credits: 0, ...r });
    };
    await spent("a@example.com", [{ month: monthStart(NOW), usd: 0.02, calls: 1 }]);
    await spent("b@example.com", [
      { month: monthStart(NOW), usd: 0.03, calls: 1 },
      { month: lastMonth, usd: 0.03, calls: 1 },
    ]);
    await spent("c@example.com", [
      { month: monthStart(NOW), usd: 0.1, calls: 2 },
      { month: Date.UTC(2026, 5, 1), usd: 9, calls: 1 },
    ]);
    await spent("demo@example.com", [{ month: monthStart(NOW), usd: 0.9, calls: 1 }], true);
    const newcomer = await ctx.db.insert("users", { email: "new@example.com" });
    return { newcomer: { u: newcomer, w: await ensureWorkspace(ctx, newcomer) } };
  });
  const as = t.withIdentity({ subject: `${newcomer.u}|s` });

  // Before the nightly figures: no estimate.
  expect((await as.query(api.estimates.costs, {})).letter).toBeNull();

  await t.action(internal.estimates.refreshStepCosts, {});
  const before = await as.query(api.estimates.costs, {});
  expect(before.letter).toBeCloseTo(0.03);
  // A step no one has made a call of yet still has no estimate.
  expect(before.followUp).toBeNull();

  await t.run(async (ctx) => {
    for (const costUsd of [0.08, 0.1]) await ctx.db.insert("usage", { workspaceId: newcomer.w, service: "openrouter", purpose: "cover letter", costUsd, ok: true, state: "settled", at: NOW - 1000 });
  });
  expect((await as.query(api.estimates.costs, {})).letter).toBeCloseTo(0.09);
});
