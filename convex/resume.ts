import { type FunctionReturnType, paginationOptsValidator } from "convex/server";
import { ConvexError, getConvexSize, getDocumentSize, v } from "convex/values";
import { fitsPage, INLINE_BYTES, pagesOf } from "./historyPages";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { type ModelChoice, reasoningLevel } from "./aiTasks";
import { type ChatReply, chatJson, LONG_REPLY_TOKENS } from "./metering";
import { boolean, listOf, type ReplySchema, replyOf, string, strictObject, strings } from "./replyJson";
import { internalAt } from "./internalMove";
import { isSkill, type ItemOf, itemsOf, liveDirection, recordRedirect, SKILL_KINDS, skillsOf } from "./itemShapes";
import { backgroundNarratives, citedIn, claimSources, type CountedRecord, counted, countedRecord, evidenceOf, FACTS_OFF, goalsInWords, passageIn, recordOf, requireCurrent, sourceCheck, STORY_QUOTES, type ToldStory, workPassages } from "./recordContext";
import { factsOn } from "./factsSwitch";
import { type Basis, basisOf, type Changes, changesSince, describeChanges, followMerges, hasChanges, type Labels, markOf, resumeBasis, tasteMark } from "./resumeBasis";
import { entriesOf, entryWith, type FactStatus, lineFlags, partRevision, versionChanges, wordingRevision } from "./resumeHistory";
import {
  arrange,
  type Bullet,
  type BulletScope,
  citeStatus,
  educationEntries,
  type Entry,
  inOrder,
  isScoped,
  keptOf,
  bulletStates,
  bulletKey,
  entryKey,
  LENGTH_LINES,
  marksOfSources,
  orderFor,
  cleanDoc,
  DOC_SPEC,
  foldChoice,
  type LayoutRole,
  type LineCheck,
  layoutRole,
  mergeLayout,
  PLACEMENT,
  part,
  present,
  recordDoc,
  type ResumeDoc,
  resumeDoc,
  type ResumeLayout,
  type ResumeLength,
  resumeLength,
  resumeTitle,
  sharedQuotes,
  type StoriesNow,
  type StoryMarks,
  type StorySource,
  storySource,
  suggestTitle,
  TITLE,
  wordsFor,
  scopedWords,
  toPlain,
} from "./resumeDoc";
import { placementOf, writerRecord } from "./resumePlacement";
import { connections } from "./sameWork";
import { dayOf, tally } from "./tallies";
import { reach } from "./funnel";
import { DEFAULT_VOICE, DOCUMENT_HONESTY, draftMessages, guidanceOf, PLAIN_LANGUAGE, resumeStyle, type Voice, VOICES, voiceLevel, STORIES } from "./writingGuides";
import { tasteOf } from "./taste";
import { resolveStyle } from "./styleReferences";
import { findReferenceOverlaps, type StyleBlock } from "./styleReferenceRules";
import { syncSoon } from "./driveSoon";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { jobsOfKind, pendingJobsOfKind } from "./jobQueries";

// Resumes at three levels, all structured (resumeDoc.ts) and written from their stories and the approved record (roles,
// projects, skills, insights, directions): the base resume (neutral), a direction resume (aimed at one direction), and a
// tailored resume (one posting, with a requirements map). Every line quotes the passages of their stories it rests on.
// Every version is kept.
// How each version shows is the person's choice, never a rewrite: folds, career breaks and projects left out set once on
// the record, titles on the base resume (all in resumeSettings), and overridden per resume (layout).

// Each prompt takes the style for the voice it's written in (writingGuides.resumeStyle).
const SYSTEM = (style: string) => `You compose a strong base resume as a career editor, from someone's own stories and their approved career record. The stories are their account, not finished resume copy: decide the story the whole document tells, then compose its summary and bullets for a hiring manager. It should read like them on a good day: specific, confident, honest.

Write from what they've told CareerBot: their stories, and the record (roles, projects, approved insights and context, skills). Never make up a claim, number, tool or title. Ownership follows what they told: full strength for what they did, nothing credited to them that belongs to a product, team or company.

Shape:
- A short summary at the top: who they are and their one or two strongest proofs, readable in ten seconds (two or three sentences, no first-person pronouns). The rest of the resume carries the detail.
- Highlights right under Summary: 3 to 4 of their strongest cross-role results (when Highlights are not hidden), each citing their stories and not repeated under Experience or Projects.
- Experience, most recent first: title, employer, dates, location when known; then bullets written from the most important work their stories tell for that role, strongest first. Promotions and title changes at one employer read as a path.
- For each role, first decide the one thing it proves, and lead with the line that proves it. Keep another line only when it adds a result, a scale or a capability the lead doesn't show. Duties appear only as the how of a result line, never as lines of their own.
- Projects: their own repositories from the record, each with bullets written from what their stories tell about it.
- Skills: the approved skills, tools and certifications in the record, grouped plainly.
It's a resume a hiring manager takes in within about two minutes, not the whole record: each result appears once, lines that say the same thing are merged, and routine duties give way to results. This is their base resume: a neutral account of their career, not aimed at any one direction (each direction gets its own resume later). Order bullets by strength and scope.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"resume": <the resume in the shape below>, "editorialNote": "..."}.
${DOC_SPEC}`;

// A direction resume: the same record, aimed at one kind of work.
const DIRECTION = (style: string) => `You compose a strong resume as a career editor for someone aimed at one direction, from their own stories, their approved career record and approved positioning. Treat the stories as their account, not finished resume copy; compose its summary and bullets as one purposeful document.

Write from what they've told CareerBot (their stories and the record); never make up a claim, number, tool or title. Ownership follows what they told. Choose, order and frame the work that serves this direction: lead with what carries over, tell the reframed work the way the positioning says, and use the direction's vocabulary where it's true to what they told. Past titles stay as they were; where the title map translates one, the bullets can show the equivalent scope, but the title line itself is never changed. Two direction resumes can read like two different people, and both must be true.

Shape: a summary aimed at this direction (two or three sentences, no first-person pronouns); Highlights (3 to 4 of the strongest cross-role results for this direction when Highlights are not hidden, never repeated under Experience or Projects); experience, most recent first, with the bullets that matter for this direction, strongest first (for each role, decide the one thing it proves for this direction and lead with the line that proves it; another line only when it adds a result, a scale or a capability the lead doesn't show; duties only as the how of a result line); projects, with what serves this direction; the approved skills, tools and certifications that this market values. A hiring manager takes it in within about two minutes: each result once, no padding.

When this direction is a change from the work their past titles show (a move their goals describe, or work under titles they haven't held), the summary names the move plainly and makes it the pitch: the work they're moving into, then the proof from their past work that carries over. A reader should never have to work out why this person is applying.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"resume": <the resume in the shape below>, "editorialNote": "..."}.
${DOC_SPEC}`;

// Writing for a role at the company they work at now: colleagues read it, who know the company and can check it.
const COLLEAGUES = `This posting is at the company they work at now, so this is an internal application. Its readers are colleagues: they know the company, its products, teams and systems, they know this person's title, and they can check every line. So:
- Say what their stories show they did at its true size: never rounded up, and never undersold. Work done outside the roadmap, piloted, proposed, or handed to another team is said as that: such initiative is the case for an internal move, and one overstated line loses the reader's trust in the rest.
- Use the company's own names for its products, teams and systems wherever their stories give them, without spelling them out or explaining them. This replaces the plain-language rule on internal names: these readers use them every day.`;
// Tailoring a whole resume to one.
const INTERNAL_MOVE = (roleKeys: string[]) => `${COLLEAGUES}
- Lead with their work at this company, the work nearest this role first.${roleKeys.length ? `\n- Suggest no title for the roles they hold there now (${roleKeys.join(", ")}): the company knows their title.` : ""}`;

// A tailored resume: starts from a direction resume and bends it toward one posting, with an honest requirements map.
const TAILOR = (style: string) => `You tailor a resume to one job posting. You get their direction resume (the starting point), their stories, their approved record, and the posting.

Bend the direction resume toward this posting: lead with what the posting cares about most, use the posting's own terms where they are true to what they told, and cut what doesn't serve it. Write from what they've told CareerBot (their stories and the approved record); never make up a claim, number, tool or title, and never stretch what they did to match a requirement. Past titles stay as they were. Gaps are handled by emphasis, not invention. When the direction resume's summary names a career move, the tailored summary keeps the move as its pitch, aimed at this posting.

A tailored resume is no longer than the direction resume: keep what serves this posting and cut what doesn't. A role that serves it less keeps its two or three strongest lines, or is condensed to its title line; it's never left with one. Keep each project that shows something this posting asks for, or the move toward this work, with its strongest one or two lines; leave out only the projects that serve it less.

Also map the posting's requirements honestly: each requirement it states, with "strength" "strong" (their stories show it clearly), "partial" (related experience) or "thin" (little or nothing in what they told), "quotes" (the passages of their stories it rests on, word for word; empty when thin), and a short "note" when partial or thin saying what's there or missing.

And suggest a title per role (not career breaks) for this posting: a title what they told supports, in the posting's wording. It names the work their stories show for that role, at the level they show, in the terms this posting uses. Leave a role out when nothing they told supports a title closer to the posting than its official one. These are only offered to the person, to show beside or instead of the official title; the resume's own title lines stay as they are.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"resume": <the resume in the shape below>, "editorialNote": "...", "requirements": [{"requirement": "...", "strength": "...", "quotes": [{"story": "...", "quote": "..."}], "note": "..."}], "titles": [{"roleKey": "...", "title": "..."}]}.
${DOC_SPEC}`;

// DOC_SPEC's shape as a schema (structured output, metering.chat), and a tailored reply's around it.
const bullets = listOf({ text: string, quotes: STORY_QUOTES });
export const DOC_SCHEMA = strictObject({
  summary: string,
  summaryQuotes: STORY_QUOTES,
  highlights: bullets,
  experience: listOf({ employer: string, title: string, location: string, start: string, end: string, roleKey: string, bullets }),
  projects: listOf({ projectKey: string, bullets }),
  skills: listOf({ group: string, items: strings }),
});
const RESUME_SCHEMA: ReplySchema = { name: "resume", schema: strictObject({ resume: DOC_SCHEMA, editorialNote: string }) };
const TAILORED_SCHEMA: ReplySchema = {
  name: "tailored_resume",
  schema: strictObject({
    resume: DOC_SCHEMA,
    editorialNote: string,
    requirements: listOf({ requirement: string, strength: { type: "string", enum: ["strong", "partial", "thin"] }, quotes: STORY_QUOTES, note: string }),
    titles: listOf({ roleKey: string, title: string }),
  }),
};

// Write a resume: the base one (no direction), a direction's, or one tailored to a posting from a direction's. The
// posting is pasted (posting) or a role from the Roles page (postingId: its title, company, place and description).
// With no direction resume yet, tailoring writes it first, in the same run.
export const start = mutation({
  args: { directionId: v.optional(v.id("items")), posting: v.optional(v.string()), postingId: v.optional(v.id("postings")), note: v.optional(v.string()) },
  handler: async (ctx, { directionId, posting, postingId, note }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (postingId) {
      const p = await ctx.db.get(postingId);
      if (!p || p.workspaceId !== workspaceId) throw new Error("Not found.");
      const text = (await ctx.db.query("postingTexts").withIndex("by_posting", (q) => q.eq("postingId", postingId)).first())?.text;
      if (!text) throw new ConvexError(p.descriptionAt !== undefined ? "The job board has no description for this role." : "This role’s description hasn’t been read yet.");
      const company = (await ctx.db.get(p.companyId))?.name;
      posting = `${p.title}${company ? ` at ${company}` : ""}${p.location ? ` · ${p.location}` : ""}\n\n${text}`;
    }
    if (posting !== undefined && !posting.trim()) throw new ConvexError("Paste the job posting first.");
    if (posting !== undefined && !directionId) throw new ConvexError("Choose the direction to start from.");
    if (posting === undefined) await noPartDrafts(ctx, await currentOf(ctx, workspaceId, directionId));
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    if (await clashes(ctx, workspaceId, { directionId, posting, postingId })) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "resume", args: { directionId, posting: posting?.trim(), postingId, ...noteArg(note) }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// A direction can have resumes while it's approved with approved positioning.
export async function checkDirection(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items">) {
  const d = await getInWorkspace(ctx, workspaceId, directionId);
  if (!d || d.kind !== "direction" || d.status !== "approved") throw new Error("Not found.");
  if (d.data.detailStatus !== "approved") throw new ConvexError("Approve this direction's positioning first.");
}

// Whole resume runs hold their slot while queued, running or waiting for budget.
export async function writing(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return pendingJobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.neq(q.field("args.voiceExample"), true), q.eq(q.field("args.line"), undefined), q.eq(q.field("args.rewritePart"), undefined))).collect();
}
// Whether a run writes the base resume (no direction) or this direction's resume; a tailoring run writes a tailored one,
// and an Add what's new run only new lines.
export const writes = (job: Doc<"jobs">, directionId: Id<"items"> | undefined) => job.args.posting === undefined && !job.args.lines && !job.args.line && !job.args.rewritePart && !job.args.voiceExample && job.args.directionId === directionId;

// The resumes a run writes: its base or direction resume (a whole version, or Add what's new lines), or the one
// tailored to its posting from its direction (a role from the Roles page, or pasted words: the same words twice are the
// same posting), a tailoring run writing its direction's resume first while there's none yet.
async function targetsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, args: { directionId?: Id<"items">; posting?: string; postingId?: Id<"postings"> }) {
  if (args.posting === undefined) return [`d:${args.directionId ?? ""}`];
  const first = args.directionId && !(await currentOf(ctx, workspaceId, args.directionId)) ? [`d:${args.directionId}`] : [];
  return [...first, `t:${args.directionId ?? ""}:${args.postingId ?? markOf(args.posting.trim())}`];
}

// Whether a run would write a resume another run (queued, running or waiting for budget) is writing. Different resumes
// are written at the same time; the workspace's limit on jobs a minute and its budget pace them.
async function clashes(ctx: QueryCtx, workspaceId: Id<"workspaces">, args: { directionId?: Id<"items">; posting?: string; postingId?: Id<"postings"> }) {
  const mine = new Set(await targetsOf(ctx, workspaceId, args));
  for (const j of await writing(ctx, workspaceId)) for (const t of await targetsOf(ctx, workspaceId, j.args)) if (mine.has(t)) return true;
  return false;
}

// A version written from Resume updates: queued like any run, and saved to be kept or discarded. With no note of their
// own, the reason they gave for discarding the last new version (since the current one) steers it instead.
async function queueRewrite(ctx: MutationCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined, delayMs: number, note?: string) {
  if (!note?.trim()) {
    const current = await currentOf(ctx, workspaceId, directionId);
    const discarded = await ctx.db.query("resumes").withIndex("by_current", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("posting", undefined).eq("toReview", true)).order("desc").filter((q) => q.and(q.neq(q.field("discarded.reason"), undefined), q.neq(q.field("discarded.reason"), ""), q.gt(q.field("_creationTime"), current?._creationTime ?? 0))).first();
    note = discarded?.discarded?.reason;
  }
  const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "resume", args: { directionId, review: true, ...noteArg(note) }, status: "queued", origin: "you" });
  await ctx.scheduler.runAfter(delayMs, internal.jobs.run, { jobId });
  return jobId;
}

// A base or direction resume's current version (its newest kept one) and a version from Resume updates waiting to be
// kept or discarded. The waiting one is never the resume (not shown, downloaded, tailored from, inherited from or
// compared with) until it's kept.
export async function currentOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined) {
  const newest = await Promise.all([undefined, false].map((toReview) =>
    ctx.db.query("resumes").withIndex("by_current", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("posting", undefined).eq("toReview", toReview)).order("desc").first(),
  ));
  return newest.filter((r): r is Doc<"resumes"> => r !== null).sort((a, b) => b.at - a.at || b._creationTime - a._creationTime || String(b._id).localeCompare(String(a._id))).at(0);
}

export async function versionsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined) {
  const current = await currentOf(ctx, workspaceId, directionId);
  const waiting = await ctx.db.query("resumes").withIndex("by_waiting", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("posting", undefined).eq("toReview", true).eq("discarded.at", undefined)).order("desc").first();
  return { current, waiting: waiting ?? undefined };
}

// How a base (`base`) or direction resume places the record's roles: the record's setting, then its current version's
// own override.
function placementFor(items: CountedRecord, settings: Doc<"resumeSettings"> | null, current: Doc<"resumes"> | undefined, base: boolean) {
  return placementOf(
    items.roles.map((r) => ({ ...r.data, roleKey: r.roleKey })),
    { roles: settings?.roles ?? [] },
    { roles: overrides(current?.layout, base) },
  );
}

// What a run writes from: their stories, whole, and the approved record that counts (roles, projects, context,
// insights, skills; never facts) and, for a direction resume, the direction with its approved positioning. The basis is
// taken from the same items and stories, so it says exactly what this version was written from. Roles are placed as
// this resume places them (the record's setting, then its current version's own): a role left out, or folded with its
// lines left out, is marked so the writer writes nothing for it.
export const inputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), directionId: v.optional(v.id("items")), postingId: v.optional(v.id("postings")) },
  handler: async (ctx, { workspaceId, directionId, postingId }) => {
    const items = await countedRecord(ctx, workspaceId);
    const d = directionId ? items.directions.find((x) => x._id === directionId && x.data.detailStatus === "approved") : undefined;
    const direction = d ? { name: d.data.name, includes: d.data.includes, summary: d.data.summary, detail: d.data.detail } : null;
    // Tailoring starts from the direction's current resume, never one still waiting to be kept.
    const current = await currentOf(ctx, workspaceId, directionId);
    const from = directionId ? current : undefined;
    // A tailored resume is written to its direction's length and voice (and shorter than its direction resume).
    const settings = await settingsOf(ctx, workspaceId);
    const { length } = lengthOf(settings, directionId);
    const { voice } = voiceOf(settings, directionId);
    const placement = placementFor(items, settings, current, !directionId);
    // A project goes to the writer unless the project itself is hidden here (the record's setting, then this resume's
    // own), whatever its linked role's placement.
    const hiddenProjects = (mergeLayout({ roles: [], projects: settings?.projects ?? [] }, { roles: [], projects: current?.layout?.projects ?? [] }).projects ?? []).flatMap((p) => (p.hidden ? [p.projectKey] : []));
    const hideHighlights = !!(current?.layout?.hideHighlights ?? settings?.hideHighlights);
    const record = writerRecord(forWriters(items), placement, hiddenProjects);
    const stories = await backgroundNarratives(ctx, workspaceId);
    const stands = evidenceOf(stories);
    const currentQuotes = (sources: StorySource[] | undefined, at: At) =>
      sources?.every((s) => stands(s, at)) ? quotesOf(sources) : [];
    const references = (b: Bullet, at: At) => {
      const word = wordsFor(current?.layout?.words, b.text, at);
      const quotes = currentQuotes(word?.sources ?? b.sources, at);
      return quotes.length ? [{ text: word?.to ?? b.text, quotes }] : [];
    };
    // Tailoring needs original evidence identities, not the folded/nested display tree.
    // Apply current words, hides and ordering without moving a role's bullets into another role.
    // Each line as it shows, with the passages it rests on, so a tailored line can keep citing them.
    let directionResume: Record<string, unknown> | null = from?.text ? {} : null;
    if (from?.doc) {
      const layout = mergeLayout(
        { roles: settings?.roles ?? [], projects: settings?.projects ?? [], skills: settings?.skills ?? [], ...(settings?.hideHighlights !== undefined ? { hideHighlights: settings.hideHighlights } : {}) },
        from.layout,
      );
      const state = bulletStates(layout.bullets);
      const hiddenRoles = new Set(layout.roles.filter((r) => r.hidden).map((r) => r.roleKey));
      const hiddenSkills = new Set((layout.skills ?? []).filter((s) => s.hidden).map((s) => s.key));
      const bulletsFor = (bullets: Bullet[], at: At) => inOrder(bullets, orderFor(layout.order, at)?.lines)
        .filter((b) => state(at, b.text) !== "hidden")
        .flatMap((b) => references(b, at));
      const summaryQuotes = currentQuotes(layout.summary !== undefined ? layout.summarySources : from.doc.summarySources, {});
      const dirHighlights = !layout.hideHighlights && from.doc.highlights?.length ? bulletsFor(from.doc.highlights, { highlights: true }) : [];
      directionResume = {
        ...(summaryQuotes.length ? { summary: layout.summary ?? from.doc.summary, summaryQuotes } : {}),
        ...(dirHighlights.length ? { highlights: dirHighlights } : {}),
        experience: from.doc.experience.filter((e) => !hiddenRoles.has(e.roleKey ?? "")).map((e) => ({ ...e, bullets: bulletsFor(e.bullets, { roleKey: e.roleKey }) })),
        ...(from.doc.projects ? { projects: from.doc.projects.filter((p) => !hiddenProjects.includes(p.projectKey)).map((p) => ({ ...p, bullets: bulletsFor(p.bullets, { projectKey: p.projectKey }) })) } : {}),
        skills: from.doc.skills.map((g) => {
          const keep = g.items.map((_, i) => !(g.keys?.[i] && hiddenSkills.has(g.keys[i])));
          return { ...g, items: g.items.filter((_, i) => keep[i]), ...(g.keys ? { keys: g.keys.filter((_, i) => keep[i]) } : {}) };
        }).filter((g) => g.items.length),
      };
    }
    // The passages the current version's shown lines rest on, by role or project: a rewrite keeps them (draftResume), so
    // a new version changes the wording, not which accomplishments it tells. Lines hidden there don't count.
    const currentLayout = current?.doc ? mergeLayout({ roles: settings?.roles ?? [], projects: settings?.projects ?? [], skills: settings?.skills ?? [] }, current.layout) : null;
    const hidden = currentLayout ? bulletStates(currentLayout.bullets) : null;
    const evidence = current?.doc && hidden
      ? entriesOf(current.doc as ResumeDoc).flatMap(({ at, bullets }) => {
          const quotes = bullets.filter((b) => hidden(at, b.text) !== "hidden").flatMap((b) => references(b, at).flatMap((line) => line.quotes));
          return quotes.length ? [{ ...at, quotes }] : [];
        })
      : [];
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
      evidence,
      writtenFrom: basisOf(items, d, length, placement, voice, stories, style.mark, tasteMark(taste)),
      // The lines they pinned on the current version, each with the passages it rests on: the writer keeps them.
      pinned: (current?.layout?.bullets ?? []).flatMap((pin) => {
        if (pin.state !== "pinned" || !current?.doc) return [];
        const entry = entryWith(current.doc, pin.text, pin);
        const line = entry?.bullets.find((b) => b.text === pin.text);
        return line && entry ? references(line, entry.at) : [];
      }),
      directionResume,
      // Their stories, whole: their own account, which the writer knows them by and writes from (writingGuides.STORIES).
      stories,
      // Their goals in their own words: what the document leads with and aims at, never something a line quotes.
      goals: await goalsInWords(ctx, workspaceId),
      // Tailoring to a role at the company they work at now (internalMove.ts), with the roles they hold there.
      internalMove: postingId ? await internalAt(ctx, workspaceId, postingId) : null,
    };
  },
});

