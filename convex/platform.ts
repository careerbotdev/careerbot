import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, query } from "./_generated/server";
import { monthStart } from "./budgets";
import { canSend, sendEmail, siteUrl } from "./email";
import { testEmail } from "./emailMessages";
import { action, mutation } from "./functions";
import { hasAccount } from "./invites";
import { openrouterHeaders } from "./openrouterApp";
import { requireOperator } from "./operators";
import { platformMonth, platformRow, resumePlatformHeld } from "./plan";
import { seal } from "./secretBox";

// careerbot.dev's own settings, for its operators (Settings: Sign-ups and Platform): who can join and the plan new
// people start on, CareerBot's OpenRouter key and the most it spends a month across everyone (plan.ts reads them), the
// address emails come from (email.ts), and Stripe (stripe.ts). Keys are checked with their service before they're kept,
// sealed, and only their last 4 characters are ever shown. Every change is written to the operators' log.

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

async function row(ctx: MutationCtx) {
  const found = await platformRow(ctx);
  if (found) return found;
  const id = await ctx.db.insert("platform", { signups: "invite", at: Date.now() });
  return (await ctx.db.get(id))!;
}

const record = (ctx: MutationCtx, by: Id<"users">, action: Doc<"adminLog">["action"], detail: string) =>
  ctx.db.insert("adminLog", { at: Date.now(), by, action, email: "", detail });

// Who can join, for the sign-in screen (anyone may read it): invite only, the waitlist, or open.
export const signupMode = query({
  args: {},
  handler: async (ctx) => (await platformRow(ctx))?.signups ?? "invite",
});

// What Settings shows: never a key, only its last 4.
export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requireOperator(ctx);
    const p = await platformRow(ctx);
    const month = await platformMonth(ctx, monthStart());
    const lastEmail = await ctx.db.query("emails").withIndex("by_at").order("desc").first();
    const envKey = !!process.env.PLATFORM_OPENROUTER_API_KEY?.trim() && month.limitUsd !== null;
    const plans = await ctx.db.query("plans").withIndex("by_order").collect();
    const publicPlans = plans.filter((pl) => pl.visibility === "public" && !pl.archived);
    const defaultPlan = p?.defaultPlanId ? plans.find((pl) => pl._id === p.defaultPlanId) ?? null : null;
    const openSignupPlan = defaultPlan && defaultPlan.visibility === "public" && !defaultPlan.archived ? defaultPlan : publicPlans[0] ?? null;
    const unsyncedPublic = publicPlans.filter((pl) => !!pl.price && !pl.stripe?.priceId).map((pl) => pl.name);
    return {
      signups: p?.signups ?? "invite",
      defaultPlanId: p?.defaultPlanId ?? null,
      openSignupPlanName: openSignupPlan?.name ?? null,
      publicPlanCount: publicPlans.length,
      unsyncedPublic,
      ai: p?.ai ? { last4: p.ai.last4, limitUsd: p.ai.limitUsd, from: "settings" as const } : envKey ? { last4: null, limitUsd: month.limitUsd!, from: "environment" as const } : null,
      spentUsd: month.spentUsd,
      email: { fromAddress: p?.email?.fromAddress ?? "hello@careerbot.dev", fromName: p?.email?.fromName ?? "CareerBot", replyTo: p?.email?.replyTo ?? null, canSend: canSend() },
      lastEmail: lastEmail ? { at: lastEmail.at, status: lastEmail.status, error: lastEmail.error ?? null } : null,
      stripe: p?.stripe
        ? {
            last4: p.stripe.last4,
            live: p.stripe.live,
            accountName: p.stripe.accountName ?? null,
            accountId: p.stripe.accountId,
            listening: !!p.stripe.webhookId,
            automaticTax: !!p.stripe.automaticTax,
          }
        : null,
    };
  },
});

export const setSignups = mutation({
  args: { signups: v.union(v.literal("invite"), v.literal("waitlist"), v.literal("open")) },
  handler: async (ctx, { signups }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const p = await row(ctx);
    await ctx.db.patch(p._id, { signups, at: Date.now() });
    await record(ctx, userId, "signupsSet", { invite: "Invite only", waitlist: "Waitlist, let in by hand", open: "Open" }[signups]);
    if (signups === "open" && p.stripe) {
      for (const pl of await ctx.db.query("plans").withIndex("by_order").collect()) {
        if (pl.visibility === "public" && !pl.archived && pl.price && !pl.stripe?.priceId)
          await ctx.scheduler.runAfter(0, internal.stripe.syncPlan, { planId: pl._id });
      }
    }
  },
});

export const setStripeAutomaticTax = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const { userId } = await requireOperator(ctx, "owner");
    const p = await row(ctx);
    if (!p.stripe) throw new ConvexError("Connect Stripe first.");
    await ctx.db.patch(p._id, { stripe: { ...p.stripe, automaticTax: enabled || undefined }, at: Date.now() });
    await record(ctx, userId, "platformSet", `Stripe automatic tax: ${enabled ? "on" : "off"}`);
  },
});

