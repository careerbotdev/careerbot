import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { type ItemOf, itemsOf } from "./itemShapes";
import { jobsOfKind } from "./jobQueries";
import { chatJson } from "./metering";
import { replyOf, string } from "./replyJson";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { FACTS_OFF } from "./recordContext";
import { factsOn } from "./factsSwitch";

// Update my story: a story is the person's record, and what they corrected since it was read (a fact they edited,
// combined or had rewritten) lives only in the fact, so the two disagree. This writes those corrections into the
// story: the passages to change, each as it reads now and as it should read, for them to take or leave. Taken, the
// story is saved as a new version that counts as read (its facts already say what it now says), and each corrected
// fact points at the passage that now holds it. Nothing else in the story is touched: a change is a passage found
// once, word for word, and replaced.

type Fact = ItemOf<"fact">;
type Change = { find: string; put: string; why: string; factId?: Id<"items">; add?: boolean; noteId?: Id<"narratives"> };
// An addition goes at the end of the story, as a paragraph of its own.
const added = (body: string, put: string) => (body.trim() ? `${body.trimEnd()}\n\n${put}` : put);
const MOST = 30;

// The corrections a story doesn't hold yet: approved facts read from it whose wording they changed after the story
// was last brought up to date (an edit or a rewrite; a combine only when every fact combined came from this story,
// since what came from another story is already told there). Each as it reads now, as it was first read, and what
// their other stories say of it (`elsewhere`), which stays where it is.
async function corrections(ctx: QueryCtx, n: Doc<"narratives">) {
  const since = n.caughtUpAt ?? 0;
  const here = (f: Fact) => f.sources.every((s) => s.narrativeId === n._id);
  return (await itemsOf(ctx, n.workspaceId, "fact", "approved"))
    .filter((f) => f.sources.some((s) => s.narrativeId === n._id) && (f.data.history ?? []).some((h) => h.at > since && (h.how === "edit" || h.how === "rewrite" || (h.how === "merged" && here(f)))))
    .map((f) => {
      const elsewhere = f.sources.filter((s) => s.narrativeId !== n._id).flatMap((s) => s.quotes);
      const from = f.sources.filter((s) => s.narrativeId === n._id).flatMap((s) => s.quotes);
      return { id: f._id, text: f.data.text, was: f.data.history?.[0]?.text ?? f.data.text, from, ...(elsewhere.length ? { elsewhere } : {}) };
    });
}

const active = (ctx: QueryCtx, workspaceId: Id<"workspaces">, narrativeId: Id<"narratives">) =>
  jobsOfKind(ctx, workspaceId, "storyUpdate").filter((q) => q.and(q.eq(q.field("args.narrativeId"), narrativeId), q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused")))).first();

// What the story's screen shows: how many corrections it doesn't hold, the changes waiting to be taken, and the last
// run. While facts are off there are no corrections (they live in facts, and the story is changed in the story), but
// additions to it (storyAdditions.ts) still wait to be taken or left.
export const forStory = query({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const n = await getInWorkspace(ctx, workspaceId, id);
    if (!n || n.kind === "goals" || (!factsOn() && !n.update)) return null;
    const last = factsOn() ? await jobsOfKind(ctx, workspaceId, "storyUpdate").filter((q) => q.eq(q.field("args.narrativeId"), id)).first() : null;
    return {
      corrections: n.update || !factsOn() ? 0 : (await corrections(ctx, n)).length,
      // A change still fits while its passage is in the story as it reads now; an addition always does.
      changes: n.update ? n.update.changes.map((c) => ({ find: c.find, put: c.put, why: c.why, add: !!c.add, fits: !!c.add || n.body.split(c.find).length === 2 })) : null,
      last: last ? { status: last.status, error: last.error ?? null } : null,
    };
  },
});

export const start = mutation({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!factsOn()) throw new ConvexError(FACTS_OFF);
    const n = await getInWorkspace(ctx, workspaceId, id);
    if (!n || n.kind === "goals" || n.rejectedAt !== undefined) throw new ConvexError("Not found.");
    if (n.update) throw new ConvexError("Take or leave the changes waiting first.");
    if (!(await corrections(ctx, n)).length) throw new ConvexError("This story already says what your record says.");
    if (await active(ctx, workspaceId, id)) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "storyUpdate", args: { narrativeId: id }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), narrativeId: v.id("narratives") },
  handler: async (ctx, { workspaceId, narrativeId }) => {
    const n = await getInWorkspace(ctx, workspaceId, narrativeId);
    return n && { title: n.title, body: n.body, version: n.version, facts: (await corrections(ctx, n)).slice(0, MOST) };
  },
});

