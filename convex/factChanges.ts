import { ConvexError, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { syncSoon } from "./driveSoon";
import { itemsOf } from "./itemShapes";
import { jobsOfKind } from "./jobQueries";
import { chatJson } from "./metering";
import { number, replyOf, string } from "./replyJson";
import { change, letterOf, letterText } from "./pursuits";
import { answersOf, writeAnswers } from "./pursuitHistory";
import { pursuitHref } from "./pursuitSteps";
import { backgroundNarratives, claimSources, passageIn, STORY_QUOTES } from "./recordContext";
import { aimOf, currentOf, postingName, storiesOf, voiceOf } from "./resume";
import { tasteOf } from "./taste";
import type { Basis } from "./resumeBasis";
import { type Bullet, type BulletScope, type ResumeDoc, bulletKey, citeStatus, isScoped, type StoriesNow, type StoryMarks, storyMarks, type StorySource, storySource, scopedWords, toPlain, wordsFor } from "./resumeDoc";
import { DOCUMENT_HONESTY, draftMessages, letterStyle, OUTREACH_STYLE, PLAIN_LANGUAGE, QUOTE_RULE, resumeStyle, type Voice } from "./writingGuides";
import { resolveStyle } from "./styleReferences";
import type { StyleBlock } from "./styleReferenceRules";
import { getInWorkspace, requireWorkspace } from "./workspaces";

// Story changes flow to documents. A line quotes the stories it rests on, each at the version it was written from. Once
// one of those stories has a newer version (even when every quote is still in it: the words around them may change what
// they mean), or is rejected or deleted, the line is out of date. It's offered a line-level update, never a rewrite: on
// their ask, one paid call rewrites only those lines from the whole story as it reads now (with the version it was
// written from beside it), quoting it again, and the result waits to be applied or discarded. A line in their own words
// stays theirs unless they choose the new one. Documents frozen as sent (a pursuit past Preparing keeps its resume,
// letter and answers as sent) are left alone; applying syncs Google Drive like any change. Lines from before stories
// were the record (citing facts) are never flagged here.

export const target = v.union(
  v.object({ kind: v.literal("resume"), id: v.id("resumes") }),
  v.object({ kind: v.literal("letter"), id: v.id("letters") }),
  v.object({ kind: v.literal("answers"), id: v.id("pursuits") }),
);
export type Target = Infer<typeof target>;
const keyOf = (t: Target) => `${t.kind}:${t.id}`;

export type LineChange = "edited" | "rejected";

// A document's line: its words (CareerBot's), the passages it quotes, their own words for it, and the story versions
// those words hold (a line in their own words takes its stories as they read when they wrote the words).
type Place = BulletScope;
type Line = Place & { text: string; factIds: string[]; sources?: StorySource[]; theirs?: string; held?: StoryMarks };
// slot: a base or direction resume's place ("base" or its direction), where Resume updates lists it too.
type Loaded = { target: Target; workspaceId: Id<"workspaces">; lines: Line[]; basis?: Basis; name: string; href: string; slot?: string; context: string; resume?: Doc<"resumes">; letter?: Doc<"letters">; pursuit?: Doc<"pursuits"> };

// ---- Which lines a story change leaves out of date (pure) ----

// A story a stale line cites: the version it cites and the one it has now (null: rejected or deleted), with the
// passages it quotes and those no longer in the story as it reads now.
export type Cited = { id: Id<"narratives">; title: string; kind: string; cited: number; now: number | null; quotes: string[]; gone: string[] };
export type Stale = { index: number; text: string; theirs: string | null; sources: StorySource[]; change: LineChange; stories: Cited[] };
// Their stories as they are now: version and rejection (`now`, resume.storiesOf), and each one's title, kind and words.
export type Told = { now: StoriesNow; stories: Map<string, { title: string; kind: string; body: string }> };

// The lines citing a story rejected or deleted, or with a newer version than the line holds; rejected wins. A line
// citing a note folded into a job's story rests on a changed story too: that job's story, which holds the note's words
// now, is listed with it, so an update writes the line from the story as it reads now.
export function staleLines(lines: Line[], told: Told): Stale[] {
  return lines.flatMap((l, index) => {
    const status = citeStatus(l.sources, told.now, l.held);
    if (status === "ok") return [];
    const held = new Map((l.held ?? []).map((m) => [String(m.narrativeId), m.version]));
    const cited = (id: string, version: number, quotes: string[]): Cited => {
      const n = told.now.get(id);
      const live = n && !n.rejected ? n : null;
      const words = told.stories.get(id);
      return { id: id as Id<"narratives">, title: words?.title ?? "A deleted story", kind: words?.kind ?? "career", cited: version, now: live ? live.version : null, quotes, gone: quotes.filter((q) => !live || !words || passageIn(words.body, q) === null) };
    };
    const stories = (l.sources ?? []).flatMap((s): Cited[] => {
      const id = String(s.narrativeId);
      const into = told.now.get(id)?.foldedInto;
      const job = into ? told.now.get(into) : undefined;
      return [cited(id, held.get(id) ?? s.version, s.quotes), ...(into && job && !job.rejected ? [cited(into, job.version, s.quotes)] : [])];
    });
    return [{ index, text: l.text, theirs: l.theirs ?? null, sources: l.sources ?? [], change: status, stories }];
  });
}

// ---- Documents ----

const placedBullets = (doc: ResumeDoc): { b: Bullet; at: Place }[] => [
  ...(doc.highlights ?? []).map((b) => ({ b, at: { highlights: true as const } as Place })),
  ...doc.experience.flatMap((e) => e.bullets.map((b) => ({ b, at: { roleKey: e.roleKey } as Place }))),
  ...(doc.projects ?? []).flatMap((p) => p.bullets.map((b) => ({ b, at: { projectKey: p.projectKey } as Place }))),
];

// Older unscoped edits applied to every matching sentence. Preserve those choices per entry before renaming one.
function scopedChoices<T extends Place & { text: string }>(choices: T[] | undefined, entries: { b: Bullet; at: Place }[]): T[] {
  const by = new Map<string, T>();
  for (const choice of choices ?? []) {
    if (isScoped(choice)) continue;
    for (const { b, at } of entries) if (b.text === choice.text) by.set(bulletKey(at, b.text), { ...choice, ...at });
  }
  for (const choice of choices ?? []) if (isScoped(choice)) by.set(bulletKey(choice, choice.text), choice);
  return [...by.values()];
}

const pursuitOfPosting = (ctx: QueryCtx, workspaceId: Id<"workspaces">, postingId: Id<"postings">) =>
  ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", postingId)).first();

// A document that can take a line update, with its lines; null when it's gone, not the one in use (an older resume
// version, a letter with a newer version) or frozen as sent.
async function load(ctx: QueryCtx, workspaceId: Id<"workspaces">, t: Target, details = true): Promise<Loaded | null> {
  if (t.kind === "resume") {
    const r = await getInWorkspace(ctx, workspaceId, t.id);
    if (!r?.doc || r.discarded || r.toReview) return null;
    let name: string;
    let href: string;
    if (r.posting === undefined) {
      if ((await currentOf(ctx, workspaceId, r.directionId))?._id !== r._id) return null;
      const d = details && r.directionId ? await getInWorkspace(ctx, workspaceId, r.directionId) : null;
      name = d?.kind === "direction" ? `${d.data.name} resume` : "Base resume";
      href = `/resumes?resume=${r.directionId ?? "base"}`;
    } else {
      const p = r.postingId ? await pursuitOfPosting(ctx, workspaceId, r.postingId) : null;
      if (p?.sent?.resumeId === r._id) return null;
      const n = details ? await postingName(ctx, workspaceId, r) : { title: "", company: "" };
      name = `${n.company ? `${n.title}, ${n.company}` : n.title} resume`;
      href = `/resumes?resume=${r._id}`;
    }
    // A line in their own words holds its stories as they read when they wrote the words.
    const lines = placedBullets(r.doc).map(({ b, at: place }) => {
      const w = wordsFor(r.layout?.words, b.text, place);
      const sources = w?.sources ?? b.sources;
      return { ...place, text: b.text, factIds: b.factIds, ...(sources ? { sources } : {}), ...(w ? { theirs: w.to } : {}), ...(w?.stories ? { held: w.stories } : {}) };
    });
    const slot = r.posting === undefined ? (r.directionId ?? "base") : undefined;
    return { target: t, workspaceId, lines, ...(r.writtenFrom ? { basis: r.writtenFrom } : {}), name, href, ...(slot ? { slot } : {}), context: details ? toPlain(r.doc) : "", resume: r };
  }
  if (t.kind === "letter") {
    const l = await getInWorkspace(ctx, workspaceId, t.id);
    const p = l && (await getInWorkspace(ctx, workspaceId, l.pursuitId));
    if (!l || !p || p.sent || (await letterOf(ctx, p._id))?._id !== l._id) return null;
    const lines = l.paragraphs.map((x) => ({ text: x.text, factIds: x.factIds, ...(x.sources ? { sources: x.sources } : {}) }));
    return { target: t, workspaceId, lines, name: `Cover letter for ${p.title}, ${p.company}`, href: pursuitHref({ id: p._id, postingId: p.postingId }), context: details ? letterText(l) : "", letter: l, pursuit: p };
  }
  const p = await getInWorkspace(ctx, workspaceId, t.id);
  if (!p || p.sent) return null;
  const answers = await answersOf(ctx, p);
  p.answers = answers;
  const lines = answers.map((a) => ({ text: a.answer, factIds: a.factIds, ...(a.sources ? { sources: a.sources } : {}) }));
  return { target: t, workspaceId, lines, name: `Answers for ${p.title}, ${p.company}`, href: pursuitHref({ id: p._id, postingId: p.postingId }), context: details ? answers.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n\n") : "", pursuit: p };
}

// Their stories as they are now, with their words.
async function toldOf(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<Told> {
  const { now, all } = await storiesOf(ctx, workspaceId);
  return { now, stories: new Map(all.map((n) => [String(n._id), { title: n.title, kind: n.kind, body: n.body }])) };
}

const updateOf = (ctx: QueryCtx, workspaceId: Id<"workspaces">, t: Target) =>
  ctx.db.query("lineUpdates").withIndex("by_target", (q) => q.eq("workspaceId", workspaceId).eq("target", keyOf(t))).unique();

const writing = (j: Doc<"jobs">) => j.kind === "lineUpdate" && (j.status === "queued" || j.status === "running" || j.status === "paused");
async function runsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return jobsOfKind(ctx, workspaceId, "lineUpdate").collect();
}
const runFor = (runs: Doc<"jobs">[], t: Target) => runs.find((j) => j.args?.target && keyOf(j.args.target as Target) === keyOf(t));

// A document's lines resting on changed stories, the update waiting to be applied, and its last run. Null when the
// document can't take one (gone, not the one in use, or sent).
export const forDocument = query({
  args: { target },
  handler: async (ctx, { target: t }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const doc = await load(ctx, workspaceId, t);
    if (!doc) return null;
    const told = await toldOf(ctx, workspaceId);
    const update = await updateOf(ctx, workspaceId, t);
    const run = runFor(await runsOf(ctx, workspaceId), t);
    return {
      stale: staleLines(doc.lines, told),
      update: update ? { at: update.at, lines: update.lines.map(({ before, theirs, change, text, use, sources }) => ({ before, theirs: theirs ?? null, change, text, use, sources: sources ?? [] })) } : null,
      // Their stories by id, for each line's Built on.
      stories: Object.fromEntries([...told.stories].map(([id, s]) => [id, { title: s.title, kind: s.kind }])),
      run: run ? { status: run.status, error: run.error ?? null } : null,
    };
  },
});

// Share document eligibility and stale-line checks with the count, without reading jobs, waiting line updates or
// posting/company names for navigation.
async function staleDocumentsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, details: boolean) {
  const targets: Target[] = [];
  const directions = await itemsOf(ctx, workspaceId, "direction", "approved");
  for (const directionId of [undefined, ...directions.map((d) => d._id)]) {
    const r = await currentOf(ctx, workspaceId, directionId);
    if (r?.doc) targets.push({ kind: "resume", id: r._id });
  }
  const pursuits = await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
  for (const p of pursuits.filter((x) => x.status !== "closed" && !x.sent)) {
    // With no open role it uses its direction's resume, already among the resumes above.
    const r = p.postingId ? (p.resumeId ?? (await ctx.db.query("resumes").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", p.postingId)).order("desc").first())?._id) : undefined;
    if (r) targets.push({ kind: "resume", id: r });
    const l = await letterOf(ctx, p._id);
    if (l) targets.push({ kind: "letter", id: l._id });
    if (p.answerCount || p.answers?.length) targets.push({ kind: "answers", id: p._id });
  }
  const docs = await Promise.all(targets.map((t) => load(ctx, workspaceId, t, details)));
  const told = await toldOf(ctx, workspaceId);
  return docs.flatMap((doc) => {
    if (!doc) return [];
    const stale = staleLines(doc.lines, told);
    return stale.length ? [{ doc, stale }] : [];
  });
}

// One slot per stale document, including null for tailored resumes, letters and answers. Keep duplicates: Today
// lists each eligible document, while base/direction slots are combined with Resume updates in the browser.
export const slots = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return (await staleDocumentsOf(ctx, workspaceId, false)).map(({ doc }) => doc.slot ?? null);
  },
});

