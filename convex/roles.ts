import { type ExpressionOrValue, type FilterBuilder, type NamedTableInfo, paginationOptsValidator } from "convex/server";
import { ConvexError, getConvexSize, type Infer, type ObjectType, v, type Validator } from "convex/values";
import { fitsPage, pagesOf } from "./historyPages";
import { internal } from "./_generated/api";
import { refuseWhileMerging } from "./directionFill";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { modelFor } from "./aiSettings";
import type { ModelChoice } from "./aiTasks";
import { BOARD_PROVIDERS } from "./boardProviders";
import { Boilerplate } from "./boilerplate";
import { aiRunning, BUDGET_REACHED, type BudgetReached, HELD_BY_RUNNING } from "./budgets";
import { refuseCancelled, stopIfCancelled, wasCancelled } from "./cancel";
import { allowanceOf, HELD_BY_PLATFORM } from "./plan";
import { suspended } from "./suspensions";
import { AI_WAITING } from "./rateLimits";
import { autoAdapts, learns, normName, refreshesFit } from "./discovery";
import { currentEmployers } from "./internalMove";
import { type Board, careerSite, completeListing, interleave, type Read, readBoard, readDescription } from "./boards";
import { type ApolloJobs, apolloJobsFor, freshenJobs, startPass as startFill } from "./enrich";
import { activeLimits, itemsOf } from "./itemShapes";
import { ACTIVITIES, CLEARANCES, type Decision, LEVELS, type LimitLike } from "./limitBuckets";
import { type CompanyFacts, inWorkCountries, jobFacts, type JobFacts, judgeJob, type LimitResult } from "./jobLimits";
import { chatJson, giveBack, isConflict, OpenRouterError, retryConflicts, spendingFor, withBackoff } from "./metering";
import { listOf, number, orNull, type ReplySchema, replyOf, strictObject, string, strings } from "./replyJson";
import { inPlace, jobCountries, placeOptions } from "./places";
import { approvedRecord, backgroundNarratives, goalsInWords } from "./recordContext";
import { cleanDetails, type Details, detailsValidator, EMPLOYMENT_TYPES, SETUPS, type SourcedDetails, whereText, yearlyUsd } from "./roleDetails";
import { UnreadableReply } from "./replyJson";
import { resumeTitle, yearsWorked } from "./resumeDoc";
import { cleanStretch, type CompareRow, compareRow, compareSummary, type Rubric, rubric, rubricOf, scoreChange } from "./roleRubric";
import { chunks, directionsFor, pool, type SortMethod, sortRoles } from "./roleSort";
import { origin } from "./schema";
import { dayOf, STANDING, tally } from "./tallies";
import { clockOf, getInWorkspace, requireWorkspace } from "./workspaces";
import { rememberPosting, roleKeyOf } from "./postingCrawls";
import { jobsOfKind, pendingJobsOfKind } from "./jobQueries";
import { FANOUT_PAGE, NEXT_PAGE_MS } from "./scheduledPages";
import { syncSoon } from "./driveSoon";

// Finding roles: every open role at Targets and Maybe companies, read from their own job boards, with full descriptions,
// sorted to the approved directions each could plausibly be, then judged against only those. A pass reads the boards
// first, 10 companies a run, each run scheduling the next. Then everything else is done by workers running side by
// side: each claims a few roles (so no two work on the same one), fetches their descriptions, sorts or judges them,
// saves, and claims again until nothing is left. A call the budget refuses for what other calls still running hold is
// tried again once they settle; the pass's own run pauses the pass once the AI budget can't fit their next call and no
// call is still running, and hands over to a fresh run (with fresh workers) before Convex's 10-minute limit.

// Companies read per run.
const BATCH = 10;
// Workers a pass runs at once, started this far apart so their first claims don't collide.
const WORKERS = 32;
const STAGGER_MS = 100;
// Roles a worker claims at a time: descriptions fetched together, roles per sort, roles per judging call. Judging
// calls are small so many run at once and each comes back quickly.
const TEXT_BATCH = 10;
const SORT_BATCH = 40;
// Single-role retries share one worker's budget lease, so only two can reserve and settle at once.
const RETRIES_AT_ONCE = 2;
export const JUDGE_BATCH = 5;
// Descriptions one worker fetches at once (fetchTexts).
const FETCHES = 3;
// A claim older than this is free again: its worker was cut off (Convex stops an action after 10 minutes).
const CLAIM_MS = 10 * 60 * 1000;
// Workers stop claiming after this long, so what they hold is saved within Convex's limit; the pass's run watches as
// long, then hands over to the next run if work is left.
const WORK_MS = 6 * 60 * 1000;
// How often the pass's run checks on the work, and how long a worker with nothing free to claim waits before trying again.
const POLL_MS = 10 * 1000;
const WAIT_MS = 5 * 1000;
// The longest a worker waits before trying again when the budget keeps refusing its calls for what calls still running
// hold: each refusal in a row doubles its wait from WAIT_MS up to this, so near the end of a budget the workers whose
// calls don't fit ask again now and then rather than every few seconds.
const HELD_WAIT_MS = 60 * 1000;
// Failures of a role's own input in one pass after which it's set aside until the next pass.
const MAX_FAILURES = 3;
// Problems in one pass that weren't about any one role (a bug, a limit, OpenRouter down) after which the pass stops and
// fails with the last one, rather than handing over forever.
const MAX_PROBLEMS = 20;
// Roles read per page by the steps that go through every role (queueing, the result), and descriptions per page when
// working out what a company repeats: a page stays far within what one function may read (16 MB), however many roles a
// workspace or company has. Steps that also bring each role's rows on the Roles page in step (one per direction and
// one for all) take fewer, so a page's writes stay within a mutation's limit however many directions there are.
const PAGE = 500;
const SYNC_PAGE = 200;
const TEXT_PAGE = 200;
// Safety cap for unattended daily crons: if an automatic pass suddenly queues more than this many roles for AI work
// (e.g. after a limit or rule change), pause before spending any credits so the person can review or resume it.
export const AUTO_AI_CAP = 1000;
// Auto-adapt ceiling: when a direction changes and autoAdapt is on, quietly refresh up to this many stale roles after a
// short debounce so rapid edits collapse into one run. Larger stale counts stay manual via the informative banner.
export const AUTO_ADAPT_MAX = 500;
export const AUTO_ADAPT_DEBOUNCE_MS = 5 * 60 * 1000;
const AUTO_CAP_PREFIX = "Paused before AI scoring:";
export const autoCapMessage = (count: number) =>
  `${AUTO_CAP_PREFIX} ${count.toLocaleString("en-US")} roles are queued, above the automatic daily limit of ${AUTO_AI_CAP.toLocaleString("en-US")}. Check your Location limit or resume from Activity to run it.`;
export const isAutoCapPause = (error?: string) => !!error?.startsWith(AUTO_CAP_PREFIX);

// Roles rankAgain marks per write (rankAgainPage): few, so each write is quick and seldom meets a running pass's
// workers saving one of the same roles.
const RERANK_PAGE = 50;
// Roles (and descriptions) saved per write, so a large board with descriptions stays well within a write's size.
const SAVE_CHUNK = 50;
// Coverage read longer ago than this is stale.
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
// Rows counted for the Roles page; more shows as this many and more.
const COUNT_CAP = 2000;
// Rows a page of the Roles page reads when it filters by place (which the database can't): the matches among them.
const PLACE_SCAN = 200;

const level = v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none"));
type Level = "strong" | "some" | "weak" | "none";
const LEVEL_ORDER: Record<Level, number> = { strong: 0, some: 1, weak: 2, none: 3 };
type Rated = "excited" | "maybe";
const sortMethod = v.union(v.literal("model"), v.literal("decision"));
type Step = "text" | "sort" | "judge";
// A pass limited to some companies (an operator's run); unset: every watched company.
const onlyCompanies = v.optional(v.array(v.id("companies")));
const STEPS: Step[] = ["text", "sort", "judge"];

// Targets (excited) and Maybe companies that are places to work and aren't archived: the ones whose roles are watched,
// with their rating.
const watched = (c: Doc<"companies">): Rated | null =>
  (c.rating?.value === "excited" || c.rating?.value === "maybe") && readable(c) ? c.rating.value : null;
// A place to work that isn't archived: its board may be read, every day while it's a Target or Maybe, else once when
// they ask (checkCompany).
const readable = (c: Doc<"companies">) => c.screened?.employer !== false && !c.archived;

const openAt = (ctx: QueryCtx, companyId: Id<"companies">) => ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId).eq("closedAt", undefined)).collect();
const textOf = (ctx: QueryCtx, postingId: Id<"postings">) => ctx.db.query("postingTexts").withIndex("by_posting", (q) => q.eq("postingId", postingId)).first();
const inQueue = (ctx: QueryCtx, workspaceId: Id<"workspaces">, step: Step) => ctx.db.query("postings").withIndex("by_queue", (q) => q.eq("workspaceId", workspaceId).eq("queue", step));

const passEvents = (ctx: QueryCtx, workspaceId: Id<"workspaces">, since: number, kind: "problem" | "budget") =>
  ctx.db.query("rolePassEvents").withIndex("by_pass_kind", (q) => q.eq("workspaceId", workspaceId).eq("since", since).eq("kind", kind));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Approved directions with when each last changed in a way ranking reads (unset: when it was made).
async function directionTimes(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return new Map((await itemsOf(ctx, workspaceId, "direction", "approved")).map((d) => [String(d._id), d.data.changedAt ?? d.at]));
}

async function settingsOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
}

async function isStopped(ctx: QueryCtx, workspaceId: Id<"workspaces">, since: number) {
  const row = await settingsOf(ctx, workspaceId);
  return !!row?.rolesStoppedAt && row.rolesStoppedAt >= since;
}

// A pass's workers are named `<its job>:<n>` (runRoles). What one saves after that job was cancelled from Activity is
// dropped: the step it was on is paid, not kept (cancel.ts).
const refuseCancelledWorker = (ctx: QueryCtx, worker: string) => refuseCancelled(ctx, ctx.db.normalizeId("jobs", worker.split(":")[0]));

type Row = Omit<Doc<"roleRanks">, "_id" | "_creationTime">;
const ROW_KEYS = ["directionId", "best", "companyRating", "state", "meetsPreferences", "hasUnknowns", "level", "score", "rating", "payMin", "setup", "seniority", "employmentType", "yearsAsked", "travel", "clearance", "visa", "places", "countries", "postedAt", "newest", "at"] as const;
const sameRow = (a: Row, b: Row) => ROW_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// One choice for every reader, including drafts. Rank viable work before non-matches; never let
// points rescue a conflict. A preference changes the group, not the paid score.
const priority = (d: Decision) => d.conflicts.length ? 2 : d.preferences.length ? 1 : 0;
type Choice<L extends LimitLike> = { directionId: Id<"items">; name: string; decision: Decision; results: LimitResult<L>[] };
type Judged<L extends LimitLike> = Choice<L> & { at: number; stale: boolean; level: Level; score: number | null; reason: string | null };
export const companyFacts = (c?: Doc<"companies"> | null): CompanyFacts | undefined =>
  c ? { name: c.name, ...(c.details?.industry ? { industry: c.details.industry } : {}), ...(c.details?.size ? { size: c.details.size } : {}) } : undefined;

export type SavedLimit = LimitLike & { id?: Id<"items">; label?: string };
type Choices = {
  approved: Map<string, number>;
  saved: SavedLimit[];
  byCompany: boolean;
  inspect(p: Doc<"postings">, company?: string | CompanyFacts): {
    facts: JobFacts; values: Details; details: SourcedDetails;
    assess<L extends LimitLike>(limits: L[], directionId?: Id<"items">): {
      judged: Judged<L>[]; out: (Choice<L> & { at: number })[]; best?: Judged<L>; unscored: Choice<L>[]; other?: Choice<L>;
    };
  };
};
export async function roleChoices(ctx: QueryCtx, workspaceId: Id<"workspaces">, preview?: LimitLike[]): Promise<Choices> {
  const directions = await itemsOf(ctx, workspaceId, "direction", "approved");
  const approved = new Map(directions.map((d) => [String(d._id), d.data.changedAt ?? d.at]));
  const saved: SavedLimit[] = preview ?? (await activeLimits(ctx, workspaceId)).map((l) => ({ ...l.data, id: l._id, label: l.data.label }));
  const hasList = (x: unknown) => Array.isArray(x) && x.length > 0;
  const byEmployer = saved.some((l) => l.kind === "companies" && hasList(l.rule?.exclude));
  const byCompany = byEmployer || saved.some((l) => l.kind === "companies" && (hasList(l.rule?.industriesWant) || hasList(l.rule?.industriesAvoid) || hasList(l.rule?.sizes)));
  const works = byEmployer ? await currentEmployers(ctx, workspaceId) : null;
  function inspect(p: Doc<"postings">, company?: string | CompanyFacts) {
    const employer = typeof company === "string" ? company : company?.name;
    const job = jobFacts(p, company, !!(works && employer && works.has(normName(employer))));
    function assess<L extends LimitLike>(limits: L[], directionId?: Id<"items">) {
      const judged: Judged<L>[] = [];
      const out: (Choice<L> & { at: number })[] = [];
      const unscored: Choice<L>[] = [];
      for (const d of directions) {
        if (directionId && d._id !== directionId) continue;
        const s = standing(p, d._id);
        const { decision, results } = judgeJob(limits, { ...job.facts, direction: d.data.name });
        const choice = { directionId: d._id, name: d.data.name, decision, results };
        if (s.level) {
          const at = s.at ?? p.firstSeen;
          judged.push({ ...choice, at, stale: at < approved.get(d._id)!, level: s.level, score: s.score, reason: s.reason });
        } else {
          if (s.sortedOut) out.push({ ...choice, at: s.at! });
          unscored.push(choice);
        }
      }
      // Rank viable fits first, then fits with firm conflicts (so a non-fit never hides a conflicting fit), then non-fits.
      const tier = (x: typeof judged[number]) => (x.level === "none" ? 2 : x.decision.conflicts.length ? 1 : 0);
      judged.sort((a, b) => tier(a) - tier(b) ||
        priority(a.decision) - priority(b.decision) || (b.score ?? -1) - (a.score ?? -1) || LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
      unscored.sort((a, b) => priority(a.decision) - priority(b.decision));
      return { judged, out, best: judged[0], unscored, other: unscored[0] };
    }
    return { ...job, assess };
  }
  return { approved, saved, byCompany, inspect };
}

// Resolve live rules even while a background refresh is rebuilding the index. Only the chosen
// direction's professional assessment and reasons cross the boundary, not raw limits.
export async function roleDecisions(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const { saved, inspect } = await roleChoices(ctx, workspaceId);
  return (p: Doc<"postings">, c: Doc<"companies">, directionId?: Id<"items">) => {
    if (p.workspaceId !== workspaceId || c.workspaceId !== workspaceId || p.companyId !== c._id) return null;
    const { best } = inspect(p, companyFacts(c)).assess(saved, directionId);
    if (!best) return null;
    const { level, score, reason, stale, decision } = best;
    return { directionId: best.directionId, level, score, reason, stale, decision };
  };
}


// The role index is disposable: rebuild entirely from the posting, keeping paid assessments intact.
async function syncRanks(ctx: MutationCtx, p: Doc<"postings">, rated: Rated | null, choices: Choices, company?: CompanyFacts) {
  const want = new Map<string, Row>();
  if (rated && (p.fit?.length || p.sort || p.fitAt !== undefined)) {
    const { values: d, facts, assess } = choices.inspect(p, company);
    const places = facts.places?.map((x) => x.place);
    const countries = [...new Set(facts.places?.flatMap((x) => x.countries ?? []))];
    const base: Row = {
      workspaceId: p.workspaceId, postingId: p._id, companyId: p.companyId, companyRating: rated, state: "judged",
      rating: p.rating?.value, payMin: yearlyUsd(d.pay), payMax: yearlyUsd(d.pay, "top"), setup: d.setup, seniority: d.seniority, employmentType: d.employmentType, yearsAsked: d.yearsAsked,
      travel: d.travel, clearance: d.clearance, visa: d.visa, places: places?.length ? places.join("|").toLowerCase() : undefined, countries: countries.length ? countries : undefined,
      postedAt: p.postedAt, newest: p.postedAt ?? p.firstSeen, at: 0,
    };
    const { judged, out, best } = assess(choices.saved);
    let at = Infinity;
    for (const s of judged) {
      const { decision } = s;
      want.set(s.directionId, {
        ...base, directionId: s.directionId, state: decision.conflicts.length ? "against" : "judged", meetsPreferences: !decision.preferences.length,
        hasUnknowns: !!decision.unknowns.length, level: s.level, score: s.score ?? undefined, at: s.at,
      });
      at = Math.min(at, s.at);
    }
    for (const s of out) {
      want.set(s.directionId, { ...base, directionId: s.directionId, state: "sortedOut", at: s.at });
      at = Math.min(at, s.at);
    }
    if (best) want.set("", { ...want.get(best.directionId)!, directionId: undefined, best: best.directionId, at });
    else if (out.length) want.set("", { ...base, state: "sortedOut", at });
  }
  await replaceRanks(ctx, p, want);
}

// Closing a role has no target rows and needs neither company ratings nor the workspace's rules.
async function replaceRanks(ctx: MutationCtx, p: Doc<"postings">, want: Map<string, Row>) {
  // The reports' counts move with the rows (tallies.ts; a row's `tallied` says it's in them): a direction's row in its
  // count of listed roles by level (or sorted out, or against a limit), the all-directions row's becoming a strong fit.
  const counts = new Map<string, number>();
  const count = (r: Row, n: number) => {
    const k = `${r.directionId}|${r.state === "judged" ? r.level : r.state}`;
    counts.set(k, (counts.get(k) ?? 0) + n);
  };
  const strong = (r: Row) => r.state === "judged" && r.level === "strong";
  let newlyStrong = false;
  // A row as saved: a direction's row is counted; the all-directions row keeps whether it was counted while it stays
  // strong, and is counted when it becomes strong.
  const saved = (w: Row, old?: Row): Row => {
    if (w.directionId) return { ...w, tallied: true };
    if (!strong(w)) return { ...w, tallied: undefined };
    if (old && strong(old)) return { ...w, tallied: old.tallied };
    newlyStrong = true;
    return { ...w, tallied: true };
  };
  for (const row of await ctx.db.query("roleRanks").withIndex("by_posting", (q) => q.eq("postingId", p._id)).collect()) {
    const key = row.directionId ?? "";
    const w = want.get(key);
    want.delete(key);
    if (w && sameRow(row, w) && (!row.directionId || row.tallied)) continue;
    if (row.directionId && row.tallied) count(row, -1);
    if (!w) {
      await ctx.db.delete(row._id);
      continue;
    }
    const next = saved(w, row);
    await ctx.db.replace(row._id, next);
    if (next.directionId) count(next, 1);
  }
  for (const w of want.values()) {
    const next = saved(w);
    await ctx.db.insert("roleRanks", next);
    if (next.directionId) count(next, 1);
  }
  for (const [k, n] of counts) await tally(ctx, p.workspaceId, "roles", STANDING, n, k);
  if (newlyStrong) await tally(ctx, p.workspaceId, "strongRoles", dayOf(Date.now()), 1);
}

// Read rules once per page. An unjudged role can wait for a limit to change without losing its
// sort or posting. A paid assessment is always indexed, even when it belongs under conflicts.
export async function ranker(ctx: MutationCtx, workspaceId: Id<"workspaces">, watchedRatings?: Map<string, Rated>) {
  const choices = await roleChoices(ctx, workspaceId);
  const { approved, saved, inspect, byCompany } = choices;
  const known = new Map<string, { facts?: CompanyFacts; rating: Rated | null }>();
  async function companyOf(id: Id<"companies">) {
    if (watchedRatings && !byCompany) return { facts: undefined, rating: watchedRatings.get(id) ?? null };
    const had = known.get(id);
    if (had) return had;
    const c = await ctx.db.get(id);
    const company = { facts: companyFacts(c), rating: c && c.workspaceId === workspaceId ? watched(c) : null };
    known.set(id, company);
    return company;
  }
  const hasFirm = saved.some((l) => l.firm === true);
  const hasCountries = saved.some((l) => l.kind === "location" && !l.when && Array.isArray(l.rule?.countries) && l.rule.countries.length > 0);
  return {
    approved,
    async step(p: Doc<"postings">) {
      const step = stepFor(p, approved);
      if (!step || (!hasFirm && !hasCountries)) return step;
      const { facts, assess } = inspect(p, byCompany ? (await companyOf(p.companyId)).facts : undefined);
      const { judged, unscored } = assess(saved);
      const byId = new Map([...judged, ...unscored].map((c) => [String(c.directionId), c]));
      // Check only directions still awaiting this step (including directions marked for rerank/rejudge while keeping
      // their earlier verdicts visible). Keep sorted candidates intact so a later pass can pick them up if limits change.
      const pending =
        step === "judge"
          ? needsJudge(p, approved)
          : p.rerank?.length
            ? p.rerank.filter((d) => approved.has(d))
            : [...approved.keys()];
      if (!pending.length) return step;
      return pending.some((d) => {
        const c = byId.get(String(d));
        return c && !c.decision.conflicts.length && inWorkCountries(saved, { ...facts, direction: c.name });
      })
        ? step
        : undefined;
    },
    async sync(p: Doc<"postings">) {
      const company = p.closedAt === undefined ? await companyOf(p.companyId) : null;
      await syncRanks(ctx, p, company?.rating ?? null, choices, company?.facts);
    },
  };
}

// Every watched company of a workspace with its rating.
async function watchedRatings(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const out = new Map<string, Rated>();
  for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()) {
    const r = watched(c);
    if (r) out.set(c._id, r);
  }
  return out;
}

