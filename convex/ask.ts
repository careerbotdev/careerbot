import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, query } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { chatJson } from "./metering";
import { boolean, type ReplySchema, strictObject, string, strings } from "./replyJson";
import { runKnown } from "./known";
import { addNarrative } from "./narratives";
import { titleOf } from "./storyAdditions";
import { change, own } from "./pursuits";
import { answersOf } from "./pursuitHistory";
import { claimSources, requireCurrent, STORY_QUOTES } from "./recordContext";
import { factsOn } from "./factsSwitch";
import { learnedFrom, storiesOf, storiesText } from "./resume";
import { storySource } from "./resumeDoc";
import { DOCUMENT_HONESTY, draftMessages, PLAIN_LANGUAGE, STORIES } from "./writingGuides";
import { requireWorkspace } from "./workspaces";
import { jobsOfKind, pendingJobsOfKind } from "./jobQueries";

// Ask about this role: a conversation kept with each pursuit. Answers rest on their stories, the approved record, the
// role and the resume tailored to it, and quote the passages of their stories they use. Something new they say about
// themselves is never used as a claim: their message becomes a note, one of their stories, so it's theirs to keep or
// change (and, while facts are on, it's read into the record as proposals they review).

const SYSTEM = `You help someone applying for one job. You get their stories and approved career record (the only source of claims about them), the resume they are sending, the job posting, and your conversation so far. They may paste an application question, or ask anything about the role, the company or how to present themselves for it.

Answer so they can use it. An application question gets an answer they can paste as it is, in the first person, sounding like them on a good day. Use only what they told; never claim a skill, number, tool, title or experience their stories and record don't show. When nothing they told supports what a question asks for, say so plainly and answer with what does. For the role and the company, use the posting, and say when something isn't in it rather than guessing.

Use any Taste preferences only in an answer they can paste into an application, never in advice, analysis or "learned". That application answer is a document they send, written by the same rule as their resume and letter:
${DOCUMENT_HONESTY}

${STORIES} Set framing true only for advice, questions and posting details without any claim about their work. Only these may omit quotes.

If their latest message tells you something about themselves that their stories and record don't have (something they did, know, hold or achieved), list each such thing in "learned" as an exact passage copied from that message alone. Don't use it in your answer as a claim: it goes to their record first, and you can say so. Leave out questions, views about the company, and anything they already told.

${PLAIN_LANGUAGE}

Reply with JSON only: {"answer": "...", "framing": false, "quotes": [{"story": "...", "quote": "..."}], "learned": ["..."]}.`;
export const ASK_SCHEMA: ReplySchema = { name: "ask", schema: strictObject({ answer: string, framing: boolean, quotes: STORY_QUOTES, learned: strings }) };

