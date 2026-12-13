import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { removePerson } from "./accountDelete";
import { money } from "./adminTotals";
import { monthStart } from "./budgets";
import { stillToCancel } from "./billingCancels";
import { sendEmail, siteUrl } from "./email";
import { inviteEmail } from "./emailMessages";
import { action, mutation } from "./functions";
import { hasAccount, INVITE_DAYS, inviteFor, newInviteToken, normalEmail, offerOf, openInvite, openLinkInvite, stateOf } from "./invites";
import { operatorRow, type OperatorRole, requireOperator } from "./operators";
import { addTopUp, allowanceOf, platformMonth, platformRow, setAllowance as savePlanAllowance, setPlan as savePlan } from "./plan";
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

const suspensionOf = (ctx: QueryCtx, userId: Id<"users">) =>
  ctx.db.query("suspensions").withIndex("by_user", (q) => q.eq("userId", userId)).first();

async function inviteRow(ctx: QueryCtx, row: Doc<"invites">) {
  const state = stateOf(row);
  let accountExists = false;
  if (state !== "accepted" && row.email) {
    try { accountExists = await hasAccount(ctx, row.email); } catch { accountExists = false; }
  }
  if (state === "accepted" || accountExists) return null;
  return {
    key: row._id as string,
    userId: null as Id<"users"> | null,
    inviteId: row._id as Id<"invites"> | null,
    name: row.label ?? null,
    email: row.email ?? null,
    claimable: !!row.claimable,
    note: row.note ?? null,
    status: (state === "open" ? "invited" : state) as PersonStatus,
    invitedAt: row._creationTime as number | null,
    expiresAt: row.expiresAt as number | null,
    joinedAt: null as number | null,
    link: state === "open" ? `/invite/${row.token}` : null,
    lastActive: null as number | null,
    spentUsd: null as number | null,
    platformUsd: null as number | null,
    margin: null as Margin | null,
    plan: null as Awaited<ReturnType<typeof allowanceOf>> | null,
    invitePlan: (await offerOf(ctx, row)).planName as string | null,
    invitePlanId: (row.planId ?? null) as Id<"plans"> | null,
    inviteAllowanceUsd: (row.allowanceUsd ?? null) as number | null,
    suspensionReason: null as string | null,
    operatorRole: null as OperatorRole | null,
    subscriptionStatus: null as Doc<"subscriptions">["status"] | null,
  };
}

async function memberRow(ctx: QueryCtx, row: Doc<"workspaces">, month: number) {
  const user = await owner(ctx, row);
  if (!user) return null;
  const invite =
    (await ctx.db.query("invites").withIndex("by_accepted_user", (q) => q.eq("acceptedUserId", user._id)).first()) ??
    (user.email ? await inviteFor(ctx, user.email) : null);
  const [info, susp, op, sub] = await Promise.all([
    account(ctx, row._id, month),
    suspensionOf(ctx, user._id),
    operatorRow(ctx, user._id),
    ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", row._id)).unique(),
  ]);
  return {
    key: user._id as string,
    userId: user._id as Id<"users"> | null,
    inviteId: null as Id<"invites"> | null,
    name: user.name ?? null,
    email: user.email ?? null,
    claimable: false,
    note: user.operatorNote ?? invite?.note ?? null,
    status: (susp ? "suspended" : "active") as PersonStatus,
    invitedAt: invite?._creationTime ?? null,
    expiresAt: null as number | null,
    joinedAt: user._creationTime as number | null,
    link: null as string | null,
    lastActive: await lastActive(ctx, user, row._id),
    spentUsd: info?.spentUsd ?? null,
    platformUsd: info?.platformUsd ?? null,
    margin: info?.margin ?? null,
    plan: info?.plan ?? null,
    invitePlan: null as string | null,
    invitePlanId: null as Id<"plans"> | null,
    inviteAllowanceUsd: null as number | null,
    suspensionReason: susp?.reason ?? null,
    operatorRole: (op?.role ?? null) as OperatorRole | null,
    subscriptionStatus: (sub?.status ?? null) as Doc<"subscriptions">["status"] | null,
  };
}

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
      const built = "token" in row ? await inviteRow(ctx, row) : await memberRow(ctx, row, month);
      if (built) rows.push(built);
    }
    return { ...page, page: rows };
  },
});

const FILTER_SCAN = 200;