// CareerBot's OpenRouter key, checked with OpenRouter first, and the most it spends a month across everyone.
export const setAiKey = action({
  args: { key: v.string(), limitUsd: v.number() },
  handler: async (ctx, { key, limitUsd }): Promise<{ ok: true } | { ok: false; message: string }> => {
    await ctx.runQuery(internal.platform.operator, { minRole: "owner" });
    const trimmed = key.trim();
    if (!trimmed) return { ok: false, message: "Paste CareerBot’s OpenRouter key." };
    if (!(Number.isFinite(limitUsd) && limitUsd > 0)) return { ok: false, message: "Set the most it spends a month, in dollars." };
    const res = await fetch("https://openrouter.ai/api/v1/key", { headers: openrouterHeaders({ Authorization: `Bearer ${trimmed}` }) });
    if (!res.ok) return { ok: false, message: "OpenRouter didn't accept that key." };
    await ctx.runMutation(internal.platform.storeAiKey, { sealed: await seal(trimmed), last4: trimmed.slice(-4), limitUsd });
    return { ok: true };
  },
});

// An action's caller check: the signed-in person is an operator with at least minRole (returns their id).
export const operator = internalQuery({
  args: { minRole: v.optional(v.union(v.literal("owner"), v.literal("admin"), v.literal("support"))) },
  handler: async (ctx, { minRole }) => (await requireOperator(ctx, minRole ?? "support")).userId,
});

export const storeAiKey = internalMutation({
  args: { sealed: v.string(), last4: v.string(), limitUsd: v.number() },
  handler: async (ctx, { sealed, last4, limitUsd }) => {
    const { userId } = await requireOperator(ctx, "owner");
    await ctx.db.patch((await row(ctx))._id, { ai: { sealed, last4, limitUsd, setAt: Date.now() }, at: Date.now() });
    await record(ctx, userId, "platformSet", `CareerBot’s OpenRouter key (…${last4})`);
  },
});

export const setAiLimit = mutation({
  args: { limitUsd: v.number() },
  handler: async (ctx, { limitUsd }) => {
    const { userId } = await requireOperator(ctx, "owner");
    if (!(Number.isFinite(limitUsd) && limitUsd > 0)) throw new ConvexError("Set the most it spends a month, in dollars.");
    const p = await row(ctx);
    if (!p.ai) throw new ConvexError("Add CareerBot’s OpenRouter key first.");
    await ctx.db.patch(p._id, { ai: { ...p.ai, limitUsd }, at: Date.now() });
    await record(ctx, userId, "platformSet", `Most CareerBot’s AI spends a month: $${limitUsd}`);
    // Raised: work paused waiting on CareerBot's AI picks up.
    await resumePlatformHeld(ctx);
  },
});

export const setEmail = mutation({
  args: { fromAddress: v.string(), fromName: v.string(), replyTo: v.union(v.string(), v.null()) },
  handler: async (ctx, { fromAddress, fromName, replyTo }) => {
    const { userId } = await requireOperator(ctx, "owner");
    const address = fromAddress.trim().toLowerCase();
    if (!EMAIL.test(address) || !address.endsWith("@careerbot.dev")) throw new ConvexError("Send from an address at careerbot.dev.");
    if (!fromName.trim()) throw new ConvexError("Give the sender a name.");
    const reply = replyTo?.trim().toLowerCase() || undefined;
    if (reply && !EMAIL.test(reply)) throw new ConvexError("That reply address doesn’t look like an email address.");
    await ctx.db.patch((await row(ctx))._id, { email: { fromAddress: address, fromName: fromName.trim(), ...(reply ? { replyTo: reply } : {}) }, at: Date.now() });
    await record(ctx, userId, "platformSet", `Email from ${fromName.trim()} <${address}>`);
  },
});

// A test email to the operator who asks, to see that sending works.
export const sendTest = action({
  args: {},
  handler: async (ctx): Promise<{ ok: true; to: string } | { ok: false; message: string }> => {
    const userId = await ctx.runQuery(internal.platform.operator, {});
    const to = await ctx.runQuery(internal.platform.emailOf, { userId });
    if (!to) return { ok: false, message: "Your account has no email address to send to." };
    const error = await sendEmail(ctx, { to, kind: "test", by: userId, ...testEmail(siteUrl()) });
    return error ? { ok: false, message: error } : { ok: true, to };
  },
});

export const emailOf = internalQuery({ args: { userId: v.id("users") }, handler: async (ctx, { userId }) => (await ctx.db.get(userId))?.email ?? null });

// The waitlist, newest first: for Sign-ups, to let people in.
export const waitlist = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("waitlist").withIndex("by_at").order("desc")
      .paginate({ ...paginationOpts, numItems: Math.min(50, paginationOpts.numItems), maximumRowsRead: 100 });
    const rows = [];
    for (const r of page.page) {
      if (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", r.email)).first()) continue;
      if (await hasAccount(ctx, r.email)) continue;
      rows.push({ id: r._id, email: r.email, at: r.at, source: r.source ?? null });
    }
    return { ...page, page: rows };
  },
});
