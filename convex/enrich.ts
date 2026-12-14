import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import { activeLimits, itemsOf } from "./itemShapes";
import { apollo, ApolloError, chatJson } from "./metering";
import { BUDGET_REACHED, type BudgetReached } from "./budgets";
import { listOf, orNull, type ReplySchema, replyOf, strictObject, string } from "./replyJson";
import { braveKeyFor } from "./braveKey";
import { cancelledError, refuseCancelled, stopIfCancelled, wasCancelled } from "./cancel";
import { boardAt, interleave, matchesTitle, NOT_READ, pageText, publicHost, type Read } from "./boards";
import { findBoard, homePage } from "./boardFinder";
import { countryCode, countryName, INDUSTRIES, type LimitLike, SIZES } from "./limitBuckets";
import { jobFacts, judgeJob } from "./jobLimits";
import type { Details } from "./roleDetails";
import { DEFAULT_LENS } from "./lens";
import { directionIndustries, industryGoals } from "./goalIndustries";
import { origin } from "./schema";
import { dayOf, tally } from "./tallies";
import { requireWorkspace } from "./workspaces";
import { learns, normName, refreshesFit, toDomain } from "./discovery";
import { currentEmployers } from "./internalMove";
import { screenCompanies } from "./screening";
import { pendingJobsOfKind } from "./jobQueries";

// Fills in companies from free sources before any paid enrichment: the company's own website (what they say they build)
// and its public job board (boards.ts: how many roles are open, and which match a direction's titles). A short AI
// summary of what they build is written from the site text only. No Apollo credits.
// Runs in batches; each batch schedules the next until every place-to-work company has details.
// Two rounds of 8 companies at once: one company's board search can take up to 2.5 minutes (boardFinder FIND_MS), and
// an action has 10.
const BATCH = 16;
// Fit is judged for every direction at once, so replies are long: 40 companies ran into the model's ~16k-token reply limit.
const FIT_BATCH = 15;
// The companies they turned down that fit judging reads, latest first.
const TURNED_DOWN_MAX = 40;

// The search hint is broad; when counting matches use each direction’s effective rules, not
// a global country gate that discards jobs a direction allowed or the person only disfavours.
export type WorkArea = { countries: string[] | null; remoteOk: boolean; limits: LimitLike[] };
type JobLocation = { location?: string; remote: boolean; facts?: Pick<Details, "setup" | "locations"> };
export function inWorkArea(job: JobLocation, area: WorkArea | null, direction?: string) {
  if (!area) return true;
  const { facts } = jobFacts({ remote: job.remote, location: job.location, boardDetails: job.facts });
  return judgeJob(area.limits, { ...facts, direction }).keep;
}

// Matching roles kept per company.
const MATCHING_MAX = 20;
type DirectionTitles = { direction: string; titles: string[] }[];
type BoardJob = JobLocation & { title: string; url: string };

