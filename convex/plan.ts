import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { selfHosted } from "./allowlist";
import type { AiTask, ModelChoice } from "./aiTasks";
import { RECOMMENDED, WEB_SEARCH_MODEL } from "./recommendedModels";
import { open } from "./secretBox";

// CareerBot's own AI on careerbot.dev: a workspace with no OpenRouter key of its own uses CareerBot's key, within the
// monthly allowance its plan includes (plans, made by an operator in Settings; plans.ts). The person's own AI budget can
// only lower it, and adding their own key (where the plan allows one) takes the allowance away, so their budget alone
// applies again. Never on a self-hosted copy or the demo.
//
// CareerBot's key and the most it spends a month across everyone are set by an operator in Settings, Platform (the
// platform row; platform.ts), the key sealed. Until they are, the deployment's environment is read instead, both or
// neither: PLATFORM_OPENROUTER_API_KEY and PLATFORM_AI_LIMIT_USD (and PLATFORM_AI_ALLOWANCE_USD, the allowance when no
// plan says one). Reservations are checked against the monthly limit in the same transaction as the workspace's own
// allowance, so workspaces calling at once can't jointly spend past it.

// The allowance when there's no plan to say one, and no PLATFORM_AI_ALLOWANCE_USD.
export const DEFAULT_ALLOWANCE_USD = 10;
// A workspace's first days, when a plan's extra to get started (ai.startUsd) is added to its allowance.
export const START_DAYS = 30;
const START_MS = START_DAYS * 24 * 60 * 60 * 1000;

const envUsd = (name: string) => {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export const platformRow = (ctx: QueryCtx) => ctx.db.query("platform").first();

// Whether CareerBot's AI is on here, and the most it spends a month across everyone: from Settings, else the
// environment (key and limit both). Null on a self-hosted copy, or when neither has a key with its limit (fails closed,
// so the key is never used without its limit).
export async function platformAiOn(ctx: QueryCtx): Promise<{ limitUsd: number } | null> {
  if (selfHosted()) return null;
  const row = await platformRow(ctx);
  if (row?.ai) return { limitUsd: row.ai.limitUsd };
  const limitUsd = envUsd("PLATFORM_AI_LIMIT_USD");
  return process.env.PLATFORM_OPENROUTER_API_KEY?.trim() && limitUsd !== null ? { limitUsd } : null;
}

export const platformKeySealed = internalQuery({
  args: {},
  handler: async (ctx) => ((await platformAiOn(ctx)) ? ((await platformRow(ctx))?.ai?.sealed ?? null) : null),
});

// CareerBot's key itself, for an action about to call OpenRouter with it: unsealed from Settings, else the environment's.
export async function platformKey(ctx: ActionCtx): Promise<string | null> {
  if (selfHosted()) return null;
  const sealed = await ctx.runQuery(internal.plan.platformKeySealed, {});
  if (sealed) return open(sealed);
  return (envUsd("PLATFORM_AI_LIMIT_USD") !== null && process.env.PLATFORM_OPENROUTER_API_KEY?.trim()) || null;
}

export const NOT_ON_PLATFORM = "Your plan doesn’t include that model. Choose one it lists in AI settings, or add your own OpenRouter key.";
export const MODELS_SET_BY_PLAN = "Your plan sets the models.";
export const PAYMENT_REQUIRED = "Your plan needs payment before AI runs. Pay in Settings, Account.";
// Why CareerBot's AI won't start for someone with no card on file whose sign-in email isn't verified.
export const EMAIL_NOT_VERIFIED =
  "CareerBot’s AI needs a verified email or a card on file. Verify your email with GitHub and sign in again, choose a paid plan, or add your own OpenRouter key.";

// The plan everyone is on when an operator has made none, or hasn't chosen one for new people: CareerBot's AI up to
// PLATFORM_AI_ALLOWANCE_USD (or DEFAULT_ALLOWANCE_USD) a month, free, models chosen from the recommended ones.
export type PlanShape = Pick<Doc<"plans">, "name" | "ai" | "apollo" | "models" | "price">;
export const builtInPlan = (): PlanShape => ({
  name: "Beta",
  ai: { monthlyUsd: envUsd("PLATFORM_AI_ALLOWANCE_USD") ?? DEFAULT_ALLOWANCE_USD, startUsd: 0, ownKey: "optional" },
  apollo: "ownKey",
  models: { choice: "listed", listed: RECOMMENDED.map((m) => m.id), tasks: [] },
  price: null,
});

const subscriptionOf = (ctx: QueryCtx, workspaceId: Id<"workspaces">) =>
  ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();

// A workspace's plan: the one its subscription names (while not archived away from it), else the default plan new
// people start on, else the built-in one.
export async function planOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const subscription = await subscriptionOf(ctx, workspaceId);
  const own = subscription?.planId ? await ctx.db.get(subscription.planId) : null;
  const platform = await platformRow(ctx);
  const fallback = platform?.defaultPlanId ? await ctx.db.get(platform.defaultPlanId) : null;
  const doc = own ?? fallback;
  return { plan: (doc ?? builtInPlan()) as PlanShape, planId: doc?._id ?? null, subscription };
}

