import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { jobsOfKind } from "./jobQueries";
import { KNOWN_KINDS, type KnownKind } from "./knownShape";
import { chatJson } from "./metering";
import { addNarrative, removeNarrative } from "./narratives";
import { currentRoleAt, jobStory, proposeAddition, titleOf } from "./storyAdditions";
import { own } from "./pursuits";
import { replyOf, string } from "./replyJson";
import { PLAIN_LANGUAGE } from "./writingGuides";
import { requireWorkspace } from "./workspaces";

// What you know (an internal move): what they say about a pursuit at their own company (who backs them, why the role
// is open, what they did that the record lacks) is sorted into three kinds (knownShape.ts), each waiting on the
// pursuit for them to approve, edit or leave out. Nothing is used before that. Approved: something they did is read
// into their record as a note (proposals to review, like a note from Ask); what's about this pursuit and who backs
// them are read by Ask about this role, and nothing else.

const SYSTEM = `Someone is going after a job inside the company they already work at. They tell you what they know as an insider. Sort what they said into items, in their own meaning and plain words:

- "record": a piece of work they themselves did, built, wrote, fixed or achieved, which belongs in their career record: it happened, and someone could ask them about it. One item per piece of work, told whole: the problem it solved, what they did, how it works, who they did it with and what came of it stay together in one item, however many paragraphs they told it in. A later part of the same story (a customer they brought onto it, a second way it works) belongs in that item, never in one of its own, where it would lose why the work was done. Start a new item only for a separate piece of work. Keep every specific they gave (the systems and tools by name, the steps, the people, the numbers, the result), in the first person without "I" ("Built a…"), saying only what they said. Never a strength, a quality, what they know, how they see themselves or why they'd be good at the job: those are "pursuit".
- "pursuit": something about this job or this move that isn't a piece of their own work: why the role is open, its terms (pay, place, hours), who it reports to, what they want from the move, a risk, and their case for it (what they'd bring, what they know as an insider, why they'd be good at it). "about": two to four words naming what it is ("Why it's open", "The terms", "What you want from it", "Why you").
- "advocate": a person who backs them for it. "name": the person's name as they gave it, with their role when given ("Marcus Hale, your director"). "text": what that person said or did, in a sentence; quote their words when the seeker did. "about": how this person can help, in a few words ("Can speak for you to the hiring manager", "Ask for an introduction").

Never add anything they didn't say, and never turn someone's praise into a claim about their work. Leave out small talk and anything already listed under "Already kept". "about" and "name" are "" when a kind doesn't use them.

${PLAIN_LANGUAGE}

Reply with JSON only: {"items":[{"kind":"record","text":"...","about":"","name":""}]}.`;
export const KNOWN_SCHEMA = replyOf("known", "items", { kind: string, text: string, about: string, name: string });

// Bounds, so a pursuit and what Ask reads of it stay small: items a run adds, items a pursuit keeps (those left out
// don't count, and the oldest of them go once the list holds HELD_ITEMS), and each one's words.
const RUN_ITEMS = 20;
const KEPT_ITEMS = 100;
const HELD_ITEMS = 300;
const kept = (list: Known[] | undefined) => (list ?? []).filter((k) => k.state !== "out").length;
const TEXT = 600;
// A piece of work told whole runs longer than a note about the pursuit.
const STORY = 3000;
const SHORT = 160;
const roomFor = (kind: KnownKind) => (kind === "record" ? STORY : TEXT);

