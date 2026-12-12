import type { FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, query } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import type { ModelChoice } from "./aiTasks";
import { type ChatReply, chatJson } from "./metering";
import { replyOf, string, strings } from "./replyJson";
import { approvedRecord, backgroundNarratives, CITE_STORIES, citedIn, counted, itemsOf, sourceCheck, STORY_QUOTES } from "./recordContext";
import { factsOn } from "./factsSwitch";
import { storyName } from "./resumeDoc";
import type { ItemOf } from "./itemShapes";
import { INSIGHT_STYLE, PLAIN_LANGUAGE } from "./writingGuides";
import type { FreshLookOpen } from "./freshLook";
import { queueGather } from "./skills";
import { refuseCancelled } from "./cancel";
import { requireWorkspace } from "./workspaces";
import { jobsOfKind } from "./jobQueries";

// Reads across the whole approved record like a career editor and proposes insights: things true of the person across
// roles and projects that they may never have put into words. Every insight cites the approved facts it rests on, a
// role's or a project's alike. Runs when they finish reviewing a narrative or a project and on request; queues only new
// ones; never brings back one they rejected.

const SYSTEM = `You are a great career editor reading someone's whole career record at once. Connect dots across roles, companies and their own projects, and propose insights: things that are true of them across their career that they may never have put into words, and that belong on a resume. For example, leading CRM rollouts at three different companies makes them someone who runs CRM implementations across very different businesses; rebuilding onboarding at two companies and cutting churn both times is a retention story, not a support story; building a scheduling product on their own after running scheduling for a clinic network shows they can take a problem from operations to a shipped product.

${INSIGHT_STYLE}
${PLAIN_LANGUAGE}

Rules:
- Evidence is the approved facts only. Each insight lists "factIds": the ids of the approved facts it rests on, usually from more than one role or project. A project's facts (their own repositories, each fact carrying its projectKey) are evidence exactly like a role's: what they built on their own counts as much as what they did in a job, and a pattern across work and projects is often the strongest one. The narratives are background for understanding them; never claim anything the approved facts don't support.
- Ownership follows the facts: full strength for what they did, nothing credited to them that the facts give to a product, team or company.
- Propose only what's new: nothing already approved or awaiting review, and nothing they rejected, in any wording. Learn from the reasons they gave.
- Fewer, stronger insights beat many thin ones. An insight that merely restates one fact isn't one.
- Write each "text" to them in the second person ("You run CRM rollouts…"): the claim in a sentence, plus at most one sentence with its strongest evidence. The facts it cites are shown alongside it, so don't retell them.

Reply with JSON only: {"insights":[{"text": "...", "factIds": ["..."]}]}.`;

// With facts off (factsSwitch), the stories are the evidence and an insight cites their words.
const SYSTEM_STORIES = `You are a great career editor reading someone's whole career at once: their own stories of their work, and the roles and projects they approved. Connect dots across roles, companies and their own projects, and propose insights: things that are true of them across their career that they may never have put into words, and that belong on a resume. For example, leading CRM rollouts at three different companies makes them someone who runs CRM implementations across very different businesses; rebuilding onboarding at two companies and cutting churn both times is a retention story, not a support story; building a scheduling product on their own after running scheduling for a clinic network shows they can take a problem from operations to a shipped product.

${INSIGHT_STYLE}
${PLAIN_LANGUAGE}

Rules:
- ${CITE_STORIES} An insight usually rests on passages from more than one story. What they built on their own counts as much as what they did in a job.
- Ownership follows the stories: full strength for what they did, nothing credited to them that the stories give to a product, team or company.
- Propose only what's new: nothing already approved or awaiting review, and nothing they rejected, in any wording. Learn from the reasons they gave.
- Fewer, stronger insights beat many thin ones. An insight that merely retells one passage isn't one.
- Write each "text" to them in the second person ("You run CRM rollouts…"): the claim in a sentence, plus at most one sentence with its strongest evidence. The passages it cites are shown alongside it, so don't retell them.

Reply with JSON only: {"insights":[{"text": "...", "quotes": [{"story": "...", "quote": "..."}]}]}.`;

