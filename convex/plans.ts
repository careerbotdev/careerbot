import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx, query } from "./_generated/server";
import { aiTask, reasoningLevel } from "./aiTasks";
import { mutation } from "./functions";
import { requireOperator } from "./operators";
import { allowanceOf, builtInPlan, largerPlans, planOf, platformRow, switchablePlans } from "./plan";
import { MAX_MARGIN_PCT, MAX_TOP_UP } from "./prices";
import { requireWorkspace } from "./workspaces";

// careerbot.dev's plans (Settings, Plans): an operator makes each from the same few settings (what AI it includes, who
// pays for it, which models and who chooses them, Apollo, the price), and people are put on one by an invite, sign-up
// or an operator (adminPeople.setPlan). Public plans show on the pricing page; private ones are for invites (a beta, a
// model test). A plan with a price is sold through Stripe (stripe.ts), which this keeps in step when it's saved.
// Everything changed is written to the operators' log.

const choice = v.object({ model: v.string(), reasoning: v.optional(reasoningLevel) });
const planFields = {
  name: v.string(),
  summary: v.optional(v.string()),
  features: v.optional(v.array(v.string())),
  visibility: v.union(v.literal("public"), v.literal("private")),
  ai: v.object({
    monthlyUsd: v.number(),
    startUsd: v.number(),
    ownKey: v.union(v.literal("optional"), v.literal("required"), v.literal("off")),
    topUps: v.optional(v.array(v.number())),
    topUpMarginPct: v.optional(v.number()),
  }),
  apollo: v.union(v.literal("ownKey"), v.literal("off")),
  models: v.object({
    choice: v.union(v.literal("any"), v.literal("listed"), v.literal("locked")),
    listed: v.array(v.string()),
    main: v.optional(choice),
    tasks: v.array(v.object({ task: aiTask, model: v.string(), reasoning: v.optional(reasoningLevel) })),
  }),
  price: v.union(v.null(), v.object({ cents: v.number(), interval: v.union(v.literal("month"), v.literal("year")), trialDays: v.number() })),
};

const dollars = (n: number) => Number.isFinite(n) && n >= 0;

// A plan as an operator saves it, checked: a name, amounts that are 0 or more, a model for every task it sets, and with
// the models set by the plan, a main model.
function checked<P extends { name: string; ai: Doc<"plans">["ai"]; models: Doc<"plans">["models"]; price: Doc<"plans">["price"]; features?: string[]; summary?: string }>(plan: P) {
  const name = plan.name.trim();
  if (!name) throw new ConvexError("Give the plan a name.");
  if (!dollars(plan.ai.monthlyUsd) || !dollars(plan.ai.startUsd)) throw new ConvexError("AI amounts are dollars, 0 or more.");
  const topUps = [...new Set(plan.ai.topUps ?? [])].sort((a, b) => a - b);
  if (topUps.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_TOP_UP)) throw new ConvexError(`Top-ups are whole dollars, from 1 to ${MAX_TOP_UP}.`);
  if (topUps.length && plan.ai.ownKey === "required") throw new ConvexError("A plan on people’s own keys has no AI of CareerBot’s to top up.");
  const margin = plan.ai.topUpMarginPct ?? 0;
  if (!Number.isInteger(margin) || margin < 0 || margin > MAX_MARGIN_PCT) throw new ConvexError(`A top-up margin is a whole percent, from 0 to ${MAX_MARGIN_PCT}.`);
  if (plan.price && (!Number.isInteger(plan.price.cents) || plan.price.cents < 0 || !Number.isInteger(plan.price.trialDays) || plan.price.trialDays < 0))
    throw new ConvexError("A price is whole cents, and a trial whole days, 0 or more.");
  if (plan.models.choice === "locked" && !plan.models.main) throw new ConvexError("Choose the plan’s main model, since it sets the models.");
  if (plan.models.choice === "listed" && !plan.models.listed.length && !plan.models.main) throw new ConvexError("List at least one model people can choose.");
  if ([plan.models.main, ...plan.models.tasks].some((c) => c && !c.model.trim())) throw new ConvexError("Choose a model for every task the plan sets.");
  return {
    ...plan,
    name,
    ai: { ...plan.ai, topUps: topUps.length ? topUps : undefined, topUpMarginPct: topUps.length && margin ? margin : undefined },
    summary: plan.summary?.trim() || undefined,
    features: plan.features?.map((f) => f.trim()).filter(Boolean),
    // A free plan with a price of 0 is just free.
    price: plan.price && plan.price.cents > 0 ? plan.price : null,
  };
}

