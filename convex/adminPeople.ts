import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { money } from "./adminTotals";
import { monthStart } from "./budgets";
import { stillToCancel } from "./billingCancels";
import { sendEmail, siteUrl } from "./email";
import { inviteEmail } from "./emailMessages";
import { action, mutation } from "./functions";
import { hasAccount, INVITE_DAYS, inviteFor, normalEmail, offerOf, openInvite, stateOf } from "./invites";
import { requireOperator } from "./operators";
import { allowanceOf, platformMonth, setAllowance as savePlanAllowance, setPlan as savePlan } from "./plan";
import { FUNNEL_STEPS } from "./schema";
import { suspended } from "./suspensions";
import { failedLabel } from "./activity";

// The admin screen's functions (/admin), careerbot.dev's operators only: every one starts with requireOperator, and
// every change is written to the log (adminLog). They read who someone is, their invite, when they were last active
// and what their AI cost, never what's in their workspace: no record, stories, goals or resumes.

export type PersonStatus = "active" | "invited" | "expired" | "revoked" | "suspended";

// A person's workspace (each person has one).
async function workspaceOf(ctx: QueryCtx, userId: Id<"users">) {
  return (await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).first())?.workspaceId ?? null;
}

// Only the first membership in each direction counts. Duplicate rows can't double a person or a workspace,
// even when they straddle pages. An orphan or the demo never gets into either report.
async function owner(ctx: QueryCtx, workspace: Doc<"workspaces">) {
  if (workspace.demo) return null;
  const member = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspace._id)).first();
  if (!member || (await workspaceOf(ctx, member.userId)) !== workspace._id) return null;
  return ctx.db.get(member.userId);
}

async function account(ctx: QueryCtx, workspaceId: Id<"workspaces">, month: number) {
  const current = await money(ctx, workspaceId, month);
  if (!current) return null;
  let ready = true;
  const plan = await allowanceOf(ctx, workspaceId, {
    platformSpent: async (at: number) => {
      const prior = at === month ? current : await money(ctx, workspaceId, at);
      if (!prior) ready = false;
      return prior?.platformUsd ?? 0;
    },
  });
  return ready ? { ...current, plan } : null;
}

// Last active: their last sign-in, or the newest work their workspace started, whichever is later.
async function lastActive(ctx: QueryCtx, user: Doc<"users">, workspaceId: Id<"workspaces">) {
  const job = await ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").first();
  return Math.max(user.lastSignInAt ?? 0, job?._creationTime ?? 0) || null;
}

export type Margin = { paidCents: number; aiCents: number; feeCents: number; marginCents: number };

