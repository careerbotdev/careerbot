import { internal } from "./_generated/api";
import { v } from "convex/values";
import { aiTask, reasoningLevel } from "./aiTasks";
import { saveDefault, saveTask } from "./aiSettings";
import { modelFor } from "./aiSettings";
import { isKind, itemStatus } from "./itemShapes";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { publicHost, publicRedirect, publicUrl, viaReader } from "./boards";
import { addCoverage, type CoverageTotals, coverageOf, noCoverage } from "./boardFinder";
import { braveKeyFor } from "./braveKey";
import { cleanCompanyIndustry, cleanCompanySize, directionTitles, readCompany, startPass, workAreaOf } from "./enrich";
import { refreshesFit } from "./discovery";
import { ACTIVITIES, countryCode, INDUSTRIES, SIZES } from "./limitBuckets";
import { chatJson, withBackoff } from "./metering";
import { orNull, replyOf, string, strings } from "./replyJson";
import { cleanDetails } from "./roleDetails";
import { screenCompanies } from "./screening";
import { rankAgainFor, ranker, saveStretch } from "./roles";
import { rubric } from "./roleRubric";
import { oneRolePerJob } from "./roleMerge";
import { tallyApproval } from "./tallies";
import { ensureWorkspace } from "./workspaces";
import { rememberPosting } from "./postingCrawls";
import { jobsOfKind } from "./jobQueries";

// Operator-only fixes, run with `npx convex run admin:<name>`. Never callable from a client.

export const setNarrativeKind = internalMutation({
  args: { id: v.id("narratives"), kind: v.union(v.literal("career"), v.literal("goals"), v.literal("note")) },
  handler: async (ctx, { id, kind }) => {
    await ctx.db.patch(id, { kind });
  },
});

export const deleteNarrative = internalMutation({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }) => {
    const versions = await ctx.db.query("narrativeVersions").withIndex("by_narrative", (q) => q.eq("narrativeId", id)).collect();
    for (const x of versions) await ctx.db.delete(x._id);
    await ctx.db.delete(id);
  },
});

export const setItemStatus = internalMutation({
  args: { id: v.id("items"), status: itemStatus },
  handler: async (ctx, { id, status }) => {
    await ctx.db.patch(id, { status });
  },
});

