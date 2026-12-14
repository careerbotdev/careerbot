import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { isRateWait } from "./rateLimits";
import { clockOf, getInWorkspace, requireWorkspace } from "./workspaces";

// The activity indicator's list: the workspace's background work, as the person would name it.

// Finished work stays in the list this long.
export const RECENT_MS = 86_400_000;
// Jobs read, newest first: enough for a day's work however busy.
const READ = 200;

type Job = Doc<"jobs">;

// What each kind of work is called while it runs, once done, and when it failed. `what` is the thing it's about, when
// the job names one ("your Brightwater story").
const LABELS: Record<Job["kind"], (what: string | null) => [string, string, string]> = {
  firstCall: () => ["Trying your OpenRouter key", "Tried your OpenRouter key", "Couldn’t reach OpenRouter"],
  extract: (w) => [`Reading ${w ?? "your story"}`, `Read ${w ?? "your story"}`, `Couldn’t read ${w ?? "your story"}`],
  storyUpdate: (w) => [`Bringing ${w ?? "your story"} up to date`, `Brought ${w ?? "your story"} up to date`, `Couldn’t bring ${w ?? "your story"} up to date`],
  rework: () => ["Rewriting a fact", "Rewrote a fact", "Couldn’t rewrite a fact"],
  compare: () => ["Comparing models", "Compared models", "Couldn’t compare models"],
  goals: () => ["Reading your goals", "Read your goals", "Couldn’t read your goals"],
  check: () => ["Checking your record for conflicts", "Checked your record for conflicts", "Couldn’t check your record for conflicts"],
  limitRule: () => ["Reading a limit", "Read a limit", "Couldn’t read a limit"],
  insights: () => ["Finding insights", "Found insights", "Couldn’t find insights"],
  followups: () => ["Writing follow-up questions", "Wrote follow-up questions", "Couldn’t write follow-up questions"],
  resume: (w) => [`Writing ${w ?? "your resume"}`, `Wrote ${w ?? "your resume"}`, `Couldn’t write ${w ?? "your resume"}`],
  style: (w) => (w === "example" ? ["Previewing your writing style", "Previewed your writing style", "Couldn’t preview your writing style"] : ["Learning your writing style", "Learned your writing style", "Couldn’t learn your writing style"]),
  taste: () => ["Reading a writing sample", "Read a writing sample", "Couldn’t read a writing sample"],
  directions: (w) => (w ? [`Filling in ${w}`, `Filled in ${w}`, `Couldn’t fill in ${w}`] : ["Suggesting directions", "Suggested directions", "Couldn’t suggest directions"]),
  duplicates: (w) => (w ? ["Combining facts", "Combined facts", "Couldn’t combine facts"] : ["Looking for duplicates", "Looked for duplicates", "Couldn’t look for duplicates"]),
  discover: () => ["Finding companies", "Found companies", "Couldn’t find companies"],
  // A pass updating fit as roles changed (enrich.refreshFit) names how many companies: "Updating company fit for 3 companies".
  enrich: (w) => (w ? [`Updating company fit for ${w}`, `Updated company fit for ${w}`, `Couldn’t update company fit for ${w}`] : ["Looking up companies", "Looked up companies", "Couldn’t look up companies"]),
  roles: () => ["Checking roles", "Checked roles", "Couldn’t check roles"],
  roleFit: (w) => [`Scoring ${w ?? "a role"}`, `Scored ${w ?? "a role"}`, `Couldn’t score ${w ?? "a role"}`],
  project: (w) => [`Reading ${w ?? "a project"}`, `Read ${w ?? "a project"}`, `Couldn’t read ${w ?? "a project"}`],
  skills: () => ["Gathering your skills", "Gathered your skills", "Couldn’t gather your skills"],
  sameWork: () => ["Looking for the same work", "Looked for the same work", "Couldn’t look for the same work"],
  letter: (w) => [`Writing a cover letter${w ? ` for ${w}` : ""}`, `Wrote a cover letter${w ? ` for ${w}` : ""}`, `Couldn’t write a cover letter${w ? ` for ${w}` : ""}`],
  ask: (w) => (w ? ["Sorting what you know", "Sorted what you know", "Couldn’t sort what you know"] : ["Answering your question", "Answered your question", "Couldn’t answer your question"]),
  outreach: (w) => [`Writing a message${w ? ` to ${w}` : ""}`, `Wrote a message${w ? ` to ${w}` : ""}`, `Couldn’t write a message${w ? ` to ${w}` : ""}`],
  followUp: (w) => [`Writing a follow-up${w ? ` to ${w}` : ""}`, `Wrote a follow-up${w ? ` to ${w}` : ""}`, `Couldn’t write a follow-up${w ? ` to ${w}` : ""}`],
  driveSync: () => ["Syncing Google Drive", "Synced Google Drive", "Couldn’t sync Google Drive"],
  lineCheck: (w) => [`Checking ${w ?? "a line"} against its facts`, `Checked ${w ?? "a line"} against its facts`, `Couldn’t check ${w ?? "a line"} against its facts`],
  lineUpdate: (w) => [`Updating lines of ${w ?? "a document"}`, `Updated lines of ${w ?? "a document"}`, `Couldn’t update lines of ${w ?? "a document"}`],
  merge: (w) => [`Merging ${w ?? "a direction"}`, `Merged ${w ?? "a direction"}`, `Couldn’t merge ${w ?? "a direction"}`],
  unmerge: (w) => [`Undoing the merge of ${w ?? "a direction"}`, `Undid the merge of ${w ?? "a direction"}`, `Couldn’t undo the merge of ${w ?? "a direction"}`],
};

