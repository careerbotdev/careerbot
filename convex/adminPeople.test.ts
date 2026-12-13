import { convexTest, type TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as adminPeople from "./adminPeople";
import { monthStart } from "./budgets";
import { addSpend } from "./tallies";
import { NEED_HIGHER_ROLE, NOT_OPERATOR } from "./operators";
import { builtInPlan } from "./plan";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const NOW = new Date("2026-10-13T12:00:00Z").getTime();
type T = TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  delete process.env.CAREERBOT_MODE;
  process.env.MASTER_KEY_V1 = "3a".repeat(32);
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-platform";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  process.env.PLATFORM_AI_ALLOWANCE_USD = "5";
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.MASTER_KEY_V1;
  delete process.env.PLATFORM_OPENROUTER_API_KEY;
  delete process.env.PLATFORM_AI_LIMIT_USD;
  delete process.env.PLATFORM_AI_ALLOWANCE_USD;
  delete process.env.CAREERBOT_MODE;
});

const PRIVATE = ["SECRET-STORY", "SECRET-FACT", "SECRET-RESUME", "SECRET-GOAL", "SECRET-JOB"];

// An operator, a person with a workspace holding private things to keep out of admin reads, and a stranger.
async function setup(t: T) {
  return t.run(async (ctx) => {
    const op = await ctx.db.insert("users", { name: "Olive Operator", email: "olive@example.com" });
    await ensureWorkspace(ctx, op);
    await ctx.db.insert("operators", { userId: op, role: "owner" });
    const priya = await ctx.db.insert("users", { name: "Priya Raman", email: "priya@example.com", emailVerificationTime: 0, lastSignInAt: NOW - 3_600_000 });
    const w = await ensureWorkspace(ctx, priya);
    await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "SECRET-STORY", body: "SECRET-STORY body", version: 1, updatedAt: 0 });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "goals", title: "Goals", body: "SECRET-GOAL", version: 1, updatedAt: 0 });
    await ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey: "acme", data: { text: "SECRET-FACT" }, sources: [], at: 0 });
    await ctx.db.insert("jobs", { workspaceId: w, kind: "extract", args: { note: "SECRET-JOB" }, status: "done" });
    const spend = async (purpose: string, costUsd: number) => {
      const id = await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose, costUsd, at: NOW, ok: true });
      await addSpend(ctx, (await ctx.db.get(id))!);
    };
    await spend("read a story", 0.3);
    await spend("write a resume", 0.2);
    const stranger = await ctx.db.insert("users", { name: "Sam", email: "sam@example.com" });
    await ensureWorkspace(ctx, stranger);
    return { op, priya, w, stranger };
  });
}

