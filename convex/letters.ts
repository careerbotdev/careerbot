import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, query } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { chatJson } from "./metering";
import { boolean, listOf, string, strictObject } from "./replyJson";
import { change, letterOf, own } from "./pursuits";
import { claimSources, requireCurrent, STORY_QUOTES } from "./recordContext";
import { storiesOf, storiesText, TELL_FIRST } from "./resume";
import { guidanceOf, letterStyle, PLAIN_LANGUAGE, STORIES, voiceLevel } from "./writingGuides";
import { storySource } from "./resumeDoc";
import { requireWorkspace } from "./workspaces";
import { jobsOfKind, pendingJobsOfKind } from "./jobQueries";

// Cover letters for a pursuit, written from their stories, the approved record, the role and the resume tailored to it.
// Every version is kept; the newest is the one in use, and the one sent is kept on the pursuit when it leaves
// Preparing. Each paragraph quotes the passages of their stories it rests on.

// Written in the record's voice (writingGuides.letterStyle).
const SYSTEM = (style: string) => `You write a cover letter for one job, for the person applying. You get their stories and approved career record (the only source of claims about them), the resume they are sending with it, and the job posting.

Write a short letter that makes one clear case: why this person, for this role, at this company. Open with what they would bring, not with who they are or where they saw the posting. Pick the two or three things they told that matter most to this posting and show them with the specifics and numbers they gave. Close with a plain line about talking further. Use the posting's own words where they are true to what they told. Never add a claim, number, tool, title or employer they didn't tell, and never stretch what they did to meet a requirement; handle a gap by leaving it out. Sound like them on a good day, in the first person.

${STORIES}
Set framing true only for greetings, closings or company-only paragraphs without claims about the applicant. Only these may have no quotes. Sign off with their name when it's given.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"paragraphs": [{"text": "...", "framing": false, "quotes": [{"story": "...", "quote": "..."}]}]}.`;

