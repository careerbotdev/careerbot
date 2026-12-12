import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { selfHosted } from "./allowlist";
import { monthStart } from "./budgets";

// One summary and one step/model per call. Nothing hot across workspaces. Calls in the same workspace use
// different shards, as in spendTotals. Never round a call: margin rounds the workspace's whole month once.
const SHARDS = 8;
const zero = { usd: 0, platformUsd: 0, settledUsd: 0, calls: 0, paidCents: 0, feeCents: 0 };
type Key = Pick<Doc<"adminTotals">, "workspaceId" | "month" | "task" | "model" | "shard">;
async function add(ctx: MutationCtx, key: Key, change: Partial<typeof zero>) {
  const total = await ctx.db.query("adminTotals").withIndex("by_workspace", (q) =>
    q.eq("workspaceId", key.workspaceId).eq("month", key.month).eq("task", key.task).eq("model", key.model).eq("shard", key.shard),
  ).unique();
  if (!total) return ctx.db.insert("adminTotals", { ...key, ...zero, ...change });
  for (const field of Object.keys(change) as (keyof typeof zero)[]) change[field] = total[field] + change[field]!;
  await ctx.db.patch(total._id, change);
}

export const taskOf = (purpose: string) => purpose.split(":", 1)[0].trim();

// Tally on settlement, including known amounts on indeterminate calls. Resolution adds only the difference to
// money and no new call, even if the first amount was zero. Only then does the whole settled amount count in
// cost percentiles. A backfill before or after either write gives the same result.
export async function recordUsage(ctx: MutationCtx, row: Doc<"usage">) {
  if (row.state === "reserved" || row.service !== "openrouter" || selfHosted()) return;
  const cost = row.costUsd ?? 0;
  const settled = row.state === "settled" || row.state === undefined;
  const calls = row.adminUsd === undefined ? 1 : 0;
  const usd = cost - (row.adminUsd ?? 0);
  const settledUsd = settled ? (calls || row.adminPending ? cost : usd) : 0;
  if (!calls && !usd && !!row.adminPending === (row.state === "indeterminate")) return;
  const key = { workspaceId: row.workspaceId, month: monthStart(row.at), shard: Math.floor(Math.random() * SHARDS) };
  if (calls || usd || settledUsd) {
    const platformUsd = row.platform ? usd : 0;
    await add(ctx, key, { usd, platformUsd, calls, settledUsd });
    await add(ctx, { ...key, task: taskOf(row.purpose), model: row.model ?? "" }, { usd, platformUsd, calls, settledUsd });
  }
  await ctx.db.patch(row._id, { adminUsd: cost, adminPending: row.state === "indeterminate" ? true : undefined });
}

export function recordCharge(ctx: MutationCtx, row: Pick<Doc<"charges">, "workspaceId" | "at" | "cents" | "feeCents">) {
  return add(ctx, { workspaceId: row.workspaceId, month: monthStart(row.at), shard: 0 }, { paidCents: row.cents, feeCents: row.feeCents });
}

const states = [undefined, "settled", "indeterminate", "unresolved"] as const;
const missingUsage = (ctx: QueryCtx, id: Id<"workspaces">, state: typeof states[number], from: number, to: number) =>
  ctx.db.query("usage").withIndex("by_admin", (q) => q.eq("workspaceId", id).eq("service", "openrouter").eq("state", state).eq("adminUsd", undefined).gte("at", from).lt("at", to));
const missingCharges = (ctx: QueryCtx, id: Id<"workspaces">, from: number, to: number) =>
  ctx.db.query("charges").withIndex("by_admin", (q) => q.eq("workspaceId", id).eq("counted", undefined).gte("at", from).lt("at", to));

// Until the uncounted index is empty, do not report a partial month as a total. No deployment-wide flag:
// a new workspace is ready immediately, and an interrupted migration is always safe to resume.
export async function money(ctx: QueryCtx, workspaceId: Id<"workspaces">, month: number) {
  const next = monthStart(month + 32 * 86_400_000);
  if (await missingCharges(ctx, workspaceId, month, next).first()) return null;
  for (const state of states) if (await missingUsage(ctx, workspaceId, state, month, next).first()) return null;
  const rows = await ctx.db.query("adminTotals").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("month", month).eq("task", undefined)).take(SHARDS);
  let paidCents = 0, feeCents = 0, platformUsd = 0, spentUsd = 0, calls = 0;
  for (const r of rows) {
    paidCents += r.paidCents;
    feeCents += r.feeCents;
    platformUsd += r.platformUsd;
    spentUsd += r.usd;
    calls += r.calls;
  }
  const aiCents = Math.round(platformUsd * 100);
  return { spentUsd, platformUsd, calls, margin: { paidCents, aiCents, feeCents, marginCents: paidCents - aiCents - feeCents } };
}

// npx convex run adminTotals:backfill. Each page drains uncounted rows in the same transaction as their
// totals. No cursor over a changing index and no second count when a live settlement gets there first.
const PAGE = 100;
export const backfillOne = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    if (selfHosted()) return;
    const workspace = await ctx.db.get(workspaceId);
    if (!workspace || workspace.demo) return;
    const charges = await missingCharges(ctx, workspaceId, 0, Number.MAX_SAFE_INTEGER).take(PAGE);
    for (const row of charges) {
      await recordCharge(ctx, row);
      await ctx.db.patch(row._id, { counted: true });
    }
    let left = PAGE - charges.length;
    for (const state of states) {
      if (!left) break;
      const rows = await missingUsage(ctx, workspaceId, state, 0, Number.MAX_SAFE_INTEGER).take(left);
      for (const row of rows) await recordUsage(ctx, row);
      left -= rows.length;
    }
    if (!left) await ctx.scheduler.runAfter(0, internal.adminTotals.backfillOne, { workspaceId });
  },
});

export const backfill = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    if (selfHosted()) return;
    const page = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: PAGE });
    for (const w of page.page) if (!w.demo) await ctx.scheduler.runAfter(0, internal.adminTotals.backfillOne, { workspaceId: w._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.adminTotals.backfill, { cursor: page.continueCursor });
  },
});