export const setFactText = internalMutation({
  args: { id: v.id("items"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const item = await ctx.db.get(id);
    if (!item || !isKind("fact")(item)) throw new Error("Not a fact.");
    await ctx.db.patch(id, { data: { ...item.data, text, edited: true }, status: "approved" });
    await tallyApproval(ctx, item, "approved");
  },
});

// Operator: a job with more than one role in a workspace's record keeps one (roleMerge.ts), as approving does now.
// `proposed`: on the person's say-so, roles waiting for review for a job already in the record join it too.
export const mergeRoles = internalMutation({
  args: { workspaceId: v.id("workspaces"), proposed: v.optional(v.boolean()) },
  handler: (ctx, { workspaceId, proposed }) => oneRolePerJob(ctx, workspaceId, { proposed }),
});

export const deleteItem = internalMutation({
  args: { id: v.id("items") },
  handler: async (ctx, { id }) => {
    await ctx.db.delete(id);
  },
});

export const setSuggestion = internalMutation({
  args: { id: v.id("items"), text: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { id, text, note }) => {
    const item = await ctx.db.get(id);
    if (!item || !(isKind("fact")(item) || isKind("insight")(item))) throw new Error("Not a fact or insight.");
    await ctx.db.patch(id, { data: { ...item.data, suggestion: { text, note, at: Date.now() } } });
  },
});

// Operator: a workspace's default model (aiSettings.setDefault). Tasks with their own choice keep it.
export const setAiChoice = internalMutation({
  args: { workspaceId: v.id("workspaces"), model: v.string(), reasoning: v.optional(reasoningLevel) },
  handler: async (ctx, { workspaceId, model, reasoning }) => {
    await saveDefault(ctx, workspaceId, model, reasoning);
  },
});

export const setAiTask = internalMutation({
  args: { workspaceId: v.id("workspaces"), task: aiTask, model: v.string(), reasoning: v.optional(reasoningLevel) },
  handler: async (ctx, { workspaceId, task, model, reasoning }) => {
    await saveTask(ctx, workspaceId, task, model, reasoning);
  },
});

// Operator: start a goals read for a workspace's goals narrative (same job the "Read my goals" button starts).
export const startGoals = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const n = await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", "goals")).first();
    if (!n) throw new Error("No goals narrative.");
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "goals", args: { narrativeId: n._id, version: n.version }, status: "queued", origin: "automatic" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Operator: start a record-wide job for a workspace (same job its page button starts).
export const startJob = internalMutation({
  args: { workspaceId: v.id("workspaces"), kind: v.union(v.literal("insights"), v.literal("followups"), v.literal("resume"), v.literal("directions"), v.literal("enrich"), v.literal("discover"), v.literal("roles"), v.literal("project"), v.literal("skills")), args: v.optional(v.any()) },
  handler: async (ctx, { workspaceId, kind, args }) => {
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind, args: args ?? { why: "operator" }, status: "queued", origin: "automatic" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Operator: add a narrative, save a new version, or read one, the same way the page does. Used for trial runs.
export const addNarrative = internalMutation({
  args: { workspaceId: v.id("workspaces"), title: v.string(), body: v.string() },
  handler: async (ctx, { workspaceId, title, body }) => {
    const id = await ctx.db.insert("narratives", { workspaceId, kind: "career", title, body, version: 1, updatedAt: Date.now() });
    await ctx.db.insert("narrativeVersions", { workspaceId, narrativeId: id, version: 1, title, body, at: Date.now() });
    return id;
  },
});

export const saveNarrative = internalMutation({
  args: { id: v.id("narratives"), body: v.string() },
  handler: async (ctx, { id, body }) => {
    const n = (await ctx.db.get(id))!;
    const version = n.version + 1;
    await ctx.db.patch(id, { body, version, updatedAt: Date.now() });
    await ctx.db.insert("narrativeVersions", { workspaceId: n.workspaceId, narrativeId: id, version, title: n.title, body, at: Date.now() });
    return version;
  },
});

export const readNarrative = internalMutation({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }) => {
    const n = (await ctx.db.get(id))!;
    const done = (await jobsOfKind(ctx, n.workspaceId, "extract")
      .filter((q) => q.and(q.eq(q.field("args.narrativeId"), id), q.eq(q.field("status"), "done"))).collect())
      .map((j) => j.args.version as number);
    const fromVersion = done.length ? Math.max(...done) : undefined;
    const jobId = await ctx.db.insert("jobs", { workspaceId: n.workspaceId, kind: "extract", args: { narrativeId: id, version: n.version, again: false, fromVersion }, status: "queued", origin: "automatic" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Operator: remove a trial narrative and everything read from it.
export const purgeNarrative = internalAction({
  args: { id: v.id("narratives") },
  handler: async (ctx, { id }): Promise<number> => {
    let removed = 0;
    let cursor: string | null = null;
    let versions = false;
    while (true) {
      const page: { removed: number; cursor: string | null } = await ctx.runMutation(internal.admin.purgePage, { id, cursor, versions });
      removed += page.removed;
      cursor = page.cursor;
      if (cursor !== null) continue;
      if (versions) return removed;
      versions = true;
    }
  },
});

export const purgePage = internalMutation({
  args: { id: v.id("narratives"), cursor: v.union(v.string(), v.null()), versions: v.boolean() },
  handler: async (ctx, { id, cursor, versions }) => {
    const n = await ctx.db.get(id);
    if (!n) return { removed: 0, cursor: null };
    const opts = { cursor, numItems: 100, maximumBytesRead: 2 * 1024 * 1024 };
    if (versions) {
      const page = await ctx.db.query("narrativeVersions").withIndex("by_narrative", (q) => q.eq("narrativeId", id)).paginate(opts);
      for (const row of page.page) if (row.workspaceId === n.workspaceId) await ctx.db.delete(row._id);
      if (page.isDone) await ctx.db.delete(id);
      return { removed: 0, cursor: page.isDone ? null : page.continueCursor };
    }
    const page = await ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", n.workspaceId)).paginate(opts);
    let removed = 0;
    for (const item of page.page) {
      if (!item.sources.some((s) => s.narrativeId === id)) continue;
      await tallyApproval(ctx, item, null);
      await ctx.db.delete(item._id);
      removed++;
    }
    return { removed, cursor: page.isDone ? null : page.continueCursor };
  },
});

// Operator: a fresh workspace for a fictional test persona (scripts/personas.ts), owned by a user made for it. No one
// signs in as that user; the script acts as it through `convex run --identity`.
export const createTrialWorkspace = internalMutation({
  args: { name: v.string(), email: v.string() },
  handler: async (ctx, { name, email }) => {
    const userId = await ctx.db.insert("users", { name, email });
    const workspaceId = await ensureWorkspace(ctx, userId);
    await ctx.db.patch(workspaceId, { name });
    return { userId, workspaceId };
  },
});

// Operator: a role posting given as text, at a company added by hand, for test personas (scripts/personas.ts). The
// company has no job board, so no roles pass reads one for it or closes the role; the provider is nominal. Rate the
// company (enrich.rate) for its roles to be ranked.
export const addTrialPosting = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    company: v.object({ name: v.string(), domain: v.string() }),
    title: v.string(),
    location: v.optional(v.string()),
    remote: v.boolean(),
    url: v.string(),
    text: v.string(),
  },
  handler: async (ctx, { workspaceId, company, title, location, remote, url, text }) => {
    const at = Date.now();
    const existing = await ctx.db.query("companies").withIndex("by_workspace_domain", (q) => q.eq("workspaceId", workspaceId).eq("domain", company.domain)).first();
    const companyId =
      existing?._id ??
      (await ctx.db.insert("companies", { workspaceId, name: company.name, domain: company.domain, websiteUrl: `https://${company.domain}`, found: [{ via: "hand", at }], at }));
    const postingId = await ctx.db.insert("postings", {
      workspaceId, companyId, provider: "greenhouse", externalId: url, url, title, location, remote,
      descriptionAt: at, hasDescription: true, firstSeen: at,
    });
    await rememberPosting(ctx, (await ctx.db.get(postingId))!, at);
    await ctx.db.insert("postingTexts", { workspaceId, postingId, text: text.slice(0, 8000) });
    return { companyId, postingId };
  },
});

// Operator: read a test persona's repository, given as its README, with the same project read a GitHub repository
// gets (projects.runProject), for test personas (scripts/personas.ts), which have no GitHub App to read through.
export const readTrialProject = internalMutation({
  args: { workspaceId: v.id("workspaces"), repo: v.string(), readme: v.string() },
  handler: async (ctx, { workspaceId, repo, readme }) => {
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "project", args: { repo, trial: { readme } }, status: "queued", origin: "you" });
    await ctx.scheduler.runAfter(0, internal.jobs.run, { jobId });
    return jobId;
  },
});

// Operator: set a workspace's companies you like (websites, each with whether searches find more like it), replacing
// the list.
export const setLikes = internalMutation({
  args: { workspaceId: v.id("workspaces"), likes: v.array(v.object({ domain: v.string(), name: v.optional(v.string()), like: v.boolean() })) },
  handler: async (ctx, { workspaceId, likes }) => {
    const row = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    if (row) await ctx.db.patch(row._id, { likes, seeds: undefined, named: undefined });
    else await ctx.db.insert("discovery", { workspaceId, likes, resolved: [] });
  },
});

// Operator: screen a workspace's companies now (same step discovery runs at the end).
export const screenNow = internalAction({
  args: { workspaceId: v.id("workspaces") },
  handler: (ctx, { workspaceId }): Promise<{ byRule: number; byAi: number; costUsd: number }> => screenCompanies(ctx, workspaceId),
});

// Operator: clear filled-in details that include a job board, so they're read again under current rules.
export const clearBoards = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    let n = 0;
    for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      if (c.details?.board) (await ctx.db.patch(c._id, { details: undefined }), n++);
    return n;
  },
});

