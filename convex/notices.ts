import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type QueryCtx, query } from "./_generated/server";
import { canSend, sendOnce, siteUrl, workspaceEmail } from "./email";
import { priceEmail, termsEmail } from "./emailMessages";
import { dollars as money } from "./prices";
import { mutation } from "./functions";
import { requireOperator } from "./operators";

// Notices an operator sends from Settings, Platform, as the Terms promise: a change to the Terms, to every account, at
// least 14 days before it applies; and a rise in a plan's price, to everyone paying for that plan, applying from each
// one's first renewal at least 30 days after the notice. The operator gives the day it applies and what changes (the
// Terms' changes in plain words; the plan and its new price); a shorter notice is refused. Sent a page at a time
// (page), once per person per notice (email.sendOnce), with how many went counted on the notice and the sending logged.

const DAY = 24 * 60 * 60 * 1000;
export const TERMS_NOTICE_DAYS = 14;
export const PRICE_NOTICE_DAYS = 30;
const PAGE = 100;
const MAX_CHANGES = 10;
const MAX_CHANGE = 300;

const todayStart = (now = Date.now()) => Math.floor(now / DAY) * DAY;

// A day from the date picker (YYYY-MM-DD) as its UTC start, refused when it's sooner than `days` from today.
function effectiveDay(day: string, days: number) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const at = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  if (!Number.isFinite(at)) throw new ConvexError("Choose the day it applies.");
  if (at < todayStart() + days * DAY) throw new ConvexError(`Give at least ${days} days’ notice: choose a day on or after ${new Date(todayStart() + days * DAY).toISOString().slice(0, 10)}.`);
  return at;
}

// A subscription's first renewal on or after `from`: its period's end, a month or year at a time.
export function renewalFrom(periodEnd: number | undefined, interval: "month" | "year", from: number) {
  if (!periodEnd) return from;
  const d = new Date(periodEnd);
  for (let i = 0; d.getTime() < from && i < 1200; i++) {
    if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
    else d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return d.getTime();
}

const paying = (s: Doc<"subscriptions">) => !!s.stripe?.subscriptionId && (s.status === "active" || s.status === "trialing");

// Who a notice would go to now: every account (Terms), or everyone paying for the plan (price).
async function audience(ctx: QueryCtx, planId: Id<"plans"> | null) {
  if (planId) return (await ctx.db.query("subscriptions").withIndex("by_plan", (q) => q.eq("planId", planId)).collect()).filter(paying).length;
  return (await ctx.db.query("workspaces").collect()).filter((w) => !w.demo).length;
}

// For Settings, Platform: the notices sent, newest first, and how many each new one would reach.
export const list = query({
  args: { planId: v.optional(v.id("plans")) },
  handler: async (ctx, { planId }) => {
    await requireOperator(ctx);
    const rows = await ctx.db.query("notices").withIndex("by_at").order("desc").take(20);
    return {
      notices: rows.map((n) => ({ id: n._id, kind: n.kind, at: n.at, effectiveAt: n.effectiveAt, changes: n.changes ?? [], planName: n.planName ?? null, cents: n.cents ?? null, fromCents: n.fromCents ?? null, interval: n.interval ?? null, sent: n.sent, done: n.doneAt !== undefined })),
      accounts: await audience(ctx, null),
      payers: planId ? await audience(ctx, planId) : null,
      canSend: canSend(),
    };
  },
});

export const sendTerms = mutation({
  args: { effectiveDay: v.string(), changes: v.array(v.string()) },
  handler: async (ctx, { effectiveDay: day, changes }) => {
    const { userId } = await requireOperator(ctx, "owner");
    if (!canSend()) throw new ConvexError("Email isn’t set up on this deployment.");
    const effectiveAt = effectiveDay(day, TERMS_NOTICE_DAYS);
    const list = changes.map((c) => c.trim()).filter(Boolean);
    if (!list.length) throw new ConvexError("Say what changes, one change a line.");
    if (list.length > MAX_CHANGES || list.some((c) => c.length > MAX_CHANGE)) throw new ConvexError(`Keep it to ${MAX_CHANGES} short changes.`);
    const id = await ctx.db.insert("notices", { kind: "terms", effectiveAt, changes: list, by: userId, at: Date.now(), sent: 0 });
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "noticeSent", email: "", detail: `Terms change from ${day}` });
    await ctx.scheduler.runAfter(0, internal.notices.page, { id });
    return { reach: await audience(ctx, null) };
  },
});

