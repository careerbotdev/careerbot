import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { type ItemOf, itemsOf, STATUSES } from "./itemShapes";
import { chatJson } from "./metering";
import { replyOf, string } from "./replyJson";
import { tallyApproval } from "./tallies";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { jobsOfKind } from "./jobQueries";
import { syncSoon } from "./driveSoon";
import { rebindFact } from "./factRebind";
import { FACTS_OFF } from "./recordContext";
import { factsOn } from "./factsSwitch";

// Combine facts: two or more facts that tell one story (a fix and what it later became, a launch and its result) become
// one fact, in one wording that keeps every claim of each. Find duplicates suggests them; Combine asks for them on facts
// they pick. Either way it waits, on the first fact, for Combine or Keep separate. Combining approves the first fact in
// the combined wording, with all of their sources and history; the others are superseded into it and everything that
// cited them cites it, so a resume shows the story once.

type Fact = ItemOf<"fact">;
const COMBINE_SCHEMA = replyOf("combine", "facts", { text: string });

export const COMBINE_RULE = `A combined fact keeps every claim, number, name, timeframe and result of each fact it combines, says nothing that none of them says, and reads as one accomplishment: what they did, then what came of it. It stands on its own, with no "that" or "this" pointing at another fact. One sentence, two at most when it would run long.`;

const SYSTEM = `You combine facts from someone's career record that tell one story into one fact.

${COMBINE_RULE}

Reply with JSON only: {"facts":[{"text":"..."}]}, one fact.`;

// The facts to combine, in the caller's workspace: two or more, approved or awaiting review, all in one role or one
// project, oldest first (the first is the one that stays).
export async function storyFacts(ctx: QueryCtx, workspaceId: Id<"workspaces">, ids: Id<"items">[]) {
  const facts: Fact[] = [];
  for (const id of [...new Set(ids)]) {
    const f = await getInWorkspace(ctx, workspaceId, id);
    if (f?.kind !== "fact" || (f.status !== "approved" && f.status !== "proposed")) throw new ConvexError("A fact to combine isn’t in your record any more.");
    facts.push(f as Fact);
  }
  if (facts.length < 2) throw new ConvexError("Choose at least two facts to combine.");
  const place = (f: Fact) => (f.projectKey ? `p:${f.projectKey}` : `r:${f.roleKey ?? ""}`);
  if (new Set(facts.map(place)).size > 1) throw new ConvexError("Facts combine within one role or one project.");
  return facts.sort((a, b) => (a.status === b.status ? a._creationTime - b._creationTime : a.status === "approved" ? -1 : 1));
}

// Combine: ask for one wording of the facts they picked. It comes to Review as a combine to keep or not.
export const start = mutation({
  args: { ids: v.array(v.id("items")) },
  handler: async (ctx, { ids }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!factsOn()) throw new ConvexError(FACTS_OFF);
    const facts = await storyFacts(ctx, workspaceId, ids);
    // Combines of different facts run at the same time; one already writing any of these facts is enough.
    const picked = new Set(facts.map((f) => String(f._id)));
    const active = await jobsOfKind(ctx, workspaceId, "duplicates").filter((q) => q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused"))).collect();
    if (active.some((j) => (j.args?.combine as string[] | undefined)?.some((id) => picked.has(String(id))))) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "duplicates", args: { combine: facts.map((f) => f._id) }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("items")) },
  handler: async (ctx, { workspaceId, ids }) => (await storyFacts(ctx, workspaceId, ids)).map((f) => ({ id: f._id, text: f.data.text })),
});

// One suggestion per story: it replaces any the first fact had, and the other facts drop theirs and their duplicate flags.
export async function suggest(ctx: MutationCtx, workspaceId: Id<"workspaces">, ids: Id<"items">[], text: string) {
  const facts = await storyFacts(ctx, workspaceId, ids);
  const [lead, ...rest] = facts;
  await ctx.db.patch(lead._id, { data: { ...lead.data, combine: { ids: rest.map((f) => f._id), text: text.trim() }, combineDeclined: undefined } });
  for (const f of rest) if (f.data.combine || f.data.duplicateOf) await ctx.db.patch(f._id, { data: { ...f.data, combine: undefined, duplicateOf: undefined } });
}

export const save = internalMutation({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("items")), text: v.string() },
  handler: async (ctx, { workspaceId, ids, text }) => {
    if (!text.trim()) throw new Error("The model didn’t write a combined fact. Try again.");
    await suggest(ctx, workspaceId, ids, text);
    return { combined: ids.length };
  },
});