// Operator: clear filled-in details for companies with no job board found, so they're tried again with new readers.
export const clearNoBoard = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    let n = 0;
    for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      if (c.details && !c.details.board) (await ctx.db.patch(c._id, { details: undefined }), n++);
    return n;
  },
});

// Operator: judge fit and goals again for a workspace.
export const rejudge = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    let n = 0;
    for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      if (c.fitAt) { await ctx.db.patch(c._id, { fitAt: undefined }); n++; }
    return n;
  },
});

// Operator: what a server fetch of a page actually gets (each hop's status, or the error), for sites that come back empty.
export const probe = internalAction({
  args: { url: v.string() },
  handler: async (_ctx, { url }) => {
    const hops: string[] = [];
    const start = publicUrl(url);
    if (!start) return [`blocked ${url}`];
    let next: URL = start;
    for (let i = 0; i < 5; i++) {
      try {
        const res: Response = await fetch(next.toString(), { headers: { accept: "text/html", "user-agent": "CareerBot/1.0 (+https://careerbot.dev)" }, redirect: "manual", signal: AbortSignal.timeout(10000) });
        hops.push(`${res.status} ${next.toString()} ${res.headers.get("server") ?? ""}`);
        const hasLocation = res.status >= 300 && res.status < 400 && !!res.headers.get("location");
        const redirected: URL | null = hasLocation ? publicRedirect(res, next) : null;
        await res.body?.cancel().catch(() => {});
        if (hasLocation) {
          if (!redirected) { hops.push(`blocked redirect from ${next.toString()}`); break; }
          next = redirected;
          continue;
        }
        break;
      } catch (e) {
        hops.push(`error ${next.toString()}: ${String(e)}`);
        break;
      }
    }
    return hops;
  },
});

// Operator: what the reader fallback returns for a page (length and the start).
export const probeReader = internalAction({
  args: { url: v.string() },
  handler: async (_ctx, { url }) => {
    const md = await viaReader(url);
    return { length: md.length, start: md.slice(0, 200) };
  },
});

