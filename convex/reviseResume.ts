import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, query } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { chatJson, LONG_REPLY_TOKENS } from "./metering";
import { type ReplySchema, strictObject, string, strings } from "./replyJson";
import { addNarrative } from "./narratives";
import { titleOf } from "./storyAdditions";
import { backgroundNarratives, claimSources, countedRecord, goalsInWords, workPassages } from "./recordContext";
import { factsOn } from "./factsSwitch";
import { basisOf, resumeBasis, tasteMark } from "./resumeBasis";
import { tasteOf } from "./taste";
import {
  type BulletScope,
  cleanDoc,
  DOC_SPEC,
  LENGTH_LINES,
  mergeLayout,
  present,
  type ResumeDoc,
  resumeDoc,
  type ResumeLength,
} from "./resumeDoc";
import { placementOf, writerRecord } from "./resumePlacement";
import {
  carryOver,
  checkDirection,
  checkDraft,
  currentOf,
  DOC_SCHEMA,
  editorialNoteOf,
  forWriters,
  learnedFrom,
  NO_STORIES,
  noPartDrafts,
  settingsOf,
  storiesText,
  versionsOf,
  voiceOf,
  withPart,
  writes,
  writing,
} from "./resume";
import { syncSoon } from "./driveSoon";
import { draftMessages, PLAIN_LANGUAGE, resumeStyle, STORIES } from "./writingGuides";
import { resolveStyle } from "./styleReferences";
import { findReferenceOverlaps } from "./styleReferenceRules";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { jobsOfKind } from "./jobQueries";

// Revise a resume by conversation: a multi-turn thread per base or direction resume. Each turn produces a brief
// explanation (`reply`) and a full, story-cited proposed version saved with `toReview: true` so the current version
// never changes until they click Keep. Anything new they tell CareerBot about themselves is captured as a note in
// their stories rather than invented into the draft.

const SYSTEM = (style: string) => `You revise someone's resume in conversation with them, as a sharp career editor. You receive the current draft of the resume, their stories (the only source of claims about them), their approved career record (roles, projects, education, skills, insights, context), their goals, and the conversation so far.

Apply what they asked for in their latest message across the whole resume (summary, Highlights, Experience, Projects, Skills) while keeping everything else they didn't ask to change strong and coherent.
Write only from what their stories and approved record show; never invent a claim, number, tool, title or outcome. Every claim in the summary, Highlights and every bullet must quote the exact passages of their stories it rests on.

If their latest message tells you something new about themselves that their stories and approved record do not already contain (a metric, project, accomplishment, skill or role detail), list each such item in "learned" as an exact passage copied from that message alone. Do not put unverified new claims into the resume yet — tell them in "reply" that you saved what they shared as a note in their stories so they can include it in the next revision.

In "reply", briefly explain what you changed (2–4 concise sentences, plain language, no markdown headings).

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"reply": "...", "resume": <the full revised resume in the shape below>, "editorialNote": "...", "learned": ["..."]}.
${DOC_SPEC}`;

export const REVISE_SCHEMA: ReplySchema = {
  name: "revise_resume",
  schema: strictObject({
    reply: string,
    resume: DOC_SCHEMA,
    editorialNote: string,
    learned: strings,
  }),
};

const LENGTH_NOTE: Record<ResumeLength, string> = {
  one: `One page: about ${LENGTH_LINES.one!.least} to ${LENGTH_LINES.one!.most} bullets in all (Highlights, roles and projects combined).`,
  two: `Two pages: about ${LENGTH_LINES.two!.least} to ${LENGTH_LINES.two!.most} bullets in all (Highlights, roles and projects combined).`,
  full: "Full: no page limit, keeping only lines that earn their place.",
};