const as = (t: T, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s` });
const paginationOpts = { numItems: 25, cursor: null };
type Caller = Pick<T, "query" | "mutation" | "action">;

// Every public admin function, called with arguments it would accept. A new one without a line here fails the first test.
function calls(target: Id<"users">, planId: Id<"plans">, inviteId: Id<"invites">): Record<string, (c: Caller) => Promise<unknown>> {
  return {
    people: (c) => c.query(api.adminPeople.people, { invites: false, paginationOpts }),
    findPeople: (c) => c.query(api.adminPeople.findPeople, { search: "priya" }),
    findWaitlist: (c) => c.query(api.adminPeople.findWaitlist, {}),
    personDetails: (c) => c.query(api.adminPeople.personDetails, { userId: target }),
    costByStep: (c) => c.action(api.adminPeople.costByStep, {}),
    funnel: (c) => c.action(api.adminPeople.funnel, {}),
    spending: (c) => c.action(api.adminPeople.spending, {}),
    log: (c) => c.query(api.adminPeople.log, { paginationOpts }),
    invite: (c) => c.mutation(api.adminPeople.invite, { email: "new@example.com" }),
    updateInvite: (c) => c.mutation(api.adminPeople.updateInvite, { inviteId, note: "x" }),
    resendInvite: (c) => c.mutation(api.adminPeople.resendInvite, { email: "new@example.com" }),
    revokeInvite: (c) => c.mutation(api.adminPeople.revokeInvite, { email: "new@example.com" }),
    setAllowance: (c) => c.mutation(api.adminPeople.setAllowance, { userId: target, allowanceUsd: 50 }),
    setPlan: (c) => c.mutation(api.adminPeople.setPlan, { userId: target, planId }),
    updateUser: (c) => c.mutation(api.adminPeople.updateUser, { userId: target, name: "Priya" }),
    updateUserNote: (c) => c.mutation(api.adminPeople.updateUserNote, { userId: target, note: "hi" }),
    verifyUserEmail: (c) => c.mutation(api.adminPeople.verifyUserEmail, { userId: target }),
    signOutUser: (c) => c.mutation(api.adminPeople.signOutUser, { userId: target }),
    grantCredit: (c) => c.mutation(api.adminPeople.grantCredit, { userId: target, usd: 5 }),
    suspend: (c) => c.mutation(api.adminPeople.suspend, { userId: target }),
    restore: (c) => c.mutation(api.adminPeople.restore, { userId: target }),
    deletePerson: (c) => c.mutation(api.adminPeople.deletePerson, { userId: target, confirm: "priya@example.com" }),
  };
}

// What a call was refused with, or "allowed".
async function refusal(run: Promise<unknown>) {
  try {
    await run;
    return "allowed";
  } catch (e) {
    if (e instanceof ConvexError) return String(e.data);
    throw e;
  }
}

test("every admin function refuses anyone who isn't an operator, signed in or not, and refuses operators on a self-hosted copy", async () => {
  const t = convexTest(schema, modules);
  const { op, priya, stranger } = await setup(t);
  const { planId, inviteId } = await t.run(async (ctx) => {
    const planId = await ctx.db.insert("plans", { ...builtInPlan(), visibility: "private", order: 1, at: 0 });
    const inviteId = await ctx.db.insert("invites", { token: "tmp", status: "open", expiresAt: NOW + 86_400_000 });
    await ctx.db.delete(inviteId);
    return { planId, inviteId };
  });
  const all = calls(priya, planId, inviteId);
  const registered = Object.entries(adminPeople)
    .filter(([, f]) => typeof f === "function" && ("isQuery" in f || "isMutation" in f || "isAction" in f) && "isPublic" in f)
    .map(([name]) => name);
  expect(registered.sort()).toEqual(Object.keys(all).sort());
  for (const [name, call] of Object.entries(all)) {
    expect([name, await refusal(call(as(t, stranger)))]).toEqual([name, NOT_OPERATOR]);
    expect([name, await refusal(call(t))]).toEqual([name, NOT_OPERATOR]);
  }
  process.env.CAREERBOT_MODE = "self-hosted";
  for (const call of Object.values(all)) expect(await refusal(call(as(t, op)))).toBe(NOT_OPERATOR);
  // Nothing was changed by the refused calls.
  await t.run(async (ctx) => {
    expect(await ctx.db.query("invites").collect()).toEqual([]);
    expect(await ctx.db.query("suspensions").collect()).toEqual([]);
    expect(await ctx.db.query("adminLog").collect()).toEqual([]);
  });
});

test("admin reads show who someone is, their status, activity and AI cost, and nothing from their workspace", async () => {
  const t = convexTest(schema, modules);
  const { op } = await setup(t);
  const asOp = as(t, op);
  await asOp.mutation(api.adminPeople.invite, { email: "tom@example.com" });
  const people = (await asOp.query(api.adminPeople.people, { invites: false, paginationOpts })).page;
  people.push(...(await asOp.query(api.adminPeople.people, { invites: true, paginationOpts })).page);
  const costs = await asOp.action(api.adminPeople.costByStep, {});
  const log = (await asOp.query(api.adminPeople.log, { paginationOpts })).page;
  const everything = JSON.stringify([people, costs, log]);
  for (const secret of PRIVATE) expect(everything).not.toContain(secret);
  const priya = people.find((p) => p.email === "priya@example.com")!;
  expect(priya).toMatchObject({ name: "Priya Raman", status: "active", spentUsd: expect.any(Number), plan: { source: "platform", allowanceUsd: 5 } });
  expect(priya.lastActive).toBeGreaterThanOrEqual(NOW - 3_600_000);
  expect(people.find((p) => p.email === "tom@example.com")).toMatchObject({ status: "invited", userId: null, expiresAt: NOW + 14 * 86_400_000, link: expect.stringMatching(/^\/invite\//) });
  expect(costs.person).toMatchObject({ people: 1 });
  expect(costs.person.totalUsd).toBeCloseTo(0.5);
  expect(costs.steps.map((s) => [s.step, s.people])).toEqual([
    ["read a story", 1],
    ["write a resume", 1],
  ]);
});

test("invite, resend and revoke, set an allowance, suspend and restore: each works and is logged", async () => {
  const t = convexTest(schema, modules);
  const { op, priya } = await setup(t);
  const asOp = as(t, op);
  const { link } = await asOp.mutation(api.adminPeople.invite, { email: "Tom@Example.com" });
  const { link: again } = await asOp.mutation(api.adminPeople.resendInvite, { email: "tom@example.com" });
  expect(again).not.toBe(link);
  expect((await t.query(api.invites.lookup, { token: link.slice("/invite/".length) })).state).toBe("unknown");
  await asOp.mutation(api.adminPeople.revokeInvite, { email: "tom@example.com" });
  expect((await t.query(api.invites.lookup, { token: again.slice("/invite/".length) })).state).toBe("revoked");
  expect(await refusal(asOp.mutation(api.adminPeople.invite, { email: "priya@example.com" }))).toContain("already has an account");

  await asOp.mutation(api.adminPeople.setAllowance, { userId: priya, allowanceUsd: 8 });
  expect((await asOp.query(api.adminPeople.people, { invites: false, paginationOpts })).page.find((p) => p.userId === priya)?.plan).toMatchObject({ allowanceUsd: 8, override: true });
  expect(await refusal(asOp.mutation(api.adminPeople.setAllowance, { userId: priya, allowanceUsd: -1 }))).toContain("0 or more");

  await t.run(async (ctx) => {
    await ctx.db.insert("authSessions", { userId: priya, expirationTime: NOW + 86_400_000 });
  });
  await asOp.mutation(api.adminPeople.suspend, { userId: priya });
  expect(await refusal(asOp.mutation(api.adminPeople.suspend, { userId: op }))).toContain("suspend yourself");
  await t.run(async (ctx) => {
    expect(await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", priya)).collect()).toEqual([]);
  });
  const after = (await asOp.query(api.adminPeople.people, { invites: false, paginationOpts })).page.find((p) => p.userId === priya);
  expect(after).toMatchObject({ status: "suspended", plan: { allowanceUsd: 0 } });
  await asOp.mutation(api.adminPeople.restore, { userId: priya });
  expect((await asOp.query(api.adminPeople.people, { invites: false, paginationOpts })).page.find((p) => p.userId === priya)).toMatchObject({ status: "active", plan: { allowanceUsd: 8, override: true } });

  const log = (await asOp.query(api.adminPeople.log, { paginationOpts })).page;
  expect(log.map((e) => [e.action, e.email, e.by])).toEqual([
    ["restored", "priya@example.com", "Olive Operator"],
    ["suspended", "priya@example.com", "Olive Operator"],
    ["allowanceSet", "priya@example.com", "Olive Operator"],
    ["inviteRevoked", "tom@example.com", "Olive Operator"],
    ["inviteResent", "tom@example.com", "Olive Operator"],
    ["invited", "tom@example.com", "Olive Operator"],
  ]);
  expect(log[2].amountUsd).toBe(8);
});

test("margin: what each person paid this month (plan invoices and top-ups) less their AI on CareerBot's key and Stripe's fee, per person and by plan", async () => {
  const t = convexTest(schema, modules);
  const { op, priya, w } = await setup(t);
  const asOp = as(t, op);
  const pro = await t.run((ctx) =>
    ctx.db.insert("plans", { ...builtInPlan(), name: "Pro", visibility: "public", price: { cents: 1900, interval: "month", trialDays: 0 }, order: 1, at: 0 }),
  );
  await asOp.mutation(api.adminPeople.setPlan, { userId: priya, planId: pro });
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_priya" });
  // Stripe: her $19 plan invoice (sent twice, counted once), a $10 top-up, and last month's invoice, which doesn't count.
  await t.mutation(internal.stripe.recordInvoice, { customerId: "cus_priya", invoiceId: "in_1", cents: 1900 });
  await t.mutation(internal.stripe.recordInvoice, { customerId: "cus_priya", invoiceId: "in_1", cents: 1900 });
  await t.mutation(internal.stripe.applyTopUp, { workspaceId: w, customerId: "cus_priya", usd: 10, sessionId: "cs_1", cents: 1000 });
  await t.run(async (ctx) => {
    await ctx.db.insert("charges", { workspaceId: w, kind: "plan", cents: 1900, feeCents: 85, stripeId: "in_0", at: monthStart(NOW) - 1 });
    // AI on CareerBot's key costs CareerBot; AI on her own key doesn't.
    await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose: "extract", costUsd: 1.25, ok: true, platform: true, at: NOW - 1000 });
    await ctx.db.insert("usage", { workspaceId: w, service: "openrouter", purpose: "extract", costUsd: 3, ok: true, at: NOW - 1000 });
  });
  // Stripe's fee: 2.9% and 30¢ on each payment: 85¢ on $19, 59¢ on $10.
  const expected = { paidCents: 2900, aiCents: 125, feeCents: 144, marginCents: 2900 - 125 - 144 };
  await t.mutation(internal.adminTotals.backfillOne, { workspaceId: w });
  const people = (await asOp.query(api.adminPeople.people, { invites: false, paginationOpts })).page;
  expect(people.find((p) => p.email === "priya@example.com")?.margin).toEqual(expected);
  expect(people.find((p) => p.email === "sam@example.com")?.margin).toEqual({ paidCents: 0, aiCents: 0, feeCents: 0, marginCents: 0 });

  const spending = await asOp.action(api.adminPeople.spending, {});
  expect(spending.margin).toEqual(expected);
  expect(spending.byPlan[0]).toEqual({ plan: "Pro", people: 1, ...expected });
  expect(spending.byPlan.slice(1).every((p) => p.paidCents === 0 && p.marginCents === 0)).toBe(true);
});

test("Sign-ups: how many workspaces reached each step, of everyone and of the last 30 days", async () => {
  const t = convexTest(schema, modules);
  const { op, w } = await setup(t);
  const old = await t.run(async (ctx) => ensureWorkspace(ctx, await ctx.db.insert("users", { name: "Old", email: "old@example.com" })));
  await t.run(async (ctx) => {
    await ctx.db.insert("funnel", { workspaceId: old, step: "signedUp", at: NOW - 60 * 86_400_000 });
    await ctx.db.insert("funnel", { workspaceId: old, step: "firstStory", at: NOW - 59 * 86_400_000 });
  });
  await t.mutation(internal.funnel.reached, { workspaceId: w, step: "signedUp" });
  await t.mutation(internal.funnel.reached, { workspaceId: w, step: "firstStory" });
  await t.mutation(internal.funnel.reached, { workspaceId: w, step: "firstFact" });
  const { since, steps } = await as(t, op).action(api.adminPeople.funnel, {});
  expect(since).toBe(NOW - 60 * 86_400_000);
  const count = Object.fromEntries(steps.map((s) => [s.step, [s.all, s.recent]]));
  expect(count).toMatchObject({ signedUp: [2, 1], firstStory: [2, 1], firstFact: [1, 1], paid: [0, 0], firstPursuit: [0, 0] });
});

test("percentile is the nearest rank", () => {
  expect(adminPeople.percentile([], 0.5)).toBe(0);
  expect(adminPeople.percentile([1, 2, 3, 4], 0.5)).toBe(2);
  expect(adminPeople.percentile([1, 2, 3, 4], 0.95)).toBe(4);
  expect(adminPeople.percentile([7], 0.95)).toBe(7);
});

test("operator invite management, search/filters, suspension reasons, support details and guarded deletion", async () => {
  const t = convexTest(schema, modules);
  const { op, priya, w } = await setup(t);
  const asOp = as(t, op);
  const pro = await t.run((ctx) =>
    ctx.db.insert("plans", { ...builtInPlan(), name: "Pro", visibility: "public", price: { cents: 1900, interval: "month", trialDays: 0 }, order: 1, at: 0 }),
  );

  // Shareable single-use link invite + edit + resend + revoke by inviteId
  const created = await asOp.mutation(api.adminPeople.invite, { claimable: true, label: "Alex via iMessage", note: "Friend from Austin", planId: pro, allowanceUsd: 15 });
  expect(created.link).toMatch(/^\/invite\//);
  await asOp.mutation(api.adminPeople.updateInvite, { inviteId: created.inviteId, note: "Updated note", allowanceUsd: 20 });
  const resent = await asOp.mutation(api.adminPeople.resendInvite, { inviteId: created.inviteId });
  expect(resent.link).not.toBe(created.link);
  expect(resent.emailed).toBe(false);

  // Search & filter across accounts and invites
  const foundNote = await asOp.query(api.adminPeople.findPeople, { search: "Updated note" });
  expect(foundNote.invites).toHaveLength(1);
  expect(foundNote.invites[0]).toMatchObject({ name: "Alex via iMessage", claimable: true, inviteAllowanceUsd: 20 });

  await asOp.mutation(api.adminPeople.revokeInvite, { inviteId: created.inviteId });
  const revoked = await asOp.query(api.adminPeople.findPeople, { status: "revoked" });
  expect(revoked.invites.map((i) => i.inviteId)).toContain(created.inviteId);

  // Suspension reason + privacy-safe personDetails (with Stripe customer & failed job label)
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_priya_support" });
  await t.run(async (ctx) => {
    await ctx.db.insert("jobs", { workspaceId: w, kind: "extract", args: {}, status: "failed", error: "boom" });
  });
  await asOp.mutation(api.adminPeople.suspend, { userId: priya, reason: "Duplicate test account" });
  const suspendedList = await asOp.query(api.adminPeople.findPeople, { status: "suspended" });
  expect(suspendedList.accounts.map((a) => a.userId)).toEqual([priya]);
  expect(suspendedList.accounts[0].suspensionReason).toBe("Duplicate test account");

  const details = await asOp.query(api.adminPeople.personDetails, { userId: priya });
  expect(details).toMatchObject({
    email: "priya@example.com",
    status: "suspended",
    suspensionReason: "Duplicate test account",
    stripeCustomerId: "cus_priya_support",
  });
  expect(details.recentFailures).toHaveLength(1);

  // Guarded operator deletion: refuses self, refuses wrong email, succeeds on exact match
  await expect(asOp.mutation(api.adminPeople.deletePerson, { userId: op, confirm: "op@example.com" })).rejects.toThrow(/own account/);
  await expect(asOp.mutation(api.adminPeople.deletePerson, { userId: priya, confirm: "wrong@example.com" })).rejects.toThrow(/Type priya@example\.com/);
  await asOp.mutation(api.adminPeople.deletePerson, { userId: priya, confirm: "priya@example.com" });
  const logs = (await asOp.query(api.adminPeople.log, { paginationOpts })).page;
  expect(logs.some((l) => l.action === "accountDeleted" && l.email === "priya@example.com")).toBe(true);
});

test("tiered operator roles, operator suspend protection, unified waitlist, rich personDetails privacy and comp credits", async () => {
  const t = convexTest(schema, modules);
  const { op, priya, w, stranger } = await setup(t);
  const asOp = as(t, op);
  const asStranger = as(t, stranger);
  const pro = await t.run((ctx) =>
    ctx.db.insert("plans", { ...builtInPlan(), name: "Pro", visibility: "public", price: { cents: 1900, interval: "month", trialDays: 0 }, order: 1, at: 0 }),
  );

  // Last-owner & self-demotion protection.
  expect(await refusal(asOp.mutation(api.operators.setRole, { userId: op, role: null }))).toContain("own owner access");
  await asOp.mutation(api.operators.setRole, { userId: stranger, role: "support" });
  expect(await asStranger.query(api.operators.me, {})).toEqual({ isOperator: true, role: "support", userId: stranger });

  // Support role boundaries: allowed notes/verify/signOut/credit<=50/waitlist; refused setPlan/suspend/delete/setRole/credit>50.
  await asStranger.mutation(api.adminPeople.updateUserNote, { userId: priya, note: "VIP tester" });
  expect(await refusal(asStranger.mutation(api.adminPeople.setPlan, { userId: priya, planId: pro }))).toBe(NEED_HIGHER_ROLE);
  expect(await refusal(asStranger.mutation(api.adminPeople.suspend, { userId: priya }))).toBe(NEED_HIGHER_ROLE);
  expect(await refusal(asStranger.mutation(api.adminPeople.deletePerson, { userId: priya, confirm: "priya@example.com" }))).toBe(NEED_HIGHER_ROLE);
  expect(await refusal(asStranger.mutation(api.operators.setRole, { userId: priya, role: "support" }))).toBe(NEED_HIGHER_ROLE);
  expect(await refusal(asStranger.mutation(api.adminPeople.grantCredit, { userId: priya, usd: 100 }))).toContain("$50");
  await asStranger.mutation(api.adminPeople.grantCredit, { userId: priya, usd: 10, reason: "Support goodwill" });

  // Operator cannot suspend another operator (even an owner cannot suspend an admin without revoking role first).
  await asOp.mutation(api.operators.setRole, { userId: stranger, role: "admin" });
  expect(await refusal(asOp.mutation(api.adminPeople.suspend, { userId: stranger }))).toContain("Revoke operator access");
  expect(await refusal(asStranger.mutation(api.adminPeople.suspend, { userId: op }))).toContain("Revoke operator access");
  // Admin can edit user profile fields, still cannot delete accounts.
  await asStranger.mutation(api.adminPeople.updateUser, { userId: priya, name: "Priya R.", operatorNote: "Updated VIP" });
  expect(await refusal(asStranger.mutation(api.adminPeople.deletePerson, { userId: priya, confirm: "priya@example.com" }))).toBe(NEED_HIGHER_ROLE);

  // Unified Waitlist: search, note, invite emits waitlistInvited, removeEntry removes and logs.
  await t.mutation(api.waitlist.join, { email: "wait1@example.com", source: "hero" });
  await t.mutation(api.waitlist.join, { email: "wait2@example.com", source: "sign-in" });
  const wl = await asOp.query(api.adminPeople.findWaitlist, { status: "waiting" });
  expect(wl.rows.map((r) => r.email).sort()).toEqual(["wait1@example.com", "wait2@example.com"]);
  const w1 = wl.rows.find((r) => r.email === "wait1@example.com")!;
  const w2 = wl.rows.find((r) => r.email === "wait2@example.com")!;
  await asStranger.mutation(api.waitlist.updateNote, { id: w1.id, note: "Priority" });
  await asStranger.mutation(api.adminPeople.invite, { email: "wait1@example.com" });
  await asStranger.mutation(api.waitlist.removeEntry, { id: w2.id });
  const wlAfter = await asOp.query(api.adminPeople.findWaitlist, {});
  expect(wlAfter.rows.map((r) => [r.email, r.state, r.note])).toEqual([["wait1@example.com", "invited", "Priority"]]);

  // Rich personDetails stays 100% free of workspace career content (PRIVATE) while exposing billing/config/activity metadata.
  await t.run(async (ctx) => {
    await ctx.db.insert("authSessions", { userId: priya, expirationTime: NOW + 86_400_000 });
    await ctx.db.insert("emails", { to: "priya@example.com", kind: "welcome", subject: "Welcome to CareerBot", status: "sent", at: NOW });
    await ctx.db.insert("charges", { workspaceId: w, kind: "plan", cents: 1900, feeCents: 85, stripeId: "in_detail", at: NOW, counted: true });
  });
  const details = await asOp.query(api.adminPeople.personDetails, { userId: priya });
  expect(details).toMatchObject({
    name: "Priya R.",
    operatorNote: "Updated VIP",
    activeSessions: 1,
    emailVerified: true,
  });
  expect(details.topUps.some((x) => x.sessionId.startsWith("comp:") && x.usd === 10)).toBe(true);
  expect(details.charges.some((x) => x.stripeId === "in_detail")).toBe(true);
  expect(details.recentEmails.some((x) => x.subject === "Welcome to CareerBot")).toBe(true);
  expect(details.recentLog.some((x) => x.action === "creditGranted")).toBe(true);
  const serialized = JSON.stringify(details);
  for (const secret of PRIVATE) expect(serialized).not.toContain(secret);

  // Force sign-out ends sessions without suspending.
  expect(await asStranger.mutation(api.adminPeople.signOutUser, { userId: priya })).toEqual({ count: 1 });
  expect((await asOp.query(api.adminPeople.personDetails, { userId: priya })).activeSessions).toBe(0);
  expect((await asOp.query(api.adminPeople.personDetails, { userId: priya })).status).toBe("active");

  // Filterable log includes waitlistInvited & waitlistRemoved.
  const waitlistLogs = (await asOp.query(api.adminPeople.log, { paginationOpts, action: "waitlistInvited" })).page;
  expect(waitlistLogs.map((l) => l.email)).toContain("wait1@example.com");
});