// Every document in use resting on a changed story, with its line count and update state, for the Today screen.
export const documents = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const docs = await staleDocumentsOf(ctx, workspaceId, true);
    const runs = await runsOf(ctx, workspaceId);
    const out = [];
    for (const { doc: d, stale } of docs) {
      const run = runFor(runs, d.target);
      out.push({
        target: d.target,
        slot: d.slot ?? null,
        name: d.name,
        href: d.href,
        lines: stale.length,
        rejected: stale.some((s) => s.change === "rejected"),
        waiting: !!(await updateOf(ctx, workspaceId, d.target)),
        writing: !!run && writing(run),
      });
    }
    return out;
  },
});

// Update lines: one paid call rewrites the lines resting on changed stories (runLineUpdate), to apply or discard. One
// at a time per document.
export const update = mutation({
  args: { target },
  handler: async (ctx, { target: t }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const doc = await load(ctx, workspaceId, t);
    if (!doc) throw new ConvexError(t.kind === "resume" ? "Only the resume in use can be updated, before it's sent." : "It was sent as it is.");
    if (!staleLines(doc.lines, await toldOf(ctx, workspaceId)).length) throw new ConvexError("No line rests on a changed story.");
    if ((await runsOf(ctx, workspaceId)).some((j) => writing(j) && keyOf(j.args.target as Target) === keyOf(t))) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "lineUpdate", args: { target: t }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// What a run reads: the document as it stands (for its voice), its lines resting on changed stories, and each cited
// story whole as it reads now, with its words at the version the line cites (narrativeVersions) for context.
export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), target },
  handler: async (ctx, { workspaceId, target: t }) => {
    const doc = await load(ctx, workspaceId, t);
    if (!doc) return null;
    const told = await toldOf(ctx, workspaceId);
    const stale = staleLines(doc.lines, told);
    const ids = [...new Set(stale.flatMap((s) => s.stories.map((c) => String(c.id))))];
    const stories = (await backgroundNarratives(ctx, workspaceId)).filter((s) => ids.includes(s.id));
    const was: Record<string, string> = {};
    for (const s of stale)
      for (const c of s.stories) {
        const key = `${c.id}:${c.cited}`;
        if (key in was || c.cited === c.now || !stories.some((s) => s.id === c.id)) continue;
        const old = await ctx.db.query("narrativeVersions").withIndex("by_narrative", (q) => q.eq("narrativeId", c.id).eq("version", c.cited)).first();
        if (old) was[key] = old.body;
      }
    // The document's own voice: the one a resume was written in, else (a tailored one, or an older version) the one
    // set for it now; a letter's own, else the record's.
    const settings = await ctx.db.query("resumeSettings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    const voice: Voice =
      "resume" in doc && doc.resume
        ? ((doc.resume.writtenFrom?.voice as Voice | undefined) ?? voiceOf(settings, doc.resume.directionId).voice)
        : "letter" in doc && doc.letter?.voice
          ? doc.letter.voice
          : voiceOf(settings, undefined).record;
    // Preserve style on resume line updates only when the resume itself was written with a style reference (never on letters/answers).
    const styleBlock: StyleBlock | null =
      t.kind === "resume" && "resume" in doc && doc.resume && (!doc.resume.writtenFrom || !!doc.resume.writtenFrom.style)
        ? (await resolveStyle(ctx, workspaceId, doc.resume.directionId)).block
        : null;
    const directionId = doc.resume?.directionId ?? doc.pursuit?.directionId;
    const aim = directionId ? aimOf(await getInWorkspace(ctx, workspaceId, directionId)) : null;
    return { name: doc.name, context: doc.context, stale: stale.map((s) => {
      const { roleKey, projectKey, highlights } = doc.lines[s.index];
      return { ...s, roleKey, projectKey, highlights };
    }), stories, was, voice, styleBlock, aim, taste: await tasteOf(ctx, workspaceId) };
  },
});