// Directions this role was sorted to that still need judging (never judged yet, or waiting to replace an earlier verdict).
function needsJudge(p: Doc<"postings">, approved: Map<string, number>): Id<"items">[] {
  return (p.sort?.directionIds ?? []).filter((d) => approved.has(d) && (!p.fit?.some((f) => f.directionId === d) || p.rejudge?.includes(d)));
}

// A role's next step: its description, then the sort (the first time, against every approved direction; after
// rankAgain, against the directions asked for), then judging for the directions it was sorted to that need a verdict.
// Roles judged before sorting existed have a verdict and no sort; they're done until ranked again.
function stepFor(p: Doc<"postings">, approved: Map<string, number>): Step | undefined {
  if (!p.descriptionAt) return "text";
  if (approved.size && ((!p.sort && p.fitAt === undefined) || p.rerank?.some((d) => approved.has(d)))) return "sort";
  if (needsJudge(p, approved).length) return "judge";
  return undefined;
}

// Companies whose board a pass reads, those someone asked to check first, then Targets: every one they asked to check
// (a company that isn't watched only then, once), and with `boards`, every watched one not read since the pass started.
async function boardsToRead(ctx: QueryCtx, workspaceId: Id<"workspaces">, since: number, boards: boolean, only?: Id<"companies">[]) {
  const settings = await settingsOf(ctx, workspaceId);
  const useApollo = !!settings?.apolloJobs;
  const companies = (await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).filter(
    (c) => (watched(c) || (c.rolesCheckAt && readable(c))) && (!only || only.includes(c._id)),
  );
  // A company found only through Apollo's postings is read again only while they have that turned on.
  const left = companies
    .filter((c) => c.details?.board && (c.details.board.provider !== "apollo" || useApollo))
    .filter((c) => c.rolesCheckAt || (boards && Math.max(c.roles?.at ?? 0, c.roles?.failedAt ?? 0) < since))
    .sort((a, b) => (b.rolesCheckAt ?? 0) - (a.rolesCheckAt ?? 0) || Number(a.rating?.value !== "excited") - Number(b.rating?.value !== "excited"));
  return { left, useApollo };
}

export const todo = internalQuery({
  args: { workspaceId: v.id("workspaces"), since: v.number(), boards: v.boolean(), only: onlyCompanies },
  handler: async (ctx, { workspaceId, since, boards, only }) => {
    const { left, useApollo } = await boardsToRead(ctx, workspaceId, since, boards, only);
    return {
      batch: left.slice(0, BATCH).map((c) => ({ id: c._id, board: c.details!.board! })),
      remaining: left.length,
      titles: interleave((await directionsFor(ctx, workspaceId)).map((d) => d.titles)),
      useApollo,
    };
  },
});

// Put every open role in their area in the queue for its next step, and take out roles no longer open, watched or in
// their area (with `only`, every role outside those companies: a later pass queues them again from where they stand).
// Roles that failed three times this pass stay out until the next one. Every role's rows on the Roles page are brought
// in step on the way. A page of the workspace's roles at a time, so a workspace with tens of thousands of roles stays
// within what one write may read.
export const plan = internalMutation({
  args: { workspaceId: v.id("workspaces"), since: v.number(), only: onlyCompanies, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { workspaceId, since, only, cursor }) => {
    const ratings = await watchedRatings(ctx, workspaceId);
    const companies = new Set([...ratings.keys()].filter((c) => !only || only.includes(c as Id<"companies">)));
    const rank = await ranker(ctx, workspaceId, ratings);
    const counts: Record<Step, number> = { text: 0, sort: 0, judge: 0 };
    // A resumed pass may ask for AI work again after the budget changes.
    if (cursor === null) {
      for (const event of await passEvents(ctx, workspaceId, since, "budget").collect()) await ctx.db.delete(event._id);
      const row = await settingsOf(ctx, workspaceId);
      if (row?.rolesProblems?.since === since)
        for (let i = 0; i < Math.min(row.rolesProblems.count, MAX_PROBLEMS); i++)
          await ctx.db.insert("rolePassEvents", { workspaceId, since, kind: "problem", at: row.rolesProblems.at, message: row.rolesProblems.error });
      if (row?.rolesBudget || row?.rolesProblems) await ctx.db.patch(row._id, { rolesBudget: undefined, rolesProblems: undefined });
    }
    const page = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("closedAt", undefined)).paginate({ cursor, numItems: SYNC_PAGE });
    for (const p of page.page) {
      const inScope = companies.has(p.companyId);
      const setAside = p.failed && p.failed.count >= MAX_FAILURES && p.failed.at >= since;
      const step = inScope && !setAside ? await rank.step(p) : undefined;
      if (step) counts[step]++;
      // A role gets its spot (schema.ts) the first time it's queued, and keeps it.
      const spot = step && p.spot === undefined ? Math.random() : p.spot;
      if (p.queue !== step) await ctx.db.patch(p._id, { queue: step, claimedAt: undefined, claimedBy: undefined, spot });
      else if (spot !== p.spot) await ctx.db.patch(p._id, { spot });
      await rank.sync(p);
    }
    return { ...counts, isDone: page.isDone, cursor: page.continueCursor };
  },
});

// Upgrade cleanup reads only queued closed roles, not the history of every closed posting. New closures clear queues.
export const clearClosedQueues = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    let done = true;
    for (const step of STEPS) {
      const rows = await ctx.db.query("postings").withIndex("by_closed_queue", (q) => q.eq("workspaceId", workspaceId).eq("queue", step).gt("closedAt", undefined)).take(SYNC_PAGE);
      if (rows.length === SYNC_PAGE) done = false;
      for (const posting of rows) {
        await ctx.db.patch(posting._id, { queue: undefined, claimedAt: undefined, claimedBy: undefined });
        await replaceRanks(ctx, posting, new Map());
      }
    }
    return done;
  },
});

// Up to n roles of a step that nobody holds: from a random spot in its queue, and the next ones on from there (or back
// from there, at the end), so workers claiming at once read and take different roles instead of all reaching for the
// same first few. Once none is free, claims older than CLAIM_MS.
async function freeIn(ctx: QueryCtx, workspaceId: Id<"workspaces">, step: Step, n: number, now: number) {
  const at = Math.random();
  const free = await ctx.db.query("postings").withIndex("by_queue", (q) => q.eq("workspaceId", workspaceId).eq("queue", step).eq("claimedAt", undefined).gte("spot", at)).take(n);
  if (free.length < n)
    free.push(...(await ctx.db.query("postings").withIndex("by_queue", (q) => q.eq("workspaceId", workspaceId).eq("queue", step).eq("claimedAt", undefined).lt("spot", at)).order("desc").take(n - free.length)));
  return free.length ? free : ctx.db.query("postings").withIndex("by_queue", (q) => q.eq("workspaceId", workspaceId).eq("queue", step).lt("claimedAt", now - CLAIM_MS)).take(n);
}

// A worker takes a few roles nobody holds: descriptions first; sorting once every description is in (so what a
// company repeats is counted across all its roles); then judging. Once the budget refused an AI call in this pass in a
// way waiting on running calls won't change (release's `budget`), only descriptions are handed out. Null: stopped (or
// its job cancelled from Activity), or nothing left it may take. wait: the rest is held by other workers (or waits on
// their descriptions).
export const claim = internalMutation({
  args: { workspaceId: v.id("workspaces"), since: v.number(), worker: v.string(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, since, worker, jobId }): Promise<{ step: Step; ids: Id<"postings">[] } | { wait: true } | null> => {
    if (await isStopped(ctx, workspaceId, since)) return null;
    if (jobId && (await ctx.db.get(jobId))?.status === "cancelled") return null;
    const refused = !!(await passEvents(ctx, workspaceId, since, "budget").first());
    const now = Date.now();
    let textLeft = false;
    for (const [step, n] of [["text", TEXT_BATCH], ["sort", SORT_BATCH], ["judge", JUDGE_BATCH]] as const) {
      // Whether descriptions are still out is read only once none is free, so a claim of descriptions doesn't also read
      // the front of their queue, which every other claim changes.
      if (step === "sort") {
        textLeft = !!(await inQueue(ctx, workspaceId, "text").first());
        if (textLeft) continue;
      }
      if (step !== "text" && refused) continue;
      const free = await freeIn(ctx, workspaceId, step, n, now);
      if (!free.length) continue;
      for (const p of free) await ctx.db.patch(p._id, { claimedAt: now, claimedBy: worker });
      return { step, ids: free.map((p) => p._id) };
    }
    return textLeft || (!refused && ((await inQueue(ctx, workspaceId, "sort").first()) || (await inQueue(ctx, workspaceId, "judge").first()))) ? { wait: true } : null;
  },
});

// A worker couldn't finish its roles: they're free again. `error`: the roles' own input failed (the model couldn't
// read or answer for them), which counts toward setting them aside. Anything else (our own limits and bugs, OpenRouter
// down, the budget) frees them without counting; a problem that isn't the budget is recorded for the pass, and so is
// a budget refusal that waiting on running calls won't change (`budget`, why it refused, work's refusedBy), which stops
// the pass handing out AI work.
export const release = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    since: v.number(),
    worker: v.string(),
    ids: v.array(v.id("postings")),
    error: v.optional(v.string()),
    problem: v.optional(v.string()),
    budget: v.optional(v.string()),
  },
  handler: async (ctx, { workspaceId, since, worker, ids, error, problem, budget }) => {
    const at = Date.now();
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (!p || p.workspaceId !== workspaceId || p.claimedBy !== worker) continue;
      const count = error ? (p.failed && p.failed.at >= since ? p.failed.count : 0) + 1 : 0;
      await ctx.db.patch(id, {
        claimedAt: undefined,
        claimedBy: undefined,
        ...(error ? { failed: { count, at, error: error.slice(0, 500) }, ...(count >= MAX_FAILURES ? { queue: undefined } : {}) } : {}),
      });
    }
    if (problem) await ctx.db.insert("rolePassEvents", { workspaceId, since, kind: "problem", at, message: problem.slice(0, 500) });
    if (budget) await ctx.db.insert("rolePassEvents", { workspaceId, since, kind: "budget", at, message: budget });
  },
});

// Whether each step has roles left, whether the pass was stopped (or its job cancelled), why the AI budget refused a
// call in it (refused) and whether an AI call is still running then, and problems that weren't about any one role.
// Reads only the first role of each step, however many are queued.
export const progress = internalQuery({
  args: { workspaceId: v.id("workspaces"), since: v.number(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, since, jobId }) => {
    const left: Record<Step, boolean> = { text: false, sort: false, judge: false };
    for (const step of STEPS) left[step] = !!(await inQueue(ctx, workspaceId, step).first());
    const problems = await passEvents(ctx, workspaceId, since, "problem").order("desc").take(MAX_PROBLEMS);
    const refused = (await passEvents(ctx, workspaceId, since, "budget").first())?.message ?? null;
    return {
      ...left,
      stopped: (await isStopped(ctx, workspaceId, since)) || (!!jobId && (await ctx.db.get(jobId))?.status === "cancelled"),
      refused,
      running: refused ? await aiRunning(ctx, workspaceId) : false,
      problems: problems.length ? { count: problems.length, error: problems[0].message } : null,
    };
  },
});

// A page of what a pass did, for its job's result: roles sorted and judged since it started, and roles set aside with why.
export const outcome = internalQuery({
  args: { workspaceId: v.id("workspaces"), since: v.number(), only: onlyCompanies, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { workspaceId, since, only, cursor }) => {
    const page = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("closedAt", undefined)).paginate({ cursor, numItems: PAGE });
    const open = page.page.filter((p) => !only || only.includes(p.companyId));
    const setAside = open.filter((p) => p.failed && p.failed.count >= MAX_FAILURES && p.failed.at >= since);
    return {
      sorted: open.filter((p) => (p.sort?.at ?? 0) >= since).length,
      sortedOut: open.filter((p) => (p.sort?.at ?? 0) >= since && !p.sort!.directionIds.length).length,
      judged: open.filter((p) => (p.fitAt ?? 0) >= since).length,
      setAside: setAside.length,
      error: setAside[0]?.failed?.error ?? null,
      isDone: page.isDone,
      cursor: page.continueCursor,
    };
  },
});

const jobInput = v.object({
  externalId: v.string(), title: v.string(), url: v.string(), applyUrl: v.optional(v.string()), location: v.optional(v.string()), remote: v.boolean(), postedAt: v.optional(v.number()), description: v.optional(v.string()), facts: v.optional(detailsValidator),
});
// A role as the end of a read counts it (finishRead).
const boardJob = v.object({
  title: v.string(), url: v.string(), location: v.optional(v.string()), remote: v.boolean(),
  facts: v.optional(v.object({ setup: detailsValidator.fields.setup, locations: detailsValidator.fields.locations })),
});
// What a read of the board states about a role, over what earlier reads stated (a field a board stops giving stays).
const boardFacts = (had: Details | undefined, facts: Details | undefined) => (facts && Object.keys(facts).length ? { ...had, ...facts } : had);

// One-time preparation for existing workspaces and older imports. The ordinary crawl never scans company history.
export const indexCompany = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), cursor: v.union(v.string(), v.null()), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, cursor, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const company = await ctx.db.get(companyId);
    if (!company || company.workspaceId !== workspaceId || company.postingsIndexed) return { isDone: true, cursor: "" };
    const page = await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId)).paginate({ cursor, numItems: SYNC_PAGE });
    for (const posting of page.page) {
      if (posting.provider === "manual") continue;
      await rememberPosting(ctx, posting);
      if (posting.lastSeen !== undefined) await ctx.db.patch(posting._id, { lastSeen: undefined });
    }
    if (page.isDone) await ctx.db.patch(companyId, { postingsIndexed: true });
    return { isDone: page.isDone, cursor: page.continueCursor };
  },
});

// Save one part of a board read. `touched` carries the roles already saved from this read, so a role listed twice is one row.
export const saveJobs = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), provider: v.union(...BOARD_PROVIDERS.map((p) => v.literal(p))), jobs: v.array(jobInput), touched: v.array(v.id("postings")), at: v.number(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, provider, jobs, touched, at, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) return touched;
    if (!c.postingsIndexed) throw new Error("Prepare the company's posting index before saving its board.");
    const done = new Set<Id<"postings">>(touched);
    // A hand-added link isn't owned by the board. Don't recreate it, rewrite it or close it on a later read.
    const hasManual = await ctx.db.query("postings").withIndex("by_external", (q) =>
      q.eq("workspaceId", workspaceId).eq("companyId", companyId).eq("provider", "manual")).first();
    let sync: ((posting: Doc<"postings">) => Promise<void>) | undefined;
    let renamed = false;
    for (const j of jobs) {
      // Exact board ids win. Otherwise the compact identity index orders open matches before closed ones.
      let p = await ctx.db.query("postings").withIndex("by_external", (q) => q.eq("workspaceId", workspaceId).eq("companyId", companyId).eq("provider", provider).eq("externalId", j.externalId)).first();
      if (!p && hasManual && j.url) {
        const bookmark = await ctx.db.query("postings").withIndex("by_url", (q) => q.eq("workspaceId", workspaceId).eq("companyId", companyId).eq("url", j.url))
          .filter((q) => q.eq(q.field("provider"), "manual")).first();
        if (bookmark) {
          done.add(bookmark._id);
          continue;
        }
      }
      if (!p) {
        const match = await ctx.db.query("postingCrawls").withIndex("by_role", (q) => q.eq("companyId", companyId).eq("roleKey", roleKeyOf(j.title, j.location))).first();
        if (match) p = await ctx.db.get(match.postingId);
      }
      if (p && done.has(p._id)) continue;
      const listed = j.description !== undefined && !p?.descriptionAt;
      const described = listed ? { descriptionAt: at, hasDescription: !!j.description } : {};
      let saved: Doc<"postings">;
      if (p) {
        const retitled = p.title !== j.title;
        const moved = p.location !== j.location || p.remote !== j.remote;
        // Don't revive an old location from either the board or an earlier description.
        const previous = retitled ? undefined : moved ? withoutLocation(p.boardDetails) : p.boardDetails;
        const patch = {
          provider, externalId: j.externalId, url: j.url, applyUrl: j.applyUrl, title: j.title, location: j.location, remote: j.remote,
          closedAt: undefined, postedAt: p.postedAt ?? j.postedAt, ...described, boardDetails: boardFacts(previous, j.facts),
          ...(retitled ? { fit: undefined, fitAt: undefined, sort: undefined, rerank: undefined, rejudge: undefined, details: undefined, brief: undefined } : moved ? { details: withoutLocation(p.details) } : {}),
        };
        saved = { ...p, ...patch };
        const changed = Object.entries(patch).some(([key, value]) => JSON.stringify(p[key as keyof typeof p]) !== JSON.stringify(value));
        if (changed) {
          await ctx.db.patch(p._id, patch);
          sync ??= (await ranker(ctx, workspaceId)).sync;
          await sync(saved);
        }
        renamed ||= retitled;
      } else {
        const id = await ctx.db.insert("postings", {
          workspaceId, companyId, provider, externalId: j.externalId, url: j.url, ...(j.applyUrl ? { applyUrl: j.applyUrl } : {}),
          title: j.title, location: j.location, remote: j.remote, postedAt: j.postedAt, firstSeen: at, ...described,
          ...(j.facts && Object.keys(j.facts).length ? { boardDetails: j.facts } : {}),
        });
        saved = (await ctx.db.get(id))!;
      }
      await rememberPosting(ctx, saved, at);
      if (listed && j.description) await ctx.db.insert("postingTexts", { workspaceId, postingId: saved._id, text: j.description });
      done.add(saved._id);
    }
    if (renamed) await syncSoon(ctx, workspaceId);
    return [...done];
  },
});