const record = (ctx: MutationCtx, by: Id<"users">, action: Doc<"adminLog">["action"], detail: string) =>
  ctx.db.insert("adminLog", { at: Date.now(), by, action, email: "", detail });

// Plans are needed for invites too, but their headcounts only when looking at Plans.
export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requireOperator(ctx);
    const platform = await platformRow(ctx);
    const page = await ctx.db.query("plans").withIndex("by_order")
      .paginate({ ...paginationOpts, numItems: Math.min(50, paginationOpts.numItems), maximumRowsRead: 100, maximumBytesRead: 2 * 1024 * 1024 });
    return { ...page, page: page.page.map((p) => ({ ...p, isDefault: platform?.defaultPlanId === p._id })) };
  },
});

export const counts = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requireOperator(ctx);
    const platform = await platformRow(ctx);
    const page = await ctx.db.query("workspaces").paginate({ ...paginationOpts, numItems: Math.min(200, paginationOpts.numItems), maximumRowsRead: 400 });
    const counts = new Map<Id<"plans">, number>();
    for (const w of page.page) {
      if (w.demo) continue;
      const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", w._id)).first();
      const id = sub?.planId ?? platform?.defaultPlanId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return { ...page, page: [...counts].map(([id, n]) => ({ id, n })) };
  },
});

// Makes a plan, or saves changes to one. A plan with a price is put in Stripe (or brought in step with it) right after.
export const save = mutation({
  args: { id: v.optional(v.id("plans")), ...planFields },
  handler: async (ctx, { id, ...fields }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const plan = checked(fields);
    let planId = id;
    let hadStripe = false;
    if (planId) {
      const existing = await ctx.db.get(planId);
      if (!existing) throw new ConvexError("That plan is gone.");
      hadStripe = !!existing.stripe?.productId;
      await ctx.db.patch(planId, { ...plan, at: Date.now() });
    } else {
      const last = await ctx.db.query("plans").withIndex("by_order").order("desc").first();
      planId = await ctx.db.insert("plans", { ...plan, order: (last?.order ?? 0) + 1, at: Date.now() });
      // The first plan made is the one new people start on, until an operator chooses another.
      const platform = await platformRow(ctx);
      if (!platform) await ctx.db.insert("platform", { signups: "invite", defaultPlanId: planId, at: Date.now() });
      else if (!platform.defaultPlanId) await ctx.db.patch(platform._id, { defaultPlanId: planId });
    }
    await record(ctx, userId, "planSaved", plan.name);
    if ((plan.price || hadStripe) && (await platformRow(ctx))?.stripe) await ctx.scheduler.runAfter(0, internal.stripe.syncPlan, { planId });
    return planId;
  },
});

// Takes a plan off offer: no one new is put on it, and it leaves the pricing page. Those on it stay, until moved.
export const archive = mutation({
  args: { id: v.id("plans"), archived: v.boolean() },
  handler: async (ctx, { id, archived }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const plan = await ctx.db.get(id);
    if (!plan) throw new ConvexError("That plan is gone.");
    if (archived && (await platformRow(ctx))?.defaultPlanId === id) throw new ConvexError("New people start on this plan. Choose another for them first.");
    await ctx.db.patch(id, { archived: archived || undefined, at: Date.now() });
    await record(ctx, userId, "planArchived", `${plan.name}${archived ? "" : " (restored)"}`);
    if ((plan.price || plan.stripe?.productId) && (await platformRow(ctx))?.stripe) await ctx.scheduler.runAfter(0, internal.stripe.syncPlan, { planId: id });
  },
});