export const sendPrice = mutation({
  args: { planId: v.id("plans"), cents: v.number(), effectiveDay: v.string() },
  handler: async (ctx, { planId, cents, effectiveDay: day }) => {
    const { userId } = await requireOperator(ctx, "owner");
    if (!canSend()) throw new ConvexError("Email isn’t set up on this deployment.");
    const effectiveAt = effectiveDay(day, PRICE_NOTICE_DAYS);
    const plan = await ctx.db.get(planId);
    if (!plan?.price) throw new ConvexError("Choose a paid plan.");
    if (!(Number.isInteger(cents) && cents > 0)) throw new ConvexError("Set the new price.");
    if (cents === plan.price.cents) throw new ConvexError(`That’s its price now (${money(cents)}).`);
    const id = await ctx.db.insert("notices", {
      kind: "price",
      effectiveAt,
      planId,
      planName: plan.name,
      fromCents: plan.price.cents,
      cents,
      interval: plan.price.interval,
      by: userId,
      at: Date.now(),
      sent: 0,
    });
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "noticeSent", email: "", detail: `${plan.name}: ${money(plan.price.cents)} to ${money(cents)} from renewals on or after ${day}` });
    await ctx.scheduler.runAfter(0, internal.notices.page, { id });
    return { reach: await audience(ctx, planId) };
  },
});

// One page of a notice's people: each emailed once (notice and workspace), counted on the notice once it went
// (email.settle), then the next page.
export const page = internalMutation({
  args: { id: v.id("notices"), cursor: v.optional(v.string()) },
  handler: async (ctx, { id, cursor }) => {
    const notice = await ctx.db.get(id);
    if (!notice || notice.doneAt !== undefined) return;
    const site = siteUrl();
    let next: { isDone: boolean; continueCursor: string };
    if (notice.kind === "terms") {
      const workspaces = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: PAGE });
      next = workspaces;
      for (const w of workspaces.page) {
        const to = !w.demo && (await workspaceEmail(ctx, w._id));
        if (to) await sendOnce(ctx, `notice:${id}:${w._id}`, { to, kind: "terms", ...termsEmail(site, { effectiveAt: notice.effectiveAt, changes: notice.changes ?? [] }) }, { notice: id });
      }
    } else {
      const subs = await ctx.db
        .query("subscriptions")
        .withIndex("by_plan", (q) => q.eq("planId", notice.planId))
        .paginate({ cursor: cursor ?? null, numItems: PAGE });
      next = subs;
      for (const s of subs.page.filter(paying)) {
        const to = await workspaceEmail(ctx, s.workspaceId);
        const interval = notice.interval ?? "month";
        const renewsAt = renewalFrom(s.stripe?.periodEnd, interval, notice.effectiveAt);
        const message = priceEmail(site, { planName: notice.planName ?? "", fromCents: notice.fromCents ?? 0, cents: notice.cents ?? 0, interval, renewsAt });
        if (to) await sendOnce(ctx, `notice:${id}:${s.workspaceId}`, { to, kind: "price", ...message }, { notice: id });
      }
    }
    if (next.isDone) await ctx.db.patch(id, { doneAt: Date.now() });
    if (!next.isDone) await ctx.scheduler.runAfter(0, internal.notices.page, { id, cursor: next.continueCursor });
  },
});