// What a run has saved already: its direction (or base) resume, its tailored one.
export const savedBy = internalQuery({
  args: { runId: v.id("jobs") },
  handler: async (ctx, { runId }) => {
    const saved = await ctx.db.query("resumes").withIndex("by_run", (q) => q.eq("runId", runId)).collect();
    return { plain: saved.some((r) => r.posting === undefined), tailored: saved.some((r) => r.posting !== undefined) };
  },
});

export const save = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    runId: v.id("jobs"),
    doc: resumeDoc,
    editorialNote: v.optional(v.string()),
    writtenFrom: v.optional(resumeBasis),
    toReview: v.optional(v.literal(true)),
    model: v.string(),
    directionId: v.optional(v.id("items")),
    posting: v.optional(v.string()),
    postingId: v.optional(v.id("postings")),
    requirements: v.optional(v.any()),
    postingTitles: v.optional(v.array(v.object({ roleKey: v.string(), title: v.string() }))),
    note: v.optional(v.string()),
    styleOverlaps: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    // A retried run that already saved its version saves nothing twice.
    if ((await ctx.db.query("resumes").withIndex("by_run", (q) => q.eq("runId", args.runId)).collect()).some((r) => (r.posting === undefined) === (args.posting === undefined))) return null;
    await checkDraft(ctx, args.workspaceId, args.doc, args.requirements);
    // A resume starts with the overrides of the one it's made from (a tailored one: its direction resume; otherwise the
    // current version at its level), for the roles it still has. A base resume overrides folds and breaks only; its
    // titles are the resume settings.
    const from = await currentOf(ctx, args.workspaceId, args.directionId);
    const keys = new Set(args.doc.experience.map((e) => e.roleKey));
    const roles = overrides(from?.layout, !args.directionId).filter((r) => keys.has(r.roleKey));
    // A project's choices carry whether or not this version has it: a project hidden here isn't written, so it's
    // missing from the version, and dropping its hide would bring it back on the next one.
    const projects = from?.layout?.projects ?? [];
    const education = from?.layout?.education ?? [];
    const hideEducation = from?.layout?.hideEducation;
    const hideHighlights = from?.layout?.hideHighlights;
    const skillKeys = new Set(args.doc.skills.flatMap((g) => g.keys ?? []));
    // Skills they added from their record carry too, written or not.
    const skills = (from?.layout?.skills ?? []).filter((k) => skillKeys.has(k.key) || (k.hidden === false && !!k.name));
    // Pins, hides and the order of lines carry over to the new version's lines written from the same passages
    // (carryOver). Whole composition gets its own prose, including the summary. Manual wording stays on the old version;
    // pins, hides and order carry by evidence, never by copying old sentences over the writer's new ones.
    // A project hidden here isn't written again (the writer never sees it), so the new version keeps its lines from the
    // one before: choosing it again in the picker shows them at once.
    const hiddenHere = new Set((mergeLayout({ roles: [], projects: (await settingsOf(ctx, args.workspaceId))?.projects ?? [] }, { roles: [], projects }).projects ?? []).filter((p) => p.hidden).map((p) => p.projectKey));
    const keptProjects = ((from?.doc as ResumeDoc | undefined)?.projects ?? []).filter((p) => hiddenHere.has(p.projectKey) && !args.doc.projects?.some((q) => q.projectKey === p.projectKey));
    if (keptProjects.length) args.doc = { ...args.doc, projects: [...(args.doc.projects ?? []), ...keptProjects] };
    const { bullets, order } = carryOver(from?.doc as ResumeDoc | undefined, from?.layout, args.doc);
    const layout = withPart(undefined, { roles, projects, education, hideEducation, hideHighlights, skills, bullets, order });
    // Lines skipped from Add what's new stay skipped for the next version of the same resume.
    const skipped = args.posting === undefined && from?.skipped?.length ? { skipped: from.skipped } : {};
    // Record growth: a tailored resume written, or a version kept at once (one from Resume updates waits to be kept).
    const counted = args.posting !== undefined || !args.toReview;
    // A tailored resume whose direction was merged away while it was written goes with the direction it went into.
    const directionId = args.posting !== undefined && args.directionId ? await liveDirection(ctx, args.directionId) : args.directionId;
    const hasLayout = roles.length || projects.length || education.length || hideEducation !== undefined || hideHighlights !== undefined || skills.length || bullets.length || order.length;
    const id = await ctx.db.insert("resumes", { ...args, directionId, ...(hasLayout ? { layout } : {}), ...skipped, ...(counted ? { tallied: true } : {}), at: Date.now() });
    if (directionId && args.directionId && directionId !== args.directionId) await recordRedirect(ctx, args.workspaceId, args.directionId, { table: "resumes", docId: id, before: null });
    if (counted) await tally(ctx, args.workspaceId, args.posting !== undefined ? "tailored" : "resumeKept", dayOf(Date.now()), 1);
    if (!args.toReview) await syncSoon(ctx, args.workspaceId);
    await reach(ctx, args.workspaceId, "firstResume");
    return id;
  },
});

const linesOf = (doc: ResumeDoc) => [...(doc.highlights ?? []), ...doc.experience.flatMap((e) => [...e.bullets, ...(e.projects ?? []).flatMap((p) => p.bullets)]), ...(doc.projects ?? []).flatMap((p) => p.bullets)];
type At = BulletScope;

export async function checkDraft(ctx: QueryCtx, workspaceId: Id<"workspaces">, doc: ResumeDoc, requirements?: Req[]) {
  const current = evidenceOf(await backgroundNarratives(ctx, workspaceId));
  const valid = (sources: StorySource[] | undefined, at: At = {}) => (sources ?? []).every((s) => current(s, at));
  if (!valid(doc.summarySources) || requirements?.some((r) => !valid(r.sources)) ||
      entriesOf(doc).some(({ at, bullets }) => bullets.some((b) => !valid(b.sources, at)))) {
    throw new ConvexError("A story changed since this draft was written. Write it again from your current stories.");
  }
}

// A line's passages as a writer reads and cites them: [{story, quote}].
const quotesOf = (sources: StorySource[] | undefined) => (sources ?? []).flatMap((s) => s.quotes.map((quote) => ({ story: String(s.narrativeId), quote })));
// A line's sources and facts, carried onto a choice made on it (a pin, a hide, its place in the order).
const citesOf = (b: Pick<Bullet, "factIds" | "sources">) => ({ factIds: b.factIds, ...(b.sources?.length ? { sources: b.sources } : {}) });

// A writer working on a smaller piece still needs to know which direction wins over general preferences.
export function aimOf(d: Doc<"items"> | null | undefined) {
  if (d?.kind !== "direction" || d.status !== "approved") return null;
  const detail = d.data.detailStatus === "approved" ? d.data.detail : null;
  return { name: d.data.name, ...(detail ? { positioning: detail.positioning, vocabulary: detail.vocabulary } : {}) };
}

// In a mixed writing/conversation turn, only words from their actual message can start a new story.
export function learnedFrom(message: string, learned: unknown) {
  if (Array.isArray(learned)) {
    for (const item of learned) {
      if (typeof item !== "string") continue;
      const passage = passageIn(message, item);
      if (passage) return passage;
    }
  }
  return null;
}

// Never put review copy in the document. If the writer quoted a preference, omit the note.
export function editorialNoteOf(raw: unknown, taste: string[]) {
  if (typeof raw !== "string") return;
  const note = raw.replace(/\s+/g, " ").trim();
  if (!note || note.length > 240 || taste.some((text) => passageIn(note, text))) return;
  return note;
}