export async function runCombine(ctx: ActionCtx, job: Doc<"jobs">, ids: Id<"items">[]) {
  const facts = await ctx.runQuery(internal.combine.inputs, { workspaceId: job.workspaceId, ids });
  const choice = await modelFor(ctx, job.workspaceId, "duplicates");
  const reply = await chatJson<{ facts?: { text?: unknown }[] }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "duplicates",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: COMBINE_SCHEMA,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `The facts, which tell one story:\n${JSON.stringify(facts.map((f) => f.text))}` },
    ],
  });
  const text = String(reply.out.facts?.[0]?.text ?? "");
  const saved = await ctx.runMutation(internal.combine.save, { workspaceId: job.workspaceId, ids: facts.map((f) => f.id), text });
  return { ...saved, costUsd: reply.costUsd, model: reply.model };
}

// A fact's history, its first wording counting as read when it was never edited.
const history = (f: Fact) => (f.data.history?.length ? f.data.history : [{ text: f.data.text, how: "read" as const, at: 0 }]);

// Combine (from Review or the Record): the first fact takes the combined wording (theirs, when they edited it),
// approved, with every fact's sources and history; the others are superseded into it, and everything that cited them
// cites it, a resume's lines on them becoming one.
export const accept = mutation({
  args: { id: v.id("items"), text: v.optional(v.string()) },
  handler: async (ctx, { id, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const lead = await getInWorkspace(ctx, workspaceId, id);
    if (lead?.kind !== "fact" || !lead.data.combine) throw new ConvexError("Nothing to combine.");
    const facts = await storyFacts(ctx, workspaceId, [lead._id, ...lead.data.combine.ids]);
    const kept = facts.find((f) => f._id === lead._id)!;
    const rest = facts.filter((f) => f._id !== lead._id);
    const wording = (text ?? kept.data.combine!.text).trim();
    if (!wording) throw new ConvexError("The combined fact needs words.");
    const undoCombine = { text: kept.data.text, status: kept.status, sources: kept.sources.length, history: kept.data.history?.length ?? 0, merged: rest.map((f) => ({ id: f._id, status: f.status })) };
    const merged = { text: wording, how: "merged" as const, note: rest.map((f) => f.data.text).join(" "), at: Date.now() };
    await ctx.db.patch(kept._id, {
      status: "approved",
      sources: [...kept.sources, ...rest.flatMap((f) => f.sources)],
      data: { ...kept.data, text: wording, edited: text !== undefined || kept.data.edited, combine: undefined, duplicateOf: undefined, undoCombine, history: [...history(kept), ...rest.flatMap(history), merged] },
    });
    await tallyApproval(ctx, kept, "approved");
    // Approved insights on any of these facts come back to Review: two of them may now tell the same story.
    const ids = new Set(facts.map((f) => String(f._id)));
    for (const i of await itemsOf(ctx, workspaceId, "insight", "approved"))
      if (i.data.factIds.some((x) => ids.has(x))) await ctx.db.patch(i._id, { data: { ...i.data, afterCombine: kept._id } });
    for (const f of rest) {
      await ctx.db.patch(f._id, { status: "superseded", data: { ...f.data, combine: undefined, duplicateOf: undefined, mergedInto: kept._id } });
      await tallyApproval(ctx, f, "superseded");
      await rebindFact(ctx, workspaceId, String(f._id), String(kept._id), wording);
      for (const status of STATUSES)
        for (const c of await itemsOf(ctx, workspaceId, "context", status))
          if (c.data.factId === f._id) await ctx.db.patch(c._id, { data: { ...c.data, factId: kept._id } });
    }
    await syncSoon(ctx, workspaceId);
  },
});

// They're separate: the suggestion goes, and the facts are remembered as different, never suggested together again.
// The first fact keeps what was declined, for the turned-down list and Undo (reopen).
export const keepSeparate = mutation({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const lead = await getInWorkspace(ctx, workspaceId, id);
    if (lead?.kind !== "fact" || !lead.data.combine) throw new ConvexError("Nothing to combine.");
    const declined = lead.data.combine;
    const ids = [lead._id, ...declined.ids];
    for (const fid of ids) {
      const f = fid === lead._id ? lead : await getInWorkspace(ctx, workspaceId, fid);
      if (f?.kind !== "fact") continue;
      const apart = [...new Set([...(f.data.keptApart ?? []), ...ids.filter((x) => x !== fid)])];
      await ctx.db.patch(f._id, { data: { ...f.data, keptApart: apart, ...(f._id === lead._id ? { combine: undefined, combineDeclined: declined } : {}) } });
    }
  },
});

// Undo Keep separate (or Restore from the turned-down list): the combine waits again on the first fact, and its facts
// are no longer kept apart from each other.
export const reopen = mutation({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const lead = await getInWorkspace(ctx, workspaceId, id);
    if (lead?.kind !== "fact" || !lead.data.combineDeclined) throw new ConvexError("Nothing to restore.");
    const declined = lead.data.combineDeclined;
    const facts = await storyFacts(ctx, workspaceId, [lead._id, ...declined.ids]);
    const ids = new Set(facts.map((f) => String(f._id)));
    for (const f of facts) {
      const keptApart = (f.data.keptApart ?? []).filter((x) => !ids.has(x));
      await ctx.db.patch(f._id, { data: { ...f.data, keptApart, ...(f._id === lead._id ? { combine: declined, combineDeclined: undefined } : {}) } });
    }
  },
});