// The approved directions with approved criteria, and their titles: what a company's roles are matched against.
export async function directionTitles(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<DirectionTitles> {
  return (await itemsOf(ctx, workspaceId, "direction", "approved"))
    .filter((d) => d.data.criteriaStatus === "approved")
    .map((d) => ({ direction: d.data.name, titles: d.data.criteria?.titles ?? [] }));
}

// A company's open roles as one read of its board found them: how many are open (the board's own total when it gives
// one), how many are remote, and the ones matching a direction's titles, counted only where they said they'd work (their
// approved Location limit). Fill-in and the roles pass both count this way.
function jobsSummary(jobs: BoardJob[], titles: DirectionTitles, area: WorkArea | null, total?: number) {
  // Looks only until it has as many as are kept: a board can have thousands of roles.
  const matching: { title: string; url: string; location?: string; direction: string }[] = [];
  for (const j of jobs) {
    if (matching.length >= MATCHING_MAX) break;
    for (const t of titles) if (t.titles.some((x) => matchesTitle(j.title, x)) && inWorkArea(j, area, t.direction)) matching.push({ title: j.title, url: j.url, ...(j.location ? { location: j.location } : {}), direction: t.direction });
  }
  matching.splice(MATCHING_MAX);
  return { open: total ?? jobs.length, remote: jobs.filter((j) => j.remote).length, matching };
}

// The same matching role however its board words or links it.
const matchKey = (m: { direction: string; title: string }) => `${m.direction}|${m.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;

// A filled-in company whose fit was judged and has to be judged again: its matching roles changed since (fitStale),
// and they leave updating fit on.
const needsRefit = (c: Doc<"companies">, on: boolean) => on && !!c.fitStale && !!c.details && c.fitAt !== undefined && c.screened?.employer !== false;

// A board read by the roles pass brings a filled-in company's open roles up to date, for free (no AI): a complete read
// replaces its counts and matching roles with its open roles; a partial one (searched by title, or capped) takes the
// board's own total when it states one and adds the matches it found, taking none away. A company not filled in yet is
// left to its fill-in, which reads its site too. When a matching role appeared or went and its fit was judged, its fit
// is marked stale (fitStale), for refreshFit to judge again, unless they turned Update fit as roles change off.
// `found`: the roles the read found; `read.read`, how many it saved (a role listed twice once), the open count of a
// complete read.
export async function freshenJobs(ctx: MutationCtx, c: Doc<"companies">, found: BoardJob[], read: { complete: boolean; read?: number; total?: number; at: number }) {
  if (!c.details) return;
  const now = jobsSummary(found, await directionTitles(ctx, c.workspaceId), await workAreaOf(ctx, c.workspaceId), read.complete ? read.read : undefined);
  const had = c.details.jobs;
  const before = new Set((had?.matching ?? []).map(matchKey));
  const jobs = read.complete
    ? now
    : {
        open: read.total ?? Math.max(had?.open ?? 0, now.open),
        remote: Math.max(had?.remote ?? 0, now.remote),
        matching: [...(had?.matching ?? []), ...now.matching.filter((m) => !before.has(matchKey(m)))].slice(0, MATCHING_MAX),
      };
  const after = new Set(jobs.matching.map(matchKey));
  const changed = after.size !== before.size || [...after].some((k) => !before.has(k));
  const settings = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", c.workspaceId)).unique();
  const stale = changed && c.fitAt !== undefined && c.screened?.employer !== false && refreshesFit(settings);
  if (!stale && JSON.stringify(jobs) === JSON.stringify(had)) return;
  await ctx.db.patch(c._id, { details: { ...c.details, jobs }, ...(stale ? { fitStale: read.at } : {}) });
}

// Where they said they'll work, from their approved Location limit (the one that applies everywhere, always).
export async function workAreaOf(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<WorkArea | null> {
  const limits = (await activeLimits(ctx, workspaceId)).filter((l) => l.data.kind === "location").map(({ data: { kind, rule, firm, appliesTo, when } }) => ({ kind, rule, firm, appliesTo, when }));
  if (!limits.some((l) => l.firm === true)) return null;
  const loc = limits.find((l) => l.firm === true && !l.appliesTo?.length && !l.when);
  const countries = Array.isArray(loc?.rule?.countries) ? (loc.rule.countries as string[]) : null;
  const modes = Array.isArray(loc?.rule?.modes) ? (loc.rule.modes as string[]) : null;
  return { countries, remoteOk: !modes || modes.includes("remote"), limits };
}

export const todo = internalQuery({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const all = await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
    const titles = await directionTitles(ctx, workspaceId);
    const settings = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    const refit = refreshesFit(settings);
    // Strongest signals first: your list, hiring now, lookalikes, large companies, then plain criteria matches and
    // companies the web search found fit.
    const rank = (c: Doc<"companies">) => Math.min(...c.found.map((f) => ({ hand: 0, hiring: 1, hiringNow: 1, lookalike: 2, large: 3, criteria: 4, relevant: 4 })[f.via]));
    // What they asked to check again goes first, then strongest source.
    const order = (a: Doc<"companies">, b: Doc<"companies">) => (b.recheckAt ?? 0) - (a.recheckAt ?? 0) || rank(a) - rank(b);
    const left = all.filter((c) => !c.details && c.screened?.employer !== false && c.domain).sort(order);
    // Fit for the ones never judged, and again for the ones whose matching roles changed since (needsRefit).
    const unjudged = all.filter((c) => (c.details && !c.fitAt && c.screened?.employer !== false) || needsRefit(c, refit)).sort(order);
    const needFit = unjudged.slice(0, FIT_BATCH);
    const goals = await industryGoals(ctx, workspaceId);
    const directions = (await itemsOf(ctx, workspaceId, "direction", "approved"))
      .filter((d) => d.data.criteriaStatus === "approved")
      .map((d) => ({ id: d._id, name: d.data.name, positioning: d.data.detail?.positioning, titles: d.data.criteria?.titles ?? [], industries: directionIndustries(goals, d.data.name, d.data.criteria?.industries ?? []), sizes: d.data.criteria?.sizes ?? [] }));
    const limits = (await activeLimits(ctx, workspaceId)).filter((l) => ["companies", "work", "seniority", "location"].includes(l.data.kind)).map((l) => ({ label: l.data.label, value: l.data.value }));
    const judge = (settings?.lens ?? DEFAULT_LENS).judge !== "off";
    // Their approved company goals, as they approved them: the words and the structured lists.
    const companyGoals = (await activeLimits(ctx, workspaceId)).filter((l) => l.data.kind === "companies").map((l) => ({ value: l.data.value, note: l.data.note, rule: l.data.rule }));
    // Learning from their ratings: the companies they turned down, latest first, with the reason when they gave one.
    const turnedDown = learns(settings)
      ? all
          .filter((c) => c.rating?.value === "no")
          .sort((a, b) => b.rating!.at - a.rating!.at)
          .slice(0, TURNED_DOWN_MAX)
          .map((c) => ({ name: c.name, ...(c.details?.summary ? { summary: c.details.summary } : {}), ...(c.rating!.reason ? { why: c.rating!.reason } : {}) }))
      : [];
    const area = await workAreaOf(ctx, workspaceId);
    const works = await currentEmployers(ctx, workspaceId);
    const internal = (c: Doc<"companies">) => (c.rating?.value === "excited" || c.rating?.value === "maybe") && works.has(normName(c.name));
    return {
      area, batch: left.slice(0, BATCH).map((c) => ({ id: c._id, name: c.name, domain: c.domain!, ...(c.apolloId ? { apolloId: c.apolloId } : {}), ...(c.boardUrl ? { boardUrl: c.boardUrl } : {}) })), remaining: left.length, titles, useApollo: !!settings?.apolloJobs,
      fit: { companies: needFit.map((c) => ({ id: c._id, name: c.name, domain: c.domain, summary: c.details?.summary, openRoles: c.details?.jobs?.open, matchingRoles: c.details?.jobs?.matching.slice(0, 5).map((j) => j.title), ...(internal(c) ? { internalMove: true } : {}) })), fitLeft: unjudged.length, directions, limits, judge, companyGoals, turnedDown } };
  },
});

export const save = internalMutation({
  args: { workspaceId: v.id("workspaces"), id: v.id("companies"), details: v.any(), expectedDetails: v.optional(v.any()), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, id, details, expectedDetails, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) return false;
    // Refuse an operator's stale snapshot rather than overwrite concurrent enrichment or role counts.
    if (expectedDetails !== undefined && JSON.stringify(c.details) !== JSON.stringify(expectedDetails)) return false;
    const nextDetails = details as Doc<"companies">["details"];
    // A Target or Maybe whose board this read found first (one they rated before its details were filled in): its
    // roles are read now, not at the next daily pass.
    const watchedNow = c.rating?.value === "excited" || c.rating?.value === "maybe";
    const found = !c.details?.board && !!nextDetails?.board && watchedNow;
    const companyFactsChanged = watchedNow && (c.details?.industry !== nextDetails?.industry || c.details?.size !== nextDetails?.size);
    await ctx.db.patch(id, { details: nextDetails, ...(found ? { rolesCheckAt: Date.now() } : {}) });
    if (companyFactsChanged) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyId: id });
    if (found) await ctx.scheduler.runAfter(0, internal.roles.readAsked, { workspaceId });
    return true;
  },
});

// The companies that have fit to judge again (needsRefit), while they leave updating fit on; and all their companies.
async function refitting(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const on = refreshesFit(await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique());
  const all = await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
  return { all, refit: all.filter((c) => needsRefit(c, on)).length };
}

// The next batch of a pass, as the one before it (`after`) was started (origin); none when that one was cancelled from
// Activity. A pass updating fit (refreshFit) says how many companies it has left to update, while it has some; once it
// has none, and no company is left to fill in or judge for the first time, it's done.
export const next = internalMutation({
  args: { workspaceId: v.id("workspaces"), origin: v.optional(origin), after: v.id("jobs") },
  handler: async (ctx, { workspaceId, origin, after }) => {
    const before = await ctx.db.get(after);
    if (before?.status === "cancelled") return;
    let refit = 0;
    if (before?.kind === "enrich" && before.args?.refit) {
      const left = await refitting(ctx, workspaceId);
      refit = left.refit;
      if (!refit && !left.all.some((c) => c.screened?.employer !== false && (c.details ? !c.fitAt : !!c.domain))) return;
    }
    const apolloIssue = before?.kind === "enrich" ? before.args?.apolloIssue : undefined;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "enrich", args: { ...(refit ? { refit } : {}), ...(apolloIssue ? { apolloIssue } : {}) }, status: "queued", origin });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
  },
});

// After a roles pass reads its boards: fit judged again, FIT_BATCH companies a batch, for the companies whose matching
// roles changed (freshenJobs), unless a fill-in pass is queued, running or paused for the budget (it judges them too
// once it runs). It starts on its own, so its AI calls are automated work in their AI budget, which pauses it when
// it's used up. Activity names it "Updating company fit for N companies".
export const refreshFit = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const { refit } = await refitting(ctx, workspaceId);
    if (!refit) return null;
    const active = await pendingJobsOfKind(ctx, workspaceId, "enrich").first();
    if (active) return null;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "enrich", args: { refit }, status: "queued", origin: "automatic" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Even a paused pass picks up new work when it continues.
export async function startPass(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  const active = await pendingJobsOfKind(ctx, workspaceId, "enrich").first();
  if (active) return null;
  const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "enrich", args: {}, status: "queued", origin: "you" });
  await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
  return jobId;
}

export const start = mutation({
  args: {},
  handler: async (ctx) => startPass(ctx, (await requireWorkspace(ctx)).workspaceId),
});

// Check companies again: their site and job board are read afresh, then fit and goals are judged again.
export const recheck = mutation({
  args: { ids: v.array(v.id("companies")) },
  handler: async (ctx, { ids }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (!ids.length || ids.length > 1000) throw new ConvexError("Pick between 1 and 1,000 companies.");
    const at = Date.now();
    let skipped = 0;
    for (const id of ids) {
      const c = await ctx.db.get(id);
      if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
      // Their own "not a place to work" stands; a company with no website has nothing to read yet.
      if ((c.screened?.by === "you" && !c.screened.employer) || !c.domain) { skipped++; continue; }
      await ctx.db.patch(id, { details: undefined, fitAt: undefined, recheckAt: at, ...(c.screened?.by === "you" ? {} : { screened: undefined }) });
    }
    await startPass(ctx, workspaceId);
    return { skipped };
  },
});

// Give a company's job board directly (or clear it with ""). Checked again right away.
export const setBoard = mutation({
  args: { id: v.id("companies"), url: v.string() },
  handler: async (ctx, { id, url }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const u = url.trim();
    // A known job board's link, or the company's own career site (read from its sitemap and job pages).
    const given = u ? boardAt(u) : null;
    if (u && !given) throw new ConvexError("That isn't a web address. Paste the job board's own page, like jobs.lever.co/acme or careers.acme.com.");
    const notRead = given ? NOT_READ[given.provider] : undefined;
    if (notRead) throw new ConvexError(`CareerBot doesn't read ${notRead.name} boards: ${notRead.why}.`);
    const theirsOut = c.screened?.by === "you" && !c.screened.employer;
    await ctx.db.patch(id, { boardUrl: u || undefined, details: undefined, fitAt: undefined, ...(theirsOut ? {} : { recheckAt: Date.now() }) });
    return theirsOut ? null : startPass(ctx, workspaceId);
  },
});