// In the document's own voice; a line keeps its own voice and length either way.
export const LINE_UPDATE_PROMPT = (kind: Target["kind"], voice?: Voice, style: StyleBlock | null = null) => `You update lines of someone's ${kind === "resume" ? "resume" : kind === "letter" ? "cover letter" : "answers to application questions"} after a story they rest on changed: they edited it, or took it out of their record. Each line comes with the passages it quoted and, for each story it rests on, how it read when the line was written and how it reads now (or that it was rejected and is no longer part of their record).

Read each story whole as it reads now, and rewrite each line so it says what that story says now, changing as few words as you can and keeping its voice and length. Take out anything that rested on a rejected story or on words the story no longer says; never add a claim, number, tool or title the stories don't have. A line that still reads true gets its words back unchanged. ${kind === "answers" ? "An answer always keeps an answer: rewrite it without what no longer stands rather than leaving it empty." : "When nothing is left for the line to say, reply with an empty text: the line goes."}
${QUOTE_RULE} Quote only the stories as they read now.

${kind === "resume" ? resumeStyle(voice, style) : kind === "letter" ? letterStyle(voice) : `${OUTREACH_STYLE}\n${DOCUMENT_HONESTY}`}
${PLAIN_LANGUAGE}

Reply with JSON only: {"lines": [{"index": 0, "text": "...", "quotes": [{"story": "...", "quote": "..."}]}]}, one for each line by its index.`;
export const LINE_UPDATE_SCHEMA = replyOf("line_update", "lines", { index: number, text: string, quotes: STORY_QUOTES });