// Operator: how far board finding gets with the deployment's companies, measured in place a page at a time
// (scripts/board-coverage.ts --deployment). Counted: every company row (each workspace's own) with a public website
// (not an .example one) that wasn't screened out as not a place to work. Only totals leave the deployment
// (CoverageTotals: how many companies' sites could be read, boards found by kind and how, roles read, and the boards
// fill-in last saved as the baseline); never a name, website, hash or role. brave: search with each workspace's own
// Brave key (it costs searches).
export const coverageCompanies = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), limit: v.number() },
  handler: async (ctx, { cursor, limit }) => {
    const page = await ctx.db.query("companies").paginate({ cursor, numItems: limit });
    const counted = page.page.filter((c) => c.domain && publicHost(c.domain) && !c.domain.endsWith(".example") && c.screened?.employer !== false);
    return {
      companies: counted.map((c) => ({ workspaceId: c.workspaceId, name: c.name, domain: c.domain!, ...(c.boardUrl ? { boardUrl: c.boardUrl } : {}), saved: c.details?.board?.provider ?? null })),
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});
export const boardCoverage = internalAction({
  args: { cursor: v.union(v.string(), v.null()), limit: v.number(), titles: v.array(v.string()), brave: v.optional(v.boolean()) },
  handler: async (ctx, { cursor, limit, titles, brave }): Promise<{ totals: CoverageTotals; cursor: string; isDone: boolean }> => {
    const page: { companies: { workspaceId: Id<"workspaces">; name: string; domain: string; boardUrl?: string; saved: string | null }[]; cursor: string; isDone: boolean } = await ctx.runQuery(internal.admin.coverageCompanies, { cursor, limit });
    const keys = new Map<Id<"workspaces">, string | null>();
    const totals = noCoverage();
    for (let i = 0; i < page.companies.length; i += 5)
      await Promise.all(page.companies.slice(i, i + 5).map(async (c) => {
        if (brave && !keys.has(c.workspaceId)) keys.set(c.workspaceId, await braveKeyFor(ctx, c.workspaceId));
        addCoverage(totals, await coverageOf(c, keys.get(c.workspaceId) ?? null, titles), c.saved);
      }));
    return { totals, cursor: page.cursor, isDone: page.isDone };
  },
});

// Operator: search again for the job board of Targets and Maybes that were filled in without one (free: their site,
// careers pages, own career site, Brave with their own key, the usual board names; never Apollo). Fill-in searches a
// company once and the roles pass reads only companies with a board, so without this a board-less company is never
// searched again. A board found is saved into its details (board, roles count, sources); when it brings roles matching
// their directions and they keep Update fit as roles change on, its fit is marked to judge again (fitStale), as a
// roles read would. Summary, rating and screening stay. A page of `limit` at a time, ordered by when each company was
// added and its id (`after`: the last one of the previous page).
export const boardlessWatched = internalQuery({
  args: { workspaceId: v.id("workspaces"), after: v.optional(v.object({ at: v.number(), id: v.string() })), limit: v.number() },
  handler: async (ctx, { workspaceId, after, limit }) => {
    const past = (c: Doc<"companies">) => !after || c._creationTime > after.at || (c._creationTime === after.at && c._id > after.id);
    const left = (await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      .filter((c) => past(c) && (c.rating?.value === "excited" || c.rating?.value === "maybe") && c.screened?.employer !== false && !c.archived && c.domain && c.details && !c.details.board)
      .sort((a, b) => a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1));
    const page = left.slice(0, limit);
    return {
      companies: page.map((c) => ({ id: c._id, name: c.name, domain: c.domain!, details: c.details!, at: c._creationTime })),
      titles: await directionTitles(ctx, workspaceId),
      area: await workAreaOf(ctx, workspaceId),
      remaining: left.length - page.length,
    };
  },
});
// Operator: give a company its job board's link, as they would in its Details (enrich.setBoard): its details are
// filled in again from that board, then its fit judged and, for a Target or Maybe, its roles read.
export const setBoard = internalMutation({
  args: { workspaceId: v.id("workspaces"), id: v.id("companies"), url: v.string() },
  handler: async (ctx, { workspaceId, id, url }) => {
    const c = await ctx.db.get(id);
    if (!c || c.workspaceId !== workspaceId) throw new Error("Not found.");
    await ctx.db.patch(id, { boardUrl: url.trim() || undefined, details: undefined, fitAt: undefined, recheckAt: Date.now() });
    return startPass(ctx, workspaceId);
  },
});

