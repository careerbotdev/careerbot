import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { sendOnce, siteUrl, workspaceEmail } from "./email";
import { allowanceEmail } from "./emailMessages";
import { mutation } from "./functions";
import { refuseCancelled } from "./cancel";
import { addPlatformSpend, aiMonth, allowanceOf, EMAIL_NOT_VERIFIED, heldUsd, largerPlans, PAYMENT_REQUIRED, type Plan, platformMonth, platformRefusal, PLATFORM_USED_UP, resumePlatformHeld, rollCredit } from "./plan";
import { AI_WAITING, rateWindow, take } from "./rateLimits";
import { origin } from "./schema";
import { clockOf, requireWorkspace } from "./workspaces";

// Budgets are monthly and reset on the 1st (UTC).
export function monthStart(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

async function budgetRow(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
}

export const apolloCalls = (ctx: QueryCtx, workspaceId: Id<"workspaces">, start = 0) =>
  ctx.db.query("usage").withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", workspaceId).eq("service", "apollo").gte("at", start));

// AI spending is kept as a running total per workspace and month (aiSpend), so an AI call's budget check reads a few
// rows instead of every call of the month. Reading every call made calls running at once collide (each check read the
// rows the others were writing) until Convex gave up retrying. Shard 0 holds what was spent and held before the month's
// total started; each call adds what it holds and then what it cost to one of the other shards, picked at random, so
// calls settling at once rarely write the same row.
const AI_SHARDS = 8;

// One shard of a month's total. Read by its exact key, so a call touching one shard never collides with calls on another.
const aiSpendShard = (ctx: QueryCtx, workspaceId: Id<"workspaces">, month: number, shard: number) =>
  ctx.db.query("aiSpend").withIndex("by_workspace_month", (q) => q.eq("workspaceId", workspaceId).eq("month", month).eq("shard", shard)).unique();

// Their own monthly budget covers both keys. Only work on CareerBot's key spends the
// allowance. After a key switch the smaller remaining balance, not the smaller cap, wins.
async function aiCap(ctx: QueryCtx, workspaceId: Id<"workspaces">, platform?: boolean, month = monthStart(), initialize?: MutationCtx) {
  const budget = await budgetRow(ctx, workspaceId);
  const current = await aiMonth(ctx, workspaceId, month, initialize);
  const plan = await allowanceOf(ctx, workspaceId, { current });
  const own = budget?.aiMonthlyUsd;
  const allowance = plan && (platform ?? plan.source === "platform") ? plan.allowanceUsd : undefined;
  const ownRoom = (own ?? (allowance === undefined ? 0 : Infinity)) - current.spent;
  const planRoom = (allowance ?? Infinity) - current.platformUsd;
  const byPlan = planRoom <= ownRoom;
  const room = Math.min(ownRoom, planRoom);
  const planHeld = current.platformHeld + (plan?.carryHeldUsd ?? 0);
  const available = Math.min(ownRoom - current.held, planRoom - planHeld);
  const showPlan = allowance !== undefined && (own === undefined || allowance <= own);
  return {
    budget, plan, byPlan, room, available,
    capUsd: showPlan ? allowance : (own ?? 0),
    spent: showPlan ? current.platformUsd : current.spent,
    held: showPlan ? planHeld : current.held,
  };
}

// Why AI work stops at its cap: the person's own budget, or on CareerBot's AI the plan's allowance (none at all without a
// card or a verified email: plan.EMAIL_NOT_VERIFIED).
export const ALLOWANCE_USED_UP = "This month's AI allowance is used up.";
const usedUp = (byPlan: boolean) => (byPlan ? ALLOWANCE_USED_UP : "This month's AI budget is used up.");
const noBudget = (byPlan: boolean, plan?: Plan | null) => (byPlan ? (plan?.needsVerifiedEmail ? EMAIL_NOT_VERIFIED : ALLOWANCE_USED_UP) : "Set a monthly AI budget to continue.");

// Work paused because the plan's allowance is used up (jobs.setState): the person is emailed, at most once a workspace
// a month (email.sendOnce), when it really is the allowance, spent, and not a payment or an email to verify first.
export async function emailAllowanceUsedUp(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  const plan = await allowanceOf(ctx, workspaceId);
  if (!plan || plan.source !== "platform" || plan.needsPayment || plan.needsVerifiedEmail || !(plan.allowanceUsd > 0)) return;
  const to = await workspaceEmail(ctx, workspaceId);
  if (!to) return;
  const month = monthStart();
  const next = new Date(month);
  const resetsAt = Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 1);
  await sendOnce(ctx, `allowance:${workspaceId}:${month}`, { to, kind: "allowance", ...allowanceEmail(siteUrl(), { allowanceUsd: plan.allowanceUsd, resetsAt }) });
}