// The approved record as every writer reads it: everything but facts. Their stories are what they write from.
export function forWriters(items: CountedRecord) {
  const { roles, projects, education, context, insights, directions, skills } = recordOf(items);
  return { roles, projects, education, context, insights, directions, skills };
}
// Their stories as a writer is given them, to cite by id (writingGuides.STORIES), and their goals in their own words
// when there are any: framing for what to lead with, never evidence.
export const storiesText = (stories: ToldStory[], goals?: string | null) =>
  `Their stories (cite them by id):\n${JSON.stringify(stories)}${
    goals ? `\n\nWhat they want next, in their own words (it frames what you write and what you lead with; it isn't evidence of their work, so never quote it):\n${goals}` : ""
  }`;
// What a writer for a pursuit (letter, outreach, follow-up) says with no story to write from.
export const TELL_FIRST = "Tell your story first; what CareerBot writes about you comes from your stories.";


// A new version keeps the version before's pins, hides and line order on its own lines, each within the same role or
// project: a line with the same words there, else the line there sharing the most passages (or, from before, facts)
// with it, each line taking one choice. Each choice carried is marked kept, so the version waiting to be kept says so.
// An order carries for a role or project the new version still has.
export function carryOver(fromDoc: ResumeDoc | undefined, layout: ResumeLayout | undefined, doc: ResumeDoc) {
  const was = new Map(fromDoc ? linesOf(fromDoc).map((b) => [b.text, b]) : []);
  const match = (text: string, cites: Partial<Pick<Bullet, "factIds" | "sources">>, among: Bullet[], taken: Set<string>) => {
    const ids = cites.factIds?.length ? cites.factIds : (was.get(text)?.factIds ?? []);
    const sources = cites.sources?.length ? cites.sources : was.get(text)?.sources;
    let best = among.find((b) => b.text === text && !taken.has(b.text));
    if (!best) {
      let most = 0;
      for (const b of among) {
        const n = taken.has(b.text) ? 0 : b.factIds.filter((id) => ids.includes(id)).length + sharedQuotes(b.sources, sources);
        if (n > most) {
          most = n;
          best = b;
        }
      }
    }
    if (best) taken.add(best.text);
    return best;
  };
  const entries = new Map(entriesOf(doc).map((e) => [entryKey(e.at), e.bullets]));
  const taken = new Map<string, Set<string>>();
  const bullets = (layout?.bullets ?? []).flatMap((b) => {
    // A choice from before entries were kept: the entry its line was in on the version before.
    const at: At | undefined = isScoped(b) ? (b.highlights ? { highlights: true } : b.projectKey ? { projectKey: b.projectKey } : { roleKey: b.roleKey }) : fromDoc ? entryWith(fromDoc, b.text, {})?.at : undefined;
    const key = at && entryKey(at);
    if (!key || !entries.has(key)) return [];
    if (!taken.has(key)) taken.set(key, new Set());
    const to = match(b.text, b, entries.get(key)!, taken.get(key)!);
    return to ? [{ text: to.text, state: b.state, ...at, ...citesOf(to), kept: true as const }] : [];
  });
  const order = (layout?.order ?? []).flatMap((o) => {
    const bulletsFor = o.highlights ? doc.highlights : o.projectKey ? doc.projects?.find((p) => p.projectKey === o.projectKey)?.bullets : doc.experience.find((e) => e.roleKey === o.roleKey)?.bullets;
    const taken = new Set<string>();
    const moved = bulletsFor ? o.lines.flatMap((l) => match(l.text, l, bulletsFor, taken) ?? []) : [];
    const scope = o.highlights ? { highlights: true as const } : o.projectKey ? { projectKey: o.projectKey } : { roleKey: o.roleKey };
    return moved.length ? [{ ...scope, lines: moved.map((b) => ({ text: b.text, ...citesOf(b) })), kept: true as const }] : [];
  });
  return { bullets, order };
}

export const settingsOf = (ctx: QueryCtx, workspaceId: Id<"workspaces">) => ctx.db.query("resumeSettings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();

// The length a base resume (no directionId) or a direction's resume is written to: its own, else the record's, else two
// pages.
function lengthOf(settings: Doc<"resumeSettings"> | null, directionId: Id<"items"> | undefined) {
  const record: ResumeLength = settings?.length ?? "two";
  const own = settings?.lengths?.find((l) => l.directionId === directionId)?.length ?? null;
  return { own, record, length: own ?? record };
}

// The voice a base resume (no directionId) or a direction's resume is written in: its own, else the record's, else
// confident. Cover letters and outreach use the record's.
export function voiceOf(settings: Pick<Doc<"resumeSettings">, "voice" | "voices"> | null, directionId: Id<"items"> | undefined) {
  const record: Voice = settings?.voice ?? DEFAULT_VOICE;
  const own = settings?.voices?.find((x) => x.directionId === directionId)?.voice ?? null;
  return { own, record, voice: own ?? record };
}

// What they asked a version to change, kept on its job only when they wrote something.
const noteArg = (note: string | undefined) => (note?.trim() ? { note: note.trim().slice(0, 1000) } : {});

// What the writer is asked for at each length. Bullets are counted across experience and projects (LENGTH_LINES).
// A role with one bullet reads as a thin job: it gets at least two, or none and its title line alone.
const NEVER_ONE = "A role never shows one bullet alone (unless the record holds a single fact for it): when there isn't room for two, the oldest roles are condensed to their title line with no bullets.";
const span = (length: "one" | "two") => `about ${LENGTH_LINES[length]!.least} to ${LENGTH_LINES[length]!.most} bullets in all, projects included`;
const LENGTH_TARGET: Record<ResumeLength, string> = {
  one: `One page: ${span("one")}. The most recent roles get 4 to 6 bullets and older ones 2 or 3. ${NEVER_ONE}`,
  two: `Two pages: ${span("two")}, and it uses that room when the record has the facts for it. Recent roles get 4 to 6 bullets and older ones 2 to 4. ${NEVER_ONE}`,
  full: `Full: no page limit, but the same bar as two pages: every line earns its place with a result, a scale or a capability, each told once. Recent roles get 4 to 6 bullets and older ones 2 to 4. ${NEVER_ONE}`,
};

// A resume's own overrides. A base resume's are folds and breaks only (older base versions may carry titles; its titles
// are the resume settings).
const overrides = (layout: { roles: LayoutRole[] } | undefined | null, base: boolean) =>
  (layout?.roles ?? []).map((r) => (base ? part(r, PLACEMENT) : r)).filter((r) => Object.keys(r).length > 1);
// A resume's layout with one part replaced (a list part left out when empty), the rest kept.
export function withPart(layout: ResumeLayout | undefined, part: Partial<ResumeLayout>): ResumeLayout {
  const { roles, projects, education, hideEducation, hideHighlights, skills, bullets, order, words, summary, summarySources, summaryCheck } = {
    roles: layout?.roles ?? [],
    projects: layout?.projects ?? [],
    education: layout?.education ?? [],
    hideEducation: layout?.hideEducation,
    hideHighlights: layout?.hideHighlights,
    skills: layout?.skills ?? [],
    bullets: layout?.bullets ?? [],
    order: layout?.order ?? [],
    words: layout?.words ?? [],
    summary: layout?.summary,
    summarySources: layout?.summarySources,
    summaryCheck: layout?.summaryCheck,
    ...part,
  };
  return {
    roles,
    ...(projects.length ? { projects } : {}),
    ...(education.length ? { education } : {}),
    ...(hideEducation !== undefined ? { hideEducation } : {}),
    ...(hideHighlights !== undefined ? { hideHighlights } : {}),
    ...(skills.length ? { skills } : {}),
    ...(bullets.length ? { bullets } : {}),
    ...(order.length ? { order } : {}),
    ...(words.length ? { words } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(summary !== undefined && summaryCheck ? { summaryCheck } : {}),
    ...(summary !== undefined && summarySources ? { summarySources } : {}),
  };
}
// A resume's own layout as it shows over the settings: its role overrides (overrides), and its projects, skills and
// bullets left out or pinned.
const ownLayout = (layout: ResumeLayout | undefined, base: boolean): ResumeLayout => withPart(layout, { roles: overrides(layout, base) });
// Picker additions show only while they stand in the record. A skill written into the document isn't an addition.
async function pickableSkills(ctx: QueryCtx, workspaceId: Id<"workspaces">, check: (i: Doc<"items">) => boolean) {
  const skillItems = (await skillsOf(ctx, workspaceId, "approved")).filter((s) => !s.data.mergedInto && check(s));
  return { skillItems, liveSkills: new Set(skillItems.map((s) => String(s._id))) };
}
function withoutGoneSkills(layout: ResumeLayout, live: Set<string>): ResumeLayout {
  return layout.skills ? { ...layout, skills: layout.skills.filter((k) => !(k.hidden === false && k.name) || live.has(k.key)) } : layout;
}

// A layout as it shows: a check against their stories (lineCheck.ts) only while every story it was checked against
// still counts and has the same version (`now`, storiesOf); otherwise it's left out and the line or summary can be
// checked again. A check from before (against facts) never shows.
function currentChecks(layout: ResumeLayout, now: StoriesNow): ResumeLayout {
  const holds = (c: LineCheck) => !!c.stories?.length && !storiesMoved(c.stories, now);
  const live = (sources: StorySource[]) => sources.filter((s) => citeStatus([s], now) !== "rejected");
  const { summaryCheck, ...rest } = layout;
  return {
    ...rest,
    ...(summaryCheck && holds(summaryCheck) ? { summaryCheck } : {}),
    ...(layout.summarySources ? { summarySources: live(layout.summarySources) } : {}),
    ...(layout.words ? { words: layout.words.map(({ check, ...w }) => ({ ...w, ...(w.sources ? { sources: live(w.sources) } : {}), ...(check && holds(check) ? { check } : {}) })) } : {}),
  };
}

// Their stories as documents cite them: how each stands now (its version, and whether it stopped counting: rejected,
// or a project's story whose project isn't approved; a deleted one is missing; a note folded into a job's story names
// that story) and, for showing a line's Built on, each one's title and kind by id. The goals story is never cited.
export async function storiesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const all = (await ctx.db.query("narratives").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).filter((n) => n.kind !== "goals");
  const projects = new Set((await itemsOf(ctx, workspaceId, "project", "approved")).map((p) => p.projectKey));
  const now: StoriesNow = new Map(
    all.map((n) => [String(n._id), { version: n.version, rejected: !n.body.trim() || n.rejectedAt !== undefined || (n.projectKey !== undefined && !projects.has(n.projectKey)), ...(n.foldedInto ? { foldedInto: String(n.foldedInto) } : {}) }]),
  );
  const names: Record<string, { title: string; kind: string; version?: number; unavailable?: boolean }> = Object.fromEntries(all.map((n) => {
    const state = now.get(n._id)!;
    return [String(n._id), { title: n.title, kind: n.kind, version: n.version, unavailable: state.rejected || !!state.foldedInto }];
  }));
  return { now, names, all };
}
// `roles` with one role's entry replaced (left out when nothing but its roleKey is left).
const replace = (roles: LayoutRole[], next: LayoutRole) => [...roles.filter((r) => r.roleKey !== next.roleKey), ...(Object.keys(next).length > 1 ? [next] : [])];

async function writeSettings(ctx: MutationCtx, workspaceId: Id<"workspaces">, roles: LayoutRole[]) {
  const settings = await settingsOf(ctx, workspaceId);
  if (settings) await ctx.db.patch(settings._id, { roles });
  else await ctx.db.insert("resumeSettings", { workspaceId, roles });
  await syncSoon(ctx, workspaceId);
}

// How one entry shows on one resume. Folds and breaks are this resume's override of the record's setting. Titles on
// a base resume are the setting for every resume; on a direction or tailored resume, this resume's override. `role`
// replaces what was chosen for that role at this level, so leaving a part out goes back to the level below.
// The written resume isn't touched.
export const setRole = mutation({
  args: { id: v.id("resumes"), role: layoutRole },
  handler: async (ctx, { id, role: { translated, ...role } }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    const entry = resume?.doc?.experience.find((e) => e.roleKey === role.roleKey);
    if (!resume?.doc || !entry) throw new Error("Not found.");
    const next: LayoutRole = { ...role, ...(translated?.trim() ? { translated: translated.trim() } : {}) };
    const base = resume.directionId === undefined;
    const settings = (await settingsOf(ctx, workspaceId))?.roles ?? [];
    const kept = settings.find((r) => r.roleKey === role.roleKey);
    const below = base ? replace(settings, { ...part(kept, PLACEMENT), ...part(next, TITLE) }) : settings;
    const roles = replace(overrides(resume.layout, base), base ? part(next, PLACEMENT) : next);
    const shown = mergeLayout({ roles: below }, { roles }).roles.find((r) => r.roleKey === role.roleKey);
    if (!entry.break && shown?.title && shown.title !== "official" && !shown.translated) throw new ConvexError(`Type the title to show for ${entry.title}.`);
    if (arrange(resume.doc, { roles: below }, { roles }).refused.includes(role.roleKey)) throw new ConvexError(`${entry.title} has no role on that side to fold into.`);
    await ctx.db.patch(id, { layout: { ...resume.layout, roles } });
    if (base) await writeSettings(ctx, workspaceId, below);
    await syncSoon(ctx, workspaceId);
  },
});

// How the record is presented on every resume: a role folded into the one before or after it (by date, among approved
// roles and career breaks that count, by the same rules as a resume), or a career break shown, shown with its reason,
// or left out. Each resume can still override it. Only the role's placement changes; its title choices stay.
export const setPresentation = mutation({
  args: { roleKey: v.string(), fold: v.optional(foldChoice), hidden: v.optional(v.boolean()), showReason: v.optional(v.boolean()) },
  handler: async (ctx, { roleKey, fold, hidden, showReason }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const roles = await counted(ctx, workspaceId, "role");
    const role = roles.find((r) => r.roleKey === roleKey);
    if (!role) throw new Error("Not found.");
    const settings = (await settingsOf(ctx, workspaceId))?.roles ?? [];
    const next = replace(settings, { ...part(settings.find((r) => r.roleKey === roleKey), TITLE, roleKey), ...(fold ? { fold } : {}), ...(hidden ? { hidden } : {}), ...(showReason ? { showReason } : {}) });
    const record = recordDoc(roles.map((r) => ({ ...r.data, roleKey: r.roleKey })));
    if (arrange(record, { roles: next.map((r) => part(r, PLACEMENT)) }).refused.includes(roleKey)) throw new ConvexError(`${role.data.title ?? "This role"} has no role on that side to fold into.`);
    await writeSettings(ctx, workspaceId, next);
  },
});

// Whether a project shows on every resume, set on the record. Each resume can still override it (setProject).
export const setProjectPresentation = mutation({
  args: { projectKey: v.string(), hidden: v.boolean() },
  handler: async (ctx, { projectKey, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!(await itemsOf(ctx, workspaceId, "project", "approved")).some((p) => p.projectKey === projectKey)) throw new Error("Not found.");
    const settings = await settingsOf(ctx, workspaceId);
    const projects = [...(settings?.projects ?? []).filter((p) => p.projectKey !== projectKey), ...(hidden ? [{ projectKey, hidden }] : [])];
    if (settings) await ctx.db.patch(settings._id, { projects });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], projects });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether a project shows on one resume: shown or left out here, overriding the record's setting, or null to follow it.
// Choosing what the record already says follows it too. The written resume isn't touched.
export const setProject = mutation({
  // condensed: shown as one line on this resume (or with its lines again, false); left unset, it stays as it is.
  args: { id: v.id("resumes"), projectKey: v.string(), hidden: v.union(v.boolean(), v.null()), condensed: v.optional(v.boolean()) },
  handler: async (ctx, { id, projectKey, hidden, condensed }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    // Any approved project: one hidden when this version was written isn't in it, and shows once written again.
    const known = resume?.doc?.projects?.some((p) => p.projectKey === projectKey) || (await itemsOf(ctx, workspaceId, "project", "approved")).some((p) => p.projectKey === projectKey);
    if (!resume?.doc || !known) throw new Error("Not found.");
    const onRecord = !!(await settingsOf(ctx, workspaceId))?.projects?.some((p) => p.projectKey === projectKey && p.hidden);
    const had = resume.layout?.projects?.find((p) => p.projectKey === projectKey);
    const shrink = condensed ?? had?.condensed;
    const keepHidden = hidden === null || hidden === onRecord ? undefined : hidden;
    const entry = { projectKey, ...(keepHidden !== undefined ? { hidden: keepHidden } : {}), ...(shrink ? { condensed: true } : {}) };
    const projects = [...(resume.layout?.projects ?? []).filter((p) => p.projectKey !== projectKey), ...(Object.keys(entry).length > 1 ? [entry] : [])];
    await ctx.db.patch(id, { layout: withPart(resume.layout, { projects }) });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether an approved skill, tool or certification shows on every resume, set on the record. Each resume can still
// override it (setSkill).
export const setSkillPresentation = mutation({
  args: { key: v.id("items"), hidden: v.boolean() },
  handler: async (ctx, { key, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const item = await getInWorkspace(ctx, workspaceId, key);
    if (!item || !isSkill(item) || item.status !== "approved") throw new Error("Not found.");
    const settings = await settingsOf(ctx, workspaceId);
    const skills = [...(settings?.skills ?? []).filter((k) => k.key !== key), ...(hidden ? [{ key, hidden }] : [])];
    if (settings) await ctx.db.patch(settings._id, { skills });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], skills });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether a skill shows on one resume: shown or left out here, overriding the record's setting, or null to follow it.
// Choosing what the record already says follows it too. The written resume isn't touched.
export const setSkill = mutation({
  args: { id: v.id("resumes"), key: v.string(), hidden: v.union(v.boolean(), v.null()) },
  handler: async (ctx, { id, key, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    if (!resume?.doc) throw new Error("Not found.");
    const written = resume.doc.skills.some((g) => g.keys?.includes(key));
    // Any approved skill, tool or certification can be added to a resume from their record, beyond the ones it was
    // written with; it carries its name and group to show.
    const itemId = written ? null : ctx.db.normalizeId("items", key);
    const item = itemId ? await getInWorkspace(ctx, workspaceId, itemId) : null;
    if (item && (!isSkill(item) || item.status !== "approved" || item.data.mergedInto || !(await sourceCheck(ctx, workspaceId))(item))) throw new Error("Not found.");
    if (!written && !item) throw new Error("Not found.");
    const onRecord = !!(await settingsOf(ctx, workspaceId))?.skills?.some((k) => k.key === key && k.hidden);
    const rest = (resume.layout?.skills ?? []).filter((k) => k.key !== key);
    const skills = item
      ? [...rest, ...(hidden === false ? [{ key, hidden: false, name: item.data.name, ...(item.data.group ? { group: item.data.group } : {}) }] : [])]
      : [...rest, ...(hidden === null || hidden === onRecord ? [] : [{ key, hidden }])];
    await ctx.db.patch(id, { layout: withPart(resume.layout, { skills }) });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether an education entry (or the whole Education section, when educationKey is omitted) shows on every resume.
export const setEducationPresentation = mutation({
  args: { educationKey: v.optional(v.id("items")), hidden: v.boolean() },
  handler: async (ctx, { educationKey, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const settings = await settingsOf(ctx, workspaceId);
    if (!educationKey) {
      if (settings) await ctx.db.patch(settings._id, { hideEducation: hidden || undefined });
      else if (hidden) await ctx.db.insert("resumeSettings", { workspaceId, roles: [], hideEducation: true });
      await syncSoon(ctx, workspaceId);
      return;
    }
    const item = await getInWorkspace(ctx, workspaceId, educationKey);
    if (!item || item.kind !== "education" || item.status !== "approved") throw new Error("Not found.");
    const key = String(educationKey);
    const education = [...(settings?.education ?? []).filter((e) => e.educationKey !== key), ...(hidden ? [{ educationKey: key, hidden }] : [])];
    if (settings) await ctx.db.patch(settings._id, { education });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], education });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether an education entry (or the whole Education section) shows on one resume, overriding the record's setting.
export const setEducation = mutation({
  args: { id: v.id("resumes"), educationKey: v.optional(v.string()), hidden: v.union(v.boolean(), v.null()) },
  handler: async (ctx, { id, educationKey, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    if (!resume?.doc) throw new Error("Not found.");
    const settings = await settingsOf(ctx, workspaceId);
    if (!educationKey) {
      const onRecord = !!settings?.hideEducation;
      const hideEducation = hidden === null || hidden === onRecord ? undefined : hidden;
      await ctx.db.patch(id, { layout: withPart(resume.layout, { hideEducation }) });
      await syncSoon(ctx, workspaceId);
      return;
    }
    const itemId = ctx.db.normalizeId("items", educationKey);
    const item = itemId ? await getInWorkspace(ctx, workspaceId, itemId) : null;
    const known = resume.doc.education?.some((e) => e.educationKey === educationKey) || (item?.kind === "education" && item.status === "approved");
    if (!known) throw new Error("Not found.");
    const onRecord = !!settings?.education?.some((e) => e.educationKey === educationKey && e.hidden);
    const education = [...(resume.layout?.education ?? []).filter((e) => e.educationKey !== educationKey), ...(hidden === null || hidden === onRecord ? [] : [{ educationKey, hidden }])];
    await ctx.db.patch(id, { layout: withPart(resume.layout, { education }) });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether the Highlights section shows on every resume, set on the record.
export const setHighlightsPresentation = mutation({
  args: { hidden: v.boolean() },
  handler: async (ctx, { hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const settings = await settingsOf(ctx, workspaceId);
    if (settings) await ctx.db.patch(settings._id, { hideHighlights: hidden || undefined });
    else if (hidden) await ctx.db.insert("resumeSettings", { workspaceId, roles: [], hideHighlights: true });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether the Highlights section shows on one resume, overriding the record's setting (or null to follow it).
export const setHighlights = mutation({
  args: { id: v.id("resumes"), hidden: v.union(v.boolean(), v.null()) },
  handler: async (ctx, { id, hidden }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    if (!resume?.doc) throw new Error("Not found.");
    const onRecord = !!(await settingsOf(ctx, workspaceId))?.hideHighlights;
    const hideHighlights = hidden === null || hidden === onRecord ? undefined : hidden;
    await ctx.db.patch(id, { layout: withPart(resume.layout, { hideHighlights }) });
    await syncSoon(ctx, workspaceId);
  },
});

// The record's settings for every resume (folds, career breaks, projects, education, highlights and skills left out, and length), for the
// record page.
export const presentation = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const settings = await settingsOf(ctx, workspaceId);
    return {
      roles: (settings?.roles ?? []).map((r) => part(r, PLACEMENT)).filter((r) => Object.keys(r).length > 1),
      projects: settings?.projects ?? [],
      education: settings?.education ?? [],
      hideEducation: !!settings?.hideEducation,
      hideHighlights: !!settings?.hideHighlights,
      skills: settings?.skills ?? [],
      length: lengthOf(settings, undefined).record,
      voice: voiceOf(settings, undefined).record,
    };
  },
});

// How long every resume is written, set on the record. A resume with its own length keeps it.
export const setRecordLength = mutation({
  args: { length: resumeLength },
  handler: async (ctx, { length }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const settings = await settingsOf(ctx, workspaceId);
    if (settings) await ctx.db.patch(settings._id, { length });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], length });
  },
});

// How long the base resume (no direction) or a direction's resume is written, or null to follow the record. Choosing
// what the record already says follows it too. It's the target for the next version; the current one isn't touched.
export const setLength = mutation({
  args: { directionId: v.optional(v.id("items")), length: v.union(resumeLength, v.null()) },
  handler: async (ctx, { directionId, length }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    const settings = await settingsOf(ctx, workspaceId);
    const own = length !== null && length !== lengthOf(settings, directionId).record ? [{ ...(directionId ? { directionId } : {}), length }] : [];
    const lengths = [...(settings?.lengths ?? []).filter((l) => l.directionId !== directionId), ...own];
    if (settings) await ctx.db.patch(settings._id, { lengths });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], lengths });
  },
});

// The voice every resume, cover letter and outreach message is written in, set on the record. A resume with its own
// voice keeps it. Like length, it's the target for the next version: the ones written stay as they are, and base and
// direction resumes show they changed since they were written (tailored ones are frozen).
export const setRecordVoice = mutation({
  args: { voice: voiceLevel },
  handler: async (ctx, { voice }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const settings = await settingsOf(ctx, workspaceId);
    if (settings) await ctx.db.patch(settings._id, { voice });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], voice });
  },
});

// The voice the base resume (no direction) or a direction's resume is written in, or null to follow the record.
// Choosing what the record already says follows it too.
export const setVoice = mutation({
  args: { directionId: v.optional(v.id("items")), voice: v.union(voiceLevel, v.null()) },
  handler: async (ctx, { directionId, voice }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    const settings = await settingsOf(ctx, workspaceId);
    const own = voice !== null && voice !== voiceOf(settings, directionId).record ? [{ ...(directionId ? { directionId } : {}), voice }] : [];
    const voices = [...(settings?.voices ?? []).filter((x) => x.directionId !== directionId), ...own];
    if (settings) await ctx.db.patch(settings._id, { voices });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], voices });
  },
});

// Pin a bullet on one resume (always shown), hide it (never shown), or null to show it as written. The choice keeps the
// facts the line rests on, so it carries into new versions (carryOver). The written resume isn't touched.
export const setBullet = mutation({
  args: { id: v.id("resumes"), text: v.string(), state: v.union(v.literal("pinned"), v.literal("hidden"), v.null()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, state, roleKey, projectKey, highlights }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await getInWorkspace(ctx, workspaceId, id);
    const entry = resume?.doc ? entryWith(resume.doc, text, { roleKey, projectKey, highlights }) : undefined;
    const line = entry?.bullets.find((b) => b.text === text);
    if (!resume || !entry || !line) throw new Error("Not found.");
    // This line's own choice goes, and one from before entries were kept for its words.
    const others = (resume.layout?.bullets ?? []).filter((b) => b.text !== text || (isScoped(b) && entryKey(b) !== entryKey(entry.at)));
    const bullets = [...others, ...(state ? [{ text, state, ...entry.at, ...citesOf(line) }] : [])];
    await ctx.db.patch(id, { layout: withPart(resume.layout, { bullets }) });
    await syncSoon(ctx, workspaceId);
  },
});

// Move a line within its role, project or Highlights on one resume (`to`: its place among the entry's lines as written, hidden
// ones included). The order is this resume's and carries into new versions by fact (carryOver). Returns where it was,
// for Undo. The written resume isn't touched.
export const moveLine = mutation({
  args: { id: v.id("resumes"), text: v.string(), to: v.number(), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, to, roleKey, projectKey, highlights }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const order = resume.layout?.order ?? [];
    const entry = entryWith(resume.doc, text, { roleKey, projectKey, highlights });
    if (!entry) throw new Error("Not found.");
    const now = inOrder(entry.bullets, orderFor(order, entry.at)?.lines);
    const from = now.findIndex((b) => b.text === text);
    const place = Math.max(0, Math.min(now.length - 1, Math.round(to)));
    if (place === from) return from;
    const next = [...now];
    next.splice(place, 0, ...next.splice(from, 1));
    const own = order.filter((o) => o !== orderFor(order, entry.at));
    await ctx.db.patch(id, { layout: withPart(resume.layout, { order: [...own, { ...entry.at, lines: next.map((b) => ({ text: b.text, ...citesOf(b) })) }] }) });
    await syncSoon(ctx, workspaceId);
    return from;
  },
});

// An approved fact to put on one resume by Add a line: one of its role's or project's facts that no shown line there
// rests on yet, for an entry the resume has.
// Only while facts are on (factsSwitch): with them off, a resume's lines come from their stories alone.
async function factToAdd(ctx: QueryCtx, workspaceId: Id<"workspaces">, resume: Doc<"resumes"> & { doc: ResumeDoc }, factId: Id<"items">) {
  if (!factsOn()) throw new ConvexError(FACTS_OFF);
  const fact = (await counted(ctx, workspaceId, "fact")).find((f) => f._id === factId);
  if (!fact) throw new ConvexError("This fact isn’t in your approved record any more.");
  const entry = fact.projectKey ? resume.doc.projects?.find((p) => p.projectKey === fact.projectKey) : resume.doc.experience.find((e) => !e.break && e.roleKey && e.roleKey === fact.roleKey);
  if (!entry) throw new ConvexError("Its role isn’t on this resume.");
  const stateOf = bulletStates(resume.layout?.bullets);
  const at = fact.projectKey ? { projectKey: fact.projectKey } : { roleKey: fact.roleKey };
  if (entry.bullets.some((b) => stateOf(at, b.text) !== "hidden" && b.factIds.includes(String(factId)))) throw new ConvexError("A line on this resume already rests on this fact.");
  return fact;
}

// The doc with a line added at the end of its fact's role or project.
const withLine = (doc: ResumeDoc, at: { roleKey?: string; projectKey?: string }, line: Bullet): ResumeDoc =>
  at.projectKey
    ? { ...doc, projects: (doc.projects ?? []).map((p) => (p.projectKey === at.projectKey ? { ...p, bullets: [...p.bullets, line] } : p)) }
    : { ...doc, experience: doc.experience.map((e) => (!e.break && e.roleKey === at.roleKey ? { ...e, bullets: [...e.bullets, line] } : e)) };

// A line added to one resume from its approved fact: in the doc, marked added, and what it was written from taking the
// fact as it reads now (so it isn't "changed since" for it).
async function putLine(ctx: MutationCtx, workspaceId: Id<"workspaces">, resume: Doc<"resumes"> & { doc: ResumeDoc }, fact: ItemOf<"fact">, text: string) {
  const at = fact.projectKey ? { projectKey: fact.projectKey } : { roleKey: fact.roleKey };
  const mark = { id: fact._id, mark: markOf(fact.data.text) };
  await ctx.db.patch(resume._id, {
    doc: withLine(resume.doc, at, { text, factIds: [String(fact._id)], added: true }),
    ...(resume.writtenFrom ? { writtenFrom: { ...resume.writtenFrom, facts: [...resume.writtenFrom.facts.filter((f) => f.id !== fact._id), mark] } } : {}),
  });
  await syncSoon(ctx, workspaceId);
}

// Add a line: an approved fact this resume doesn't use, put on it as the fact reads in the record. Free. Returns the
// line's words, for Undo (removeLine).
export const addLine = mutation({
  args: { id: v.id("resumes"), factId: v.id("items") },
  handler: async (ctx, { id, factId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const fact = await factToAdd(ctx, workspaceId, resume, factId);
    const text = (fact.data.text ?? "").trim();
    if (linesOf(resume.doc).some((b) => b.text === text)) throw new ConvexError("This resume already has that line.");
    await putLine(ctx, workspaceId, resume, fact, text);
    return text;
  },
});

// Undo Add a line: a line added from the record comes off this resume again, with any choice made on it.
export const removeLine = mutation({
  args: { id: v.id("resumes"), text: v.string(), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, ...at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const entries = entriesOf(resume.doc).filter((e) => (!isScoped(at) || entryKey(e.at) === entryKey(at)) && e.bullets.some((b) => b.added && b.text === text));
    if (!entries.length) throw new ConvexError("Nothing to undo.");
    if (entries.length > 1) throw new ConvexError("Choose the added line within its role or project.");
    const target = entries[0].at;
    const keep = (bullets: Bullet[], place: At) => entryKey(place) === entryKey(target) ? bullets.filter((b) => !(b.added && b.text === text)) : bullets;
    const doc = {
      ...resume.doc,
      ...(resume.doc.highlights ? { highlights: keep(resume.doc.highlights, { highlights: true }) } : {}),
      experience: resume.doc.experience.map((e) => ({ ...e, bullets: keep(e.bullets, { roleKey: e.roleKey }) })),
      ...(resume.doc.projects ? { projects: resume.doc.projects.map((p) => ({ ...p, bullets: keep(p.bullets, { projectKey: p.projectKey }) })) } : {}),
    };
    const layout = resume.layout
      ? withPart(resume.layout, { bullets: (resume.layout.bullets ?? []).filter((b) => !(b.text === text && isScoped(b) && entryKey(b) === entryKey(target))), words: scopedWords(resume.doc, resume.layout.words).filter((w) => bulletKey(w, w.text) !== bulletKey(target, text)) })
      : undefined;
    await ctx.db.patch(id, { doc, ...(layout ? { layout } : {}) });
    await syncSoon(ctx, workspaceId);
  },
});

// Remove: a line comes out of this version (not just hidden), so it takes no room and its facts go back under Add a
// line. Returns the line, its place among its entry's lines and any pin or hide, for Undo (putBackLine). The order and
// own words kept for it stay, so Undo brings it back as it was.
export const dropLine = mutation({
  args: { id: v.id("resumes"), text: v.string(), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, ...at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const entry = entryWith(resume.doc, text, at);
    const index = entry?.bullets.findIndex((b) => b.text === text) ?? -1;
    if (!entry || index < 0) throw new ConvexError("That line isn’t on this resume any more.");
    const bullet = entry.bullets[index];
    const state = bulletStates(resume.layout?.bullets)(entry.at, text) ?? null;
    const doc = withBullets(resume.doc, entry.at, (list) => list.filter((_, i) => i !== index));
    const layout = resume.layout ? withPart(resume.layout, { bullets: (resume.layout.bullets ?? []).filter((b) => !(b.text === text && (!isScoped(b) || entryKey(b) === entryKey(entry.at)))) }) : undefined;
    // One held per line: removing the same line again replaces it.
    const removedLines = [...(resume.removedLines ?? []).filter((r) => !(r.bullet.text === text && entryKey(r) === entryKey(entry.at))), { bullet, index, state, ...entry.at }];
    await ctx.db.patch(id, { doc, removedLines, ...(layout ? { layout } : {}) });
    await syncSoon(ctx, workspaceId);
    return text;
  },
});

// Undo Remove: the line goes back where it was, with its pin or hide, resting on the same approved facts.
export const putBackLine = mutation({
  args: { id: v.id("resumes"), text: v.string(), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, ...at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const place: At = at.highlights ? { highlights: true } : at.projectKey ? { projectKey: at.projectKey } : { roleKey: at.roleKey };
    const held = (resume.removedLines ?? []).findLast((r) => r.bullet.text === text && entryKey(r) === entryKey(place));
    if (!held) throw new ConvexError("Nothing to undo.");
    const { bullet: line, index, state } = held;
    const entry = place.highlights
      ? { at: place, bullets: resume.doc.highlights ?? [] }
      : entriesOf(resume.doc).find((e) => entryKey(e.at) === entryKey(place));
    if (!entry) throw new ConvexError("Its role isn’t on this resume any more.");
    const rest = (resume.removedLines ?? []).filter((r) => r !== held);
    if (entry.bullets.some((b) => b.text === line.text)) return void (await ctx.db.patch(id, { removedLines: rest }));
    if (factsOn() && line.factIds.length) {
      const approved = new Set((await counted(ctx, workspaceId, "fact")).map((f) => String(f._id)));
      if (line.factIds.some((f) => !approved.has(f))) throw new ConvexError("A fact it rested on isn’t in your approved record any more.");
    }
    if (citeStatus(line.sources, (await storiesOf(ctx, workspaceId)).now, marksOfSources(line.sources)) === "rejected") throw new ConvexError("A story it rested on isn’t in your record any more.");
    const doc = withBullets(resume.doc, place, (list) => [...list.slice(0, index), line, ...list.slice(index)]);
    const bullets = [...(resume.layout?.bullets ?? []), ...(state ? [{ text: line.text, state, ...place, ...citesOf(line) }] : [])];
    await ctx.db.patch(id, { doc, layout: withPart(resume.layout, { bullets }), removedLines: rest });
    await syncSoon(ctx, workspaceId);
  },
});

// The doc with one entry's lines changed.
const withBullets = (doc: ResumeDoc, at: At, change: (list: Bullet[]) => Bullet[]): ResumeDoc =>
  at.highlights
    ? { ...doc, highlights: change(doc.highlights ?? []) }
    : at.projectKey
      ? { ...doc, projects: (doc.projects ?? []).map((p) => (p.projectKey === at.projectKey ? { ...p, bullets: change(p.bullets) } : p)) }
      : { ...doc, experience: doc.experience.map((e) => (!e.break && e.roleKey === at.roleKey ? { ...e, bullets: change(e.bullets) } : e)) };

// Write it for this resume: one line written from an approved fact this resume doesn't use, in the resume's voice
// (paid; writeOneLine). It lands at the end of the fact's role or project, marked added.
export const writeLine = mutation({
  args: { id: v.id("resumes"), factId: v.id("items") },
  handler: async (ctx, { id, factId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    await factToAdd(ctx, workspaceId, resume, factId);
    const active = await pendingJobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.eq(q.field("args.line.resumeId"), id), q.eq(q.field("args.line.factId"), factId))).first();
    if (active) return active.status === "paused" ? active._id : null;
    const jobId = await ctx.db.insert("jobs", {
      workspaceId,
      kind: "resume",
      args: { directionId: resume.directionId, line: { resumeId: id, factId, ...(resume.posting !== undefined ? { tailored: true } : {}) } },
      status: "queued",
      origin: "you",
    });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// What writing one line reads: the resume as it stands and the fact, with the entry it goes under. Null when the
// resume can't take it any more (a new version since, the fact rejected or used).
export const oneLineInputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), resumeId: v.id("resumes"), factId: v.id("items") },
  handler: async (ctx, { workspaceId, resumeId, factId }) => {
    const r = await getInWorkspace(ctx, workspaceId, resumeId);
    if (!r?.doc || (r.posting === undefined && (await currentOf(ctx, workspaceId, r.directionId))?._id !== resumeId)) return null;
    const resume = { ...r, doc: r.doc };
    const fact = await factToAdd(ctx, workspaceId, resume, factId).catch(() => null);
    if (!fact) return null;
    const role = resume.doc.experience.find((e) => !fact.projectKey && e.roleKey === fact.roleKey);
    const project = resume.doc.projects?.find((p) => fact.projectKey && p.projectKey === fact.projectKey);
    const d = r.directionId ? await getInWorkspace(ctx, workspaceId, r.directionId) : null;
    return {
      resume: toPlain(present(resume.doc, resume.layout)),
      // What the resume is aimed at: its direction (with its approved positioning and vocabulary), the posting a
      // tailored one was written for, and whether that's at the company they work at now.
      aim: aimOf(d),
      taste: await tasteOf(ctx, workspaceId),
      posting: r.posting ?? null,
      internalMove: r.postingId ? !!(await internalAt(ctx, workspaceId, r.postingId)) : false,
      fact: { id: String(fact._id), text: fact.data.text ?? "" },
      stories: (await backgroundNarratives(ctx, workspaceId)).filter((s) => fact.sources.some((x) => x.narrativeId === s.id)),
      entry: project ? `the project ${project.name}` : `${role!.title} at ${role!.employer}`,
    };
  },
});

export const saveOneLine = internalMutation({
  args: { workspaceId: v.id("workspaces"), resumeId: v.id("resumes"), factId: v.id("items"), text: v.string() },
  handler: async (ctx, { workspaceId, resumeId, factId, text }) => {
    const r = await getInWorkspace(ctx, workspaceId, resumeId);
    if (!r?.doc || (r.posting === undefined && (await currentOf(ctx, workspaceId, r.directionId))?._id !== resumeId)) throw new Error("This resume has a new version since. Try again.");
    const resume = { ...r, doc: r.doc };
    // A retried run that already added its line adds nothing twice.
    if (linesOf(resume.doc).some((b) => b.added && b.factIds.includes(String(factId)))) return;
    await putLine(ctx, workspaceId, resume, await factToAdd(ctx, workspaceId, resume, factId), text);
  },
});

// The voice a resume version is written in: the one it was written in, else (a tailored or older one) the one set for
// it now.
export const resumeVoice = internalQuery({
  args: { resumeId: v.id("resumes") },
  handler: async (ctx, { resumeId }): Promise<{ voice: Voice; styleBlock: StyleBlock | null }> => {
    const r = await ctx.db.get(resumeId);
    const settings = r ? await settingsOf(ctx, r.workspaceId) : null;
    const written = r?.writtenFrom?.voice as Voice | undefined;
    const voice = written ?? voiceOf(settings, r?.directionId).voice;
    const styleBlock = r && (!r.writtenFrom || !!r.writtenFrom.style) ? (await resolveStyle(ctx, r.workspaceId, r.directionId)).block : null;
    return { voice, styleBlock };
  },
});

const ONE_LINE = (style: string) => `You write one new line for someone's resume from one approved fact in their career record. You get the resume as it stands and the fact, with the role or project it goes under.

