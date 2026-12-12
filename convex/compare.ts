import { paginationOptsValidator } from "convex/server";
import { ConvexError, getConvexSize, v } from "convex/values";
import { fitsPage } from "./historyPages";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { type ModelChoice, type Reasoning, reasoningLevel } from "./aiTasks";
import { judgeCall } from "./roles";
import { directionsFor, readPostings, sortWith } from "./roleSort";
import { BUDGET_REACHED } from "./budgets";
import { draftExtract } from "./extract";
import { draftInsights } from "./insights";
import type { ChatReply } from "./metering";
import { backgroundNarratives } from "./recordContext";
import { UnreadableReply } from "./replyJson";
import { draftBaseResume } from "./resume";
import { getInWorkspace, requireWorkspace } from "./workspaces";

// Run the same task with up to four models side by side: reading one story (extract), writing the base resume
// (resume), finding insights across the approved record (insights), sorting roles into the directions (sort, chat or
// decision models) or judging role fit (fit). Sorting and role fit run on the same sample of open roles already ranked,
// and are scored against those roles' verdicts when the comparison started: how many of the strong and some fits
// sorting kept, and how often judging gave the same level. Each run is metered and budgeted like any other AI call; its
// output is kept on the comparison and never enters the record, resumes or roles.

const compareTask = v.union(v.literal("extract"), v.literal("resume"), v.literal("insights"), v.literal("sort"), v.literal("fit"));
type CompareTask = "extract" | "resume" | "insights" | "sort" | "fit";
const MAX_CONTENDERS = 4;
// Roles each sorting or role-fit comparison runs on, drawn at random from ranked open roles with a description.
export const ROLE_SAMPLE = 30;
// Open roles read to draw the sample from.
const SAMPLE_FROM = 400;

// What a task needs before it's worth paying for: roles with verdicts, or a career story to read or write from.
async function subjectOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, task: CompareTask, narrativeId?: Id<"narratives">) {
  if (task === "sort" || task === "fit") {
    const open = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("closedAt", undefined)).take(SAMPLE_FROM);
    const ranked = open.filter((p) => p.fitAt !== undefined && p.hasDescription && p.fit?.length);
    if (ranked.length < 5) throw new ConvexError("Rank some roles first: comparing needs roles that already have verdicts.");
    for (let i = ranked.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ranked[i], ranked[j]] = [ranked[j], ranked[i]];
    }
    return {
      roles: ranked.slice(0, ROLE_SAMPLE).map((p) => ({ id: p._id, title: p.title, fits: (p.fit ?? []).map((f) => ({ directionId: f.directionId, level: f.level })) })),
    };
  }
  if (task === "extract") {
    const n = narrativeId ? await getInWorkspace(ctx, workspaceId, narrativeId) : null;
    if (!n || n.kind === "goals") throw new ConvexError("Choose a story to read.");
    return { narrativeId: n._id, narrativeTitle: n.title, narrativeVersion: n.version };
  }
  if ((task === "resume" || task === "insights") && !(await backgroundNarratives(ctx, workspaceId)).length)
    throw new ConvexError(task === "resume" ? "Write a story first; the resume is written from your stories." : "Write a story first; insights are read from your stories.");
  return {};
}

export const start = mutation({
  args: { task: compareTask, narrativeId: v.optional(v.id("narratives")), contenders: v.array(v.object({ model: v.string(), reasoning: v.optional(reasoningLevel) })) },
  handler: async (ctx, { task, narrativeId, contenders }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const picked = contenders.filter((c) => c.model.trim());
    if (picked.length === 0) throw new ConvexError("Choose at least one model.");
    if (picked.length > MAX_CONTENDERS) throw new ConvexError(`Compare up to ${MAX_CONTENDERS} models at a time.`);
    const subject = await subjectOf(ctx, workspaceId, task, narrativeId);
    const comparison = {
      workspaceId,
      task,
      ...subject,
      measured: false,
      contenders: picked.map((c) => ({ model: c.model.trim(), reasoning: c.reasoning, status: "running" as const })),
      at: Date.now(),
    };
    if (getConvexSize(comparison) > 768 * 1024) throw new ConvexError("These models and roles are too large to compare together.");
    const comparisonId = await ctx.db.insert("comparisons", comparison);
    for (let index = 0; index < picked.length; index++) {
      const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "compare", args: { comparisonId, index }, status: "queued", origin: "you" });
      await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    }
    return comparisonId;
  },
});