// The conversation for a base (no directionId) or direction resume, oldest first, with each proposed version's status.
export const conversation = query({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (directionId) {
      const d = await getInWorkspace(ctx, workspaceId, directionId);
      if (!d || d.kind !== "direction") throw new Error("Not found.");
    }
    const rows = await ctx.db
      .query("resumeMessages")
      .withIndex("by_slot", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId))
      .collect();
    const messages = await Promise.all(
      rows.map(async (m) => {
        let proposedState: "waiting" | "kept" | "discarded" | null = null;
        if (m.proposedId) {
          const r = await getInWorkspace(ctx, workspaceId, m.proposedId);
          proposedState = !r || r.discarded ? "discarded" : r.toReview ? "waiting" : "kept";
        }
        return {
          id: m._id,
          from: m.from,
          text: m.text,
          proposedId: m.proposedId ?? null,
          proposedState,
          learned: !!m.learned,
          at: m.at,
        };
      }),
    );
    const last = await jobsOfKind(ctx, workspaceId, "resume")
      .filter((q) => q.and(q.eq(q.field("args.directionId"), directionId), q.neq(q.field("args.revise"), undefined)))
      .first();
    const { waiting } = await versionsOf(ctx, workspaceId, directionId);
    return {
      messages,
      waitingId: waiting?._id ?? null,
      last: last ? { status: last.status, error: last.error ?? null, ...(last.status === "paused" ? { pausedId: last._id } : {}) } : null,
    };
  },
});

// Send a revision request for the base or direction resume. One run at a time per slot.
export const send = mutation({
  args: { directionId: v.optional(v.id("items")), text: v.string() },
  handler: async (ctx, { directionId, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    const message = text.trim();
    if (!message) throw new ConvexError("Say what you’d like to change first.");
    const current = await currentOf(ctx, workspaceId, directionId);
    if (!current?.doc) throw new ConvexError("Write this resume first before revising it.");
    await noPartDrafts(ctx, current);
    const active = (await writing(ctx, workspaceId)).find((j) => writes(j, directionId));
    if (active?.status === "paused") {
      if (active.args?.revise?.messageId) {
        const previous = await ctx.db.get(active.args.revise.messageId as Id<"resumeMessages">);
        if (previous?.text === message) return active._id;
      }
      throw new ConvexError("The last revision is paused. Resume or Cancel it before sending another message.");
    }
    if (active) throw new ConvexError("Wait for this resume to finish writing first.");
    const messageId = await ctx.db.insert("resumeMessages", {
      workspaceId,
      ...(directionId ? { directionId } : {}),
      from: "you",
      text: message,
      at: Date.now(),
    });
    const jobId = await ctx.db.insert("jobs", {
      workspaceId,
      kind: "resume",
      args: { ...(directionId ? { directionId } : {}), review: true, revise: { messageId } },
      status: "queued",
      origin: "you",
    });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), directionId: v.optional(v.id("items")), messageId: v.id("resumeMessages") },
  handler: async (ctx, { workspaceId, directionId, messageId }) => {
    const items = await countedRecord(ctx, workspaceId);
    const d = directionId ? items.directions.find((x) => x._id === directionId && x.data.detailStatus === "approved") : undefined;
    const direction = d ? { name: d.data.name, includes: d.data.includes, summary: d.data.summary, detail: d.data.detail } : null;
    const { current, waiting } = await versionsOf(ctx, workspaceId, directionId);
    const base = waiting?.doc ? waiting : current;
    if (!base?.doc) return null;
    const settings = await settingsOf(ctx, workspaceId);
    const length: ResumeLength = settings?.lengths?.find((l) => l.directionId === directionId)?.length ?? settings?.length ?? "two";
    const { voice } = voiceOf(settings, directionId);
    const placement = placementOf(
      items.roles.map((r) => ({ ...r.data, roleKey: r.roleKey })),
      { roles: settings?.roles ?? [] },
      { roles: current?.layout?.roles ?? [] },
    );
    const hiddenProjects = (mergeLayout({ roles: [], projects: settings?.projects ?? [] }, { roles: [], projects: current?.layout?.projects ?? [] }).projects ?? []).flatMap((p) => (p.hidden ? [p.projectKey] : []));
    const hideHighlights = !!(current?.layout?.hideHighlights ?? settings?.hideHighlights);
    const record = writerRecord(forWriters(items), placement, hiddenProjects);
    const stories = await backgroundNarratives(ctx, workspaceId);
    const goals = await goalsInWords(ctx, workspaceId);
    const all = await ctx.db
      .query("resumeMessages")
      .withIndex("by_slot", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId))
      .collect();
    const at = all.findIndex((m) => m._id === messageId);
    if (at < 0) return null;
    const latest = all[at];
    const earlier = all.slice(Math.max(0, at - 12), at).map((m) => ({ from: m.from === "you" ? "them" : "you", text: m.text }));
    const shown = present(base.doc as ResumeDoc, { roles: settings?.roles ?? [], projects: settings?.projects ?? [], skills: settings?.skills ?? [] }, base.layout);
    const style = await resolveStyle(ctx, workspaceId, directionId);
    const taste = await tasteOf(ctx, workspaceId);
    return {
      record,
      taste,
      direction,
      length,
      voice,
      styleBlock: style.block,
      styleAudit: style.block && style.ref ? { shingles: style.ref.shingles, salt: style.ref.salt } : null,
      hideHighlights,
      stories,
      goals,
      shown,
      earlier,
      latest: latest.text,
      writtenFrom: basisOf(items, d, length, placement, voice, stories, style.mark, tasteMark(taste)),
    };
  },
});