function withoutLocation<T extends Details>(details?: T) {
  if (!details || (!details.setup && !details.locations)) return details;
  const rest = { ...details };
  delete rest.setup;
  delete rest.locations;
  return rest;
}

// A complete board read closes open roles not seen during it. Freshness lives outside the content documents.
export const closeUnseen = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), at: v.number(), cursor: v.union(v.string(), v.null()), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, at, cursor, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) return { isDone: true, cursor: "" };
    if (!c.postingsIndexed) throw new Error("Prepare the company's posting index before closing its board.");
    const page = await ctx.db.query("postingCrawls")
      .withIndex("by_company_seen", (q) => q.eq("companyId", companyId).eq("closedAt", undefined).lt("lastSeen", at))
      .paginate({ cursor, numItems: SYNC_PAGE });
    for (const seen of page.page) {
      const p = await ctx.db.get(seen.postingId);
      if (p && p.workspaceId === workspaceId && p.companyId === companyId && p.closedAt === undefined) await closePosting(ctx, p, at);
    }
    return { isDone: page.isDone, cursor: page.continueCursor };
  },
});
async function closePosting(ctx: MutationCtx, p: Doc<"postings">, at: number) {
  const closed = { ...p, closedAt: at, queue: undefined, claimedAt: undefined, claimedBy: undefined };
  await ctx.db.patch(p._id, { closedAt: at, queue: undefined, claimedAt: undefined, claimedBy: undefined });
  await rememberPosting(ctx, closed);
  await replaceRanks(ctx, closed, new Map());
}

// A company's open career-site roles seen longest ago: their ids, their id on the site and link. A career site is read
// in part (pages naming target titles), so each read checks these again at their own pages (careerSite `known`), closes
// the ones it finds gone, and sees the rest again, so the next read checks others.
const SITE_RECHECK = 15;
export const openOnSite = internalQuery({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies") },
  handler: async (ctx, { workspaceId, companyId }) => {
    const out: { id: Id<"postings">; externalId: string; url: string }[] = [];
    for await (const seen of ctx.db.query("postingCrawls").withIndex("by_company_seen", (q) => q.eq("companyId", companyId).eq("closedAt", undefined))) {
      const p = await ctx.db.get(seen.postingId);
      if (p && p.workspaceId === workspaceId && p.provider === "careersite" && p.closedAt === undefined) out.push({ id: p._id, externalId: p.externalId, url: p.url });
      if (out.length >= SITE_RECHECK) break;
    }
    return out;
  },
});
// Closes career-site roles whose own pages no longer state them.
export const closeGone = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), postingIds: v.array(v.id("postings")), at: v.number(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, postingIds, at, jobId }) => {
    await refuseCancelled(ctx, jobId);
    for (const id of postingIds) {
      const p = await ctx.db.get(id);
      if (p && p.workspaceId === workspaceId && p.companyId === companyId && p.provider === "careersite" && p.closedAt === undefined) await closePosting(ctx, p, at);
    }
  },
});

// The end of a board read (a partial one, searched by title or with more roles than were read, closes nothing): the
// company's open-role counts and matching roles follow the roles the read found, for free (enrich.freshenJobs), which
// marks its fit to judge again when its matching roles changed. `read`: the roles it saved, a role listed twice once.
export const finishRead = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), jobs: v.array(boardJob), complete: v.boolean(), read: v.number(), total: v.optional(v.number()), searched: v.optional(v.boolean()), at: v.number(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, jobs, complete, read, total, searched, at, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) return;
    await freshenJobs(ctx, c, jobs, { complete, read, ...(total !== undefined ? { total } : {}), at });
    // A request to check again made while this read ran still stands.
    await ctx.db.patch(companyId, { roles: { at, read, ...(total !== undefined ? { total } : {}), ...(searched ? { searched } : {}) }, ...((c.rolesCheckAt ?? 0) > at ? {} : { rolesCheckAt: undefined }) });
  },
});

// The board couldn't be read. Nothing is closed; the last good read stands.
export const failRead = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), at: v.number(), jobId: v.optional(v.id("jobs")) },
  handler: async (ctx, { workspaceId, companyId, at, jobId }) => {
    await refuseCancelled(ctx, jobId);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) return;
    await ctx.db.patch(companyId, { roles: { ...(c.roles ?? { read: 0 }), failedAt: at }, ...((c.rolesCheckAt ?? 0) > at ? {} : { rolesCheckAt: undefined }) });
  },
});

// Where to fetch each claimed role's description.
export const textInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, ids }) => {
    const out = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (!p || p.workspaceId !== workspaceId) continue;
      const c = await ctx.db.get(p.companyId);
      out.push({ id, externalId: p.externalId, url: p.url, board: c?.details?.board?.provider === p.provider ? c.details.board : null });
    }
    return out;
  },
});

// Descriptions looked up: text "" means the board had none (or couldn't be read), and the role is marked as without one.
// Only the worker holding a role saves it.
export const saveTexts = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    worker: v.string(),
    texts: v.array(v.object({ id: v.id("postings"), text: v.string(), postedAt: v.optional(v.number()), facts: v.optional(detailsValidator) })),
    at: v.number(),
  },
  handler: async (ctx, { workspaceId, worker, texts, at }) => {
    await refuseCancelledWorker(ctx, worker);
    const rank = await ranker(ctx, workspaceId);
    for (const { id, text, postedAt, facts } of texts) {
      const p = await ctx.db.get(id);
      if (!p || p.workspaceId !== workspaceId || p.claimedBy !== worker) continue;
      const row = await textOf(ctx, id);
      if (row && text) await ctx.db.patch(row._id, { text, clean: undefined });
      else if (text) await ctx.db.insert("postingTexts", { workspaceId, postingId: id, text });
      const patch = { descriptionAt: at, hasDescription: !!text || !!row, boardDetails: boardFacts(p.boardDetails, facts), ...(postedAt && !p.postedAt ? { postedAt } : {}) };
      await ctx.db.patch(id, { ...patch, queue: await rank.step({ ...p, ...patch }), claimedAt: undefined, claimedBy: undefined, failed: undefined });
      // A posted date or details found with the description show on the Roles page.
      if (patch.postedAt || facts) await rank.sync({ ...p, ...patch });
    }
  },
});

// What the sort reads for each claimed role. text: its description without what the company repeats; null when that
// hasn't been worked out yet; "" when it has no description.
export const sortInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, ids }) => {
    const directions = await directionsFor(ctx, workspaceId);
    const times = await directionTimes(ctx, workspaceId);
    const names = new Map<string, string>();
    const postings = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (!p || p.workspaceId !== workspaceId) continue;
      if (!names.has(p.companyId)) names.set(p.companyId, (await ctx.db.get(p.companyId))?.name ?? "");
      const row = p.hasDescription ? await textOf(ctx, id) : null;
      const against = (p.rerank?.length ? p.rerank : directions.map((d) => d.id)).filter((d) => times.has(d));
      postings.push({ id, companyId: p.companyId, title: p.title, company: names.get(p.companyId)!, text: row ? (row.clean ?? null) : "", against });
    }
    return {
      directions: directions.map((d) => ({ id: d.id, name: d.name, ...(d.positioning ? { positioning: d.positioning } : {}), titles: d.titles, changedAt: times.get(d.id)! })),
      postings,
    };
  },
});

// One page of the descriptions of a company's open roles, to find what the company repeats. A large company's
// descriptions (thousands, up to 8,000 characters each) are far more than one function may read at once.
export const companyTexts = internalQuery({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { workspaceId, companyId, cursor }) => {
    const page = await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId).eq("closedAt", undefined)).paginate({ cursor, numItems: TEXT_PAGE });
    const texts = [];
    for (const p of page.page) {
      if (p.workspaceId !== workspaceId || !p.hasDescription || p.provider === "manual") continue;
      const row = await textOf(ctx, p._id);
      if (row) texts.push({ textId: row._id, title: p.title, text: row.text });
    }
    return { texts, isDone: page.isDone, cursor: page.continueCursor };
  },
});

// One worker at a time works out what a company repeats: the others wait rather than all reading the same thousands of
// descriptions. A hold older than a claim is free again. False: another worker holds it.
export const holdCompany = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.id("companies"), worker: v.string(), done: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, companyId, worker, done }) => {
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) return false;
    const now = Date.now();
    const held = c.textsCleaning && c.textsCleaning.by !== worker && c.textsCleaning.at > now - CLAIM_MS;
    if (done) {
      if (c.textsCleaning?.by === worker) await ctx.db.patch(companyId, { textsCleaning: undefined });
      return true;
    }
    if (held) return false;
    await ctx.db.patch(companyId, { textsCleaning: { by: worker, at: now } });
    return true;
  },
});

export const saveClean = internalMutation({
  args: { workspaceId: v.id("workspaces"), texts: v.array(v.object({ id: v.id("postingTexts"), clean: v.string() })) },
  handler: async (ctx, { workspaceId, texts }) => {
    for (const { id, clean } of texts) {
      const row = await ctx.db.get(id);
      if (row && row.workspaceId === workspaceId && row.clean !== clean) await ctx.db.patch(id, { clean });
    }
  },
});

// The sort's answer: the directions each role could plausibly be, out of those it was sorted against. A role sorted
// again for some directions (rankAgain) keeps its sort for the others.
export const saveSort = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    worker: v.string(),
    method: sortMethod,
    directions: v.array(v.object({ id: v.id("items"), changedAt: v.number() })),
    results: v.array(v.object({ id: v.id("postings"), against: v.array(v.id("items")), directionIds: v.array(v.id("items")) })),
  },
  handler: async (ctx, { workspaceId, worker, method, directions, results }) => {
    await refuseCancelledWorker(ctx, worker);
    const rank = await ranker(ctx, workspaceId);
    const { approved } = rank;
    const changed = new Map(directions.map((d) => [String(d.id), d.changedAt]));
    const at = Date.now();
    for (const r of results) {
      const p = await ctx.db.get(r.id);
      if (!p || p.workspaceId !== workspaceId || p.claimedBy !== worker) continue;
      // Sorted against the directions approved when it started: none for a direction merged away (or set aside) since.
      const against = r.against.filter((d) => approved.has(d));
      const sorted = new Set<string>(against);
      const passed = new Set<string>(r.directionIds.filter((d) => sorted.has(d)));
      const sort = {
        directionIds: [...(p.sort?.directionIds ?? []).filter((d) => !sorted.has(d)), ...r.directionIds.filter((d) => sorted.has(d))],
        against: [...(p.sort?.against ?? []).filter((a) => !sorted.has(a.directionId)), ...against.map((d) => ({ directionId: d, directionAt: changed.get(d) ?? at }))],
        method,
        at,
      };
      const rerank = p.rerank?.filter((d) => !sorted.has(d));
      // Judged before sorting existed: preserve earlier "none" verdicts for untouched directions once a sort is saved.
      const legacy =
        !p.sort && p.fitAt !== undefined
          ? [...approved.keys()]
              .filter((d) => !sorted.has(d) && !rerank?.some((x) => x === d) && !p.fit?.some((f) => f.directionId === d))
              .map((d) => ({ directionId: d as Id<"items">, level: "none" as const, method: "model" as const, directionAt: p.fitAt }))
          : [];
      // Directions sorted out lose their stale verdict now; directions that passed keep their existing verdict visible
      // and are marked in `rejudge` so judging replaces it once the new verdict lands.
      const keptFit = (p.fit ?? [])
        .filter((f) => !sorted.has(f.directionId) || passed.has(f.directionId))
        .map((f) => (!p.sort && p.fitAt !== undefined ? { ...f, directionAt: f.directionAt ?? p.fitAt } : f));
      const fit = p.fit !== undefined || legacy.length ? [...keptFit, ...legacy] : undefined;
      const toRejudge = [...(p.rejudge ?? []).filter((d) => approved.has(d) && !sorted.has(d)), ...[...passed].filter((d) => keptFit.some((f) => f.directionId === d)).map((d) => d as Id<"items">)];
      const rejudge = toRejudge.length ? [...new Set(toRejudge)] : undefined;
      const next = { ...p, fit, sort, rerank: rerank?.length ? rerank : undefined, rejudge };
      await ctx.db.patch(r.id, { fit, sort, rerank: next.rerank, rejudge, queue: await rank.step(next), claimedAt: undefined, claimedBy: undefined, failed: undefined });
      await rank.sync(next);
    }
  },
});

// Their approved roles, compactly, for the brief's "for you" and the stretch: approved roles with their skills,
// approved projects with their stack, nothing awaiting review or rejected (the details live in their stories); and
// their years of work, from those roles' dates (a project adds no years).
async function recordSummary(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const { roles, projects } = await approvedRecord(ctx, workspaceId);
  const lines: string[] = [];
  for (const r of [...roles].sort((a, b) => (b.start ?? "").localeCompare(a.start ?? ""))) {
    const when = `${r.start ?? "?"} to ${r.end ?? "now"}`;
    if (r.break) lines.push(`Career break (${when})${r.reason ? `: ${r.reason}` : ""}`);
    else lines.push(`${r.employer ?? "?"} · ${resumeTitle(r)?.text ?? "untitled"} (${when})${r.location ? `, ${r.location}` : ""}`);
    const skills = [...(r.skills ?? []), ...(r.tools ?? [])];
    if (skills.length) lines.push(`  Skills: ${skills.join(", ")}`);
  }
  if (projects.length) lines.push("Projects (their own repositories):");
  for (const p of projects) {
    const role = p.roleKey ? roles.find((r) => r.roleKey === p.roleKey) : undefined;
    lines.push(`${p.name} (${p.start ?? "?"} to ${p.end ?? "?"})${role ? `, part of ${role.title ?? "?"} at ${role.employer ?? "?"}` : ""}${p.summary ? `: ${p.summary}` : ""}`);
    if (p.stack?.length) lines.push(`  Stack: ${p.stack.join(", ")}`);
  }
  return { text: lines.join("\n"), years: yearsWorked(roles, Date.now()) };
}

// What every judging call reads before its roles, the same for every call so the model's provider can reuse it: every
// approved direction (and when each last changed), their whole stories and their goals in their
// own words (first in the prompt, in a stable order, as the biggest and least changing part), their approved roles and
// years of work; and the rubric to score by (theirs, unless one is asked for; roleRubric.ts).
async function judgeContext(ctx: QueryCtx, workspaceId: Id<"workspaces">, asked?: Rubric) {
  const directions = await directionsFor(ctx, workspaceId);
  const times = await directionTimes(ctx, workspaceId);
  const record = await recordSummary(ctx, workspaceId);
  return {
    directions,
    times: directions.map((d) => ({ id: d.id, changedAt: times.get(d.id)! })),
    stories: (await backgroundNarratives(ctx, workspaceId)).map((s) => ({ title: s.title, kind: s.kind, body: s.body })),
    // Their goals in their own words, after the stories: as stable, and what the directions and limits come from.
    goals: await goalsInWords(ctx, workspaceId),
    record: record.text,
    years: record.years,
    rubric: asked ?? rubricOf(await settingsOf(ctx, workspaceId)),
  };
}

// One role as judging reads it, for the directions asked: its description without what the company repeats (null
// when it has none), and what its board states.
async function postingInput(ctx: QueryCtx, p: Doc<"postings">, directionIds: Id<"items">[]) {
  const c = await ctx.db.get(p.companyId);
  const row = p.hasDescription ? await textOf(ctx, p._id) : null;
  return {
    id: p._id,
    title: p.title,
    company: c?.name ?? "",
    ...(c?.details?.summary ? { companySummary: c.details.summary } : {}),
    ...(p.location ? { location: p.location } : {}),
    remote: p.remote,
    ...(p.boardDetails && Object.keys(p.boardDetails).length ? { board: p.boardDetails } : {}),
    description: row ? (row.clean ?? row.text) : null,
    directionIds,
  };
}
// What one judging call reads (judgeContext, then its roles from postingInput).
// turnedDown: roles they said Not for me to, with why, when they learn from their ratings (only role fit reads them; a
// rubric comparison is scored against their ratings, so it doesn't).
type JudgeInput = { rubric: Rubric; stories: { title: string; kind: string; body: string }[]; goals: string | null; record: string; years: number; directions: unknown[]; turnedDown?: unknown[]; postings: { id: Id<"postings">; directionIds: Id<"items">[]; description?: string | null }[] };

// Roles they turned down with a reason, latest first: preferences for ranking, never limits.
const TURNED_DOWN_MAX = 30;
async function turnedDownRoles(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  if (!learns(await settingsOf(ctx, workspaceId))) return [];
  const rows = await ctx.db.query("postings").withIndex("by_rating", (q) => q.eq("workspaceId", workspaceId).eq("rating.value", "no")).collect();
  const out = [];
  for (const p of rows.filter((r) => r.rating?.reason).sort((a, b) => b.rating!.at - a.rating!.at).slice(0, TURNED_DOWN_MAX))
    out.push({ title: p.title, company: (await ctx.db.get(p.companyId))?.name ?? "", why: p.rating!.reason! });
  return out;
}

// What judging reads for each claimed role (postingInput), for only the directions the sort passed it to that it has
// no verdict for, after what every call reads (judgeContext).
export const judgeInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, ids }) => {
    const context = await judgeContext(ctx, workspaceId);
    const approved = new Map(context.times.map((d) => [String(d.id), d.changedAt]));
    const postings = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (p?.workspaceId === workspaceId) postings.push(await postingInput(ctx, p, needsJudge(p, approved)));
    }
    return { ...context, turnedDown: await turnedDownRoles(ctx, workspaceId), postings };
  },
});

// Judging input for some postings against every approved direction, whatever the sort said: the answer key the sort
// backtest (sortFaceoff:faceoff) scores sorts against. Reads only.
export const truthInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, ids }) => {
    const context = await judgeContext(ctx, workspaceId);
    const all = context.directions.map((d) => d.id);
    const postings = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      if (p?.workspaceId === workspaceId) postings.push(await postingInput(ctx, p, all));
    }
    return { ...context, turnedDown: await turnedDownRoles(ctx, workspaceId), postings };
  },
});