type Out = { insights?: { text?: string; factIds?: string[]; quotes?: unknown }[] };
export const INSIGHTS_SCHEMA = replyOf("insights", "insights", { text: string, factIds: strings });
export const INSIGHTS_STORIES_SCHEMA = replyOf("insights", "insights", { text: string, quotes: STORY_QUOTES });

// One at a time. A run waiting to start (or paused, which reads the record again when it resumes) will see everything
// approved so far, so it's the one. A run already reading may have missed what a review just approved: it's marked to
// look again once it ends (`again`), so nothing approved meanwhile goes unread. Asking again while one reads is that
// run. Returns the run that will look.
async function queue(ctx: MutationCtx, workspaceId: Id<"workspaces">, why: "request" | "review") {
  const active = await jobsOfKind(ctx, workspaceId, "insights").filter((q) => q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused"))).first();
  if (active?.status === "running") {
    if (why === "review" && !active.args?.again) await ctx.db.patch(active._id, { args: { ...active.args, again: true } });
    return active._id;
  }
  if (active) return active._id;
  return insertRun(ctx, workspaceId, why);
}

// When a run ends (jobs.setState, in the same write as its end, so a look asked for up to that moment isn't lost):
// asked to look again while it was reading, the next run starts, once.
export async function lookAgain(ctx: MutationCtx, job: Doc<"jobs">) {
  if (job.kind !== "insights" || !job.args?.again) return;
  await ctx.db.patch(job._id, { args: { ...job.args, again: undefined } });
  await insertRun(ctx, job.workspaceId, "review");
}

async function insertRun(ctx: MutationCtx, workspaceId: Id<"workspaces">, why: "request" | "review") {
  const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "insights", args: { why }, status: "queued", origin: why === "request" ? "you" : "automatic" });
  await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
  return jobId;
}

export const start = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return queue(ctx, workspaceId, "request");
  },
});

// Called after a review action: once a narrative or a project has nothing left to review, take a fresh look (quietly, in
// the background): gather the skills, tools and certifications the record now shows, and look for insights. Approving a
// project counts too, since its facts only count once it's approved; a project's fact counts only then, so finishing its
// facts takes a look once the project is approved. Approving a role gathers again (its skills and tools count only once
// it's approved), once its narrative has no facts left to review. `was`: its status before. Only a decision on something
// waiting counts: changing an approved item (an edit, a rewrite, a rejection) or deciding it the same way again doesn't
// (Gather and looking for insights on request still do). freshLook.ts says the same to the screens, before the click.
// With facts off, nothing waits on facts: approving a role or a project takes the whole fresh look.
export async function afterReview(ctx: MutationCtx, item: Doc<"items">, was: Doc<"items">["status"]) {
  if (was === "approved" || was === item.status) return;
  const role = item.kind === "role" && item.status === "approved";
  if (!factsOn()) {
    if (role || (item.kind === "project" && item.status === "approved")) await freshLookNow(ctx, item.workspaceId);
    return;
  }
  if (item.kind !== "fact" && !role && !(item.kind === "project" && item.status === "approved")) return;
  const narrativeId = item.kind === "fact" || role ? item.sources[0]?.narrativeId : undefined;
  const projectKey = item.projectKey;
  if (!narrativeId && !projectKey) return;
  if (!narrativeId && item.kind === "fact" && !(await itemsOf(ctx, item.workspaceId, "project", "approved")).some((p) => p.projectKey === projectKey)) return;
  const open = (await itemsOf(ctx, item.workspaceId, "fact", "proposed")).some((f) => (narrativeId ? f.sources[0]?.narrativeId === narrativeId : f.projectKey === projectKey));
  if (open) return;
  if (role) return void (await queueGather(ctx, item.workspaceId, "review"));
  const approved = await counted(ctx, item.workspaceId, "fact");
  if (!approved.length) return;
  await queueGather(ctx, item.workspaceId, "review");
  if (approved.length < 2) return;
  await queue(ctx, item.workspaceId, "review");
}

