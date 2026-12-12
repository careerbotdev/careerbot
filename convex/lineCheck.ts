import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { chatJson } from "./metering";
import { boolean, type ReplySchema, strictObject, strings } from "./replyJson";
import { backgroundNarratives, passageIn, sourceCheck } from "./recordContext";
import { currentOf, editable, shownWith } from "./resume";
import { type BulletScope, bulletKey, dates, entryKey, isScoped, type ResumeDoc, scopedWords, type StoryMarks, storyMarks, wordsFor } from "./resumeDoc";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { jobsOfKind } from "./jobQueries";

// Check against your stories: on their ask, one paid call reads a line (or the summary) they put in their own words
// beside the whole stories it cites, and says whether it says only what they support, with the words that go beyond
// them. The answer is kept with the words it checked (the resume's layout), with the story versions it was checked
// against, and cleared when they edit the words again (resume.setWords, setSummary). It shows only while those stories
// still count and have the same version (resume.ts, currentChecks). Never runs by itself.

// `line`: the line by CareerBot's words, as pins, hides and edits go; none: the summary.
type CheckArgs = BulletScope & { resumeId: Id<"resumes">; line?: string; words: string };
const place = { roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) };

// What a line or the summary rests on now, in a resume's version as shown (resume.shownWith): the stories a line cites
// (whole, as they read now, with the passages it quotes and any of those no longer in the story) and where it sits; the
// summary's, every entry and the stories all its lines cite. Null when the line isn't there.
async function basisOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, r: Doc<"resumes">, line: string | undefined, target: BulletScope = {}) {
  const { recheck } = await shownWith(ctx, workspaceId, await sourceCheck(ctx, workspaceId));
  const doc: ResumeDoc | undefined = recheck(r.doc);
  if (!doc) return null;
  const entries = [
    ...(doc.highlights?.length ? [{ at: { highlights: true as const } as BulletScope, where: "Highlights", when: "", bullets: doc.highlights }] : []),
    ...doc.experience.map((e) => ({ at: { roleKey: e.roleKey } as BulletScope, where: e.break ? "Career break" : `${e.title}, ${e.employer}`, when: dates(e), bullets: e.bullets })),
    ...(doc.projects ?? []).map((p) => ({ at: { projectKey: p.projectKey } as BulletScope, where: `Project: ${p.name}`, when: dates(p), bullets: p.bullets })),
  ];
  const told = new Map((await backgroundNarratives(ctx, workspaceId)).map((s) => [String(s.id), s]));
  const cited = (bullets: Pick<ResumeDoc["experience"][number]["bullets"][number], "sources">[]) => {
    const quotes = new Map<string, string[]>();
    for (const s of bullets.flatMap((b) => b.sources ?? [])) quotes.set(String(s.narrativeId), [...new Set([...(quotes.get(String(s.narrativeId)) ?? []), ...s.quotes])]);
    return [...quotes].flatMap(([id, q]) => {
      const s = told.get(id);
      return s ? [{ id: s.id, version: s.version, title: s.title, body: s.body, quotes: q, gone: q.filter((x) => passageIn(s.body, x) === null) }] : [];
    });
  };
  if (line === undefined) return { entries: entries.map(({ where, when }) => ({ where, ...(when ? { when } : {}) })), stories: cited(r.layout?.summarySources ? [{ sources: r.layout.summarySources }] : entries.flatMap((e) => e.bullets.map((b) => ({ sources: wordsFor(r.layout?.words, b.text, e.at)?.sources ?? b.sources })))) };
  const matches = entries.filter((e) => (!isScoped(target) || entryKey(e.at) === entryKey(target)) && e.bullets.some((b) => b.text === line));
  const at = matches.length === 1 ? matches[0] : null;
  if (!at) return null;
  return { entries: [{ where: at.where, ...(at.when ? { when: at.when } : {}) }], stories: cited(at.bullets.filter((b) => b.text === line).map((b) => ({ sources: wordsFor(r.layout?.words, b.text, at.at)?.sources ?? b.sources }))) };
}