export const saveFoundBoard = internalMutation({
  args: { workspaceId: v.id("workspaces"), id: v.id("companies"), details: v.any(), expectedDetails: v.any() },
  handler: async (ctx, { workspaceId, id, details, expectedDetails }) => {
    const c = await ctx.db.get(id);
    // Refuse a stale snapshot rather than overwrite changes made while the board was searched for.
    if (!c || c.workspaceId !== workspaceId || JSON.stringify(c.details) !== JSON.stringify(expectedDetails)) return false;
    const settings = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    const stale = c.fitAt !== undefined && (details as Doc<"companies">["details"])?.jobs?.matching.length && refreshesFit(settings);
    await ctx.db.patch(id, { details: details as Doc<"companies">["details"], ...(stale ? { fitStale: Date.now() } : {}) });
    return true;
  },
});
export const findBoards = internalAction({
  args: { workspaceId: v.id("workspaces"), after: v.optional(v.object({ at: v.number(), id: v.string() })), limit: v.optional(v.number()) },
  handler: async (ctx, { workspaceId, after, limit }): Promise<{ searched: number; found: number; kinds: Record<string, number>; after?: { at: number; id: string }; remaining: number }> => {
    const page = await ctx.runQuery(internal.admin.boardlessWatched, { workspaceId, after, limit: limit ?? 4 });
    const braveKey = await braveKeyFor(ctx, workspaceId);
    const kinds: Record<string, number> = {};
    let found = 0;
    await Promise.all(page.companies.map(async (c) => {
      const read = await readCompany(c, page.titles, braveKey, null, page.area);
      const board = read.details.board;
      if (!board) return;
      const details = { ...c.details, board, jobs: read.details.jobs, sources: [...new Set([...c.details.sources, ...read.details.sources])] };
      if (await ctx.runMutation(internal.admin.saveFoundBoard, { workspaceId, id: c.id, details, expectedDetails: c.details })) {
        found++;
        kinds[board.provider] = (kinds[board.provider] ?? 0) + 1;
      }
    }));
    const last = page.companies.at(-1);
    return { searched: page.companies.length, found, kinds, ...(last ? { after: { at: last.at, id: last.id } } : after ? { after } : {}), remaining: page.remaining };
  },
});

// Operator: stop waiting on checks that can't run (companies with no website).
export const clearStuckRechecks = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    let n = 0;
    for (const c of await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
      if (c.recheckAt && !c.domain) { await ctx.db.patch(c._id, { recheckAt: undefined }); n++; }
    return n;
  },
});

// Operator: rank a workspace's open roles again for every approved direction (or one), as roles:rankAgain does for
// them, so every role gets what judging now writes.
export const rankAgain = internalMutation({
  args: { workspaceId: v.id("workspaces"), directionId: v.optional(v.id("items")) },
  handler: (ctx, { workspaceId, directionId }) => rankAgainFor(ctx, workspaceId, "automatic", directionId),
});

// Operator: sort and judge one company's roles again (clears their sort and fit), for timing and prompt checks.
export const rejudgeRoles = internalMutation({
  args: { companyId: v.id("companies") },
  handler: async (ctx, { companyId }) => {
    const c = await ctx.db.get(companyId);
    if (!c) return 0;
    const rank = await ranker(ctx, c.workspaceId);
    let n = 0;
    for (const p of await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId)).collect())
      if (p.fitAt || p.sort) {
        const next = { ...p, fit: undefined, fitAt: undefined, sort: undefined, rerank: undefined, rejudge: undefined };
        await ctx.db.patch(p._id, { fit: undefined, fitAt: undefined, sort: undefined, rerank: undefined, rejudge: undefined });
        await rank.sync(next);
        n++;
      }
    return n;
  },
});

// Operator: stop a workspace's roles pass. The step that's running finishes; nothing after it runs.
export const stopRoles = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const row = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    if (row) await ctx.db.patch(row._id, { rolesStoppedAt: Date.now() });
  },
});

// Operator: whether a workspace's roles are judged counting how big a stretch each is (roles.setStretch), from now on.
export const setStretch = internalMutation({
  args: { workspaceId: v.id("workspaces"), on: v.boolean() },
  handler: (ctx, { workspaceId, on }) => saveStretch(ctx, workspaceId, on),
});

// Operator: apply a rubric (roleRubric.ts) to a workspace once roles:compareRubric was looked at: judging switches to
// it, and every open role is ranked again for every approved direction under it.
export const applyRubric = internalMutation({
  args: { workspaceId: v.id("workspaces"), rubric },
  handler: async (ctx, { workspaceId, rubric: chosen }) => {
    await saveStretch(ctx, workspaceId, chosen === "v2");
    await rankAgainFor(ctx, workspaceId, "automatic");
  },
});