export type Plan = {
  // "platform": AI runs on CareerBot's key within allowanceUsd. "own key": the workspace has its own key (or its plan
  // requires one), so the allowance isn't in force (allowanceUsd is what would apply without it) and its own budget
  // alone applies.
  source: "platform" | "own key";
  allowanceUsd: number;
  // An operator set this workspace's allowance; else it's the plan's.
  override: boolean;
  planId: Id<"plans"> | null;
  planName: string;
  // A paid plan whose payment isn't in place (checkout not finished, or a payment failed): no AI on CareerBot's key.
  needsPayment: boolean;
  // No card on file (no paid subscription or trial in place) and the email they sign in with isn't verified: no AI on
  // CareerBot's key, so a throwaway account can't spend a free plan's allowance or the extra to get started.
  needsVerifiedEmail: boolean;
  // Top-ups: what's left of AI bought (on top of the plan's allowance, part of allowanceUsd this month), and the amounts
  // the plan sells (none while it can't be bought: on their own key, or a payment isn't in place).
  creditUsd: number;
  // Still theirs, but not available for a second authorization until earlier calls settle.
  carryHeldUsd?: number;
  topUps: number[];
  // What a top-up costs over the AI it buys, in percent (prices.topUpCents).
  topUpMarginPct: number;
  // The allowance without top-ups.
  baseUsd: number;
};

