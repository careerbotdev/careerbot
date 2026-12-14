import { paginationOptsValidator } from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { publicUrl } from "./boards";
import { inOrder } from "./contactGroups";
import { sameTitle } from "./directions";
import { reach } from "./funnel";
import { internalOf } from "./internalMove";
import { itemsOf } from "./itemShapes";
import { ranker, roleDecisions } from "./roles";
import { roleKeyOf } from "./postingCrawls";
import { markOf } from "./resumeBasis";
import { jobsOfKind } from "./jobQueries";
import { answersOf, appendEvent, sentOf, timelinePage, undoEvent, writeAnswers } from "./pursuitHistory";
import { CLOSED_REASONS, type ClosedReason, DONE, isSent, PATHS, pathOf, PURSUIT_STATUSES, reachedOf, REMINDER_RULES, type ReminderRule, wentOut } from "./pursuitSteps";
import { backgroundNarratives, countedRecord, goalsInWords } from "./recordContext";
import { aimOf, currentOf, forWriters, resumeShower, shownResume, storiesOf } from "./resume";
import { tasteOf } from "./taste";
import { syncSoon } from "./driveSoon";
import { getInWorkspace, requireWorkspace } from "./workspaces";

// Pursuits: roles they're going after. Start on a role makes one (one per role); Start outreach on a company makes one
// with no open role, to write to the people who hire there. They set its status themselves, and every change goes on
// its dated timeline. Reaching Applied, Interviewing or Offer keeps the resume exactly as it showed then and the cover
// letter (sent); going back to Preparing lets them go. Each has a path: Apply, Outreach, or both.

type Entry = Doc<"pursuits">["timeline"][number];

export async function own(ctx: QueryCtx, workspaceId: Id<"workspaces">, id: Id<"pursuits">) {
  const p = await getInWorkspace(ctx, workspaceId, id);
  if (!p) throw new ConvexError("Not found.");
  return p;
}

const pursuitFor = (ctx: QueryCtx, posting: Doc<"postings">) =>
  ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", posting.workspaceId).eq("postingId", posting._id)).first();
const savedFor = (ctx: QueryCtx, p: Doc<"pursuits">) =>
  ctx.db.query("pursuitPostings").withIndex("by_pursuit", (q) => q.eq("workspaceId", p.workspaceId).eq("pursuitId", p._id)).unique();
const postingText = (ctx: QueryCtx, posting: Doc<"postings">) =>
  ctx.db.query("postingTexts").withIndex("by_posting", (q) => q.eq("postingId", posting._id)).filter((q) => q.eq(q.field("workspaceId"), posting.workspaceId)).first();

async function matchingPosting(ctx: QueryCtx, p: Doc<"pursuits">, postingId = p.postingId) {
  const posting = postingId && await getInWorkspace(ctx, p.workspaceId, postingId);
  return posting && posting.companyId === p.companyId ? posting : null;
}

// The original words, not the shortened text used for sorting. Board refreshes never write this copy.
async function copyOf(ctx: QueryCtx, posting: Doc<"postings">) {
  const { workspaceId, _id: postingId, title, url, location, provider } = posting;
  const description = (await postingText(ctx, posting))?.text;
  return { workspaceId, postingId, title, url, location, manual: provider === "manual", description };
}

export async function savedPostingOf(ctx: QueryCtx, p: Doc<"pursuits">, posting: Doc<"postings">) {
  const saved = await savedFor(ctx, p);
  if (!saved || saved.postingId !== posting._id || p.postingId !== posting._id || posting.companyId !== p.companyId || posting.workspaceId !== p.workspaceId) return null;
  const { title, url, location, description, manual, savedAt } = saved;
  const changed = posting.title !== title || posting.url !== url || posting.location !== location || (await postingText(ctx, posting))?.text !== description;
  return { title, url: url || null, location: location ?? null, description: description ?? null, manual, savedAt, changed };
}

async function choice(ctx: QueryCtx, posting: Doc<"postings">) {
  return {
    postingId: posting._id, title: posting.title, location: posting.location ?? null, url: posting.url || null,
    closed: posting.closedAt !== undefined, manual: posting.provider === "manual", hasDescription: !!posting.hasDescription,
    pursuitId: (await pursuitFor(ctx, posting))?._id ?? null,
  };
}