// Bounded operator search & filter across accounts and invitations (never reads workspace contents).
// Short-circuits exact email lookups via indexes before falling back to the bounded scan.
export const findPeople = query({
  args: {
    search: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("all"),
        v.literal("active"),
        v.literal("suspended"),
        v.literal("payment"),
        v.literal("operators"),
        v.literal("invited"),
        v.literal("expired"),
        v.literal("revoked"),
      ),
    ),
    planId: v.optional(v.id("plans")),
  },
  handler: async (ctx, { search, status = "all", planId }) => {
    await requireOperator(ctx);
    const q = search?.trim().toLowerCase() ?? "";
    const month = monthStart();
    const matchesText = (p: { name: string | null; email: string | null; note: string | null }) =>
      !q || [p.name, p.email, p.note].some((s) => s?.toLowerCase().includes(q));
    const matchesAccountFilter = (built: NonNullable<Awaited<ReturnType<typeof memberRow>>>) => {
      if (!matchesText(built)) return false;
      if (status === "active" && built.status !== "active") return false;
      if (status === "suspended" && built.status !== "suspended") return false;
      if (status === "payment" && !built.plan?.needsPayment) return false;
      if (status === "operators" && !built.operatorRole) return false;
      if (planId && built.plan?.planId !== planId) return false;
      return true;
    };
    const wantAccounts = status === "all" || status === "active" || status === "suspended" || status === "payment" || status === "operators";
    const wantInvites = status === "all" || status === "invited" || status === "expired" || status === "revoked";

    const accounts = [];
    const seenAccountKeys = new Set<string>();
    let accountsCapped = false;
    if (wantAccounts) {
      if (q.includes("@")) {
        for (const u of await ctx.db.query("users").withIndex("email", (idx) => idx.eq("email", q)).take(10)) {
          const wsId = await workspaceOf(ctx, u._id);
          const ws = wsId ? await ctx.db.get(wsId) : null;
          if (!ws) continue;
          const built = await memberRow(ctx, ws, month);
          if (built && !seenAccountKeys.has(built.key) && matchesAccountFilter(built)) {
            seenAccountKeys.add(built.key);
            accounts.push(built);
          }
        }
      }
      if (status === "operators") {
        for (const op of await ctx.db.query("operators").collect()) {
          const wsId = await workspaceOf(ctx, op.userId);
          const ws = wsId ? await ctx.db.get(wsId) : null;
          if (!ws) continue;
          const built = await memberRow(ctx, ws, month);
          if (built && !seenAccountKeys.has(built.key) && matchesAccountFilter(built)) {
            seenAccountKeys.add(built.key);
            accounts.push(built);
          }
        }
      } else {
        const raw = await ctx.db.query("workspaces").order("desc").take(FILTER_SCAN + 1);
        accountsCapped = raw.length > FILTER_SCAN;
        for (const row of raw.slice(0, FILTER_SCAN)) {
          const built = await memberRow(ctx, row, month);
          if (!built || seenAccountKeys.has(built.key) || !matchesAccountFilter(built)) continue;
          seenAccountKeys.add(built.key);
          accounts.push(built);
        }
      }
    }

    const invites = [];
    const seenInviteKeys = new Set<string>();
    let invitesCapped = false;
    if (wantInvites) {
      if (q.includes("@")) {
        const exact = await inviteFor(ctx, q);
        if (exact) {
          const built = await inviteRow(ctx, exact);
          if (built && matchesText(built) && (status === "all" || built.status === status) && (!planId || built.invitePlanId === planId)) {
            seenInviteKeys.add(built.key);
            invites.push(built);
          }
        }
      }
      const raw = await ctx.db.query("invites").order("desc").take(FILTER_SCAN + 1);
      invitesCapped = raw.length > FILTER_SCAN;
      for (const row of raw.slice(0, FILTER_SCAN)) {
        const built = await inviteRow(ctx, row);
        if (!built || seenInviteKeys.has(built.key) || !matchesText(built)) continue;
        if (status !== "all" && built.status !== status) continue;
        if (planId && built.invitePlanId !== planId) continue;
        seenInviteKeys.add(built.key);
        invites.push(built);
      }
    }
    return { accounts, invites, capped: accountsCapped || invitesCapped };
  },
});

export type WaitlistState = "waiting" | "emailed" | "sending" | "failed" | "invited" | "joined";