// An AI call's cost (usd) and reservation (held) change the running total of the month it started in. Before that
// month's total has started they're left out: starting it sums the usage rows, this call's included.
export async function addAiSpend(ctx: MutationCtx, workspaceId: Id<"workspaces">, at: number, { usd = 0, held = 0 }: { usd?: number; held?: number }, platform?: boolean) {
  if (!usd && !held) return;
  const month = monthStart(at);
  const zero = await aiSpendShard(ctx, workspaceId, month, 0);
  if (!zero) return;
  const shard = 1 + Math.floor(Math.random() * AI_SHARDS);
  const row = await aiSpendShard(ctx, workspaceId, month, shard);
  const split = platform && zero.platformUsd !== undefined ? { platformUsd: (row?.platformUsd ?? 0) + usd, platformHeld: (row?.platformHeld ?? 0) + held } : {};
  if (row) await ctx.db.patch(row._id, { usd: row.usd + usd, held: (row.held ?? 0) + held, ...split });
  else await ctx.db.insert("aiSpend", { workspaceId, month, shard, usd, held, ...split });
}

// A reservation reads the month's whole running total, so it collides with every other call reserving or settling at
// the same moment; a roles pass's many workers calling at once made reservations lose to each other until Convex gave
// up retrying. So a worker of such a pass (its `holder`) holds a lease (aiLeases): the reservation that starts it also
// holds what LEASE_CALLS - 1 more calls like it could cost, and the worker's next calls each take their share from it;
// on settlement (metering.settle), the unused part returns to the lease. On their own key the paid part goes
// there too until release; platform payments post to both running totals at once. Each start uses one of
// the minute's rate tokens, never returned on settlement. The worker gives back its lease when it waits, stops, or
// the budget refuses one of its calls (giveBack): what it spent goes into the month's total, and what's left is no
// longer held. A lease whose worker was cut off is given back by the daily check (expireLeases).
const LEASE_CALLS = 4;

const leaseOf = (ctx: QueryCtx, workspaceId: Id<"workspaces">, holder: string) =>
  ctx.db.query("aiLeases").withIndex("by_workspace_holder", (q) => q.eq("workspaceId", workspaceId).eq("holder", holder)).unique();

// A lease ends: what its calls spent moves from held to settled in the month's total, and what's left is no longer
// held (in CareerBot's key's total too, for a lease on it).
async function endLease(ctx: MutationCtx, lease: Doc<"aiLeases">) {
  await ctx.db.delete(lease._id);
  const change = { usd: lease.spent, held: -(lease.left + lease.spent) };
  await addAiSpend(ctx, lease.workspaceId, lease.month, change, lease.platform);
  if (lease.platform) await addPlatformSpend(ctx, lease.month, change);
}

// A lease given back frees what it held: work paused for it starts again, and pauses again if it still doesn't fit.
async function giveBackLeases(ctx: MutationCtx, leases: Doc<"aiLeases">[]) {
  for (const lease of leases) await endLease(ctx, lease);
  if (!leases.length) return;
  await resumeHeld(ctx, leases[0].workspaceId);
  if (leases.some((l) => l.platform)) await resumePlatformHeld(ctx);
}

// A worker gives back its lease: it waits for work, stopped, or the budget refused one of its calls.
export const giveBack = internalMutation({
  args: { workspaceId: v.id("workspaces"), holder: v.string() },
  handler: async (ctx, { workspaceId, holder }) => {
    const lease = await leaseOf(ctx, workspaceId, holder);
    if (lease) await giveBackLeases(ctx, [lease]);
  },
});