// Operator: forget every failure recorded on a workspace's roles (roles set aside, and the pass's problems), so the
// next pass, or the running one at its next hand-over, queues them again. A page of 500 roles per run, each run
// scheduling the next. Returns how many were cleared on this page.
export const clearRoleFailures = internalMutation({
  args: { workspaceId: v.id("workspaces"), cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }) => {
    if (!cursor) {
      const row = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
      if (row?.rolesProblems) await ctx.db.patch(row._id, { rolesProblems: undefined });
      const events = await ctx.db.query("rolePassEvents").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).filter((q) => q.eq(q.field("kind"), "problem")).take(500);
      for (const event of events) await ctx.db.delete(event._id);
      if (events.length === 500) {
        await ctx.scheduler.runAfter(0, internal.admin.clearRoleFailures, { workspaceId });
        return 0;
      }
    }
    const page = await ctx.db.query("postings").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).paginate({ cursor: cursor ?? null, numItems: 500 });
    let n = 0;
    for (const p of page.page) if (p.failed) { await ctx.db.patch(p._id, { failed: undefined }); n++; }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.admin.clearRoleFailures, { workspaceId, cursor: page.continueCursor });
    return n;
  },
});

// Operator: clear stale rerank/rejudge/queue state on open postings (optionally only those outside current work rules).
// Paged over open postings so large workspaces stay bounded; does not erase existing fit verdicts.
export const clearRoleQueue = internalMutation({
  args: { workspaceId: v.id("workspaces"), onlyIneligible: v.optional(v.boolean()), cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, onlyIneligible, cursor }) => {
    const rank = onlyIneligible ? await ranker(ctx, workspaceId) : null;
    const page = await ctx.db
      .query("postings")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId).eq("closedAt", undefined))
      .paginate({ cursor: cursor ?? null, numItems: 200 });
    let cleared = 0;
    for (const p of page.page) {
      if (!p.queue && !p.rerank?.length && !p.rejudge?.length && !p.claimedAt) continue;
      if (rank && (await rank.step(p)) !== undefined) continue;
      await ctx.db.patch(p._id, { queue: undefined, rerank: undefined, rejudge: undefined, claimedAt: undefined, claimedBy: undefined });
      cleared++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.admin.clearRoleQueue, { workspaceId, ...(onlyIneligible ? { onlyIneligible } : {}), cursor: page.continueCursor });
    return cleared;
  },
});

// Operator: flip a limit between Firm (hard blocker) and Preference, then refresh role ranks for the workspace.
export const setLimitFirm = internalMutation({
  args: { id: v.id("items"), firm: v.boolean() },
  handler: async (ctx, { id, firm }) => {
    const item = await ctx.db.get(id);
    if (!item || !isKind("limit")(item)) throw new Error("Not a limit.");
    await ctx.db.patch(id, { data: { ...item.data, firm, edited: true } });
    await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId: item.workspaceId });
  },
});

export const COMPANY_CLASSIFY_SCHEMA = replyOf("company_classify", "companies", { id: string, industry: string, size: string });
export const ROLE_DETAILS_BACKFILL_SCHEMA = replyOf("role_details_backfill", "postings", {
  id: string,
  activities: strings,
  citizenship: strings,
  hoursPerWeek: orNull("number"),
});

const COMPANY_CLASSIFY_PROMPT = `Classify each company into:
- "industry": best-matching primary industry from ${INDUSTRIES.map((x) => `"${x}"`).join("|")}, or "" if truly unknown.
- "size": approximate employee headcount bucket from ${SIZES.map((x) => `"${x}"`).join("|")}, or "" if unknown.
Use the given summary, site description, domain, and general knowledge of well-known companies. Reply with JSON only: {"companies":[{"id":"...","industry":"...","size":"..."}]}.`;

const ROLE_DETAILS_BACKFILL_PROMPT = `Read each job posting description and extract only these three practical facts:
- "activities": which of these activities are a real part of the job as described, from ${ACTIVITIES.map((a) => `"${a}"`).join("|")} ([] when none of them are a real part of the job)
- "citizenship": ISO 3166-1 alpha-2 country codes when the posting explicitly requires citizenship of specific countries (e.g. ["US"]), or [] when no citizenship requirement is stated
- "hoursPerWeek": expected weekly hours as a number only when explicitly stated (else null)
Reply with JSON only: {"postings":[{"id":"...","activities":[...],"citizenship":[...],"hoursPerWeek":null}]}.`;

export const companyBackfillBatch = internalQuery({
  args: { workspaceId: v.id("workspaces"), watchedOnly: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, watchedOnly = true }) => {
    const all = await ctx.db.query("companies").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
    return all
      .filter((c) => {
        if (c.archived || c.screened?.employer === false) return false;
        if (watchedOnly && c.rating?.value !== "excited" && c.rating?.value !== "maybe") return false;
        return !c.details?.industry || !c.details?.size;
      })
      .map((c) => ({
        id: c._id,
        name: c.name,
        ...(c.domain ? { domain: c.domain } : {}),
        ...(c.foundedYear ? { foundedYear: c.foundedYear } : {}),
        ...(c.details?.summary ? { summary: c.details.summary } : {}),
        ...(c.details?.siteDescription ? { siteDescription: c.details.siteDescription } : {}),
      }));
  },
});