// Correct a company's website. Its old details were read from the old site, so it's checked again.
export const setWebsite = mutation({
  args: { id: v.id("companies"), website: v.string() },
  handler: async (ctx, { id, website }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const domain = toDomain(website);
    if (!domain) throw new ConvexError("Use the company's website, like nvidia.com.");
    // A new website is a new identity check: the old Apollo match and a rule or AI screening came from the old one.
    // Their own "not a place to work" stands: the website is saved, and it's checked once they Restore it.
    const theirsOut = c.screened?.by === "you" && !c.screened.employer;
    await ctx.db.patch(id, { domain, websiteUrl: `https://${domain}`, apolloId: undefined, details: undefined, fitAt: undefined, ...(theirsOut ? {} : { recheckAt: Date.now() }), ...(c.screened?.by === "you" ? {} : { screened: undefined }) });
    return theirsOut ? null : startPass(ctx, workspaceId);
  },
});

export type CompanyIndustry = (typeof INDUSTRIES)[number];
export type CompanySize = (typeof SIZES)[number];
const pick = <T extends string>(list: readonly T[], x: unknown): T | undefined =>
  typeof x === "string" && (list as readonly string[]).includes(x.trim().toLowerCase()) ? (x.trim().toLowerCase() as T) : undefined;
export const cleanCompanyIndustry = (x: unknown): CompanyIndustry | undefined => pick(INDUSTRIES, x);
export const cleanCompanySize = (x: unknown): CompanySize | undefined => pick(SIZES, x);