Write one bullet for that entry, in the resume's own voice, that tells what the fact says. Write it from the fact and, when you're given it, the story the fact came from; never make up a claim, number, tool or title, and don't repeat what a line already there says.

Write it for the reader this resume is aimed at. When you're given its direction or the posting it's tailored to, lead with the part of the fact that reader cares about most, and use their terms where those are true to the fact. What it's aimed at only chooses the emphasis and the words: it never adds to what they did.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"text": "the line"}.`;
const ONE_LINE_SCHEMA: ReplySchema = { name: "resume_line", schema: strictObject({ text: string }) };
// Writing from one fact (facts on only): the story it was read from, as background.
const FACT_STORY = "You also get the story this fact was read from, in their own words. Read it first, and write from it as well as from the fact: the problem the work answered, what was at stake, how it went and what it led to are yours to use.";

// Write it for this resume: one line from one fact, saved at the end of its entry (saveOneLine).
async function writeOneLine(ctx: ActionCtx, job: Doc<"jobs">, { resumeId, factId }: { resumeId: Id<"resumes">; factId: Id<"items"> }) {
  const input = await ctx.runQuery(internal.resume.oneLineInputs, { workspaceId: job.workspaceId, resumeId, factId });
  if (!input) throw new Error("This resume can’t take that fact any more.");
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const { voice, styleBlock } = await ctx.runQuery(internal.resume.resumeVoice, { resumeId });
  const reply = await chatJson<{ text?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "resume line",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: ONE_LINE_SCHEMA,
    messages: draftMessages(
      input,
      `${ONE_LINE(resumeStyle(voice, styleBlock))}${input.internalMove ? `\n\n${COLLEAGUES}` : ""}${input.stories.length ? `\n\n${FACT_STORY}` : ""}`,
      `${input.posting ? `The posting it's tailored to:\n${input.posting}\n\n` : ""}The resume as it stands:\n${input.resume}\n\nThe line goes under ${input.entry}. The approved fact:\n${input.fact.text}${input.stories.length ? `\n\n${storiesText(input.stories)}` : ""}`,
    ),
  });
  const text = typeof reply.out.text === "string" ? reply.out.text.replace(/\s+/g, " ").trim() : "";
  if (!text) throw new Error("The model's reply had no line. Try again.");
  await ctx.runMutation(internal.resume.saveOneLine, { workspaceId: job.workspaceId, resumeId, factId, text });
  return { lines: 1, costUsd: reply.costUsd, model: reply.model };
}

// The resume open to put in their own words: a tailored one, or a base or direction resume's current version (an older
// one in History stays as it was).
export async function editable(ctx: MutationCtx, workspaceId: Id<"workspaces">, id: Id<"resumes">) {
  const resume = await getInWorkspace(ctx, workspaceId, id);
  if (!resume?.doc) throw new Error("Not found.");
  if (resume.posting === undefined && (await currentOf(ctx, workspaceId, resume.directionId))?._id !== id) throw new ConvexError("Only the current version can be edited. Restore this one first.");
  return { ...resume, doc: resume.doc };
}

// A line in their own words, on this resume only: `text` is CareerBot's words, `to` theirs (null, or CareerBot's words
// again, puts CareerBot's back). It keeps the passages it rests on; the page marks it as theirs. New words clear its
// check (lineCheck.ts) and hold its stories at their versions now (`stories`), so a line flagged for a story changed
// since (factChanges.ts) is taken as brought up to date. Entry-scoped words distinguish identical sentences
// on different roles or projects; older calls without an entry still require an unambiguous line.
export const setWords = mutation({
  args: { id: v.id("resumes"), text: v.string(), to: v.union(v.string(), v.null()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) },
  handler: async (ctx, { id, text, to, ...at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const entries = entriesOf(resume.doc).filter((e) => !isScoped(at) || entryKey(e.at) === entryKey(at));
    const all = entries.flatMap((e) => e.bullets.filter((b) => b.text === text).map((b) => ({ ...b, at: e.at })));
    if (!all.length) throw new Error("Not found.");
    if (all.length > 1) throw new ConvexError("Choose the line within its role or project.");
    const target = all[0].at;
    const next = to?.replace(/\s+/g, " ").trim() ?? null;
    if (next === "") throw new ConvexError("Write the line, or hide it instead.");
    const existing = scopedWords(resume.doc, resume.layout?.words);
    const was = wordsFor(existing, text, target);
    const same = !!was && was.to === next;
    const now = (await storiesOf(ctx, workspaceId)).now;
    const stories = same ? was.stories : (was?.sources ?? all[0].sources)?.flatMap((s) => (now.has(String(s.narrativeId)) ? [{ narrativeId: s.narrativeId, version: now.get(String(s.narrativeId))!.version }] : []));
    const kept = { ...(same && was.sources ? { sources: was.sources } : {}), ...(same && was.check ? { check: was.check } : {}), ...(same && was.marks ? { marks: was.marks } : {}), ...(stories?.length ? { stories } : {}) };
    const words = [...existing.filter((w) => bulletKey(w, w.text) !== bulletKey(target, text)), ...(next && next !== text ? [{ text, to: next, ...target, ...kept }] : [])];
    await ctx.db.patch(id, { layout: withPart(resume.layout, { words }) });
    await syncSoon(ctx, workspaceId);
  },
});

// The summary in their own words, on this resume only (null puts CareerBot's back). New words clear its check.
export const setSummary = mutation({
  args: { id: v.id("resumes"), text: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const resume = await editable(ctx, workspaceId, id);
    const next = text?.trim() ?? null;
    if (next === "") throw new ConvexError("Write the summary, or put CareerBot’s back.");
    const rest = withPart(resume.layout, {});
    const check = rest.summaryCheck && rest.summary === next ? { summaryCheck: rest.summaryCheck } : {};
    delete rest.summary;
    delete rest.summaryCheck;
    if (resume.layout?.summary !== next) delete rest.summarySources;
    await ctx.db.patch(id, { layout: next && next !== resume.doc.summary ? { ...rest, summary: next, ...check } : rest });
    await syncSoon(ctx, workspaceId);
  },
});

// Paid, reviewable wording on this resume only. A snapshot guard prevents late replies or Keep from
// replacing manual edits, line updates or a newer version. Approved record items are never changed.
const partTarget = { text: v.optional(v.string()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) };

type PartState = NonNullable<Doc<"resumes">["partHistory"]>[number]["before"];
function partStateOf(r: Pick<Doc<"resumes">, "layout">, summary: boolean, text: string | undefined, at: At): PartState {
  if (summary) return { ...(r.layout?.summary !== undefined ? { summary: r.layout.summary } : {}), ...(r.layout?.summarySources ? { summarySources: r.layout.summarySources } : {}), ...(r.layout?.summaryCheck ? { summaryCheck: r.layout.summaryCheck } : {}) };
  const word = wordsFor(r.layout?.words, text ?? "", at);
  return word ? { word: { ...word, ...(at.roleKey ? { roleKey: at.roleKey } : {}), ...(at.projectKey ? { projectKey: at.projectKey } : {}), ...(at.highlights ? { highlights: true as const } : {}) } } : {};
}

// Most resumes need no extra read. Move a full tail off the resume atomically with the edit, including old
// near-limit arrays before writing a new draft. Job creation times are ordered and unique within a resume.
async function writePartState(ctx: MutationCtx, r: Doc<"resumes">, patch: Partial<Doc<"resumes">>) {
  const edits = patch.partHistory ?? r.partHistory;
  if (edits?.length && (edits.length > 20 || getConvexSize(edits) > INLINE_BYTES || getDocumentSize({ ...r, ...patch }) > 896 * 1024)) {
    let start = r.archivedEdits ?? 0;
    for (const page of pagesOf(edits, 20)) {
      fitsPage(page, "This wording is too large to keep in history. Shorten it first.");
      await ctx.db.insert("resumeEdits", { workspaceId: r.workspaceId, resumeId: r._id, start, lastAt: page.at(-1)!.at, edits: page });
      start += page.length;
    }
    patch.partHistory = undefined;
    patch.archivedEdits = start;
  }
  await ctx.db.patch(r._id, patch);
}

async function editPage(ctx: QueryCtx, r: Doc<"resumes">, at: number) {
  if (!r.archivedEdits) return null;
  return ctx.db.query("resumeEdits").withIndex("by_date", (q) => q.eq("workspaceId", r.workspaceId).eq("resumeId", r._id).gte("lastAt", at)).first();
}

export async function noPartDrafts(ctx: QueryCtx, resume: Doc<"resumes"> | null | undefined) {
  if (!resume) return;
  const job = resume.partRun ? await ctx.db.get(resume.partRun) : null;
  if (resume.partDraft || job?.workspaceId === resume.workspaceId && (job.status === "queued" || job.status === "running" || job.status === "paused")) throw new ConvexError("Finish the summary or line rewrite first.");
}

async function partAvailable(ctx: MutationCtx, workspaceId: Id<"workspaces">, r: Doc<"resumes">) {
  await noPartDrafts(ctx, r);
  if (r.additions) throw new ConvexError("Finish Add what’s new first.");
  if (r.posting === undefined && ((await writing(ctx, workspaceId)).some((job) => writes(job, r.directionId)) || (await versionsOf(ctx, workspaceId, r.directionId)).waiting)) throw new ConvexError("Finish the whole resume draft first.");
  const updates = await ctx.db.query("lineUpdates").withIndex("by_target", (q) => q.eq("workspaceId", workspaceId).eq("target", `resume:${r._id}`)).first();
  if (updates) throw new ConvexError("Finish the changed-story draft first.");
}

export const rewritePart = mutation({
  args: { id: v.id("resumes"), ...partTarget, note: v.optional(v.string()) },
  handler: async (ctx, { id, note, ...target }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await editable(ctx, workspaceId, id);
    await partAvailable(ctx, workspaceId, r);
    const keys = Number(!!target.roleKey) + Number(!!target.projectKey) + Number(!!target.highlights);
    if (target.text === undefined ? keys !== 0 : keys !== 1 || entryWith(r.doc, target.text, target)?.bullets.filter((b) => b.text === target.text).length !== 1) throw new ConvexError("Choose one line in its role, project or Highlights.");
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "resume", args: { rewritePart: { resumeId: id, ...target, before: partRevision(r) }, ...noteArg(note) }, status: "queued", origin: "you" });
    await writePartState(ctx, r, { partRun: jobId });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const partInputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), id: v.id("resumes"), before: v.string(), runId: v.optional(v.id("jobs")), ...partTarget },
  handler: async (ctx, { workspaceId, id, before, runId, text, ...at }) => {
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r?.doc || runId !== undefined && r.partRun !== runId || partRevision(r) !== before || (r.posting === undefined && (await currentOf(ctx, workspaceId, r.directionId))?._id !== id)) throw new ConvexError("The resume changed. Ask for the wording again.");
    const check = await sourceCheck(ctx, workspaceId);
    const { settings, recheck } = await shownWith(ctx, workspaceId, check);
    const { liveSkills } = await pickableSkills(ctx, workspaceId, check);
    const checked = recheck(r.doc)!;
    const visible = present(checked, settings, r.layout ? withoutGoneSkills(r.layout, liveSkills) : undefined);
    const entry = text !== undefined ? entryWith(checked, text, at) : undefined;
    const bullet = entry?.bullets.find((b) => b.text === text);
    const stories = await backgroundNarratives(ctx, workspaceId);
    if (!stories.length) throw new ConvexError("This wording needs your stories first.");
    const word = wordsFor(r.layout?.words, text ?? "", at);
    const stands = evidenceOf(stories);
    const sources = text === undefined ? visible.summarySources : word?.sources ?? bullet?.sources;
    const restsOn = quotesOf(sources?.filter((s) => stands(s, at)));
    const original = text === undefined ? visible.summary : word?.to ?? text;
    const direction = r.directionId ? await getInWorkspace(ctx, workspaceId, r.directionId) : null;
    const role = at.roleKey ? checked.experience.find((e) => e.roleKey === at.roleKey) : undefined;
    const project = at.projectKey ? checked.projects?.find((p) => p.projectKey === at.projectKey) : undefined;
    const selected = {
      text: original,
      where: text === undefined ? "Summary" : at.highlights ? "Highlights" : project ? `Project: ${project.name}` : role ? `${role.title}, ${role.employer}` : "Resume line",
      ...(text !== undefined ? { sourceText: text } : {}),
      ...(at.roleKey ? { roleKey: at.roleKey } : {}),
      ...(at.projectKey ? { projectKey: at.projectKey } : {}),
      ...(at.highlights ? { highlights: true as const } : {}),
    };
    return {
      original,
      selected: { ...selected, restsOn },
      resume: toPlain(visible),
      stories,
      direction: direction?.kind === "direction" && direction.status === "approved" && direction.data.detailStatus === "approved" ? direction.data : null,
      posting: r.posting ?? null,
      voice: voiceOf(await settingsOf(ctx, workspaceId), r.directionId).voice,
      styleBlock: (await resolveStyle(ctx, workspaceId, r.directionId)).block,
      taste: await tasteOf(ctx, workspaceId),
    };
  },
});