// What a kind of work is called when it failed, without naming what it was about: for the operators' Spending.
export const failedLabel = (kind: Job["kind"]) => LABELS[kind](null)[2];

// The thing a job is about, by name, where it names one. Every lookup is scoped to the job's workspace, so an id from
// another workspace names nothing.
async function subjectOf(ctx: QueryCtx, j: Job): Promise<string | null> {
  const a = j.args ?? {};
  const get = <T extends "narratives" | "items" | "pursuits" | "contacts" | "postings">(id: unknown) =>
    id ? getInWorkspace(ctx, j.workspaceId, id as Doc<T>["_id"]) : Promise.resolve(null);
  switch (j.kind) {
    case "extract":
    case "storyUpdate": {
      const n = await get<"narratives">(a.narrativeId);
      return n ? `your ${n.title} story` : null;
    }
    case "resume": {
      if (a.rewritePart) return a.rewritePart.text === undefined ? "a new summary for your resume" : "a new bullet for your resume";
      if (a.posting !== undefined) return "a tailored resume";
      if (a.voiceExample) return "an example of each voice";
      const d = await get<"items">(a.directionId);
      const resume = d?.kind === "direction" ? `your ${d.data.name} resume` : "your base resume";
      // Add what's new writes new lines for the resume, not the resume: "Writing new lines for your base resume"; Add a
      // line writes one ("Writing a line for your base resume").
      if (a.line) return a.line.tailored ? "a line for a tailored resume" : `a line for ${resume}`;
      if (a.revise) return `a revision of ${resume}`;
      return a.lines ? `new lines for ${resume}` : resume;
    }
    case "style":
      return a.step === "example" ? "example" : null;
    case "directions": {
      // A fill-in pass: the direction it fills, or all of them.
      if (a.mode !== "detail") return null;
      const ids: string[] = a.ids ?? [];
      const d = ids.length === 1 ? await get<"items">(ids[0]) : null;
      return d?.kind === "direction" ? d.data.name : "your directions";
    }
    case "project":
      return typeof a.repo === "string" ? a.repo : null;
    case "letter": {
      const p = await get<"pursuits">(a.pursuitId);
      return p?.company ?? null;
    }
    // What you know, sorted (known.ts), not a question answered.
    case "ask":
      return a.known !== undefined ? "what you know" : null;
    // Facts combined on request (combine.ts), not a look for duplicates.
    case "duplicates":
      return a.combine ? "facts" : null;
    case "outreach": {
      const c = await get<"contacts">(a.contactId);
      return c?.name ?? null;
    }
    case "followUp": {
      const c = await get<"contacts">(a.contactId);
      if (c) return c.name;
      const p = await get<"pursuits">(a.pursuitId);
      return p?.company ?? null;
    }
    case "lineCheck":
      return typeof a.line === "string" ? "a line" : "your summary";
    case "lineUpdate": {
      const t = a.target as { kind: "resume" | "letter" | "answers"; id: string } | undefined;
      return t?.kind === "resume" ? "a resume" : t?.kind === "letter" ? "a cover letter" : t ? "your answers" : null;
    }
    case "merge":
    case "unmerge":
      // The two directions, as named when it started ("Startup Operations into Chief of Staff").
      return typeof a.from === "string" && typeof a.to === "string" ? `${a.from} into ${a.to}` : null;
    case "enrich":
      return typeof a.refit === "number" && a.refit > 0 ? `${a.refit.toLocaleString("en-US")} ${a.refit === 1 ? "company" : "companies"}` : null;
    case "roleFit": {
      // The role and the direction it's scored for ("Member of Go-to-Market Staff for Go-to-Market Lead").
      const p = await get<"postings">(a.postingId);
      const d = await get<"items">(a.directionId);
      return p ? `${p.title}${d?.kind === "direction" ? ` for ${d.data.name}` : ""}` : null;
    }
    default:
      return null;
  }
}