// With facts off, a finished story read takes a fresh look too: the story itself is now part of what they read.
export async function afterRead(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  if (!factsOn()) await freshLookNow(ctx, workspaceId);
}

async function freshLookNow(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  await queueGather(ctx, workspaceId, "review");
  await queue(ctx, workspaceId, "review");
}

// What freshLook.ts reads to tell whether a decision starts a fresh look: the facts waiting per story and per project,
// which projects are approved, and how many approved facts count.
export const freshLookOpen = query({
  args: {},
  handler: async (ctx): Promise<FreshLookOpen> => {
    const { workspaceId } = await requireWorkspace(ctx);
    const open: FreshLookOpen = { stories: {}, projects: {}, approvedFacts: (await counted(ctx, workspaceId, "fact")).length };
    for (const p of await itemsOf(ctx, workspaceId, "project", "approved")) if (p.projectKey) open.projects[p.projectKey] = { open: 0, approved: true };
    for (const f of await itemsOf(ctx, workspaceId, "fact", "proposed")) {
      const story = f.sources[0]?.narrativeId;
      if (story) open.stories[story] = (open.stories[story] ?? 0) + 1;
      else if (f.projectKey) (open.projects[f.projectKey] ??= { open: 0, approved: false }).open++;
    }
    return open;
  },
});

export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const record = await approvedRecord(ctx, workspaceId);
    const background = await backgroundNarratives(ctx, workspaceId);
    const pending = (await itemsOf(ctx, workspaceId, "insight", "proposed")).map((i) => i.data.text);
    const rejected = (await itemsOf(ctx, workspaceId, "insight", "rejected")).map((i) => ({ text: i.data.text, because: i.data.rejectedBecause ?? null }));
    // With facts off, the stories are the evidence instead: no fact goes in.
    const facts = factsOn();
    return { record: facts ? record : { ...record, facts: [] }, background, pending, rejected, facts };
  },
});

const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");

export const save = internalMutation({
  args: { workspaceId: v.id("workspaces"), runId: v.id("jobs"), out: v.any() },
  handler: async (ctx, { workspaceId, runId, out }) => {
    await refuseCancelled(ctx, runId);
    // A retried run (after an interruption) that already saved its results saves nothing twice.
    if (await ctx.db.query("items").withIndex("by_run", (q) => q.eq("runId", runId)).first()) return { alreadySaved: true } as never;
    const facts = factsOn();
    const approvedFacts = new Map((facts ? await counted(ctx, workspaceId, "fact") : []).map((f) => [String(f._id), f]));
    const stories = facts ? [] : await backgroundNarratives(ctx, workspaceId);
    const seen = new Set<string>();
    for (const status of ["proposed", "approved", "rejected"] as const) for (const i of await itemsOf(ctx, workspaceId, "insight", status)) seen.add(norm(i.data.text ?? ""));
    let added = 0;
    for (const raw of (out as Out).insights ?? []) {
      const text = typeof raw?.text === "string" ? raw.text.trim() : "";
      if (!text || seen.has(norm(text))) continue;
      // Evidence must be facts they approved, or with facts off words of their stories; an insight with none is dropped.
      const factIds = [...new Set((raw.factIds ?? []).map(String))].filter((id) => approvedFacts.has(id));
      const sources = facts ? factIds.flatMap((id) => approvedFacts.get(id)!.sources.slice(0, 1)) : citedIn(stories, raw.quotes);
      if (!(facts ? factIds : sources).length) continue;
      seen.add(norm(text));
      await ctx.db.insert("items", { workspaceId, kind: "insight", status: "proposed", data: { text, factIds }, sources, runId, at: Date.now() });
      added++;
    }
    return { insights: added };
  },
});

