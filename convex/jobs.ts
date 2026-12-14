import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, query } from "./_generated/server";
import { mutation } from "./functions";
import { aiHeld, ALLOWANCE_USED_UP, BUDGET_REACHED, type BudgetReached, emailAllowanceUsedUp, isHeldReason, monthStart } from "./budgets";
import { HELD_BY_PLATFORM, platformMonth } from "./plan";
import { clearReworkPending, runExtract, runRework } from "./extract";
import { chat, retryConflicts, spendingFor } from "./metering";
import { isRateWait, JOBS_WAITING, take, waitMs } from "./rateLimits";
import { dayOf, tally } from "./tallies";
import { modelFor } from "./aiSettings";
import { runCompare } from "./compare";
import { runGoals, runLimitRule, runMerge } from "./goals";
import { runCheck } from "./conflicts";
import { lookAgain, runInsights } from "./insights";
import { runFollowups } from "./followups";
import { runResume } from "./resume";
import { clearStylePending, runStyle } from "./styleReferences";
import { finishSample, runTaste } from "./tasteSamples";
import { runRevise } from "./reviseResume";
import { runDirections } from "./directions";
import { runFind } from "./findCompanies";
import { runEnrich } from "./enrich";
import { isAutoCapPause, runRoleFit, runRoles } from "./roles";
import { runDuplicates } from "./duplicates";
import { runProject } from "./projects";
import { queueGather, runSkills } from "./skills";
import { runSameWork } from "./sameWork";
import { runLetter } from "./letters";
import { runAsk } from "./ask";
import { runOutreach } from "./people";
import { runFollowUp } from "./followUpEmails";
import { runDriveSync } from "./drive";
import { runLineCheck } from "./lineCheck";
import { runStoryUpdate } from "./storyUpdate";
import { runLineUpdate } from "./factChanges";
import { UnreadableReply } from "./replyJson";
import { refuseCancelled } from "./cancel";
import { requireWorkspace } from "./workspaces";
import { jobsOfKind } from "./jobQueries";
import { FANOUT_PAGE, NEXT_PAGE_MS } from "./scheduledPages";

// What each kind of job does. Add a kind here and to the schema's `kind` union.
const handlers: Record<Doc<"jobs">["kind"], (ctx: ActionCtx, job: Doc<"jobs">) => Promise<unknown>> = {
  // The test call, with how long the answer took (ms).
  firstCall: async (ctx, job) => {
    const { model, reasoning } = await modelFor(ctx, job.workspaceId, "firstCall");
    const started = Date.now();
    const reply = await chat(ctx, { workspaceId: job.workspaceId, purpose: "first call", model, reasoning, messages: [{ role: "user", content: job.args.prompt }] });
    return { ...reply, ms: Date.now() - started };
  },
  extract: runExtract,
  storyUpdate: runStoryUpdate,
  rework: runRework,
  compare: runCompare,
  goals: runGoals,
  check: runCheck,
  limitRule: runLimitRule,
  insights: runInsights,
  followups: runFollowups,
  resume: (ctx, job) => (job.args?.revise ? runRevise(ctx, job) : runResume(ctx, job)),
  style: runStyle,
  taste: runTaste,
  directions: runDirections,
  discover: runFind,
  enrich: runEnrich,
  roles: runRoles,
  // Score it for …: one role, one direction they chose.
  roleFit: runRoleFit,
  duplicates: runDuplicates,
  project: runProject,
  skills: runSkills,
  sameWork: runSameWork,
  letter: runLetter,
  ask: runAsk,
  outreach: runOutreach,
  followUp: runFollowUp,
  lineCheck: runLineCheck,
  lineUpdate: runLineUpdate,
  // Google Drive: no AI, no cost.
  driveSync: runDriveSync,
  // Merging a direction into another, and its Undo: no AI, no cost.
  merge: runMerge,
  unmerge: runMerge,
};

