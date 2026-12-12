// @vitest-environment node
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
type T = TestConvex<typeof schema>;

// What Stripe answers each cancel, in turn (the last one again after that), and the cancels it was asked for.
let answers: number[] = [];
let cancels: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  process.env.MASTER_KEY_V1 = "99".repeat(32);
  answers = [200];
  cancels = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://api.stripe.com/")) return new Response(null, { status: 204 });
      cancels.push(`${init?.method} ${String(url)}`);
      const status = answers.length > 1 ? answers.shift()! : answers[0];
      return new Response(JSON.stringify(status < 300 ? { id: "sub_ana", status: "canceled" } : { error: { message: `Stripe returned ${status}.` } }), { status });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

// Ana, on a paid plan, deletes her account; Olive is an operator. Runs the deletion through.
async function deleted(t: T, { stripe = true } = {}) {
  const { u, olive } = await t.run(async (ctx) => {
    await ctx.db.insert("platform", { signups: "open", ...(stripe ? { stripe: { sealed: await seal("sk_test_careerbot"), last4: "tbot", live: false, accountId: "acct_1", setAt: 0 } } : {}), at: 0 });
    const u = await ctx.db.insert("users", { name: "ana", email: "ana@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("subscriptions", { workspaceId: w, status: "active", stripe: { customerId: "cus_ana", subscriptionId: "sub_ana" }, at: 0 });
    const olive = await ctx.db.insert("users", { name: "Olive", email: "olive@careerbot.dev" });
    await ensureWorkspace(ctx, olive);
    await ctx.db.insert("operators", { userId: olive, role: "owner" });
    return { u, olive };
  });
  await t.withIdentity({ subject: `${u}|s` }).mutation(api.accountDelete.start, { confirm: "ana@example.com" });
  for (let i = 0; i < 50 && (await t.run(async (ctx) => (await ctx.db.query("accountDeletions").first())?.step)) !== "done"; i++) {
    vi.advanceTimersByTime(15_000);
    await t.finishInProgressScheduledFunctions();
  }
  return t.withIdentity({ subject: `${olive}|s` });
}

// Time passes by `ms`, with the every-minute run (crons.ts) and the tries it starts.
async function wait(t: T, ms: number) {
  for (let left = ms; left > 0; left -= 60_000) {
    vi.advanceTimersByTime(Math.min(60_000, left));
    await t.mutation(internal.billingCancels.due, {});
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
}

const row = (t: T) => t.run(async (ctx) => (await ctx.db.query("billingCancels").collect())[0] ?? null);
const logged = (t: T) => t.run(async (ctx) => (await ctx.db.query("adminLog").collect()).filter((l) => l.action === "billingCancelFailed"));

test("Stripe refusing three times, then confirming: cancelled, after 1, 5 and 30 minutes, and logged once", async () => {
  const t = convexTest(schema, modules);
  answers = [503, 503, 503, 200];
  const olive = await deleted(t);
  expect(cancels).toEqual(["DELETE https://api.stripe.com/v1/subscriptions/sub_ana"]);
  expect(await row(t)).toMatchObject({ tries: 1, lastError: "Stripe returned 503." });
  await wait(t, 60_000);
  expect(cancels).toHaveLength(2);
  await wait(t, 5 * 60_000);
  expect(cancels).toHaveLength(3);
  expect((await olive.action(api.adminPeople.spending, {})).cancels).toMatchObject({ count: 1, error: "Stripe returned 503." });
  await wait(t, 30 * 60_000);
  expect(cancels).toHaveLength(4);
  expect(await row(t)).toMatchObject({ tries: 4, doneAt: expect.any(Number) });
  expect(await logged(t)).toHaveLength(1);
  expect((await olive.action(api.adminPeople.spending, {})).cancels).toBeNull();
  // Kept 30 days, then gone.
  vi.advanceTimersByTime(29 * 24 * 60 * 60_000);
  await t.mutation(internal.billingCancels.due, {});
  expect(await row(t)).not.toBeNull();
  vi.advanceTimersByTime(2 * 24 * 60 * 60_000);
  await t.mutation(internal.billingCancels.due, {});
  expect(await row(t)).toBeNull();
});

test("Stripe never confirming: tried every hour, logged each day, and shown to operators until it does", async () => {
  const t = convexTest(schema, modules);
  answers = [500];
  const olive = await deleted(t);
  await wait(t, 26 * 60 * 60_000);
  const r = await row(t);
  expect(r?.doneAt).toBeUndefined();
  expect(r?.tries).toBeGreaterThanOrEqual(26);
  expect(await logged(t)).toHaveLength(2);
  expect((await olive.action(api.adminPeople.spending, {})).cancels).toMatchObject({ count: 1, error: "Stripe returned 500." });
});

test("Stripe has no such subscription: that counts as cancelled", async () => {
  const t = convexTest(schema, modules);
  answers = [404];
  await deleted(t);
  expect(await row(t)).toMatchObject({ tries: 1, doneAt: expect.any(Number) });
  expect(await logged(t)).toHaveLength(0);
});

test("Stripe not connected: never counted as cancelled, still tried and shown to operators", async () => {
  const t = convexTest(schema, modules);
  const olive = await deleted(t, { stripe: false });
  await wait(t, 2 * 60 * 60_000);
  expect(cancels).toEqual([]);
  const r = await row(t);
  expect(r?.doneAt).toBeUndefined();
  expect(r?.tries).toBeGreaterThan(1);
  expect(r?.lastError).toMatch("Stripe isn’t connected");
  expect((await olive.action(api.adminPeople.spending, {})).cancels).toMatchObject({ count: 1 });
  expect(await logged(t)).toHaveLength(1);
});