// One call through the metered chat path, with the model for writing resumes (a resume) or cover letters (a letter,
// answers). Every line comes back quoting the stories as they read now (citedIn checks each quote); a resume line left
// resting on none goes. Saves the update to apply or discard (save).
export async function runLineUpdate(ctx: ActionCtx, job: Doc<"jobs">) {
  const { target: t } = job.args as { target: Target };
  const input = await ctx.runQuery(internal.factChanges.inputs, { workspaceId: job.workspaceId, target: t });
  if (!input) throw new Error("It was sent or has a new version since.");
  if (!input.stale.length) throw new Error("No line rests on a changed story.");
  const choice = await modelFor(ctx, job.workspaceId, t.kind === "resume" ? "resume" : "letter");
  const lines = input.stale.map((s, index) => ({
    index,
    text: s.text,
    quoted: s.stories.flatMap((c) => c.now === null ? [] : c.quotes.filter((q) => !c.gone.includes(q))),
    stories: s.stories.map((c) => (c.now === null ? { story: c.id, title: c.title, rejected: true } : { story: c.id, title: c.title, ...(input.was[`${c.id}:${c.cited}`] !== undefined ? { then: input.was[`${c.id}:${c.cited}`] } : {}) })),
  }));
  const reply = await chatJson<{ lines?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "line update",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: LINE_UPDATE_SCHEMA,
    messages: draftMessages(
      input,
      LINE_UPDATE_PROMPT(t.kind, input.voice, input.styleBlock),
      `${input.name} as it stands:\n${input.context}\n\nThe stories as they read now (cite them by id):\n${JSON.stringify(input.stories.map(({ id, title, kind, body }) => ({ id, title, kind, body })))}\n\nThe lines to update:\n${JSON.stringify(lines)}`,
    ),
  });
  const out = reply.out;
  const byIndex = new Map<number, { text: string; quotes: unknown }>();
  for (const x of Array.isArray(out.lines) ? (out.lines as Record<string, unknown>[]) : []) {
    if (typeof x?.index !== "number" || typeof x.text !== "string") continue;
    byIndex.set(x.index, { text: x.text.trim(), quotes: x.quotes });
  }
  if (!byIndex.size) throw new Error("The reply had no lines. Try again.");
  const updated = input.stale.map((s, i) => {
    // A line quotes only the stories it rested on that still stand, as they read now.
    const own = input.stories.filter((n) => s.stories.some((c) => String(c.id) === String(n.id)));
    const got = byIndex.get(i);
    if (!got || (!got.text && t.kind === "answers")) throw new ConvexError("An update is missing. Try again or edit it yourself.");
    const text = got.text;
    const sources = text ? claimSources(own, got.quotes, t.kind === "resume" ? { text, at: s } : {}) : [];
    return { before: s.text, ...(t.kind === "resume" ? { entry: bulletKey(s, s.text) } : {}), cited: [], ...(s.theirs !== null ? { theirs: s.theirs } : {}), change: s.change, text, factIds: [], ...(text && sources.length ? { sources } : {}), use: s.theirs === null };
  });
  // The versions the new lines were written from; a story rejected then is held at -1, so it standing again by Apply
  // refuses too.
  const live = new Map(input.stories.map((s) => [String(s.id), s.version]));
  const cited = [...new Set(input.stale.flatMap((s) => s.stories.map((c) => String(c.id))))];
  const stories = cited.map((id) => ({ narrativeId: id as Id<"narratives">, version: live.get(id) ?? -1 }));
  await ctx.runMutation(internal.factChanges.save, { runId: job._id, workspaceId: job.workspaceId, target: t, lines: updated, stories });
  return { lines: updated.length, costUsd: reply.costUsd, model: reply.model };
}