const INDUSTRY_WORDS = INDUSTRIES.map((x) => `"${x}"`).join("|");
const SIZE_WORDS = SIZES.map((x) => `"${x}"`).join("|");

const KNOWN_SUMMARY = `Each company's website couldn't be read. For each company you actually know (matching both the name and the website), write:
- "summary": one plain sentence on what it builds or sells and for whom. No hype. If you don't know the company for sure, set "summary" to null; never guess from the name.
- "industry": one of ${INDUSTRY_WORDS}, or "" if you don't know.
- "size": approximate employee headcount bucket, one of ${SIZE_WORDS}, or "" if you don't know.
Reply with JSON: {"companies":[{"id","summary","industry","size"}]}.`;

const SUMMARY = `For each company, from its own website text only, write:
- "summary": one plain sentence on what the company actually builds or sells and for whom. No hype, no adjectives it didn't earn, no guessing. If the text doesn't say, write "Its website doesn't say what it builds."
- "industry": best-matching primary industry from ${INDUSTRY_WORDS}, or "" if the text doesn't say.
- "size": employee headcount bucket from ${SIZE_WORDS} if stated or clearly known for a well-known company, else "".
Reply with JSON only: {"companies":[{"id": "...", "summary": "...", "industry": "...", "size": "..."}]}.`;

// The replies' shapes (structured output, metering.chat), as runEnrich and judgeFit read them.
export const SUMMARY_SCHEMA = replyOf("company_summaries", "companies", { id: string, summary: string, industry: string, size: string });
export const KNOWN_SUMMARY_SCHEMA = replyOf("company_summaries_known", "companies", { id: string, summary: orNull("string"), industry: string, size: string });
// With the company goals judged, each company also carries "goals".
export const companyFitSchema = (judge: boolean): ReplySchema =>
  replyOf("company_fit", "companies", { id: string, fit: listOf({ directionId: string, level: string, reason: string }), ...(judge ? { goals: strictObject({ level: string, reason: string }) } : {}) });

export type ApolloJobs = ((apolloId: string) => Promise<Read | null>) | null;

// Keep the reason on the running job, including through interruption or an AI budget pause. The next run of the
// same pass inherits it; a new pass tries Apollo again.
export const recordApolloIssue = internalMutation({
  args: { jobId: v.id("jobs"), issue: v.object({ message: v.string(), stopped: v.boolean() }) },
  handler: async (ctx, { jobId, issue }) => {
    const job = await ctx.db.get(jobId);
    if (job?.status === "cancelled") throw cancelledError();
    if (job) await ctx.db.patch(jobId, { args: { ...job.args, apolloIssue: issue } });
  },
});

function postingIssue(e: unknown) {
  if (wasCancelled(e)) throw e;
  if (e instanceof ConvexError) {
    const reached = e.data as BudgetReached;
    if (reached?.code === BUDGET_REACHED && reached.service === "apollo") return { message: reached.message, stopped: true };
  }
  if (e instanceof ApolloError) return { message: e.message, stopped: e.status === undefined || e.status === 401 || e.status === 403 || e.status === 429 };
  // A dropped connection or unreadable response says nothing about other companies. Don't expose raw fetch errors.
  if (e instanceof TypeError || e instanceof SyntaxError) return { message: "Couldn’t read a response from Apollo.", stopped: false };
  throw e;
}