// Unified operator waitlist query for Settings -> People: search, filter by delivery/conversion state or source,
// showing emailedAt, emailOnce delivery status, and operator notes.
export const findWaitlist = query({
  args: {
    search: v.optional(v.string()),
    status: v.optional(v.union(v.literal("all"), v.literal("waiting"), v.literal("emailed"), v.literal("failed"), v.literal("invited"), v.literal("joined"))),
    source: v.optional(v.union(v.literal("all"), v.literal("site"), v.literal("sign-in"))),
  },
  handler: async (ctx, { search, status = "all", source = "all" }) => {
    await requireOperator(ctx);
    const q = search?.trim().toLowerCase() ?? "";
    const build = async (r: Doc<"waitlist">) => {
      let joined = false;
      try {
        joined = await hasAccount(ctx, r.email);
      } catch {
        joined = true;
      }
      const inv = joined ? null : await ctx.db.query("invites").withIndex("by_email", (idx) => idx.eq("email", r.email)).first();
      const claim = await ctx.db.query("emailOnce").withIndex("by_key", (idx) => idx.eq("key", `waitlist:${r._id}`)).unique();
      const state: WaitlistState = joined
        ? "joined"
        : inv
          ? "invited"
          : r.emailedAt !== undefined
            ? "emailed"
            : claim?.status === "failed"
              ? "failed"
              : claim?.status === "pending"
                ? "sending"
                : "waiting";
      return {
        id: r._id,
        email: r.email,
        at: r.at,
        source: r.source ?? null,
        note: r.note ?? null,
        emailedAt: r.emailedAt ?? null,
        emailStatus: r.emailedAt !== undefined ? ("sent" as const) : (claim?.status ?? null),
        state,
      };
    };
    const matches = (row: Awaited<ReturnType<typeof build>>) => {
      if (q && ![row.email, row.note, row.source].some((s) => s?.toLowerCase().includes(q))) return false;
      if (status === "waiting" && row.state !== "waiting" && row.state !== "sending") return false;
      if (status !== "all" && status !== "waiting" && row.state !== status) return false;
      if (source === "sign-in" && row.source !== "sign-in") return false;
      if (source === "site" && row.source === "sign-in") return false;
      return true;
    };

    const rows = [];
    const seen = new Set<string>();
    if (q.includes("@")) {
      const exact = await ctx.db.query("waitlist").withIndex("by_email", (idx) => idx.eq("email", q)).first();
      if (exact) {
        const built = await build(exact);
        if (matches(built)) {
          seen.add(built.id);
          rows.push(built);
        }
      }
    }
    const raw = await ctx.db.query("waitlist").withIndex("by_at").order("desc").take(FILTER_SCAN + 1);
    const capped = raw.length > FILTER_SCAN;
    for (const r of raw.slice(0, FILTER_SCAN)) {
      if (seen.has(r._id)) continue;
      const built = await build(r);
      if (matches(built)) {
        seen.add(built.id);
        rows.push(built);
      }
    }
    return { rows, capped };
  },
});