// What judging found for each role: verdicts for the directions it was judged against (those the reply named, and
// "none" for the rest), each with the rubric it was scored by and, under v2, the role's stretch; what its description
// says (details) and its brief.
export const saveFit = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    worker: v.string(),
    rubric,
    directions: v.array(v.object({ id: v.id("items"), changedAt: v.number() })),
    results: v.array(
      v.object({
        id: v.id("postings"),
        judged: v.array(v.id("items")),
        fit: v.array(v.object({ directionId: v.id("items"), level, score: v.optional(v.number()), reason: v.string() })),
        stretch: v.array(v.string()),
        details: v.optional(detailsValidator),
        brief: v.optional(v.object({ job: v.string(), forYou: v.string() })),
      }),
    ),
  },
  handler: async (ctx, { workspaceId, worker, rubric: judgedBy, directions, results }) => {
    await refuseCancelledWorker(ctx, worker);
    const rank = await ranker(ctx, workspaceId);
    const { approved } = rank;
    const changed = new Map(directions.map((d) => [String(d.id), d.changedAt]));
    const at = Date.now();
    for (const { id, judged: asked, fit, stretch, details, brief } of results) {
      const p = await ctx.db.get(id);
      if (!p || p.workspaceId !== workspaceId || p.claimedBy !== worker) continue;
      // Judged for the directions approved when it started: no verdict for a direction merged away (or set aside) since.
      const judged = asked.filter((d) => approved.has(d));
      const verdicts = judged.map((d) => {
        const f = fit.find((x) => x.directionId === d);
        return {
          directionId: d, level: f?.level ?? ("none" as const), ...(f ? { reason: f.reason } : {}), ...(f?.score !== undefined ? { score: f.score } : {}), method: "model" as const,
          ...(p.sort ? { sortedBy: p.sort.method } : {}), directionAt: changed.get(d) ?? at, rubric: judgedBy, ...(f && stretch.length ? { stretch } : {}),
        };
      });
      const rejudge = p.rejudge?.filter((d) => !judged.includes(d));
      const next = {
        ...p,
        fit: [...(p.fit ?? []).filter((f) => !judged.includes(f.directionId)), ...verdicts],
        rejudge: rejudge?.length ? rejudge : undefined,
        ...(judged.length ? { fitAt: at } : {}),
        ...(details ? { details: { ...details, at } } : {}),
        ...(brief ? { brief: { ...brief, at } } : {}),
      };
      await ctx.db.patch(id, { fit: next.fit, fitAt: next.fitAt, rejudge: next.rejudge, details: next.details, brief: next.brief, queue: await rank.step(next), claimedAt: undefined, claimedBy: undefined, failed: undefined });
      await rank.sync(next);
    }
  },
});

// What judging asks the model under each rubric (roleRubric.ts): v1 as first written; v2 also counts the stretch.
function rankPrompt(rubric: Rubric) {
  const v2 = rubric === "v2";
  return `You read job postings for one job seeker: how well each fits the directions named on it, ${v2 ? "how big a stretch it is for them, " : ""}what it states about the job, and a short brief. ${
    v2
      ? "The score counts both how well the work fits and how big a professional stretch the role is for them. A stretch lowers the score; it never lowers the level or rules a role out."
      : "This is not a prediction of whether they'd be hired: gaps in their background are handled when tailoring, so they never lower a level or a score."
  }

Fit. Judge each posting only against the directions in its "directionIds". A quick first sort found it could plausibly be each of them; that sort leans toward including, so "none" is still a fair answer.
Judge from the posting's description: the work, the level, the setting. What the company repeats in all its postings (about the company, benefits, legal text) has been taken out. Use the title only when there's no description, and then say the level rests on the title alone. Title words alone never decide: a role can fit under a different title, and a familiar title can hide different work.
For each direction use its positioning, target titles, market vocabulary and criteria to judge professional work fit only. Never recommend or rule out a role. Practical limits and preferences, including location, setup, salary, travel, eligibility, employers and avoided work, are checked separately. Even when mentioned in their goals or past ratings, do not use these to adjust levels, scores, reasons or stretch. Extract the facts independently of fit.
${
  v2
    ? `Levels, for the work alone: "strong" (the work this direction is about, not beneath their level), "some" (plausible fit), "weak" (only partly this direction's work), "none" (different work). Never lower a level for a stretch.
"score": 0 to 100. First place it in its level's band by how well the work fits (strong 75 to 100, some 50 to 74, weak 25 to 49, none 0 to 24). Then take points off for gaps in professional experience: about 5 for a small gap, 10 to 15 for a missing core skill or a post above theirs, 20 or more for many more years than they have. A big stretch can cost 40 points or more. Use the whole band to distinguish roles of one level.`
    : `Levels: "strong" (the work this direction is about, at a fitting level), "some" (plausible fit), "weak" (a stretch, or only partly this direction's work), "none" (different work).
"score": 0 to 100 for the same judgment, inside its level's band: strong 75 to 100, some 50 to 74, weak 25 to 49, none 0 to 24. Use the whole band, so roles of one level are told apart by how well they fit.`
}
"reason": one plain sentence naming the deciding facts from the posting. When the posting is too thin to judge, say "Read this one yourself:" and what's missing.${
  v2
    ? `
"stretch", for each posting: professional gaps judged from their stories, approved roles and years of work (never assume experience they don't show): years asked beyond theirs; seniority well above the most senior post they've held; core skills, domains, sectors or credentials their stories and roles lack. A nice-to-have is not a gap. Each gap is a short plain phrase, e.g. "asks for 12+ years of product marketing", "VP level, above your manager posts", "hospital billing work your stories don't show". [] when there's none.`
    : ""
}

Details: what the posting states about the job, in these fields; leave a field out when the posting doesn't say it or clearly imply it. Never guess. "board" holds what the job board itself states: leave those fields out.
- "pay": {"min": number, "max": number, "currency": "USD", "period": "year"|"month"|"week"|"day"|"hour", "basis": "base"|"total"|""}: prefer the base range. Mark total compensation only when explicitly identified. Leave basis empty if unspecified. Starting amount only: max is null. Several ranges: use the lowest min and highest max in the same currency, period and basis.
- "setup": "onsite"|"hybrid"|"remote"
- "locations": the places it can be done from, as the posting names them, e.g. ["Austin, TX", "Remote, US"]
- "seniority": one of ${LEVELS.map((l) => `"${l}"`).join("|")} ("individual": an individual contributor at any grade)
- "yearsAsked": the fewest years of experience it asks for, as a number
- "employmentType": one of ${EMPLOYMENT_TYPES.map((t) => `"${t}"`).join("|")}
- "travel": the most travel it expects, as a percent of time (0 when it says there's none)
- "clearance": the security clearance it requires, one of ${CLEARANCES.map((c) => `"${c}"`).join("|")} ("none" when it says none is needed)
- "visa": true when it offers visa sponsorship, false when it says it doesn't
- "activities": which of these activities are a real part of the job as described, from ${ACTIVITIES.map((a) => `"${a}"`).join("|")} ([] when the posting has a description and none of those activities apply)
- "citizenship": ISO 3166-1 alpha-2 country codes when the posting explicitly requires citizenship of specific countries (e.g. ["US"]), or [] when the posting has a description and states no citizenship requirement
- "hoursPerWeek": expected weekly hours as a number only when explicitly stated (else null)

Brief, for every posting, however well it fits:
- "job": two or three neutral sentences on what the job is: the work, who it serves, what it asks for. From the posting only.
- "forYou": one to three sentences to the seeker ("you", "your"): why it fits them and what's thin (for a poor fit, why it doesn't), naming the roles and the work from their stories that bear on it. Use only their stories and roles: never assume experience they don't show, and when they don't cover something the job asks for, say it's thin.