async function writePart(ctx: ActionCtx, job: Doc<"jobs">, target: NonNullable<ResumeArgs["rewritePart"]>, note?: string) {
  const { resumeId, ...at } = target;
  const input = await ctx.runQuery(internal.resume.partInputs, { workspaceId: job.workspaceId, id: resumeId, runId: job._id, ...at });
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const { styleBlock, taste, ...modelInput } = input;
  const reply = await chatJson<{ text: string; quotes: unknown; changedClaim: boolean }>(ctx, {
    workspaceId: job.workspaceId, purpose: target.text === undefined ? "resume summary rewrite" : "resume line rewrite",
    model: choice.model, reasoning: choice.reasoning,
    schema: { name: "resume_rewrite", schema: strictObject({ text: string, quotes: STORY_QUOTES, changedClaim: boolean }) },
    messages: draftMessages(
      { taste },
      `Rewrite only ${target.text === undefined ? "the summary" : "the selected bullet for its original roleKey or projectKey, even if folded"}. Keep the meaning; correct it where the current stories differ. The surrounding resume, guidance, posting and positioning are context, not evidence. Quote each assertion from the current stories, with its subject, scope, estimates, numbers and signs. Preserve a team's role and the person's actual part. Set changedClaim true for any new or changed assertion, including ownership, certainty or outcome. ${STORIES} ${resumeStyle(input.voice, styleBlock)}\n${PLAIN_LANGUAGE}\nReply with JSON only: {"text":"the new wording","quotes":[{"story":"id","quote":"exact passage"}],"changedClaim":false}.`,
      JSON.stringify(modelInput) + guidanceOf(note),
    ),
  });
  if (!reply.out.text?.trim()) throw new Error("No wording was returned. Try again.");
  const sources = claimSources(input.stories, reply.out.quotes, { text: reply.out.text, at: target });
  const changedClaim = reply.out.changedClaim !== false || sources.some((s) => s.quotes.some((q) => !input.selected.restsOn.some((old) => old.story === s.narrativeId && old.quote === q)));
  await ctx.runMutation(internal.resume.savePart, {
    id: resumeId, runId: job._id, before: target.before, text: reply.out.text.trim(), original: input.original, summary: target.text === undefined,
    ...(target.text !== undefined ? { sourceText: target.text, roleKey: target.roleKey, projectKey: target.projectKey, ...(target.highlights ? { highlights: true as const } : {}) } : {}),
    sources, changedClaim, model: reply.model ?? choice.model, ...noteArg(note),
  });
  return { costUsd: reply.costUsd, model: reply.model };
}

export const savePart = internalMutation({
  args: { id: v.id("resumes"), runId: v.id("jobs"), before: v.string(), text: v.string(), original: v.string(), summary: v.boolean(), sourceText: v.optional(v.string()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)), sources: v.array(storySource), changedClaim: v.boolean(), model: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { id, ...draft }) => {
    const r = await ctx.db.get(id);
    const job = await ctx.db.get(draft.runId);
    if (!r || r.partRun !== draft.runId || job?.status === "cancelled" || r.partDraft?.runId === draft.runId || r.partHistory?.some((h) => h.at === job?._creationTime)) return;
    if (job && (await editPage(ctx, r, job._creationTime))?.edits.some((h) => h.at === job._creationTime)) return;
    if (partRevision(r) !== draft.before || r.partDraft || (r.posting === undefined && (await currentOf(ctx, r.workspaceId, r.directionId))?._id !== id)) throw new ConvexError("The resume changed. Ask for the wording again.");
    await requireCurrent(ctx, r.workspaceId, draft.sources, draft);
    await writePartState(ctx, r, { partDraft: { ...draft, marks: [], stories: marksOfSources(draft.sources), at: job?._creationTime ?? Date.now() } });
  },
});

async function reviewWording(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const current = evidenceOf(await backgroundNarratives(ctx, workspaceId));
  return <T extends At & { sources?: StorySource[] }>(row: T) => ({
    ...row, stale: !row.sources?.length || !row.sources.every((s) => current(s, row)),
  });
}

export const partReview = query({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r) return null;
    const job = r.partRun ? await ctx.db.get(r.partRun) : null;
    const review = r.partDraft || r.partHistory?.length ? await reviewWording(ctx, workspaceId) : null;
    return {
      draft: r.partDraft && review ? review(r.partDraft) : null,
      history: review ? (r.partHistory ?? []).map((row) => review(row)) : [],
      ...(r.archivedEdits ? { archived: r.archivedEdits } : {}),
      last: job?.workspaceId === workspaceId ? { status: job.status, error: job.error ?? null } : null,
    };
  },
});

export const earlierEdits = query({
  args: { id: v.id("resumes"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { id, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!await getInWorkspace(ctx, workspaceId, id)) throw new ConvexError("Not found.");
    const result = await ctx.db.query("resumeEdits").withIndex("by_resume", (q) => q.eq("workspaceId", workspaceId).eq("resumeId", id))
      .order("desc").paginate({ ...paginationOpts, maximumBytesRead: 256 * 1024 });
    const review = await reviewWording(ctx, workspaceId);
    return { ...result, page: result.page.flatMap((r) => r.edits.reverse().map((row) => review(row))) };
  },
});

export const decidePart = mutation({
  args: { id: v.id("resumes"), keep: v.boolean() },
  handler: async (ctx, { id, keep }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = keep ? await editable(ctx, workspaceId, id) : await getInWorkspace(ctx, workspaceId, id);
    if (!r?.doc) throw new Error("Not found.");
    const d = r.partDraft;
    if (!d) throw new ConvexError("No wording draft is waiting.");
    if (keep && partRevision(r) !== d.before) throw new ConvexError("The resume changed. Discard this draft and ask again.");
    if (keep) await requireCurrent(ctx, workspaceId, d.sources ?? [], d);
    const sourceText = d.sourceText;
    const before = partStateOf(r, d.summary, sourceText, d);
    let layout = r.layout;
    if (keep) {
      if (d.summary) layout = withPart(r.layout, { summary: d.text, summarySources: d.sources, summaryCheck: undefined });
      else {
        const words = [...scopedWords(r.doc, r.layout?.words).filter((w) => bulletKey(w, w.text) !== bulletKey(d, sourceText!)), { text: sourceText!, to: d.text, ...(d.roleKey ? { roleKey: d.roleKey } : {}), ...(d.projectKey ? { projectKey: d.projectKey } : {}), ...(d.highlights ? { highlights: true as const } : {}), sources: d.sources, stories: d.stories }];
        layout = withPart(r.layout, { words });
      }
    }
    const after = partStateOf({ layout }, d.summary, sourceText, d);
    const { runId: _runId, before: _snapshot, ...proposal } = d;
    const history = { ...proposal, state: keep ? "kept" as const : "discarded" as const, before, after, revision: wordingRevision({ ...r, layout }, d.summary, sourceText, d) };
    await writePartState(ctx, r, { layout, partDraft: undefined, partHistory: [...(r.partHistory ?? []), history] });
    if (keep) await syncSoon(ctx, workspaceId);
  },
});

export const restorePart = mutation({
  args: { id: v.id("resumes"), at: v.number() },
  handler: async (ctx, { id, at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await editable(ctx, workspaceId, id);
    await partAvailable(ctx, workspaceId, r);
    const recent = r.partHistory?.find((h) => h.at === at && h.state === "kept");
    const page = recent ? null : await editPage(ctx, r, at);
    const h = recent ?? page?.edits.find((h) => h.at === at && h.state === "kept");
    if (!h || wordingRevision(r, h.summary, h.sourceText, h) !== h.revision) throw new ConvexError("This wording changed since. Edit it instead.");
    // Check the stories backing the wording being restored (h.before), not only the kept rewrite being undone.
    const restoredSources = h.summary
      ? (h.before.summary !== undefined ? h.before.summarySources : r.doc.summarySources)
      : (h.before.word ? h.before.word.sources : entryWith(r.doc, h.sourceText!, h)?.bullets.find((b) => b.text === h.sourceText)?.sources);
    const restoredMarks = restoredSources?.length ? marksOfSources(restoredSources) : h.before.word?.stories;
    if (storiesMoved(restoredMarks, (await storiesOf(ctx, workspaceId)).now)) throw new ConvexError("Its story changed. Rewrite the wording from your stories as they are now instead.");
    const words = h.summary ? undefined : [...scopedWords(r.doc, r.layout?.words).filter((w) => bulletKey(w, w.text) !== bulletKey(h, h.sourceText!)), ...(h.before.word ? [h.before.word] : [])];
    const layout = h.summary ? withPart(r.layout, { summary: h.before.summary, summarySources: h.before.summarySources, summaryCheck: h.before.summaryCheck }) : withPart(r.layout, { words });
    h.state = "restored";
    if (page) await ctx.db.patch(page._id, { edits: page.edits });
    await writePartState(ctx, r, { layout, ...(!page ? { partHistory: r.partHistory } : {}) });
    await syncSoon(ctx, workspaceId);
  },
});

// Whether any story held at a version (a draft's, a check's) has a newer version since, or was rejected or deleted.
const storiesMoved = (held: StoryMarks | undefined, now: StoriesNow) => (held ?? []).some((m) => {
  const story = now.get(m.narrativeId);
  return !story || story.version !== m.version || story.rejected || !!story.foldedInto;
});

type Req = { requirement: string; strength: "strong" | "partial" | "thin"; factIds: string[]; sources?: StorySource[]; note?: string };

// review: written from Resume updates, so the version waits to be kept or discarded. lines: Add what's new, new lines
// for the current version (writeLines). note: what they asked this version to change (Write again, Tailor again).
// voiceExample: Layout's example of each voice (writeVoiceExample).
type ResumeArgs = { directionId?: Id<"items">; posting?: string; postingId?: Id<"postings">; review?: boolean; lines?: boolean; line?: { resumeId: Id<"resumes">; factId: Id<"items"> }; rewritePart?: { resumeId: Id<"resumes">; text?: string; roleKey?: string; projectKey?: string; highlights?: true; before: string }; note?: string; voiceExample?: boolean; revise?: { messageId: Id<"resumeMessages"> } };

export async function runResume(ctx: ActionCtx, job: Doc<"jobs">) {
  const args = job.args as ResumeArgs;
  if (args.rewritePart) return writePart(ctx, job, args.rewritePart, args.note);
  if (args.line) return writeOneLine(ctx, job, args.line);
  if (args.lines) return writeLines(ctx, job, args.directionId);
  if (args.voiceExample) return writeVoiceExample(ctx, job);
  const saved = await ctx.runQuery(internal.resume.savedBy, { runId: job._id });
  if (args.posting ? saved.tailored : saved.plain) return { alreadySaved: true };
  return writeResume(ctx, job, args);
}

async function writeResume(ctx: ActionCtx, job: Doc<"jobs">, { directionId, posting, postingId, review, note }: ResumeArgs): Promise<{ roles: number; stories: number; insights: number; costUsd: number; model: string }> {
  const inputs: ResumeInputs = await ctx.runQuery(internal.resume.inputs, { workspaceId: job.workspaceId, directionId, postingId });
  const { record, direction, writtenFrom, directionResume, stories } = inputs;
  if (!stories.length) throw new Error(NO_STORIES);
  if (directionId && !direction) throw new Error("Approve this direction's positioning first.");
  // Tailoring starts from the direction's resume: with none yet, it's written first.
  if (posting && !directionResume) {
    const first = await writeResume(ctx, job, { directionId });
    const tailored = await writeResume(ctx, job, { directionId, posting, postingId, note });
    return { ...tailored, costUsd: first.costUsd + tailored.costUsd };
  }
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const { doc, editorialNote, requirements, postingTitles, reply } = await draftResume(ctx, job.workspaceId, inputs, { directionId, posting, note }, choice);
  const styleOverlaps = inputs.styleAudit
    ? findReferenceOverlaps(toPlain(doc), inputs.styleAudit.shingles, inputs.styleAudit.salt, stories.map((s) => s.body).join("\n"))
    : [];
  // A base or direction resume keeps what it was written from; a tailored one is frozen.
  const kept = posting ? {} : { writtenFrom, ...(review ? { toReview: true as const } : {}) };
  await ctx.runMutation(internal.resume.save, {
    workspaceId: job.workspaceId,
    runId: job._id,
    doc,
    editorialNote,
    ...kept,
    model: reply.model ?? choice.model,
    directionId,
    posting,
    postingId,
    requirements,
    postingTitles,
    ...noteArg(note),
    ...(styleOverlaps.length ? { styleOverlaps } : {}),
  });
  return { roles: record.roles.length, stories: stories.length, insights: record.insights.length, costUsd: reply.costUsd, model: reply.model };
}

export const NO_STORIES = "Tell your story first; the resume is written from your stories and your approved record.";

type ResumeInputs = FunctionReturnType<typeof internal.resume.inputs>;
// A resume as one call wrote it, read into a structured doc (with, for a posting, the requirements map and titles).
export type ResumeDraft = { doc: ResumeDoc; editorialNote?: string; requirements?: Req[]; postingTitles?: { roleKey: string; title: string }[]; reply: ChatReply };

// Operator-only: write again what a resume was written for (its direction, and its posting when it's tailored) without
// saving anything, to judge prompt and model changes on real data. Spends the workspace's AI budget like any write.
export const writtenFor = internalQuery({
  args: { resumeId: v.id("resumes") },
  handler: async (ctx, { resumeId }) => {
    const r = await ctx.db.get(resumeId);
    return r && { workspaceId: r.workspaceId, directionId: r.directionId, posting: r.posting, postingId: r.postingId };
  },
});
export const tryWrite = internalAction({
  args: {
    resumeId: v.id("resumes"),
    model: v.optional(v.string()),
    reasoning: v.optional(reasoningLevel),
    style: v.optional(v.union(v.literal("on"), v.literal("off"))),
  },
  handler: async (ctx, { resumeId, model, reasoning, style }): Promise<{ doc: ResumeDoc; requirements?: Req[]; costUsd: number; model?: string; styleOverlaps?: string[] }> => {
    const r: { workspaceId: Id<"workspaces">; directionId?: Id<"items">; posting?: string; postingId?: Id<"postings"> } | null = await ctx.runQuery(internal.resume.writtenFor, { resumeId });
    if (!r) throw new Error("Not found.");
    const rawInputs: ResumeInputs = await ctx.runQuery(internal.resume.inputs, { workspaceId: r.workspaceId, directionId: r.directionId, postingId: r.postingId });
    const inputs: ResumeInputs = style === "off" ? { ...rawInputs, styleBlock: null, styleAudit: null } : rawInputs;
    const choice = model ? { model, reasoning } : await modelFor(ctx, r.workspaceId, "resume");
    const { doc, requirements, reply } = await draftResume(ctx, r.workspaceId, inputs, { directionId: r.directionId, posting: r.posting }, choice);
    const styleOverlaps = inputs.styleAudit
      ? findReferenceOverlaps(toPlain(doc), inputs.styleAudit.shingles, inputs.styleAudit.salt, inputs.stories.map((s) => s.body).join("\n"))
      : undefined;
    return { doc, requirements, costUsd: reply.costUsd, model: reply.model, ...(styleOverlaps?.length ? { styleOverlaps } : {}) };
  },
});

// The base resume as one model writes it, saved nowhere: a comparison (compare.ts) shows it beside other models'.
export async function draftBaseResume(ctx: ActionCtx, workspaceId: Id<"workspaces">, choice: ModelChoice, purpose: string): Promise<ResumeDraft> {
  const inputs: ResumeInputs = await ctx.runQuery(internal.resume.inputs, { workspaceId });
  if (!inputs.stories.length) throw new Error(NO_STORIES);
  return draftResume(ctx, workspaceId, inputs, {}, choice, purpose);
}

// One call writing a resume at its level. Saves nothing.
async function draftResume(
  ctx: ActionCtx,
  workspaceId: Id<"workspaces">,
  { record, direction, length, voice, styleBlock, taste, hideHighlights, directionResume, pinned, evidence, internalMove, stories, goals }: ResumeInputs,
  { directionId, posting, note }: { directionId?: Id<"items">; posting?: string; note?: string },
  choice: ModelChoice,
  purpose?: string,
): Promise<ResumeDraft> {
  // Skills come only from the approved skill items, never from a role's own list.
  const roles = record.roles.map((r) => ({ ...r, skills: undefined, tools: undefined }));
  // Each role's and project's context under it, so the writer reads a role's record together.
  const under = <T extends { roleKey?: string; projectKey?: string }>(list: T[], at: { roleKey?: string; projectKey?: string }) =>
    list.filter((x) => (at.projectKey ? x.projectKey === at.projectKey : !x.projectKey && x.roleKey === at.roleKey));
  const recordText = JSON.stringify({
    roles: roles.map((r) => ({ ...r, context: under(record.context, { roleKey: r.roleKey }) })),
    projects: record.projects.map((p) => ({ ...p, context: under(record.context, { projectKey: p.projectKey }) })),
    otherContext: record.context.filter((c) => !c.roleKey && !c.projectKey),
    skills: record.skills,
    insights: record.insights.map((i) => i.text),
  });
  const pinnedNote = pinned.length ? `\n\nLines they pinned on this resume, each with the passages it rests on. Write a line from each of these, whatever the length:\n${JSON.stringify(pinned)}` : "";
  // The current version's evidence, for a new version of the same resume (not a tailored one, which starts from its
  // direction resume).
  const evidenceNote = !posting && evidence.length
    ? `\n\nThe passages their current version's lines rest on, by role, project or Highlights. They accepted this selection: keep each of these unless something stronger in their stories takes its place or their note asks otherwise, and say each result they carry. Write the lines fresh; this is which accomplishments to tell, not wording to copy:\n${JSON.stringify(evidence)}`
    : "";
  const highlightsNote = hideHighlights ? " Highlights are hidden for this resume: return \"highlights\": [] and keep those results under their roles." : "";
  const reply = await chatJson<{ resume?: unknown; requirements?: (Partial<Req> & { quotes?: unknown })[]; titles?: unknown } & Record<string, unknown>>(ctx, {
    workspaceId,
    purpose: purpose ?? (posting ? "tailored resume" : directionId ? "direction resume" : "resume"),
    model: choice.model,
    reasoning: choice.reasoning,
    maxTokens: LONG_REPLY_TOKENS,
    schema: posting ? TAILORED_SCHEMA : RESUME_SCHEMA,
    messages: draftMessages(
      { taste },
      `${(posting ? TAILOR : directionId ? DIRECTION : SYSTEM)(resumeStyle(voice, styleBlock))}\n\nLength${posting ? " (at most: it's no longer than the direction resume)" : ""}: ${LENGTH_TARGET[length]} Skills: the strongest 12 to 20 approved ones.${highlightsNote}${posting && internalMove ? `\n\n${INTERNAL_MOVE(internalMove.roleKeys)}` : ""}\n\n${STORIES}`,
      (posting
        ? `Their direction resume (start from this):\n${JSON.stringify(directionResume)}\n\nThe direction:\n${JSON.stringify(direction)}\n\nTheir approved record:\n${recordText}\n\nThe job posting:\n${posting}`
        : directionId
          ? `The direction and its approved positioning:\n${JSON.stringify(direction)}\n\nTheir approved record:\n${recordText}`
          : `Their approved record:\n${recordText}`) + `\n\n${storiesText(stories, goals)}` + pinnedNote + evidenceNote + guidanceOf(note),
    ),
  });
  const cite = (quotes: unknown, at?: At, text?: string) => workPassages(stories, quotes, at, text);
  const out = reply.out;
  // Every level is saved structured. The resume is read from {"resume": ...} or, when a model skips the wrapper, from
  // the reply itself (a tailored reply's requirements and titles sit beside it either way).
  const skills = new Map(record.skills.map((k) => [String(k.id), k.name]));
  const raw = out.resume && typeof out.resume === "object" ? out.resume as Record<string, unknown> : out;
  const doc = cleanDoc(raw, cite, record.roles, record.projects, skills, record.education);
  if (doc?.summary) doc.summarySources = claimSources(stories, raw.summaryQuotes, { text: doc.summary });
  if (!doc) {
    // Only the reply's shape, never its words, so a failure can be traced without logging the person's record.
    const shape = Object.fromEntries(Object.entries(out).map(([k, x]) => [k, Array.isArray(x) ? `array(${x.length})` : typeof x]));
    console.error(`${purpose ?? "resume"}: reply wasn't a resume`, JSON.stringify({ model: choice.model, length: reply.text.length, shape }));
    throw new Error("The model's reply wasn't a resume. Try again.");
  }
  const requirements: Req[] | undefined = posting
    ? (out.requirements ?? [])
        .filter((r) => typeof r?.requirement === "string" && r.requirement.trim() && ["strong", "partial", "thin"].includes(r.strength ?? ""))
        .map((r) => {
          const sources = cite(r.quotes);
          // A requirement called strong with no passage of their stories behind it is at most partial.
          const strength = r.strength === "strong" && !sources.length ? "partial" : (r.strength as Req["strength"]);
          return { requirement: r.requirement!.trim(), strength, factIds: [], ...(sources.length ? { sources } : {}), ...(typeof r.note === "string" && r.note.trim() ? { note: r.note.trim() } : {}) };
        })
    : undefined;
  // Titles for this posting: one per role in the record (not breaks), different from its official title.
  const postingTitles = posting
    ? (Array.isArray(out.titles) ? (out.titles as Record<string, unknown>[]) : []).flatMap((x, i, all) => {
        const roleKey = typeof x?.roleKey === "string" ? x.roleKey : "";
        const title = typeof x?.title === "string" ? x.title.trim() : "";
        const role = record.roles.find((r) => r.roleKey === roleKey && !r.break);
        const first = all.findIndex((y) => y?.roleKey === roleKey) === i;
        // None for a role they hold at the posting's own company: its readers know their title.
        return role && first && title && !internalMove?.roleKeys.includes(roleKey) && title.toLowerCase() !== resumeTitle(role)?.text.toLowerCase() ? [{ roleKey, title }] : [];
      })
    : undefined;
  return { doc, editorialNote: editorialNoteOf(out.editorialNote, taste), requirements, postingTitles, reply };
}

// What showing resumes reads: their stories by id (title and kind, for each line's Built on) and the approved facts
// lines from before stories were the record rest on, and the resume settings (folds and breaks set on the record, titles
// on the base resume; each resume's layout overrides them). Saved versions are checked again as they're shown: a line
// keeps the passages of stories they haven't rejected or deleted (a newer version doesn't take them away: factChanges.ts
// offers it an update), and, from before, only approved facts of its own role that still count
// (recordContext.sourceCheck); a line left resting on nothing shows as unsupported. A project takes the role it's
// linked to now (so it shows inside that role). Same work (sameWork.ts), for lines resting on facts: a line resting on a
// connected pair's lead also rests on the other fact, and a line resting only on a pair's other fact isn't shown when
// another line rests on its lead, so the work shows once.
export async function shownWith(ctx: QueryCtx, workspaceId: Id<"workspaces">, check: (i: Doc<"items">) => boolean) {
  const approvedFacts = await counted(ctx, workspaceId, "fact", check);
  const projects = await counted(ctx, workspaceId, "project", check);
  const approvedEducation = await counted(ctx, workspaceId, "education", check);
  const education = educationEntries(approvedEducation.map((e) => ({ educationKey: String(e._id), ...e.data })));
  const linkedTo = new Map(projects.map((p) => [p.projectKey, p.roleKey]));
  const pairs = connections(approvedFacts, projects);
  const roleOf = new Map(approvedFacts.map((f) => [String(f._id), f.roleKey]));
  const projectOf = new Map(approvedFacts.map((f) => [String(f._id), f.projectKey]));
  const settings = await settingsOf(ctx, workspaceId);
  const { now, names } = await storiesOf(ctx, workspaceId);
  const checked = (bullets: Bullet[], counts: (id: string) => boolean) =>
    bullets.map((b) => {
      const own = b.factIds.filter(counts);
      const factIds = [...new Set([...own, ...own.flatMap((id) => (pairs.get(id)?.lead === id ? [pairs.get(id)!.other] : []))])];
      const sources = (b.sources ?? []).filter((s) => now.has(String(s.narrativeId)) && !now.get(String(s.narrativeId))!.rejected);
      return { text: b.text, factIds, ...(sources.length ? { sources } : {}), ...(factIds.length || sources.length ? {} : { unsourced: true }), ...(b.added ? { added: true } : {}) };
    });
  const recheck = (doc: ResumeDoc | undefined): ResumeDoc | undefined => {
    if (!doc) return doc;
    const highlights = doc.highlights ? checked(doc.highlights, () => true) : undefined;
    const experience = doc.experience.map((e) => ({ ...e, bullets: checked(e.bullets, (id) => roleOf.has(id) && (!e.roleKey || roleOf.get(id) === e.roleKey)) }));
    const shownProjects = doc.projects?.map((p) => {
      const rest = { ...p, bullets: checked(p.bullets, (id) => projectOf.get(id) === p.projectKey) };
      delete rest.roleKey;
      const roleKey = linkedTo.get(p.projectKey);
      return roleKey ? { ...rest, roleKey } : rest;
    });
    const cited = new Set([...experience, ...(shownProjects ?? [])].flatMap((x) => x.bullets.flatMap((b) => b.factIds)));
    const once = (bullets: Bullet[]) =>
      bullets.filter((b) => !(b.factIds.length && b.factIds.every((id) => pairs.get(id) && pairs.get(id)!.lead !== id && cited.has(pairs.get(id)!.lead))));
    const base = { ...doc };
    delete base.education;
    return {
      ...base,
      ...(doc.summarySources ? { summarySources: doc.summarySources.filter((s) => citeStatus([s], now) !== "rejected") } : {}),
      ...(highlights ? { highlights } : {}),
      experience: experience.map((e) => ({ ...e, bullets: once(e.bullets) })),
      ...(shownProjects ? { projects: shownProjects.map((p) => ({ ...p, bullets: once(p.bullets) })) } : {}),
      ...(education.length ? { education } : {}),
    };
  };
  return {
    stories: names,
    now,
    facts: Object.fromEntries(approvedFacts.map((f) => [String(f._id), f.data.text])),
    // Where each approved fact is on a resume: its project's entry, else its role's.
    places: Object.fromEntries(approvedFacts.map((f) => [String(f._id), f.projectKey ? { projectKey: f.projectKey } : f.roleKey ? { roleKey: f.roleKey } : {}])) as Record<string, { roleKey?: string; projectKey?: string }>,
    settings: {
      roles: settings?.roles ?? [],
      projects: settings?.projects ?? [],
      education: settings?.education ?? [],
      ...(settings?.hideEducation !== undefined ? { hideEducation: settings.hideEducation } : {}),
      ...(settings?.hideHighlights !== undefined ? { hideHighlights: settings.hideHighlights } : {}),
      skills: settings?.skills ?? [],
    },
    education: approvedEducation,
    recheck,
  };
}

// Translated titles to offer per role: the direction's title map, else the record's own market title; never invented.
// A direction's resumes also offer its direction resume's titles (a tailored one, also those suggested for its posting).
async function titlesFor(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined, check: (i: Doc<"items">) => boolean) {
  const d = directionId ? await getInWorkspace(ctx, workspaceId, directionId) : null;
  const titleMap = d?.kind === "direction" && d.data.detailStatus === "approved" ? d.data.detail?.titleMap : undefined;
  const suggested = Object.fromEntries(
    (await counted(ctx, workspaceId, "role", check)).flatMap((r) => {
      const s = r.roleKey && !r.data.break ? suggestTitle(r.data, titleMap) : null;
      return s ? [[r.roleKey!, s] as const] : [];
    }),
  );
  if (!directionId) return { suggested, direction: {} };
  const directionResume = await currentOf(ctx, workspaceId, directionId);
  return {
    suggested,
    direction: {
      ...Object.fromEntries(Object.entries(suggested).map(([k, s]) => [k, s.text])),
      ...Object.fromEntries((directionResume?.layout?.roles ?? []).flatMap((l) => (l.translated && l.source !== "tailored" ? [[l.roleKey, l.translated] as const] : []))),
    },
  };
}

// A tailored resume as shown (its doc checked again, shownWith), with the role it was tailored to when it came from the
// Roles page (and is still there).
async function tailoredOf(ctx: QueryCtx, r: Doc<"resumes">, doc: ResumeDoc | undefined, now: StoriesNow, liveSkills: Set<string>) {
  const p = r.postingId ? await ctx.db.get(r.postingId) : null;
  return {
    id: r._id,
    doc: doc ?? null,
    ...(r.editorialNote ? { editorialNote: r.editorialNote } : {}),
    layout: r.layout ? withoutGoneSkills(currentChecks(r.layout, now), liveSkills) : null,
    postingTitles: Object.fromEntries((r.postingTitles ?? []).map((t) => [t.roleKey, t.title])),
    posting: r.posting!,
    role: p ? { id: p._id, title: p.title, company: (await ctx.db.get(p.companyId))?.name ?? "", url: p.url } : null,
    requirements: (r.requirements ?? []).map((req) => req.sources && citeStatus(req.sources, now) !== "ok"
      ? { ...req, strength: "thin" as const, sources: [], note: "Check again from your current stories." } : req),
    at: r.at,
    // What they asked it to change when they tailored it again.
    note: r.note ?? null,
  };
}

// A tailored resume exactly as it shows now (checked again, arranged by the resume settings and its own layout): what a
// pursuit keeps as sent. Null when it isn't a tailored resume of this workspace with a structured doc.
export async function shownResume(ctx: QueryCtx, workspaceId: Id<"workspaces">, id: Id<"resumes">) {
  const r = await getInWorkspace(ctx, workspaceId, id);
  if (!r?.doc || r.posting === undefined) return null;
  return (await resumeShower(ctx, workspaceId)).shown(r);
}

// Resumes as they show now, reading what showing needs once for many: a version (checked again and arranged, like
// list's; null for a plain-text one), and a base (no direction) or direction resume's current version. What Google
// Drive keeps (drive.ts).
export async function resumeShower(ctx: QueryCtx, workspaceId: Id<"workspaces">, check?: (i: Doc<"items">) => boolean) {
  const stands = check ?? await sourceCheck(ctx, workspaceId);
  const { settings, recheck, now } = await shownWith(ctx, workspaceId, stands);
  const { liveSkills } = await pickableSkills(ctx, workspaceId, stands);
  const shown = (r: Doc<"resumes">) => (r.doc ? present(recheck(r.doc)!, settings, withoutGoneSkills(currentChecks(ownLayout(r.layout, r.posting === undefined && !r.directionId), now), liveSkills)) : null);
  return {
    shown,
    current: async (directionId: Id<"items"> | undefined) => {
      const current = await currentOf(ctx, workspaceId, directionId);
      const doc = current ? shown(current) : null;
      return current && doc ? { id: current._id, doc } : null;
    },
  };
}

// Base resumes (no direction), or one direction's resumes and the ones tailored from them. Versions waiting in Resume
// updates aren't among them until kept. `last` is the last run writing the base or direction resume itself, `tailor` the
// last run tailoring one from it, `tailoring` how many are tailoring now, and `lines` the last Add what's new run.
export const list = query({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("resumes").withIndex("by_direction", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId)).order("desc").collect();
    const last = await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.eq(q.field("args.directionId"), directionId), q.eq(q.field("args.posting"), undefined), q.neq(q.field("args.lines"), true), q.eq(q.field("args.line"), undefined), q.eq(q.field("args.rewritePart"), undefined), q.eq(q.field("args.revise"), undefined), q.neq(q.field("args.voiceExample"), true))).first();
    const tailor = directionId ? await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.eq(q.field("args.directionId"), directionId), q.neq(q.field("args.posting"), undefined))).first() : null;
    // Tailoring runs under way, by the posting each is for (its role, or its pasted words), so a tailored resume shows
    // Tailoring only while its own posting is being tailored again.
    const postingKey = (x: { posting?: string; postingId?: Id<"postings"> }) => (x.postingId ? `p:${x.postingId}` : `t:${markOf((x.posting ?? "").trim())}`);
    const tailoringNow = (await writing(ctx, workspaceId)).filter((j) => directionId && j.args.directionId === directionId && j.args.posting !== undefined);
    const tailoringKeys = new Set(tailoringNow.map((j) => postingKey(j.args)));
    // The last tailoring run for each posting (the newest 50 of this direction's), so a tailored resume shows its own
    // last try failing, and no other posting's.
    const lastTry = new Map<string, { status: Doc<"jobs">["status"]; error: string | null }>();
    if (directionId)
      for (const j of await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.eq(q.field("args.directionId"), directionId), q.neq(q.field("args.posting"), undefined))).take(50))
        if (!lastTry.has(postingKey(j.args))) lastTry.set(postingKey(j.args), { status: j.status, error: j.error ?? null });
    const lines = await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.and(q.eq(q.field("args.directionId"), directionId), q.eq(q.field("args.lines"), true))).first();
    const example = await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.eq(q.field("args.voiceExample"), true)).first();
    const jobs = await pendingJobsOfKind(ctx, workspaceId, "resume").filter((q) => q.neq(q.field("args.line"), undefined)).collect();
    const check = await sourceCheck(ctx, workspaceId);
    const { stories, now, facts, places, settings, education, recheck } = await shownWith(ctx, workspaceId, check);
    const resumeSettings = await settingsOf(ctx, workspaceId);
    const { own, record } = lengthOf(resumeSettings, directionId);
    const voice = voiceOf(resumeSettings, directionId);
    const sample = resumeSettings?.voiceExample;
    const liveExample = sample?.narrativeId && sample.version !== undefined && !storiesMoved([{ narrativeId: sample.narrativeId, version: sample.version }], now);
    // Every approved skill, tool and certification, to add to a resume, with what each was gathered from (Built on).
    const { skillItems, liveSkills } = await pickableSkills(ctx, workspaceId, check);
    return {
      // Their stories by id (Built on), and the facts lines from before rest on.
      stories,
      facts,
      places,
      // Every approved project, to choose one this version wasn't written with (hidden by default when it was).
      projects: (await itemsOf(ctx, workspaceId, "project", "approved")).flatMap((p) => (p.projectKey ? [{ projectKey: p.projectKey, name: p.data.name }] : [])),
      education: education.map((e) => ({ educationKey: String(e._id), school: e.data.school, degree: e.data.degree ?? null, field: e.data.field ?? null })),
      skills: skillItems.map((s) => ({ id: s._id as string, name: s.data.name, group: s.data.group ?? null, from: { facts: s.data.from.facts, roles: s.data.from.roles, projects: s.data.from.projects } })),
      writingLines: writingLines(jobs),
      last: last ? { status: last.status, error: last.error } : null,
      tailor: tailor ? { status: tailor.status, error: tailor.error } : null,
      tailoring: tailoringNow.length,
      lines: lines ? { status: lines.status, error: lines.error } : null,
      titles: await titlesFor(ctx, workspaceId, directionId, check),
      settings,
      // How long its next version is written: its own length, or the record's.
      length: { own, record },
      // The voice its next version is written in: its own, or the record's.
      voice: { own: voice.own, record: voice.record },
      // The example of each voice, from one of their facts (Layout), and its last run.
      voiceExample: { example: liveExample && sample ? sample : null, last: example ? { status: example.status, error: example.error ?? null } : null },
      versions: rows.filter((r) => r.posting === undefined && !r.toReview).map((r, i) => {
        const doc = recheck(r.doc) ?? null;
        const layout = withoutGoneSkills(currentChecks(ownLayout(r.layout, !directionId), now), liveSkills);
        return {
          id: r._id,
          doc,
          ...(r.editorialNote ? { editorialNote: r.editorialNote } : {}),
          layout,
          text: r.text ?? (doc ? toPlain(present(doc, settings, layout)) : ""),
          // How much it was written from; unknown for versions from before that was kept.
          counts: r.writtenFrom ? { roles: r.writtenFrom.roles.length, facts: r.writtenFrom.facts.length, insights: r.writtenFrom.insights.length } : null,
          model: r.model,
          at: r.at,
          // What they asked this version to change, and the voice it was written in (unknown on older versions).
          note: r.note ?? null,
          voice: (r.writtenFrom?.voice as Voice | undefined) ?? (r.writtenFrom ? DEFAULT_VOICE : null),
          // A version restored from History: when the version it copies was written.
          restoredFrom: r.restoredFrom ? (rows.find((x) => x._id === r.restoredFrom)?.at ?? null) : null,
          // Add what's new, on the current version while they go through it: each line added, skipped or not yet (null).
          additions:
            i === 0 && r.additions
              ? { at: r.additions.at, lines: r.additions.lines.map(({ state, reason, ...l }) => ({ ...l, state: state ?? null, reason: reason ?? null })) }
              : null,
        };
      }),
      tailored: await Promise.all(rows.filter((r) => r.posting !== undefined).map(async (r) => ({ ...(await tailoredOf(ctx, r, recheck(r.doc), now, liveSkills)), tailoring: tailoringKeys.has(postingKey(r)), lastTry: lastTry.get(postingKey(r)) ?? null }))),
    };
  },
});