export const save = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    runId: v.id("jobs"),
    messageId: v.id("resumeMessages"),
    directionId: v.optional(v.id("items")),
    reply: v.string(),
    doc: resumeDoc,
    editorialNote: v.optional(v.string()),
    writtenFrom: resumeBasis,
    styleOverlaps: v.optional(v.array(v.string())),
    model: v.string(),
    learned: v.boolean(),
    about: v.optional(v.string()),
  },
  handler: async (ctx, { workspaceId, runId, messageId, directionId, reply, doc, editorialNote, writtenFrom, styleOverlaps, model, learned, about }) => {
    if (await ctx.db.query("resumeMessages").withIndex("by_run", (q) => q.eq("runId", runId)).first()) return null;
    const msg = await ctx.db.get(messageId);
    if (!msg || msg.workspaceId !== workspaceId) return null;
    await checkDraft(ctx, workspaceId, doc);
    const { current, waiting } = await versionsOf(ctx, workspaceId, directionId);
    const now = Date.now();
    // Replace any earlier unkept waiting draft for this slot so Keep/Discard always operates on the latest revision.
    if (waiting) await ctx.db.patch(waiting._id, { discarded: { at: now, reason: "Replaced by a newer revision" } });
    const roles = (current?.layout?.roles ?? []).filter((r) => doc.experience.some((e) => e.roleKey === r.roleKey));
    const projects = current?.layout?.projects ?? [];
    const education = current?.layout?.education ?? [];
    const hideEducation = current?.layout?.hideEducation;
    const hideHighlights = current?.layout?.hideHighlights;
    const skillKeys = new Set(doc.skills.flatMap((g) => g.keys ?? []));
    const skills = (current?.layout?.skills ?? []).filter((k) => skillKeys.has(k.key) || (k.hidden === false && !!k.name));
    const { bullets, order } = carryOver(current?.doc as ResumeDoc | undefined, current?.layout, doc);
    const layout = withPart(undefined, { roles, projects, education, hideEducation, hideHighlights, skills, bullets, order });
    const hasLayout = roles.length || projects.length || education.length || hideEducation !== undefined || hideHighlights !== undefined || skills.length || bullets.length || order.length;
    const proposedId = await ctx.db.insert("resumes", {
      workspaceId,
      runId,
      doc,
      ...(editorialNote ? { editorialNote } : {}),
      writtenFrom,
      ...(styleOverlaps?.length ? { styleOverlaps } : {}),
      toReview: true,
      model,
      ...(directionId ? { directionId } : {}),
      ...(hasLayout ? { layout } : {}),
      ...(current?.skipped?.length ? { skipped: current.skipped } : {}),
      note: msg.text.slice(0, 1000),
      at: now,
    });
    await ctx.db.insert("resumeMessages", {
      workspaceId,
      ...(directionId ? { directionId } : {}),
      from: "careerbot",
      text: reply,
      proposedId,
      runId,
      at: now,
    });
    if (learned && !msg.learned) {
      const narrativeId = await addNarrative(ctx, workspaceId, "note", titleOf(about || msg.text), msg.text);
      if (factsOn()) {
        const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "extract", args: { narrativeId, version: 1, again: false }, status: "queued", origin: "automatic" });
        await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
      }
      await ctx.db.patch(messageId, { learned: narrativeId });
      await syncSoon(ctx, workspaceId);
    }
    return proposedId;
  },
});