// How to start failed work again, where a public mutation does: its name in the API and its arguments. The screen
// runs it (Try again). Kinds without one have none.
type Retry =
  | { fn: "extract.start"; args: { narrativeId: string } }
  | { fn: "goals.start"; args: { narrativeId: string } }
  | { fn: "resume.rewrite"; args: { directionId?: string; note?: string } }
  | { fn: "resume.start"; args: { directionId?: string; note?: string } }
  | { fn: "resume.whatsNew"; args: { directionId?: string } }
  | { fn: "resume.voiceExample"; args: Record<string, never> }
  | { fn: "styleReferences.preview"; args: Record<string, never> }
  | { fn: "resume.writeLine"; args: { id: string; factId: string } }
  | { fn: "resume.rewritePart"; args: { id: string; text?: string; roleKey?: string; projectKey?: string; note?: string } }
  | { fn: "directions.suggest"; args: Record<string, never> }
  | { fn: "directions.detail"; args: { id?: string } }
  | { fn: "letters.write"; args: { pursuitId: string; note?: string } }
  | { fn: "people.draft"; args: { contactId: string } }
  | { fn: "followUpEmails.write"; args: { pursuitId: string; contactId?: string } }
  | { fn: "lineCheck.check"; args: { id: string; line?: string; roleKey?: string; projectKey?: string } }
  | { fn: "factChanges.update"; args: { target: { kind: "resume" | "letter" | "answers"; id: string } } }
  | { fn: "roles.score"; args: { postingId: string; directionId: string } }
  | { fn: "discovery.start" | "enrich.start" | "roles.start" | "insights.start" | "skills.start" | "duplicates.start" | "followups.start" | "conflicts.start"; args: Record<string, never> };