// The daily check (metering's reconcile): leases older than an action can run belong to workers that were cut off.
export const expireLeases = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const leases = await ctx.db.query("aiLeases").withIndex("by_workspace_holder", (q) => q.eq("workspaceId", workspaceId)).collect();
    await giveBackLeases(ctx, leases.filter((l) => l._creationTime < Date.now() - RUNNING_MS));
  },
});

// Why a job paused when calls already running hold what's left of the budget; it picks up as they settle (resumeHeld).
export const HELD_BY_RUNNING = "Waiting on AI work already running, which could use the rest of this month's AI budget.";
// Why a job paused when what's left is held by calls that aren't running but weren't settled: cut off, or answered
// without saying what they cost. The nightly check settles them (metering's reconcile), and the job picks up then.
export const HELD_BY_UNSETTLED = "Waiting on earlier AI work to be settled tonight, which could use the rest of this month's AI budget.";
const HELD = [HELD_BY_RUNNING, HELD_BY_UNSETTLED];
export const isHeldReason = (message: string | undefined) => !!message && HELD.includes(message);

// The entire lease is already held. Reuse it only while all the holds still fit both limits.
async function canDraw(ctx: QueryCtx, lease: Doc<"aiLeases">, available: number, amount: number) {
  if (rateWindow(lease._creationTime) !== rateWindow(Date.now()) || lease.left < amount || heldUsd(-available)) return false;
  return !lease.platform || !platformRefusal(await platformMonth(ctx, lease.month), 0);
}

// Whether calls not settled yet hold any of this month's budget. A job pausing for them starts again at once when none
// do: they settled between its refusal and its pause, so nothing will resume it.
export async function aiHeld(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const current = await aiMonth(ctx, workspaceId, monthStart());
  return current.held > 0 || !!(await allowanceOf(ctx, workspaceId, { current }))?.carryHeldUsd;
}

// Actions stop after 10 minutes, so a call reserved longer ago than that was cut off; the daily check settles it.
const RUNNING_MS = 10 * 60 * 1000;

// Whether an AI call of the workspace is on its way right now: reserved and not settled yet, or a worker holding a lease
// for its calls is. Calls that settled without knowing what they cost (indeterminate) may still hold some of the
// budget, but aren't running.
export async function aiRunning(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const since = Date.now() - RUNNING_MS;
  const reserved = ctx.db.query("usage").withIndex("by_workspace_state", (q) => q.eq("workspaceId", workspaceId).eq("state", "reserved").gt("at", since));
  if (await reserved.filter((q) => q.eq(q.field("service"), "openrouter")).first()) return true;
  const leases = await ctx.db.query("aiLeases").withIndex("by_workspace_holder", (q) => q.eq("workspaceId", workspaceId)).collect();
  return leases.some((l) => l._creationTime > since);
}