// Members and invitations have independent cursors. An accepted invite is history, and an account supersedes
// any unused invite for its email, even if the account hasn't been loaded yet.
export const people = query({
  args: { invites: v.boolean(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { invites, paginationOpts }) => {
    await requireOperator(ctx);
    const opts = { ...paginationOpts, numItems: Math.min(25, paginationOpts.numItems), maximumRowsRead: 50 };
    const page = invites
      ? await ctx.db.query("invites").order("desc").paginate(opts)
      : await ctx.db.query("workspaces").order("desc").paginate(opts);
    const month = monthStart();
    const rows = [];
    for (const row of page.page) {
      if ("token" in row) {
        const state = stateOf(row);
        let accountExists = false;
        if (state !== "accepted") {
          try { accountExists = await hasAccount(ctx, row.email); } catch { accountExists = false; }
        }
        if (state === "accepted" || accountExists) continue;
        rows.push({
          key: row._id as string, userId: null, name: null, email: row.email,
          status: (state === "open" ? "invited" : state) as PersonStatus,
          invitedAt: row._creationTime, expiresAt: row.expiresAt, link: state === "open" ? `/invite/${row.token}` : null,
          lastActive: null, spentUsd: null, platformUsd: null, margin: null, plan: null, invitePlan: (await offerOf(ctx, row)).planName,
        });
      } else {
        const user = await owner(ctx, row);
        if (!user) continue;
        const invite = user.email ? await inviteFor(ctx, user.email) : null;
        const info = await account(ctx, row._id, month);
        rows.push({
          key: user._id as string, userId: user._id, name: user.name ?? null, email: user.email ?? null,
          status: ((await suspended(ctx, user._id)) ? "suspended" : "active") as PersonStatus,
          invitedAt: invite?._creationTime ?? null, expiresAt: null, link: null, lastActive: await lastActive(ctx, user, row._id),
          spentUsd: info?.spentUsd ?? null, platformUsd: info?.platformUsd ?? null, margin: info?.margin ?? null, plan: info?.plan ?? null, invitePlan: null,
        });
      }
    }
    return { ...page, page: rows };
  },
});

// The value at fraction p of sorted numbers (nearest rank): 0.5 the median, 0.95 the 95th percentile.
export function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

const cursorArg = v.union(v.string(), v.null());
const pending = "Spending totals aren’t ready yet. Finish the spending backfill and refresh.";
const pageSize = 50;

// Never expose raw usage, job arguments, workspace contents or keys. Each read rechecks the operator,
// including on subsequent pages. A single busy workspace can span any number of model pages.
export const accountsPage = internalQuery({
  args: { cursor: cursorArg, month: v.number() },
  handler: async (ctx, { cursor, month }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("workspaces").paginate({ cursor, numItems: pageSize });
    const rows = [];
    for (const workspace of page.page) {
      const user = await owner(ctx, workspace);
      if (!user) continue;
      const info = await account(ctx, workspace._id, month);
      if (!info) throw new ConvexError(pending);
      const { plan, margin, platformUsd } = info;
      rows.push({
        id: workspace._id, userId: user._id, name: user.name ?? user.email ?? "Someone", margin, platformUsd,
        spentUsd: info.spentUsd, calls: info.calls,
        plan: plan?.planName ?? "No plan", allowanceUsd: plan?.source === "platform" ? plan.allowanceUsd : 0,
      });
    }
    return { rows, cursor: page.isDone ? null : page.continueCursor };
  },
});

export const stepsPage = internalQuery({
  args: { cursor: cursorArg, month: v.number() },
  handler: async (ctx, { cursor, month }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("adminTotals").withIndex("by_month", (q) => q.eq("month", month).gt("task", undefined))
      .paginate({ cursor, numItems: 300, maximumBytesRead: 2 * 1024 * 1024 });
    return {
      rows: page.page.map(({ workspaceId, task, model, usd, platformUsd, calls, settledUsd }) => ({ workspaceId, task, model, usd, platformUsd, calls, settledUsd })),
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FAILED_SHOWN = 50;
const NEAR = 0.8;
export const failedPage = internalQuery({
  args: { cursor: cursorArg, since: v.number() },
  handler: async (ctx, { cursor, since }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("jobs").withIndex("by_status_cleared", (q) => q.eq("status", "failed").eq("clearedAt", undefined).gte("_creationTime", since))
      .order("desc").paginate({ cursor, numItems: FAILED_SHOWN, maximumBytesRead: 2 * 1024 * 1024 });
    return {
      rows: page.page.map((j) => ({ id: j._id, workspaceId: j.workspaceId, kind: j.kind, label: failedLabel(j.kind), at: j.startedAt ?? j._creationTime })),
      cursor: page.isDone ? null : page.continueCursor,
    };
  },
});

export const overview = internalQuery({
  args: { month: v.number() },
  handler: async (ctx, { month }) => {
    await requireOperator(ctx);
    const { spentUsd, limitUsd } = await platformMonth(ctx, month);
    return { spentUsd, limitUsd, cancels: await stillToCancel(ctx) };
  },
});

// Start from zero only once. In particular, never round a shard, compute a percentile of percentiles or
// take a page's top steps before combining the rest.
type Cursor = string | null;
async function* pages<T>(fetch: (cursor: Cursor) => Promise<{ rows: T[]; cursor: Cursor }>) {
  let cursor: Cursor = null;
  do {
    const page: { rows: T[]; cursor: Cursor } = await fetch(cursor);
    yield* page.rows;
    cursor = page.cursor;
  } while (cursor);
}

const accounts = (ctx: ActionCtx, month: number) => pages((cursor) => ctx.runQuery(internal.adminPeople.accountsPage, { cursor, month }));
const steps = (ctx: ActionCtx, month: number) => pages((cursor) => ctx.runQuery(internal.adminPeople.stepsPage, { cursor, month }));

type Distribution = { people: number; medianUsd: number; p95Usd: number; totalUsd: number };
// Settled AI only. Group all calls for a workspace and task before taking the nearest rank.
export const costByStep = action({
  args: {},
  handler: async (ctx): Promise<{ month: number; person: Distribution; steps: ({ step: string } & Distribution)[] }> => {
    const month = monthStart();
    const people = new Set<Id<"workspaces">>();
    for await (const r of accounts(ctx, month)) people.add(r.id);
    const perTask = new Map<string, Map<Id<"workspaces">, number>>();
    const perPerson: number[] = [];
    for await (const r of steps(ctx, month)) {
      if (r.task === undefined || !people.has(r.workspaceId) || !r.settledUsd) continue;
      let costs = perTask.get(r.task);
      if (!costs) perTask.set(r.task, costs = new Map());
      costs.set(r.workspaceId, (costs.get(r.workspaceId) ?? 0) + r.settledUsd);
    }
    const summary = (costs: number[]) => {
      costs.sort((a, b) => a - b);
      return { people: costs.length, medianUsd: percentile(costs, 0.5), p95Usd: percentile(costs, 0.95), totalUsd: costs.reduce((n, x) => n + x, 0) };
    };
    const totals = new Map<Id<"workspaces">, number>();
    const result = [];
    for (const [step, costs] of perTask) {
      for (const [id, cost] of costs) totals.set(id, (totals.get(id) ?? 0) + cost);
      result.push({ step, ...summary([...costs.values()]) });
    }
    for (const total of totals.values()) if (total > 0) perPerson.push(total);
    return { month, person: summary(perPerson), steps: result.sort((a, b) => b.totalUsd - a.totalUsd) };
  },
});

// The log of operator actions, newest first, with who did each.
export const log = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("adminLog").withIndex("by_at").order("desc")
      .paginate({ ...paginationOpts, numItems: Math.min(pageSize, paginationOpts.numItems), maximumRowsRead: 100 });
    const names: Record<string, string | null> = {};
    for (const r of page.page) if (r.by && !(r.by in names)) names[r.by] = (await ctx.db.get(r.by))?.name ?? null;
    return { ...page, page: page.page.map((r) => ({ id: r._id, at: r.at, action: r.action, email: r.email, detail: r.detail ?? null, amountUsd: r.amountUsd ?? null, by: r.by ? (names[r.by] ?? "An operator") : null })) };
  },
});

export const funnelPage = internalQuery({
  args: { cursor: cursorArg, since: v.number() },
  handler: async (ctx, { cursor, since }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("funnel").withIndex("by_workspace_step").paginate({ cursor, numItems: 300 });
    const steps = FUNNEL_STEPS.map((step) => ({ step, all: 0, recent: 0 }));
    const signups = new Map<Id<"workspaces">, number>();
    let first: number | null = null;
    for (const row of page.page) {
      let signup = signups.get(row.workspaceId);
      if (signup === undefined) {
        signup = (await ctx.db.query("funnel").withIndex("by_workspace_step", (q) => q.eq("workspaceId", row.workspaceId).eq("step", "signedUp")).first())?.at ?? 0;
        signups.set(row.workspaceId, signup);
      }
      const counts = steps.find((s) => s.step === row.step)!;
      counts.all++;
      if (signup >= since) counts.recent++;
      if (row.step === "signedUp") first = Math.min(first ?? row.at, row.at);
    }
    return { steps, first, cursor: page.isDone ? null : page.continueCursor };
  },
});

export const funnel = action({
  args: {},
  handler: async (ctx) => {
    const steps = FUNNEL_STEPS.map((step) => ({ step, all: 0, recent: 0 }));
    const cutoff = Date.now() - 30 * 86_400_000;
    let since: number | null = null;
    let cursor: Cursor = null;
    do {
      const page: { steps: typeof steps; first: number | null; cursor: Cursor } = await ctx.runQuery(internal.adminPeople.funnelPage, { cursor, since: cutoff });
      for (const [i, row] of page.steps.entries()) {
        steps[i].all += row.all;
        steps[i].recent += row.recent;
      }
      if (page.first !== null) since = Math.min(since ?? page.first, page.first);
      cursor = page.cursor;
    } while (cursor);
    return { since, steps };
  },
});

// Settings, Spending. The platform limit includes every workspace, even after deletion. Margin and steps
// describe current accounts only. A person's own key never burns their platform allowance or reduces margin.
export type SpendingReport = {
  month: number;
  spentUsd: number;
  limitUsd: number | null;
  margin: Margin;
  byPlan: ({ plan: string; people: number } & Margin)[];
  byStep: { step: string; model: string; usd: number; calls: number }[];
  failed: { id: Id<"jobs">; kind: Doc<"jobs">["kind"]; label: string; name: string; at: number }[];
  near: { userId: Id<"users">; name: string; spentUsd: number; allowanceUsd: number }[];
  cancels: { count: number; more: boolean; since: number; error: string | null } | null;
};
export const spending = action({
  args: {},
  handler: async (ctx): Promise<SpendingReport> => {
    const month = monthStart();
    const platform = await ctx.runQuery(internal.adminPeople.overview, { month });
    const byPlan = new Map<string, { plan: string; people: number } & Margin>();
    const total: Margin = { paidCents: 0, aiCents: 0, feeCents: 0, marginCents: 0 };
    const near = [];
    const totals = new Map<Id<"workspaces">, { name: string; calls: number; usd: number; platformUsd: number }>();
    for await (const { id, userId, name, plan, margin, platformUsd, allowanceUsd, calls, spentUsd } of accounts(ctx, month)) {
      totals.set(id, { name, calls, usd: spentUsd, platformUsd });
      const row = byPlan.get(plan) ?? { plan, people: 0, paidCents: 0, aiCents: 0, feeCents: 0, marginCents: 0 };
      row.people++;
      for (const k of ["paidCents", "aiCents", "feeCents", "marginCents"] as const) {
        row[k] += margin[k];
        total[k] += margin[k];
      }
      byPlan.set(plan, row);
      if (allowanceUsd > 0 && platformUsd >= NEAR * allowanceUsd) near.push({ userId, name, spentUsd: platformUsd, allowanceUsd });
    }
    const byStep = new Map<string, SpendingReport["byStep"][number]>();
    for await (const r of steps(ctx, month)) {
      const check = totals.get(r.workspaceId);
      if (r.task === undefined || !check) continue;
      check.calls -= r.calls;
      check.usd -= r.usd;
      check.platformUsd -= r.platformUsd;
      const key = JSON.stringify([r.task, r.model]);
      const row = byStep.get(key) ?? { step: r.task, model: r.model ?? "", usd: 0, calls: 0 };
      row.usd += r.usd;
      row.calls += r.calls;
      byStep.set(key, row);
    }
    // The account and model pages are separate transactions. A settlement between them can make both
    // individually correct but the breakdown stale. Don't present that as a reconciled report.
    for (const t of totals.values()) {
      if (t.calls || Math.abs(t.usd) > 0.000001 || Math.abs(t.platformUsd) > 0.000001) {
        throw new ConvexError("Spending changed while the report was being read. Refresh to see the latest totals.");
      }
    }
    const since = Date.now() - WEEK_MS;
    const failed = [];
    for await (const { workspaceId, ...job } of pages((cursor) => ctx.runQuery(internal.adminPeople.failedPage, { cursor, since }))) {
      const name = totals.get(workspaceId)?.name;
      if (name === undefined) continue;
      failed.push({ ...job, name });
      if (failed.length === FAILED_SHOWN) break;
    }
    return {
      month, ...platform, margin: total,
      byPlan: [...byPlan.values()].sort((a, b) => b.paidCents - a.paidCents || b.aiCents - a.aiCents),
      byStep: [...byStep.values()].sort((a, b) => b.usd - a.usd),
      failed,
      near: near.sort((a, b) => b.spentUsd / b.allowanceUsd - a.spentUsd / a.allowanceUsd),
    };
  },
});

type Action = Doc<"adminLog">["action"];
const record = (ctx: MutationCtx, by: Id<"users">, action: Action, email: string, extra: { userId?: Id<"users">; amountUsd?: number | null } = {}) =>
  ctx.db.insert("adminLog", { at: Date.now(), by, action, email, ...extra });

// Invites an email on a plan (unset: the one new people start on), maybe with an allowance for them alone: a link good
// for 14 days, emailed to them when `send`. Inviting an email again (not used yet) makes a new link.
export const invite = mutation({
  args: { email: v.string(), planId: v.optional(v.id("plans")), allowanceUsd: v.optional(v.number()), send: v.optional(v.boolean()) },
  handler: async (ctx, { email, planId, allowanceUsd, send }) => {
    const { userId } = await requireOperator(ctx);
    const address = normalEmail(email);
    if (await hasAccount(ctx, address)) throw new ConvexError(`${address} already has an account.`);
    if (planId && (await ctx.db.get(planId))?.archived) throw new ConvexError("That plan is no longer on offer.");
    const { token, again } = await openInvite(ctx, address, userId, { planId, allowanceUsd });
    await record(ctx, userId, again ? "inviteResent" : "invited", address);
    if (send) await ctx.scheduler.runAfter(0, internal.adminPeople.emailInvite, { email: address, token, by: userId });
    return { link: `/invite/${token}` };
  },
});

export const inviteMail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const invite = await inviteFor(ctx, email);
    return invite ? { offer: await offerOf(ctx, invite), expiresAt: invite.expiresAt } : null;
  },
});