export const start = mutation({
  args: { prompt: v.string() },
  handler: async (ctx, { prompt }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const jobId = await ctx.db.insert("jobs", {
      workspaceId,
      kind: "firstCall",
      args: { prompt },
      status: "queued",
      origin: "you",
    });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const latest = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const job = await ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").first();
    return job && { status: job.status, result: job.result, error: job.error, pausedFor: job.pausedFor };
  },
});

// The newest test call (Settings, AI, Try it).
export const latestTestCall = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const job = await jobsOfKind(ctx, workspaceId, "firstCall").first();
    return job ? { status: job.status, result: job.result, error: job.error, pausedFor: job.pausedFor } : null;
  },
});

export const get = internalQuery({ args: { jobId: v.id("jobs") }, handler: (ctx, { jobId }) => ctx.db.get(jobId) });

export const setState = internalMutation({
  args: {
    jobId: v.id("jobs"),
    status: v.union(v.literal("running"), v.literal("paused"), v.literal("done"), v.literal("failed")),
    pausedFor: v.optional(v.union(v.literal("openrouter"), v.literal("apollo"))),
    result: v.optional(v.any()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { jobId, ...patch }) => {
    const job = await ctx.db.get(jobId);
    // Cancelled from Activity: how the run itself ended doesn't change that.
    if (job?.status === "cancelled") return;
    if (job?.kind === "taste") {
      if (job.status === "done" || job.status === "failed") return;
      if (patch.status === "done" || patch.status === "failed") {
        if (!(await finishSample(ctx, job, patch.status, patch.result))) return;
        // Only the removable sample keeps the suggestions, never the job history.
        patch.result = undefined;
      }
    }
    // Paused, a run starts over when it resumes and reads the record afresh: a look asked of it meanwhile is that one.
    if ((job?.kind === "insights" || job?.kind === "skills") && patch.status === "paused" && job.args?.again) await ctx.db.patch(jobId, { args: { ...job.args, again: undefined } });
    // Waiting on calls that have all settled since it was refused: it starts again instead (budgets.aiHeld; on
    // CareerBot's key, plan.platformMonth's held).
    const settledSince =
      patch.error === HELD_BY_PLATFORM ? (await platformMonth(ctx, monthStart())).heldUsd === 0 : isHeldReason(patch.error) && !!job && !(await aiHeld(ctx, job.workspaceId));
    if (job && patch.status === "paused" && settledSince) {
      await ctx.db.patch(jobId, { status: "queued" });
      await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
      return;
    }
    // Its end is counted once (jobDone or jobFailed, by kind).
    const ends = !!job && !job.tallied && (patch.status === "done" || patch.status === "failed");
    await ctx.db.patch(jobId, { pausedFor: undefined, error: undefined, ...patch, ...(ends ? { tallied: true } : {}) });
    if (job?.kind === "rework" && (patch.status === "done" || patch.status === "failed")) await clearReworkPending(ctx, job);
    if (job?.kind === "style" && patch.status === "failed") await clearStylePending(ctx, job);
    if (job && (patch.status === "done" || patch.status === "failed")) {
      await lookAgain(ctx, job);
      if (job.kind === "skills" && job.args?.again) {
        await ctx.db.patch(jobId, { args: { ...job.args, again: undefined } });
        await queueGather(ctx, job.workspaceId, "review");
      }
    }
    if (ends && job) await tally(ctx, job.workspaceId, patch.status === "done" ? "jobDone" : "jobFailed", dayOf(Date.now()), 1, job.kind);
    // Paused because AI calls started too fast (rateLimits.ts): it starts again once the minute has turned.
    if (job && patch.status === "paused" && isRateWait(patch.error)) await ctx.scheduler.runAfter(waitMs(), internal.jobs.run, { jobId });
    // Paused for the plan's allowance: the person hears once that month.
    if (job && patch.status === "paused" && patch.error === ALLOWANCE_USED_UP) await emailAllowanceUsedUp(ctx, job.workspaceId);
  },
});

// The pursuit a job's role was started as, for a job that names a role but not its pursuit (a tailored resume).
export const pursuitOf = internalQuery({
  args: { workspaceId: v.id("workspaces"), postingId: v.id("postings") },
  handler: async (ctx, { workspaceId, postingId }) =>
    (await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", postingId)).first())?._id ?? null,
});

export const run = internalAction({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }) => {
    // Claim and read in the same transaction: two wake-ups must not both pay, or run with stale arguments.
    const job: Doc<"jobs"> | false = await retryConflicts(() => ctx.runMutation(internal.jobs.markStarted, { jobId }));
    if (!job) return;
    try {
      // Every paid call the job makes is spent on it, for whoever started it, and for its pursuit when it has one.
      const pursuitId: Id<"pursuits"> | undefined =
        job.args?.pursuitId ?? (job.args?.postingId ? await ctx.runQuery(internal.jobs.pursuitOf, { workspaceId: job.workspaceId, postingId: job.args.postingId }) : null) ?? undefined;
      const result = await handlers[job.kind](spendingFor(ctx, { jobId, origin: job.origin, pursuitId }), job);
      await ctx.runMutation(internal.jobs.setState, { jobId, status: "done", result });
    } catch (e) {
      if (e instanceof ConvexError && (e.data as BudgetReached)?.code === BUDGET_REACHED) {
        const reached = e.data as BudgetReached;
        await ctx.runMutation(internal.jobs.setState, { jobId, status: "paused", pausedFor: reached.service, error: reached.message });
      } else if (job.kind === "taste") {
        // A provider error as well as an unreadable answer could quote the sample.
        await ctx.runMutation(internal.jobs.setState, { jobId, status: "failed", error: "Couldn’t read this writing sample. Check your AI settings and add the sample again." });
      } else {
        // An unreadable reply was still paid for; keep its start so it can be looked at.
        // A malformed style reply can echo the private reference. Never keep it in job history.
        const raw = job.kind !== "style" && e instanceof UnreadableReply ? e.raw.slice(0, 8000) : undefined;
        await ctx.runMutation(internal.jobs.setState, { jobId, status: "failed", error: e instanceof Error ? e.message : String(e), ...(raw ? { result: { raw } } : {}) });
      }
    }
  },
});