type Known = NonNullable<Doc<"pursuits">["known"]>[number];
const sorting = (ctx: MutationCtx, workspaceId: Id<"workspaces">, pursuitId: Id<"pursuits">) =>
  jobsOfKind(ctx, workspaceId, "ask").filter((q) => q.and(q.eq(q.field("args.pursuitId"), pursuitId), q.neq(q.field("args.known"), undefined), q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused")))).first();

// Sort it: what they said is sorted into items to approve. One at a time per pursuit.
export const say = mutation({
  args: { id: v.id("pursuits"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const said = text.trim();
    if (!said) throw new ConvexError("Say what you know first.");
    if (said.length > 8000) throw new ConvexError("That's more than CareerBot sorts at once. Send it in parts.");
    if (kept(p.known) >= KEPT_ITEMS) throw new ConvexError("This pursuit holds all it can. Leave some out first.");
    const existing = await sorting(ctx, workspaceId, id);
    if (existing) {
      if (existing.status !== "paused") return null;
      if (existing.args?.known === said) return existing._id;
      throw new ConvexError("Your last note is paused until your AI budget allows it. Resume or cancel it in Activity first.");
    }
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "ask", args: { pursuitId: id, known: said }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const inputs = internalQuery({
  args: { pursuitId: v.id("pursuits") },
  handler: async (ctx, { pursuitId }) => {
    const p = await ctx.db.get(pursuitId);
    return p && { title: p.title, company: p.company, kept: (p.known ?? []).filter((k) => k.state !== "out").map(({ kind, text, name }) => ({ kind, text, ...(name ? { name } : {}) })) };
  },
});

// The sorted items join the pursuit's, waiting to be approved. A retried run adds nothing twice.
export const save = internalMutation({
  args: { runId: v.id("jobs"), pursuitId: v.id("pursuits"), items: v.array(v.object({ kind: v.string(), text: v.string(), about: v.string(), name: v.string() })) },
  handler: async (ctx, { runId, pursuitId, items }) => {
    const p = await ctx.db.get(pursuitId);
    if (!p || p.known?.some((k) => k.runId === runId)) return 0;
    const room = Math.max(0, KEPT_ITEMS - kept(p.known));
    const added = items.slice(0, Math.min(RUN_ITEMS, room)).flatMap((i): Known[] => {
      const kind = KNOWN_KINDS.find((k) => k === i.kind);
      const text = i.text.trim().slice(0, kind ? roomFor(kind) : TEXT);
      const [about, name] = [i.about.trim().slice(0, SHORT), i.name.trim().slice(0, SHORT)];
      // A person who backs them needs a name; anything else needs words.
      if (!kind || !text || (kind === "advocate" && !name)) return [];
      return [{ kind, text, ...(about && kind !== "record" ? { about } : {}), ...(name && kind === "advocate" ? { name } : {}), runId }];
    });
    if (!added.length) return 0;
    // Over what it holds: the oldest left out go first.
    const list = [...(p.known ?? []), ...added];
    for (let i = 0; list.length > HELD_ITEMS && i < list.length; ) list[i].state === "out" ? list.splice(i, 1) : i++;
    await ctx.db.patch(pursuitId, { known: list });
    return added.length;
  },
});

export async function runKnown(ctx: ActionCtx, job: Doc<"jobs">) {
  const { pursuitId, known: said } = job.args as { pursuitId: Id<"pursuits">; known: string };
  const p = await ctx.runQuery(internal.known.inputs, { pursuitId });
  if (!p) return null;
  const choice = await modelFor(ctx, job.workspaceId, "ask");
  const reply = await chatJson<{ items?: { kind?: unknown; text?: unknown; about?: unknown; name?: unknown }[] }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "what you know",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: KNOWN_SCHEMA,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `The job: ${p.title} at ${p.company}\n\nAlready kept (don't repeat):\n${JSON.stringify(p.kept)}\n\nWhat they said:\n${said}` },
    ],
  });
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  const items = (Array.isArray(reply.out.items) ? reply.out.items : []).map((i) => ({ kind: str(i?.kind), text: str(i?.text), about: str(i?.about), name: str(i?.name) }));
  const sorted = await ctx.runMutation(internal.known.save, { runId: job._id, pursuitId, items });
  return { sorted, costUsd: reply.costUsd, model: reply.model };
}

// What they approve for their record is sent after this long, so what's approved together is one note and one read.
const SEND_AFTER = 20_000;

// Something they did, approved: sent SEND_AFTER later, with whatever else is approved and waiting to go by then, in
// their words as approved. It's about the job they hold now at this company (an internal move), so with a story for
// that job it's proposed as an addition at the end of that story, to take or leave there (storyAdditions.ts), and each
// item's `noteId` is that story. With none it's one note linked to that role, titled by what it holds and read once,
// its facts proposals to review (as a note from Ask is); the note says where they did it, so its facts go to that
// role. Until it's sent it can still be edited, left out or put back; once sent it stands.
export const send = internalMutation({
  args: { pursuitId: v.id("pursuits") },
  handler: async (ctx, { pursuitId }) => {
    const p = await ctx.db.get(pursuitId);
    const list = p?.known ?? [];
    const going = list.flatMap((k, i) => (k.kind === "record" && k.state === "approved" && !k.noteId ? [i] : []));
    if (!p || !going.length) return 0;
    const said = going.map((i) => list[i].text).join("\n\n");
    const roleKey = await currentRoleAt(ctx, p.workspaceId, p.company);
    const story = await jobStory(ctx, p.workspaceId, roleKey);
    if (story) {
      await proposeAddition(ctx, story, said, `From What you know at ${p.company}`);
      await ctx.db.patch(pursuitId, { known: list.map((k, i) => (going.includes(i) ? { ...k, noteId: story._id } : k)) });
      return going.length;
    }
    const noteId = await addNarrative(ctx, p.workspaceId, "note", titleOf(list[going[0]].text), `At ${p.company}, where I work now:\n\n${said}`, undefined, roleKey);
    await ctx.db.patch(pursuitId, { known: list.map((k, i) => (going.includes(i) ? { ...k, noteId } : k)) });
    const jobId = await ctx.db.insert("jobs", { workspaceId: p.workspaceId, kind: "extract", args: { narrativeId: noteId, version: 1, again: false }, status: "queued", origin: "automatic" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return going.length;
  },
});

// Approve, leave out or put back (null) the items at `at` (their places in the pursuit's list), with new words for one
// when they edited it (and, for a person who backs them, their name). Approving something for their record sends it
// soon (send). Once sent it stands: its words are changed in Review, where it now is, and it can be left out here
// afterwards, with what was read from it theirs to reject in Review.
export const decide = mutation({
  args: { id: v.id("pursuits"), at: v.array(v.number()), state: v.union(v.literal("approved"), v.literal("out"), v.null()), text: v.optional(v.string()), name: v.optional(v.string()) },
  handler: async (ctx, { id, at, state, text, name }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const list = [...(p.known ?? [])];
    const edits = text !== undefined || name !== undefined;
    if (!at.length || new Set(at).size !== at.length || at.some((i) => !Number.isInteger(i) || !list[i]) || (edits && at.length !== 1)) throw new ConvexError("Not found.");
    const words = text?.trim();
    const who = name?.trim();
    if ((text !== undefined && !words) || (name !== undefined && !who)) throw new ConvexError("It needs words.");
    const room = roomFor(list[at[0]].kind);
    if ((words && words.length > room) || (who && who.length > SHORT)) throw new ConvexError(`Keep it under ${words && words.length > room ? room : SHORT} characters.`);
    if (edits && list[at[0]].noteId) throw new ConvexError("It’s in Review now. Change its words there.");
    if (who && list[at[0]].kind !== "advocate") throw new ConvexError("Not found.");
    const before = at.map((i) => ({ at: i, state: list[i].state ?? null, text: list[i].text, name: list[i].name ?? null }));
    for (const i of at) list[i] = { ...list[i], ...(words ? { text: words } : {}), ...(who ? { name: who } : {}), state: state ?? undefined };
    await ctx.db.patch(id, { known: list });
    if (state === "approved" && at.some((i) => list[i].kind === "record" && !list[i].noteId)) await ctx.scheduler.runAfter(SEND_AFTER, internal.known.send, { pursuitId: id });
    return before;
  },
});

// An operator's repair (npx convex run known:refile): items the sorter filed for their record that aren't things they
// did (a strength, their case) go under the pursuit instead, keeping whether they're approved. One already sent takes
// its note with it: the note, its background and what was waiting for review from it alone. Only a note that holds
// nothing else: one it shares with an item that stays can't be taken apart here.
export const refile = internalMutation({
  args: { id: v.id("pursuits"), at: v.array(v.number()), about: v.string() },
  handler: async (ctx, { id, at, about }) => {
    const p = await ctx.db.get(id);
    const list = [...(p?.known ?? [])];
    if (!p || !at.length || new Set(at).size !== at.length || at.some((i) => list[i]?.kind !== "record")) throw new ConvexError("Not found.");
    const notes = new Set(at.flatMap((i) => (list[i].noteId ? [list[i].noteId!] : [])));
    if (list.some((k, i) => !at.includes(i) && k.noteId && notes.has(k.noteId))) throw new ConvexError("Its note holds something that stays.");
    for (const i of at) {
      const { noteId: _, ...k } = list[i];
      list[i] = { ...k, kind: "pursuit", about: about.trim().slice(0, SHORT) };
    }
    await ctx.db.patch(id, { known: list });
    // Only a note goes: what was sent to a job's story is theirs to take or leave there.
    for (const noteId of notes) {
      const n = await ctx.db.get(noteId);
      if (n?.kind === "note") await removeNarrative(ctx, p.workspaceId, n, { unreviewed: true, approved: false });
    }
    return at.length;
  },
});

export type { KnownKind };