// A call settled and gave back what it held: work paused for what running calls held starts again, and pauses again if
// it still doesn't fit.
export async function resumeHeld(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  for (const job of await ctx.db.query("jobs").withIndex("by_workspace_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "paused")).collect()) {
    if (!isHeldReason(job.error)) continue;
    await ctx.db.patch(job._id, { status: "queued" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId: job._id });
  }
}

export const BUDGET_REACHED = "BUDGET_REACHED";
export type BudgetReached = { code: typeof BUDGET_REACHED; service: "openrouter" | "apollo"; message: string };

// Why automated AI work can't start right now, or null when it can: no budget, or this month's settled spending has
// reached it (on CareerBot's key, `platform`: also when every workspace together has reached the platform's limit).
// Every AI call checks this before reading its model's price (metering's chat); a pass with many calls at once also
// checks it while it runs, so it pauses as a whole.
export async function aiBudgetReached(ctx: QueryCtx, workspaceId: Id<"workspaces">, platform?: boolean) {
  const { capUsd, byPlan, plan, room } = await aiCap(ctx, workspaceId, platform);
  if (plan?.needsPayment) return PAYMENT_REQUIRED;
  if (capUsd <= 0) return noBudget(byPlan, plan);
  if (room <= 0) return usedUp(byPlan);
  if (platform) {
    const { spentUsd, limitUsd } = await platformMonth(ctx, monthStart());
    if (limitUsd === null || spentUsd >= limitUsd) return PLATFORM_USED_UP;
  }
  return null;
}

export const aiCheck = internalQuery({
  args: { workspaceId: v.id("workspaces"), platform: v.optional(v.boolean()) },
  handler: (ctx, { workspaceId, platform }) => aiBudgetReached(ctx, workspaceId, platform),
});

// Records a call before it's made, holding the most it could cost, checked against the budget in the same transaction.
// Apollo: credits, against Apollo's balance and the person's own cap. AI: dollars (the call's worst case at its model's
// prices, metering.chat), against this month's budget (aiCap) less what's settled and what calls still running hold; the
// month's running total (a few rows) is what's read, so the check stays small. A call on CareerBot's key (platform) is
// also held against the platform's limit across every workspace (plan.platformRefusal). Without a budget, nothing is
// recorded or spent. A call of a worker with a lease (`holder`) takes what it holds from the lease when it's enough;
// else the lease is given back and the check starts a new one, holding LEASE_CALLS calls like this one when they fit
// and this call alone when only it does.
export const reserve = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    service: v.union(v.literal("openrouter"), v.literal("apollo")),
    automated: v.boolean(),
    amount: v.number(),
    purpose: v.string(),
    model: v.optional(v.string()),
    endpoint: v.optional(v.string()),
    // Apollo only: credits left on the Apollo account right now, and when its billing cycle started (Apollo's own figures).
    accountLeft: v.optional(v.number()),
    accountLimit: v.optional(v.number()),
    consumed: v.optional(v.number()),
    cycleStart: v.optional(v.number()),
    cycleEnd: v.optional(v.number()),
    // What it's spent on (metering's SpentFor).
    jobId: v.optional(v.id("jobs")),
    origin: v.optional(origin),
    pursuitId: v.optional(v.id("pursuits")),
    // AI only: the call goes on CareerBot's key (plan.aiKeyFor).
    platform: v.optional(v.boolean()),
    // AI only: the worker whose lease the call takes its share from.
    holder: v.optional(v.string()),
  },
  handler: async (ctx, { workspaceId, service, automated, amount, purpose, model, endpoint, accountLeft, accountLimit, consumed, cycleStart, cycleEnd, jobId, origin, pursuitId, platform, holder }) => {
    const reached = (message: string): BudgetReached => ({ code: BUDGET_REACHED, service, message });
    // Nothing new is reserved for a job cancelled from Activity (cancel.ts).
    await refuseCancelled(ctx, jobId);
    const lease = service === "openrouter" && holder ? await leaseOf(ctx, workspaceId, holder) : null;
    const month = monthStart();
    let leaseId: Id<"aiLeases"> | undefined;
    if (service === "openrouter") {
      const cap = await aiCap(ctx, workspaceId, platform, month, ctx);
      if (cap.plan?.needsPayment) throw new ConvexError(reached(PAYMENT_REQUIRED));
      if (platform && cap.plan?.source !== "platform") throw new ConvexError(reached(PLATFORM_USED_UP));
      if (cap.capUsd <= 0) throw new ConvexError(reached(noBudget(cap.byPlan, cap.plan)));
      if (platform) await rollCredit(ctx, workspaceId, cap.plan);
      if (lease?.callsLeft && lease.month === month && !!lease.platform === !!platform && (await canDraw(ctx, lease, cap.available, amount))) {
        leaseId = lease._id;
        await ctx.db.patch(leaseId, { left: lease.left - amount, callsLeft: lease.callsLeft - 1 });
      } else {
        if (lease) await giveBackLeases(ctx, [lease]);
        const { byPlan, room, available } = lease || amount > cap.available ? await aiCap(ctx, workspaceId, platform) : cap;
        if (room <= 0) throw new ConvexError(reached(usedUp(byPlan)));
        if (amount > room) throw new ConvexError(reached(`This call could cost more than what's left of this month's AI ${byPlan ? "allowance" : "budget"}.`));
        if (amount > available) throw new ConvexError(reached((await aiRunning(ctx, workspaceId)) ? HELD_BY_RUNNING : HELD_BY_UNSETTLED));
        const pool = platform ? await platformMonth(ctx, month) : null;
        const refused = pool && platformRefusal(pool, amount);
        if (refused) throw new ConvexError(reached(refused));
        // Take extra rate tokens only if the whole lease fits both limits.
        const full = LEASE_CALLS * amount;
        const extra = LEASE_CALLS - 1;
        const issue = holder && amount > 0 && full <= available && (!pool || !platformRefusal(pool, full)) && (await take(ctx, workspaceId, "ai", LEASE_CALLS));
        if (!issue && !(await take(ctx, workspaceId, "ai"))) throw new ConvexError(reached(AI_WAITING));
        const change = { held: issue ? full : amount };
        await addAiSpend(ctx, workspaceId, month, change, platform);
        if (pool) await addPlatformSpend(ctx, month, change);
        if (holder && issue) {
          leaseId = await ctx.db.insert("aiLeases", { workspaceId, holder, month, left: extra * amount, callsLeft: extra, spent: 0, ...(platform ? { platform: true as const } : {}) });
        }
      }
    } else {
      const b = await budgetRow(ctx, workspaceId);
      if (!b || b.apolloMode === "paused" || (automated && b.apolloMode === "onRequest"))
        throw new ConvexError(reached(b?.apolloMode === "paused" || !b ? "Apollo work is paused. Turn it on in Budgets." : "Automated Apollo work is off."));
      // Apollo's balance is the ceiling. Unknown balance: nothing is spent.
      const last = b.apolloWindow;
      // A missing date can't establish a new cycle while the previous report still covers today.
      const start = cycleStart ?? (last?.end && last.end > Date.now() ? last.start : month);
      if (accountLeft === undefined || !Number.isFinite(accountLeft) || start > Date.now() || (last && start < last.start))
        throw new ConvexError(reached("Couldn't read your Apollo credit balance, so nothing was spent."));
      if (amount) {
        let used = 0, settled = 0, unknown = 0;
        for await (const row of apolloCalls(ctx, workspaceId, start)) {
          const credits = row.credits ?? 0;
          used += credits;
          if (!row.state || row.state === "settled") settled += credits;
          else if (row.state !== "reserved") unknown += credits;
        }
        // Anchor a cycle ceiling at the first report. Debit every local attempt exactly once,
        // including a lost reply. A later report can lower the ceiling or add newly purchased
        // credits, but never restore a debit just because its balance request was already out.
        // For pre-window calls, only consumption beyond known charges can cover lost replies.
        const same = last?.start === start;
        const limit = accountLimit ?? 0;
        const reflected = settled + Math.min(unknown, Math.max(0, (consumed ?? 0) - settled));
        const prior = same ? last.prior : Math.max(0, (consumed ?? 0) - reflected);
        const extra = same && last.limit > 0 ? Math.max(0, limit - last.limit) : 0;
        const ceiling = same ? Math.min(accountLeft + used, last.ceiling + extra) : accountLeft + reflected;
        const running = used - settled - unknown;
        if (used + amount > ceiling || running + amount > accountLeft)
          throw new ConvexError(reached("Your Apollo account doesn't have enough credits left this cycle."));
        if (b.apolloMonthlyCredits > 0 && used + amount > b.apolloMonthlyCredits)
          throw new ConvexError(reached("You've used the Apollo credits you set aside this cycle."));
        const end = cycleEnd ?? (same ? last.end : undefined);
        if (!same || ceiling !== last.ceiling || limit > last.limit || end !== last.end)
          await ctx.db.patch(b._id, { apolloWindow: { start, end, ceiling, limit: same ? Math.max(last.limit, limit) : limit, prior } });
      }
    }
    return ctx.db.insert("usage", {
      workspaceId,
      service,
      purpose,
      model,
      endpoint,
      ...(service === "openrouter" ? { costUsd: 0, reservedUsd: amount, leaseId } : { credits: amount }),
      ok: false,
      state: "reserved",
      jobId,
      origin,
      pursuitId,
      ...(service === "openrouter" && platform ? { platform: true as const } : {}),
      at: Date.now(),
    });
  },
});