const updatedLine = v.object({
  before: v.string(),
  entry: v.optional(v.string()),
  cited: v.array(v.string()),
  theirs: v.optional(v.string()),
  change: v.union(v.literal("edited"), v.literal("rejected")),
  text: v.string(),
  factIds: v.array(v.string()),
  sources: v.optional(v.array(storySource)),
  use: v.boolean(),
});

function checkVersions(held: StoryMarks | undefined, now: StoriesNow): asserts held is StoryMarks {
  if (!held || held.some((m) => {
    const n = now.get(m.narrativeId);
    return (n && !n.rejected && !n.foldedInto ? n.version : -1) !== m.version;
  })) throw new ConvexError("A story changed since these lines were written. Update them again.");
}

// The update, replacing any earlier one waiting for the same document. A retried run saves nothing twice.
export const save = internalMutation({
  args: { runId: v.id("jobs"), workspaceId: v.id("workspaces"), target, lines: v.array(updatedLine), stories: storyMarks },
  handler: async (ctx, { runId, workspaceId, target: t, lines, stories }) => {
    const old = await updateOf(ctx, workspaceId, t);
    if (old?.runId === runId) return;
    checkVersions(stories, (await storiesOf(ctx, workspaceId)).now);
    if (old) await ctx.db.delete(old._id);
    await ctx.db.insert("lineUpdates", { workspaceId, target: keyOf(t), runId, lines, marks: [], stories, at: Date.now() });
  },
});