// The month a time falls in (UTC), as AI spending counts months (budgets.monthStart).
const monthOf = (at: number) => {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

type AiMonth = { spent: number; held: number; platformUsd: number; platformHeld: number; platformOut: number };
type SpendSource = { current?: AiMonth; platformSpent?: (month: number) => Promise<number> };

// The sharded totals hold a whole lease until it's returned. Its paid part is spend, not
// another hold. The workspace budget covers both keys; only the platform subset uses credit.
export const heldUsd = (n: number) => n > 1e-9 ? n : 0;
export async function aiMonth(ctx: QueryCtx, workspaceId: Id<"workspaces">, month: number, initialize?: MutationCtx): Promise<AiMonth> {
  const rows = await ctx.db.query("aiSpend").withIndex("by_workspace_month", (q) => q.eq("workspaceId", workspaceId).eq("month", month)).collect();
  const zero = rows.find((r) => r.shard === 0);
  // A reservation only needs paid + held, already in the shards. Reading every worker's
  // lease when drawing from one makes parallel draws collide. Refusals recheck actuals.
  const leases = initialize && zero?.platformUsd !== undefined
    ? []
    : await ctx.db.query("aiLeases").withIndex("by_workspace_holder", (q) => q.eq("workspaceId", workspaceId)).collect();
  let paid = 0, platformPaid = 0, left = 0, platformLeft = 0;
  for (const lease of leases) {
    if (lease.month !== month) continue;
    paid += lease.spent;
    left += lease.left;
    if (lease.platform) {
      platformPaid += lease.spent;
      platformLeft += lease.left;
    }
  }
  let spent = paid, held = -paid, platformUsd = platformPaid, platformHeld = -platformPaid;
  for (const row of rows) {
    spent += row.usd;
    held += row.held ?? 0;
    platformUsd += row.platformUsd ?? 0;
    platformHeld += row.platformHeld ?? 0;
  }
  // Months predating shards or the payer split: usage includes the paid calls and individual
  // reservations, but not the spare dollars in a lease. Seed the missing totals once, on write.
  if (zero?.platformUsd === undefined) {
    const d = new Date(month);
    const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    const calls = zero
      ? ctx.db.query("usage").withIndex("by_workspace_platform_at", (q) => q.eq("workspaceId", workspaceId).eq("platform", true).gte("at", month).lt("at", next))
      : ctx.db.query("usage").withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter").gte("at", month).lt("at", next));
    if (!zero) {
      spent = 0;
      held = left;
    }
    platformUsd = 0;
    platformHeld = platformLeft;
    for await (const r of calls) {
      if (!zero) {
        spent += r.costUsd ?? 0;
        held += r.reservedUsd ?? 0;
      }
      if (r.platform) {
        platformUsd += r.costUsd ?? 0;
        platformHeld += r.reservedUsd ?? 0;
      }
    }
    if (initialize) {
      const split = { platformUsd: platformUsd - platformPaid, platformHeld: platformHeld + platformPaid };
      if (zero) await initialize.db.patch(zero._id, split);
      else await initialize.db.insert("aiSpend", { workspaceId, month, shard: 0, usd: spent - paid, held: held + paid, ...split });
    }
  }
  return { spent, held: heldUsd(held), platformUsd, platformHeld: heldUsd(platformHeld), platformOut: heldUsd(platformHeld - platformLeft) };
}

// Carry only paid costs across month boundaries. For a month with outstanding calls, remember
// the higher of included and already paid spend. Each later settlement consumes only the delta;
// until then keep just the exposed credit unavailable, not charged. A key change can't erase it.
type Credit = NonNullable<Doc<"subscriptions">["credit"]>;
async function creditAt(ctx: QueryCtx, workspaceId: Id<"workspaces">, credit: Credit, month: number, source?: SpendSource) {
  let usd = credit.usd, held = 0;
  const pending: NonNullable<Credit["pending"]> = [];
  const prior = async (at: number, paidThrough: number) => {
    // Spare lease dollars can no longer be drawn next month; only calls already out can cost credit.
    const { platformUsd, platformOut } = source?.platformSpent
      ? { platformUsd: await source.platformSpent(at), platformOut: 0 }
      : await aiMonth(ctx, workspaceId, at);
    usd = Math.max(0, usd - Math.max(0, platformUsd - paidThrough));
    const through = Math.max(paidThrough, platformUsd);
    const exposed = heldUsd(platformUsd + platformOut - through);
    if (usd && exposed) {
      held += exposed;
      pending.push({ month: at, paidThrough: through });
    }
  };
  for (const row of credit.pending ?? []) await prior(row.month, row.paidThrough);
  if (credit.month < month) await prior(credit.month, credit.baseUsd);
  return { usd, held: Math.min(usd, held), pending: pending.length ? pending : undefined };
}

// A workspace's plan and allowance, or null when there's no platform AI here (platformAiOn) or it's the demo. Its first
// START_DAYS days add the plan's extra to get started.
export async function allowanceOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, spend?: SpendSource): Promise<Plan | null> {
  if (!(await platformAiOn(ctx))) return null;
  const workspace = await ctx.db.get(workspaceId);
  if (!workspace || workspace.demo) return null;
  const { plan, planId, subscription } = await planOf(ctx, workspaceId);
  const ownKey = await ctx.db
    .query("apiKeys")
    .withIndex("by_workspace_service", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter"))
    .unique();
  // A paid plan's AI starts once Stripe has a subscription for it that's paid or on trial (an operator who wants to give
  // a plan away makes a free one).
  const carded = !!subscription?.stripe?.subscriptionId && (subscription.status === "active" || subscription.status === "trialing");
  const needsPayment = !!plan.price && !carded;
  const source = ownKey || plan.ai.ownKey === "required" ? "own key" : "platform";
  // On CareerBot's AI without a card on file, the person's sign-in email has to be verified (Google and GitHub say
  // whether it is: auth.ts).
  const member = carded || source !== "platform" ? null : await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).first();
  const verifiedAt = member ? (await ctx.db.get(member.userId))?.emailVerificationTime : undefined;
  const needsVerifiedEmail = !carded && source === "platform" && verifiedAt === undefined;
  const start = Date.now() - workspace._creationTime < START_MS ? plan.ai.startUsd : 0;
  const baseUsd = needsPayment || needsVerifiedEmail ? 0 : (subscription?.allowanceUsd ?? plan.ai.monthlyUsd) + start;
  // Credit counts on CareerBot's AI with its payment in place (and a verified email or card); it waits otherwise.
  const month = monthOf(Date.now());
  const c = subscription?.credit;
  const credit = c && source === "platform" && !needsPayment && !needsVerifiedEmail ? await creditAt(ctx, workspaceId, c, month, spend) : null;
  const opening = credit?.usd ?? 0;
  const paid = opening ? (spend?.current?.platformUsd ?? (await spend?.platformSpent?.(month)) ?? (await aiMonth(ctx, workspaceId, month)).platformUsd) : 0;
  // Lowering a plan must not turn previously included work into a top-up charge.
  const included = c?.month === month ? Math.max(baseUsd, Math.min(c.baseUsd, paid)) : baseUsd;
  const creditUsd = Math.max(0, opening - Math.max(0, paid - included));
  return {
    source,
    allowanceUsd: included + opening,
    ...(credit?.held ? { carryHeldUsd: credit.held } : {}),
    override: subscription?.allowanceUsd !== undefined,
    planId,
    planName: plan.name,
    needsPayment,
    needsVerifiedEmail,
    creditUsd,
    topUps: source === "platform" && !needsPayment && !needsVerifiedEmail ? (plan.ai.topUps ?? []) : [],
    topUpMarginPct: plan.ai.topUpMarginPct ?? 0,
    baseUsd,
  };
}