// The invite email: what's included, and the link.
export const emailInvite = internalAction({
  args: { email: v.string(), token: v.string(), by: v.id("users") },
  handler: async (ctx, { email, token, by }) => {
    const found = await ctx.runQuery(internal.adminPeople.inviteMail, { email });
    if (!found) return;
    const { offer } = found;
    const message = inviteEmail(siteUrl(), { email, token, planName: offer.planName, allowanceUsd: offer.allowanceUsd ?? 0, price: offer.price, days: INVITE_DAYS });
    await sendEmail(ctx, { to: email, kind: "invite", by, ...message });
  },
});

async function openInviteOf(ctx: QueryCtx, email: string) {
  const found = await inviteFor(ctx, email);
  if (!found) throw new ConvexError("No invite for that email.");
  if (found.status === "accepted") throw new ConvexError("That invite was already used.");
  return found;
}

// A new link for an invite not used yet (open, expired or withdrawn), good for 14 more days; the old link stops working.
export const resendInvite = mutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const { userId } = await requireOperator(ctx);
    const found = await openInviteOf(ctx, email);
    const { token } = await openInvite(ctx, found.email, found.invitedBy ?? userId);
    await record(ctx, userId, "inviteResent", found.email);
    return { link: `/invite/${token}` };
  },
});