// Sets the display and open-signup priority order of plans.
export const reorder = mutation({
  args: { ids: v.array(v.id("plans")) },
  handler: async (ctx, { ids }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const seen = new Set<string>();
    let order = 1;
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const doc = await ctx.db.get(id);
      if (doc) await ctx.db.patch(id, { order: order++, at: Date.now() });
    }
    await record(ctx, userId, "plansReordered", `${seen.size} plans`);
  },
});

// The plan new people start on (invites can choose another).
export const setDefault = mutation({
  args: { id: v.id("plans") },
  handler: async (ctx, { id }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const plan = await ctx.db.get(id);
    if (!plan || plan.archived) throw new ConvexError("Choose a plan that’s on offer.");
    const platform = await platformRow(ctx);
    if (platform) await ctx.db.patch(platform._id, { defaultPlanId: id, at: Date.now() });
    else await ctx.db.insert("platform", { signups: "invite", defaultPlanId: id, at: Date.now() });
    await record(ctx, userId, "platformSet", `New people start on ${plan.name}`);
  },
});

// What the pricing page and sign-up show: the public plans on offer, in order. Anyone may read it.
export const offered = query({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("plans").withIndex("by_order").collect())
      .filter((p) => p.visibility === "public" && !p.archived)
      .map((p) => ({ id: p._id, name: p.name, summary: p.summary ?? null, features: p.features ?? [], price: p.price, aiMonthlyUsd: p.ai.monthlyUsd, ownKey: p.ai.ownKey, topUps: p.ai.topUps ?? [], topUpMarginPct: p.ai.topUpMarginPct ?? 0 })),
});

// The signed-in person's plan, for Settings: its name, what it includes, its price, where the payment stands, and the
// larger public plans they can move up to (plan.largerPlans).
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const allowance = await allowanceOf(ctx, workspaceId);
    if (!allowance) return null;
    const { plan, planId, subscription } = await planOf(ctx, workspaceId);
    const billedPrice =
      subscription?.stripe?.billedCents && subscription?.stripe?.billedInterval
        ? { cents: subscription.stripe.billedCents, interval: subscription.stripe.billedInterval }
        : null;
    return {
      planId,
      name: plan.name,
      price: billedPrice ?? plan.price,
      listPrice: plan.price,
      allowanceUsd: allowance.allowanceUsd,
      // The AI the plan includes each month, paid or not (allowanceUsd is 0 until it's paid, and adds top-ups).
      includedUsd: allowance.needsPayment || allowance.needsVerifiedEmail ? (subscription?.allowanceUsd ?? plan.ai.monthlyUsd) : allowance.baseUsd,
      source: allowance.source,
      ownKey: plan.ai.ownKey,
      status: subscription?.status ?? "active",
      periodEnd: subscription?.stripe?.periodEnd ?? null,
      cancelAt: subscription?.stripe?.cancelAt ?? null,
      disputed: !!subscription?.stripe?.disputed,
      needsPayment: allowance.needsPayment,
      needsVerifiedEmail: allowance.needsVerifiedEmail,
      paid: !!subscription?.stripe?.subscriptionId,
      creditUsd: allowance.creditUsd,
      topUps: allowance.topUps,
      topUpMarginPct: allowance.topUpMarginPct,
      larger: await largerPlans(ctx, workspaceId),
      switchable: await switchablePlans(ctx, workspaceId),
    };
  },
});

// For a Stripe sync (stripe.ts): a plan by id.
export const get = internalQuery({
  args: { id: v.id("plans") },
  handler: (ctx, { id }) => ctx.db.get(id),
});

export { builtInPlan };