// Apollo's job postings for a company (1 credit each). They run in the background, so they count as automated: Budgets
// must allow automated Apollo work. Apollo gives no id, so a posting's link is its id. One page of 100 is read: a full
// page is a partial read (its total when Apollo gives one), so roles past it are never closed as gone.
// Only Apollo waits its turn: requests for other boards still run together. A refusal therefore stops even the
// lookups in the same batch. Cancellation rejects the chain instead of turning into a failed board read.
export function apolloJobsFor(ctx: ActionCtx, job: Doc<"jobs">): ApolloJobs {
  if (job.args?.apolloIssue?.stopped) return null;
  let issue = job.args?.apolloIssue;
  let last = Promise.resolve<Read | null>(null);
  const lookup = async (id: string) => {
    if (issue?.stopped) return null;
    let body;
    try {
      body = await apollo(ctx, { workspaceId: job.workspaceId, purpose: "job postings", endpoint: "organizations/job_postings", path: `organizations/${id}/job_postings`, method: "GET", automated: true, params: { per_page: 100, page: 1 } });
    } catch (e) {
      const problem = postingIssue(e);
      if (!issue || problem.stopped) {
        issue = problem;
        await ctx.runMutation(internal.enrich.recordApolloIssue, { jobId: job._id, issue: problem });
      }
      return null;
    }
    return apolloRead(id, body as ApolloPostings);
  };
  return (id) => (last = last.then(() => lookup(id)));
}
type ApolloPostings = { organization_job_postings?: { title?: string; url?: string; city?: string; state?: string; country?: string }[]; pagination?: { total_entries?: number } };
// One page of Apollo's postings as a board read.
export function apolloRead(id: string, body: ApolloPostings | null): Read | null {
  const listed = body?.organization_job_postings ?? [];
  const jobs = listed.filter((j) => j.title && j.url).map((j) => ({ title: j.title!, url: j.url!, location: [j.city, j.state, j.country ? (countryName(countryCode(j.country) ?? j.country)) : undefined].filter(Boolean).join(", ") || undefined, remote: /remote/i.test(`${j.title} ${j.city ?? ""}`), externalId: j.url! }));
  const total = body?.pagination?.total_entries;
  const cut = listed.length >= 100 || (typeof total === "number" && total > listed.length);
  return jobs.length ? { board: { provider: "apollo", slug: id, url: jobs[0].url, foundBy: "Apollo job postings" }, jobs, ...(cut ? { searched: true, ...(typeof total === "number" ? { total } : {}) } : {}) } : null;
}

export async function readCompany(c: { name: string; domain: string; apolloId?: string; boardUrl?: string }, titles: DirectionTitles, braveKey: string | null, apolloJobs: ApolloJobs, area: WorkArea | null) {
  if (!publicHost(c.domain)) return { text: "", details: { sources: [], at: Date.now() } };
  const home = await homePage(c.domain);
  const { description, text } = pageText(home.html);
  // Take titles in turn from each direction so every direction gets searched, not just the first ones.
  const searchTitles = interleave(titles.map((t) => t.titles));
  const board = await findBoard(c, home.html, braveKey, searchTitles);
  const sources = [...(home.source ? [home.source] : []), ...board.sources];
  let found = board.found;
  if (!found && apolloJobs && c.apolloId) found = await apolloJobs(c.apolloId);
  return {
    text,
    details: {
      ...(description ? { siteDescription: description.slice(0, 300) } : {}),
      ...(found ? { board: found.board, jobs: jobsSummary(found.jobs, titles, area, found.total) } : {}),
      sources,
      at: Date.now(),
    },
  };
}