const SYSTEM = `Someone told their career in their own words (their story). Facts were read from it, and they have since corrected some of those facts. The story is their record, so it should say what they corrected. You get the story and each corrected fact: how it read when it was first taken from the story ("was"), how it reads now ("text"), the words of this story it was read from ("from"), and, when part of it comes from another story of theirs, what that story says ("elsewhere").

List the changes that make the story agree with the corrected facts, and nothing more:
- Only where a corrected fact states a different fact from the story: another number, date, name, tool or count, something that did or didn't happen, or something the story doesn't tell at all. Where the story already says what the fact says, in any words, change nothing. A fact that was only reworded changes nothing.
- The story is their plain account and a fact is a tidied line, so these are never corrections: the story being less sure ("about", "roughly", "just under", "I estimate", "I believe") where the fact is flat; the story using a plainer verb ("I joined", "I worked on") where the fact has a stronger one; a different word for the same thing; and anything the story tells that the fact leaves out. Keep all of those exactly as they are, and never take a detail out.
- "find": a passage copied from the story exactly, character for character, long enough to appear only once (a sentence, or a few). "put": that passage as it should read. To add something the story lacks, find the sentence it belongs after and put that sentence followed by the addition.
- Write in their voice: the first person, their own words and rhythm, as the story around it reads. Never resume language. Change as few words as the correction needs.
- "factId": the id of the corrected fact the change comes from. "why": a few plain words on what the change corrects ("The award was in fiscal 2025-26").
- What a fact has from "elsewhere" is already told in their other story: leave it there, and add none of it here.
- Never change, tidy or shorten anything else, and never add what no corrected fact says.

Reply with JSON only: {"changes":[{"find":"...","put":"...","factId":"...","why":"..."}]}. No changes: {"changes":[]}.`;
export const STORY_UPDATE_SCHEMA = replyOf("story_update", "changes", { find: string, put: string, factId: string, why: string });

// The changes that fit (their passage is in the story once, and they change it) wait on the story to be taken or
// left. None: the story already holds the corrections, as of when they were read (`at`).
export const save = internalMutation({
  args: { runId: v.id("jobs"), narrativeId: v.id("narratives"), version: v.number(), at: v.number(), changes: v.array(v.object({ find: v.string(), put: v.string(), why: v.string(), factId: v.string() })) },
  handler: async (ctx, { runId, narrativeId, version, at, changes }) => {
    const n = await ctx.db.get(narrativeId);
    if (!n || n.update?.runId === runId) return { changes: 0, left: 0 };
    if (n.version !== version) throw new ConvexError("The story changed while it was being read. Try again.");
    const facts = new Set((await corrections(ctx, n)).map((f) => String(f.id)));
    const fits: Change[] = [];
    let body = n.body;
    for (const c of changes) {
      // A change must come from one of the corrected facts: one that names no such fact isn't a correction of theirs.
      if (!facts.has(c.factId) || !c.find || c.find === c.put || body.split(c.find).length !== 2) continue;
      body = body.replace(c.find, () => c.put);
      fits.push({ find: c.find, put: c.put, why: c.why.trim(), factId: c.factId as Id<"items"> });
    }
    // Additions already waiting (storyAdditions.ts) keep their place, after the corrections.
    const adds = (n.update?.changes ?? []).filter((c) => c.add);
    await ctx.db.patch(narrativeId, fits.length ? { update: { runId, at, version, changes: [...fits, ...adds] } } : { caughtUpAt: at });
    return { changes: fits.length, left: changes.length - fits.length };
  },
});

export async function runStoryUpdate(ctx: ActionCtx, job: Doc<"jobs">) {
  const { narrativeId } = job.args as { narrativeId: Id<"narratives"> };
  const at = Date.now();
  const input = await ctx.runQuery(internal.storyUpdate.inputs, { workspaceId: job.workspaceId, narrativeId });
  if (!input) throw new Error("Narrative not found.");
  if (!input.facts.length) return { changes: 0, left: 0 };
  const choice = await modelFor(ctx, job.workspaceId, "extract");
  const reply = await chatJson<{ changes?: { find?: unknown; put?: unknown; factId?: unknown; why?: unknown }[] }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "story update",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: STORY_UPDATE_SCHEMA,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `Their story, "${input.title}":\n${input.body}\n\nThe facts they corrected:\n${JSON.stringify(input.facts)}` },
    ],
  });
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  const changes = (Array.isArray(reply.out.changes) ? reply.out.changes : []).map((c) => ({ find: str(c?.find), put: str(c?.put), factId: str(c?.factId), why: str(c?.why) }));
  const saved = await ctx.runMutation(internal.storyUpdate.save, { runId: job._id, narrativeId, version: input.version, at, changes });
  return { ...saved, costUsd: reply.costUsd, model: reply.model };
}