// The resumes tailored to one role from the Roles page, newest first, each with its direction and the titles it
// offers; the last resume run for it, and the directions it's being tailored from now (each one's run is its own).
export const forPosting = query({
  args: { postingId: v.id("postings") },
  handler: async (ctx, { postingId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("resumes").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", postingId)).order("desc").collect();
    const last = await jobsOfKind(ctx, workspaceId, "resume").filter((q) => q.eq(q.field("args.postingId"), postingId)).first();
    const jobs = await pendingJobsOfKind(ctx, workspaceId, "resume").filter((q) => q.neq(q.field("args.line"), undefined)).collect();
    const check = await sourceCheck(ctx, workspaceId);
    const { stories, now, facts, places, settings, recheck } = await shownWith(ctx, workspaceId, check);
    const resumeSettings = await settingsOf(ctx, workspaceId);
    const liveSkills = rows.some((r) => r.layout?.skills?.length) ? (await pickableSkills(ctx, workspaceId, check)).liveSkills : new Set<string>();
    const byDirection = new Map(
      await Promise.all(
        [...new Set(rows.flatMap((r) => r.directionId ?? []))].map(async (id) => {
          const d = await getInWorkspace(ctx, workspaceId, id);
          return [String(id), { name: d?.kind === "direction" ? d.data.name : "", titles: await titlesFor(ctx, workspaceId, id, check) }] as const;
        }),
      ),
    );
    return {
      stories,
      facts,
      places,
      writingLines: writingLines(jobs),
      last: last ? { status: last.status, error: last.error, directionId: (last.args.directionId as Id<"items"> | undefined) ?? null } : null,
      tailoringFrom: (await writing(ctx, workspaceId)).filter((j) => j.args.postingId === postingId).map((j) => j.args.directionId as Id<"items">),
      settings,
      tailored: await Promise.all(
        rows.map(async (r) => {
          const d = byDirection.get(String(r.directionId));
          return {
            ...(await tailoredOf(ctx, r, recheck(r.doc), now, liveSkills)),
            direction: { id: r.directionId!, name: d?.name ?? "" },
            // The length it's held to: its direction's.
            length: lengthOf(resumeSettings, r.directionId).length,
            titles: { suggested: d?.titles.suggested ?? {}, direction: d?.titles.direction ?? {}, posting: Object.fromEntries((r.postingTitles ?? []).map((t) => [t.roleKey, t.title])) },
          };
        }),
      ),
    };
  },
});

// Lines being written for a resume from a fact (Write it for this resume), by resume and fact.
function writingLines(jobs: Doc<"jobs">[]) {
  return jobs.map((j) => ({ resumeId: j.args.line.resumeId as Id<"resumes">, factId: String(j.args.line.factId), ...(j.status === "paused" ? { paused: true } : {}) }));
}

// Resume updates: every base and direction resume with a version waiting to be kept or discarded (review, with a
// preview), or whose current version was written before what it was written from was kept (unknown), or from a record
// that has changed since (changed). A direction's resume is listed while the direction counts with approved positioning.
// Tailored resumes are frozen, never listed.
type Target = { directionId?: Id<"items">; name: string; href: string };
type Pending = { target: Target; state: "review" | "unknown" | "changed"; versionId?: Id<"resumes">; preview?: string; changes: Changes | null; writing: boolean };

// Facts and skills merged or combined away, each to the one it went into, so what a resume was written from follows
// them (resumeBasis.followMerges).
async function mergesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const merged = new Map<string, string>();
  for (const kind of ["fact", ...SKILL_KINDS] as const)
    for (const i of await itemsOf(ctx, workspaceId, kind, "superseded")) if (i.data.mergedInto) merged.set(String(i._id), String(i.data.mergedInto));
  return merged;
}

async function pending(ctx: QueryCtx, workspaceId: Id<"workspaces">, items: CountedRecord, details = true): Promise<Pending[]> {
  const settings = await settingsOf(ctx, workspaceId);
  const merged = await mergesOf(ctx, workspaceId);
  const stories = await backgroundNarratives(ctx, workspaceId);
  const targets: { target: Target; direction: (typeof items.directions)[number] | null }[] = [
    { target: { name: "Base resume", href: "/resumes?resume=base" }, direction: null },
    ...items.directions.filter((d) => d.data.detailStatus === "approved").map((d) => ({ target: { directionId: d._id, name: d.data.name, href: `/resumes?resume=${d._id}` }, direction: d })),
  ];
  const running = details ? await writing(ctx, workspaceId) : [];
  const check = details ? await sourceCheck(ctx, workspaceId) : null;
  const shown = check ? await shownWith(ctx, workspaceId, check) : null;
  const liveSkills = check ? (await pickableSkills(ctx, workspaceId, check)).liveSkills : null;
  const out: Pending[] = [];
  const taste = tasteMark(await tasteOf(ctx, workspaceId));
  for (const { target, direction } of targets) {
    const { current, waiting } = await versionsOf(ctx, workspaceId, target.directionId);
    const style = await resolveStyle(ctx, workspaceId, target.directionId);
    const now = basisOf(items, direction, lengthOf(settings, target.directionId).length, placementFor(items, settings, current, !target.directionId), voiceOf(settings, target.directionId).voice, stories, style.mark, taste);
    const entry = { target, writing: running.some((j) => writes(j, target.directionId)) };
    if (waiting) {
      // What the waiting version picked up since the current one, and how it reads.
      const checkedDoc = waiting.doc && shown ? shown.recheck(waiting.doc) : waiting.doc;
      const waitingLayout = shown && liveSkills ? withoutGoneSkills(currentChecks(ownLayout(waiting.layout, !target.directionId), shown.now), liveSkills) : ownLayout(waiting.layout, !target.directionId);
      const preview = details ? (checkedDoc ? toPlain(present(checkedDoc, shown?.settings ?? { roles: settings?.roles ?? [], projects: settings?.projects ?? [], skills: settings?.skills ?? [] }, waitingLayout)) : (waiting.text ?? "")) : undefined;
      const changes = details && current?.writtenFrom && waiting.writtenFrom ? changesSince(followMerges(current.writtenFrom, merged), followMerges(waiting.writtenFrom, merged)) : null;
      out.push({ ...entry, state: "review", versionId: waiting._id, preview, changes });
    } else if (!current) continue;
    else if (!current.writtenFrom) out.push({ ...entry, state: "unknown", changes: null });
    else {
      const changes = changesSince(followMerges(current.writtenFrom, merged), now);
      if (hasChanges(changes)) out.push({ ...entry, state: "changed", changes });
    }
  }
  return out;
}