export const saveResult = internalMutation({
  args: { comparisonId: v.id("comparisons"), index: v.number(), result: v.any() },
  handler: async (ctx, { comparisonId, index, result }) => {
    const c = await ctx.db.get(comparisonId);
    if (!c) return;
    const { output, ...update } = result;
    // Also move prior inline replies on the next save of an old run. A retry replaces its own slot only.
    const contenders = c.contenders.map((x, i) => i === index ? { ...x, ...update, output: output ?? x.output } : x);
    for (const [slot, contender] of contenders.entries()) {
      if (contender.output === undefined) continue;
      fitsPage(contender.output, "The model’s reply was too large to save. Try a shorter task.");
      const old = await ctx.db.query("comparisonOutputs").withIndex("by_comparison", (q) =>
        q.eq("workspaceId", c.workspaceId).eq("comparisonId", comparisonId).eq("index", slot)).unique();
      if (old) await ctx.db.patch(old._id, { output: contender.output });
      else await ctx.db.insert("comparisonOutputs", { workspaceId: c.workspaceId, comparisonId, index: slot, output: contender.output });
      contender.storedOutput = true;
      delete contender.output;
    }
    await ctx.db.patch(comparisonId, { contenders, measured: contenders.some(counts) });
  },
});

type Run = { output: unknown; costUsd: number; resolvedModel?: string; inputTokens?: number; outputTokens?: number };
const fromReply = (output: unknown, reply: ChatReply): Run => ({ output, costUsd: reply.costUsd, resolvedModel: reply.model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens });

const LEVELS = ["none", "weak", "some", "strong"];
const fits = (level: string) => level === "strong" || level === "some";
const share = (k: number, n: number) => [k, n] as [number, number];

export const rolesInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, ids }) => {
    const roles = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (p?.workspaceId === workspaceId) roles.push({ id: p._id, companyId: p.companyId, title: p.title });
    }
    return { roles, directions: (await directionsFor(ctx, workspaceId)).map((d) => ({ id: String(d.id), name: d.name, ...(d.positioning ? { positioning: d.positioning } : {}), titles: d.titles })) };
  },
});

// One model's run of the comparison's task: its output, what it cost, and the model that answered.
async function draft(ctx: ActionCtx, workspaceId: Id<"workspaces">, c: Doc<"comparisons">, choice: ModelChoice): Promise<Run> {
  if (c.task === "resume") {
    const { doc, reply } = await draftBaseResume(ctx, workspaceId, choice, "compare");
    return fromReply({ doc }, reply);
  }
  if (c.task === "insights") {
    const { insights, reply } = await draftInsights(ctx, workspaceId, choice, "compare");
    return fromReply({ insights }, reply);
  }
  if (c.task === "sort") {
    const key = c.roles ?? [];
    const input = await ctx.runQuery(internal.compare.rolesInput, { workspaceId, ids: key.map((r) => r.id) });
    const postings = await readPostings(ctx, workspaceId, input.roles);
    const sorted = await sortWith(ctx, workspaceId, choice, postings, input.directions);
    if (sorted.failure) throw sorted.failure.e;
    const kept = Object.fromEntries([...sorted.results].map(([id, ds]) => [id, ds]));
    const truth = key.flatMap((r) => r.fits.filter((f) => fits(f.level)).map((f) => ({ id: r.id, directionId: f.directionId, strong: f.level === "strong" })));
    const got = (t: (typeof truth)[number]) => (kept[t.id] ?? []).includes(t.directionId);
    return {
      output: {
        kept,
        method: sorted.method,
        score: {
          strong: share(truth.filter((t) => t.strong && got(t)).length, truth.filter((t) => t.strong).length),
          fit: share(truth.filter(got).length, truth.length),
          passed: share(Object.values(kept).filter((ds) => ds.length).length, key.length),
        },
      },
      costUsd: sorted.costUsd,
    };
  }
  if (c.task === "fit") {
    const key = c.roles ?? [];
    const input = await ctx.runQuery(internal.roles.truthInput, { workspaceId, ids: key.map((r) => r.id) });
    const judged = await judgeCall(ctx, workspaceId, input, "compare", choice);
    const levels = Object.fromEntries(judged.results.map((r) => [r.id, r.fit.map((f) => ({ directionId: f.directionId, level: f.level }))]));
    const pairs = key.flatMap((r) => r.fits.map((f) => ({ was: f.level, now: (levels[r.id] ?? []).find((x) => x.directionId === f.directionId)?.level ?? "none" })));
    return {
      output: {
        levels,
        score: {
          same: share(pairs.filter((p) => p.was === p.now).length, pairs.length),
          near: share(pairs.filter((p) => Math.abs(LEVELS.indexOf(p.was) - LEVELS.indexOf(p.now)) <= 1).length, pairs.length),
          strong: share(pairs.filter((p) => p.was === "strong" && p.now === "strong").length, pairs.filter((p) => p.was === "strong").length),
        },
      },
      costUsd: judged.costUsd,
    };
  }
  if (!c.narrativeId) throw new Error("This comparison has no story to read.");
  const { extracted, reply } = await draftExtract(ctx, { workspaceId, narrativeId: c.narrativeId, fresh: true, choice, purpose: "compare" });
  return fromReply(extracted, reply);
}