// The workspace's AI budget for the UTC month of `at` (clockOf) and Apollo credits this billing cycle (calendar
// month until an Apollo call gives us the cycle). aiMonthlyUsd: the most AI may
// spend (aiCap); aiOwnUsd: the budget the person set (null: none); plan: on careerbot.dev, the workspace's plan
// (plan.allowanceOf), with platformUsedUp when CareerBot's AI as a whole has reached its limit this month, and the
// larger plans they can move up to (plan.largerPlans).
export type BudgetStatus = {
  aiMonthlyUsd: number;
  aiOwnUsd: number | null;
  aiSpentUsd: number;
  aiHeldUsd: number;
  aiAvailableUsd: number;
  apolloMonthlyCredits: number;
  apolloSpentCredits: number;
  apolloHeldCredits: number;
  apolloMode: "on" | "onRequest" | "paused";
  plan: {
    source: Plan["source"];
    allowanceUsd: number;
    baseUsd: number;
    creditUsd: number;
    topUps: number[];
    topUpMarginPct: number;
    planName: string;
    needsPayment: boolean;
    needsVerifiedEmail: boolean;
    platformUsedUp: boolean;
    larger: { id: Id<"plans">; name: string; aiMonthlyUsd: number; price: { cents: number; interval: "month" | "year" } }[];
  } | null;
};