// Privacy-safe support details for one person: account metadata, operator role, verification & Terms status,
// sessions, privacy-safe config flags, full subscription + charges/topUps history, multi-month spend history,
// paused/failed job labels, and per-user emails & admin log — never any workspace career content.
export const personDetails = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    await requireOperator(ctx);
    const { user, workspaceId } = await personOf(ctx, person);
    const month = monthStart();
    const [
      info,
      susp,
      op,
      sub,
      platform,
      authAccounts,
      sessions,
      invite,
      recentJobs,
      charges,
      topUps,
      budget,
      apiKeys,
      driveConn,
      githubInstalls,
      mcpGrants,
    ] = await Promise.all([
      account(ctx, workspaceId, month),
      suspensionOf(ctx, person),
      operatorRow(ctx, person),
      ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique(),
      platformRow(ctx),
      ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", person)).collect(),
      ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", person)).collect(),
      ctx.db
        .query("invites")
        .withIndex("by_accepted_user", (q) => q.eq("acceptedUserId", person))
        .first()
        .then((row) => row ?? (user.email ? inviteFor(ctx, user.email) : null)),
      ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(40),
      ctx.db.query("charges").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(25),
      ctx.db.query("topUps").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(25),
      ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique(),
      ctx.db.query("apiKeys").withIndex("by_workspace_service", (q) => q.eq("workspaceId", workspaceId)).collect(),
      ctx.db.query("driveConnections").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).first(),
      ctx.db.query("githubInstalls").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).take(5),
      ctx.db.query("mcpGrants").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).take(20),
    ]);

    const recentFailures = recentJobs
      .filter((j) => j.status === "failed")
      .slice(0, 5)
      .map((j) => ({ id: j._id, label: failedLabel(j.kind), at: j._creationTime }));
    const activeJobs = recentJobs
      .filter((j) => j.status === "failed" || j.status === "paused" || j.status === "running" || j.status === "queued")
      .slice(0, 10)
      .map((j) => ({ id: j._id, label: failedLabel(j.kind), status: j.status, at: j._creationTime }));

    // Last 6 UTC months from adminTotals (never reads raw usage rows or purposes).
    const monthlyHistory = [];
    const baseDate = new Date(month);
    for (let i = 0; i < 6; i++) {
      const m = Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() - i, 1);
      const totals = await money(ctx, workspaceId, m);
      if (totals && (totals.calls > 0 || totals.margin.paidCents !== 0 || i === 0)) {
        monthlyHistory.push({
          month: m,
          spentUsd: totals.spentUsd,
          platformUsd: totals.platformUsd,
          calls: totals.calls,
          margin: totals.margin,
        });
      }
    }

    // Per-user email history via by_to index.
    const normalizedEmail = user.email?.trim().toLowerCase();
    const recentEmails = normalizedEmail
      ? (await ctx.db.query("emails").withIndex("by_to", (q) => q.eq("to", normalizedEmail)).order("desc").take(15)).map((e) => ({
          id: e._id,
          at: e.at,
          kind: e.kind,
          subject: e.subject,
          status: e.status,
          error: e.error ?? null,
        }))
      : [];

    // Per-user admin audit log via by_user & by_email indexes.
    const byUserLogs = await ctx.db.query("adminLog").withIndex("by_user", (q) => q.eq("userId", person)).order("desc").take(20);
    const byEmailLogs = normalizedEmail
      ? await ctx.db.query("adminLog").withIndex("by_email", (q) => q.eq("email", normalizedEmail)).order("desc").take(20)
      : [];
    const logMap = new Map<string, Doc<"adminLog">>();
    for (const r of [...byUserLogs, ...byEmailLogs]) logMap.set(r._id, r);
    const combinedLogs = [...logMap.values()].sort((a, b) => b.at - a.at).slice(0, 20);
    const actorNames: Record<string, string | null> = {};
    for (const r of combinedLogs) if (r.by && !(r.by in actorNames)) actorNames[r.by] = (await ctx.db.get(r.by))?.name ?? null;
    const recentLog = combinedLogs.map((r) => ({
      id: r._id,
      at: r.at,
      action: r.action,
      detail: r.detail ?? null,
      amountUsd: r.amountUsd ?? null,
      by: r.by ? (actorNames[r.by] ?? "An operator") : null,
    }));

    const providers = [...new Set(authAccounts.map((a) => a.provider))];
    return {
      userId: user._id,
      name: user.name ?? null,
      email: user.email ?? null,
      joinedAt: user._creationTime,
      lastActive: await lastActive(ctx, user, workspaceId),
      providers,
      status: (susp ? "suspended" : "active") as PersonStatus,
      suspendedAt: susp?.at ?? null,
      suspensionReason: susp?.reason ?? null,
      operatorRole: (op?.role ?? null) as OperatorRole | null,
      operatorNote: user.operatorNote ?? null,
      emailVerified: user.emailVerificationTime !== undefined,
      emailVerificationTime: user.emailVerificationTime ?? null,
      termsAcceptedVersion: user.termsAcceptedVersion ?? null,
      termsAcceptedAt: user.termsAcceptedAt ?? null,
      activeSessions: sessions.length,
      invite: invite ? { invitedAt: invite._creationTime, acceptedAt: invite.acceptedAt ?? null, label: invite.label ?? null, note: invite.note ?? null } : null,
      plan: info?.plan ?? null,
      spentUsd: info?.spentUsd ?? null,
      platformUsd: info?.platformUsd ?? null,
      margin: info?.margin ?? null,
      stripeCustomerId: sub?.stripe?.customerId ?? null,
      stripeLive: platform?.stripe?.live ?? false,
      subscription: {
        status: sub?.status ?? "active",
        planId: sub?.planId ?? null,
        overrideAllowanceUsd: sub?.allowanceUsd ?? null,
        stripeCustomerId: sub?.stripe?.customerId ?? null,
        stripeSubscriptionId: sub?.stripe?.subscriptionId ?? null,
        periodEnd: sub?.stripe?.periodEnd ?? null,
        cancelAt: sub?.stripe?.cancelAt ?? null,
        billedCents: sub?.stripe?.billedCents ?? null,
        billedInterval: sub?.stripe?.billedInterval ?? null,
        disputed: !!sub?.stripe?.disputed,
      },
      charges: charges.map((c) => ({ id: c._id, kind: c.kind, cents: c.cents, feeCents: c.feeCents, stripeId: c.stripeId, at: c.at })),
      topUps: topUps.map((t) => ({ id: t._id, usd: t.usd, sessionId: t.sessionId, at: t.at })),
      config: {
        ownBudgetAiUsd: budget?.aiMonthlyUsd ?? null,
        ownBudgetApolloCredits: budget?.apolloMonthlyCredits ?? null,
        apolloMode: budget?.apolloMode ?? null,
        ownKeys: apiKeys.map((k) => ({ service: k.service, last4: k.last4, setAt: k.setAt })),
        hasDrive: !!driveConn,
        hasGithub: githubInstalls.length > 0,
        mcpGrantCount: mcpGrants.length,
      },
      recentFailures,
      activeJobs,
      monthlyHistory,
      recentEmails,
      recentLog,
    };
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

