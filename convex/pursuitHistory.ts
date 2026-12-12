import { ConvexError, getConvexSize } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { fitsPage, INLINE_BYTES, pagesOf } from "./historyPages";

type Pursuit = Doc<"pursuits">;
type Entry = Pursuit["timeline"][number];
type Answers = NonNullable<Pursuit["answers"]>;
const materials = (ctx: QueryCtx, p: Pursuit, sent: boolean) => ctx.db.query("pursuitMaterials")
  .withIndex("by_pursuit", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id).eq("sent", sent));

// Answers are one editable document, including for line updates and Word. Limit the whole document, not its history.
export async function answersOf(ctx: QueryCtx, p: Pursuit): Promise<Answers> {
  if (!p.answerCount) return p.answers ?? [];
  const answers = (await materials(ctx, p, false).collect()).flatMap((m) => m.answers ?? []);
  if (answers.length !== p.answerCount) throw new ConvexError("Couldn’t load all the saved answers.");
  return answers;
}

export async function writeAnswers(ctx: MutationCtx, p: Pursuit, answers: Answers) {
  const size = getConvexSize(answers);
  if (answers.length > 8192 || size > 2 * 1024 * 1024) throw new ConvexError("These answers are too long to save together. Shorten one or remove an answer first.");
  if (p.answerCount) for (const row of await materials(ctx, p, false).collect()) await ctx.db.delete(row._id);
  if (size <= INLINE_BYTES) return { answers, answerCount: undefined };
  let part = 0;
  for (const page of pagesOf(answers, 128)) {
    fitsPage(page, "This answer is too long to save. Shorten the question or answer first.");
    await ctx.db.insert("pursuitMaterials", { workspaceId: p.workspaceId, pursuitId: p._id, sent: false, part: part++, answers: page });
  }
  return { answers: undefined, answerCount: answers.length };
}

export async function sentOf(ctx: QueryCtx, p: Pursuit) {
  if (!p.sent?.separate) return p.sent;
  const sent: NonNullable<Pursuit["sent"]> = { ...p.sent, answers: p.sent.answers ? [] : undefined };
  const pieces = await materials(ctx, p, true).collect();
  if (pieces.length !== p.sent.separate) throw new ConvexError("Couldn’t load all the documents kept as sent.");
  for (const row of pieces) {
    if (row.resume) sent.resume = row.resume;
    if (row.letter !== undefined) sent.letter = row.letter;
    if (row.sentAnswers) (sent.answers ??= []).push(...row.sentAnswers);
  }
  return sent;
}

// Sent documents never share mutable storage with the working answers. Preparing clears only the frozen copy.
async function writeSent(ctx: MutationCtx, p: Pursuit, sent: Pursuit["sent"]) {
  if (p.sent?.separate) for (const row of await materials(ctx, p, true).collect()) await ctx.db.delete(row._id);
  if (!sent || getConvexSize(sent) <= INLINE_BYTES) return sent;
  const key = { workspaceId: p.workspaceId, pursuitId: p._id, sent: true };
  const { resume, letter, answers, ...header } = sent;
  let separate = 0;
  if (resume) {
    fitsPage(resume, "The resume is too large to keep as sent. Shorten it before applying.");
    await ctx.db.insert("pursuitMaterials", { ...key, part: separate++, resume });
  }
  if (letter !== undefined) {
    fitsPage(letter, "The letter is too large to keep as sent. Shorten it before applying.");
    await ctx.db.insert("pursuitMaterials", { ...key, part: separate++, letter });
  }
  if (answers) for (const sentAnswers of pagesOf(answers, 128)) {
    fitsPage(sentAnswers, "The answers are too large to keep as sent. Shorten them before applying.");
    await ctx.db.insert("pursuitMaterials", { ...key, part: separate++, sentAnswers });
  }
  // An empty sent list is distinct from a legacy snapshot from before answers were kept.
  return { ...header, separate, ...(answers ? { answers: [] } : {}) };
}

// Exactly what reports, setup and reminders read: first visit to each status/reason, last preparation,
// first follow-up since each way of reaching out, and the last two follow-ups. Never copy event text here.
function milestones(p: Pursuit, events: Entry[]) {
  const first = new Set<string>();
  const keep = new Set<Entry>();
  for (const e of events) {
    if (e.event !== "status") continue;
    const key = `${e.status}:${e.reason}`;
    if (!first.has(key)) keep.add(e);
    first.add(key);
  }
  const prepared = events.findLast((e) => e.event === "prepared");
  if (prepared) keep.add(prepared);
  const followed = events.filter((e) => e.event === "followedUp");
  for (const at of [p.appliedAt, p.contactedAt, p.sent?.at]) {
    const e = at !== undefined && followed.find((e) => e.at >= at);
    if (e) keep.add(e);
  }
  for (const e of followed.slice(-2)) keep.add(e);
  return events.filter((e) => keep.has(e)).map(({ text: _, ...fact }) => fact);
}

const eventsOf = (ctx: QueryCtx, p: Pursuit) => ctx.db.query("pursuitEvents")
  .withIndex("by_pursuit", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id));

export async function timelinePage(ctx: QueryCtx, p: Pursuit, opts: { numItems: number; cursor: string | null }) {
  const result = await eventsOf(ctx, p).order("desc").paginate({ ...opts, maximumBytesRead: 512 * 1024 });
  return { ...result, page: result.page.flatMap((r) => r.entries.reverse()) };
}