export async function runEnrich(ctx: ActionCtx, job: Doc<"jobs">) {
  const ws = job.workspaceId;
  // Companies sent back for checking (or given a new website) are screened again first.
  await screenCompanies(ctx, ws);
  const { batch, remaining, titles, useApollo, fit, area } = await ctx.runQuery(internal.enrich.todo, { workspaceId: ws });
  if (!batch.length) {
    // Details are all in; judge fit for the ones that don't have it yet, a batch at a time.
    if (!fit.companies.length || !fit.directions.length) return { done: 0, remaining: 0, fitLeft: 0 };
    const judged = await judgeFit(ctx, ws, fit, job._id);
    // Always look again: companies sent back for checking during this pass are picked up by the next one.
    await ctx.runMutation(internal.enrich.next, { workspaceId: ws, origin: job.origin, after: job._id });
    return { done: 0, remaining: 0, judged: judged.n, fitLeft: fit.fitLeft - fit.companies.length, costUsd: judged.costUsd };
  }
  const braveKey = await braveKeyFor(ctx, ws);
  // Last resort, only when they turned it on: Apollo's job postings for a company with no readable public board.
  const apolloJobs = useApollo ? apolloJobsFor(ctx, job) : null;
  const results: { id: Id<"companies">; name: string; text: string; details: Record<string, unknown> }[] = [];
  for (let i = 0; i < batch.length; i += 8) {
    await stopIfCancelled(ctx, job._id);
    const got = await Promise.all(batch.slice(i, i + 8).map(async (c) => ({ id: c.id, name: c.name, ...(await readCompany(c, titles, braveKey, apolloJobs, area)) })));
    results.push(...got);
  }
  // One AI call for the batch's summaries, from site text only.
  const withText = results.filter((r) => r.text.length > 80);
  let costUsd = 0;
  const summaries = new Map<string, string>();
  const industries = new Map<string, CompanyIndustry>();
  const sizes = new Map<string, CompanySize>();
  if (withText.length) {
    const choice = await modelFor(ctx, ws, "companies");
    const reply = await chatJson<{ companies?: { id?: string; summary?: string; industry?: string; size?: string }[] }>(ctx, {
      workspaceId: ws,
      purpose: "company summaries",
      maxTokens: 16_000,
      model: choice.model,
      reasoning: choice.reasoning,
      schema: SUMMARY_SCHEMA,
      messages: [
        { role: "system", content: SUMMARY },
        { role: "user", content: JSON.stringify(withText.map((r) => ({ id: r.id, name: r.name, website: r.text }))) },
      ],
    });
    costUsd = reply.costUsd;
    for (const x of reply.out.companies ?? []) {
      if (!x.id) continue;
      if (x.summary) summaries.set(x.id, x.summary.trim());
      const ind = cleanCompanyIndustry(x.industry);
      if (ind) industries.set(x.id, ind);
      const sz = cleanCompanySize(x.size);
      if (sz) sizes.set(x.id, sz);
    }
  }
  // No readable or useful site: a summary from general knowledge, labelled, only for companies the model actually knows.
  // Also when the site was read but says nothing about what the company does (menus and cookie notices only).
  const noText = results.filter((r) => { const x = summaries.get(String(r.id)); return !x || x.startsWith("Its website doesn't say") || x.startsWith("Its website doesn’t say"); });
  if (noText.length) {
    const choice = await modelFor(ctx, ws, "companies");
    const reply = await chatJson<{ companies?: { id?: string; summary?: string | null; industry?: string; size?: string }[] }>(ctx, {
      workspaceId: ws,
      purpose: "company summaries (general knowledge)",
      maxTokens: 16_000,
      model: choice.model,
      reasoning: choice.reasoning,
      schema: KNOWN_SUMMARY_SCHEMA,
      messages: [
        { role: "system", content: KNOWN_SUMMARY },
        { role: "user", content: JSON.stringify(noText.map((r) => ({ id: r.id, name: r.name, website: batch.find((b) => b.id === r.id)?.domain }))) },
      ],
    });
    costUsd += reply.costUsd;
    for (const x of reply.out.companies ?? []) {
      if (!x.id) continue;
      if (x.summary?.trim()) summaries.set(x.id, `From general knowledge: ${x.summary.trim().replace(/^From general knowledge:\s*/i, "")}`);
      const ind = cleanCompanyIndustry(x.industry);
      if (ind && !industries.has(x.id)) industries.set(x.id, ind);
      const sz = cleanCompanySize(x.size);
      if (sz && !sizes.has(x.id)) sizes.set(x.id, sz);
    }
  }
  // Cancelled from Activity while this batch was read: what it found isn't saved.
  await stopIfCancelled(ctx, job._id);
  for (const r of results) {
    const id = String(r.id);
    const summary = summaries.get(id);
    const industry = industries.get(id);
    const size = sizes.get(id);
    await ctx.runMutation(internal.enrich.save, {
      workspaceId: ws,
      jobId: job._id,
      id: r.id,
      details: { ...r.details, ...(summary ? { summary } : {}), ...(industry ? { industry } : {}), ...(size ? { size } : {}) },
    });
  }
  // Keep going until details are in; the batches after that judge fit.
  await ctx.runMutation(internal.enrich.next, { workspaceId: ws, origin: job.origin, after: job._id });
  return { done: results.length, remaining: remaining - batch.length, costUsd };
}

export const setApolloJobs = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const row = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    if (row) await ctx.db.patch(row._id, { apolloJobs: on });
    else await ctx.db.insert("discovery", { workspaceId, resolved: [], apolloJobs: on });
  },
});

const GOALS = `Separately, judge each company against the seeker's company goals (what kind of company they want to work for, what excites them, what they avoid), given in their own approved words. This is a signal, not a verdict: "goals": {"level": "fits" | "partly" | "doesnt" | "unknown", "reason": one short plain sentence naming the deciding facts}. You may use general knowledge of well-known companies when the summary is thin or missing; when you do, start the reason with "From general knowledge:". Use "unknown" only when you don't know the company and the summary doesn't say enough. A company outside their wanted industries can still fit if it matches what excites them.`;

const FIT = `You judge how well each company fits each of a job seeker's directions, for deciding which companies deserve their time. For the direction fit, use only what's given: the company's own one-line summary, its open roles, and roles matching the direction's titles; the direction's positioning, titles and industries; and the seeker's approved limits (company types they want or avoid, work they avoid, seniority, location). Levels: "strong" (clearly the kind of company and work they want, ideally hiring for it), "some" (plausible fit worth a look), "weak" (a stretch), "none" (wrong kind of company for this direction, or against a limit). "reason": one short plain sentence naming the deciding facts. Missing information lowers confidence, not the level: say what's unknown. Reply with JSON only: {"companies":[{"id": "...", "fit": [{"directionId": "...", "level": "...", "reason": "..."}]}]}.`;

// Where they work now, made a Target or Maybe (inputs: internalMove).
const INTERNAL = `A company marked "internalMove" is where the seeker works now, and they chose to pursue a move inside it. A limit or goal that rules out their past employers, or names this company among employers to avoid, does not apply to it: judge its fit and goals as any other company's, on its work and roles alone, and never give that rule as the reason.`;

// Companies they turned down steer fit and the goals judgment as their own preferences, beside their approved words.
const TURNED_DOWN = `"Companies they turned down, and why" are companies the seeker rated Not for me, with the reason when they gave one. They are the seeker's own preferences, not facts about other companies: a company that is clearly like one they turned down, in the way their reason names, fits them less, and its reason says so. Never assume a company shares something its summary and roles don't show.`;