function retryOf(j: Job): Retry | null {
  const a = j.args ?? {};
  switch (j.kind) {
    case "extract":
      return a.again ? null : { fn: "extract.start", args: { narrativeId: a.narrativeId } };
    case "goals":
      return { fn: "goals.start", args: { narrativeId: a.narrativeId } };
    case "resume":
      if (a.rewritePart) return { fn: "resume.rewritePart", args: {
        id: a.rewritePart.resumeId,
        ...(typeof a.rewritePart.text === "string" ? { text: a.rewritePart.text } : {}),
        ...(typeof a.rewritePart.roleKey === "string" ? { roleKey: a.rewritePart.roleKey } : {}),
        ...(typeof a.rewritePart.projectKey === "string" ? { projectKey: a.rewritePart.projectKey } : {}),
        ...(typeof a.note === "string" ? { note: a.note } : {}),
      } };
      if (a.revise) return null;
      if (a.posting !== undefined) return null;
      if (a.voiceExample) return { fn: "resume.voiceExample", args: {} };
      if (a.line) return { fn: "resume.writeLine", args: { id: a.line.resumeId, factId: a.line.factId } };
      if (a.lines) return { fn: "resume.whatsNew", args: a.directionId ? { directionId: a.directionId } : {} };
      return { fn: a.review ? "resume.rewrite" : "resume.start", args: { ...(a.directionId ? { directionId: a.directionId } : {}), ...(typeof a.note === "string" ? { note: a.note } : {}) } };
    case "style":
      return a.step === "example" ? { fn: "styleReferences.preview", args: {} } : null;
    case "directions":
      return a.mode === "detail" ? { fn: "directions.detail", args: a.ids?.length === 1 ? { id: a.ids[0] } : {} } : { fn: "directions.suggest", args: {} };
    case "letter":
      return { fn: "letters.write", args: { pursuitId: a.pursuitId, ...(typeof a.note === "string" ? { note: a.note } : {}) } };
    case "outreach":
      return { fn: "people.draft", args: { contactId: a.contactId } };
    case "followUp":
      return { fn: "followUpEmails.write", args: { pursuitId: a.pursuitId, ...(a.contactId ? { contactId: a.contactId } : {}) } };
    case "lineCheck":
      return { fn: "lineCheck.check", args: { id: a.resumeId, ...(typeof a.line === "string" ? { line: a.line } : {}), ...(typeof a.roleKey === "string" ? { roleKey: a.roleKey } : {}), ...(typeof a.projectKey === "string" ? { projectKey: a.projectKey } : {}) } };
    case "lineUpdate":
      return { fn: "factChanges.update", args: { target: a.target } };
    case "discover":
      return { fn: "discovery.start", args: {} };
    case "enrich":
      return { fn: "enrich.start", args: {} };
    case "roles":
      return { fn: "roles.start", args: {} };
    case "roleFit":
      return { fn: "roles.score", args: { postingId: a.postingId, directionId: a.directionId } };
    case "insights":
      return { fn: "insights.start", args: {} };
    case "skills":
      return { fn: "skills.start", args: {} };
    case "duplicates":
      return a.combine ? null : { fn: "duplicates.start", args: {} };
    case "followups":
      return { fn: "followups.start", args: {} };
    case "check":
      return { fn: "conflicts.start", args: {} };
    default:
      return null;
  }
}

// Done, failed or cancelled: work that's over, which Activity can clear.
const finished = (j: Job) => j.status === "done" || j.status === "failed" || j.status === "cancelled";

// The workspace's jobs Activity lists: everything queued, running or paused, and what finished, failed or was cancelled
// in the last day, newest first, less what was cleared off it.
async function listed(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const since = (await clockOf(ctx, workspaceId)) - RECENT_MS;
  const jobs = await ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(READ);
  return jobs.filter((j) => !j.clearedAt && (!finished(j) || (j.startedAt ?? j._creationTime) >= since));
}