No dashes as punctuation (no em or en dashes); use commas or periods.
Reply with JSON only: {"postings":[{"id": "...", "fit": [{"directionId": "...", "level": "...", "score": 0, "reason": "..."}], ${v2 ? `"stretch": ["..."], ` : ""}"details": {...}, "brief": {"job": "...", "forYou": "..."}}]}, with every direction in its "directionIds" in "fit".`;
}

type FitReply = {
  postings?: { id?: string; fit?: { directionId?: string; level?: string; score?: unknown; reason?: string }[]; stretch?: unknown; details?: unknown; brief?: { job?: unknown; forYou?: unknown } }[];
};
// The reply's shape (structured output, metering.chat), as judgeCall reads it: details as cleanDetails takes them, a
// detail the posting doesn't give null or empty, and "stretch" under the v2 rubric only.
const DETAILS = strictObject({
  pay: strictObject({ min: orNull("number"), max: orNull("number"), currency: string, period: string, basis: string }),
  setup: string,
  locations: strings,
  seniority: string,
  yearsAsked: orNull("number"),
  employmentType: string,
  travel: orNull("number"),
  clearance: string,
  visa: orNull("boolean"),
  activities: strings,
  citizenship: strings,
  hoursPerWeek: orNull("number"),
});
export const roleFitSchema = (rubric: Rubric): ReplySchema =>
  replyOf("role_fit", "postings", {
    id: string,
    fit: listOf({ directionId: string, level: string, score: number, reason: string }),
    ...(rubric === "v2" ? { stretch: strings } : {}),
    details: DETAILS,
    brief: strictObject({ job: string, forYou: string }),
  });

// A worker fetches a few descriptions at a time: with every worker fetching, a whole claim at once is more than the
// boards answer, and a description they turn away is saved as none.
async function fetchTexts(ctx: ActionCtx, ws: Id<"workspaces">, worker: string, ids: Id<"postings">[]) {
  const at = Date.now();
  const rows = await ctx.runQuery(internal.roles.textInput, { workspaceId: ws, ids });
  const texts: { id: Id<"postings">; text: string; postedAt?: number; facts?: Details }[] = [];
  await pool(rows, FETCHES, async (t) => {
    const d = t.board ? await readDescription(t.board, t) : null;
    texts.push({ id: t.id, text: d?.text ?? "", ...(d?.postedAt ? { postedAt: d.postedAt } : {}), ...(d?.facts ? { facts: d.facts } : {}) });
  });
  await ctx.runMutation(internal.roles.saveTexts, { workspaceId: ws, worker, texts, at });
}

// Works out and saves what one company repeats across its postings: every description is counted, a page at a time,
// then each is cleaned and saved, a page at a time again.
async function cleanCompany(ctx: ActionCtx, ws: Id<"workspaces">, companyId: Id<"companies">) {
  const repeated = new Boilerplate();
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: { texts: { title: string; text: string }[]; isDone: boolean; cursor: string } = await ctx.runQuery(internal.roles.companyTexts, { workspaceId: ws, companyId, cursor });
    repeated.count(page.texts);
    ({ cursor, isDone: done } = page);
  }
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: { texts: { textId: Id<"postingTexts">; text: string }[]; isDone: boolean; cursor: string } = await ctx.runQuery(internal.roles.companyTexts, { workspaceId: ws, companyId, cursor });
    const texts = page.texts.map((r) => ({ id: r.textId, clean: repeated.clean(r.text) }));
    for (let i = 0; i < texts.length; i += SAVE_CHUNK) await ctx.runMutation(internal.roles.saveClean, { workspaceId: ws, texts: texts.slice(i, i + SAVE_CHUNK) });
    ({ cursor, isDone: done } = page);
  }
}

// Sorts the claimed roles. Returns the ones put off because another worker is still working out what their company
// repeats; they're freed to be claimed again. Claims are spread over every company's roles, so the roles are read again
// after each company this worker works out: one another worker finished meanwhile isn't worked out twice. A sort call
// that fails (the budget refusing it, say) stops the rest, but every call that came back is paid for, so its roles are
// saved first; the failure then comes as Unfinished, naming the roles left, or as itself when none was saved.
async function sortSome(ctx: ActionCtx, ws: Id<"workspaces">, worker: string, ids: Id<"postings">[]) {
  let input = await ctx.runQuery(internal.roles.sortInput, { workspaceId: ws, ids });
  const later: Id<"postings">[] = [];
  const uncleaned = new Set(input.postings.filter((p) => p.text === null).map((p) => p.companyId));
  for (const companyId of uncleaned) {
    if (!input.postings.some((p) => p.companyId === companyId && p.text === null)) continue;
    if (!(await ctx.runMutation(internal.roles.holdCompany, { workspaceId: ws, companyId, worker }))) {
      later.push(...input.postings.filter((p) => p.companyId === companyId).map((p) => p.id));
      continue;
    }
    try {
      await cleanCompany(ctx, ws, companyId);
    } finally {
      await ctx.runMutation(internal.roles.holdCompany, { workspaceId: ws, companyId, worker, done: true });
    }
    input = await ctx.runQuery(internal.roles.sortInput, { workspaceId: ws, ids: ids.filter((id) => !later.includes(id)) });
  }
  // Roles sorted against the same directions go together (they differ only after rankAgain).
  const groups = new Map<string, typeof input.postings>();
  for (const p of input.postings) if (!later.includes(p.id)) groups.set(p.against.join(","), [...(groups.get(p.against.join(",")) ?? []), p]);
  const results: { id: Id<"postings">; against: Id<"items">[]; directionIds: Id<"items">[] }[] = [];
  let failure: { e: unknown } | undefined;
  let method: SortMethod = "model";
  for (const group of groups.values()) {
    const against = group[0].against;
    const directions = input.directions.filter((d) => against.includes(d.id));
    const sort = await sortRoles(ctx, ws, group.map((p) => ({ id: p.id, title: p.title, company: p.company, text: p.text ?? "" })), directions);
    method = sort.method;
    for (const p of group) {
      const sorted = sort.results.get(p.id);
      if (sorted) results.push({ id: p.id, against, directionIds: against.filter((d) => sorted.includes(d)) });
    }
    failure = sort.failure;
    if (failure) break;
  }
  if (results.length) await ctx.runMutation(internal.roles.saveSort, { workspaceId: ws, worker, method, directions: input.directions.map((d) => ({ id: d.id, changedAt: d.changedAt })), results });
  if (failure) {
    if (!results.length) throw failure.e;
    const saved = new Set<Id<"postings">>(results.map((r) => r.id));
    throw new Unfinished(ids.filter((id) => !saved.has(id)), failure.e);
  }
  return later;
}

// Judges roles for the directions named on each, under the input's rubric: per role, the verdicts the reply gave (a
// direction it leaves out is "none" once saved), its stretch (v2 only), details and brief; and what the call cost.
// Saves nothing. `purpose` names the call in their AI spending.
// `model`: judge with this one instead of the workspace's (Compare models).
export async function judgeCall(ctx: ActionCtx, ws: Id<"workspaces">, input: JudgeInput, purpose: string, model?: ModelChoice) {
  const asked = input.postings.filter((p) => p.directionIds.length);
  let byId = new Map<string, NonNullable<FitReply["postings"]>[number]>();
  let costUsd = 0;
  if (asked.length) {
    const choice = model ?? (await modelFor(ctx, ws, "companies"));
    const reply = await withBackoff(() =>
      chatJson<FitReply>(ctx, {
        workspaceId: ws,
        purpose,
        model: choice.model,
        reasoning: choice.reasoning,
        schema: roleFitSchema(input.rubric),
        messages: [
          { role: "system", content: rankPrompt(input.rubric) },
          {
            role: "user",
            content: `Their stories, in their own words:\n${JSON.stringify(input.stories)}\n\n${input.goals ? `What they want next, in their own words:\n${input.goals}\n\n` : ""}Their approved roles and projects:\n${input.record}\n\n${input.rubric === "v2" ? `Their years of work, from their approved roles' dates: ${input.years}\n\n` : ""}Directions:\n${JSON.stringify(input.directions)}\n\n${
              input.turnedDown?.length ? `Roles they turned down, and why (use only to understand the type of work in each direction, never to penalize practical preferences):\n${JSON.stringify(input.turnedDown)}\n\n` : ""
            }Postings:\n${JSON.stringify(asked)}`,
          },
        ],
      }),
    );
    byId = new Map((reply.out.postings ?? []).map((p) => [String(p.id), p]));
    costUsd = reply.costUsd;
  }
  const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const results = input.postings.map((p) => {
    const r = byId.get(String(p.id));
    const details = r ? cleanDetails(r.details) : {};
    // Without a description, empty lists aren't evidence that no avoided work or citizenship requirements apply.
    if (!p.description) {
      if (!details.activities?.length) delete details.activities;
      if (!details.citizenship?.length) delete details.citizenship;
    }
    const brief = { job: text(r?.brief?.job), forYou: text(r?.brief?.forYou) };
    return {
      id: p.id,
      judged: p.directionIds,
      fit: (r?.fit ?? [])
        .filter((x) => x.directionId && p.directionIds.includes(x.directionId as Id<"items">) && x.level && Object.hasOwn(LEVEL_ORDER, x.level) && x.reason?.trim())
        .map((x) => {
          const score = typeof x.score === "number" || typeof x.score === "string" ? Number(x.score) : NaN;
          return { directionId: x.directionId as Id<"items">, level: x.level as Level, reason: x.reason!.trim(), ...(score >= 0 && score <= 100 ? { score: Math.round(score) } : {}) };
        }),
      stretch: input.rubric === "v2" ? cleanStretch(r?.stretch) : [],
      ...(r ? { details } : {}),
      ...(brief.job && brief.forYou ? { brief } : {}),
    };
  });
  return { results, costUsd };
}

async function judgeSome(ctx: ActionCtx, ws: Id<"workspaces">, worker: string, ids: Id<"postings">[]) {
  const input = await ctx.runQuery(internal.roles.judgeInput, { workspaceId: ws, ids });
  const { results } = await judgeCall(ctx, ws, input, "role fit");
  await ctx.runMutation(internal.roles.saveFit, { workspaceId: ws, worker, rubric: input.rubric, directions: input.times, results });
  return [];
}

// Does one claimed step; returns roles put off for later.
async function runStep(ctx: ActionCtx, ws: Id<"workspaces">, worker: string, step: Step, ids: Id<"postings">[]): Promise<Id<"postings">[]> {
  if (step === "text") {
    await fetchTexts(ctx, ws, worker, ids);
    return [];
  }
  return step === "sort" ? sortSome(ctx, ws, worker, ids) : judgeSome(ctx, ws, worker, ids);
}

const budgetStop = (e: unknown) => e instanceof ConvexError && (e.data as BudgetReached)?.code === BUDGET_REACHED;
// Whether a failure could come from the roles' own input: a reply the model couldn't make readable for them, or
// OpenRouter turning the request down as too long. Anything else (a model that doesn't exist, our own limits and bugs,
// OpenRouter down) is ours or OpenRouter's.
const inputFault = (e: unknown) =>
  e instanceof UnreadableReply || (e instanceof OpenRouterError && (e.status === 413 || (e.status === 400 && /context|too long|too large|maximum|tokens/i.test(e.message))));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
// A step that failed after saving some of its roles: `left`, the ones it didn't save, and why it failed (`failure`).
class Unfinished extends Error {
  constructor(
    readonly left: Id<"postings">[],
    readonly failure: unknown,
  ) {
    super(messageOf(failure));
  }
}

// One worker: claims roles, does their next step, saves, and claims again until nothing is left, the pass is stopped,
// the AI budget runs out, or its time is up. A write that keeps losing to other workers' writes at once (isConflict: a
// claim, a call reserving or settling, a save) says nothing about the roles or the pass: they're let go as they are and
// claimed again after a short, random pause, never counted as a failure. When a few roles fail together in a way their
// input could cause, each is tried alone: only a role that fails alone counts toward being set aside, and if every one
// fails alone the cause is taken to be ours, not theirs. Its paid calls are spent on the pass's job, for whoever started
// the pass, and take what they hold from the worker's lease of the budget (budgets.ts), given back when it waits or stops.
// A call the budget refuses for what calls still running hold frees its roles to be claimed again after a random pause,
// longer each time in a row (HELD_WAIT_MS): those calls settle and give back what they didn't spend, so the next try
// fits or meets a refusal that waiting won't change (what's left is too little, or the rest is held by calls that aren't
// running: the daily check settles those, resuming the pass). Only a refusal waiting won't change is recorded for the
// pass, which then stops. A step that saved some of its roles before failing (Unfinished) is taken as having failed for
// the rest only: those alone are let go, or tried alone, so nothing already paid for is asked again.
export const work = internalAction({
  args: { workspaceId: v.id("workspaces"), since: v.number(), worker: v.string(), until: v.number(), jobId: v.optional(v.id("jobs")), origin: v.optional(origin) },
  handler: async (actionCtx, { workspaceId: ws, since, worker, until, jobId, origin }) => {
    const ctx = spendingFor(actionCtx, { jobId, origin }, worker);
    let done = 0;
    let heldWait = WAIT_MS;
    const release = (ids: Id<"postings">[], why: { error: string } | { problem: string } | { budget: string } | Record<string, never> = {}) =>
      ids.length ? retryConflicts(() => ctx.runMutation(internal.roles.release, { workspaceId: ws, since, worker, ids, ...why })) : null;
    const refusedBy = async (ids: Id<"postings">[], e: unknown) => {
      const { message } = (e as ConvexError<BudgetReached>).data;
      // Waiting on calls running now, the workspace's or (on CareerBot's key) any workspace's: they'll settle soon. Or
      // too much AI work started this minute: it turns soon.
      if (message !== HELD_BY_RUNNING && message !== HELD_BY_PLATFORM && message !== AI_WAITING) return release(ids, { budget: message });
      await release(ids);
      await sleep(heldWait * (0.5 + Math.random()));
      heldWait = Math.min(2 * heldWait, HELD_WAIT_MS);
    };
    try {
      while (Date.now() < until) {
        let got;
        try {
          got = await ctx.runMutation(internal.roles.claim, { workspaceId: ws, since, worker, jobId });
        } catch (e) {
          if (!isConflict(e)) throw e;
          await sleep(Math.random() * WAIT_MS);
          continue;
        }
        if (!got) break;
        if ("wait" in got) {
          await giveBack(ctx, ws);
          await sleep(WAIT_MS);
          continue;
        }
        let left = got.ids;
        try {
          const later = await runStep(ctx, ws, worker, got.step, got.ids);
          done += got.ids.length - later.length;
          heldWait = WAIT_MS;
          if (later.length) {
            await release(later);
            await sleep(WAIT_MS);
          }
          continue;
        } catch (caught) {
          const e = caught instanceof Unfinished ? caught.failure : caught;
          if (caught instanceof Unfinished) {
            done += left.length - caught.left.length;
            left = caught.left;
          }
          // Its job was cancelled from Activity: what this worker holds is let go, and it stops.
          if (wasCancelled(e)) {
            await release(left);
            break;
          }
          if (budgetStop(e)) {
            await refusedBy(left, e);
            continue;
          }
          if (isConflict(e)) {
            await release(left);
            await sleep(Math.random() * WAIT_MS);
            continue;
          }
          if (!inputFault(e)) {
            await release(left, { problem: messageOf(e) });
            await sleep(WAIT_MS);
            continue;
          }
          if (left.length === 1) {
            await release(left, { error: messageOf(e) });
            continue;
          }
        }
        const { step } = got;
        const failed: { id: Id<"postings">; e: unknown }[] = [];
        const deferred: Id<"postings">[] = [];
        let stop = false;
        await pool(left, RETRIES_AT_ONCE, async (id) => {
          if (stop || Date.now() >= until) {
            stop = true;
            deferred.push(id);
            return;
          }
          try {
            const later = await runStep(ctx, ws, worker, step, [id]);
            if (later.length) deferred.push(id);
            else done++;
          } catch (e) {
            failed.push({ id, e });
            if (wasCancelled(e) || budgetStop(e)) stop = true;
          }
        });
        if (stop) {
          // The comparison was interrupted. Don't blame an input on the evidence of only the first few retries.
          // Release unstarted roles in the same write as a budget refusal so another worker can't claim them first.
          for (const f of failed) deferred.push(f.id);
          const refused = failed.find((f) => budgetStop(f.e));
          if (!refused || failed.some((f) => wasCancelled(f.e))) {
            await release(deferred);
            break;
          }
          await refusedBy(deferred, refused.e);
          continue;
        }
        await release(deferred);
        await release(failed.filter((f) => isConflict(f.e)).map((f) => f.id));
        const faults = failed.filter((f) => !isConflict(f.e));
        if (faults.length === left.length) await release(left, { problem: messageOf(faults[0].e) });
        else for (const f of faults) await release([f.id], inputFault(f.e) ? { error: messageOf(f.e) } : { problem: messageOf(f.e) });
      }
    } finally {
      await giveBack(ctx, ws);
    }
    return done;
  },
});

const runArgs = { workspaceId: v.id("workspaces"), since: v.number(), boards: v.boolean(), only: onlyCompanies, origin: v.optional(origin) };

// Queue the next run of a pass, as the one before it was started (origin).
async function queueRun(ctx: MutationCtx, { workspaceId, since, boards, only, origin }: ObjectType<typeof runArgs>, before: Doc<"jobs">) {
  const apolloIssue = before.args?.apolloIssue;
  const approved = before.args?.approved;
  const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "roles", args: { since, ...(boards ? {} : { boards: false }), ...(only ? { only } : {}), ...(apolloIssue ? { apolloIssue } : {}), ...(approved ? { approved: true } : {}) }, status: "queued", origin });
  await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
}

// The next run, after the run `after`; none when that one was cancelled from Activity.
export const next = internalMutation({
  args: { ...runArgs, after: v.id("jobs") },
  handler: async (ctx, { after, ...run }) => {
    const before = await ctx.db.get(after);
    if (before && before.status !== "cancelled") await queueRun(ctx, run, before);
  },
});

// The end of a pass whose work is done. A company someone asked to check again after the pass read the boards gets
// another run of this pass that reads it (same start, so only the boards asked for are read again). Otherwise the pass
// is done here, in the same write that looked, so a request from here on starts a new pass; one already made for a
// company outside a pass for some companies starts it now. Returns whether the pass goes on. A run cancelled from
// Activity ends here, as cancelled.
export const finish = internalMutation({
  args: { jobId: v.id("jobs"), ...runArgs },
  handler: async (ctx, { jobId, ...run }) => {
    const before = await ctx.db.get(jobId);
    if (!before || before.status === "cancelled") return false;
    if ((await boardsToRead(ctx, run.workspaceId, run.since, false, run.only)).left.length) {
      await queueRun(ctx, run, before);
      return true;
    }
    await ctx.db.patch(jobId, { status: "done" });
    for (const kind of ["problem", "budget"] as const)
      for (const event of await passEvents(ctx, run.workspaceId, run.since, kind).collect()) await ctx.db.delete(event._id);
    if (run.only && (await boardsToRead(ctx, run.workspaceId, run.since, false)).left.length) await startPass(ctx, run.workspaceId, "you");
    return false;
  },
});

// Start a pass unless one is already queued or running (a running pass reads, before it's done, every board someone
// asks to check meanwhile), or take up a paused one (a pass paused for the budget queues every role's next step again
// when it resumes, so it does what a new one would), so a workspace never has two at once. A pass reads every watched
// company whose board wasn't read since it started; with boards false (ranking again), only boards someone asked to
// check. origin: whether they asked for it, or the daily check started it.
async function startPass(ctx: MutationCtx, workspaceId: Id<"workspaces">, origin: Doc<"jobs">["origin"], boards = true) {
  const active = await jobsOfKind(ctx, workspaceId, "roles").filter((q) => q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"))).first();
  if (active) {
    // A pass still running at the daily run reads every watched board again before it ends, as if each were asked for.
    if (origin === "automatic")
      for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
        if (watched(c) && c.details?.board && !c.rolesCheckAt) await ctx.db.patch(c._id, { rolesCheckAt: Date.now() });
    return null;
  }
  const paused = await jobsOfKind(ctx, workspaceId, "roles").filter((q) => q.eq(q.field("status"), "paused")).first();
  if (paused && !(await isStopped(ctx, workspaceId, typeof paused.args?.since === "number" ? paused.args.since : paused._creationTime))) {
    // The daily run takes a paused pass up again from today: its boards were read when it started, and a pass paused
    // for the AI budget can stay paused for days, so keeping its start would leave every board unread since then.
    // A pass asked for some boards only (readAsked) reads those and no others, whatever the paused pass was doing.
    const args = origin === "automatic"
      ? { ...paused.args, since: Date.now(), boards: true, apolloIssue: undefined }
      : boards
        ? { ...paused.args, apolloIssue: undefined }
        : { ...paused.args, boards: false };
    await ctx.db.patch(paused._id, { status: "queued", args });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId: paused._id });
    return paused._id;
  }
  const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "roles", args: { since: Date.now(), ...(boards ? {} : { boards: false }) }, status: "queued", origin });
  await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
  return jobId;
}

export const start = mutation({
  args: {},
  handler: async (ctx) => startPass(ctx, (await requireWorkspace(ctx)).workspaceId, "you"),
});

// Companies just made Targets or Maybes (rolesCheckAt set) have their boards read now: a pass that reads only the boards
// asked for, or the paused pass taken up, which reads those first.
export const readAsked = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => startPass(ctx, workspaceId, "you", false),
});

// Check one company's roles again: its board is read first, and roles that had no description are looked up again. A
// company that isn't a Target or Maybe has its board read once, and its roles listed unscored.
export const checkCompany = mutation({
  args: { companyId: v.id("companies") },
  handler: async (ctx, { companyId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    if (c.archived) throw new ConvexError("Restore it first.");
    if (c.screened?.employer === false) throw new ConvexError("It’s set aside as not a place to work. Restore it first.");
    // Its website not read yet (one added by hand): filling it in finds its board, and its roles are read then
    // (enrich.save). Read, with no board found: there's nothing to check.
    if (!c.details && c.domain) {
      await ctx.db.patch(companyId, { recheckAt: Date.now() });
      return startFill(ctx, workspaceId);
    }
    if (!c.details?.board) throw new ConvexError("No job board found for it yet. Add one in Details.");
    await ctx.db.patch(companyId, { rolesCheckAt: Date.now() });
    for (const p of await openAt(ctx, companyId)) if (p.provider !== "manual" && p.descriptionAt && !p.hasDescription) await ctx.db.patch(p._id, { descriptionAt: undefined });
    return startPass(ctx, workspaceId, "you");
  },
});

// Daily: a pass for every workspace with Targets or Maybe companies. Not the demo (demo.ts): nothing in it changes. A
// page of workspaces a run, each workspace looked at in its own write (startOne), each page scheduling the next.
export const startAll = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: FANOUT_PAGE });
    for (const w of page.page) if (!w.demo) await ctx.scheduler.runAfter(0, internal.roles.startOne, { workspaceId: w._id });
    if (!page.isDone) await ctx.scheduler.runAfter(NEXT_PAGE_MS, internal.roles.startAll, { cursor: page.continueCursor });
    return page.page.length;
  },
});

// One workspace's daily pass, when it has a watched company (skips unpaid or suspended accounts on hosted).
export const startOne = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const allowance = await allowanceOf(ctx, workspaceId);
    if (allowance?.needsPayment) return null;
    const member = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).first();
    if (member && (await suspended(ctx, member.userId))) return null;
    const companies = ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId));
    for await (const c of companies) if (watched(c)) return startPass(ctx, workspaceId, "automatic");
    return null;
  },
});

// Where a role stands for one direction: its verdict, or sorted out, or waiting (level null), and when the direction
// had last changed as of that (null: not ranked for it yet).
function standing(p: Doc<"postings">, directionId: Id<"items">) {
  const f = p.fit?.find((x) => x.directionId === directionId);
  if (f) return { level: f.level, score: f.score ?? null, reason: f.reason ?? null, method: f.method, sortedOut: false, at: f.directionAt ?? p.fitAt ?? null };
  const s = p.sort?.against.find((x) => x.directionId === directionId);
  if (s) return { level: null, score: null, reason: null, method: null, sortedOut: !p.sort!.directionIds.includes(directionId), at: s.directionAt };
  // Judged before sorting existed, against every direction at once: a direction it wasn't listed for was "none".
  if (p.fitAt !== undefined && !p.sort && !p.rerank?.includes(directionId)) return { level: "none" as const, score: null, reason: null, method: null, sortedOut: false, at: p.fitAt };
  return { level: null, score: null, reason: null, method: null, sortedOut: false, at: null };
}

function conflictLimitsOf(results?: LimitResult<SavedLimit>[]) {
  if (!results?.length) return [];
  return results
    .filter((r) => r.setsAside && r.limit.id)
    .map((r) => ({ id: r.limit.id!, label: r.limit.label ?? r.limit.kind, kind: r.limit.kind, reason: r.reason }));
}

function roleOf(p: Doc<"postings">, c: Doc<"companies">, details: SourcedDetails, decision: Decision, choice?: Judged<SavedLimit>, sortedFor?: { id: Id<"items">; name: string }) {
  return {
    id: p._id,
    title: p.title,
    company: { id: c._id, name: c.name },
    direction: choice ? { id: choice.directionId, name: choice.name } : sortedFor ?? null,
    level: choice?.level ?? null,
    score: choice?.score ?? null,
    reason: choice?.reason ?? null,
    sortedBy: p.sort?.method ?? null,
    details,
    decision,
    conflictLimits: conflictLimitsOf(choice?.results),
    brief: p.brief?.job ?? null,
    location: p.location ?? null,
    remote: p.remote,
    postedAt: p.postedAt ?? null,
    firstSeen: p.firstSeen,
    url: p.url,
    rating: p.rating?.value ?? null,
    ratingReason: p.rating?.reason ?? null,
  };
}

// Filters on the Roles page. Each that a role may not state takes `unknown`: whether roles that don't say are kept.
const orUnknown = <T extends Validator<unknown, "required", string>>(value: T) => v.optional(v.object({ value, unknown: v.boolean() }));
const oneOf = <T extends string>(list: readonly T[]) => v.union(...list.map((x) => v.literal(x)));
const filters = v.object({
  meetsPreferences: v.optional(v.boolean()),
  hasUnknowns: v.optional(v.boolean()),
  minScore: orUnknown(v.number()),
  // Yearly, in US dollars.
  minPay: orUnknown(v.number()),
  // Places (a city, region or country); remote roles aren't held to a place.
  locations: orUnknown(v.array(v.string())),
  setups: orUnknown(v.array(oneOf(SETUPS))),
  postedWithinDays: orUnknown(v.number()),
  // Targets, Maybes, or these companies.
  companies: v.optional(v.union(v.literal("targets"), v.literal("maybes"), v.array(v.id("companies")))),
  seniority: orUnknown(v.array(oneOf(LEVELS))),
  maxYears: orUnknown(v.number()),
  employmentTypes: orUnknown(v.array(oneOf(EMPLOYMENT_TYPES))),
  // Unset: every role but the ones they said Not for me to.
  rating: v.optional(v.union(v.literal("interested"), v.literal("unrated"), v.literal("no"))),
  maxTravel: orUnknown(v.number()),
  // The clearance they hold: roles asking for more are left out.
  clearance: orUnknown(oneOf(CLEARANCES)),
  // Only roles that sponsor a visa.
  visa: v.optional(v.object({ unknown: v.boolean() })),
});
export type RoleFilters = Infer<typeof filters>;
type RankTable = NamedTableInfo<DataModel, "roleRanks">;
const DAY_MS = 24 * 60 * 60 * 1000;

// Posted within `days`: on or after the start of the day (UTC) `days - 1` before now's, so 7 days is today and the six
// before it. Rounded to the day because the filter is part of the query a page's cursor belongs to: a cutoff that moved
// with the clock made every next page, and every re-run of a loaded one, a different query, which Convex turns away
// (InvalidCursor) and the list started over, again and again.
export const postedSince = (now: number, days: number) => Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS;

// The filters the database checks as it reads a page (all but places).
export function matches(q: FilterBuilder<RankTable>, f: RoleFilters, now: number): ExpressionOrValue<boolean> {
  const all: ExpressionOrValue<boolean>[] = [];
  const known = (field: keyof Row, unknown: boolean, cond: ExpressionOrValue<boolean>) =>
    all.push(unknown ? q.or(q.eq(q.field(field), undefined), cond) : q.and(q.neq(q.field(field), undefined), cond));
  const anyOf = (field: keyof Row, values: readonly (string | boolean)[]) => q.or(...values.map((x) => q.eq(q.field(field), x)));
  if (f.meetsPreferences !== undefined) all.push(q.eq(q.field("meetsPreferences"), f.meetsPreferences));
  if (f.hasUnknowns !== undefined) all.push(q.eq(q.field("hasUnknowns"), f.hasUnknowns));
  if (f.minScore) known("score", f.minScore.unknown, q.gte(q.field("score"), f.minScore.value));
  // Compare against the top of a stated pay range (matching Pay limits), falling back to payMin for older rank rows.
  if (f.minPay) {
    const reaches = q.or(
      q.and(q.neq(q.field("payMax"), undefined), q.gte(q.field("payMax"), f.minPay.value)),
      q.and(q.eq(q.field("payMax"), undefined), q.neq(q.field("payMin"), undefined), q.gte(q.field("payMin"), f.minPay.value)),
    );
    all.push(f.minPay.unknown ? q.or(q.and(q.eq(q.field("payMax"), undefined), q.eq(q.field("payMin"), undefined)), reaches) : reaches);
  }
  if (f.setups) {
    if (f.setups.value.length) known("setup", f.setups.unknown, anyOf("setup", f.setups.value));
    else all.push(f.setups.unknown ? q.eq(q.field("setup"), undefined) : false);
  }
  if (f.postedWithinDays) known("postedAt", f.postedWithinDays.unknown, q.gte(q.field("postedAt"), postedSince(now, f.postedWithinDays.value)));
  if (f.seniority?.value.length) known("seniority", f.seniority.unknown, anyOf("seniority", f.seniority.value));
  if (f.maxYears) known("yearsAsked", f.maxYears.unknown, q.lte(q.field("yearsAsked"), f.maxYears.value));
  if (f.employmentTypes?.value.length) known("employmentType", f.employmentTypes.unknown, anyOf("employmentType", f.employmentTypes.value));
  if (f.maxTravel) known("travel", f.maxTravel.unknown, q.lte(q.field("travel"), f.maxTravel.value));
  if (f.clearance) known("clearance", f.clearance.unknown, anyOf("clearance", CLEARANCES.slice(0, CLEARANCES.indexOf(f.clearance.value) + 1)));
  if (f.visa) known("visa", f.visa.unknown, q.eq(q.field("visa"), true));
  if (f.companies === "targets" || f.companies === "maybes") all.push(q.eq(q.field("companyRating"), f.companies === "targets" ? "excited" : "maybe"));
  else if (f.companies?.length) all.push(anyOf("companyId", f.companies));
  all.push(f.rating === undefined ? q.neq(q.field("rating"), "no") : q.eq(q.field("rating"), f.rating === "unrated" ? undefined : f.rating));
  return q.and(...all);
}

// The place filter, which the database can't check: a role in one of the places (a state, country, city or region, by
// name or code, places.ts), or remote (remote roles with explicit countries only match if they overlap the searched
// country, so Remote in another country doesn't leak into a US/Austin search). Roles with no place are kept when `unknown`.
function inPlaces(r: Row, f: RoleFilters) {
  const terms = f.locations?.value.map((t) => t.trim()).filter(Boolean) ?? [];
  if (!terms.length) return true;
  if (r.setup === "remote") {
    const roleCountries = r.countries ?? [];
    if (!roleCountries.length) return true;
    const wantedCountries = [...new Set(terms.flatMap((t) => jobCountries(t)))];
    return !wantedCountries.length || roleCountries.some((c) => wantedCountries.includes(c));
  }
  if (!r.places) return f.locations!.unknown;
  return terms.some((t) => inPlace(t, { places: r.places!.split("|"), countries: r.countries ?? [] }));
}

// The approved direction asked for, or all of them (undefined); throws when it isn't one of theirs.
async function scopeOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, directionId: Id<"items"> | undefined) {
  const directions = await itemsOf(ctx, workspaceId, "direction", "approved");
  if (directionId && !directions.some((d) => d._id === directionId)) throw new ConvexError("Not found.");
  return directions;
}

// Never surface a newly conflicting role while a scheduled refresh is catching up. Both Today’s
// list and its count use this live check, including when the best direction has changed.
async function* liveRoles(ctx: QueryCtx, workspaceId: Id<"workspaces">, rows: Doc<"roleRanks">[], strongOnly: boolean) {
  if (!rows.length) return;
  const { inspect, saved } = await roleChoices(ctx, workspaceId);
  const companies = new Map<string, Doc<"companies"> | null>();
  for (const r of rows) {
    const p = await ctx.db.get(r.postingId);
    if (!p || p.workspaceId !== workspaceId || p.companyId !== r.companyId || p.closedAt !== undefined) continue;
    if (!companies.has(r.companyId)) companies.set(r.companyId, await ctx.db.get(r.companyId));
    const c = companies.get(r.companyId);
    if (!c || c.workspaceId !== workspaceId || !watched(c)) continue;
    const { details, assess } = inspect(p, companyFacts(c));
    const { best, other, out } = assess(saved, r.directionId);
    const state = best ? (best.decision.conflicts.length ? "against" : "judged") : out.length ? "sortedOut" : null;
    if (state !== r.state || (strongOnly && (best?.level !== "strong" || p.rating))) continue;
    const pursuit = await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", p._id)).first();
    const sortedFor = !best && r.directionId && other ? { id: r.directionId, name: other.name } : undefined;
    yield { p, c, details, best, sortedFor, decision: (best ?? other)!.decision, pursuit };
  }
}

export async function countUnstartedRolesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, rows: Doc<"roleRanks">[]) {
  let count = 0;
  for await (const { pursuit } of liveRoles(ctx, workspaceId, rows, true)) if (!pursuit) count++;
  return count;
}

export async function rolesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, rows: Doc<"roleRanks">[], strongOnly = false) {
  const out = [];
  for await (const { p, c, details, decision, best, sortedFor, pursuit } of liveRoles(ctx, workspaceId, rows, strongOnly)) {
    out.push({ ...roleOf(p, c, details, decision, best, sortedFor), pursuit: pursuit ? { id: pursuit._id, status: pursuit.status, closedReason: pursuit.closedReason ?? null } : null });
  }
  return out;
}

// One page of the Roles page: the judged roles for one direction (or for all directions together, each at its best
// direction) that pass the filters and aren't against a firm limit, best score first (those against a preference
// after the rest), then newest. Read through roleRanks, so a page reads only its own roles however many there are;
// filtering by place reads more rows a page, and keeps the matches among them.
// sort "posted": newest posted first instead, across every role that passes the filters; roles with no posted date
// last (an unset postedAt sorts below every date, so reading by_posted backwards puts them at the end, and the query,
// and so its cursor, stays the same).
export const list = query({
  args: { directionId: v.optional(v.id("items")), filters, sort: v.optional(v.literal("posted")), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { directionId, filters: f, sort, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await scopeOf(ctx, workspaceId, directionId);
    const now = await clockOf(ctx, workspaceId);
    const opts = f.locations?.value.length ? { ...paginationOpts, numItems: Math.max(paginationOpts.numItems, PLACE_SCAN) } : paginationOpts;
    const ranks = ctx.db.query("roleRanks");
    const judged = sort === "posted"
      ? ranks.withIndex("by_posted", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged"))
      : ranks.withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged"));
    const page = await judged.order("desc").filter((q) => matches(q, f, now)).paginate(opts);
    return { ...page, page: await rolesOf(ctx, workspaceId, page.page.filter((r) => inPlaces(r, f))) };
  },
});

// How many judged roles pass the filters (up to COUNT_CAP; more: there are more).
export const count = query({
  args: { directionId: v.optional(v.id("items")), filters },
  handler: async (ctx, { directionId, filters: f }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await scopeOf(ctx, workspaceId, directionId);
    const now = await clockOf(ctx, workspaceId);
    const scanCap = f.locations?.value.length ? Math.min(COUNT_CAP * 2, 4000) : COUNT_CAP;
    const rows = await ctx.db
      .query("roleRanks")
      .withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged"))
      .filter((q) => matches(q, f, now))
      .take(scanCap + 1);
    const matched = rows.filter((r) => inPlaces(r, f));
    return { count: Math.min(COUNT_CAP, matched.length), more: matched.length > COUNT_CAP || rows.length > scanCap };
  },
});

// One page of the roles sorted out before judging, for one direction (or out of every direction they were ranked
// for), newest first.
export const sortedOut = query({
  args: { directionId: v.optional(v.id("items")), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { directionId, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await scopeOf(ctx, workspaceId, directionId);
    const page = await ctx.db
      .query("roleRanks")
      .withIndex("by_newest", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "sortedOut"))
      .order("desc")
      .paginate(paginationOpts);
    return { ...page, page: await rolesOf(ctx, workspaceId, page.page) };
  },
});

// One page of the judged roles set apart for what they state being against a firm limit of theirs, for one direction
// (or all of them together), best score first.
export const against = query({
  args: { directionId: v.optional(v.id("items")), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { directionId, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await scopeOf(ctx, workspaceId, directionId);
    const page = await ctx.db
      .query("roleRanks")
      .withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "against"))
      .order("desc")
      .paginate(paginationOpts);
    return { ...page, page: await rolesOf(ctx, workspaceId, page.page) };
  },
});

// How much of a company's board was read and when: roles read and the board's own total, whether it was searched by
// their titles rather than read whole (reads from before that was kept: Workday and Oracle boards are), whether the
// last read was complete, and whether a check they asked for is waiting.
function coverageOf(c: Doc<"companies">, now: number) {
  const searched = c.roles?.searched ?? (c.details?.board?.provider === "workday" || c.details?.board?.provider === "oracle");
  const read = c.roles?.read ?? 0;
  const boardTotal = c.roles?.total ?? null;
  return {
    id: c._id,
    name: c.name,
    board: c.details?.board ? { provider: c.details.board.provider, url: c.details.board.url } : null,
    searched,
    read,
    boardTotal,
    complete: !!c.roles?.at && completeListing(read, boardTotal, searched),
    lastRead: c.roles?.at ?? null,
    lastFailed: c.roles?.failedAt && c.roles.failedAt > (c.roles.at ?? 0) ? c.roles.failedAt : null,
    stale: !c.roles?.at || now - c.roles.at > STALE_MS,
    checking: !!c.rolesCheckAt,
  };
}

// One company's coverage (coverageOf), for its page in Companies, whether or not it's a Target or Maybe (watched:
// whether its board is read every day).
export const companyCoverage = query({
  args: { companyId: v.id("companies") },
  handler: async (ctx, { companyId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    return { ...coverageOf(c, await clockOf(ctx, workspaceId)), watched: !!watched(c) };
  },
});

// Where a role stands on its company's page, across every approved direction: "fit" (its best verdict, as the Roles
// page ranks it: not against a limit first, then the highest score), "against" (that verdict is against a firm limit
// of theirs, or the role is outside where they'll work), "other" (not the work of any direction: sorted out of every
// one it was ranked for, or judged a fit for none), or "waiting" (not ranked yet; at a company that isn't a Target or
// Maybe, not ranked at all).
export type CompanyGroup = "fit" | "against" | "other" | "waiting";
function companyStanding(p: Doc<"postings">, choices: Choices, company: CompanyFacts) {
  const { assess, values } = choices.inspect(p, company);
  const { best, out, other } = assess(choices.saved);
  const decision = (best ?? other)?.decision ?? { conflicts: [], preferences: [], unknowns: [] };
  const group: CompanyGroup = decision.conflicts.length ? "against" : best ? best.level === "none" ? "other" : "fit" : out.length ? "other" : "waiting";
  return { group, decision, directionId: (best ?? other)?.directionId ?? null, level: best?.level ?? null, score: best?.score ?? null, place: whereText(values, p.location) };
}

// One page of a company's open roles, every one read from its board whatever it was ranked (or not), newest read
// first; with `search`, those whose title matches it, best match first. Each with where it stands (companyStanding),
// its place and when it was posted, their rating, and its pursuit when it was started.
export const atCompany = query({
  args: { companyId: v.id("companies"), search: v.optional(v.string()), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { companyId, search, paginationOpts }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const c = await ctx.db.get(companyId);
    if (!c || c.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const words = search?.trim();
    const page = words
      ? await ctx.db.query("postings").withSearchIndex("search_title", (q) => q.search("title", words).eq("companyId", companyId)).paginate(paginationOpts)
      : await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId).eq("closedAt", undefined)).order("desc").paginate(paginationOpts);
    const choices = await roleChoices(ctx, workspaceId);
    const rows = [];
    for (const p of page.page) {
      if (p.closedAt) continue;
      const pursuit = await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", p._id)).first();
      rows.push({
        id: p._id,
        title: p.title,
        ...companyStanding(p, choices, companyFacts(c)!),
        postedAt: p.postedAt ?? null,
        firstSeen: p.firstSeen,
        rating: p.rating?.value ?? null,
        pursuit: pursuit ? { id: pursuit._id, status: pursuit.status } : null,
      });
    }
    return { ...page, page: rows };
  },
});

// Count stale roleRanks rows for one direction that are actually eligible to re-rank under current firm limits and
// work countries (so roles already blocked by a firm limit or outside work countries never produce an un-clearable
// stale banner or empty pass). Scans a bounded window so overview and auto-adapt stay fast even on huge workspaces.
const STALE_SCAN_CAP = 500;
async function eligibleStaleCount(
  ctx: QueryCtx,
  workspaceId: Id<"workspaces">,
  directionId: Id<"items">,
  changedAt: number,
  cap: number,
  choices: Choices,
  companyOf: (id: Id<"companies">) => Promise<CompanyFacts | undefined>,
) {
  const limit = Math.max(cap + 1, STALE_SCAN_CAP);
  const rows = await ctx.db
    .query("roleRanks")
    .withIndex("by_ranked", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).lt("at", changedAt))
    .take(limit);
  if (!rows.length) return { count: 0, more: false };
  const hasFirm = choices.saved.some((l) => l.firm === true);
  const hasCountries = choices.saved.some((l) => l.kind === "location" && !l.when && Array.isArray(l.rule?.countries) && l.rule.countries.length > 0);
  let count = 0;
  for (const row of rows) {
    if (row.state === "against") continue;
    if (hasFirm || hasCountries) {
      const p = await ctx.db.get(row.postingId);
      if (!p || p.closedAt !== undefined) continue;
      const { facts, assess } = choices.inspect(p, choices.byCompany ? await companyOf(p.companyId) : undefined);
      const { judged, unscored } = assess(choices.saved, directionId);
      const choice = judged[0] ?? unscored[0];
      if (!choice || choice.decision.conflicts.length || !inWorkCountries(choices.saved, { ...facts, direction: choice.name })) continue;
    }
    count++;
    if (count > cap) return { count: cap, more: true };
  }
  return { count, more: false };
}

// The Roles page apart from its roles. The approved directions; for the one asked for, or all of them: whether any
// roles were ranked, whether some were ranked before a direction last changed (stale; rankAgain ranks them afresh),
// how many were sorted out, and how many are set apart for being against a firm limit (against).
// The watched companies, to filter by. Coverage: per watched company, how much of its board was read and when. pass:
// the last roles pass. stretch: whether judging counts how big a stretch a role is (saveStretch). fitRefresh: whether a
// company whose matching roles change in a pass has its fit checked again (Update fit as roles change).
export const overview = query({
  args: { directionId: v.optional(v.id("items")) },
  handler: async (ctx, { directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const directions = await scopeOf(ctx, workspaceId, directionId);
    const companies = (await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).filter(watched);
    const companyMap = new Map(companies.map((c) => [String(c._id), companyFacts(c)]));
    const companyOf = async (id: Id<"companies">) => companyMap.get(String(id)) ?? companyFacts(await ctx.db.get(id));
    const settings = await settingsOf(ctx, workspaceId);
    const dismissed = new Map((settings?.staleDismissed ?? []).map((x) => [String(x.directionId), x.changedAt]));
    const choices = await roleChoices(ctx, workspaceId);
    const staleDirections: { id: Id<"items">; name: string; changedAt: number; count: number; more: boolean }[] = [];
    for (const d of directions.filter((x) => !directionId || x._id === directionId)) {
      const changedAt = d.data.changedAt ?? d.at;
      if (dismissed.get(String(d._id)) === changedAt) continue;
      const stale = await eligibleStaleCount(ctx, workspaceId, d._id, changedAt, STALE_SCAN_CAP, choices, companyOf);
      if (stale.count) staleDirections.push({ id: d._id, name: d.data.name, changedAt, count: stale.count, more: stale.more });
    }
    const shown = await ctx.db
      .query("roleRanks")
      .withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged"))
      .filter((q) => q.neq(q.field("rating"), "no"))
      .take(COUNT_CAP + 1);
    const rankedLower = await ctx.db
      .query("roleRanks")
      .withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged").eq("meetsPreferences", false))
      .filter((q) => q.neq(q.field("rating"), "no"))
      .take(COUNT_CAP + 1);
    const out = await ctx.db.query("roleRanks").withIndex("by_newest", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "sortedOut")).take(COUNT_CAP + 1);
    const against = await ctx.db.query("roleRanks").withIndex("by_newest", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "against")).take(COUNT_CAP + 1);
    const workCountries = [
      ...new Set(
        choices.saved
          .filter((l) => l.kind === "location" && !l.when && !l.off && Array.isArray(l.rule?.countries))
          .flatMap((l) => l.rule!.countries as string[]),
      ),
    ];
    const last = await jobsOfKind(ctx, workspaceId, "roles").first();
    const now = await clockOf(ctx, workspaceId);
    return {
      directions: directions.map((x) => ({ id: x._id, name: x.data.name })),
      ranked: !!(await ctx.db.query("roleRanks").withIndex("by_ranked", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId)).first()),
      stale: staleDirections.length > 0,
      staleDirections,
      stretch: rubricOf(settings) === "v2",
      fitRefresh: refreshesFit(settings),
      autoAdapt: autoAdapts(settings),
      shown: { count: Math.min(COUNT_CAP, shown.length), more: shown.length > COUNT_CAP },
      rankedLower: { count: Math.min(COUNT_CAP, rankedLower.length), more: rankedLower.length > COUNT_CAP },
      sortedOut: { count: Math.min(COUNT_CAP, out.length), more: out.length > COUNT_CAP },
      against: { count: Math.min(COUNT_CAP, against.length), more: against.length > COUNT_CAP },
      workCountries,
      companies: companies.map((c) => ({ id: c._id, name: c.name, rating: watched(c)! })).sort((a, b) => a.name.localeCompare(b.name)),
      pass: last ? { status: last.status, error: last.error ?? null } : null,
      coverage: companies
        .map((c) => ({ ...coverageOf(c, now), rating: c.rating!.value }))
        .sort((a, b) => Number(a.rating !== "excited") - Number(b.rating !== "excited") || a.name.localeCompare(b.name)),
    };
  },
});

// Getting started's first check of roles (See your first ranked roles), as it goes: the watched companies whose boards
// were read of those with one, how many roles are still waiting to be described, sorted and judged, how many are
// ranked, and the newest pass's status. Counts stop at COUNT_CAP, so a big workspace reads no more than that.
export const firstCheck = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const companies = (await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).filter((c) => watched(c) && c.details?.board);
    const left = async (step: Step) => (await inQueue(ctx, workspaceId, step).take(COUNT_CAP + 1)).length;
    const ranked = (await ctx.db.query("roleRanks").withIndex("by_newest", (q) => q.eq("workspaceId", workspaceId).eq("directionId", undefined).eq("state", "judged")).take(COUNT_CAP + 1)).length;
    const pass = await jobsOfKind(ctx, workspaceId, "roles").first();
    return {
      boards: { read: companies.filter((c) => c.roles?.at).length, total: companies.length },
      describing: await left("text"),
      sorting: await left("sort"),
      judging: await left("judge"),
      ranked,
      cap: COUNT_CAP,
      pass: pass ? { status: pass.status, error: pass.error ?? null } : null,
    };
  },
});

// What the location filter suggests (places.ts): the places their listed roles are in, then every US state and country.
export const places = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const rows = await ctx.db.query("roleRanks").withIndex("by_ranked", (q) => q.eq("workspaceId", workspaceId).eq("directionId", undefined)).take(COUNT_CAP);
    return placeOptions(
      rows.flatMap((r) => r.places?.split("|") ?? []),
      rows.flatMap((r) => r.countries ?? []),
    );
  },
});

// Operator upgrade. Each workspace runs the usual idempotent page chain, never a pass or a model call.
export const refreshAllRanks = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: 16 });
    for (const w of page.page) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId: w._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.roles.refreshAllRanks, { cursor: page.continueCursor });
    return { scheduled: page.page.length, more: !page.isDone };
  },
});

// Bring roles' rows in step with a workspace change, a single company, or a bounded company queue after bulk ratings.
// A targeted queue reads only the current company's by_company page and schedules one continuation, never a workspace
// posting scan or a burst of one scheduled job per selected company.
export const refreshRanks = internalMutation({
  args: { workspaceId: v.id("workspaces"), companyId: v.optional(v.id("companies")), companyIds: v.optional(v.array(v.id("companies"))), cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, companyId, companyIds, cursor }) => {
    if (companyIds && (companyIds.length > 50 || companyId)) throw new Error("Invalid company refresh queue.");
    if (companyIds && !companyIds.length) return;
    const current = companyId ?? companyIds?.[0];
    const rank = await ranker(ctx, workspaceId);
    const opts = { cursor: cursor ?? null, numItems: SYNC_PAGE };
    const page = current
      ? await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", current)).paginate(opts)
      : await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).paginate(opts);
    for (const p of page.page) if (p.workspaceId === workspaceId) await rank.sync(p);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, ...(companyIds ? { companyIds } : companyId ? { companyId } : {}), cursor: page.continueCursor });
    else if (companyIds && companyIds.length > 1) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyIds: companyIds.slice(1) });
  },
});

// One page of rankAgain, each its own write: each open role is marked in `rerank` and queued again (a role a worker
// holds is let go, so what it was working out from before is dropped), while keeping its existing `fit`, `sort` and
// Roles-page rows intact until new verdicts replace them. That way a failed, cancelled or out-of-credits pass never
// wipes existing rankings. The next page follows; the last starts a pass that reads no boards, or leaves the roles to
// the pass already running, whose workers take them from the queue.
export const rankAgainPage = internalMutation({
  args: { workspaceId: v.id("workspaces"), directionIds: v.array(v.id("items")), cursor: v.union(v.string(), v.null()), origin: v.optional(origin), staleOnly: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, directionIds, cursor, origin, staleOnly }) => {
    const ratings = await watchedRatings(ctx, workspaceId);
    const rank = await ranker(ctx, workspaceId, ratings);
    const { approved } = rank;
    const activeDirs = directionIds.filter((d) => approved.has(d));
    if (!activeDirs.length) return;
    // Targeted stale updates read straight from roleRanks's by_ranked index (instant even on 25,000+ posting
    // workspaces, instead of paging every posting before Activity shows the job).
    if (staleOnly) {
      const current = activeDirs[0];
      const changedAt = approved.get(current)!;
      const page = await ctx.db
        .query("roleRanks")
        .withIndex("by_ranked", (q) => q.eq("workspaceId", workspaceId).eq("directionId", current).lt("at", changedAt))
        .paginate({ cursor, numItems: RERANK_PAGE });
      for (const row of page.page) {
        if (row.state === "against") continue;
        const p = await ctx.db.get(row.postingId);
        if (!p || p.workspaceId !== workspaceId || p.closedAt !== undefined) continue;
        if (!p.sort && p.fitAt === undefined) continue;
        const at = standing(p, current).at;
        if (at === null || at >= changedAt) continue;
        const rerank = [...new Set([...(p.rerank ?? []), current])];
        const next = { ...p, rerank };
        const queue = ratings.has(p.companyId) ? await rank.step(next) : undefined;
        if (!queue) continue;
        await ctx.db.patch(p._id, { rerank, queue, claimedAt: undefined, claimedBy: undefined, failed: undefined });
      }
      if (!page.isDone) await ctx.scheduler.runAfter(0, internal.roles.rankAgainPage, { workspaceId, directionIds: activeDirs, cursor: page.continueCursor, origin, staleOnly: true });
      else if (activeDirs.length > 1) await ctx.scheduler.runAfter(0, internal.roles.rankAgainPage, { workspaceId, directionIds: activeDirs.slice(1), cursor: null, origin, staleOnly: true });
      else await startPass(ctx, workspaceId, origin, false);
      return;
    }
    const asked = new Set<string>(activeDirs);
    const page = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("closedAt", undefined)).paginate({ cursor, numItems: RERANK_PAGE });
    for (const p of page.page) {
      // Not ranked yet: the pass ranks it for every direction anyway.
      if (!p.sort && p.fitAt === undefined) continue;
      const rerank = [...new Set([...(p.rerank ?? []), ...(asked as Set<Id<"items">>)])];
      const next = { ...p, rerank };
      const queue = ratings.has(p.companyId) ? await rank.step(next) : undefined;
      if (!queue) continue;
      await ctx.db.patch(p._id, { rerank, queue, claimedAt: undefined, claimedBy: undefined, failed: undefined });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.roles.rankAgainPage, { workspaceId, directionIds: activeDirs, cursor: page.continueCursor, origin });
    else await startPass(ctx, workspaceId, origin, false);
  },
});

// Rank every open role (or only stale roles when `staleOnly` is set) again for one direction, several directions, or
// every approved direction. Existing verdicts stay intact until new ones replace them.
export async function rankAgainFor(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  origin: "you" | "automatic",
  directionId?: Id<"items"> | Id<"items">[],
  staleOnly?: boolean,
) {
  const approved = await directionTimes(ctx, workspaceId);
  const requested = Array.isArray(directionId) ? directionId : directionId ? [directionId] : null;
  if (requested) {
    if (!requested.length || requested.some((d) => !approved.has(d))) throw new ConvexError("Not found.");
  }
  const directionIds = requested ?? ([...approved.keys()] as Id<"items">[]);
  await ctx.scheduler.runAfter(0, internal.roles.rankAgainPage, { workspaceId, directionIds, cursor: null, origin, ...(staleOnly ? { staleOnly: true } : {}) });
}

export const rankAgain = mutation({
  args: { directionId: v.optional(v.id("items")), directionIds: v.optional(v.array(v.id("items"))), staleOnly: v.optional(v.boolean()) },
  handler: async (ctx, { directionId, directionIds, staleOnly }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const chosen = directionIds ?? (directionId ? [directionId] : undefined);
    await refuseWhileMerging(ctx, workspaceId, chosen);
    return rankAgainFor(ctx, workspaceId, "you", chosen, staleOnly);
  },
});

// Schedule a debounced background refresh after a direction changes, when autoAdapt is enabled.
export async function scheduleAutoAdapt(ctx: MutationCtx, workspaceId: Id<"workspaces">, directionId: Id<"items">, changedAt: number) {
  const settings = await settingsOf(ctx, workspaceId);
  if (!autoAdapts(settings)) return;
  await ctx.scheduler.runAfter(AUTO_ADAPT_DEBOUNCE_MS, internal.roles.autoAdaptDirection, { workspaceId, directionId, changedAt });
}

// Runs after AUTO_ADAPT_DEBOUNCE_MS when a direction changes. If the direction is still approved at that exact changedAt
// (no newer edit or undo superseded it), autoAdapt is still on, and the number of stale roles is within AUTO_ADAPT_MAX,
// quietly re-ranks only those stale roles for that direction while keeping existing scores visible.
export const autoAdaptDirection = internalMutation({
  args: { workspaceId: v.id("workspaces"), directionId: v.id("items"), changedAt: v.number() },
  handler: async (ctx, { workspaceId, directionId, changedAt }) => {
    const settings = await settingsOf(ctx, workspaceId);
    if (!autoAdapts(settings)) return { skipped: "off" as const };
    const d = await ctx.db.get(directionId);
    if (!d || d.workspaceId !== workspaceId || d.kind !== "direction" || d.status !== "approved") return { skipped: "missing" as const };
    if ((d.data.changedAt ?? d.at) !== changedAt) return { skipped: "superseded" as const };
    const choices = await roleChoices(ctx, workspaceId);
    const seen = new Map<string, CompanyFacts | undefined>();
    const companyOf = async (id: Id<"companies">) => {
      if (!seen.has(String(id))) seen.set(String(id), companyFacts(await ctx.db.get(id)));
      return seen.get(String(id));
    };
    const stale = await eligibleStaleCount(ctx, workspaceId, directionId, changedAt, AUTO_ADAPT_MAX, choices, companyOf);
    if (!stale.count) return { skipped: "fresh" as const };
    if (stale.more) return { skipped: "overCap" as const, count: stale.count };
    await rankAgainFor(ctx, workspaceId, "automatic", directionId, true);
    return { queued: stale.count };
  },
});

// Dismiss the stale-roles banner for these directions at their current changedAt (reappears only if edited again later).
export const dismissStale = mutation({
  args: { directionIds: v.array(v.id("items")) },
  handler: async (ctx, { directionIds }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const approved = await directionTimes(ctx, workspaceId);
    const row = await settingsOf(ctx, workspaceId);
    const kept = new Map((row?.staleDismissed ?? []).map((x) => [String(x.directionId), x.changedAt]));
    for (const id of directionIds) {
      const at = approved.get(String(id));
      if (at !== undefined) kept.set(String(id), at);
    }
    const staleDismissed = [...kept.entries()]
      .filter(([id]) => approved.has(id))
      .map(([id, changedAt]) => ({ directionId: id as Id<"items">, changedAt }));
    if (row) await ctx.db.patch(row._id, { staleDismissed });
    else await ctx.db.insert("discovery", { workspaceId, resolved: [], staleDismissed });
  },
});

// Whether judging counts how big a stretch a role is (rubric v2) or not (v1; roleRubric.ts). Applies to roles judged
// from now on; rankAgain judges the rest again under it.
export async function saveStretch(ctx: MutationCtx, workspaceId: Id<"workspaces">, on: boolean) {
  const row = await settingsOf(ctx, workspaceId);
  if (row) await ctx.db.patch(row._id, { stretch: on });
  else await ctx.db.insert("discovery", { workspaceId, resolved: [], stretch: on });
}

export const setStretch = mutation({
  args: { on: v.boolean() },
  handler: async (ctx, { on }) => saveStretch(ctx, (await requireWorkspace(ctx)).workspaceId, on),
});

// A ?role= link names a posting. Only a posting in this workspace may open the role and its pursuit.
export const find = query({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const key = ctx.db.normalizeId("postings", id);
    return key && (await getInWorkspace(ctx, workspaceId, key)) ? key : null;
  },
});

// One role for its own page: its details (each with where it came from), its brief, its full description (as read),
// how it was sorted and its verdict for each approved direction, best first, with what it states that's against
// their limits for that direction and its stretch (roleRubric.ts). Links: the posting, the board's own
// application page when it gives one, and the company's website.
export const get = query({
  args: { id: v.id("postings") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await ctx.db.get(id);
    if (!p || p.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const c = await ctx.db.get(p.companyId);
    const text = await textOf(ctx, id);
    const { inspect, saved } = await roleChoices(ctx, workspaceId);
    const { details, assess } = inspect(p, companyFacts(c));
    const { judged, unscored } = assess(saved);
    return {
      id: p._id,
      title: p.title,
      company: { id: p.companyId, name: c?.name ?? "", website: c && /^https?:\/\//i.test(c.websiteUrl ?? "") ? c.websiteUrl! : c?.domain ? `https://${c.domain}` : null },
      url: p.url,
      applyUrl: p.applyUrl ?? null,
      location: p.location ?? null,
      remote: p.remote,
      postedAt: p.postedAt ?? null,
      firstSeen: p.firstSeen,
      closedAt: p.closedAt ?? null,
      description: text?.text ?? null,
      hasDescription: p.descriptionAt ? !!p.hasDescription : null,
      manual: p.provider === "manual",
      details,
      brief: p.brief ? { job: p.brief.job, forYou: p.brief.forYou } : null,
      sort: p.sort ? { directionIds: p.sort.directionIds, method: p.sort.method, at: p.sort.at } : null,
      unscored: unscored.map(({ directionId, name, decision, results }) => ({ directionId, name, decision, conflictLimits: conflictLimitsOf(results) })),
      fit: judged.map(({ directionId, name, level, score, reason, decision, stale, results }) => ({
        directionId, name, level, score, reason, decision, stale, conflictLimits: conflictLimitsOf(results), stretch: p.fit?.find((f) => f.directionId === directionId)?.stretch ?? [],
      })),
      rating: p.rating?.value ?? null,
      ratingReason: p.rating?.reason ?? null,
    };
  },
});