type FitInput = { companies: { id: Id<"companies">; internalMove?: boolean }[]; directions: { id: Id<"items"> }[]; limits: unknown[]; judge: boolean; companyGoals: unknown[]; turnedDown: unknown[] };
async function judgeFit(ctx: ActionCtx, ws: Id<"workspaces">, fit: FitInput, jobId: Id<"jobs">) {
  const choice = await modelFor(ctx, ws, "companies");
  const { out, costUsd } = await chatJson<{ companies?: { id?: string; fit?: { directionId?: string; level?: string; reason?: string }[]; goals?: { level?: string; reason?: string } }[] }>(ctx, {
    workspaceId: ws,
    purpose: "company fit",
    model: choice.model,
    reasoning: choice.reasoning,
    schema: companyFitSchema(fit.judge),
    messages: [
      { role: "system", content: `${fit.judge ? `${FIT}\n\n${GOALS}\nEach company in the reply also carries "goals".` : FIT}${fit.turnedDown.length ? `\n\n${TURNED_DOWN}` : ""}${fit.companies.some((c) => c.internalMove) ? `\n\n${INTERNAL}` : ""}` },
      {
        role: "user",
        content: `Directions:\n${JSON.stringify(fit.directions)}\n\nTheir approved limits:\n${JSON.stringify(fit.limits)}\n\n${fit.judge ? `Their company goals:\n${JSON.stringify(fit.companyGoals)}\n\n` : ""}${fit.turnedDown.length ? `Companies they turned down, and why:\n${JSON.stringify(fit.turnedDown)}\n\n` : ""}Companies:\n${JSON.stringify(fit.companies)}`,
      },
    ],
  });
  const dirs = new Set(fit.directions.map((d) => String(d.id)));
  const levels = ["strong", "some", "weak", "none"];
  const byId = new Map((out.companies ?? []).map((c) => [String(c.id), c.fit ?? []]));
  const goalsById = new Map((out.companies ?? []).map((c) => [String(c.id), c.goals]));
  await stopIfCancelled(ctx, jobId);
  let n = 0;
  for (const c of fit.companies) {
    const f = (byId.get(String(c.id)) ?? [])
      .filter((x) => x.directionId && dirs.has(x.directionId) && levels.includes(x.level ?? "") && x.reason)
      .map((x) => ({ directionId: x.directionId as Id<"items">, level: x.level as "strong" | "some" | "weak" | "none", reason: x.reason!.trim() }));
    const g = goalsById.get(String(c.id));
    const goals = fit.judge && g && ["fits", "partly", "doesnt", "unknown"].includes(g.level ?? "") && g.reason ? { level: g.level as "fits" | "partly" | "doesnt" | "unknown", reason: g.reason.trim() } : undefined;
    await ctx.runMutation(internal.enrich.saveFit, { workspaceId: ws, jobId, id: c.id, fit: f, goals });
    n++;
  }
  return { n, costUsd };
}

export const saveFit = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    jobId: v.optional(v.id("jobs")),
    id: v.id("companies"),
    fit: v.array(v.object({ directionId: v.id("items"), level: v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none")), reason: v.string() })),
    goals: v.optional(v.object({ level: v.union(v.literal("fits"), v.literal("partly"), v.literal("doesnt"), v.literal("unknown")), reason: v.string() })),
  },
  handler: async (ctx, { workspaceId, jobId, id, fit, goals }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) return;
    // Judged against the directions approved when it started: none for a direction merged away (or set aside) since.
    const live = new Set((await itemsOf(ctx, workspaceId, "direction", "approved")).map((d) => d._id));
    fit = fit.filter((f) => live.has(f.directionId));
    await ctx.db.patch(id, { fit, fitAt: Date.now(), fitStale: undefined, recheckAt: undefined, ...(goals ? { goals: { ...goals, ...(c.goals?.keep ? { keep: true } : {}), at: Date.now() } } : {}) });
  },
});

// Their rating. Excited makes a company a target; Targets and Maybe companies have their roles listed. `reason`: why
// it's not for them, kept with a "no" and shown where it's listed.
export const rate = mutation({
  args: { id: v.id("companies"), value: v.union(v.literal("excited"), v.literal("maybe"), v.literal("no"), v.null()), reason: v.optional(v.string()) },
  handler: async (ctx, { id, value, reason }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) throw new Error("Not found.");
    const why = value === "no" ? reason?.trim() || undefined : undefined;
    // Targets over time: made one, or no longer one when it was counted as one.
    const target = value === "excited";
    // Newly a Target or Maybe with a board: its board is read now, not at the next daily pass.
    const watchedNow = (value === "excited" || value === "maybe") && c.rating?.value !== "excited" && c.rating?.value !== "maybe" && !!c.details?.board;
    await ctx.db.patch(id, { rating: value ? { value, at: Date.now(), ...(why ? { reason: why } : {}) } : undefined, ...(target === !!c.talliedTarget ? {} : { talliedTarget: target || undefined }), ...(watchedNow ? { rolesCheckAt: Date.now() } : {}) });
    if (target !== !!c.talliedTarget) await tally(ctx, workspaceId, "targets", dayOf(Date.now()), target ? 1 : -1);
    await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyId: id });
    if (watchedNow) await ctx.scheduler.runAfter(0, internal.roles.readAsked, { workspaceId });
    // Newly a Target or Maybe whose website hasn't been read yet (one they added by hand): its details are filled in
    // now, ahead of the others waiting (recheckAt), which finds its board, and then its roles are read (save).
    if ((value === "excited" || value === "maybe") && !c.details && c.domain && c.screened?.employer !== false) {
      await ctx.db.patch(id, { recheckAt: Date.now() });
      await startPass(ctx, workspaceId);
    }
    await internalMoves(ctx, workspaceId, [{ value, company: c }]);
  },
});