// Only a queued job or a minute's wait can start. Other pauses must be explicitly put back on the queue.
export const markStarted = internalMutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }): Promise<Doc<"jobs"> | false> => {
    const job = await ctx.db.get(jobId);
    if (!job || (job.status !== "queued" && !(job.status === "paused" && isRateWait(job.error)))) return false;
    if (!(await take(ctx, job.workspaceId, "jobs"))) {
      await ctx.db.patch(jobId, { status: "paused", pausedFor: undefined, error: JOBS_WAITING });
      await ctx.scheduler.runAfter(waitMs(), internal.jobs.run, { jobId });
      return false;
    }
    await ctx.db.patch(jobId, { status: "running", pausedFor: undefined, error: undefined, startedAt: Date.now(), attempts: (job.attempts ?? 0) + 1 });
    return job;
  },
});

// Activity's Cancel. Work waiting to start or paused for a budget is taken off before it runs again; running work is
// marked, and stops at its next step (cancel.ts): the step under way finishes and is charged, what it finished stays.
// Free, and can't be undone (Try again starts it again).
export const cancel = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const job = await ctx.db.get(jobId);
    if (!job || job.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    if (job.status !== "queued" && job.status !== "running" && job.status !== "paused") return;
    if (job.kind === "taste") {
      await finishSample(ctx, job, "cancelled");
      return;
    }
    await ctx.db.patch(jobId, { status: "cancelled", pausedFor: undefined, error: undefined, tallied: true });
    if (job.kind === "rework") await clearReworkPending(ctx, job);
    if (job.kind === "style") await clearStylePending(ctx, job);
  },
});

