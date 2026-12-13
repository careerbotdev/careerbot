import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { requireOperator } from "./operators";
import { cancelSubscription } from "./stripe";

// Cancelling the Stripe subscription of an account being deleted (accountDelete.ts), so Stripe stops charging it. The
// subscription and customer ids are copied out of the workspace first (cancelBillingOf), so deleting the workspace goes
// on while cancelling is tried, and tried again, until Stripe confirms it or says it has no such subscription: Stripe
// not connected, unreachable or refusing all leave it to try again. The first try is at once, then after 1 minute, 5
// minutes, 30 minutes and every hour (`due`, every minute from crons.ts, picks up the ones whose time has come). The
// first failure goes to the operators' log, and again each day it's still not done; Settings, Spending shows how many
// are still to cancel. A confirmed one is kept 30 days, then `due` deletes it.

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000];
const HOURLY_MS = 60 * 60_000;
// A try under way holds its row this long, so `due` doesn't start another beside it.
const LEASE_MS = 5 * 60_000;
// How often a cancel that keeps failing is written to the operators' log again.
const LOG_EVERY_MS = 24 * 60 * 60_000;
// How long a confirmed cancel's row stays.
const KEEP_MS = 30 * 24 * 60 * 60_000;
// Rows started, and rows deleted, per run of `due`.
const PAGE = 20;

// When to try again after this many failed tries.
export const retryAfter = (tries: number) => BACKOFF_MS[tries - 1] ?? HOURLY_MS;

async function start(ctx: MutationCtx, row: Doc<"billingCancels">) {
  await ctx.db.patch(row._id, { nextAt: Date.now() + LEASE_MS });
  await ctx.scheduler.runAfter(0, internal.billingCancels.attempt, { id: row._id });
}

// Copies the workspace's Stripe subscription, if it has one, out to be cancelled, and tries at once. Safe to call again.
export async function cancelBillingOf(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  const subscriptionId = sub?.stripe?.subscriptionId;
  if (!sub?.stripe || !subscriptionId) return;
  if (await ctx.db.query("billingCancels").withIndex("by_subscription", (q) => q.eq("subscriptionId", subscriptionId)).first()) return;
  const id = await ctx.db.insert("billingCancels", { subscriptionId, customerId: sub.stripe.customerId, tries: 0, nextAt: Date.now(), at: Date.now() });
  await start(ctx, (await ctx.db.get(id))!);
}

// Every minute (crons.ts): the cancels whose time to try again has come, and confirmed ones older than 30 days, gone.
export const due = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const row of await ctx.db
      .query("billingCancels")
      .withIndex("by_open", (q) => q.eq("doneAt", undefined).lte("nextAt", now))
      .take(PAGE))
      await start(ctx, row);
    for (const row of await ctx.db
      .query("billingCancels")
      .withIndex("by_open", (q) => q.gte("doneAt", 0).lt("doneAt", now - KEEP_MS))
      .take(PAGE))
      await ctx.db.delete(row._id);
  },
});

export const pending = internalQuery({
  args: { id: v.id("billingCancels") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    return row && row.doneAt === undefined ? row.subscriptionId : null;
  },
});

export const attempt = internalAction({
  args: { id: v.id("billingCancels") },
  handler: async (ctx, { id }) => {
    const subscriptionId = await ctx.runQuery(internal.billingCancels.pending, { id });
    if (!subscriptionId) return;
    try {
      await cancelSubscription(ctx, subscriptionId);
    } catch (e) {
      await ctx.runMutation(internal.billingCancels.failed, { id, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    await ctx.runMutation(internal.billingCancels.confirmed, { id });
  },
});

export const confirmed = internalMutation({
  args: { id: v.id("billingCancels") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.doneAt !== undefined) return;
    await ctx.db.patch(id, { doneAt: Date.now(), tries: row.tries + 1, lastError: undefined });
  },
});

export const failed = internalMutation({
  args: { id: v.id("billingCancels"), error: v.string() },
  handler: async (ctx, { id, error }) => {
    const row = await ctx.db.get(id);
    if (!row || row.doneAt !== undefined) return;
    const now = Date.now();
    const tries = row.tries + 1;
    const log = row.loggedAt === undefined || now - row.loggedAt >= LOG_EVERY_MS;
    await ctx.db.patch(id, { tries, lastError: error, nextAt: now + retryAfter(tries), ...(log ? { loggedAt: now } : {}) });
    if (log)
      await ctx.db.insert("adminLog", {
        at: now,
        action: "billingCancelFailed",
        email: "",
        detail: `${row.subscriptionId} (customer ${row.customerId}), tried ${tries} ${tries === 1 ? "time" : "times"}: ${error}`,
      });
  },
});

// For Settings, Spending: how many are still to cancel, since when, and an error Stripe gave for one of them.
export async function stillToCancel(ctx: QueryCtx) {
  const rows = await ctx.db
    .query("billingCancels")
    .withIndex("by_open", (q) => q.eq("doneAt", undefined))
    .take(101);
  if (!rows.length) return null;
  return { count: Math.min(rows.length, 100), more: rows.length > 100, since: Math.min(...rows.map((r) => r.at)), error: rows.find((r) => r.lastError)?.lastError ?? null };
}

// Operator view of individual pending Stripe subscription cancellations (deleted accounts awaiting Stripe cancel).
export const listPending = query({
  args: {},
  handler: async (ctx) => {
    await requireOperator(ctx, "support");
    const rows = await ctx.db.query("billingCancels").withIndex("by_open", (q) => q.eq("doneAt", undefined)).take(50);
    return rows.map((r) => ({
      id: r._id,
      subscriptionId: r.subscriptionId,
      customerId: r.customerId,
      tries: r.tries,
      lastError: r.lastError ?? null,
      at: r.at,
      nextAt: r.nextAt,
    }));
  },
});

// Operator-triggered immediate retry for a stuck billing cancellation.
export const retryNow = mutation({
  args: { id: v.id("billingCancels") },
  handler: async (ctx, { id }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const row = await ctx.db.get(id);
    if (!row || row.doneAt !== undefined) throw new ConvexError("That cancellation is already finished.");
    await start(ctx, row);
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      by: userId,
      action: "billingCancelRetried",
      email: "",
      detail: `${row.subscriptionId} (customer ${row.customerId})`,
    });
  },
});