export async function runInsights(ctx: ActionCtx, job: Doc<"jobs">) {
  const inputs: InsightInputs = await ctx.runQuery(internal.insights.inputs, { workspaceId: job.workspaceId });
  if (!enough(inputs)) return { insights: 0 };
  const choice = await modelFor(ctx, job.workspaceId, "insights");
  const { out, reply } = await askForInsights(ctx, job.workspaceId, inputs, choice);
  const saved = await ctx.runMutation(internal.insights.save, { workspaceId: job.workspaceId, runId: job._id, out });
  return { ...saved, costUsd: reply.costUsd, model: reply.model };
}

type InsightInputs = FunctionReturnType<typeof internal.insights.inputs>;
// Something to connect: two approved facts, or with facts off approved roles or stories to read.
const enough = (i: InsightInputs) => (i.facts ? i.record.facts.length >= 2 : i.record.roles.length > 0 || i.background.length > 0);
// Insights as one model proposed them, each with the words it rests on: of the approved facts, or of the stories.
export type InsightsDraft = { insights: { text: string; facts: string[] }[]; reply: ChatReply };

// Insights as one model finds them, saved nowhere: a comparison (compare.ts) shows them beside other models'. As when
// saving, an insight resting on nothing is dropped.
export async function draftInsights(ctx: ActionCtx, workspaceId: Id<"workspaces">, choice: ModelChoice, purpose: string): Promise<InsightsDraft> {
  const inputs: InsightInputs = await ctx.runQuery(internal.insights.inputs, { workspaceId });
  if (!enough(inputs)) throw new Error(inputs.facts ? "Approve at least two facts first; insights connect facts across your record." : "Write a story first; insights connect what your stories tell.");
  const { out, reply } = await askForInsights(ctx, workspaceId, inputs, choice, purpose);
  const facts = new Map(inputs.record.facts.map((f) => [String(f.id), f.text]));
  const insights = (out.insights ?? []).flatMap((raw) => {
    const text = typeof raw?.text === "string" ? raw.text.trim() : "";
    const cited = inputs.facts
      ? [...new Set((raw?.factIds ?? []).map(String))].flatMap((id) => facts.get(id) ?? [])
      : citedIn(inputs.background, raw?.quotes).flatMap((s) => s.quotes);
    return text && cited.length ? [{ text, facts: cited }] : [];
  });
  return { insights, reply };
}