export const saveCompanyFacts = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    updates: v.array(v.object({ id: v.id("companies"), industry: v.optional(v.string()), size: v.optional(v.string()) })),
  },
  handler: async (ctx, { workspaceId, updates }) => {
    const changed: Id<"companies">[] = [];
    const now = Date.now();
    for (const u of updates) {
      const c = await ctx.db.get(u.id);
      if (!c || c.workspaceId !== workspaceId) continue;
      const industry = cleanCompanyIndustry(u.industry) ?? c.details?.industry;
      const size = cleanCompanySize(u.size) ?? c.details?.size;
      if (industry === c.details?.industry && size === c.details?.size) continue;
      const details = c.details
        ? { ...c.details, ...(industry ? { industry } : {}), ...(size ? { size } : {}) }
        : { sources: [], at: now, ...(industry ? { industry } : {}), ...(size ? { size } : {}) };
      await ctx.db.patch(c._id, { details });
      if (c.rating?.value === "excited" || c.rating?.value === "maybe") changed.push(c._id);
    }
    if (changed.length) await ctx.scheduler.runAfter(0, internal.roles.refreshRanks, { workspaceId, companyIds: changed });
    return changed.length;
  },
});

type CompanyBackfillItem = { id: Id<"companies">; name: string; domain?: string; foundedYear?: number; summary?: string; siteDescription?: string };

// Operator: classify watched (or all) companies into structured industry and size buckets from existing summaries,
// then refresh role ranks so "Check the industry" and company-size unknowns clear immediately.
export const backfillCompanyDetails = internalAction({
  args: { workspaceId: v.id("workspaces"), watchedOnly: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, watchedOnly = true }): Promise<{ total: number; updated: number; costUsd: number }> => {
    const todo: CompanyBackfillItem[] = await ctx.runQuery(internal.admin.companyBackfillBatch, { workspaceId, watchedOnly });
    if (!todo.length) return { total: 0, updated: 0, costUsd: 0 };
    const choice = await modelFor(ctx, workspaceId, "companies");
    let updated = 0;
    let costUsd = 0;
    for (let i = 0; i < todo.length; i += 25) {
      const batch = todo.slice(i, i + 25);
      const reply = await withBackoff(() =>
        chatJson<{ companies?: { id?: string; industry?: string; size?: string }[] }>(ctx, {
          workspaceId,
          purpose: "company classification",
          model: choice.model,
          reasoning: choice.reasoning,
          schema: COMPANY_CLASSIFY_SCHEMA,
          messages: [
            { role: "system", content: COMPANY_CLASSIFY_PROMPT },
            { role: "user", content: JSON.stringify(batch) },
          ],
        }),
      );
      costUsd += reply.costUsd;
      const byId = new Map((reply.out.companies ?? []).map((x) => [String(x.id), x]));
      const updates = batch.flatMap((c) => {
        const r = byId.get(String(c.id));
        const industry = cleanCompanyIndustry(r?.industry);
        const size = cleanCompanySize(r?.size);
        return industry || size ? [{ id: c.id, ...(industry ? { industry } : {}), ...(size ? { size } : {}) }] : [];
      });
      if (updates.length) updated += (await ctx.runMutation(internal.admin.saveCompanyFacts, { workspaceId, updates })) as number;
    }
    return { total: todo.length, updated, costUsd };
  },
});

export const roleDetailsBackfillBatch = internalQuery({
  args: { workspaceId: v.id("workspaces"), cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()) },
  handler: async (ctx, { workspaceId, cursor, limit = 12 }) => {
    const page = await ctx.db
      .query("roleRanks")
      .withIndex("by_score", (q) => q.eq("workspaceId", workspaceId).eq("directionId", undefined).eq("state", "judged"))
      .order("desc")
      .paginate({ cursor, numItems: Math.max(limit * 3, 40) });
    const items: { id: Id<"postings">; title: string; description: string }[] = [];
    for (const row of page.page) {
      if (items.length >= limit) break;
      const p = await ctx.db.get(row.postingId);
      if (!p || p.workspaceId !== workspaceId || p.closedAt !== undefined || !p.hasDescription) continue;
      if (p.details?.activities !== undefined && p.details?.citizenship !== undefined) continue;
      const text = await ctx.db.query("postingTexts").withIndex("by_posting", (q) => q.eq("postingId", p._id)).unique();
      const description = text?.clean ?? text?.text;
      if (!description) continue;
      items.push({ id: p._id, title: p.title, description: description.slice(0, 6000) });
    }
    return { items, isDone: page.isDone, cursor: page.continueCursor };
  },
});