export async function runRevise(ctx: ActionCtx, job: Doc<"jobs">) {
  const { directionId, revise } = job.args as { directionId?: Id<"items">; revise: { messageId: Id<"resumeMessages"> } };
  const input = await ctx.runQuery(internal.reviseResume.inputs, { workspaceId: job.workspaceId, directionId, messageId: revise.messageId });
  if (!input) throw new Error("Write this resume first before revising it.");
  if (!input.stories.length) throw new Error(NO_STORIES);
  if (directionId && !input.direction) throw new Error("Approve this direction's positioning first.");
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const under = <T extends { roleKey?: string; projectKey?: string }>(list: T[], at: { roleKey?: string; projectKey?: string }) =>
    list.filter((x) => (at.projectKey ? x.projectKey === at.projectKey : !x.projectKey && x.roleKey === at.roleKey));
  const recordText = JSON.stringify({
    roles: input.record.roles.map((r) => ({ ...r, skills: undefined, tools: undefined, context: under(input.record.context, { roleKey: r.roleKey }) })),
    projects: input.record.projects.map((p) => ({ ...p, context: under(input.record.context, { projectKey: p.projectKey }) })),
    otherContext: input.record.context.filter((c) => !c.roleKey && !c.projectKey),
    skills: input.record.skills,
    insights: input.record.insights.map((i) => i.text),
  });
  const highlightsNote = input.hideHighlights ? ' Highlights are hidden for this resume: return "highlights": [] and keep those results under their roles.' : "";
  const reply = await chatJson<{ reply?: unknown; resume?: unknown; editorialNote?: unknown; learned?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "resume revise",
    model: choice.model,
    reasoning: choice.reasoning,
    maxTokens: LONG_REPLY_TOKENS,
    schema: REVISE_SCHEMA,
    messages: draftMessages(
      input,
      `${SYSTEM(resumeStyle(input.voice, input.styleBlock))}\n\nLength: ${LENGTH_NOTE[input.length]} Skills: the strongest 12 to 20 approved ones.${highlightsNote}\n\n${STORIES}`,
      `${input.direction ? `The direction and its approved positioning:\n${JSON.stringify(input.direction)}\n\n` : ""}` +
        `The current resume draft to revise:\n${JSON.stringify(input.shown)}\n\n` +
        `Their approved record:\n${recordText}\n\n` +
        `${storiesText(input.stories, input.goals)}\n\n` +
        `Conversation so far:\n${JSON.stringify(input.earlier)}\n\n` +
        `Their latest message:\n${input.latest}`,
    ),
  });
  const out = reply.out;
  const text = typeof out.reply === "string" ? out.reply.trim() : "";
  const raw = out.resume && typeof out.resume === "object" ? (out.resume as Record<string, unknown>) : null;
  const skills = new Map(input.record.skills.map((k) => [String(k.id), k.name]));
  const cite = (quotes: unknown, at?: BulletScope, lineText?: string) => workPassages(input.stories, quotes, at, lineText);
  const doc = raw ? cleanDoc(raw, cite, input.record.roles, input.record.projects, skills, input.record.education) : null;
  if (doc?.summary && raw) doc.summarySources = claimSources(input.stories, raw.summaryQuotes, { text: doc.summary });
  if (!text || !doc) throw new Error("The model's reply wasn't a valid revision. Try again.");
  const about = learnedFrom(input.latest, out.learned);
  const learned = !!about;
  const styleOverlaps = input.styleAudit
    ? findReferenceOverlaps(
        [doc.summary, ...(doc.highlights ?? []).map((b) => b.text), ...doc.experience.flatMap((e) => e.bullets.map((b) => b.text)), ...(doc.projects ?? []).flatMap((p) => p.bullets.map((b) => b.text))].join("\n"),
        input.styleAudit.shingles,
        input.styleAudit.salt,
        input.stories.map((s) => s.body).join("\n"),
      )
    : [];
  const proposedId = await ctx.runMutation(internal.reviseResume.save, {
    workspaceId: job.workspaceId,
    runId: job._id,
    messageId: revise.messageId,
    directionId,
    reply: text,
    doc,
    editorialNote: editorialNoteOf(out.editorialNote, input.taste),
    writtenFrom: input.writtenFrom,
    ...(styleOverlaps.length ? { styleOverlaps } : {}),
    model: reply.model ?? choice.model,
    learned,
    ...(about ? { about } : {}),
  });
  return { proposedId, learned, costUsd: reply.costUsd, model: reply.model };
}