// Update story: the waiting changes that still fit the story as it reads now (but those they left out, by place) are
// made, additions at the end in the order they came, the story is saved as a new version, and each corrected fact's
// source is the passage that now holds it; a note an addition came from is folded into the story (kept, out of the
// evidence and the list, its citing lines offered an update from this story). When the story as it stood had been
// read and nothing was added, the new version counts as read too (a finished read with nothing proposed): its facts
// already say what it now says.
export const accept = mutation({
  args: { id: v.id("narratives"), without: v.optional(v.array(v.number())) },
  handler: async (ctx, { id, without }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const n = await getInWorkspace(ctx, workspaceId, id);
    if (!n?.update) throw new ConvexError("Nothing to update.");
    let body = n.body;
    const made: Change[] = [];
    let missed = false;
    n.update.changes.forEach((c, i) => {
      if (without?.includes(i)) return;
      if (c.add) {
        body = added(body, c.put);
        return void made.push(c);
      }
      if (body.split(c.find).length !== 2) return void (missed = true);
      body = body.replace(c.find, () => c.put);
      made.push(c);
    });
    // A change whose passage they've since rewritten wasn't made: its correction is still to offer, so the story
    // isn't marked as holding every correction (the next run finds which ones it now says). Additions alone (no run)
    // say nothing of corrections.
    const caughtUpAt = missed || !n.update.runId ? n.caughtUpAt : n.update.at;
    if (!made.length) {
      await ctx.db.patch(id, { update: undefined, caughtUpAt });
      return n.version;
    }
    // Whether the story as it stood was read: only then does the new version count as read. Words they wrote since
    // the last read (the changes still fit around them) are still to be read, as before.
    let read = 0;
    for await (const j of jobsOfKind(ctx, workspaceId, "extract").filter((q) => q.and(q.eq(q.field("args.narrativeId"), id), q.eq(q.field("status"), "done")))) read = Math.max(read, j.args.version as number);
    const version = n.version + 1;
    await ctx.db.patch(id, { body, version, updatedAt: Date.now(), update: undefined, caughtUpAt });
    await ctx.db.insert("narrativeVersions", { workspaceId, narrativeId: id, version, title: n.title, body, at: Date.now() });
    if (read === n.version && n.update.runId && !made.some((c) => c.add)) await ctx.db.insert("jobs", { workspaceId, kind: "extract", args: { narrativeId: id, version, again: false, storyUpdate: n.update.runId }, status: "done", origin: "you", result: { roles: 0, facts: 0, context: 0 } });
    for (const c of made) {
      if (c.noteId) {
        const note = await getInWorkspace(ctx, workspaceId, c.noteId);
        if (note?.kind === "note") await ctx.db.patch(note._id, { foldedInto: id });
        continue;
      }
      const f = c.factId ? await ctx.db.get(c.factId) : null;
      if (f?.kind !== "fact") continue;
      // Its source in this story: the passage that now holds it, with what it quoted before that the story still says.
      const sources = (f as Fact).sources;
      const still = sources.filter((s) => s.narrativeId === id).flatMap((s) => s.quotes).filter((q) => q !== c.find && body.includes(q));
      await ctx.db.patch(f._id, { sources: [...sources.filter((s) => s.narrativeId !== id), { narrativeId: id, version, quotes: [...new Set([...still, c.put])] }] });
    }
    return version;
  },
});

// Leave the story as it is: the changes go, and these corrections aren't offered for it again. A note an addition
// came from stays as it was.
export const discard = mutation({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const n = await getInWorkspace(ctx, workspaceId, id);
    if (!n?.update) throw new ConvexError("Nothing to leave.");
    await ctx.db.patch(id, { update: undefined, caughtUpAt: n.update.runId ? n.update.at : n.caughtUpAt });
  },
});