// Withdraws an invite not used yet: its link no longer lets anyone sign up.
export const revokeInvite = mutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const { userId } = await requireOperator(ctx);
    const found = await openInviteOf(ctx, email);
    await ctx.db.patch(found._id, { status: "revoked" });
    await record(ctx, userId, "inviteRevoked", found.email);
  },
});

async function personOf(ctx: QueryCtx, userId: Id<"users">) {
  const user = await ctx.db.get(userId);
  const workspaceId = user && (await workspaceOf(ctx, userId));
  if (!user || !workspaceId) throw new ConvexError("No such person.");
  return { user, workspaceId, email: user.email ?? user.name ?? "" };
}

// Moves a person to another plan; an allowance set for them alone stays.
export const setPlan = mutation({
  args: { userId: v.id("users"), planId: v.id("plans") },
  handler: async (ctx, { userId: person, planId }) => {
    const { userId } = await requireOperator(ctx);
    const plan = await ctx.db.get(planId);
    if (!plan || plan.archived) throw new ConvexError("Choose a plan that’s on offer.");
    const { workspaceId, email } = await personOf(ctx, person);
    await savePlan(ctx, workspaceId, planId);
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "planChanged", email, userId: person, detail: plan.name });
  },
});

// Sets a person's monthly AI allowance on CareerBot's AI, or puts it back to the default (null).
export const setAllowance = mutation({
  args: { userId: v.id("users"), allowanceUsd: v.union(v.number(), v.null()) },
  handler: async (ctx, { userId: person, allowanceUsd }) => {
    const { userId } = await requireOperator(ctx);
    if (allowanceUsd !== null && !(Number.isFinite(allowanceUsd) && allowanceUsd >= 0)) throw new ConvexError("An allowance is a dollar amount, 0 or more.");
    const { workspaceId, email } = await personOf(ctx, person);
    await savePlanAllowance(ctx, workspaceId, allowanceUsd);
    await record(ctx, userId, "allowanceSet", email, { userId: person, amountUsd: allowanceUsd });
  },
});