// Their rating of a role, with the reason they gave for Not for me (optional), saved together. "no" sets it aside, kept:
// the Roles page leaves it out unless asked for; null restores it.
export const rate = mutation({
  args: { id: v.id("postings"), value: v.union(v.literal("interested"), v.literal("no"), v.null()), reason: v.optional(v.string()) },
  handler: async (ctx, { id, value, reason }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await ctx.db.get(id);
    if (!p || p.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const why = value === "no" ? reason?.trim() : undefined;
    const rating = value ? { value, at: Date.now(), ...(why ? { reason: why } : {}) } : undefined;
    await ctx.db.patch(id, { rating });
    await (await ranker(ctx, workspaceId)).sync({ ...p, rating });
  },
});

// ---- Scoring one role for a direction they chose (Score it for …) ----

// Score one role for one approved direction, whatever the sort said: one judging call, in Activity. A role they started
// a pursuit of for a direction it wasn't matched to gets its score, why, and what it means for them this way. Asking
// again while it's being scored returns that job.
export const score = mutation({
  args: { postingId: v.id("postings"), directionId: v.id("items") },
  handler: async (ctx, { postingId, directionId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const p = await ctx.db.get(postingId);
    if (!p || p.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    if (!(await directionTimes(ctx, workspaceId)).has(directionId)) throw new ConvexError("Not found.");
    const same = await pendingJobsOfKind(ctx, workspaceId, "roleFit").filter((q) => q.and(
      q.eq(q.field("args.postingId"), postingId), q.eq(q.field("args.directionId"), directionId),
    )).first();
    if (same) return same._id;
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "roleFit", args: { postingId, directionId }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// What scoring one role reads: what every judging call reads (judgeContext, and the roles they turned down), then the
// role for the one direction (postingInput); and where to look up its description when it hasn't been yet. Null when
// the role, or the direction's approval, is gone.
export const scoreInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), postingId: v.id("postings"), directionId: v.id("items") },
  handler: async (ctx, { workspaceId, postingId, directionId }) => {
    const p = await ctx.db.get(postingId);
    if (!p || p.workspaceId !== workspaceId) return null;
    const context = await judgeContext(ctx, workspaceId);
    if (!context.directions.some((d) => d.id === directionId)) return null;
    const c = await ctx.db.get(p.companyId);
    const board = c?.details?.board?.provider === p.provider ? c.details.board : null;
    return {
      ...context,
      turnedDown: await turnedDownRoles(ctx, workspaceId),
      postings: [await postingInput(ctx, p, [directionId])],
      lookUp: !p.descriptionAt && board ? { board, externalId: p.externalId, url: p.url } : null,
    };
  },
});

// One role's description, looked up to score it (a pass's workers save theirs with saveTexts). Kept only when it
// hasn't been looked up meanwhile; "" means the board had none.
export const saveText = internalMutation({
  args: { workspaceId: v.id("workspaces"), postingId: v.id("postings"), text: v.string(), postedAt: v.optional(v.number()), facts: v.optional(detailsValidator), at: v.number() },
  handler: async (ctx, { workspaceId, postingId, text, postedAt, facts, at }) => {
    const p = await ctx.db.get(postingId);
    if (!p || p.workspaceId !== workspaceId || p.descriptionAt) return;
    const row = await textOf(ctx, postingId);
    if (row && text) await ctx.db.patch(row._id, { text, clean: undefined });
    else if (text) await ctx.db.insert("postingTexts", { workspaceId, postingId, text });
    const patch = { descriptionAt: at, hasDescription: !!text || !!row, boardDetails: boardFacts(p.boardDetails, facts), ...(postedAt && !p.postedAt ? { postedAt } : {}) };
    await ctx.db.patch(postingId, patch);
    await (await ranker(ctx, workspaceId)).sync({ ...p, ...patch });
  },
});

// The verdict for the one direction scored, replacing any it had, with what its description says and its brief; its
// pursuit for that direction takes the score. A role never sorted stays waiting for the sort for the other directions
// (its fitAt unset: a verdict with no sort would otherwise read as one from before sorting, "none" for the rest).
export const saveScore = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    jobId: v.id("jobs"),
    rubric,
    directionAt: v.number(),
    result: v.object({
      id: v.id("postings"),
      judged: v.array(v.id("items")),
      fit: v.array(v.object({ directionId: v.id("items"), level, score: v.optional(v.number()), reason: v.string() })),
      stretch: v.array(v.string()),
      details: v.optional(detailsValidator),
      brief: v.optional(v.object({ job: v.string(), forYou: v.string() })),
    }),
  },
  handler: async (ctx, { workspaceId, jobId, rubric: judgedBy, directionAt, result }) => {
    await refuseCancelled(ctx, jobId);
    const p = await ctx.db.get(result.id);
    const rank = await ranker(ctx, workspaceId);
    const dir = result.judged[0];
    if (!p || p.workspaceId !== workspaceId || !dir || !rank.approved.has(dir)) return null;
    const f = result.fit.find((x) => x.directionId === dir);
    const verdict = {
      directionId: dir, level: f?.level ?? ("none" as const), ...(f ? { reason: f.reason } : {}), ...(f?.score !== undefined ? { score: f.score } : {}), method: "model" as const,
      directionAt, rubric: judgedBy, ...(f && result.stretch.length ? { stretch: result.stretch } : {}),
    };
    const at = Date.now();
    const next = {
      ...p,
      fit: [...(p.fit ?? []).filter((x) => x.directionId !== dir), verdict],
      ...(p.sort || p.fitAt !== undefined ? { fitAt: at } : {}),
      ...(result.details ? { details: { ...result.details, at } } : {}),
      ...(result.brief ? { brief: { ...result.brief, at } } : {}),
    };
    await ctx.db.patch(p._id, { fit: next.fit, fitAt: next.fitAt, details: next.details, brief: next.brief });
    await rank.sync(next);
    for (const pursuit of await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", p._id)).collect())
      if (pursuit.directionId === dir) await ctx.db.patch(pursuit._id, { level: verdict.level, score: verdict.score });
    return { level: verdict.level, score: verdict.score ?? null };
  },
});