// Navigation needs the same pending decisions, not previews, job state or human-readable change labels.
export async function pendingSlotsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, record?: CountedRecord) {
  const slots = await pending(ctx, workspaceId, record ?? await countedRecord(ctx, workspaceId), false);
  return slots.map(({ target, state, versionId }) => ({ target, state, ...(versionId ? { versionId } : {}) }));
}

// Names for the items and stories a list of changes mentions. Items no longer in the record are read as they are now.
async function labelsFor(ctx: QueryCtx, workspaceId: Id<"workspaces">, items: CountedRecord, ids: Id<"items">[]): Promise<Labels> {
  const known = new Map<string, Doc<"items">>([...items.roles, ...items.projects, ...items.education, ...items.skills].map((i) => [String(i._id), i]));
  const { names } = await storiesOf(ctx, workspaceId);
  for (const id of ids) {
    if (known.has(String(id))) continue;
    const item = await getInWorkspace(ctx, workspaceId, id);
    if (item) known.set(String(id), item);
  }
  const roleName = (r: Doc<"items"> | undefined) => (r?.kind !== "role" ? undefined : r.data.break ? "career break" : (r.data.employer ?? r.data.title));
  return {
    project: (id) => {
      const p = known.get(String(id));
      return p?.kind === "project" ? p.data.name : "";
    },
    education: (id) => {
      const e = known.get(String(id));
      return e?.kind === "education" ? e.data.school : "";
    },
    role: (id) => roleName(known.get(String(id))) ?? "",
    skill: (id) => {
      const k = known.get(String(id));
      return k && isSkill(k) ? k.data.name : "";
    },
    story: (id) => names[String(id)]?.title ?? "",
    titled: (roleKey) => {
      const r = items.roles.find((x) => x.roleKey === roleKey);
      return !r ? "" : r.data.break ? "The career break" : (resumeTitle(r.data)?.text ?? "");
    },
  };
}

// Resume updates with each one's changes in words; Review lists the waiting versions from here too. Pass the counted
// record when it's read already. voiceOnly: nothing changed under it but the voice it's set to.
export async function updatesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, record?: CountedRecord) {
  const items = record ?? (await countedRecord(ctx, workspaceId));
  const found = await pending(ctx, workspaceId, items);
  const ids = found.flatMap(({ changes: c }) => (c ? [c.projects, c.education, c.roles, c.skills].flatMap((group) => Object.values(group).flat()) : []));
  const labels = await labelsFor(ctx, workspaceId, items, ids);
  return found.map(({ changes, ...entry }) => ({
    ...entry,
    summary: changes && hasChanges(changes) ? describeChanges(changes, labels) : null,
    voiceOnly: !!changes?.voice && !hasChanges({ ...changes, voice: null }),
    // Changing how to write isn't new material for Add what's new.
    ...(changes && (changes.taste || changes.style) && !hasChanges({ ...changes, taste: false, voice: null, style: false }) ? { writingOnly: true } : {}),
  }));
}

export const updates = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return updatesOf(ctx, workspaceId);
  },
});

// The Resumes list: the base resume and one per approved direction, each with how it stands against the record now
// (Resume updates' state, else up to date, or not written yet), and every tailored resume, newest first. A direction
// resume can't be written until its positioning is approved (blocked). toUpdate counts the ones to look at.
type OverviewState = Pending["state"] | "upToDate" | "notWritten";
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const items = await countedRecord(ctx, workspaceId);
    const updates = await updatesOf(ctx, workspaceId, items);
    const running = await writing(ctx, workspaceId);
    const row = async (d: ItemOf<"direction"> | null) => {
      const directionId = d?._id;
      const current = await currentOf(ctx, workspaceId, directionId);
      const u = updates.find((x) => x.target.directionId === directionId);
      const state: OverviewState = u?.state ?? (current ? "upToDate" : "notWritten");
      return {
        key: d ? String(d._id) : "base",
        directionId: directionId ?? null,
        name: d ? d.data.name : "Base resume",
        at: current?.at ?? null,
        state,
        summary: u?.summary ?? null,
        voiceOnly: u?.state === "changed" && u.voiceOnly,
        ...(u?.state === "changed" && u.writingOnly ? { writingOnly: true } : {}),
        versionId: u?.state === "review" ? (u.versionId ?? null) : null,
        writing: running.some((j) => writes(j, directionId)),
        blocked: d && d.data.detailStatus !== "approved" ? "Approve this direction's positioning first." : null,
      };
    };
    const base = await row(null);
    const directions = await Promise.all(items.directions.map(row));
    const names = new Map(items.directions.map((d) => [String(d._id), d.data.name]));
    const rows = (await ctx.db.query("resumes").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").collect()).filter((r) => r.posting !== undefined);
    const tailored = await Promise.all(
      rows.map(async (r) => {
        const d = names.has(String(r.directionId)) ? null : await getInWorkspace(ctx, workspaceId, r.directionId!);
        return {
          id: r._id,
          ...(await postingName(ctx, workspaceId, r)),
          directionId: r.directionId!,
          direction: names.get(String(r.directionId)) ?? (d?.kind === "direction" ? d.data.name : ""),
          at: r.at,
        };
      }),
    );
    return {
      base,
      directions,
      tailored,
      writing: running.length > 0,
      toUpdate: [base, ...directions].filter((x) => x.state === "changed" || x.state === "review" || x.state === "unknown").length,
    };
  },
});

// The base and direction resumes whose current version has a line resting on this fact, for the fact's page. None for
// a fact not in their workspace.
export const showsFact = query({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!factsOn() || !(await getInWorkspace(ctx, workspaceId, id))) return [];
    const targets = [null, ...(await counted(ctx, workspaceId, "direction"))];
    const out: { key: string; directionId: Id<"items"> | null; name: string }[] = [];
    for (const d of targets) {
      const doc = (await currentOf(ctx, workspaceId, d?._id))?.doc;
      if (![...(doc?.experience ?? []), ...(doc?.projects ?? [])].some((x) => x.bullets.some((b) => b.factIds.includes(String(id))))) continue;
      out.push({ key: d ? String(d._id) : "base", directionId: d?._id ?? null, name: d ? d.data.name : "Base resume" });
    }
    return out;
  },
});

// What a tailored resume is for: the role's title and company when it came from the Roles page (and the role is still
// there), else the pasted posting's first line, "Title at Company" when it reads so.
export async function postingName(ctx: QueryCtx, workspaceId: Id<"workspaces">, r: Doc<"resumes">): Promise<{ title: string; company: string | null }> {
  const p = r.postingId ? await getInWorkspace(ctx, workspaceId, r.postingId) : null;
  if (p) return { title: p.title, company: (await ctx.db.get(p.companyId))?.name ?? null };
  return pastedName(r.posting ?? "");
}

// Section headings postings open with, which name no role.
const HEADINGS = /^(who we are|about\b.{0,40}|the (role|team|opportunity|company)|overview|company (overview|description)|job (description|summary|overview)|role (description|summary|overview)|position (summary|overview)|summary|description|what you('|’)ll do|responsibilities|requirements|qualifications|our (mission|story|company)|why join us)\s*:?$/i;

// A pasted posting's role and company, from its first lines: "Title at Company" wins; then a line that says the title
// ("Title: …", "Role: …", "Position: …", "Job title: …"), with a "Company: …" line; then the first short line that isn't
// a section heading or a sentence. "Pasted role" when none is found.
export function pastedName(posting: string): { title: string; company: string | null } {
  const lines = posting
    .split("\n")
    .map((l) => l.replace(/^[#*\s-]+|[*\s]+$/g, "").trim())
    .filter(Boolean)
    .slice(0, 15);
  for (const l of lines) {
    const at = l.indexOf(" at ");
    if (at > 0 && l.length <= 120 && !HEADINGS.test(l) && !/[.!?]$/.test(l)) return { title: l.slice(0, at).trim(), company: l.slice(at + 4).split(" · ")[0].trim() || null };
  }
  const labelled = (label: RegExp) => lines.map((l) => l.match(label)?.[1]?.trim()).find((x) => !!x) ?? null;
  const said = labelled(/^(?:job title|title|role|position)\s*[:\-–]\s*(.+)$/i);
  const company = labelled(/^(?:company|employer|organi[sz]ation)\s*[:\-–]\s*(.+)$/i);
  if (said) return { title: said.slice(0, 80), company };
  const first = lines.find((l) => l.length <= 80 && !HEADINGS.test(l) && !/[.!?]$/.test(l));
  return { title: first ?? "Pasted role", company };
}

// Write a new version of the base resume (no direction) or a direction's, to keep or discard. One waits at a time.
export const rewrite = mutation({
  args: { directionId: v.optional(v.id("items")), note: v.optional(v.string()) },
  handler: async (ctx, { directionId, note }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await noPartDrafts(ctx, await currentOf(ctx, workspaceId, directionId));
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    if ((await writing(ctx, workspaceId)).some((j) => writes(j, directionId))) throw new ConvexError("This resume is already being written.");
    if ((await versionsOf(ctx, workspaceId, directionId)).waiting) throw new ConvexError("A new version is waiting. Keep or discard it first.");
    return queueRewrite(ctx, workspaceId, directionId, 0, note);
  },
});

const STAGGER_MS = 5000;
// Rewrite every resume the record has changed under (or that was written before changes were listed), a few seconds
// apart. Returns how many were started.
export const updateAll = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const due = (await pending(ctx, workspaceId, await countedRecord(ctx, workspaceId))).filter((u) => u.state !== "review" && !u.writing);
    for (const [n, u] of due.entries()) {
      await noPartDrafts(ctx, await currentOf(ctx, workspaceId, u.target.directionId));
      await queueRewrite(ctx, workspaceId, u.target.directionId, n * STAGGER_MS);
    }
    return due.length;
  },
});

// Keep a version written from Resume updates: it becomes the resume's current version. When it was written is kept,
// so Undo can put it back to wait (reopen).
export const keep = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r?.toReview || r.discarded) throw new Error("Not found.");
    if (r.posting === undefined) await noPartDrafts(ctx, await currentOf(ctx, workspaceId, r.directionId));
    if (r.doc) await checkDraft(ctx, workspaceId, r.doc);
    await ctx.db.patch(id, { toReview: undefined, writtenAt: r.at, at: Date.now(), tallied: true });
    if (!r.tallied) {
      await tally(ctx, workspaceId, "resumeKept", dayOf(Date.now()), 1);
      await tally(ctx, workspaceId, "resumeUpdated", dayOf(Date.now()), 1);
    }
    await syncSoon(ctx, workspaceId);
  },
});

// Discard a version written from Resume updates. Only a version waiting for review goes; the ones before it stay. It's
// kept aside, never the resume, with `reason` (why, when they said), so Undo can bring it back and the reason shows.
export const discard = mutation({
  args: { id: v.id("resumes"), reason: v.optional(v.string()) },
  handler: async (ctx, { id, reason }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r?.toReview || r.discarded) throw new Error("Not found.");
    await ctx.db.patch(id, { discarded: { at: Date.now(), reason: reason?.trim() || undefined } });
  },
});

// Trash a base or direction resume to start over: every version of it (kept or waiting) is set aside for good, so the
// next one is written from the approved record alone, as a first version, with nothing carried from these (no lines,
// pins, hidden lines, order or evidence). The rows stay for what points to them (a pursuit's sent resume, a letter) and
// out of everything else; its tailored resumes stay as they are. Settings on the record (folds, breaks, projects left
// out, length, voice) stay.
export const trash = mutation({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if ((await writing(ctx, workspaceId)).some((j) => writes(j, directionId))) throw new ConvexError("This resume is being written. Try again when it’s done.");
    await noPartDrafts(ctx, await currentOf(ctx, workspaceId, directionId));
    const at = Date.now();
    let n = 0;
    for (const r of await ctx.db.query("resumes").withIndex("by_direction", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId)).collect()) {
      if (r.posting !== undefined || r.discarded?.trashed) continue;
      await ctx.db.patch(r._id, { toReview: true, discarded: { at, trashed: true } });
      n++;
    }
    if (n) await syncSoon(ctx, workspaceId);
    return n;
  },
});

// Undo Keep or Discard: the version waits to be kept or discarded again, as long as nothing else waits for that resume
// and, after a Keep, it's still the resume's current version.
export const reopen = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r || r.posting !== undefined || r.discarded?.trashed) throw new Error("Not found.");
    const { current, waiting } = await versionsOf(ctx, workspaceId, r.directionId);
    if (waiting) throw new ConvexError("A new version is waiting. Keep or discard it first.");
    await noPartDrafts(ctx, current);
    if (r.toReview && r.discarded) await ctx.db.patch(id, { discarded: undefined });
    else if (!r.toReview && r.writtenAt !== undefined && current?._id === id) {
      await ctx.db.patch(id, { toReview: true, at: r.writtenAt, writtenAt: undefined, tallied: undefined });
      if (r.tallied) {
        await tally(ctx, workspaceId, "resumeKept", dayOf(Date.now()), -1);
        await tally(ctx, workspaceId, "resumeUpdated", dayOf(Date.now()), -1);
      }
    } else throw new Error("Nothing to undo.");
    await syncSoon(ctx, workspaceId);
  },
});

// ---- History ----

// How each line of a version stands now (resumeHistory.ts): by the stories it cites, rejected when one was rejected or
// deleted, edited when one has a newer version than the line cites; a line from before (facts), while facts are on,
// by its facts as before (rejected when one no longer counts, edited when its words changed since the version was
// written: known only for versions that kept what they were written from), else ok.
async function lineStatus(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const { now } = await storiesOf(ctx, workspaceId);
  const facts = factsOn() ? Object.fromEntries((await counted(ctx, workspaceId, "fact")).map((f) => [String(f._id), f.data.text])) : null;
  return (writtenFrom: Basis | undefined) => {
    const marks = new Map((writtenFrom?.facts ?? []).map((f) => [String(f.id), f.mark]));
    const fact = (id: string): FactStatus => (facts![id] === undefined ? "rejected" : marks.has(id) && marks.get(id) !== markOf(facts![id]) ? "edited" : "ok");
    return (b: Bullet): FactStatus => {
      if (b.sources?.length || !facts) return citeStatus(b.sources, now);
      const each = b.factIds.map(fact);
      return each.includes("rejected") ? "rejected" : each.includes("edited") ? "edited" : "ok";
    };
  };
}

// Ignore display choices for historical comparisons, but use the citations of the wording actually kept.
function wordingOf(r: Doc<"resumes">) {
  const layout = r.layout;
  return layout?.words?.length || layout?.summary !== undefined
    ? present(r.doc!, { roles: [], words: layout.words, summary: layout.summary, summarySources: layout.summarySources })
    : r.doc!;
}

// A base or direction resume's history: its kept versions, newest first (the current one, then every one before it;
// never one waiting, discarded or tailored), each with what it changed from the kept version before it that has a
// structured doc.
export const history = query({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (directionId && (await getInWorkspace(ctx, workspaceId, directionId))?.kind !== "direction") throw new Error("Not found.");
    const kept = (await ctx.db.query("resumes").withIndex("by_direction", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId)).order("desc").collect()).filter(
      (r) => r.posting === undefined && !r.toReview,
    );
    const statusOf = await lineStatus(ctx, workspaceId);
    return {
      versions: kept.map((r, i) => {
        const older = kept.slice(i + 1).find((x) => x.doc);
        return {
          id: r._id,
          at: r.at,
          current: i === 0,
          plain: !r.doc,
          facts: r.writtenFrom?.facts.length ?? null,
          stories: r.writtenFrom?.stories?.length ?? null,
          kept: keptOf(r.layout),
          restoredFrom: r.restoredFrom ? (kept.find((x) => x._id === r.restoredFrom)?.at ?? null) : null,
          // What they asked this version to change (Write again's note, or the reason they discarded the one before).
          note: r.note ?? null,
          changes: r.doc && older?.doc ? versionChanges(wordingOf(older), wordingOf(r), statusOf(older.writtenFrom)) : [],
        };
      }),
    };
  },
});

// One version of a base, direction or tailored resume, to view or compare side by side: as shown (checked again and
// arranged, like list's), as written (checked again, not arranged), and its lines resting on a story rejected or changed
// since. A version waiting in Resume updates can be viewed; a discarded one can't.
export const version = query({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r || r.discarded) throw new Error("Not found.");
    const check = await sourceCheck(ctx, workspaceId);
    const { stories, settings, recheck, now } = await shownWith(ctx, workspaceId, check);
    const { liveSkills } = await pickableSkills(ctx, workspaceId, check);
    const layout = withoutGoneSkills(currentChecks(ownLayout(r.layout, r.directionId === undefined), now), liveSkills);
    const written = recheck(r.doc) ?? null;
    const doc = written ? present(written, settings, layout) : null;
    return {
      id: r._id,
      at: r.at,
      directionId: r.directionId ?? null,
      // A tailored resume has one version: itself.
      current: r.posting !== undefined || (await currentOf(ctx, workspaceId, r.directionId))?._id === id,
      waiting: !!r.toReview,
      doc,
      ...(r.editorialNote ? { editorialNote: r.editorialNote } : {}),
      written,
      layout,
      stories,
      flags: r.doc ? lineFlags(wordingOf(r), (await lineStatus(ctx, workspaceId))(r.writtenFrom)) : {},
      text: r.text ?? (doc ? toPlain(doc) : ""),
    };
  },
});

// What changed from one version of a base or direction resume to another (`from` the older), in substance, each read
// with the lines and summary they put in their own words. Nothing to compare when either is plain text.
export const compare = query({
  args: { from: v.id("resumes"), to: v.id("resumes") },
  handler: async (ctx, { from, to }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const a = await getInWorkspace(ctx, workspaceId, from);
    const b = await getInWorkspace(ctx, workspaceId, to);
    if (!a || !b || a.posting !== undefined || b.posting !== undefined || a.directionId !== b.directionId || a.discarded || b.discarded) throw new Error("Not found.");
    if (!a.doc || !b.doc) return { changes: [], stories: {} };
    return { changes: versionChanges(wordingOf(a), wordingOf(b), (await lineStatus(ctx, workspaceId))(a.writtenFrom)), stories: (await storiesOf(ctx, workspaceId)).names };
  },
});

// Restore an older kept version from History: a copy of it becomes the current version, without the lines resting on
// a story (or fact) rejected since (and their pinned or hidden choices). A line whose story changed since stays, and is
// offered an update (factChanges.ts). Everything else is as it was: layout, what it was written from, model. Lines
// skipped from Add what's new stay skipped. Undo deletes the copy (undoRestore).
export const restore = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r || r.posting !== undefined || r.toReview) throw new Error("Not found.");
    const current = await currentOf(ctx, workspaceId, r.directionId);
    await noPartDrafts(ctx, current);
    if (current?._id === id) throw new ConvexError("This is already the current version.");
    if (!r.doc) throw new ConvexError("Write it again to use titles and folding.");
    const status = (await lineStatus(ctx, workspaceId))(r.writtenFrom);
    const removed = new Set<string>();
    const keep = (bullets: Bullet[], at: At) => bullets.filter((b) => {
      const word = wordsFor(r.layout?.words, b.text, at);
      if (status(word?.sources ? { ...b, sources: word.sources } : b) !== "rejected") return true;
      removed.add(bulletKey(at, b.text));
      return false;
    });
    const rejected = (sources?: StorySource[]) => sources && status({ text: "", factIds: [], sources }) === "rejected";
    const doc: ResumeDoc = {
      ...r.doc,
      ...(rejected(r.doc.summarySources) ? { summary: "", summarySources: undefined } : {}),
      ...(r.doc.highlights ? { highlights: keep(r.doc.highlights, { highlights: true }) } : {}),
      experience: r.doc.experience.map((e) => ({ ...e, bullets: keep(e.bullets, { roleKey: e.roleKey }) })),
      ...(r.doc.projects ? { projects: r.doc.projects.map((p) => ({ ...p, bullets: keep(p.bullets, { projectKey: p.projectKey }) })).filter((p) => p.bullets.length) } : {}),
    };
    const layout = r.layout && withPart(r.layout, {
      bullets: r.layout.bullets?.filter((b) => !removed.has(bulletKey(b, b.text))) ?? [],
      words: scopedWords(r.doc, r.layout.words).filter((w) => !removed.has(bulletKey(w, w.text))),
      ...(rejected(r.layout.summarySources) ? { summary: undefined, summarySources: undefined, summaryCheck: undefined } : {}),
    });
    await tally(ctx, workspaceId, "resumeKept", dayOf(Date.now()), 1);
    await syncSoon(ctx, workspaceId);
    return ctx.db.insert("resumes", {
      workspaceId,
      doc,
      ...(layout ? { layout } : {}),
      ...(r.writtenFrom ? { writtenFrom: r.writtenFrom } : {}),
      model: r.model,
      ...(r.directionId ? { directionId: r.directionId } : {}),
      ...(current?.skipped?.length ? { skipped: current.skipped } : {}),
      restoredFrom: id,
      tallied: true,
      at: Date.now(),
    });
  },
});