// Suspends someone: they're signed out everywhere, can't sign in until restored, and their allowance on CareerBot's AI
// is 0 meanwhile, so background work stops spending too. Their workspace is kept as it is.
export const suspend = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    const { userId } = await requireOperator(ctx);
    if (person === userId) throw new ConvexError("You can’t suspend yourself.");
    const { workspaceId, email } = await personOf(ctx, person);
    if (await suspended(ctx, person)) return;
    const plan = await allowanceOf(ctx, workspaceId);
    await ctx.db.insert("suspensions", { userId: person, at: Date.now(), by: userId, allowanceBefore: plan?.override ? plan.allowanceUsd : null });
    if (plan) await savePlanAllowance(ctx, workspaceId, 0);
    // Signed out everywhere: their sessions go, with the refresh tokens that would renew them.
    for (const session of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", person)).collect()) {
      for (const token of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", session._id)).collect()) await ctx.db.delete(token._id);
      await ctx.db.delete(session._id);
    }
    await record(ctx, userId, "suspended", email, { userId: person });
  },
});

// Lets a suspended person sign in again, with the allowance they had.
export const restore = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    const { userId } = await requireOperator(ctx);
    const { workspaceId, email } = await personOf(ctx, person);
    const rows = await ctx.db.query("suspensions").withIndex("by_user", (q) => q.eq("userId", person)).collect();
    if (!rows.length) return;
    for (const r of rows) await ctx.db.delete(r._id);
    if (await allowanceOf(ctx, workspaceId)) await savePlanAllowance(ctx, workspaceId, rows[0].allowanceBefore);
    await record(ctx, userId, "restored", email, { userId: person });
  },
});