// Where they work now, newly a Target or Maybe and already judged: its fit and goals were judged with their past
// employers ruled out, so they're judged again as an internal move (inputs: internalMove).
async function internalMoves(ctx: MutationCtx, workspaceId: Id<"workspaces">, changed: { value: "excited" | "maybe" | "no" | null; company: Doc<"companies"> }[]) {
  const newly = changed.filter(({ value, company: c }) => (value === "excited" || value === "maybe") && c.rating?.value !== "excited" && c.rating?.value !== "maybe" && c.details && c.fitAt);
  if (!newly.length) return;
  const works = await currentEmployers(ctx, workspaceId);
  const moves = newly.filter(({ company: c }) => works.has(normName(c.name)));
  for (const { company: c } of moves) await ctx.db.patch(c._id, { fitAt: undefined, recheckAt: Date.now() });
  if (moves.length) await startPass(ctx, workspaceId);
}

// A bounded, atomic chunk of company decisions. Each successful chunk schedules its own targeted rank refresh;
// another chunk failing cannot strand its changes. Companies newly made Targets or Maybes that have a board have it
// read now; ones whose website hasn't been read yet start a fill-in pass, which reads their board once it finds it.
const ratingValue = v.union(v.literal("excited"), v.literal("maybe"), v.literal("no"), v.null());
export const rateMany = mutation({
  args: { changes: v.array(v.object({ id: v.id("companies"), value: ratingValue, reason: v.optional(v.string()) })) },
  handler: async (ctx, { changes }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (changes.length > 50) throw new ConvexError("Choose at most 50 companies per batch.");
    if (new Set(changes.map((c) => c.id)).size !== changes.length) throw new ConvexError("Choose each company once.");
    // Validate the whole chunk before changing anything, including workspace ownership and employer eligibility.
    const rows = await Promise.all(changes.map(({ id }) => ctx.db.get(id)));
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i];
      if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
      if (c.screened?.employer === false && changes[i].value !== null) throw new ConvexError("This company is not a place to work.");
    }
    const changed = changes.flatMap((change, i) => {
      const c = rows[i]!;
      const reason = change.value === "no" ? change.reason?.trim() || undefined : undefined;
      return (c.rating?.value ?? null) === change.value && c.rating?.reason === reason ? [] : [{ ...change, reason, company: c }];
    });
    const before = changed.map(({ company: c }) => ({ id: c._id, value: c.rating?.value ?? null, ...(c.rating?.reason ? { reason: c.rating.reason } : {}) }));
    const at = Date.now();
    let targets = 0;
    let read = 0;
    for (const { id, value, reason, company: c } of changed) {
      const target = value === "excited";
      const why = value === "no" ? reason?.trim() || undefined : undefined;
      const watchedNow = (value === "excited" || value === "maybe") && c.rating?.value !== "excited" && c.rating?.value !== "maybe" && !!c.details?.board;
      read += Number(watchedNow);
      await ctx.db.patch(id, {
        rating: value ? { value, at, ...(why ? { reason: why } : {}) } : undefined,
        ...(target === !!c.talliedTarget ? {} : { talliedTarget: target || undefined }),
        ...(watchedNow ? { rolesCheckAt: at } : {}),
      });
      targets += Number(target) - Number(!!c.talliedTarget);
    }
    if (targets) await tally(ctx, workspaceId, "targets", dayOf(at), targets);
    if (changed.length) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyIds: changed.map(({ id }) => id) });
    if (read) await ctx.scheduler.runAfter(0, internal.roles.readAsked, { workspaceId });
    const unread = changed.filter(({ value, company: c }) => (value === "excited" || value === "maybe") && !c.details && c.domain);
    for (const { id } of unread) await ctx.db.patch(id, { recheckAt: at });
    if (unread.length) await startPass(ctx, workspaceId);
    await internalMoves(ctx, workspaceId, changed);
    return before;
  },
});

// Keep a company the goals judgment set aside (or undo that).
export const keepAnyway = mutation({
  args: { id: v.id("companies"), keep: v.boolean() },
  handler: async (ctx, { id, keep }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId || !c.goals) throw new Error("Not found.");
    await ctx.db.patch(id, { goals: { ...c.goals, keep } });
  },
});

// Archive companies (out of every list, their roles not read, their rating kept) or restore them (back where they were).
// Its roles' standing in Pursuits follows, as it does a rating.
export const archive = mutation({
  args: { ids: v.array(v.id("companies")), archived: v.boolean() },
  handler: async (ctx, { ids, archived }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const at = Date.now();
    for (const id of ids) {
      const c = await ctx.db.get(id);
      if (!c || c.workspaceId !== workspaceId) throw new Error("Not found.");
      if (!!c.archived === archived) continue;
      await ctx.db.patch(id, { archived: archived ? { at } : undefined });
      if (c.rating?.value === "excited" || c.rating?.value === "maybe") await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyId: id });
    }
  },
});

// Judge fit and goals again for every filled-in company (after goals or the lens change).
export const rejudge = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      if (c.fitAt) await ctx.db.patch(c._id, { fitAt: undefined });
    await startPass(ctx, workspaceId);
  },
});
