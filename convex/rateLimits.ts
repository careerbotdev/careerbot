import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

// How fast a workspace may start work, against abuse: AI calls a minute (counted where budgets.reserve holds a call's
// cost) and jobs started a minute (jobs.run). Each is a count per workspace for the current minute in one row
// (rateLimits); the limits are far above what anyone's own work reaches (a roles pass's 32 workers at full speed make a
// few hundred calls a minute), so only runaway or scripted use meets them. Work over a limit isn't lost: a job pauses
// with why (AI_WAITING, JOBS_WAITING) and starts again once the minute has turned (jobs.ts), and a roles pass's workers
// wait and try again.

export const LIMITS = { ai: 1500, jobs: 120 } as const;
export type RateKind = keyof typeof LIMITS;
const WINDOW_MS = 60_000;
export const rateWindow = (at: number) => at - (at % WINDOW_MS);

// Why work over a limit waits.
export const AI_WAITING = "A lot of AI work started at once, so this waits a minute and carries on.";
export const JOBS_WAITING = "A lot of work started at once, so this waits a minute and starts.";
export const isRateWait = (message: string | undefined) => message === AI_WAITING || message === JOBS_WAITING;

// Takes n from the workspace's limit for this minute, or false (taking nothing) when that would pass it. The last
// minute's row goes when this minute's starts, so a workspace has one row per kind.
export async function take(ctx: MutationCtx, workspaceId: Id<"workspaces">, kind: RateKind, n = 1) {
  const window = rateWindow(Date.now());
  const rows = await ctx.db.query("rateLimits").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", kind)).collect();
  const row = rows.find((r) => r.window === window);
  if ((row?.n ?? 0) + n > LIMITS[kind]) return false;
  for (const r of rows) if (r !== row) await ctx.db.delete(r._id);
  if (row) await ctx.db.patch(row._id, { n: row.n + n });
  else await ctx.db.insert("rateLimits", { workspaceId, kind, window, n });
  return true;
}

// How long work over a limit waits: until the next minute, and a few seconds more at random, so work that waited
// together doesn't all start in the same moment again.
export const waitMs = () => WINDOW_MS - (Date.now() % WINDOW_MS) + Math.floor(Math.random() * 15_000);