// The log of operator actions, newest first, with who did each and optional text/action filter.
export const log = query({
  args: {
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
    action: v.optional(v.string()),
  },
  handler: async (ctx, { paginationOpts, search, action }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("adminLog").withIndex("by_at").order("desc")
      .paginate({ ...paginationOpts, numItems: Math.min(pageSize, paginationOpts.numItems), maximumRowsRead: 100 });
    const names: Record<string, string | null> = {};
    for (const r of page.page) if (r.by && !(r.by in names)) names[r.by] = (await ctx.db.get(r.by))?.name ?? null;
    const q = search?.trim().toLowerCase() ?? "";
    const filtered = page.page.filter((r) => {
      if (action && action !== "all" && r.action !== action) return false;
      if (q) {
        const actor = r.by ? (names[r.by] ?? "an operator") : "cli";
        if (![r.email, r.detail, r.action, actor].some((s) => s?.toLowerCase().includes(q))) return false;
      }
      return true;
    });
    return {
      ...page,
      page: filtered.map((r) => ({
        id: r._id,
        at: r.at,
        action: r.action,
        email: r.email,
        userId: r.userId ?? null,
        detail: r.detail ?? null,
        amountUsd: r.amountUsd ?? null,
        by: r.by ? (names[r.by] ?? "An operator") : null,
      })),
    };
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
  failed: { id: Id<"jobs">; userId: Id<"users">; kind: Doc<"jobs">["kind"]; label: string; name: string; at: number }[];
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
    const totals = new Map<Id<"workspaces">, { userId: Id<"users">; name: string; calls: number; usd: number; platformUsd: number }>();
    for await (const { id, userId, name, plan, margin, platformUsd, allowanceUsd, calls, spentUsd } of accounts(ctx, month)) {
      totals.set(id, { userId, name, calls, usd: spentUsd, platformUsd });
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
      const entry = totals.get(workspaceId);
      if (!entry) continue;
      failed.push({ ...job, userId: entry.userId, name: entry.name });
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
const record = (ctx: MutationCtx, by: Id<"users">, action: Action, email: string, extra: { userId?: Id<"users">; amountUsd?: number | null; detail?: string } = {}) =>
  ctx.db.insert("adminLog", { at: Date.now(), by, action, email, ...extra });

// Invites an email on a plan (unset: the one new people start on), or creates a single-use shareable link invite
// (claimable: true, no email required up front), maybe with an allowance for them alone and an operator note.
export const invite = mutation({
  args: {
    email: v.optional(v.string()),
    claimable: v.optional(v.boolean()),
    label: v.optional(v.string()),
    note: v.optional(v.string()),
    planId: v.optional(v.id("plans")),
    allowanceUsd: v.optional(v.number()),
    send: v.optional(v.boolean()),
  },
  handler: async (ctx, { email, claimable, label, note, planId, allowanceUsd, send }) => {
    const { userId } = await requireOperator(ctx);
    if (planId && (await ctx.db.get(planId))?.archived) throw new ConvexError("That plan is no longer on offer.");
    const trimmedNote = note?.trim() || undefined;
    if (claimable) {
      const trimmedLabel = label?.trim() || undefined;
      const { id, token } = await openLinkInvite(ctx, userId, { label: trimmedLabel, note: trimmedNote, planId, allowanceUsd });
      await record(ctx, userId, "invited", trimmedLabel ?? "Shareable link", trimmedNote ? { detail: trimmedNote } : {});
      return { link: `/invite/${token}`, inviteId: id };
    }
    if (!email?.trim()) throw new ConvexError("Type their email first.");
    const address = normalEmail(email);
    if (await hasAccount(ctx, address)) throw new ConvexError(`${address} already has an account.`);
    const { id, token, again } = await openInvite(ctx, address, userId, { planId, allowanceUsd, note: trimmedNote });
    const fromWaitlist = !again && !!(await ctx.db.query("waitlist").withIndex("by_email", (q) => q.eq("email", address)).first());
    await record(ctx, userId, again ? "inviteResent" : fromWaitlist ? "waitlistInvited" : "invited", address, trimmedNote ? { detail: trimmedNote } : {});
    if (send) await ctx.scheduler.runAfter(0, internal.adminPeople.emailInvite, { email: address, token, by: userId });
    return { link: `/invite/${token}`, inviteId: id };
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

async function openInviteOf(ctx: QueryCtx, lookup: { inviteId?: Id<"invites">; email?: string }) {
  const found = lookup.inviteId ? await ctx.db.get(lookup.inviteId) : lookup.email ? await inviteFor(ctx, lookup.email) : null;
  if (!found) throw new ConvexError("No invite found.");
  if (found.status === "accepted") throw new ConvexError("That invite was already used.");
  return found;
}

// Updates a pending/expired/revoked invite's plan, allowance, label, or operator note without rotating its link.
export const updateInvite = mutation({
  args: {
    inviteId: v.id("invites"),
    planId: v.optional(v.union(v.id("plans"), v.null())),
    allowanceUsd: v.optional(v.union(v.number(), v.null())),
    label: v.optional(v.union(v.string(), v.null())),
    note: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { inviteId, planId, allowanceUsd, label, note }) => {
    const { userId } = await requireOperator(ctx);
    const found = await openInviteOf(ctx, { inviteId });
    if (planId && (await ctx.db.get(planId))?.archived) throw new ConvexError("That plan is no longer on offer.");
    if (allowanceUsd !== undefined && allowanceUsd !== null && !(Number.isFinite(allowanceUsd) && allowanceUsd >= 0))
      throw new ConvexError("An allowance is a dollar amount, 0 or more.");
    await ctx.db.patch(found._id, {
      ...(planId !== undefined ? { planId: planId ?? undefined } : {}),
      ...(allowanceUsd !== undefined ? { allowanceUsd: allowanceUsd ?? undefined } : {}),
      ...(label !== undefined ? { label: label?.trim() || undefined } : {}),
      ...(note !== undefined ? { note: note?.trim() || undefined } : {}),
    });
    const who = found.email ?? label?.trim() ?? found.label ?? "Shareable link";
    await record(ctx, userId, "inviteUpdated", who, note?.trim() ? { detail: note.trim() } : {});
  },
});

// A new link for an invite not used yet (open, expired or withdrawn), good for 14 more days; the old link stops working.
// Optionally emails the new link when the invite has an email address.
export const resendInvite = mutation({
  args: { email: v.optional(v.string()), inviteId: v.optional(v.id("invites")), send: v.optional(v.boolean()) },
  handler: async (ctx, { email, inviteId, send }) => {
    const { userId } = await requireOperator(ctx);
    const found = await openInviteOf(ctx, { inviteId, email });
    const token = newInviteToken();
    await ctx.db.patch(found._id, { token, status: "open", expiresAt: Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000 });
    const who = found.email ?? found.label ?? "Shareable link";
    await record(ctx, userId, "inviteResent", who);
    const emailed = !!(send && found.email);
    if (emailed && found.email) await ctx.scheduler.runAfter(0, internal.adminPeople.emailInvite, { email: found.email, token, by: userId });
    return { link: `/invite/${token}`, emailed };
  },
});

// Withdraws an invite not used yet: its link no longer lets anyone sign up.
export const revokeInvite = mutation({
  args: { email: v.optional(v.string()), inviteId: v.optional(v.id("invites")) },
  handler: async (ctx, { email, inviteId }) => {
    const { userId } = await requireOperator(ctx);
    const found = await openInviteOf(ctx, { inviteId, email });
    await ctx.db.patch(found._id, { status: "revoked" });
    await record(ctx, userId, "inviteRevoked", found.email ?? found.label ?? "Shareable link");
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
    const { userId } = await requireOperator(ctx, "admin");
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
    const { userId } = await requireOperator(ctx, "admin");
    if (allowanceUsd !== null && !(Number.isFinite(allowanceUsd) && allowanceUsd >= 0)) throw new ConvexError("An allowance is a dollar amount, 0 or more.");
    const { workspaceId, email } = await personOf(ctx, person);
    await savePlanAllowance(ctx, workspaceId, allowanceUsd);
    await record(ctx, userId, "allowanceSet", email, { userId: person, amountUsd: allowanceUsd });
  },
});

// Updates an active user's account metadata (name, email, or persistent operator note). Admin+.
export const updateUser = mutation({
  args: {
    userId: v.id("users"),
    name: v.optional(v.union(v.string(), v.null())),
    email: v.optional(v.string()),
    operatorNote: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { userId: person, name, email, operatorNote }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const { user, email: beforeEmail } = await personOf(ctx, person);
    const changes: string[] = [];
    const patch: Partial<Doc<"users">> = {};
    if (name !== undefined) {
      const nextName = name?.trim() || undefined;
      if (nextName !== user.name) {
        patch.name = nextName;
        changes.push(`name: ${nextName ?? "(cleared)"}`);
      }
    }
    if (email !== undefined) {
      const nextEmail = normalEmail(email);
      if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(nextEmail)) throw new ConvexError("That doesn’t look like an email address.");
      if (nextEmail !== (user.email ?? "").trim().toLowerCase()) {
        const clash = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", nextEmail)).first();
        if (clash && clash._id !== person) throw new ConvexError(`${nextEmail} is already used by another account.`);
        patch.email = nextEmail;
        changes.push(`email: ${nextEmail}`);
      }
    }
    if (operatorNote !== undefined) {
      const nextNote = operatorNote?.trim() || undefined;
      if (nextNote !== user.operatorNote) {
        patch.operatorNote = nextNote;
        changes.push(nextNote ? "note updated" : "note cleared");
      }
    }
    if (!changes.length) return;
    await ctx.db.patch(person, patch);
    await record(ctx, userId, "userUpdated", patch.email ?? beforeEmail, { userId: person, detail: changes.join(", ") });
  },
});

// Updates only the persistent operator note on an active user (Support+).
export const updateUserNote = mutation({
  args: { userId: v.id("users"), note: v.union(v.string(), v.null()) },
  handler: async (ctx, { userId: person, note }) => {
    const { userId } = await requireOperator(ctx, "support");
    const { email } = await personOf(ctx, person);
    const nextNote = note?.trim() || undefined;
    await ctx.db.patch(person, { operatorNote: nextNote });
    await record(ctx, userId, "userUpdated", email, { userId: person, detail: nextNote ? `note: ${nextNote}` : "note cleared" });
  },
});

// Marks a person's email as verified for support (unblocks free platform AI when GitHub/OAuth didn't return verified).
export const verifyUserEmail = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    const { userId } = await requireOperator(ctx, "support");
    const { user, workspaceId, email } = await personOf(ctx, person);
    if (user.emailVerificationTime !== undefined) return;
    await ctx.db.patch(person, { emailVerificationTime: Date.now() });
    await ctx.runMutation(internal.jobs.resumePaused, { workspaceId });
    await record(ctx, userId, "emailVerified", email, { userId: person });
  },
});

// Ends all active sessions for a person without suspending their account.
export const signOutUser = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    const { userId } = await requireOperator(ctx, "support");
    const { email } = await personOf(ctx, person);
    let count = 0;
    for (const session of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", person)).collect()) {
      for (const token of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", session._id)).collect()) await ctx.db.delete(token._id);
      await ctx.db.delete(session._id);
      count++;
    }
    await record(ctx, userId, "sessionsRevoked", email, { userId: person, detail: `${count} ${count === 1 ? "session" : "sessions"} ended` });
    return { count };
  },
});

// Grants complimentary AI top-up credit (carries over like a paid top-up). Support up to $50; Admin/Owner up to $500.
export const grantCredit = mutation({
  args: { userId: v.id("users"), usd: v.number(), reason: v.optional(v.string()) },
  handler: async (ctx, { userId: person, usd, reason }) => {
    const { userId, role } = await requireOperator(ctx, "support");
    const maxUsd = role === "support" ? 50 : 500;
    if (!Number.isFinite(usd) || usd <= 0 || usd > maxUsd) throw new ConvexError(`Grant between $1 and $${maxUsd} of AI credit.`);
    const rounded = Math.round(usd * 100) / 100;
    const { workspaceId, email } = await personOf(ctx, person);
    const sessionId = `comp:${Date.now()}:${newInviteToken().slice(0, 8)}`;
    await addTopUp(ctx, workspaceId, rounded, sessionId);
    const trimmed = reason?.trim() || undefined;
    await record(ctx, userId, "creditGranted", email, { userId: person, amountUsd: rounded, ...(trimmed ? { detail: trimmed } : {}) });
    return { sessionId, usd: rounded };
  },
});

// Suspends someone: they're signed out everywhere, can't sign in until restored, and their allowance on CareerBot's AI
// is 0 meanwhile, so background work stops spending too. Their workspace is kept as it is. Refuses suspending self or
// any operator.
export const suspend = mutation({
  args: { userId: v.id("users"), reason: v.optional(v.string()) },
  handler: async (ctx, { userId: person, reason }) => {
    const { userId } = await requireOperator(ctx, "admin");
    if (person === userId) throw new ConvexError("You can’t suspend yourself.");
    if (await operatorRow(ctx, person)) throw new ConvexError("Revoke operator access before suspending this account.");
    const { workspaceId, email } = await personOf(ctx, person);
    if (await suspended(ctx, person)) return;
    const plan = await allowanceOf(ctx, workspaceId);
    const trimmedReason = reason?.trim() || undefined;
    await ctx.db.insert("suspensions", {
      userId: person,
      at: Date.now(),
      by: userId,
      allowanceBefore: plan?.override ? plan.allowanceUsd : null,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    });
    if (plan) await savePlanAllowance(ctx, workspaceId, 0);
    // Signed out everywhere: their sessions go, with the refresh tokens that would renew them.
    for (const session of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", person)).collect()) {
      for (const token of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", session._id)).collect()) await ctx.db.delete(token._id);
      await ctx.db.delete(session._id);
    }
    await record(ctx, userId, "suspended", email, { userId: person, ...(trimmedReason ? { detail: trimmedReason } : {}) });
  },
});

// Lets a suspended person sign in again, with the allowance they had.
export const restore = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId: person }) => {
    const { userId } = await requireOperator(ctx, "admin");
    const { workspaceId, email } = await personOf(ctx, person);
    const rows = await ctx.db.query("suspensions").withIndex("by_user", (q) => q.eq("userId", person)).collect();
    if (!rows.length) return;
    for (const r of rows) await ctx.db.delete(r._id);
    if (await allowanceOf(ctx, workspaceId)) await savePlanAllowance(ctx, workspaceId, rows[0].allowanceBefore);
    await record(ctx, userId, "restored", email, { userId: person });
  },
});

// Guarded operator account deletion: owner-only, refuses self or another operator, requires typing the account's email,
// cancels Stripe billing, ends sessions immediately, and deletes the workspace in the background.
export const deletePerson = mutation({
  args: { userId: v.id("users"), confirm: v.string() },
  handler: async (ctx, { userId: person, confirm }) => {
    const { userId } = await requireOperator(ctx, "owner");
    if (person === userId) throw new ConvexError("You can’t delete your own account from People.");
    if (await operatorRow(ctx, person)) throw new ConvexError("Revoke operator access before deleting this account.");
    const { email } = await personOf(ctx, person);
    if (!email || confirm.trim().toLowerCase() !== email.trim().toLowerCase())
      throw new ConvexError(`Type ${email || "their email"} to confirm.`);
    await removePerson(ctx, person);
    await record(ctx, userId, "accountDeleted", email, { userId: person });
  },
});