// Roll out the legacy prefix and switch the parent in the same transaction. Negative page numbers preserve array
// order, even when several changes share a timestamp. Subsequent appends never rewrite older pages.
export async function appendEvent(ctx: MutationCtx, p: Pursuit, patch: Partial<Pursuit>, e: Entry) {
  if (patch.answers) Object.assign(patch, await writeAnswers(ctx, p, patch.answers));
  else if (p.answers && getConvexSize(p.answers) > INLINE_BYTES) Object.assign(patch, await writeAnswers(ctx, p, p.answers));
  if ("sent" in patch) patch.sent = await writeSent(ctx, p, patch.sent);
  else if (p.sent && !p.sent.separate && getConvexSize(p.sent) > INLINE_BYTES) patch.sent = await writeSent(ctx, p, p.sent);
  const timeline = [...p.timeline, e];
  if (p.eventNumber === undefined && timeline.length <= 48 && getConvexSize(timeline) <= INLINE_BYTES) {
    await ctx.db.patch(p._id, { ...patch, timeline });
    return;
  }
  const key = { workspaceId: p.workspaceId, pursuitId: p._id };
  if (p.eventNumber === undefined) {
    let number = -p.timeline.length;
    for (const entries of pagesOf(p.timeline, 48)) {
      await ctx.db.insert("pursuitEvents", { ...key, number, entries });
      number += entries.length;
    }
  }
  fitsPage(e, "This entry is too long for the timeline. Shorten it first.");
  const number = (p.eventNumber ?? 0) + 1;
  const kind = e.event === "status" ? e.status : e.event;
  await ctx.db.insert("pursuitEvents", { ...key, number, kind, at: e.at, active: e.event !== "snoozed", entries: [e] });
  await ctx.db.patch(p._id, { ...patch, eventNumber: number, eventCount: (p.eventCount ?? p.timeline.length) + 1, timeline: milestones({ ...p, ...patch }, timeline) });
}

// Undo may target an older page. Only the initial prefix (at most one old document) and indexed boundary events
// need reading to repair the affected milestones, regardless of how much history followed them.
export async function undoEvent(ctx: MutationCtx, p: Pursuit, event: "snoozed" | "followedUp" | "replied", at?: number) {
  const matches = (e: Entry) => (at === undefined || e.at === at) && (e.event === event || event === "replied" && e.status === "inConversation");
  const remove = (entries: Entry[]) => {
    const last = entries.findLastIndex(matches);
    return entries.filter((e, i) => event === "replied" ? !matches(e) : i !== last);
  };
  if (p.eventNumber === undefined) {
    const timeline = remove(p.timeline);
    return { timeline, ...(event === "followedUp" ? { changedAt: timeline.findLast((e) => e.event !== "snoozed")?.at ?? p.at } : {}) };
  }
  const byKind = (kind: string, from?: number) => ctx.db.query("pursuitEvents").withIndex("by_event", (q) => {
    const range = q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id).eq("kind", kind);
    return from === undefined ? range : range.gte("at", from);
  });
  const kinds = event === "replied" ? [event, "inConversation"] : [event];
  let eventCount = p.eventCount!;
  for (const kind of kinds) {
    const target = at === undefined ? await byKind(kind).order("desc").first() :
      await ctx.db.query("pursuitEvents").withIndex("by_event", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id)
        .eq("kind", kind).eq("at", at)).order("desc").first();
    if (target && matches(target.entries[0])) {
      await ctx.db.delete(target._id);
      eventCount--;
    }
  }
  const prefix = await ctx.db.query("pursuitEvents").withIndex("by_pursuit", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id).lt("number", 0)).collect();
  if (eventCount === p.eventCount || event === "replied") for (let i = prefix.length - 1; i >= 0; i--) {
    const page = prefix[i];
    if (!page.entries.some(matches)) continue;
    const entries = remove(page.entries);
    eventCount -= page.entries.length - entries.length;
    page.entries = entries;
    if (entries.length) await ctx.db.patch(page._id, { entries });
    else await ctx.db.delete(page._id);
    if (event !== "replied") break;
  }
  if (event === "snoozed") return { eventCount };
  const legacy = prefix.flatMap((r) => r.entries);
  const remaining = p.timeline.filter((e) => event === "replied" ? e.status !== "inConversation" : e.event !== "followedUp");
  if (event === "replied") {
    const first = legacy.find((e) => e.status === "inConversation") ?? (await byKind("inConversation").first())?.entries[0];
    if (first) remaining.push(first);
    return { eventCount, timeline: milestones(p, remaining.sort((a, b) => a.at - b.at)) };
  }
  const newer = new Map<number, Entry>();
  for (const since of [p.appliedAt, p.contactedAt, p.sent?.at]) {
    if (since === undefined) continue;
    const first = await byKind("followedUp", since).first();
    if (first) newer.set(first.number, first.entries[0]);
  }
  for (const row of await byKind("followedUp").order("desc").take(2)) newer.set(row.number, row.entries[0]);
  const latest = await ctx.db.query("pursuitEvents").withIndex("by_activity", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id).eq("active", true)).order("desc").first();
  const changedAt = latest?.at ?? legacy.findLast((e) => e.event !== "snoozed")?.at ?? p.at;
  const events = [...remaining, ...legacy.filter((e) => e.event === "followedUp"), ...newer.values()];
  return { eventCount, timeline: milestones(p, events.sort((a, b) => a.at - b.at)), changedAt };
}