// The workspace's background work for the activity indicator (listed). Each with its plain name, its state (queued and
// paused count as running, with a word on why it's waiting: paused work says which budget it waits for and why that
// budget stopped it), when it last moved, how far along it is where the job records that (steps done so far), and for
// failed or cancelled work how to try again where that's possible. Cancelled work keeps its running name, with how many
// steps it finished.
export const list = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return Promise.all(
      (await listed(ctx, workspaceId)).map(async (j) => {
        const [running, done, failed] = LABELS[j.kind](await subjectOf(ctx, j));
        const state = j.status === "done" || j.status === "failed" || j.status === "cancelled" ? j.status : ("running" as const);
        const steps = j.done?.length ?? 0;
        const detail =
          j.status === "queued"
            ? "Waiting to start"
            : j.status === "paused"
              ? isRateWait(j.error)
                ? j.error!
                : `${j.pausedFor === "apollo" ? "Paused until your Apollo budget allows" : "Paused until your AI budget allows"}${j.error ? `. ${j.error}` : ""}`
              : j.status === "failed"
                ? (j.error ?? null)
                : j.status === "cancelled"
                  ? steps
                    ? `Cancelled after ${steps} ${steps === 1 ? "step" : "steps"}`
                    : j.startedAt
                      ? "Cancelled"
                      : "Cancelled before it started"
                  : // A search for companies says what the web search couldn't do (job boards it didn't search).
                    j.kind === "discover" && Array.isArray(j.result?.web?.notes) && j.result.web.notes.length
                    ? (j.result.web.notes as string[]).join(" ")
                    : // A pass filling in several directions: how many it has done.
                      j.kind === "directions" && (j.args.ids?.length ?? 0) > 1
                      ? `${steps} of ${j.args.ids.length}`
                      : // A merge or its Undo: companies and roles checked (Undo: records put back) of all of them.
                        (j.kind === "merge" || j.kind === "unmerge") && j.result?.total
                        ? `${j.result.checked} of ${j.result.total}`
                        : null;
        const issue = (j.kind === "roles" || j.kind === "enrich") && j.status !== "cancelled" && j.args?.apolloIssue;
        const warning = issue ? `${issue.stopped ? "Stopped checking Apollo postings." : "Couldn’t check some Apollo postings."} ${issue.message}` : null;
        return {
          id: j._id,
          kind: j.kind,
          label: state === "done" ? done : state === "failed" ? failed : running,
          state,
          detail: warning && detail ? `${detail} · ${warning}` : warning ?? detail,
          // Waiting to start or paused for a budget: Cancel takes it off before it runs again.
          waiting: j.status === "queued" || j.status === "paused",
          steps: j.status === "running" && steps ? steps : null,
          at: j.startedAt ?? j._creationTime,
          retry: j.status === "failed" || j.status === "cancelled" ? retryOf(j) : null,
        };
      }),
    );
  },
});

// Takes finished work off the list; the jobs themselves stay (reports count them, busy checks read them). Returns the
// ones it cleared, for Undo.
async function clearJobs(ctx: MutationCtx, jobs: Job[]) {
  const at = Date.now();
  const cleared = jobs.filter((j) => finished(j) && !j.clearedAt);
  for (const j of cleared) await ctx.db.patch(j._id, { clearedAt: at });
  return cleared.map((j) => j._id);
}

// × on a done, failed or cancelled item: takes it off the list. Free; Undo puts it back (restore).
export const clear = mutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, { jobId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const job = await getInWorkspace(ctx, workspaceId, jobId);
    if (!job) throw new ConvexError("Not found.");
    return clearJobs(ctx, [job]);
  },
});

// Clear finished: takes everything done, failed or cancelled off the list. Free; Undo puts them back (restore).
export const clearFinished = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return clearJobs(ctx, await listed(ctx, workspaceId));
  },
});

// Undo of a clear: the jobs show on the list again (while they're still recent).
export const restore = mutation({
  args: { jobIds: v.array(v.id("jobs")) },
  handler: async (ctx, { jobIds }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    for (const id of jobIds) if (await getInWorkspace(ctx, workspaceId, id)) await ctx.db.patch(id, { clearedAt: undefined });
  },
});