export async function budgetStatus(ctx: QueryCtx, workspaceId: Id<"workspaces">, at: number): Promise<BudgetStatus> {
  const month = monthStart(at);
  const { capUsd, plan, budget: b, spent, held, available } = await aiCap(ctx, workspaceId, undefined, month);
  const platform = plan?.source === "platform" ? await platformMonth(ctx, month) : null;
  const cycle = b?.apolloWindow;
  const start = cycle && cycle.start <= at && (cycle.end === undefined || cycle.end > at) ? cycle.start : month;
  let apolloSpentCredits = 0, apolloHeldCredits = 0;
  for await (const row of apolloCalls(ctx, workspaceId, start)) {
    if (row.state && row.state !== "settled") apolloHeldCredits += row.credits ?? 0;
    else apolloSpentCredits += row.credits ?? 0;
  }
  return {
    aiMonthlyUsd: capUsd,
    aiOwnUsd: b?.aiMonthlyUsd ?? null,
    aiSpentUsd: spent,
    aiHeldUsd: held,
    aiAvailableUsd: Math.max(0, available),
    apolloMonthlyCredits: b?.apolloMonthlyCredits ?? 0,
    apolloSpentCredits,
    apolloHeldCredits,
    apolloMode: b?.apolloMode ?? "paused",
    plan: plan && {
      source: plan.source,
      allowanceUsd: plan.allowanceUsd,
      baseUsd: plan.baseUsd,
      creditUsd: plan.creditUsd,
      topUps: plan.topUps,
      topUpMarginPct: plan.topUpMarginPct,
      planName: plan.planName,
      needsPayment: plan.needsPayment,
      needsVerifiedEmail: plan.needsVerifiedEmail,
      platformUsedUp: !!platform && (platform.limitUsd === null || platform.spentUsd >= platform.limitUsd),
      larger: plan.source === "platform" ? await largerPlans(ctx, workspaceId) : [],
    },
  };
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return budgetStatus(ctx, workspaceId, await clockOf(ctx, workspaceId));
  },
});

export const set = mutation({
  args: {
    aiMonthlyUsd: v.number(),
    apolloMonthlyCredits: v.number(),
    apolloMode: v.union(v.literal("on"), v.literal("onRequest"), v.literal("paused")),
  },
  handler: async (ctx, args) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (![args.aiMonthlyUsd, args.apolloMonthlyCredits].every((n) => Number.isFinite(n) && n >= 0)) throw new Error("Budgets must be zero or more.");
    // On CareerBot's AI the plan's allowance is the most: a budget of their own can only lower it.
    const plan = await allowanceOf(ctx, workspaceId);
    if (plan?.source === "platform" && args.aiMonthlyUsd > plan.allowanceUsd) throw new Error(`Your AI allowance is $${plan.allowanceUsd} a month, so your budget can be up to that.`);
    const b = await budgetRow(ctx, workspaceId);
    if (b) await ctx.db.patch(b._id, args);
    else await ctx.db.insert("budgets", { workspaceId, ...args });
    // Raising a budget picks paused work back up.
    await ctx.runMutation(internal.jobs.resumePaused, { workspaceId });
  },
});