// The versions of the stories a check read.
const marksOf = (stories: { id: Id<"narratives">; version: number }[]): StoryMarks => stories.map((s) => ({ narrativeId: s.id, version: s.version }));
const keyOf = (m: StoryMarks) => m.map((x) => `${x.narrativeId}:${x.version}`).sort().join();

// Their words for a line or the summary on this resume, or null when it's in CareerBot's.
function wordsOf(r: Doc<"resumes">, line: string | undefined, at: BulletScope = {}) {
  if (line === undefined) return r.layout?.summary ?? null;
  return wordsFor(r.layout?.words, line, at)?.to ?? null;
}

// Check a line (by CareerBot's words) or, with no line, the summary against the stories it cites. Only words of their
// own on the current version are checked; a line citing no story is refused. One check at a time each.
export const check = mutation({
  args: { id: v.id("resumes"), line: v.optional(v.string()), ...place },
  handler: async (ctx, { id, line, ...at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await editable(ctx, workspaceId, id);
    const words = wordsOf(r, line, at);
    if (words === null) throw new ConvexError(line === undefined ? "Only a summary in your own words is checked against your stories." : "Only a line in your own words is checked against your stories.");
    const basis = await basisOf(ctx, workspaceId, r, line, at);
    if (!basis) throw new Error("Not found.");
    if (!basis.stories.length) throw new ConvexError(line === undefined ? "This resume cites none of your stories to check against." : "This line cites none of your stories to check against.");
    const active = await jobsOfKind(ctx, workspaceId, "lineCheck").filter((q) => q.and(q.eq(q.field("args.resumeId"), id), q.eq(q.field("args.line"), line), q.eq(q.field("args.roleKey"), at.roleKey), q.eq(q.field("args.projectKey"), at.projectKey), q.eq(q.field("args.highlights"), at.highlights), q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused")))).first();
    if (active) {
      if (active.status === "paused" && active.args?.words !== words) await ctx.db.patch(active._id, { args: { ...active.args, words } });
      return null;
    }
    const args: CheckArgs = { resumeId: id, ...(line !== undefined ? { line, ...at } : {}), words };
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "lineCheck", args, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// What's being checked on a resume now: its lines (by CareerBot's words) and whether the summary is.
export const checking = query({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const mine = await jobsOfKind(ctx, workspaceId, "lineCheck").filter((q) => q.and(q.eq(q.field("args.resumeId"), id), q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused")))).collect();
    return { lines: mine.flatMap((j) => (typeof j.args.line === "string" ? [isScoped(j.args) ? bulletKey(j.args, j.args.line) : j.args.line as string] : [])), summary: mine.some((j) => j.args.line === undefined) };
  },
});

// What a check reads: the words as they are now and what they rest on. Null when the words changed since it was asked
// for, or the line is gone.
export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), resumeId: v.id("resumes"), line: v.optional(v.string()), ...place },
  handler: async (ctx, { workspaceId, resumeId, line, ...at }) => {
    const r = await getInWorkspace(ctx, workspaceId, resumeId);
    if (r && r.posting === undefined && (await currentOf(ctx, workspaceId, r.directionId))?._id !== resumeId) return null;
    const words = r ? wordsOf(r, line, at) : null;
    const basis = r && words !== null ? await basisOf(ctx, workspaceId, r, line, at) : null;
    return words !== null && basis ? { words, ...basis } : null;
  },
});

// The answer, kept with the words it checked and the story versions it was checked against, while both still hold.
// False when the words changed since, or a story it was checked against has a newer version or stopped counting.
export const save = internalMutation({
  args: { resumeId: v.id("resumes"), line: v.optional(v.string()), ...place, words: v.string(), stories: storyMarks, supported: v.boolean(), beyond: v.array(v.string()) },
  handler: async (ctx, { resumeId, line, words, stories, supported, beyond, ...at }) => {
    const r = await ctx.db.get(resumeId);
    if (!r?.layout || wordsOf(r, line, at) !== words) return false;
    if (r.posting === undefined && (await currentOf(ctx, r.workspaceId, r.directionId))?._id !== resumeId) return false;
    const basis = await basisOf(ctx, r.workspaceId, r, line, at);
    if (!basis || keyOf(marksOf(basis.stories)) !== keyOf(stories)) return false;
    const check = { supported, beyond, stories, at: Date.now() };
    const layout = line === undefined ? { ...r.layout, summaryCheck: check } : { ...r.layout, words: scopedWords(r.doc!, r.layout.words).map((w) => (w.text === line && (!isScoped(at) || entryKey(w) === entryKey(at)) ? { ...w, check } : w)) };
    await ctx.db.patch(resumeId, { layout });
    return true;
  },
});

const PROMPT = `You check words a person wrote themselves on their resume against their own stories, which the line was written from, and say whether the words claim only what those stories support. You get each story whole, as it reads now, with the passages the line quotes from it.

Fine: rewording, a different order, a plainer or stronger verb for the same thing, leaving something nonessential out, and what the stories clearly imply.
Goes beyond: claiming a team result as individual work, turning an estimate into a measured result, or a number, amount, share, scope, outcome, tool, title, team size, time span, or any claim the stories don't state or clearly imply. A number or sign must match the story exactly.

Reply with JSON only: {"supported": true or false, "beyond": ["...", ...]}
- "beyond": each part that goes beyond the stories, as a short phrase copied word for word from their words. Empty when supported.`;
export const LINE_CHECK_SCHEMA: ReplySchema = { name: "line_check", schema: strictObject({ supported: boolean, beyond: strings }) };

// One call through the metered chat path, with the model chosen for checking lines. Saves the answer (save).
export async function runLineCheck(ctx: ActionCtx, job: Doc<"jobs">) {
  const { resumeId, line, words, ...at } = job.args as CheckArgs;
  const input = await ctx.runQuery(internal.lineCheck.inputs, { workspaceId: job.workspaceId, resumeId, ...(line !== undefined ? { line, ...at } : {}) });
  if (!input) throw new Error("The words changed since. Check them again.");
  if (input.words !== words) throw new Error("The words changed since. Check them again.");
  if (!input.stories.length) throw new Error("No story to check against.");
  const choice = await modelFor(ctx, job.workspaceId, "lineCheck");
  const what = line === undefined ? "The summary at the top of their resume" : "One line of their resume";
  const reply = await chatJson<{ supported?: unknown; beyond?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "line check",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: LINE_CHECK_SCHEMA,
    messages: [
      { role: "system", content: PROMPT },
      { role: "user", content: `${what}, in their own words:\n${input.words}\n\nWhere it sits:\n${JSON.stringify(input.entries)}\n\nThe stories it rests on:\n${JSON.stringify(input.stories.map(({ title, body, quotes, gone }) => ({ title, story: body, quoted: quotes, ...(gone.length ? { noLongerInTheStory: gone } : {}) })))}` },
    ],
  });
  const out = reply.out;
  if (typeof out.supported !== "boolean") throw new Error("The model's reply had no answer. Try again.");
  const beyond = [...new Set((Array.isArray(out.beyond) ? out.beyond : []).flatMap((p) => (typeof p === "string" && p.trim() ? [p.trim()] : [])))];
  const supported = out.supported && !beyond.length;
  const saved = await ctx.runMutation(internal.lineCheck.save, { resumeId, ...(line !== undefined ? { line, ...at } : {}), words: input.words, stories: marksOf(input.stories), supported, beyond });
  return { supported, beyond: beyond.length, saved, costUsd: reply.costUsd, model: reply.model };
}