async function clearEdits(ctx: MutationCtx, workspaceId: Id<"workspaces">, id: Id<"resumes">) {
  const rows = await ctx.db.query("resumeEdits").withIndex("by_resume", (q) => q.eq("workspaceId", workspaceId).eq("resumeId", id)).take(5);
  for (const row of rows) await ctx.db.delete(row._id);
  if (rows.length === 5) await ctx.scheduler.runAfter(0, internal.resume.clearEditsPage, { workspaceId, id });
}

export const clearEditsPage = internalMutation({
  args: { workspaceId: v.id("workspaces"), id: v.id("resumes") },
  handler: (ctx, { workspaceId, id }) => clearEdits(ctx, workspaceId, id),
});

// Undo a restore: the copy goes, while it's still the current version.
export const undoRestore = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const r = await getInWorkspace(ctx, workspaceId, id);
    if (!r?.restoredFrom || (await currentOf(ctx, workspaceId, r.directionId))?._id !== id) throw new ConvexError("Nothing to undo.");
    await noPartDrafts(ctx, r);
    if (r.archivedEdits) await clearEdits(ctx, workspaceId, id);
    await ctx.db.delete(id);
    if (r.tallied) await tally(ctx, workspaceId, "resumeKept", dayOf(Date.now()), -1);
    await syncSoon(ctx, workspaceId);
  },
});

// ---- Add what's new ----

const LINES = (style: string) => `You add new lines to someone's resume from facts newly approved in their career record. You get the resume as it stands (each experience entry with its roleKey, each project with its projectKey) and the new or reworded approved facts, each with the role or project it belongs to.

Write one bullet per new result, in the resume's own voice, for the entry its facts belong to. Write them from the facts and, when you're given them, the stories the facts came from; never make up a claim, number, tool or title. Never repeat what the resume already says: a fact that only restates a line already there gets no line.

${style}
${PLAIN_LANGUAGE}

Reply with JSON only: {"lines": [{"text": "...", "factIds": ["..."], "roleKey": "..."}]}, with "projectKey" instead of "roleKey" for a project's line.`;
// Every prompt that writes resume lines, for the test that they share the resume voice.
export const RESUME_PROMPTS = { base: SYSTEM, direction: DIRECTION, tailored: TAILOR, lines: LINES, oneLine: ONE_LINE };
// The reply's shape (structured output, metering.chat): a line's roleKey or projectKey, the other empty.
export const LINES_SCHEMA = replyOf("resume_lines", "lines", { text: string, factIds: strings, roleKey: string, projectKey: string });

// What's new since a base or direction resume's current version was written: approved facts added or reworded since,
// and the facts of projects added or edited since, less those the version already cites as they read now and those
// whose line they skipped (while the fact reads the same). Null without a current version that kept what it was
// written from, and while facts are off (factsSwitch): Add what's new puts facts on a resume, nothing else.
async function whatsNewFor(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined) {
  if (!factsOn()) return null;
  const current = await currentOf(ctx, workspaceId, directionId);
  if (!current?.doc || !current.writtenFrom) return null;
  const items = await countedRecord(ctx, workspaceId);
  const direction = directionId ? (items.directions.find((d) => d._id === directionId) ?? null) : null;
  const now = basisOf(items, direction, lengthOf(await settingsOf(ctx, workspaceId), directionId).length);
  const writtenFrom = followMerges(current.writtenFrom, await mergesOf(ctx, workspaceId));
  const c = changesSince(writtenFrom, now);
  const projects = new Set(items.projects.filter((p) => [...c.projects.added, ...c.projects.edited].includes(p._id)).map((p) => p.projectKey));
  const candidates = new Set([...c.facts.added, ...c.facts.reworded, ...items.facts.filter((f) => f.projectKey && projects.has(f.projectKey)).map((f) => f._id)].map(String));
  const mark = new Map(now.facts.map((f) => [String(f.id), f.mark]));
  const was = new Map(writtenFrom.facts.map((f) => [String(f.id), f.mark]));
  const cited = new Set([...current.doc.experience, ...(current.doc.projects ?? [])].flatMap((x) => x.bullets.flatMap((b) => b.factIds)));
  const skipped = new Set((current.skipped ?? []).flatMap((s) => s.factIds.map((id, i) => `${id}:${s.marks[i]}`)));
  const facts = items.facts.filter((f) => {
    const id = String(f._id);
    return candidates.has(id) && !(cited.has(id) && was.get(id) === mark.get(id)) && !skipped.has(`${id}:${mark.get(id)}`);
  });
  return { current, doc: current.doc, items, direction, now, facts };
}

// Add what's new: write new lines for the current version of the base resume (no direction) or a direction's, from
// what's new in the record since it was written, for them to add or skip one by one. Like any resume run, it waits
// for none to be running.
export const whatsNew = mutation({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!factsOn()) throw new ConvexError(FACTS_OFF);
    if (directionId) await checkDirection(ctx, workspaceId, directionId);
    const found = await whatsNewFor(ctx, workspaceId, directionId);
    if (!found) throw new ConvexError("Write this resume again to add what's new.");
    await noPartDrafts(ctx, found.current);
    if (!found.facts.length) throw new ConvexError("Nothing new to add.");
    if (await clashes(ctx, workspaceId, { directionId })) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "resume", args: { directionId, lines: true }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

type Offered = { id: string; text: string; roleKey?: string; role?: { employer?: string; title?: string }; projectKey?: string; project?: string };

// What a run writing new lines reads: the current version, what's new (each fact with the approved role or project it
// belongs to; one with neither has nowhere to go) and the record's basis now.
export const linesInputs = internalQuery({
  args: { workspaceId: v.id("workspaces"), directionId: v.optional(v.id("items")) },
  handler: async (ctx, { workspaceId, directionId }) => {
    const found = await whatsNewFor(ctx, workspaceId, directionId);
    if (!found) return null;
    const roles = new Map(found.items.roles.filter((r) => r.roleKey && !r.data.break).map((r) => [r.roleKey!, r]));
    const projects = new Map(found.items.projects.map((p) => [p.projectKey!, p]));
    const facts = found.facts.flatMap((f): Offered[] => {
      const project = f.projectKey ? projects.get(f.projectKey) : undefined;
      const role = f.roleKey ? roles.get(f.roleKey) : undefined;
      if (project) return [{ id: String(f._id), text: f.data.text, projectKey: project.projectKey!, project: project.data.name }];
      if (role) return [{ id: String(f._id), text: f.data.text, roleKey: role.roleKey!, role: { employer: role.data.employer, title: role.data.title } }];
      return [];
    });
    // New lines are written in the voice (and style reference, if active when written) the version was written in.
    const voice = (found.current.writtenFrom?.voice as Voice | undefined) ?? DEFAULT_VOICE;
    const styleBlock = found.current.writtenFrom?.style ? (await resolveStyle(ctx, workspaceId, directionId)).block : null;
    const stories = (await backgroundNarratives(ctx, workspaceId)).filter((s) => found.facts.some((f) => f.sources.some((x) => x.narrativeId === s.id)));
    return { versionId: found.current._id, doc: found.doc, aim: aimOf(found.direction), taste: await tasteOf(ctx, workspaceId), basis: found.now, facts, voice, styleBlock, stories };
  },
});

// Add what's new: one line per new result, in the resume's voice, each resting only on facts offered and placed where
// its facts belong (a project's line on its project, a role's on its approved role). Saved on the version (saveLines).
async function writeLines(ctx: ActionCtx, job: Doc<"jobs">, directionId: Id<"items"> | undefined) {
  const input = await ctx.runQuery(internal.resume.linesInputs, { workspaceId: job.workspaceId, directionId });
  if (!input?.facts.length) throw new Error("Nothing new to add.");
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const entries = {
    experience: input.doc.experience.filter((e) => !e.break).map((e) => ({ roleKey: e.roleKey, employer: e.employer, title: e.title })),
    projects: (input.doc.projects ?? []).map((p) => ({ projectKey: p.projectKey, name: p.name })),
  };
  const reply = await chatJson<{ lines?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "resume lines",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: LINES_SCHEMA,
    messages: draftMessages(
      input,
      `${LINES(resumeStyle(input.voice, input.styleBlock))}${input.stories.length ? `\n\n${FACT_STORY.replace("the story this fact was", "the stories these facts were")}` : ""}`,
      `The resume as it stands:\n${toPlain(input.doc)}\n\nIts entries:\n${JSON.stringify(entries)}\n\nThe new or reworded approved facts (cite them by id):\n${JSON.stringify(input.facts)}${input.stories.length ? `\n\n${storiesText(input.stories)}` : ""}`,
    ),
  });
  const offered = new Map(input.facts.map((f) => [f.id, f]));
  const out = reply.out;
  const seen = new Set<string>();
  const lines = (Array.isArray(out.lines) ? (out.lines as Record<string, unknown>[]) : []).flatMap((x) => {
    const text = typeof x?.text === "string" ? x.text.trim() : "";
    const ids = (Array.isArray(x?.factIds) ? x.factIds : []).map(String).filter((id) => offered.has(id));
    // Where the line goes: the project or role it names, else its first fact's; it keeps only the facts that are there.
    const named = (k: "roleKey" | "projectKey") => (typeof x?.[k] === "string" && x[k] ? (x[k] as string) : undefined);
    const first = offered.get(ids[0]);
    const projectKey = named("projectKey") ?? (named("roleKey") ? undefined : first?.projectKey);
    const roleKey = projectKey ? undefined : (named("roleKey") ?? first?.roleKey);
    const factIds = [...new Set(ids.filter((id) => (projectKey ? offered.get(id)!.projectKey === projectKey : !!roleKey && offered.get(id)!.roleKey === roleKey)))];
    if (!text || !factIds.length || seen.has(text)) return [];
    seen.add(text);
    return [{ text, factIds, ...(projectKey ? { projectKey } : { roleKey }) }];
  });
  if (!lines.length) throw new Error("The model's reply had no new lines. Try again.");
  await ctx.runMutation(internal.resume.saveLines, { runId: job._id, versionId: input.versionId, basis: input.basis, lines });
  return { lines: lines.length, costUsd: reply.costUsd, model: reply.model };
}

const line = v.object({ text: v.string(), factIds: v.array(v.string()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()) });

// New lines saved on the version they were written for, while it's still the current one, with the version as it is
// (to go back to) and the record's basis they were written from. A retried run saves nothing twice.
export const saveLines = internalMutation({
  args: { runId: v.id("jobs"), versionId: v.id("resumes"), basis: resumeBasis, lines: v.array(line) },
  handler: async (ctx, { runId, versionId, basis, lines }) => {
    const r = await ctx.db.get(versionId);
    if (!r?.doc || r.additions?.runId === runId) return;
    if ((await currentOf(ctx, r.workspaceId, r.directionId))?._id !== versionId) throw new Error("This resume has a new version since. Try again.");
    await ctx.db.patch(versionId, { additions: { at: Date.now(), runId, before: { doc: r.doc, ...(r.writtenFrom ? { writtenFrom: r.writtenFrom } : {}) }, basis, lines } });
  },
});

type Additions = NonNullable<Doc<"resumes">["additions"]>;

// The current version of one of their base or direction resumes, with lines from Add what's new to go through.
async function withAdditions(ctx: MutationCtx, id: Id<"resumes">) {
  const { workspaceId } = await requireWorkspace(ctx);
  const r = await getInWorkspace(ctx, workspaceId, id);
  if (!r?.additions || r.posting !== undefined || r.toReview || (await currentOf(ctx, workspaceId, r.directionId))?._id !== id) throw new Error("Not found.");
  return { workspaceId, r, additions: r.additions };
}

// The version with its added lines in it, worked out again from how it was before they were proposed: each added line
// at the end of its role's or project's bullets (a role or project not on it yet gets its entry from the approved
// record, placed by date), and what it was written from taking those lines' facts as they read when proposed.
async function applyLines(ctx: MutationCtx, workspaceId: Id<"workspaces">, id: Id<"resumes">, additions: Additions, lines: Additions["lines"], skipped: Doc<"resumes">["skipped"]) {
  const added = lines.filter((l) => l.state === "added");
  const bullet = (l: Additions["lines"][number]): Bullet => ({ text: l.text, factIds: l.factIds });
  const check = await sourceCheck(ctx, workspaceId);
  const { doc: before, writtenFrom } = additions.before;
  const experience: Entry[] = before.experience.map((e) => ({ ...e, bullets: [...e.bullets, ...added.filter((l) => l.roleKey && l.roleKey === e.roleKey).map(bullet)] }));
  const newRoles = new Set(added.flatMap((l) => (l.roleKey && !experience.some((e) => e.roleKey === l.roleKey) ? [l.roleKey] : [])));
  for (const role of (await counted(ctx, workspaceId, "role", check)).filter((r) => r.roleKey && newRoles.has(r.roleKey) && !r.data.break)) {
    const d = role.data;
    const title = resumeTitle(d)?.text;
    if (!d.employer || !title) continue;
    const entry: Entry = {
      employer: d.employer,
      title,
      roleKey: role.roleKey,
      ...(d.location ? { location: d.location } : {}),
      ...(d.start ? { start: d.start } : {}),
      ...(d.end ? { end: d.end } : {}),
      bullets: added.filter((l) => l.roleKey === role.roleKey).map(bullet),
    };
    const at = experience.findIndex((x) => (x.start ?? "") < (d.start ?? ""));
    experience.splice(at < 0 ? experience.length : at, 0, entry);
  }
  const projects = (before.projects ?? []).map((p) => ({ ...p, bullets: [...p.bullets, ...added.filter((l) => l.projectKey === p.projectKey).map(bullet)] }));
  const newProjects = new Set(added.flatMap((l) => (l.projectKey && !projects.some((p) => p.projectKey === l.projectKey) ? [l.projectKey] : [])));
  for (const p of (await counted(ctx, workspaceId, "project", check)).filter((x) => x.projectKey && newProjects.has(x.projectKey))) {
    const d = p.data;
    projects.push({
      projectKey: p.projectKey!,
      name: d.name,
      ...(d.url ? { url: d.url } : {}),
      ...(d.start ? { start: d.start } : {}),
      ...(d.end ? { end: d.end } : {}),
      ...(p.roleKey ? { roleKey: p.roleKey } : {}),
      bullets: added.filter((l) => l.projectKey === p.projectKey).map(bullet),
    });
  }
  const ids = new Set(added.flatMap((l) => l.factIds));
  await syncSoon(ctx, workspaceId);
  await ctx.db.patch(id, {
    additions: { ...additions, lines },
    doc: { ...before, experience, ...(projects.length ? { projects } : {}) },
    ...(writtenFrom ? { writtenFrom: { ...writtenFrom, facts: [...writtenFrom.facts.filter((f) => !ids.has(String(f.id))), ...additions.basis.facts.filter((f) => ids.has(String(f.id)))] } } : {}),
    skipped,
  });
}

// Add or skip one proposed line (with their reason, when they give one), or null to decide again. A skipped line's
// facts, as they read now, aren't proposed again for this resume.
export const setLine = mutation({
  args: { id: v.id("resumes"), index: v.number(), state: v.union(v.literal("added"), v.literal("skipped"), v.null()), reason: v.optional(v.string()) },
  handler: async (ctx, { id, index, state, reason }) => {
    const { workspaceId, r, additions } = await withAdditions(ctx, id);
    const target = additions.lines[index];
    if (!target) throw new Error("Not found.");
    const why = state === "skipped" && reason?.trim() ? reason.trim() : undefined;
    const lines = additions.lines.map((l, i) => (i === index ? { text: l.text, factIds: l.factIds, roleKey: l.roleKey, projectKey: l.projectKey, ...(state ? { state } : {}), ...(why ? { reason: why } : {}) } : l));
    const marks = new Map(additions.basis.facts.map((f) => [String(f.id), f.mark]));
    const same = (s: { text: string; factIds: string[] }) => s.text === target.text && s.factIds.join() === target.factIds.join();
    const skipped = [
      ...(r.skipped ?? []).filter((s) => !same(s)),
      ...(state === "skipped" ? [{ text: target.text, factIds: target.factIds, marks: target.factIds.map((f) => marks.get(f) ?? ""), ...(why ? { reason: why } : {}), at: Date.now() }] : []),
    ];
    await applyLines(ctx, workspaceId, id, additions, lines, skipped);
  },
});

// Add every proposed line not yet added or skipped.
export const addAll = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    const { workspaceId, r, additions } = await withAdditions(ctx, id);
    await applyLines(ctx, workspaceId, id, additions, additions.lines.map((l) => (l.state ? l : { ...l, state: "added" as const })), r.skipped);
  },
});

// Done with Add what's new: the proposed lines go; the ones added stay in the version.
export const closeAdditions = mutation({
  args: { id: v.id("resumes") },
  handler: async (ctx, { id }) => {
    await withAdditions(ctx, id);
    await ctx.db.patch(id, { additions: undefined });
  },
});

// ---- Voice ----

const EXAMPLE = `You show someone how their resumes read at each voice. You get their stories, each with its id. Pick one passage that shows the difference between the voices best (a result with a number, where they did the work), copy it word for word, and write it as one resume line at each voice.

Voice: plain.
${VOICES.plain.resume}

Voice: confident.
${VOICES.confident.resume}

${DOCUMENT_HONESTY}
${PLAIN_LANGUAGE}

Reply with JSON only: {"story": "the story's id", "quote": "the passage, word for word", "plain": "...", "confident": "..."}.`;
const EXAMPLE_SCHEMA: ReplySchema = { name: "voice_example", schema: strictObject({ story: string, quote: string, plain: string, confident: string }) };

// The record's voice, which cover letters and outreach messages are written in.
export const recordVoice = internalQuery({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => voiceOf(await settingsOf(ctx, workspaceId), undefined).record,
});

// Example from your record (Layout): one passage of their stories written at every voice, side by side with the
// passage. Replaces the one before. Refused while one is being written.
export const voiceExample = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!(await backgroundNarratives(ctx, workspaceId)).length) throw new ConvexError(NO_STORIES);
    const active = await pendingJobsOfKind(ctx, workspaceId, "resume").filter((q) => q.eq(q.field("args.voiceExample"), true)).first();
    if (active) return active.status === "paused" ? active._id : null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "resume", args: { voiceExample: true }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

export const exampleStories = internalQuery({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => ({ stories: await backgroundNarratives(ctx, workspaceId), taste: await tasteOf(ctx, workspaceId) }),
});

export const saveVoiceExample = internalMutation({
  args: { workspaceId: v.id("workspaces"), example: v.object({ narrativeId: v.id("narratives"), version: v.number(), fact: v.string(), plain: v.string(), confident: v.string() }) },
  handler: async (ctx, { workspaceId, example }) => {
    await requireCurrent(ctx, workspaceId, [{ narrativeId: example.narrativeId, version: example.version, quotes: [example.fact] }]);
    const voiceExample = { ...example, at: Date.now() };
    const settings = await settingsOf(ctx, workspaceId);
    if (settings) await ctx.db.patch(settings._id, { voiceExample });
    else await ctx.db.insert("resumeSettings", { workspaceId, roles: [], voiceExample });
  },
});

async function writeVoiceExample(ctx: ActionCtx, job: Doc<"jobs">) {
  const { stories, taste } = await ctx.runQuery(internal.resume.exampleStories, { workspaceId: job.workspaceId });
  if (!stories.length) throw new Error(NO_STORIES);
  const choice = await modelFor(ctx, job.workspaceId, "resume");
  const reply = await chatJson<{ story?: unknown; quote?: unknown; plain?: unknown; confident?: unknown }>(ctx, {
    workspaceId: job.workspaceId,
    purpose: "voice example",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: EXAMPLE_SCHEMA,
    messages: draftMessages({ taste }, EXAMPLE, storiesText(stories)),
  });
  const out = reply.out;
  const [cited] = citedIn(stories, [{ story: out.story, quote: out.quote }]);
  const lines = [out.plain, out.confident].map((x) => (typeof x === "string" ? x.trim() : ""));
  if (!cited || lines.some((x) => !x)) throw new Error("The reply wasn't an example. Try again.");
  const [plain, confident] = lines;
  await ctx.runMutation(internal.resume.saveVoiceExample, { workspaceId: job.workspaceId, example: { narrativeId: cited.narrativeId, version: cited.version, fact: cited.quotes[0], plain, confident } });
  return { costUsd: reply.costUsd, model: reply.model };
}