export const saveRoleDetailsBackfill = internalMutation({
  args: {
    workspaceId: v.id("workspaces"),
    updates: v.array(v.object({ id: v.id("postings"), activities: v.array(v.string()), citizenship: v.array(v.string()), hoursPerWeek: v.optional(v.number()) })),
  },
  handler: async (ctx, { workspaceId, updates }) => {
    const rank = await ranker(ctx, workspaceId);
    const now = Date.now();
    let updated = 0;
    for (const u of updates) {
      const p = await ctx.db.get(u.id);
      if (!p || p.workspaceId !== workspaceId || p.closedAt !== undefined) continue;
      const cleaned = cleanDetails({ activities: u.activities, citizenship: u.citizenship, hoursPerWeek: u.hoursPerWeek });
      const activities = cleaned.activities ?? [];
      const citizenship = cleaned.citizenship ?? [];
      const nextDetails = {
        ...(p.details ?? { at: now }),
        activities,
        citizenship,
        ...(cleaned.hoursPerWeek !== undefined ? { hoursPerWeek: cleaned.hoursPerWeek } : {}),
      };
      await ctx.db.patch(p._id, { details: nextDetails });
      await rank.sync({ ...p, details: nextDetails });
      updated++;
    }
    return updated;
  },
});

// Operator: lightweight detail-only backfill for already-judged open roles (activities, citizenship, hoursPerWeek)
// without changing any fit verdicts or scores. Processes top-scored roles first and self-schedules across action slices.
export const backfillRoleDetails = internalAction({
  args: {
    workspaceId: v.id("workspaces"),
    cursor: v.optional(v.union(v.string(), v.null())),
    maxRoles: v.optional(v.number()),
    doneSoFar: v.optional(v.number()),
    costSoFar: v.optional(v.number()),
  },
  handler: async (ctx, { workspaceId, cursor = null, maxRoles, doneSoFar = 0, costSoFar = 0 }): Promise<{ updated: number; costUsd: number; done: boolean }> => {
    const choice = await modelFor(ctx, workspaceId, "companies");
    const deadline = Date.now() + 5 * 60 * 1000;
    let nextCursor: string | null = cursor;
    let updated = doneSoFar;
    let costUsd = costSoFar;
    let isDone = false;
    while (!isDone && Date.now() < deadline) {
      if (maxRoles !== undefined && updated >= maxRoles) break;
      const batch: { items: { id: Id<"postings">; title: string; description: string }[]; isDone: boolean; cursor: string } = await ctx.runQuery(
        internal.admin.roleDetailsBackfillBatch,
        { workspaceId, cursor: nextCursor, limit: 12 },
      );
      nextCursor = batch.cursor;
      isDone = batch.isDone;
      if (!batch.items.length) continue;
      const reply = await withBackoff(() =>
        chatJson<{ postings?: { id?: string; activities?: string[]; citizenship?: string[]; hoursPerWeek?: number | null }[] }>(ctx, {
          workspaceId,
          purpose: "role details backfill",
          model: choice.model,
          reasoning: choice.reasoning,
          schema: ROLE_DETAILS_BACKFILL_SCHEMA,
          messages: [
            { role: "system", content: ROLE_DETAILS_BACKFILL_PROMPT },
            { role: "user", content: JSON.stringify(batch.items) },
          ],
        }),
      );
      costUsd += reply.costUsd;
      const byId = new Map((reply.out.postings ?? []).map((x) => [String(x.id), x]));
      const updates = batch.items.map((item) => {
        const r = byId.get(String(item.id));
        const citizenship = Array.isArray(r?.citizenship) ? r.citizenship.map((c) => countryCode(c)).filter((c): c is string => !!c) : [];
        const activities = Array.isArray(r?.activities) ? r.activities : [];
        return {
          id: item.id,
          activities,
          citizenship,
          ...(typeof r?.hoursPerWeek === "number" && Number.isFinite(r.hoursPerWeek) ? { hoursPerWeek: r.hoursPerWeek } : {}),
        };
      });
      updated += (await ctx.runMutation(internal.admin.saveRoleDetailsBackfill, { workspaceId, updates })) as number;
    }
    const more = !isDone && (maxRoles === undefined || updated < maxRoles);
    if (more) {
      await ctx.scheduler.runAfter(0, internal.admin.backfillRoleDetails, {
        workspaceId,
        cursor: nextCursor,
        ...(maxRoles !== undefined ? { maxRoles } : {}),
        doneSoFar: updated,
        costSoFar: costUsd,
      });
    }
    return { updated, costUsd, done: !more };
  },
});
