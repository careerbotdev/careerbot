import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, query } from "./_generated/server";
import { percentile } from "./adminPeople";
import { monthStart } from "./budgets";
import { JUDGE_BATCH } from "./roles";
import { MODEL_BATCH } from "./roleSort";
import { requireWorkspace } from "./workspaces";

// What AI work has cost them lately, for the estimate beside the button that starts it ("About $0.01"); before their
// own first call of a kind, what that kind of call costs across everyone (stepCosts).

// AI calls read, newest first; enough for the last 20 of each kind however busy.
const READ = 1000;
// Calls averaged per kind.
const LAST = 20;

// What each kind of work has cost them, on average over its last 20 calls, or before their first the median across
// everyone (null when no one has made one yet): a follow-up, an outreach message, a cover letter, an answer about a
// role, a resume tailored to a role, and ranking one role (its share of a sorting call plus its share of a judging
// call). The record's work: reading a story (and a revised one),
// a rewrite of one fact, checking for disagreements, finding duplicates, finding same work, gathering skills, looking
// for insights, and one call reading a repository (a large repository takes a few). Resumes: writing the base resume,
// a direction resume, new lines for Add what's new, and one line written for a resume from a fact (Add a line). Goals: reading the goals narrative, reading one limit's rule from
// its wording, filling in directions' detail, and suggesting directions. Checking a line (or summary) in their own words
// against its facts. Finding companies on the web: one direction's search for companies that fit, and for ones hiring
// now (webDiscovery.ts).
export const costs = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db
      .query("usage")
      .withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter"))
      .order("desc")
      .take(READ);
    const byPurpose = new Map<string, number[]>();
    for (const u of rows) {
      if (!u.ok || u.state === "reserved" || typeof u.costUsd !== "number") continue;
      const seen = byPurpose.get(u.purpose);
      if (!seen) byPurpose.set(u.purpose, [u.costUsd]);
      else if (seen.length < LAST) seen.push(u.costUsd);
    }
    const everyone = new Map((await ctx.db.query("stepCosts").collect()).map((s) => [s.task, s.medianUsd]));
    const average = (purpose: string) => {
      const c = byPurpose.get(purpose);
      return c?.length ? c.reduce((a, b) => a + b, 0) / c.length : (everyone.get(purpose) ?? null);
    };
    const sort = average("role sort");
    const judge = average("role fit");
    return {
      followUp: average("follow-up"),
      outreach: average("outreach"),
      letter: average("cover letter"),
      ask: average("ask about this role"),
      tailor: average("tailored resume"),
      rankPerRole: sort === null && judge === null ? null : (sort ?? 0) / MODEL_BATCH + (judge ?? 0) / JUDGE_BATCH,
      // Score it for …: one judging call of its own, for one role.
      scoreRole: judge,
      read: average("extract"),
      readRevision: average("revision"),
      storyUpdate: average("story update"),
      rewrite: average("rework"),
      disagreements: average("check"),
      duplicates: average("duplicates"),
      sameWork: average("same work"),
      skills: average("skills"),
      insights: average("insights"),
      repository: average("project"),
      resume: average("resume"),
      directionResume: average("direction resume"),
      resumeRevise: average("resume revise"),
      resumeLines: average("resume lines"),
      voiceExample: average("voice example"),
      styleReference: average("style reference"),
      tasteSample: average("taste"),
      styleExample: average("style example"),
      resumeLine: average("resume line"),
      resumeSummaryRewrite: average("resume summary rewrite"),
      resumeBulletRewrite: average("resume line rewrite"),
      goals: average("goals"),
      limitRule: average("limit rule"),
      directionDetail: average("direction detail"),
      suggestDirections: average("suggest directions"),
      lineCheck: average("line check"),
      lineUpdate: average("line update"),
      findRelevant: average("relevant companies"),
      findHiringNow: average("companies hiring now"),
    };
  },
});

// Workspaces read per page when working out what each step costs.
const PAGE = 100;

// Each workspace's average cost of one AI call per step (task) over this month and last, from its spending totals, for
// a page of workspaces (the demo's left out).
export const averagesPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("workspaces").paginate({ cursor, numItems: PAGE });
    const now = new Date();
    const months = [monthStart(), Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)];
    const averages: Record<string, number>[] = [];
    for (const w of page.page) {
      if (w.demo) continue;
      const by: Record<string, { usd: number; calls: number }> = {};
      for (const month of months)
        for (const t of await ctx.db.query("spendTotals").withIndex("by_key", (q) => q.eq("workspaceId", w._id).eq("month", month)).collect()) {
          if (t.service !== "openrouter" || !t.calls) continue;
          const x = (by[t.task] ??= { usd: 0, calls: 0 });
          x.usd += t.usd;
          x.calls += t.calls;
        }
      averages.push(Object.fromEntries(Object.entries(by).map(([task, x]) => [task, x.usd / x.calls])));
    }
    return { averages, cursor: page.isDone ? null : page.continueCursor };
  },
});

// Every night (crons.ts): what one call of each step costs across everyone, the median of each workspace's own average
// (averagesPage), saved as stepCosts for the estimates of someone who hasn't made that call yet.
export const refreshStepCosts = internalAction({
  args: {},
  handler: async (ctx) => {
    const perTask: Record<string, number[]> = {};
    let cursor: string | null = null;
    do {
      const page: { averages: Record<string, number>[]; cursor: string | null } = await ctx.runQuery(internal.estimates.averagesPage, { cursor });
      for (const a of page.averages) for (const [task, usd] of Object.entries(a)) (perTask[task] ??= []).push(usd);
      cursor = page.cursor;
    } while (cursor);
    const steps = Object.entries(perTask).map(([task, costs]) => ({ task, medianUsd: percentile([...costs].sort((a, b) => a - b), 0.5), workspaces: costs.length }));
    await ctx.runMutation(internal.estimates.saveStepCosts, { steps });
  },
});

export const saveStepCosts = internalMutation({
  args: { steps: v.array(v.object({ task: v.string(), medianUsd: v.number(), workspaces: v.number() })) },
  handler: async (ctx, { steps }) => {
    for (const row of await ctx.db.query("stepCosts").collect()) await ctx.db.delete(row._id);
    for (const s of steps) await ctx.db.insert("stepCosts", { ...s, at: Date.now() });
  },
});