// The top-up credit carried into this month, written once a month by the first AI call (budgets.reserve) and before a
// top-up is added: what's left of it, and this month's allowance it's used past.
export async function rollCredit(ctx: MutationCtx, workspaceId: Id<"workspaces">, plan: Plan | null) {
  const sub = await subscriptionOf(ctx, workspaceId);
  if (!sub?.credit || plan?.source !== "platform" || plan.needsPayment || plan.needsVerifiedEmail) return;
  const month = monthOf(Date.now());
  const c = sub.credit;
  if (c.month === month && c.platform && c.baseUsd === plan.baseUsd && !c.pending?.length) return;
  let baseUsd = plan.baseUsd;
  if (c.month === month && c.baseUsd > baseUsd) {
    const { platformUsd, platformOut } = await aiMonth(ctx, workspaceId, month);
    baseUsd = Math.max(baseUsd, Math.min(c.baseUsd, platformUsd + platformOut));
    if (c.baseUsd === baseUsd && c.platform && !c.pending?.length) return;
  }
  const { usd, pending } = await creditAt(ctx, workspaceId, c, month);
  if (c.month === month && c.platform && c.baseUsd === baseUsd && c.usd === usd && (c.pending?.length ?? 0) === (pending?.length ?? 0)) return;
  await ctx.db.patch(sub._id, { credit: { usd, month, baseUsd, platform: true, pending } });
}