// Score it for …: the role's description first when it hasn't been looked up, then one judging call for the one
// direction, paid from their AI budget like any judging call ("role fit").
export async function runRoleFit(ctx: ActionCtx, job: Doc<"jobs">) {
  const ws = job.workspaceId;
  const args = { workspaceId: ws, postingId: job.args.postingId as Id<"postings">, directionId: job.args.directionId as Id<"items"> };
  let input = await ctx.runQuery(internal.roles.scoreInput, args);
  if (input?.lookUp) {
    const d = await readDescription(input.lookUp.board, input.lookUp);
    await ctx.runMutation(internal.roles.saveText, { ...args, text: d?.text ?? "", ...(d?.postedAt ? { postedAt: d.postedAt } : {}), ...(d?.facts ? { facts: d.facts } : {}), at: Date.now() });
    input = await ctx.runQuery(internal.roles.scoreInput, args);
  }
  if (!input) throw new ConvexError("That role or direction is no longer there.");
  const { results } = await judgeCall(ctx, ws, input, "role fit");
  const directionAt = input.times.find((t) => t.id === args.directionId)?.changedAt ?? Date.now();
  return ctx.runMutation(internal.roles.saveScore, { workspaceId: ws, jobId: job._id, rubric: input.rubric, directionAt, result: results[0] });
}

// Read one company's board and save what's on it. Returns whether the board could be read.
async function readCompany(ctx: ActionCtx, job: Doc<"jobs">, c: { id: Id<"companies">; board: Board }, searchTitles: readonly string[], apolloJobs: ApolloJobs) {
  const at = Date.now();
  const scope = { workspaceId: job.workspaceId, companyId: c.id };
  const write = { ...scope, jobId: job._id };
  let r: Read | null;
  if (c.board.provider === "apollo") r = (await apolloJobs?.(c.board.slug)) ?? null;
  else if (c.board.provider === "careersite") {
    // A career site is read in part: its roles saved before are checked again, and the ones gone are closed.
    const known = await ctx.runQuery(internal.roles.openOnSite, scope);
    const site = await careerSite(c.board, searchTitles, known);
    const gone = known.filter((k) => site.gone?.includes(k.externalId)).map((k) => k.id);
    if (gone.length) await ctx.runMutation(internal.roles.closeGone, { ...write, postingIds: gone, at });
    r = site.read;
  } else r = await readBoard(c.board, searchTitles);
  if (!r) {
    await ctx.runMutation(internal.roles.failRead, { ...write, at });
    return false;
  }
  for (let cursor: string | null = null, done = false; !done; )
    ({ cursor, isDone: done } = await ctx.runMutation(internal.roles.indexCompany, { ...write, cursor }));
  const jobs = r.jobs
    .filter((j) => j.title && j.url && j.externalId)
    .map((j) => ({
      externalId: j.externalId, title: j.title, url: j.url, remote: j.remote, ...(j.applyUrl ? { applyUrl: j.applyUrl } : {}), ...(j.location ? { location: j.location } : {}), ...(j.postedAt ? { postedAt: j.postedAt } : {}),
      ...(j.description !== undefined ? { description: j.description } : {}), ...(j.facts ? { facts: j.facts } : {}),
    }));
  let touched: Id<"postings">[] = [];
  for (let i = 0; i < jobs.length; i += SAVE_CHUNK)
    touched = await ctx.runMutation(internal.roles.saveJobs, { ...write, provider: r.board.provider, jobs: jobs.slice(i, i + SAVE_CHUNK), touched, at });
  const complete = completeListing(r.jobs.length, r.total, r.searched);
  if (complete)
    for (let cursor: string | null = null, done = false; !done; )
      ({ cursor, isDone: done } = await ctx.runMutation(internal.roles.closeUnseen, { ...write, at, cursor }));
  const counted = jobs.map((j) => ({
    title: j.title, url: j.url, remote: j.remote, ...(j.location ? { location: j.location } : {}),
    ...(j.facts?.setup || j.facts?.locations ? { facts: { setup: j.facts.setup, locations: j.facts.locations } } : {}),
  }));
  await ctx.runMutation(internal.roles.finishRead, { ...write, jobs: counted, complete, read: touched.length, ...(r.total !== undefined ? { total: r.total } : {}), ...(r.searched ? { searched: true } : {}), at });
  return true;
}