async function waitingFor(ctx: MutationCtx, t: Target) {
  const { workspaceId } = await requireWorkspace(ctx);
  const u = await updateOf(ctx, workspaceId, t);
  if (!u) throw new ConvexError("Nothing waits to be applied.");
  return { workspaceId, u };
}

// Use the new line for one in their own words (true), or keep their words (false).
export const setUse = mutation({
  args: { target, index: v.number(), use: v.boolean() },
  handler: async (ctx, { target: t, index, use }) => {
    const { u } = await waitingFor(ctx, t);
    if (!u.lines[index]) throw new Error("Not found.");
    await ctx.db.patch(u._id, { lines: u.lines.map((l, i) => (i === index ? { ...l, use } : l)) });
  },
});

// Discard the update: the lines stay as they are, still offered an update.
export const discard = mutation({
  args: { target },
  handler: async (ctx, { target: t }) => {
    const { u } = await waitingFor(ctx, t);
    await ctx.db.delete(u._id);
  },
});

type Updated = Doc<"lineUpdates">["lines"][number];
type Cites = { text: string; factIds: string[]; sources?: StorySource[] };

// What a line becomes: the new words quoting the stories as they read now, or (a line in their own words they keep)
// exactly as it is, still resting on the same versions so it stays flagged until they edit their words; null when it
// goes.
function nextOf(l: Cites, u: Updated): Cites | null {
  if (u.theirs !== undefined && !u.use) return l;
  return u.text ? { text: u.text, factIds: [], ...(u.sources?.length ? { sources: u.sources } : {}) } : null;
}