// Ask: their message is kept and an answer is written. One at a time per pursuit.
export const ask = mutation({
  args: { pursuitId: v.id("pursuits"), text: v.string() },
  handler: async (ctx, { pursuitId, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await own(ctx, workspaceId, pursuitId);
    const message = text.trim();
    if (!message) throw new ConvexError("Write a question first.");
    const active = await pendingJobsOfKind(ctx, workspaceId, "ask").filter((q) => q.and(q.eq(q.field("args.pursuitId"), pursuitId), q.eq(q.field("args.known"), undefined))).first();
    if (active?.status === "paused") {
      const previous = await ctx.db.get(active.args.messageId as Id<"pursuitMessages">);
      if (previous?.text === message) return active._id;
      throw new ConvexError("The last answer is paused. Resume or Cancel it before asking another question.");
    }
    if (active) throw new ConvexError("Wait for the answer to the last one.");
    const messageId = await ctx.db.insert("pursuitMessages", { workspaceId, pursuitId, from: "you", text: message, at: Date.now() });
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "ask", args: { pursuitId, messageId }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// The conversation, oldest first, with the stories the answers cite by id (and, from before, the approved facts, as
// they read now) and the last run.
export const conversation = query({
  args: { pursuitId: v.id("pursuits") },
  handler: async (ctx, { pursuitId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await own(ctx, workspaceId, pursuitId);
    const messages = await ctx.db.query("pursuitMessages").withIndex("by_pursuit", (q) => q.eq("pursuitId", pursuitId)).collect();
    const facts: Record<string, string> = {};
    for (const id of new Set(messages.flatMap((m) => m.factIds ?? []))) {
      const f = await ctx.db.get(id as Id<"items">);
      if (f?.kind === "fact" && f.status === "approved" && f.workspaceId === workspaceId) facts[id] = f.data.text;
    }
    const last = await jobsOfKind(ctx, workspaceId, "ask").filter((q) => q.and(q.eq(q.field("args.pursuitId"), pursuitId), q.eq(q.field("args.known"), undefined))).first();
    return {
      messages: messages.map((m) => ({ id: m._id, from: m.from, text: m.text, factIds: m.factIds ?? [], sources: m.sources ?? [], kept: !!m.kept, learned: !!m.learned, at: m.at })),
      facts,
      stories: (await storiesOf(ctx, workspaceId)).names,
      last: last ? { status: last.status, error: last.error ?? null, ...(last.status === "paused" ? { pausedId: last._id } : {}) } : null,
    };
  },
});

// Keep an answer: saved to the pursuit's answers under the message it answered, with what it rests on.
export const keep = mutation({
  args: { messageId: v.id("pursuitMessages") },
  handler: async (ctx, { messageId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const m = await ctx.db.get(messageId);
    if (!m || m.workspaceId !== workspaceId || m.from !== "careerbot") throw new ConvexError("Not found.");
    if (m.kept) return;
    if (m.sources?.length) await requireCurrent(ctx, workspaceId, m.sources);
    const p = await own(ctx, workspaceId, m.pursuitId);
    const all = await ctx.db.query("pursuitMessages").withIndex("by_pursuit", (q) => q.eq("pursuitId", m.pursuitId)).collect();
    const before = all.slice(0, all.findIndex((x) => x._id === messageId)).filter((x) => x.from === "you").pop();
    const question = before?.text ?? "";
    const answers = await answersOf(ctx, p);
    const at = Math.max(Date.now(), (answers.at(-1)?.at ?? 0) + 1);
    await change(ctx, p, { answers: [...answers, { question, answer: m.text, factIds: m.factIds ?? [], ...(m.sources?.length ? { sources: m.sources } : {}), at }] }, { event: "answer", text: question });
    await ctx.db.patch(messageId, { kept: true });
  },
});

export const history = internalQuery({
  args: { pursuitId: v.id("pursuits") },
  handler: (ctx, { pursuitId }) => ctx.db.query("pursuitMessages").withIndex("by_pursuit", (q) => q.eq("pursuitId", pursuitId)).collect(),
});

// Save an answer, and, when their message told something new about them, that message as a note: one of their
// stories, which every writer reads. It's titled by the first thing learned and linked to no job: what they tell Ask
// about one role can be about any job of theirs (work at Acme, told on a pursuit at Beta), so it stays a note of its
// own until they pick a story for it. While facts are on, the note is also read into facts to review. A retried run
// saves nothing twice.
export const save = internalMutation({
  args: { runId: v.id("jobs"), messageId: v.id("pursuitMessages"), answer: v.string(), sources: v.array(storySource), learned: v.boolean(), about: v.optional(v.string()) },
  handler: async (ctx, { runId, messageId, answer, sources, learned, about }) => {
    if (await ctx.db.query("pursuitMessages").withIndex("by_run", (q) => q.eq("runId", runId)).first()) return;
    const m = await ctx.db.get(messageId);
    const p = m && (await ctx.db.get(m.pursuitId));
    if (!m || !p) return;
    if (sources.length) await requireCurrent(ctx, m.workspaceId, sources);
    await ctx.db.insert("pursuitMessages", { workspaceId: m.workspaceId, pursuitId: m.pursuitId, from: "careerbot", text: answer, factIds: [], ...(sources.length ? { sources } : {}), runId, at: Date.now() });
    if (!learned || m.learned) return;
    const narrativeId = await addNarrative(ctx, m.workspaceId, "note", titleOf(about || m.text), m.text);
    if (factsOn()) {
      const jobId = await ctx.db.insert("jobs", { workspaceId: m.workspaceId, kind: "extract", args: { narrativeId, version: 1, again: false }, status: "queued", origin: "automatic" });
      await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    }
    await ctx.db.patch(messageId, { learned: narrativeId });
  },
});

export async function runAsk(ctx: ActionCtx, job: Doc<"jobs">) {
  // What you know: what they said about an internal move, sorted for them to approve (known.ts).
  if (job.args?.known !== undefined) return runKnown(ctx, job);
  const { pursuitId, messageId } = job.args as { pursuitId: Id<"pursuits">; messageId: Id<"pursuitMessages"> };
  const g = await ctx.runQuery(internal.pursuits.grounding, { pursuitId });
  const all = await ctx.runQuery(internal.ask.history, { pursuitId });
  const latest = all.find((m) => m._id === messageId);
  if (!g || !latest) return null;
  const earlier = all.slice(0, all.indexOf(latest)).map((m) => ({ from: m.from === "you" ? "them" : "you", text: m.text }));
  const choice = await modelFor(ctx, job.workspaceId, "ask");
  const reply = await chatJson<{ answer?: unknown; quotes?: unknown; learned?: unknown; framing?: boolean }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "ask about this role",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: ASK_SCHEMA,
    messages: draftMessages(
      g,
      SYSTEM,
      `Their approved record:\n${JSON.stringify(g.record)}\n\n${storiesText(g.stories, g.goals)}\n\nThe resume they are sending:\n${g.resume ? JSON.stringify(g.resume) : "(none tailored yet)"}\n\nThe job posting: ${g.role.title} at ${g.role.company}${g.role.location ? ` · ${g.role.location}` : ""}${g.role.companySummary ? `\nAbout the company: ${g.role.companySummary}` : ""}\n\n${g.role.description ?? "(no description)"}${g.internal ? `\n\nThis is a move inside the company they work at now: advise them as a colleague applying internally, not an outside applicant.${g.known.length ? ` What they told you about it, which they approved (context for your advice; never a claim about their record, and never to be put in an application answer as fact):\n${JSON.stringify(g.known)}` : ""}` : ""}\n\nThe conversation so far:\n${JSON.stringify(earlier)}\n\nTheir latest message:\n${latest.text}`,
    ),
  });
  const out = reply.out;
  const answer = typeof out.answer === "string" ? out.answer.trim() : "";
  if (!answer) throw new Error("The reply had no answer. Try again.");
  const sources = claimSources(g.stories, out.quotes, { framing: out.framing === true });
  const about = learnedFrom(latest.text, out.learned);
  const learned = !!about;
  await ctx.runMutation(internal.ask.save, { runId: job._id, messageId, answer, sources, learned, ...(about ? { about } : {}) });
  return { learned, costUsd: reply.costUsd, model: reply.model };
}