// A top-up paid for (stripe.ts): its dollars of AI join the workspace's credit, once per Checkout session; their budget
// follows a raised allowance and paused work picks up (movePlan). False when the session was already counted.
export async function addTopUp(ctx: MutationCtx, workspaceId: Id<"workspaces">, usd: number, sessionId: string) {
  if (await ctx.db.query("topUps").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).unique()) return false;
  await ctx.db.insert("topUps", { workspaceId, usd, sessionId, at: Date.now() });
  await movePlan(ctx, workspaceId, async (row) => {
    const month = monthOf(Date.now());
    const plan = await allowanceOf(ctx, workspaceId);
    const c = row.credit;
    const carry = c ? await creditAt(ctx, workspaceId, c, month) : null;
    // Prior platform spend in this month predates the new top-up and must not retroactively consume it if the plan is
    // currently paused (needsPayment/needsVerifiedEmail) or downgraded.
    const baseUsd = c?.month === month ? c.baseUsd : Math.max(plan?.baseUsd ?? 0, (await aiMonth(ctx, workspaceId, month)).platformUsd);
    const credit = { usd: (carry?.usd ?? 0) + usd, month, baseUsd, platform: true, pending: carry?.pending };
    await ctx.db.patch(row._id, { credit, at: Date.now() });
  });
  return true;
}

// The subscription row of a workspace, made on its default plan when there's none yet.
export async function ensureSubscription(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  const row = await subscriptionOf(ctx, workspaceId);
  if (row) return row;
  const id = await ctx.db.insert("subscriptions", { workspaceId, status: "active", at: Date.now() });
  return (await ctx.db.get(id))!;
}

// Operator only (the caller checks): a workspace's own allowance, or null for its plan's again. A person's AI budget
// that was at the old allowance follows it, so raising the allowance raises what they can spend; a lower budget of
// their own stays. Work paused for the budget picks up and pauses again if it still doesn't fit.
export async function setAllowance(ctx: MutationCtx, workspaceId: Id<"workspaces">, allowanceUsd: number | null) {
  if (allowanceUsd !== null && !(Number.isFinite(allowanceUsd) && allowanceUsd >= 0)) throw new Error("An allowance is a dollar amount, 0 or more.");
  await movePlan(ctx, workspaceId, async (row) => {
    await ctx.db.patch(row._id, { allowanceUsd: allowanceUsd ?? undefined, at: Date.now() });
  });
}

// Operator only (the caller checks): moves a workspace to another plan, keeping an allowance set for it alone.
export async function setPlan(ctx: MutationCtx, workspaceId: Id<"workspaces">, planId: Id<"plans">) {
  await movePlan(ctx, workspaceId, async (row) => {
    await ctx.db.patch(row._id, { planId, at: Date.now() });
  });
}

// The public plans Stripe sells with more AI a month than the workspace has now, smallest first: where someone who
// keeps reaching their allowance can move up (Settings, Account, and the notice that it's used up). Not plans that need
// their own key.
export async function largerPlans(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const { plan, planId, subscription } = await planOf(ctx, workspaceId);
  const now = subscription?.allowanceUsd ?? plan.ai.monthlyUsd;
  return (await ctx.db.query("plans").withIndex("by_order").collect())
    .filter((p) => p._id !== planId && p.visibility === "public" && !p.archived && !!p.price && !!p.stripe?.priceId && p.ai.ownKey !== "required" && p.ai.monthlyUsd > now)
    .sort((a, b) => a.ai.monthlyUsd - b.ai.monthlyUsd)
    .map((p) => ({ id: p._id, name: p.name, aiMonthlyUsd: p.ai.monthlyUsd, price: { cents: p.price!.cents, interval: p.price!.interval } }));
}

// The public plans Stripe sells that a paying workspace can switch to (upgrades, downgrades, or interval changes),
// ordered by plan order.
export async function switchablePlans(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const { planId } = await planOf(ctx, workspaceId);
  return (await ctx.db.query("plans").withIndex("by_order").collect())
    .filter((p) => p._id !== planId && p.visibility === "public" && !p.archived && !!p.price && !!p.stripe?.priceId)
    .map((p) => ({
      id: p._id,
      name: p.name,
      aiMonthlyUsd: p.ai.monthlyUsd,
      ownKey: p.ai.ownKey,
      price: { cents: p.price!.cents, interval: p.price!.interval },
    }));
}