// Apply the update: only the lines it rewrote change (a line in their own words only when they chose the new one),
// each document in its own way: a resume in place (its pins, hides and own words follow the line), a cover letter as a
// new version, answers in place. A base or direction resume also takes the stories as they read now into what it was
// written from, so Resume updates doesn't offer a rewrite for the same change. Refused, changing nothing, when a story
// the new lines were written from has a newer version since, or was rejected or deleted. Google Drive syncs soon after.
export const apply = mutation({
  args: { target },
  handler: async (ctx, { target: t }) => {
    const { workspaceId, u } = await waitingFor(ctx, t);
    const doc = await load(ctx, workspaceId, t);
    if (!doc) throw new ConvexError("It was sent or has a new version since. Update its lines again.");
    const { now } = await toldOf(ctx, workspaceId);
    checkVersions(u.stories, now);
    // Only lines resting on a changed story now take an update: the same words elsewhere, on unchanged stories, stay.
    const find = (l: Cites, held?: StoryMarks, entry?: string) => (citeStatus(l.sources, now, held) === "ok" ? undefined : u.lines.find((x) => l.text === x.before && (!x.entry || x.entry === entry)));

    if (t.kind === "resume") {
      const r = doc.resume!;
      const rDoc = r.doc!;
      // CareerBot's words that changed (null: the line went), and lines whose own words give way to the new line.
      const renamed = new Map<string, string | null>();
      const theirsGo = new Set<string>();
      const entries = placedBullets(rDoc);
      const each = (bullets: Bullet[], at: Place) =>
        bullets.flatMap((b) => {
          const key = bulletKey(at, b.text);
          const word = wordsFor(r.layout?.words, b.text, at);
          const x = find(word?.sources ? { ...b, sources: word.sources } : b, word?.stories, key);
          if (!x) return [b];
          const next = nextOf(b, x);
          if (next?.text !== b.text) renamed.set(key, next?.text ?? null);
          if (x.theirs !== undefined && x.use) theirsGo.add(key);
          if (!next) return [];
          const { sources: _, ...rest } = b;
          return [{ ...rest, ...next }];
        });
      const next: ResumeDoc = {
        ...rDoc,
        ...(rDoc.highlights ? { highlights: each(rDoc.highlights, { highlights: true }) } : {}),
        experience: rDoc.experience.map((e) => ({ ...e, bullets: each(e.bullets, { roleKey: e.roleKey }) })),
        ...(rDoc.projects ? { projects: rDoc.projects.map((p) => ({ ...p, bullets: each(p.bullets, { projectKey: p.projectKey }) })).filter((p) => p.bullets.length) } : {}),
      };
      const layout = r.layout && {
        ...r.layout,
        ...(r.layout.bullets ? { bullets: scopedChoices(r.layout.bullets, entries).flatMap((b) => {
          const key = bulletKey(b, b.text);
          return !renamed.has(key) ? [b] : renamed.get(key) ? [{ ...b, text: renamed.get(key)! }] : [];
        }) } : {}),
        ...(r.layout.words ? { words: scopedWords(rDoc, r.layout.words).filter((w) => {
          const key = bulletKey(w, w.text);
          return !theirsGo.has(key) && !renamed.has(key);
        }) } : {}),
      };
      const standing = u.stories.filter((m) => m.version >= 0);
      const updated = new Map(standing.map((m) => [String(m.narrativeId), String(m.version)]));
      const writtenFrom = r.writtenFrom?.stories
        ? { writtenFrom: { ...r.writtenFrom, stories: [...r.writtenFrom.stories.map((s) => (updated.has(String(s.id)) ? { ...s, mark: updated.get(String(s.id))! } : s)), ...standing.filter((m) => !r.writtenFrom!.stories!.some((s) => String(s.id) === String(m.narrativeId))).map((m) => ({ id: m.narrativeId, mark: String(m.version) }))] } }
        : {};
      await ctx.db.patch(r._id, { doc: next, ...(layout ? { layout } : {}), ...writtenFrom });
      await syncSoon(ctx, workspaceId);
    } else if (t.kind === "letter") {
      const l = doc.letter!;
      const kept = l.paragraphs.flatMap((x) => {
        const upd = find(x);
        const next = upd ? nextOf(x, upd) : x;
        return next ? [next] : [];
      });
      if (!kept.length) throw new ConvexError("Nothing would be left of the letter. Write it again instead.");
      await ctx.db.insert("letters", {
        workspaceId,
        pursuitId: l.pursuitId,
        paragraphs: kept,
        ...(l.edited ? { edited: true } : {}),
        ...(l.resumeId ? { resumeId: l.resumeId } : {}),
        ...(l.model ? { model: l.model } : {}),
        ...(l.voice ? { voice: l.voice } : {}),
        at: Date.now(),
      });
      await change(ctx, doc.pursuit!, {}, { event: "letter", text: "updated" });
    } else {
      const p = doc.pursuit!;
      const questions: string[] = [];
      const answers = (p.answers ?? []).map((a) => {
        const x = { text: a.answer, factIds: a.factIds, ...(a.sources ? { sources: a.sources } : {}) };
        const upd = find(x);
        if (!upd) return a;
        const next = nextOf(x, upd) ?? x;
        if (next.text !== a.answer) questions.push(a.question);
        const { sources: _, ...rest } = a;
        return { ...rest, answer: next.text, factIds: next.factIds, ...(next.sources ? { sources: next.sources } : {}) };
      });
      if (questions.length) await change(ctx, p, { answers }, { event: "answer", text: questions.join("; ") });
      else {
        await ctx.db.patch(p._id, await writeAnswers(ctx, p, answers));
        await syncSoon(ctx, workspaceId);
      }
    }
    await ctx.db.delete(u._id);
  },
});