export async function runRoles(ctx: ActionCtx, job: Doc<"jobs">) {
  const ws = job.workspaceId;
  const since: number = typeof job.args?.since === "number" ? job.args.since : job._creationTime;
  const boards = job.args?.boards !== false;
  // An operator's pass for some companies only: their boards, descriptions, sorting and judging, nothing else.
  const only: Id<"companies">[] | undefined = Array.isArray(job.args?.only) ? job.args.only : undefined;
  const scope = { workspaceId: ws, since, ...(only ? { only } : {}) };
  if (await ctx.runQuery(internal.roles.stopped, { workspaceId: ws, since })) return { stopped: true };
  const { batch, remaining, titles, useApollo } = await ctx.runQuery(internal.roles.todo, { ...scope, boards });
  if (batch.length) {
    const apolloJobs = useApollo ? apolloJobsFor(ctx, job) : null;
    let read = 0;
    await pool(batch, 5, async (c) => {
      await stopIfCancelled(ctx, job._id);
      if (await readCompany(ctx, job, c, titles, apolloJobs)) read++;
    });
    await ctx.runMutation(internal.roles.next, { ...scope, boards, origin: job.origin, after: job._id });
    return { companies: batch.length, read, companiesLeft: remaining - batch.length };
  }
  // Boards read: companies whose matching roles changed have their fit judged again (enrich.refreshFit); descriptions,
  // sorting and judging go to the workers.
  await ctx.runMutation(internal.enrich.refreshFit, { workspaceId: ws });
  while (!(await ctx.runMutation(internal.roles.clearClosedQueues, { workspaceId: ws }))) { /* another bounded page */ }
  const queued = { text: 0, sort: 0, judge: 0 };
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: { text: number; sort: number; judge: number; isDone: boolean; cursor: string } = await ctx.runMutation(internal.roles.plan, { ...scope, cursor });
    for (const step of STEPS) queued[step] += page[step];
    ({ cursor, isDone: done } = page);
  }
  if (!queued.text && !queued.sort && !queued.judge) return end(ctx, job, scope, boards);
  // Circuit breaker: an unattended automatic daily pass should never silently spend AI credits on a sudden backlog of
  // thousands of roles (e.g. after a limit or code change). Pause before spawning any AI workers until the user resumes.
  const aiQueued = queued.text + queued.sort + queued.judge;
  if (job.origin === "automatic" && !job.args?.approved && aiQueued > AUTO_AI_CAP) {
    throw new ConvexError({ code: BUDGET_REACHED, service: "openrouter", message: autoCapMessage(aiQueued) } satisfies BudgetReached);
  }
  // A missing model choice fails the pass once, with its plain message, rather than every worker on every role.
  if (queued.sort) await modelFor(ctx, ws, "roleSort");
  if (queued.sort || queued.judge) await modelFor(ctx, ws, "companies");
  const started = Date.now();
  for (let i = 0; i < WORKERS; i++) await ctx.scheduler.runAfter(i * STAGGER_MS, internal.roles.work, { workspaceId: ws, since, worker: `${job._id}:${i}`, until: started + WORK_MS, jobId: job._id, origin: job.origin });
  while (Date.now() < started + WORK_MS) {
    await sleep(POLL_MS);
    const left = await ctx.runQuery(internal.roles.progress, { workspaceId: ws, since, jobId: job._id });
    if (left.stopped) return { stopped: true };
    if (!left.text && !left.sort && !left.judge) return end(ctx, job, scope, boards);
    // The budget refused an AI call: once the descriptions are in and no AI call is still running (what those cost is
    // known), the pass pauses with why, and picks up again when the budget allows (raised, or the month's reset).
    if (left.refused && !left.text && !left.running) throw new ConvexError({ code: BUDGET_REACHED, service: "openrouter", message: left.refused } satisfies BudgetReached);
    // Failing again and again for reasons that aren't about any role: stop the workers and fail with the reason.
    if (left.problems && left.problems.count >= MAX_PROBLEMS) {
      await ctx.runMutation(internal.roles.halt, { workspaceId: ws });
      throw new Error(`Roles stopped after ${left.problems.count} failures: ${left.problems.error}`);
    }
  }
  // Time's up for this run and its workers; the next run starts fresh ones for what's left.
  await ctx.runMutation(internal.roles.next, { ...scope, boards, origin: job.origin, after: job._id });
  return { handedOver: true, ...(await ctx.runQuery(internal.roles.progress, { workspaceId: ws, since, jobId: job._id })) };
}

// A pass's work is done: what it did, unless a board someone asked to check meanwhile needs another run first.
async function end(ctx: ActionCtx, job: Doc<"jobs">, scope: { workspaceId: Id<"workspaces">; since: number; only?: Id<"companies">[] }, boards: boolean) {
  if (await ctx.runMutation(internal.roles.finish, { ...scope, jobId: job._id, boards, origin: job.origin })) return { handedOver: true };
  return outcomeOf(ctx, scope);
}

// What the pass did, added up a page of roles at a time.
async function outcomeOf(ctx: ActionCtx, scope: { workspaceId: Id<"workspaces">; since: number; only?: Id<"companies">[] }) {
  const total = { sorted: 0, sortedOut: 0, judged: 0, setAside: 0, error: null as string | null };
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: typeof total & { isDone: boolean; cursor: string } = await ctx.runQuery(internal.roles.outcome, { ...scope, cursor });
    total.sorted += page.sorted;
    total.sortedOut += page.sortedOut;
    total.judged += page.judged;
    total.setAside += page.setAside;
    total.error ??= page.error;
    ({ cursor, isDone: done } = page);
  }
  const { setAside, error, ...rest } = total;
  return { ...rest, ...(setAside ? { setAside, error } : {}) };
}

// Whether a pass that started at `since` was stopped.
export const stopped = internalQuery({
  args: { workspaceId: v.id("workspaces"), since: v.number() },
  handler: (ctx, { workspaceId, since }) => isStopped(ctx, workspaceId, since),
});

// Stop the pass that's running: its workers stop at their next claim.
export const halt = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const row = await settingsOf(ctx, workspaceId);
    if (row) await ctx.db.patch(row._id, { rolesStoppedAt: Date.now() });
    else await ctx.db.insert("discovery", { workspaceId, resolved: [], rolesStoppedAt: Date.now() });
  },
});

// ---- Trying a rubric (roleRubric.ts) on a sample of roles before it's applied ----

// Judged roles listed for all directions together that a comparison picks from at random: the first this many, best first.
const SAMPLE_POOL = 8000;

// The roles a comparison picks from, beyond those they rated: the best `sample` for each approved direction, as its
// Roles page lists them (top), and the judged roles listed for all directions together (listed).
export const rubricPool = internalQuery({
  args: { workspaceId: v.id("workspaces"), sample: v.number() },
  handler: async (ctx, { workspaceId, sample }) => {
    const judged = (directionId: Id<"items"> | undefined) =>
      ctx.db.query("roleRanks").withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", directionId).eq("state", "judged")).order("desc");
    const top: Id<"postings">[] = [];
    for (const d of await itemsOf(ctx, workspaceId, "direction", "approved")) top.push(...(await judged(d._id).take(sample)).map((r) => r.postingId));
    return { top, listed: (await judged(undefined).take(SAMPLE_POOL)).map((r) => r.postingId) };
  },
});

// One page of their roles, open or closed, that they rated (Interested or Not for me) and that have a verdict.
export const ratedRoles = internalQuery({
  args: { workspaceId: v.id("workspaces"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { workspaceId, cursor }) => {
    const page = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).paginate({ cursor, numItems: PAGE });
    return { ids: page.page.filter((p) => p.rating && p.fit?.length).map((p) => p._id), isDone: page.isDone, cursor: page.continueCursor };
  },
});

// What a comparison judges for some roles: as judgeInput, but under the rubric asked for and for every approved
// direction each has a verdict for; and those verdicts (old), to set beside the new ones.
export const compareInput = internalQuery({
  args: { workspaceId: v.id("workspaces"), rubric, ids: v.array(v.id("postings")) },
  handler: async (ctx, { workspaceId, rubric: asked, ids }) => {
    const context = await judgeContext(ctx, workspaceId, asked);
    const approved = new Set(context.directions.map((d) => String(d.id)));
    const postings = [];
    const old = [];
    for (const id of ids) {
      const p = await ctx.db.get(id);
      const live = p?.workspaceId === workspaceId ? (p.fit ?? []).filter((f) => approved.has(f.directionId)) : [];
      if (!p || !live.length) continue;
      postings.push(await postingInput(ctx, p, live.map((f) => f.directionId)));
      old.push(...live.map((f) => ({ postingId: p._id, directionId: f.directionId, level: f.level, ...(f.score !== undefined ? { score: f.score } : {}), ...(f.reason ? { reason: f.reason } : {}) })));
    }
    return { ...context, postings, old };
  },
});

export const startRubricRun = internalMutation({
  args: { workspaceId: v.id("workspaces"), rubric, sample: v.number() },
  handler: (ctx, args) => ctx.db.insert("rubricRuns", { ...args, at: Date.now(), status: "running", rows: [] }),
});

// Rows a comparison judged, what they cost and how many roles failed (with the last error), added to it; with a
// status, it's over.
export const saveRubricRun = internalMutation({
  args: {
    runId: v.id("rubricRuns"), rows: v.array(compareRow), costUsd: v.number(), failed: v.number(), error: v.optional(v.string()),
    batch: v.optional(v.id("postings")),
    status: v.optional(v.union(v.literal("done"), v.literal("failed"))),
  },
  handler: async (ctx, { runId, rows, batch, costUsd, failed, error, status }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.status !== "running") return;
    const { workspaceId } = run;
    if (batch && await ctx.db.query("rubricPages").withIndex("by_batch", (q) =>
      q.eq("workspaceId", workspaceId).eq("runId", runId).eq("batch", batch)).first()) return;
    let archivedRows = run.archivedRows ?? 0;
    // A pre-upgrade run may have a full inline prefix. Save it once with the next batch, even on finalization.
    for (const prefix of [run.rows, rows]) {
      for (const page of pagesOf(prefix, 64)) {
        fitsPage(page, "A rubric result was too long to save.");
        await ctx.db.insert("rubricPages", { workspaceId, runId, start: archivedRows, rows: page, batch });
        batch = undefined;
        archivedRows += page.length;
      }
    }
    if (batch) await ctx.db.insert("rubricPages", { workspaceId, runId, start: -1, rows: [], batch });
    await ctx.db.patch(runId, { rows: [], archivedRows, costUsd: (run.costUsd ?? 0) + costUsd, failed: (run.failed ?? 0) + failed, ...(error ? { error } : {}), ...(status ? { status } : {}) });
  },
});

// Judge a sample of a workspace's roles under a rubric, keeping each new verdict beside the live one (rubricRuns) and
// never touching the live ones: every role they rated, the best `sample` per approved direction, and `sample` more at
// random among the other judged roles listed. As many calls at once as a pass has workers. Read it with rubricRun;
// admin:applyRubric applies a rubric.
export const compareRubric = internalAction({
  args: { workspaceId: v.id("workspaces"), rubric, sample: v.optional(v.number()) },
  handler: async (ctx, { workspaceId, rubric: asked, sample = 30 }): Promise<Id<"rubricRuns">> => {
    const ids = new Set<Id<"postings">>();
    for (let cursor: string | null = null, done = false; !done; ) {
      const page: { ids: Id<"postings">[]; isDone: boolean; cursor: string } = await ctx.runQuery(internal.roles.ratedRoles, { workspaceId, cursor });
      for (const id of page.ids) ids.add(id);
      ({ cursor, isDone: done } = page);
    }
    const { top, listed } = await ctx.runQuery(internal.roles.rubricPool, { workspaceId, sample });
    for (const id of top) ids.add(id);
    const rest = listed.filter((id) => !ids.has(id));
    for (let i = 0; i < sample && rest.length; i++) ids.add(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
    const runId = await ctx.runMutation(internal.roles.startRubricRun, { workspaceId, rubric: asked, sample });
    let judged = 0;
    await pool(chunks([...ids], JUDGE_BATCH), WORKERS, async (batch) => {
      try {
        const input = await ctx.runQuery(internal.roles.compareInput, { workspaceId, rubric: asked, ids: batch });
        const { results, costUsd } = await judgeCall(ctx, workspaceId, input, "rubric comparison");
        const rows = input.old.map((o) => {
          const r = results.find((x) => x.id === o.postingId);
          const f = r?.fit.find((x) => x.directionId === o.directionId);
          return {
            postingId: o.postingId, directionId: o.directionId, oldLevel: o.level, ...(o.score !== undefined ? { oldScore: o.score } : {}), ...(o.reason ? { oldReason: o.reason } : {}),
            newLevel: f?.level ?? ("none" as const), ...(f?.score !== undefined ? { newScore: f.score } : {}), ...(f ? { newReason: f.reason } : {}), stretch: f ? (r?.stretch ?? []) : [],
          };
        });
        await retryConflicts(() => ctx.runMutation(internal.roles.saveRubricRun, { runId, batch: batch[0], rows, costUsd, failed: 0 }));
        judged += input.postings.length;
      } catch (e) {
        await retryConflicts(() => ctx.runMutation(internal.roles.saveRubricRun, { runId, batch: batch[0], rows: [], costUsd: 0, failed: batch.length, error: messageOf(e) }));
      }
    });
    await retryConflicts(() => ctx.runMutation(internal.roles.saveRubricRun, { runId, rows: [], costUsd: 0, failed: 0, status: judged || !ids.size ? "done" : "failed" }));
    return runId;
  },
});

// Page by absolute row number so that a tail moving to storage while the run is in progress never repeats rows.
export const rubricPage = internalQuery({
  args: { workspaceId: v.id("workspaces"), runId: v.optional(v.id("rubricRuns")), start: v.number() },
  handler: async (ctx, { workspaceId, runId, start }) => {
    const run = runId ? await ctx.db.get(runId) : await ctx.db.query("rubricRuns").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").first();
    if (!run || run.workspaceId !== workspaceId) throw new ConvexError("Not found.");
    const archived = run.archivedRows ?? 0;
    const page = start < archived ? await ctx.db.query("rubricPages").withIndex("by_run", (q) =>
      q.eq("workspaceId", workspaceId).eq("runId", run._id).gte("start", 0).lte("start", start)).order("desc").first() : null;
    if (start < archived && !page) throw new ConvexError("Couldn’t read this rubric comparison.");
    const offset = start - (page?.start ?? archived);
    const batch = (page?.rows ?? run.rows).slice(offset, offset + 64);
    if (!batch.length && start < archived + run.rows.length) throw new ConvexError("Couldn’t read this rubric comparison.");
    const names = new Map((await itemsOf(ctx, workspaceId, "direction", "approved")).map((d) => [String(d._id), d.data.name]));
    const companies = new Map<string, string>();
    const roles = new Map<string, { title: string; company: string; rating: "interested" | "no" | null }>();
    for (const id of new Set(batch.map((r) => r.postingId))) {
      const p = await getInWorkspace(ctx, workspaceId, id);
      if (p && !companies.has(p.companyId)) companies.set(p.companyId, (await getInWorkspace(ctx, workspaceId, p.companyId))?.name ?? "");
      roles.set(id, { title: p?.title ?? "", company: p ? companies.get(p.companyId)! : "", rating: p?.rating?.value ?? null });
    }
    const rows = batch.map((r) => ({ ...roles.get(r.postingId)!, direction: names.get(r.directionId) ?? "", change: scoreChange(r), ...r }));
    return {
      header: { id: run._id, rubric: run.rubric, at: run.at, status: run.status, sample: run.sample, failed: run.failed ?? 0, costUsd: run.costUsd ?? 0, error: run.error ?? null },
      rows, total: archived + run.rows.length,
    };
  },
});

// Keep the global figures and largest movements over the whole run. Page the unbounded rated detail by count and
// bytes; rubricPage also exposes every single row, including unrated roles, without loading the entire run.
type RubricResult = CompareRow & { title: string; company: string; rating: "interested" | "no" | null; direction: string; change: number | null };
type RubricPage = {
  header: { id: Id<"rubricRuns">; rubric: Rubric; at: number; status: Doc<"rubricRuns">["status"]; sample: number; failed: number; costUsd: number; error: string | null };
  rows: RubricResult[];
  total: number;
};
export const rubricRun = internalAction({
  args: { workspaceId: v.id("workspaces"), runId: v.optional(v.id("rubricRuns")), top: v.optional(v.number()), ratedFrom: v.optional(v.number()) },
  handler: async (ctx, { workspaceId, runId, top = 10, ratedFrom = 0 }) => {
    const roles = new Set<string>();
    const scores: Pick<RubricResult, "oldLevel" | "oldScore" | "newLevel" | "newScore" | "rating">[] = [];
    const rated: RubricResult[] = [];
    let drops: RubricResult[] = [];
    let rises: RubricResult[] = [];
    let count = 0, bytes = 0, start = 0;
    const first: RubricPage = await ctx.runQuery(internal.roles.rubricPage, { workspaceId, runId, start });
    let page = first;
    for (;;) {
      for (const row of page.rows) {
        if (scores.length === first.total) break;
        roles.add(row.postingId);
        const { oldLevel, oldScore, newLevel, newScore, rating } = row;
        scores.push({ oldLevel, oldScore, newLevel, newScore, rating });
        if (rating) count++;
        if (rating && count === ratedFrom + rated.length + 1 && rated.length < 100) {
          const size = getConvexSize(row);
          if (!rated.length || bytes + size <= 1024 * 1024) {
            rated.push(row);
            bytes += size;
          }
        }
        if (row.change !== null && row.change < 0) drops.push(row);
        if (row.change !== null && row.change > 0) rises.push(row);
      }
      drops = drops.sort((a, b) => a.change! - b.change!).slice(0, top);
      rises = rises.sort((a, b) => b.change! - a.change!).slice(0, top);
      start += page.rows.length;
      if (start >= first.total) break;
      page = await ctx.runQuery(internal.roles.rubricPage, { workspaceId, runId: first.header.id, start });
    }
    if (getConvexSize(drops) + getConvexSize(rises) > 8 * 1024 * 1024) throw new ConvexError("Request fewer movements with top, or read the rows with rubricPage.");
    return {
      ...first.header, roles: roles.size, all: compareSummary(scores),
      interested: compareSummary(scores.filter((r) => r.rating === "interested")),
      notForMe: compareSummary(scores.filter((r) => r.rating === "no")),
      rated, nextRated: count > ratedFrom + rated.length ? ratedFrom + rated.length : null, drops, rises,
    };
  },
});