// A change to a workspace's plan or allowance (by an operator, or Stripe's word on a subscription: stripe.ts), then its
// budget follows a raised allowance and paused work picks up. Whether it was raised (and work picked up).
export async function movePlan(ctx: MutationCtx, workspaceId: Id<"workspaces">, change: (row: Doc<"subscriptions">) => Promise<void>) {
  const before = (await allowanceOf(ctx, workspaceId))?.allowanceUsd ?? null;
  await change(await ensureSubscription(ctx, workspaceId));
  const plan = await allowanceOf(ctx, workspaceId);
  await rollCredit(ctx, workspaceId, plan);
  const after = plan?.allowanceUsd ?? null;
  if (before === null || after === null) return false;
  const budget = await ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  if (budget && budget.aiMonthlyUsd === before && after > before) await ctx.db.patch(budget._id, { aiMonthlyUsd: after });
  if (after > before) await ctx.runMutation(internal.jobs.resumePaused, { workspaceId });
  return after > before;
}

// What a workspace's plan says about models. locked: the plan sets them (main, and tasks' own), and the person can't
// change them. allowed: the models AI on CareerBot's key may use (null: any); a workspace on its own key isn't held to
// it (they pay), except under a locked plan.
export type ModelPolicy = { locked: boolean; main: ModelChoice | null; tasks: Partial<Record<AiTask, ModelChoice>>; allowed: string[] | null };
export async function modelPolicy(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<ModelPolicy> {
  const { plan } = await planOf(ctx, workspaceId);
  const m = plan.models;
  const tasks: Partial<Record<AiTask, ModelChoice>> = {};
  for (const t of m.tasks) tasks[t.task] = { model: t.model, reasoning: t.reasoning };
  const chosen = [...(m.main ? [m.main.model] : []), ...m.tasks.map((t) => t.model)];
  const allowed = m.choice === "any" ? null : m.choice === "listed" ? [...new Set([...m.listed, ...chosen])] : chosen;
  return { locked: m.choice === "locked", main: m.main ?? null, tasks, allowed };
}

// Whether an AI call of the workspace, which has no key of its own, goes on CareerBot's key (metering's aiKey): its plan
// leaves it there, its payment is in place, and its plan allows the model (the web search's own always).
export const onPlatform = internalQuery({
  args: { workspaceId: v.id("workspaces"), model: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, model }): Promise<"ok" | "no" | "model"> => {
    if ((await allowanceOf(ctx, workspaceId))?.source !== "platform") return "no";
    if (!model || model === WEB_SEARCH_MODEL) return "ok";
    const { allowed } = await modelPolicy(ctx, workspaceId);
    return !allowed || allowed.some((m) => m === model || model.startsWith(`${m}-`)) ? "ok" : "model";
  },
});

// AI spending on CareerBot's key across every workspace, as a running total per month (platformAiSpend): settled cost
// (usd) and what calls not settled yet hold (held). Each call adds to one shard, picked at random, so calls settling
// at once rarely write the same row; a reservation reads them all, so reservations made at once are serialized and
// can't jointly pass the limit. What each workspace spent stays on its own usage rows (platform: true) and aiSpend.
const PLATFORM_SHARDS = 8;

export async function addPlatformSpend(ctx: MutationCtx, month: number, { usd = 0, held = 0 }: { usd?: number; held?: number }) {
  if (!usd && !held) return;
  const shard = Math.floor(Math.random() * PLATFORM_SHARDS);
  const row = await ctx.db
    .query("platformAiSpend")
    .withIndex("by_month", (q) => q.eq("month", month).eq("shard", shard))
    .unique();
  if (row) await ctx.db.patch(row._id, { usd: row.usd + usd, held: row.held + held });
  else await ctx.db.insert("platformAiSpend", { month, shard, usd, held });
}