export const postingChoices = query({
  args: { id: v.id("pursuits"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { id, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const result = await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", p.companyId))
      .filter((q) => q.eq(q.field("workspaceId"), workspaceId)).paginate({ ...paginationOpts, numItems: Math.min(25, paginationOpts.numItems) });
    return { ...result, page: await Promise.all(result.page.map((row) => choice(ctx, row))) };
  },
});

async function preview(ctx: QueryCtx, posting: Doc<"postings">) {
  const copy = await copyOf(ctx, posting);
  return { ...await choice(ctx, posting), description: copy.description ?? null, version: markOf([copy, posting.closedAt]) };
}

export const postingPreview = query({
  args: { id: v.id("pursuits"), postingId: v.id("postings") },
  handler: async (ctx, { id, postingId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await getInWorkspace(ctx, workspaceId, id);
    const posting = p && await matchingPosting(ctx, p, postingId);
    return posting ? preview(ctx, posting) : null;
  },
});

const available = (c: Doc<"companies">) => !c.archived && c.screened?.employer !== false && c.rating?.value !== "no";
export const companyChoices = query({
  args: { search: v.string() },
  handler: async (ctx, { search }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const words = search.trim();
    const companies = ctx.db.query("companies");
    const rows = words
      ? await companies.withSearchIndex("search_name", (q) => q.search("name", words).eq("workspaceId", workspaceId)).take(50)
      : await companies.withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(50);
    return rows.filter(available).slice(0, 25).map((c) => ({ id: c._id, name: c.name, domain: c.domain ?? null }));
  },
});

const manualPosting = v.object({ title: v.string(), location: v.optional(v.string()), url: v.optional(v.string()), description: v.optional(v.string()) });
type Manual = Infer<typeof manualPosting>;
type ManualFields = Manual & { url: string; externalId: string };

// Links are bookmarks only. Never make their host a board or ask a reader to visit it.
function manualFields(input: Manual): ManualFields | { error: string } {
  const title = input.title.trim();
  const location = input.location?.trim() || undefined;
  const description = input.description?.trim() || undefined;
  let url = input.url?.trim() ?? "";
  if (!title || title.length > 200 || (location?.length ?? 0) > 200) return { error: "Give a title. Keep the title and location to 200 characters each." };
  if (!description && !url) return { error: "Paste a job description or link." };
  if (description && description.length > 40000) return { error: "Keep the description to 40,000 characters." };
  if (url) {
    const link = url.length <= 2048 && /^https:\/\/[^\s\\]+$/i.test(url) && publicUrl(url);
    if (!link || link.href.length > 2048) return { error: "Use a public https:// link without sign-in details, up to 2,048 characters." };
    url = link.href;
  }
  return { title, location, url, description, externalId: roleKeyOf(title, location) };
}

async function duplicate(ctx: QueryCtx, c: Doc<"companies">, fields: ManualFields) {
  const { workspaceId, _id: companyId } = c;
  if (fields.url) {
    const same = await ctx.db.query("postings").withIndex("by_url", (q) => q.eq("workspaceId", workspaceId).eq("companyId", companyId).eq("url", fields.url)).first();
    if (same) return same;
  }
  const manual = await ctx.db.query("postings").withIndex("by_external", (q) =>
    q.eq("workspaceId", workspaceId).eq("companyId", companyId).eq("provider", "manual").eq("externalId", fields.externalId)).first();
  if (manual) return manual;
  const seen = await ctx.db.query("postingCrawls").withIndex("by_role", (q) => q.eq("companyId", companyId).eq("roleKey", fields.externalId)).first();
  const posting = seen && await getInWorkspace(ctx, workspaceId, seen.postingId);
  return posting?.companyId === companyId ? posting : null;
}

// Review is read-only. Check again in the write, so two tabs can never start the same role twice.
export const manualDuplicate = query({
  args: { companyId: v.id("companies"), manual: manualPosting },
  handler: async (ctx, { companyId, manual }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await getInWorkspace(ctx, workspaceId, companyId);
    if (!c) return { error: "Company not found." };
    const fields = manualFields(manual);
    if ("error" in fields) return { error: fields.error };
    const posting = await duplicate(ctx, c, fields);
    return posting ? preview(ctx, posting) : null;
  },
});

async function saveManual(ctx: MutationCtx, c: Doc<"companies">, input: Manual, current?: Id<"postings">) {
  const fields = manualFields(input);
  if ("error" in fields) throw new ConvexError(fields.error);
  const { workspaceId, _id: companyId } = c;
  const { description, ...role } = fields;
  const existing = await duplicate(ctx, c, fields);
  const at = Date.now();
  let postingId: Id<"postings">;
  if (existing) {
    // Let a link-only bookmark gain its description without changing its identity or reusing old scores.
    if (existing.provider !== "manual" || existing._id !== current || existing.hasDescription || !description ||
        existing.title !== role.title || existing.location !== role.location || existing.url !== role.url)
      throw new ConvexError("This role is already saved. Choose the existing posting.");
    postingId = existing._id;
    await ctx.db.patch(postingId, { descriptionAt: at, hasDescription: true, sort: undefined, fit: undefined, fitAt: undefined, brief: undefined, details: undefined });
  } else {
    postingId = await ctx.db.insert("postings", {
      workspaceId, companyId, provider: "manual", ...role, remote: false, firstSeen: at, descriptionAt: at, hasDescription: !!description,
    });
  }
  if (description) await ctx.db.insert("postingTexts", { workspaceId, postingId, text: description, clean: description.slice(0, 8000) });
  const posting = (await ctx.db.get(postingId))!;
  if (existing?.fit || existing?.sort) await (await ranker(ctx, workspaceId)).sync(posting);
  return posting;
}

export const addPosting = mutation({
  args: { companyId: v.id("companies"), manual: manualPosting, directionId: v.optional(v.id("items")) },
  handler: async (ctx, { companyId, manual, directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const company = await getInWorkspace(ctx, workspaceId, companyId);
    if (!company || !available(company)) throw new ConvexError("Company not found.");
    const posting = await saveManual(ctx, company, manual);
    return { postingId: posting._id, id: await startPosting(ctx, posting, company, directionId) };
  },
});

export const attachPosting = mutation({
  args: {
    id: v.id("pursuits"), expectedPostingId: v.union(v.id("postings"), v.null()),
    postingId: v.optional(v.id("postings")), version: v.optional(v.string()), manual: v.optional(manualPosting),
  },
  handler: async (ctx, { id, expectedPostingId, postingId, version, manual }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const company = await getInWorkspace(ctx, workspaceId, p.companyId);
    if (!company) throw new ConvexError("Not found.");
    if ((p.postingId ?? null) !== expectedPostingId) throw new ConvexError("The linked role changed. Review it again.");
    if (manual ? postingId || version : !postingId || !version) throw new ConvexError("Choose one posting to link.");
    const posting = manual ? await saveManual(ctx, company, manual, p.postingId) : await matchingPosting(ctx, p, postingId);
    if (!posting) throw new ConvexError("Not found.");
    const copy = await copyOf(ctx, posting);
    if (!manual && markOf([copy, posting.closedAt]) !== version) throw new ConvexError("The posting changed. Review it again.");
    const other = await pursuitFor(ctx, posting);
    if (other && other._id !== id) throw new ConvexError("This role already has a pursuit. Open that pursuit instead.");
    const saved = await savedFor(ctx, p);
    const next = { ...copy, pursuitId: id, savedAt: Date.now() };
    if (saved) await ctx.db.replace(saved._id, next);
    else await ctx.db.insert("pursuitPostings", next);
    const fit = posting.fit?.find((f) => f.directionId === p.directionId);
    // Letters, answers, notes and sent copies belong to the pursuit. Tailored drafts belong to the posting.
    await change(ctx, p, {
      postingId: posting._id, title: posting.title, score: fit?.score, level: fit?.level,
      ...(posting._id !== p.postingId ? { resumeId: undefined } : {}),
    }, { event: "posting", text: posting.title });
    return posting._id;
  },
});

// A change and its timeline entry, saved together; the pursuit's last activity moves with it. Google Drive looks for
// what changed soon after (its letter, answers or status).
export async function change(ctx: MutationCtx, p: Doc<"pursuits">, patch: Partial<Doc<"pursuits">>, entry: Omit<Entry, "at">) {
  const at = Date.now();
  await appendEvent(ctx, p, { ...patch, changedAt: at }, { ...entry, at });
  await syncSoon(ctx, p.workspaceId);
}

// The resume the pursuit uses: the one they chose, else the newest tailored to its role; with no role, its direction's
// resume (the base resume when it has no direction), for the PDF beside an outreach message.
export async function resumeOf(ctx: QueryCtx, p: Doc<"pursuits">) {
  if (p.resumeId) return p.resumeId;
  if (!p.postingId) return (await currentOf(ctx, p.workspaceId, p.directionId))?._id ?? null;
  const newest = await ctx.db.query("resumes").withIndex("by_posting", (q) => q.eq("workspaceId", p.workspaceId).eq("postingId", p.postingId)).order("desc").first();
  return newest?._id ?? null;
}

// The resume a pursuit uses, as it shows now: tailored to its role, or with no open role its direction's.
async function shownFor(ctx: QueryCtx, p: Doc<"pursuits">, resumeId: Id<"resumes">) {
  if (p.postingId) return shownResume(ctx, p.workspaceId, resumeId);
  const r = await getInWorkspace(ctx, p.workspaceId, resumeId);
  return r ? (await resumeShower(ctx, p.workspaceId)).shown(r) : null;
}

// A pursuit's contacts in group order, and what its outreach reminders read of each: when the last outreach message to
// them was marked sent, and when they replied (pursuitSteps.remindersOf).
async function contactsOf(ctx: QueryCtx, p: Doc<"pursuits">) {
  const rows = inOrder(p.title, await ctx.db.query("contacts").withIndex("by_pursuit", (q) => q.eq("pursuitId", p._id)).collect());
  return { rows, facts: rows.map((c) => ({ id: c._id as string, name: c.name, sentAt: c.sent?.at(-1)?.at ?? null, repliedAt: c.repliedAt ?? null })) };
}

// Its cover letter: the newest version.
export const letterOf = (ctx: QueryCtx, pursuitId: Id<"pursuits">) => ctx.db.query("letters").withIndex("by_pursuit", (q) => q.eq("pursuitId", pursuitId)).order("desc").first();
export const letterText = (l: Doc<"letters">) => l.paragraphs.map((x) => x.text).join("\n\n");

// What writing for a pursuit rests on (its cover letter, answers about its role, outreach, follow-ups): their stories,
// whole, and the approved record that counts (never facts), the role (title, company and its summary, place,
// description as the AI reads it; with no open role, none of the posting's), the resume it uses as it shows (the one
// sent, once sent), and their name.
export const grounding = internalQuery({
  args: { pursuitId: v.id("pursuits") },
  handler: async (ctx, { pursuitId }) => {
    const p = await ctx.db.get(pursuitId);
    if (!p) return null;
    const posting = await matchingPosting(ctx, p);
    const company = await getInWorkspace(ctx, p.workspaceId, p.companyId);
    const copy = posting && await savedFor(ctx, p);
    const saved = copy && copy.postingId === p.postingId ? copy : null;
    const text = posting && !saved ? await postingText(ctx, posting) : null;
    const resumeId = p.sent ? (p.sent.resumeId ?? null) : await resumeOf(ctx, p);
    const resume = p.sent ? ((await sentOf(ctx, p))?.resume ?? null) : resumeId ? await shownFor(ctx, p, resumeId) : null;
    const profile = await ctx.db.query("profiles").withIndex("by_workspace", (q) => q.eq("workspaceId", p.workspaceId)).unique();
    const items = await countedRecord(ctx, p.workspaceId);
    return {
      workspaceId: p.workspaceId,
      record: forWriters(items),
      taste: await tasteOf(ctx, p.workspaceId),
      aim: aimOf(items.directions.find((d) => d._id === p.directionId)),
      stories: await backgroundNarratives(ctx, p.workspaceId),
      // Their goals in their own words: framing, never evidence (resume.storiesText).
      goals: await goalsInWords(ctx, p.workspaceId),
      role: { title: saved?.title ?? p.title, company: p.company, companySummary: company?.details?.summary ?? null, location: (saved ?? posting)?.location ?? null, description: saved?.description ?? text?.clean ?? text?.text ?? null, open: !!posting },
      resumeId,
      resume,
      name: profile?.name ?? null,
      // An internal move, and what they approved about it that isn't for their record (known.ts): Ask reads these.
      internal: await internalOf(ctx, p),
      known: (p.known ?? []).filter((k) => k.state === "approved" && k.kind !== "record").map(({ kind, text, about, name }) => ({ kind, text, ...(about ? { about } : {}), ...(name ? { name } : {}) })),
    };
  },
});

async function knownLast(ctx: QueryCtx, workspaceId: Id<"workspaces">, pursuitId: Id<"pursuits">) {
  const j = await jobsOfKind(ctx, workspaceId, "ask").filter((q) => q.and(q.eq(q.field("args.pursuitId"), pursuitId), q.neq(q.field("args.known"), undefined))).first();
  return j ? { status: j.status, error: j.error ?? null } : null;
}

// Their own answer to whether they work at a pursuit's company now (null: told from their record again).
export const setInternal = mutation({
  args: { id: v.id("pursuits"), internal: v.union(v.boolean(), v.null()) },
  handler: async (ctx, { id, internal }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await own(ctx, workspaceId, id);
    await ctx.db.patch(id, { internal: internal ?? undefined });
  },
});

// Start a pursuit of a role: for the direction they chose (any approved direction, whether or not the role was matched
// to it), else its best fit, with the role's score for that direction kept when it has one. A role already started
// returns its pursuit.
export const start = mutation({
  args: { postingId: v.id("postings"), directionId: v.optional(v.id("items")) },
  handler: async (ctx, { postingId, directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const posting = await getInWorkspace(ctx, workspaceId, postingId);
    if (!posting) throw new ConvexError("Not found.");
    const company = await getInWorkspace(ctx, workspaceId, posting.companyId);
    if (!company) throw new ConvexError("Not found.");
    return startPosting(ctx, posting, company, directionId);
  },
});

async function startPosting(ctx: MutationCtx, posting: Doc<"postings">, company: Doc<"companies">, directionId?: Id<"items">) {
  const { workspaceId, _id: postingId } = posting;
  const directions = new Map((await itemsOf(ctx, workspaceId, "direction", "approved")).map((d) => [String(d._id), d.data.name]));
  if (directionId && !directions.has(directionId)) throw new ConvexError("Not found.");
  const existing = await pursuitFor(ctx, posting);
  if (existing) return existing._id;
  const chosen = directionId ?? (posting.fit?.length ? (await roleDecisions(ctx, workspaceId))(posting, company)?.directionId : undefined);
  const fit = posting.fit?.find((f) => f.directionId === chosen);
  const at = Date.now();
  await reach(ctx, workspaceId, "firstPursuit");
  const pursuitId = await ctx.db.insert("pursuits", {
    workspaceId, postingId, companyId: posting.companyId, title: posting.title, company: company.name,
    ...(chosen ? { directionId: chosen, direction: directions.get(chosen) } : {}),
    ...(fit ? { level: fit.level, score: fit.score } : {}),
    status: "preparing", timeline: [{ at, event: "started" }], changedAt: at, at,
  });
  await ctx.db.insert("pursuitPostings", { ...await copyOf(ctx, posting), pursuitId, savedAt: at });
  return pursuitId;
}

// Start outreach at a company with no open role: a pursuit with no posting, titled with what they're after (the
// direction's name: the one given, else their first approved direction), on the Outreach path. One under way per
// company and direction: starting again returns it.
export const startAtCompany = mutation({
  args: { companyId: v.id("companies"), directionId: v.optional(v.id("items")) },
  handler: async (ctx, { companyId, directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const company = await getInWorkspace(ctx, workspaceId, companyId);
    if (!company) throw new ConvexError("Not found.");
    const directions = await itemsOf(ctx, workspaceId, "direction", "approved");
    const d = directions.find((x) => x._id === directionId) ?? (directionId ? undefined : directions[0]);
    if (!d) throw new ConvexError(directionId ? "Not found." : "Approve a direction in Goals first.");
    const existing = (await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).find(
      (p) => !p.postingId && p.companyId === companyId && p.directionId === d._id && p.status !== "closed",
    );
    if (existing) return existing._id;
    const at = Date.now();
    await reach(ctx, workspaceId, "firstPursuit");
    return ctx.db.insert("pursuits", {
      workspaceId,
      companyId,
      title: d.data.name,
      company: company.name,
      directionId: d._id,
      direction: d.data.name,
      status: "preparing",
      path: "outreach",
      timeline: [{ at, event: "started" }],
      changedAt: at,
      at,
    });
  },
});

// Set its status. Closed needs a reason. Reaching a sent status keeps the resume as it shows now, the cover letter and
// the answers; going back to Preparing lets them go. The dates it was first marked Contacted and Applied are kept.
export const setStatus = mutation({
  args: { id: v.id("pursuits"), status: v.union(...PURSUIT_STATUSES.map((s) => v.literal(s))), reason: v.optional(v.union(...CLOSED_REASONS.map((s) => v.literal(s)))) },
  handler: async (ctx, { id, status, reason }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    if (status === "closed" && !reason) throw new ConvexError("Choose why it closed.");
    const closedReason: ClosedReason | undefined = status === "closed" ? reason : undefined;
    if (p.status === status && p.closedReason === closedReason) return;
    const patch: Partial<Doc<"pursuits">> = { status, closedReason };
    if (isSent(status) && !p.sent) {
      const resumeId = await resumeOf(ctx, p);
      const resume = resumeId ? await shownFor(ctx, p, resumeId) : null;
      const letter = await letterOf(ctx, id);
      const answers = (await answersOf(ctx, p)).map(({ question, answer }) => ({ question, answer }));
      patch.sent = { at: Date.now(), ...(resumeId && resume ? { resumeId, resume } : {}), ...(letter ? { letterId: letter._id, letter: letterText(letter) } : {}), answers };
    }
    if (status === "preparing") patch.sent = undefined;
    if (status === "applied" && p.appliedAt === undefined) patch.appliedAt = Date.now();
    if (status === "contacted" && p.contactedAt === undefined) patch.contactedAt = Date.now();
    await change(ctx, p, patch, { event: "status", status, ...(closedReason ? { reason: closedReason } : {}) });
  },
});

// Choose its path: Apply, Outreach, or both; null clears the choice. Changes only the steps it suggests: nothing is
// hidden or locked, and what they did (an outreach message sent, Applied) still counts on its path.
export const setPath = mutation({
  args: { id: v.id("pursuits"), path: v.union(...PATHS.map((s) => v.literal(s)), v.null()) },
  handler: async (ctx, { id, path }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const next = path ?? undefined;
    if (next === p.path) return;
    await change(ctx, p, { path: next }, { event: "path", ...(next ? { text: next } : {}) });
  },
});

// Their own next step, or empty to go back to the suggested one.
export const setNextStep = mutation({
  args: { id: v.id("pursuits"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const next = text.trim() || undefined;
    if (next === p.nextStep) return;
    await change(ctx, p, { nextStep: next }, { event: "nextStep", ...(next ? { text: next } : {}) });
  },
});

// Choose which resume tailored to its role the pursuit uses. Refused once it's sent, and with no open role.
export const setResume = mutation({
  args: { id: v.id("pursuits"), resumeId: v.id("resumes") },
  handler: async (ctx, { id, resumeId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    if (p.sent) throw new ConvexError("It was sent with the resume it has.");
    const r = await getInWorkspace(ctx, workspaceId, resumeId);
    if (!r || !p.postingId || r.postingId !== p.postingId) throw new ConvexError("Not found.");
    if (p.resumeId === resumeId) return;
    await change(ctx, p, { resumeId }, { event: "resume" });
  },
});

// The interview day (YYYY-MM-DD), or null to clear it.
export const setInterview = mutation({
  args: { id: v.id("pursuits"), date: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, date }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ConvexError("Type a date like Oct 3.");
    const interviewAt = date ?? undefined;
    if (interviewAt === p.interviewAt) return;
    await change(ctx, p, { interviewAt }, { event: "interview", ...(interviewAt ? { text: interviewAt } : {}) });
  },
});

// A reminder done: Followed up, Prepared or Still on, on the timeline (a change, so the quiet starts over).
export const done = mutation({
  args: { id: v.id("pursuits"), rule: v.union(...REMINDER_RULES.map((r) => v.literal(r))) },
  handler: async (ctx, { id, rule }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    await change(ctx, p, {}, { event: DONE[rule].event });
  },
});

async function rulesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<Record<ReminderRule, boolean>> {
  const row = await ctx.db.query("reminderSettings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  return { followUp: row?.followUp ?? true, prepare: row?.prepare ?? true, stale: row?.stale ?? true };
}

// Which reminders are on (all, until they switch one off).
export const reminderRules = query({
  args: {},
  handler: async (ctx) => rulesOf(ctx, (await requireWorkspace(ctx)).workspaceId),
});

export const setReminderRule = mutation({
  args: { rule: v.union(...REMINDER_RULES.map((r) => v.literal(r))), on: v.boolean() },
  handler: async (ctx, { rule, on }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const row = await ctx.db.query("reminderSettings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    if (row) await ctx.db.patch(row._id, { [rule]: on });
    else await ctx.db.insert("reminderSettings", { workspaceId, ...(await rulesOf(ctx, workspaceId)), [rule]: on });
  },
});

// Save an answer to an application question: a new one, or the one saved at `at` changed. What it rests on stays only
// while the answer is unchanged.
export const saveAnswer = mutation({
  args: { id: v.id("pursuits"), question: v.string(), answer: v.string(), at: v.optional(v.number()) },
  handler: async (ctx, { id, question, answer, at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const q = question.trim();
    const a = answer.trim();
    if (!q || !a) throw new ConvexError("Write the question and its answer.");
    const answers = await answersOf(ctx, p);
    const old = at === undefined ? undefined : answers.find((x) => x.at === at);
    if (at !== undefined && !old) throw new ConvexError("Not found.");
    const kept = old && old.answer === a;
    const next = { question: q, answer: a, factIds: kept ? old.factIds : [], ...(kept && old.sources ? { sources: old.sources } : {}), ...(kept && old.cites ? { cites: old.cites } : {}), at: old?.at ?? Math.max(Date.now(), (answers.at(-1)?.at ?? 0) + 1) };
    await change(ctx, p, { answers: old ? answers.map((x) => (x === old ? next : x)) : [...answers, next] }, { event: "answer", text: q });
  },
});

export const removeAnswer = mutation({
  args: { id: v.id("pursuits"), at: v.number() },
  handler: async (ctx, { id, at }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const answers = await answersOf(ctx, p);
    const index = answers.findIndex((x) => x.at === at);
    if (index === -1) throw new ConvexError("Not found.");
    answers.splice(index, 1);
    await ctx.db.patch(id, await writeAnswers(ctx, p, answers));
    await syncSoon(ctx, workspaceId);
  },
});

// Put a reminder off until a day (YYYY-MM-DD, their calendar): Today and the count leave it out until then, and the
// timeline records it. Not activity: changedAt stays, so the reminder comes back with the same step.
export const snooze = mutation({
  args: { id: v.id("pursuits"), rule: v.union(...REMINDER_RULES.map((r) => v.literal(r))), until: v.string() },
  handler: async (ctx, { id, rule, until }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new ConvexError("Choose a day.");
    await appendEvent(ctx, p, { snoozed: { rule, until } }, { at: Date.now(), event: "snoozed", text: until });
  },
});

// Undo a snooze: the reminder shows again and its timeline entry goes.
export const unsnooze = mutation({
  args: { id: v.id("pursuits") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    if (!p.snoozed) return;
    await ctx.db.patch(id, { snoozed: undefined, ...await undoEvent(ctx, p, "snoozed") });
  },
});

// The direction a pursuit is for, as its page shows it: whether its role was matched to it (has a score for it, from
// ranking or Score it for …); for a role that wasn't, whether its title is already one of the direction's titles (then
// there's nothing to add, directions.addTitle) and whether those titles are approved. Roles of other workspaces' and
// directions no longer approved offer nothing to add.
async function directionOf(ctx: QueryCtx, p: Doc<"pursuits">, posting: Doc<"postings"> | null) {
  if (!p.directionId) return null;
  const d = await getInWorkspace(ctx, p.workspaceId, p.directionId);
  const dir = d?.kind === "direction" && d.status === "approved" ? d : null;
  const titles = [...(dir?.data.criteria?.titles ?? []), ...(dir?.data.detail?.targetTitles ?? [])];
  return {
    id: p.directionId,
    name: p.direction ?? "",
    matched: !posting || !!posting.fit?.some((f) => f.directionId === p.directionId),
    titled: !posting || !dir || titles.some((t) => sameTitle(t, posting.title)),
    criteriaApproved: dir?.data.criteriaStatus === "approved",
  };
}

// With no open role, its direction's summary for the Role tab; none with an open role.
async function directionSummaryOf(ctx: QueryCtx, p: Doc<"pursuits">) {
  if (p.postingId || !p.directionId) return null;
  const d = await ctx.db.get(p.directionId);
  return d?.kind === "direction" ? (d.data.summary ?? null) : null;
}

// Resolve a link before opening the pursuit. The old /pursuits/[id] address needs only where to go, not the whole page.
export const find = query({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const key = ctx.db.normalizeId("pursuits", id);
    const p = key && await getInWorkspace(ctx, workspaceId, key);
    return p ? { id: p._id, postingId: p.postingId ?? null, directionId: p.directionId ?? null } : null;
  },
});

export const timeline = query({
  args: { id: v.id("pursuits"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { id, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return timelinePage(ctx, await own(ctx, workspaceId, id), paginationOpts);
  },
});

// One pursuit for its page: its role (its brief, and whether the posting is still open; with no open role, the
// company's and the direction's summaries instead), its company, status, path, steps, timeline (newest first), the
// resume it uses (with no open role, its direction's resume as it shows, for the PDF), saved answers (newest first)
// with the stories (and, on answers from before, the approved facts) they cite, what was sent, and what its outreach
// step needs (whether contacts were found, and
// who the next message is for). Its notes are in notes.ts.
export const get = query({
  args: { id: v.id("pursuits") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await own(ctx, workspaceId, id);
    const posting = await matchingPosting(ctx, p);
    const resumeId = await resumeOf(ctx, p);
    const { rows: contacts, facts: outreach } = await contactsOf(ctx, p);
    const next = contacts.find((c) => c.draft && !(c.sent ?? []).some((s) => s.at >= c.draft!.at)) ?? contacts.find((c) => !(c.sent ?? []).length);
    const facts: Record<string, string> = {};
    const answers = await answersOf(ctx, p);
    const sent = await sentOf(ctx, p);
    for (const factId of new Set(answers.flatMap((a) => a.factIds))) {
      const f = await ctx.db.get(factId as Id<"items">);
      if (f?.kind === "fact" && f.status === "approved" && f.workspaceId === workspaceId) facts[factId] = f.data.text;
    }
    return {
      id: p._id,
      postingId: p.postingId ?? null,
      companyId: p.companyId,
      title: p.title,
      company: p.company,
      url: posting?.url || null,
      applyUrl: posting?.applyUrl ?? null,
      savedPosting: posting && await savedPostingOf(ctx, p, posting),
      closed: !!posting?.closedAt,
      brief: posting?.brief ? { job: posting.brief.job, forYou: posting.brief.forYou } : null,
      direction: await directionOf(ctx, p, posting),
      // With no open role, what the Role tab shows instead: what the company does and what the direction is.
      companySummary: p.postingId ? null : ((await ctx.db.get(p.companyId))?.details?.summary ?? null),
      directionSummary: await directionSummaryOf(ctx, p),
      score: p.score ?? null,
      level: p.level ?? null,
      status: p.status,
      path: pathOf(p),
      chosenPath: p.path ?? null,
      contactedAt: p.contactedAt ?? null,
      repliedAt: p.repliedAt ?? null,
      outreach: { hasContacts: contacts.length > 0, to: next?.name ?? null },
      contacts: outreach,
      closedReason: p.closedReason ?? null,
      nextStep: p.nextStep ?? null,
      appliedAt: p.appliedAt ?? null,
      interviewAt: p.interviewAt ?? null,
      snoozed: p.snoozed ?? null,
      rules: await rulesOf(ctx, workspaceId),
      reached: reachedOf(p.timeline),
      resumeId,
      // With no open role: its direction's resume as it shows, for the PDF beside an outreach message.
      resume: !p.postingId && resumeId && !p.sent ? await shownFor(ctx, p, resumeId) : null,
      hasLetter: (await letterOf(ctx, p._id)) !== null,
      answers: answers.reverse(),
      facts,
      stories: (await storiesOf(ctx, workspaceId)).names,
      sent: sent ? { at: sent.at, resumeId: sent.resumeId ?? null, resume: sent.resume ?? null, letter: sent.letter ?? null } : null,
      // An internal move (their own answer, else told from their record), and what they know about it, each item at
      // its place in the list (known.decide), with the last sorting run.
      internal: { on: await internalOf(ctx, p), own: p.internal ?? null },
      known: (p.known ?? []).map((k, at) => ({ at, kind: k.kind, text: k.text, about: k.about ?? null, name: k.name ?? null, state: k.state ?? null, read: !!k.noteId })),
      knownLast: await knownLast(ctx, workspaceId, p._id),
      timeline: [...p.timeline].reverse(),
      ...(p.eventNumber !== undefined ? { pagedTimeline: true } : {}),
      changedAt: p.changedAt,
      at: p.at,
    };
  },
});

// Every pursuit, last activity first, for the Pursuing and Closed lists and the count on Home: its role (to open it;
// null with no open role), status, next step (their own; the page suggests one when unset), last activity, and the
// dates its reminders are worked out from (with which reminders are on).
export const list = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").collect();
    return {
      rules: await rulesOf(ctx, workspaceId),
      pursuits: await Promise.all(
        rows.map(async (p) => ({
          id: p._id,
          postingId: p.postingId ?? null,
          title: p.title,
          company: p.company,
          directionId: p.directionId ?? null,
          direction: p.direction ?? null,
          score: p.score ?? null,
          level: p.level ?? null,
          status: p.status,
          path: pathOf(p),
          contactedAt: p.contactedAt ?? null,
          repliedAt: p.repliedAt ?? null,
          contacts: (await contactsOf(ctx, p)).facts,
          closedReason: p.closedReason ?? null,
          nextStep: p.nextStep ?? null,
          hasResume: (await resumeOf(ctx, p)) !== null,
          hasLetter: (await letterOf(ctx, p._id)) !== null,
          appliedAt: p.appliedAt ?? null,
          interviewAt: p.interviewAt ?? null,
          snoozed: p.snoozed ?? null,
          changedAt: p.changedAt,
          // What the reminders read.
          timeline: p.timeline.filter((e) => e.event === "followedUp" || e.event === "prepared").map((e) => ({ at: e.at, event: e.event })),
        })),
      ),
    };
  },
});

// Outcomes by direction (the one each pursuit was started for; its name as it was then): how many were started, were
// contacted, applied to, either (pursuitSteps.wentOut), got as far as Interviewing and an Offer (at any time), are under
// way now, and closed for each reason.
export const byDirection = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
    const out = new Map<string, { direction: string | null; started: number; contacted: number; applied: number; contactedOrApplied: number; interviewed: number; offers: number; open: number; closed: Record<ClosedReason, number> }>();
    for (const p of rows) {
      const key = p.directionId ?? "";
      const d = out.get(key) ?? { direction: p.direction ?? null, started: 0, contacted: 0, applied: 0, contactedOrApplied: 0, interviewed: 0, offers: 0, open: 0, closed: { rejected: 0, withdrawn: 0, noResponse: 0, declined: 0 } };
      const reached = reachedOf(p.timeline);
      const went = wentOut(p);
      d.started += 1;
      if (went.contacted) d.contacted += 1;
      if (went.applied) d.applied += 1;
      if (went.contactedOrApplied) d.contactedOrApplied += 1;
      if (reached === "interviewing" || reached === "offer") d.interviewed += 1;
      if (reached === "offer") d.offers += 1;
      if (p.status === "closed" && p.closedReason) d.closed[p.closedReason] += 1;
      else d.open += 1;
      out.set(key, d);
    }
    return [...out.values()].sort((a, b) => b.started - a.started);
  },
});

// The pursuit of one role, if it was started: for the panel of Pursuits.
export const forPosting = query({
  args: { postingId: v.id("postings") },
  handler: async (ctx, { postingId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", postingId)).first();
    return p ? { id: p._id, status: p.status, closedReason: p.closedReason ?? null } : null;
  },
});