// One call reading the whole approved record for insights. Saves nothing.
async function askForInsights(ctx: ActionCtx, workspaceId: Id<"workspaces">, { record, background, pending, rejected, facts }: InsightInputs, choice: ModelChoice, purpose = "insights"): Promise<{ out: Out; reply: ChatReply }> {
  const shared = `Their directions (what they want next, for which insights matter most):\n${JSON.stringify(record.directions)}\n\nInsights already approved (don't repeat):\n${JSON.stringify(record.insights.map((i) => i.text))}\n\nInsights awaiting their review (don't repeat):\n${JSON.stringify(pending)}\n\nInsights they rejected, and why (never propose again, in any wording):\n${JSON.stringify(rejected)}`;
  const reply = await chatJson<Out>(ctx, {
    workspaceId,
    purpose,
    model: choice.model,
    reasoning: choice.reasoning,
    schema: facts ? INSIGHTS_SCHEMA : INSIGHTS_STORIES_SCHEMA,
    messages: [
      { role: "system", content: facts ? SYSTEM : SYSTEM_STORIES },
      {
        role: "user",
        content: facts
          ? `Approved record (the evidence; cite facts by id; a fact with a projectKey belongs to that project):\n${JSON.stringify({ roles: record.roles, projects: record.projects, facts: record.facts, context: record.context })}\n\n${shared}\n\nTheir narratives, as background only (for understanding; claims must rest on approved facts):\n${JSON.stringify(background)}`
          : `Their stories (the evidence; cite their words):\n${JSON.stringify(background)}\n\nTheir approved roles and projects:\n${JSON.stringify({ roles: record.roles, projects: record.projects, context: record.context })}\n\n${shared}`,
      },
    ],
  });
  return { out: reply.out, reply };
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const facts = new Map<string, ItemOf<"fact">>();
    for (const status of ["approved", "proposed", "rejected"] as const) for (const f of await itemsOf(ctx, workspaceId, "fact", status)) facts.set(String(f._id), f);
    const roles = new Map((await itemsOf(ctx, workspaceId, "role", "approved")).map((r) => [r.roleKey, r]));
    const projects = new Map<string | undefined, string>();
    for (const status of ["approved", "proposed", "rejected"] as const) for (const p of await itemsOf(ctx, workspaceId, "project", status)) projects.set(p.projectKey, p.data.name);
    const stands = await sourceCheck(ctx, workspaceId);
    const rows = [];
    for (const status of ["proposed", "approved", "rejected"] as const) rows.push(...(await itemsOf(ctx, workspaceId, "insight", status)));
    const last = await jobsOfKind(ctx, workspaceId, "insights").first();
    // The resumes an insight is in: the current version of the base resume and of each direction's (newest first
    // within each), when it was written from the insight.
    const current = new Map<string, Doc<"resumes">>();
    for await (const r of ctx.db.query("resumes").withIndex("by_direction", (q) => q.eq("workspaceId", workspaceId)).order("desc")) {
      const key = String(r.directionId ?? "base");
      if (r.posting === undefined && !r.toReview && !r.discarded && !current.has(key)) current.set(key, r);
    }
    const resumes = await Promise.all(
      [...current.values()].map(async (r) => ({
        resume: r.directionId ?? ("base" as const),
        name: r.directionId ? ((await ctx.db.get(r.directionId))?.data as { name?: string } | undefined)?.name ?? null : null,
        at: r.at,
        insights: new Set((r.writtenFrom?.insights ?? []).map((e) => String(e.id))),
      })),
    );
    // The words of their stories an insight rests on, each with the story's name and version and when that version
    // was written (BuiltOn's quote sources).
    const narratives = new Map((await ctx.db.query("narratives").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).map((n) => [String(n._id), n]));
    const quotesOf = async (i: Doc<"items">) =>
      (
        await Promise.all(
          i.sources.map(async (s) => {
            const story = narratives.get(String(s.narrativeId));
            if (!story) return [];
            const version = await ctx.db.query("narrativeVersions").withIndex("by_narrative", (q) => q.eq("narrativeId", s.narrativeId).eq("version", s.version)).unique();
            return s.quotes.map((text) => ({ narrativeId: s.narrativeId, text, story: storyName(story), from: storyName(story, s.version), at: version?.at ?? story.updatedAt }));
          }),
        )
      ).flat();
    const on = factsOn();
    return {
      last: last ? { status: last.status, error: last.error, added: last.result?.insights ?? null } : null,
      insights: await Promise.all(rows
        .sort((a, b) => b._creationTime - a._creationTime)
        .map(async (i) => ({
          id: i._id,
          status: i.status,
          data: i.data,
          // The facts it rests on; none while facts are off (its quotes show instead).
          basedOn: (on ? (i.data.factIds ?? []) as string[] : []).map((id) => {
            const f = facts.get(id);
            const r = f?.roleKey ? roles.get(f.roleKey) : undefined;
            const project = f?.projectKey ? projects.get(f.projectKey) : undefined;
            return {
              id,
              text: f?.data.text ?? "(fact removed)",
              counts: !!f && f.status === "approved" && stands(f),
              project,
              role: project ? undefined : r ? [r.data.title, r.data.employer].filter(Boolean).join(", ") : f?.roleKey,
              // Where the fact lives, to link to it: its role's key, or its project's.
              roleKey: f?.roleKey ?? null,
              projectKey: f?.projectKey ?? null,
            };
          }),
          quotes: await quotesOf(i),
          usedIn: resumes.filter((r) => r.insights.has(String(i._id))).map(({ resume, name, at }) => ({ resume, name, at })),
        }))),
    };
  },
});