// Write a new version, steered by what they asked it to change (`note`). Refused once the pursuit was sent, while one
// is being written, with no open role, and before a resume is tailored to its role.
export const write = mutation({
  args: { pursuitId: v.id("pursuits"), note: v.optional(v.string()) },
  handler: async (ctx, { pursuitId, note }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, pursuitId);
    if (p.sent) throw new ConvexError("It was sent with the cover letter it has.");
    if (!p.postingId) throw new ConvexError("There’s no open role to write a cover letter for.");
    if (!(await ctx.db.query("resumes").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", p.postingId)).first()))
      throw new ConvexError("Tailor your resume to this role first.");
    const asked = note?.trim().slice(0, 1000) || undefined;
    const active = await pendingJobsOfKind(ctx, workspaceId, "letter").filter((q) => q.eq(q.field("args.pursuitId"), pursuitId)).first();
    if (active) {
      if (active.args.note !== asked) throw new ConvexError(active.status === "paused"
        ? "The cover letter is paused. Resume or Cancel it before changing your note."
        : "Wait for the current cover letter before changing your note.");
      return active.status === "paused" ? active._id : null;
    }
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "letter", args: { pursuitId, ...(asked ? { note: asked } : {}) }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Their own wording, saved as a new version. A paragraph kept word for word keeps what it rests on.
export const edit = mutation({
  args: { pursuitId: v.id("pursuits"), text: v.string() },
  handler: async (ctx, { pursuitId, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, pursuitId);
    if (p.sent) throw new ConvexError("It was sent with the cover letter it has.");
    const current = await letterOf(ctx, pursuitId);
    const cited = new Map((current?.paragraphs ?? []).map((x) => [x.text, x]));
    const paragraphs = text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).map((x) => ({ text: x, factIds: cited.get(x)?.factIds ?? [], ...(cited.get(x)?.sources ? { sources: cited.get(x)!.sources } : {}) }));
    if (!paragraphs.length) throw new ConvexError("Write the letter first.");
    await ctx.db.insert("letters", { workspaceId, pursuitId, paragraphs, edited: true, ...(current?.resumeId ? { resumeId: current.resumeId } : {}), ...(current?.voice ? { voice: current.voice } : {}), at: Date.now() });
    await change(ctx, p, {}, { event: "letter", text: "edited" });
  },
});

// Its cover letter versions, newest first, the stories they cite by id (and the approved facts letters from before
// cite, as they read now) and the last run.
export const forPursuit = query({
  args: { pursuitId: v.id("pursuits") },
  handler: async (ctx, { pursuitId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await own(ctx, workspaceId, pursuitId);
    const versions = await ctx.db.query("letters").withIndex("by_pursuit", (q) => q.eq("pursuitId", pursuitId)).order("desc").collect();
    const ids = [...new Set(versions.flatMap((l) => l.paragraphs.flatMap((x) => x.factIds)))];
    const facts: Record<string, string> = {};
    for (const id of ids) {
      const f = await ctx.db.get(id as Id<"items">);
      if (f?.kind === "fact" && f.status === "approved" && f.workspaceId === workspaceId) facts[id] = f.data.text;
    }
    const last = await jobsOfKind(ctx, workspaceId, "letter").filter((q) => q.eq(q.field("args.pursuitId"), pursuitId)).first();
    return {
      versions: versions.map((l) => ({ id: l._id, paragraphs: l.paragraphs, edited: !!l.edited, note: l.note ?? null, at: l.at })),
      facts,
      stories: (await storiesOf(ctx, workspaceId)).names,
      last: last ? { status: last.status, error: last.error ?? null, ...(last.status === "paused" ? { pausedId: last._id, note: last.args.note as string | undefined } : {}) } : null,
    };
  },
});

export const save = internalMutation({
  args: { runId: v.id("jobs"), pursuitId: v.id("pursuits"), paragraphs: v.array(v.object({ text: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)) })), resumeId: v.optional(v.id("resumes")), note: v.optional(v.string()), voice: v.optional(voiceLevel), model: v.string() },
  handler: async (ctx, { runId, pursuitId, ...rest }) => {
    // A retried run saves nothing twice.
    if (await ctx.db.query("letters").withIndex("by_run", (q) => q.eq("runId", runId)).first()) return;
    const p = await ctx.db.get(pursuitId);
    if (!p || p.sent) return;
    const sources = rest.paragraphs.flatMap((x) => x.sources ?? []);
    await requireCurrent(ctx, p.workspaceId, sources);
    await ctx.db.insert("letters", { workspaceId: p.workspaceId, pursuitId, runId, ...rest, at: Date.now() });
    await change(ctx, p, {}, { event: "letter", text: "written" });
  },
});

export async function runLetter(ctx: ActionCtx, job: Doc<"jobs">) {
  const { pursuitId, note } = job.args as { pursuitId: Id<"pursuits">; note?: string };
  const g = await ctx.runQuery(internal.pursuits.grounding, { pursuitId });
  if (!g) return null;
  if (!g.stories.length) throw new Error(TELL_FIRST);
  if (!g.resume) throw new Error("Tailor your resume to this role first.");
  const choice = await modelFor(ctx, job.workspaceId, "letter");
  const voice = await ctx.runQuery(internal.resume.recordVoice, { workspaceId: job.workspaceId });
  const reply = await chatJson<{ paragraphs?: { text?: unknown; quotes?: unknown; framing?: boolean }[] }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "cover letter",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: { name: "cover_letter", schema: strictObject({ paragraphs: listOf({ text: string, framing: boolean, quotes: STORY_QUOTES }) }) },
    messages: [
      { role: "system", content: SYSTEM(letterStyle(voice)) },
      {
        role: "user",
        content: `Their name: ${g.name ?? "(not given)"}\n\nTheir approved record:\n${JSON.stringify(g.record)}\n\n${storiesText(g.stories, g.goals)}\n\nThe resume they are sending:\n${JSON.stringify(g.resume)}\n\nThe job posting: ${g.role.title} at ${g.role.company}${g.role.location ? ` · ${g.role.location}` : ""}${g.role.companySummary ? `\nAbout the company: ${g.role.companySummary}` : ""}\n\n${g.role.description ?? "(no description)"}${guidanceOf(note)}`,
      },
    ],
  });
  const out = reply.out;
  // A broken work citation fails the draft, not just the citation.
  const paragraphs = (Array.isArray(out.paragraphs) ? out.paragraphs : []).flatMap((x) => {
    if (typeof x?.text !== "string" || !x.text.trim()) return [];
    const sources = claimSources(g.stories, x.quotes, { framing: x.framing === true });
    return [{ text: x.text.trim(), factIds: [], ...(sources.length ? { sources } : {}) }];
  });
  if (!paragraphs.length) throw new Error("The reply wasn't a cover letter. Try again.");
  await ctx.runMutation(internal.letters.save, { runId: job._id, pursuitId, paragraphs, ...(g.resumeId ? { resumeId: g.resumeId } : {}), ...(note ? { note } : {}), voice, model: reply.model ?? choice.model });
  return { paragraphs: paragraphs.length, costUsd: reply.costUsd, model: reply.model };
}