// This month's spending on CareerBot's key, and its limit (null: no platform AI here).
export type PlatformMonth = { spentUsd: number; heldUsd: number; limitUsd: number | null };
export async function platformMonth(ctx: QueryCtx, month: number): Promise<PlatformMonth> {
  const rows = await ctx.db.query("platformAiSpend").withIndex("by_month", (q) => q.eq("month", month)).collect();
  // Older workers held paid costs on the lease. New platform calls post their paid share
  // immediately, so this index doesn't read every active worker on every reservation.
  const leases = await ctx.db.query("aiLeases").withIndex("by_platform_month_spent", (q) => q.eq("platform", true).eq("month", month).gt("spent", 0)).collect();
  const paid = leases.reduce((n, r) => n + r.spent, 0);
  const held = rows.reduce((n, r) => n + r.held, 0) - paid;
  return { spentUsd: rows.reduce((n, r) => n + r.usd, paid), heldUsd: heldUsd(held), limitUsd: (await platformAiOn(ctx))?.limitUsd ?? null };
}

// Why CareerBot's key can't hold another `amount` this month. A draw from an existing lease adds nothing, but
// still checks that the platform is on and all its holds still fit.
export const PLATFORM_USED_UP = "CareerBot's AI has reached its limit for this month.";
export const HELD_BY_PLATFORM = "Waiting for CareerBot's AI to free up from work already running.";
export function platformRefusal({ spentUsd, heldUsd, limitUsd }: PlatformMonth, amount: number) {
  if (limitUsd === null || spentUsd >= limitUsd || spentUsd + amount > limitUsd) return PLATFORM_USED_UP;
  if (spentUsd + heldUsd + amount > limitUsd) return HELD_BY_PLATFORM;
  return null;
}

// A call on CareerBot's key settled and gave back what it held: work of any workspace paused waiting for the key to
// free up starts again, and pauses again if it still doesn't fit. Done after the caller's write, a page of paused work
// a run (resumePlatformHeldPage), each page scheduling the next; work paused again meanwhile is behind the cursor. One
// look at a time (platformResume): asked again while one is under way, it looks once more from the start when that one
// ends. A look that started more than STUCK_MS ago counts as over, so one cut off never stops work from resuming.
const STUCK_MS = 5 * 60 * 1000;
export async function resumePlatformHeld(ctx: MutationCtx) {
  const row = await ctx.db.query("platformResume").first();
  const now = Date.now();
  if (row?.scanningSince !== undefined && now - row.scanningSince < STUCK_MS) {
    if (!row.again) await ctx.db.patch(row._id, { again: true });
    return;
  }
  if (row) await ctx.db.patch(row._id, { scanningSince: now, again: undefined });
  else await ctx.db.insert("platformResume", { scanningSince: now });
  await ctx.scheduler.runAfter(0, internal.plan.resumePlatformHeldPage, {});
}

const HELD_PAGE = 200;
export const resumePlatformHeldPage = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("jobs").withIndex("by_status", (q) => q.eq("status", "paused")).paginate({ cursor: cursor ?? null, numItems: HELD_PAGE });
    for (const job of page.page) {
      if (job.error !== HELD_BY_PLATFORM) continue;
      await ctx.db.patch(job._id, { status: "queued" });
      await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId: job._id });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.plan.resumePlatformHeldPage, { cursor: page.continueCursor });
      return;
    }
    // The look is over: once more from the start if it was asked for meanwhile.
    const row = await ctx.db.query("platformResume").first();
    if (!row?.again) {
      if (row) await ctx.db.patch(row._id, { scanningSince: undefined });
      return;
    }
    await ctx.db.patch(row._id, { scanningSince: Date.now(), again: undefined });
    await ctx.scheduler.runAfter(0, internal.plan.resumePlatformHeldPage, {});
  },
});
