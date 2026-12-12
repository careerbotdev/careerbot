import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { ORDER, purgePage } from "./accountDelete";
import { WORKSPACE_TABLES } from "./workspaceCopy";

// The load test of the scheduled work (scripts/load-test.ts, `pnpm load:test`): many made-up workspaces, each with
// what the crons look at, as rows only. Nothing here calls anything outside the backend: companies have no job board,
// jobs are Drive syncs (no AI, no cost), and a Drive connection's token isn't a sealed secret, so a sync fails before
// Google is asked. Only on a backend on this machine: everywhere else every function here refuses.

const PREFIX = "Load test ";
const SEED_BATCH = 50;
const CLEAR_BATCH = 20;
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

function localOnly() {
  const url = process.env.CONVEX_CLOUD_URL;
  if (!url || !LOCAL_HOSTS.includes(new URL(url).hostname)) throw new Error("The load test runs only on a backend on this machine.");
}

// `count` workspaces, numbered from `from`. Every one has five companies, a paused job and a job cut off 20 minutes
// ago; every second one a Target and a Drive connection; every fifth an AI call cut off two hours ago.
export const seedBatch = internalMutation({
  args: { from: v.number(), count: v.number() },
  handler: async (ctx, { from, count }) => {
    localOnly();
    const now = Date.now();
    for (let i = from; i < from + count; i++) {
      const workspaceId = await ctx.db.insert("workspaces", { name: `${PREFIX}${String(i).padStart(5, "0")}` });
      for (let c = 0; c < 5; c++) {
        const target = c === 0 && i % 2 === 0;
        await ctx.db.insert("companies", { workspaceId, name: `Company ${c}`, found: [{ via: "hand", at: now }], at: now, ...(target ? { rating: { value: "excited" as const, at: now } } : {}) });
      }
      await ctx.db.insert("jobs", { workspaceId, kind: "driveSync", args: {}, status: "paused", pausedFor: "openrouter", origin: "automatic" });
      await ctx.db.insert("jobs", { workspaceId, kind: "driveSync", args: {}, status: "running", startedAt: now - 20 * 60_000, attempts: 1, origin: "automatic" });
      if (i % 2 === 0) await ctx.db.insert("driveConnections", { workspaceId, account: "load-test@example.com", sealedRefresh: "load-test", at: now });
      if (i % 5 === 0) await ctx.db.insert("usage", { workspaceId, service: "openrouter", purpose: "load test", costUsd: 0, ok: false, state: "reserved", at: now - 2 * 60 * 60_000 });
    }
  },
});

export const seed = internalAction({
  args: { count: v.number() },
  handler: async (ctx, { count }) => {
    localOnly();
    for (let from = 0; from < count; from += SEED_BATCH) await ctx.runMutation(internal.loadTest.seedBatch, { from, count: Math.min(SEED_BATCH, count - from) });
    return count;
  },
});

// Delete each fixture atomically, pacing batches so cleanup itself doesn't saturate the local backend.
export const clear = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    localOnly();
    const page = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: CLEAR_BATCH });
    for (const w of page.page) if (w.name.startsWith(PREFIX)) await ctx.scheduler.runAfter(0, internal.loadTest.clearOne, { workspaceId: w._id });
    if (!page.isDone) await ctx.scheduler.runAfter(1000, internal.loadTest.clear, { cursor: page.continueCursor });
  },
});

export const clearOne = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    localOnly();
    for (const table of ORDER) {
      if (!WORKSPACE_TABLES[table].index) continue;
      for (let done = false; !done; ) done = (await purgePage(ctx, table, workspaceId, undefined)).done;
    }
    await ctx.db.delete(workspaceId);
  },
});

// How many seeded workspaces there are, a page at a time.
export const seeded = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    localOnly();
    const page = await ctx.db.query("workspaces").paginate({ cursor, numItems: 1000 });
    return { count: page.page.filter((w) => w.name.startsWith(PREFIX)).length, cursor: page.continueCursor, done: page.isDone };
  },
});

// Scheduled functions made since `since` that haven't finished, a page at a time: the script waits for none.
export const unfinished = internalQuery({
  args: { since: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { since, cursor }) => {
    localOnly();
    const page = await ctx.db.system
      .query("_scheduled_functions")
      .withIndex("by_creation_time", (q) => q.gte("_creationTime", since))
      .paginate({ cursor, numItems: 200 });
    const open = page.page.filter((f) => f.state.kind === "pending" || f.state.kind === "inProgress");
    return { open: open.length, made: page.page.length, cursor: page.continueCursor, done: page.isDone };
  },
});

// What the crons left in the seeded workspaces: their jobs by kind and status, and AI calls still held as cut off.
export const outcome = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    localOnly();
    const page = await ctx.db.query("workspaces").paginate({ cursor, numItems: 200 });
    const jobs: Record<string, number> = {};
    let reserved = 0;
    for (const w of page.page) {
      if (!w.name.startsWith(PREFIX)) continue;
      for (const j of await ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", w._id)).collect()) {
        const key = `${j.kind} ${j.status}`;
        jobs[key] = (jobs[key] ?? 0) + 1;
      }
      reserved += (await ctx.db.query("usage").withIndex("by_workspace_state", (q) => q.eq("workspaceId", w._id).eq("state", "reserved")).collect()).length;
    }
    return { jobs, reserved, cursor: page.continueCursor, done: page.isDone };
  },
});