// Undo Combine: the first fact gets its wording, status, sources and history back, and the others come back as they
// were. What was pointed at the first fact stays with it, so lines a resume made one stay one, a line in the combined
// wording resting on all of the facts again.
export const undo = mutation({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const kept = await getInWorkspace(ctx, workspaceId, id);
    if (kept?.kind !== "fact" || !kept.data.undoCombine) throw new ConvexError("Nothing to undo.");
    const u = kept.data.undoCombine;
    const text = kept.data.text;
    const keptHistory = kept.data.history?.slice(0, u.history);
    await ctx.db.patch(kept._id, {
      status: u.status,
      sources: kept.sources.slice(0, u.sources),
      data: { ...kept.data, text: u.text, undoCombine: undefined, history: keptHistory?.length ? keptHistory : undefined, combine: { ids: u.merged.map((m) => m.id), text } },
    });
    await tallyApproval(ctx, kept, u.status);
    for (const m of u.merged) {
      const f = await getInWorkspace(ctx, workspaceId, m.id);
      if (f?.kind !== "fact" || f.data.mergedInto !== kept._id) continue;
      await ctx.db.patch(f._id, { status: m.status, data: { ...f.data, mergedInto: undefined } });
      await tallyApproval(ctx, f, m.status);
    }
    const all = [String(kept._id), ...u.merged.map((m) => String(m.id))];
    // Every line and insight on the first fact rests on all of them again: since the combine, any of them may say what
    // the others do.
    const widen = (ids: string[]) => (ids.includes(String(kept._id)) ? [...new Set([...ids, ...all])] : ids);
    const back = <B extends { factIds: string[] }>(bullets: B[]) => bullets.map((b) => ({ ...b, factIds: widen(b.factIds) }));
    for (const i of await itemsOf(ctx, workspaceId, "insight", "approved"))
      if (i.data.factIds.includes(String(kept._id))) await ctx.db.patch(i._id, { data: { ...i.data, factIds: widen(i.data.factIds) } });
    for (const status of STATUSES)
      for (const d of await itemsOf(ctx, workspaceId, "direction", status)) {
        const t = d.data.detail;
        const on = (ids?: string[]) => !!ids?.includes(String(kept._id));
        if (!on(d.data.evidence) && !t?.carriesOver.some((x) => on(x.factIds)) && !t?.reframe.some((x) => on(x.factIds))) continue;
        const wide = <X extends { factIds: string[] }>(xs: X[]) => xs.map((x) => ({ ...x, factIds: widen(x.factIds) }));
        await ctx.db.patch(d._id, { data: { ...d.data, ...(d.data.evidence ? { evidence: widen(d.data.evidence) } : {}), ...(t ? { detail: { ...t, carriesOver: wide(t.carriesOver), reframe: wide(t.reframe) } } : {}) } });
      }
    for (const r of await ctx.db.query("resumes").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()) {
      if (r.requirements?.some((x) => x.factIds.includes(String(kept._id)))) await ctx.db.patch(r._id, { requirements: r.requirements.map((x) => ({ ...x, factIds: widen(x.factIds) })) });
      if (!r.doc || ![...r.doc.experience, ...(r.doc.projects ?? [])].some((e) => e.bullets.some((b) => b.factIds.includes(String(kept._id))))) continue;
      await ctx.db.patch(r._id, { doc: { ...r.doc, experience: r.doc.experience.map((e) => ({ ...e, bullets: back(e.bullets) })), ...(r.doc.projects ? { projects: r.doc.projects.map((p) => ({ ...p, bullets: back(p.bullets) })) } : {}) } });
    }
    await syncSoon(ctx, workspaceId);
  },
});

// An insight on facts that were combined, kept as it is: it leaves Review. (Taking it out is Record review's reject.)
export const keepInsight = mutation({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const i = await getInWorkspace(ctx, workspaceId, id);
    if (i?.kind !== "insight" || !i.data.afterCombine) throw new ConvexError("Nothing to keep.");
    await ctx.db.patch(i._id, { data: { ...i.data, afterCombine: undefined } });
  },
});

// Undo Keep as is: the insight comes back to Review, on the fact it was combined into.
export const reopenInsight = mutation({
  args: { id: v.id("items"), lead: v.id("items") },
  handler: async (ctx, { id, lead }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const i = await getInWorkspace(ctx, workspaceId, id);
    const f = await getInWorkspace(ctx, workspaceId, lead);
    if (i?.kind !== "insight" || f?.kind !== "fact") throw new ConvexError("That insight isn’t in your record any more.");
    await ctx.db.patch(i._id, { data: { ...i.data, afterCombine: f._id } });
  },
});