export async function runCompare(ctx: ActionCtx, job: Doc<"jobs">) {
  const { comparisonId, index } = job.args as { comparisonId: Id<"comparisons">; index: number };
  const c = await ctx.runQuery(internal.compare.get_, { comparisonId });
  const contender = c?.contenders[index];
  if (!c || !contender) return null;
  await ctx.runMutation(internal.compare.saveResult, { comparisonId, index, result: { status: "running", error: undefined } });
  const started = Date.now();
  try {
    const run = await draft(ctx, job.workspaceId, c, { model: contender.model, reasoning: contender.reasoning as Reasoning | undefined });
    const result = { status: "done", ...run, seconds: Math.round((Date.now() - started) / 100) / 10 };
    await ctx.runMutation(internal.compare.saveResult, { comparisonId, index, result });
    return { costUsd: run.costUsd };
  } catch (e) {
    const paused = e instanceof ConvexError && (e.data as { code?: string })?.code === BUDGET_REACHED;
    const message = paused ? (e as ConvexError<{ message: string }>).data.message : e instanceof Error ? e.message : String(e);
    // Keep the start of an unreadable reply so it can be looked at; the call was still paid for.
    const raw = e instanceof UnreadableReply ? e.raw.slice(0, 4000) : undefined;
    await ctx.runMutation(internal.compare.saveResult, { comparisonId, index, result: { status: paused ? "paused" : "failed", error: message, ...(raw ? { output: { raw } } : {}) } });
    throw e;
  }
}

export const get_ = internalQuery({
  args: { comparisonId: v.id("comparisons") },
  handler: (ctx, { comparisonId }) => ctx.db.get(comparisonId),
});

// Newest first. Bound bytes too, since older comparisons still contain every model's output.
export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("comparisons").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId))
      .order("desc").paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 8), maximumBytesRead: 4 * 1024 * 1024 });
    const page = [];
    for (const c of rows.page) {
      if (c.narrativeId && !(await getInWorkspace(ctx, workspaceId, c.narrativeId))) continue;
      page.push({ id: c._id, task: c.task, narrativeTitle: c.narrativeTitle ?? null, roles: c.roles?.length ?? null, at: c.at, models: c.contenders.map((x) => x.model), running: c.contenders.some((x) => x.status === "running") });
    }
    return { ...rows, page };
  },
});

export const get = query({
  args: { id: v.id("comparisons") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await getInWorkspace(ctx, workspaceId, id);
    if (!c || c.narrativeId && !(await getInWorkspace(ctx, workspaceId, c.narrativeId))) return null;
    const outputs = await ctx.db.query("comparisonOutputs").withIndex("by_comparison", (q) => q.eq("workspaceId", workspaceId).eq("comparisonId", id)).take(MAX_CONTENDERS);
    for (const result of outputs) if (c.contenders[result.index]) c.contenders[result.index].output = result.output;
    if (c.contenders.some((x) => x.storedOutput && x.output === undefined)) throw new ConvexError("Couldn’t load all the replies.");
    return { id: c._id, task: c.task, narrativeTitle: c.narrativeTitle ?? null, narrativeVersion: c.narrativeVersion ?? null, roles: c.roles?.length ?? null, at: c.at, contenders: c.contenders };
  },
});

// Calls averaged for an estimate.
const LAST = 20;
// The usage purpose of each task's own runs.
const PURPOSE: Record<CompareTask, string> = { extract: "extract", resume: "resume", insights: "insights", sort: "role sort", fit: "role fit" };

// About how many tokens one model reads and writes for a task, for the estimate before comparing (priced per model on
// the screen): from the last comparison of the same task (for a read, of the same story as it is now), else the
// workspace's own recent runs of that task. Null before either.
export const estimate = query({
  args: { task: compareTask, narrativeId: v.optional(v.id("narratives")) },
  handler: async (ctx, { task, narrativeId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    // Sorting and role fit run on a sample of roles in several calls: no single run to price ahead.
    if (task === "sort" || task === "fit") return null;
    const n = task === "extract" && narrativeId ? await getInWorkspace(ctx, workspaceId, narrativeId) : null;
    if (task === "extract" && !n) return null;
    const past = (measured?: boolean) => ctx.db.query("comparisons").withIndex("by_task", (q) => q.eq("workspaceId", workspaceId).eq("task", task)
      .eq("narrativeId", n?._id).eq("narrativeVersion", n?.version).eq("measured", measured)).order("desc");
    const same = await past(true).first() ?? (await past().take(8)).find((c) => c.contenders.some(counts));
    const calls = same
      ? same.contenders.filter(counts)
      : (await ctx.db.query("usage").withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter")).order("desc").take(1000))
          .filter((u) => u.purpose === PURPOSE[task] && u.ok && counts(u))
          .slice(0, LAST);
    if (!calls.length) return null;
    const mean = (pick: (x: { inputTokens?: number; outputTokens?: number }) => number | undefined) => Math.round(calls.reduce((sum, x) => sum + (pick(x) ?? 0), 0) / calls.length);
    return { inputTokens: mean((x) => x.inputTokens), outputTokens: mean((x) => x.outputTokens) };
  },
});

const counts = (x: { inputTokens?: number; outputTokens?: number; status?: string }) => (x.status === undefined || x.status === "done") && typeof x.inputTokens === "number" && typeof x.outputTokens === "number";