// A run can be cut off (a deploy, a crash) and leave its job "running" forever. Convex actions stop after 10 minutes,
// so anything running for 15 is dead: start it again quietly, up to three tries, then fail it with a plain message.
// A private writing sample is discarded on interruption, not sent again. Failed fact rewrites also release their own
// pending suggestion; lost AI reservations settle in metering's daily check.
// Every five minutes (crons.ts), only running work started before the cutoff is read, a page a run, each page
// scheduling the next with the same cutoff.
export const STALE_MS = 15 * 60 * 1000;
const RECOVER_PAGE = 100;
export const recoverStuck = internalMutation({
  args: { cursor: v.optional(v.string()), before: v.optional(v.number()) },
  handler: async (ctx, { cursor, before }) => {
    const now = Date.now();
    const cutoff = before ?? now - STALE_MS;
    // A job from before startedAt was kept has none (it sorts first): its age is from when it was made.
    const page = await ctx.db
      .query("jobs")
      .withIndex("by_status_started", (q) => q.eq("status", "running").lt("startedAt", cutoff))
      .paginate({ cursor: cursor ?? null, numItems: RECOVER_PAGE });
    for (const job of page.page) {
      if ((job.startedAt ?? job._creationTime) >= cutoff) continue;
      if (job.kind === "taste" || (job.attempts ?? 1) >= 3) {
        if (job.kind === "taste" && !(await finishSample(ctx, job, "failed"))) continue;
        const error = job.kind === "taste" ? "Reading stopped. Add the writing sample again." : "This kept getting interrupted. Try again.";
        await ctx.db.patch(job._id, { status: "failed", error, tallied: true });
        if (job.kind === "rework") await clearReworkPending(ctx, job);
        if (job.kind === "style") await clearStylePending(ctx, job);
        if (!job.tallied) await tally(ctx, job.workspaceId, "jobFailed", dayOf(now), 1, job.kind);
        continue;
      }
      await ctx.db.patch(job._id, { status: "queued" });
      await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId: job._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.jobs.recoverStuck, { cursor: page.continueCursor, before: cutoff });
    return page.page.length;
  },
});

// A finished step, kept so a resumed run doesn't do it again. Not for a cancelled job: the step it was on is dropped.
export const checkpoint = internalMutation({
  args: { jobId: v.id("jobs"), step: v.string(), result: v.any() },
  handler: async (ctx, { jobId, step, result }) => {
    await refuseCancelled(ctx, jobId);
    const job = await ctx.db.get(jobId);
    if (!job || (job.done ?? []).some((d) => d.step === step)) return;
    await ctx.db.patch(jobId, { done: [...(job.done ?? []), { step, result }] });
  },
});

// Keep the original arguments and finished steps. Both a budget change and Resume go through the normal spending checks.
async function requeue(ctx: MutationCtx, jobId: Id<"jobs">) {
  await ctx.db.patch(jobId, { status: "queued", pausedFor: undefined, error: undefined });
  await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
}

export const resume = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const job = await ctx.db.get(jobId);
    if (!job || job.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    if (job.status === "paused") {
      if (job.kind === "roles" && isAutoCapPause(job.error)) await ctx.db.patch(jobId, { args: { ...job.args, approved: true } });
      await requeue(ctx, jobId);
    }
  },
});

// Called when a budget is raised (one workspace), and on the 1st of each month for every workspace. A page of paused
// work a run, each page scheduling the next; work paused again meanwhile is behind the cursor and waits for the next call.
export const resumePaused = internalMutation({
  args: { workspaceId: v.optional(v.id("workspaces")), cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }) => {
    const paused = workspaceId
      ? ctx.db.query("jobs").withIndex("by_workspace_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "paused"))
      : ctx.db.query("jobs").withIndex("by_status", (q) => q.eq("status", "paused"));
    const page = await paused.paginate({ cursor: cursor ?? null, numItems: FANOUT_PAGE });
    // The rate limiter has already scheduled its own wake-up; a budget change doesn't shorten that wait.
    // An automatic daily pass paused for unusually high volume requires explicit user Resume.
    for (const job of page.page) if (!isRateWait(job.error) && !isAutoCapPause(job.error)) await requeue(ctx, job._id);
    if (!page.isDone) await ctx.scheduler.runAfter(NEXT_PAGE_MS, internal.jobs.resumePaused, { ...(workspaceId ? { workspaceId } : {}), cursor: page.continueCursor });
    return page.page.length;
  },
});
