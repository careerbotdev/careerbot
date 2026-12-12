import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { fillIn, mergeUnderway } from "./directionFill";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// The duplicate-check rules run Find duplicates, a fact feature: those tests switch facts on (factsSwitch); the rest
// run as shipped, with facts off.
const facts = vi.hoisted(() => ({ on: false }));
vi.mock("./factsSwitch", () => ({ factsOn: () => facts.on }));

const modules = import.meta.glob("./**/*.ts");
beforeEach(() => { facts.on = false; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  const { user, workspaceId, other } = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", { email: "jobs@example.com" });
    const workspaceId = await ensureWorkspace(ctx, user);
    const other = await ensureWorkspace(ctx, await ctx.db.insert("users", { email: "other@example.com" }));
    return { user, workspaceId, other };
  });
  const as = t.withIdentity({ subject: `${user}|s` });
  const job = (kind: Doc<"jobs">["kind"], status: Doc<"jobs">["status"], args: Record<string, unknown> = {}, result?: Record<string, unknown>) =>
    t.run((ctx) => ctx.db.insert("jobs", { workspaceId, kind, status, args, ...(result ? { result } : {}) }));
  const noise = async (kind: Doc<"jobs">["kind"] = "driveSync", args: Record<string, unknown> = {}) => {
    vi.advanceTimersByTime(1);
    await t.run(async (ctx) => {
      for (let i = 0; i < 325; i++) await ctx.db.insert("jobs", { workspaceId, kind, status: "done", args });
    });
    vi.advanceTimersByTime(1);
  };
  return { t, as, workspaceId, other, job, noise };
}

test("latest kind status survives unrelated history and stays workspace scoped", async () => {
  const s = await setup();
  await s.job("firstCall", "paused", {}, { text: "mine" });
  await s.job("check", "failed", {}, { checked: 4 });
  await s.job("goals", "cancelled", { version: 3 });
  await s.noise();
  await s.t.run((ctx) => ctx.db.insert("jobs", { workspaceId: s.other, kind: "firstCall", status: "done", args: {}, result: { text: "theirs" } }));
  expect(await s.as.query(api.jobs.latestTestCall, {})).toMatchObject({ status: "paused", result: { text: "mine" } });
  expect(await s.as.query(api.conflicts.lastCheck, {})).toMatchObject({ status: "failed", result: { checked: 4 } });
  expect(await s.as.query(api.goals.lastRead, {})).toMatchObject({ status: "cancelled", version: 3 });
  // The general latest query still means the latest job of any kind.
  expect(await s.as.query(api.jobs.latest, {})).toMatchObject({ status: "done" });
});

// Paused: waiting for budget or the minute's limit, it runs again on its own, so a second scan would be paid for twice.
test.each(["queued", "running", "paused"] as const)("an older %s job blocks duplicates even behind newer completed jobs of its kind", async (status) => {
  facts.on = true;
  const s = await setup();
  await s.job("duplicates", status);
  await s.noise("duplicates");
  expect(await s.as.mutation(api.duplicates.start, {})).toBeNull();
  expect(await s.as.query(api.duplicates.last, {})).toMatchObject({ status: "done" });
});

test.each(["failed", "cancelled"] as const)("a %s duplicate check doesn't hold up a new one", async (status) => {
  facts.on = true;
  const s = await setup();
  await s.job("duplicates", status);
  expect(await s.as.mutation(api.duplicates.start, {})).not.toBeNull();
});

test("per-pursuit latest and active checks find the subject behind newer jobs for other pursuits", async () => {
  const s = await setup();
  const [pursuitId, second] = await s.t.run(async (ctx) => {
    const companyId = await ctx.db.insert("companies", { workspaceId: s.workspaceId, name: "Northwind", found: [], at: 0 });
    const pursuit = (title: string) => ctx.db.insert("pursuits", { workspaceId: s.workspaceId, companyId, title, company: "Northwind", status: "preparing", timeline: [], changedAt: 0, at: 0 });
    return [await pursuit("Operations Lead"), await pursuit("Product Lead")];
  });
  await s.job("ask", "running", { pursuitId });
  await s.noise("ask", { pursuitId: second });
  expect(await s.as.query(api.ask.conversation, { pursuitId })).toMatchObject({ last: { status: "running" } });
  await expect(s.as.mutation(api.ask.ask, { pursuitId, text: "How does my record fit?" })).rejects.toThrow("Wait for the answer to the last one.");
});

test("narrative status merges extract and goals chronologically while lastRead uses the highest completed version", async () => {
  const s = await setup();
  const narrativeId = await s.as.mutation(api.narratives.create, { kind: "career", title: "Northwind", body: "I rebuilt onboarding." });
  await s.job("extract", "done", { narrativeId, version: 7 });
  vi.advanceTimersByTime(1);
  await s.job("extract", "done", { narrativeId, version: 2 });
  vi.advanceTimersByTime(1);
  await s.job("goals", "cancelled", { narrativeId, version: 8 });
  await s.noise("extract", { narrativeId: "another-narrative", version: 99 });
  expect(await s.as.query(api.extract.runFor, { narrativeId })).toMatchObject({ status: "cancelled", version: 8, lastRead: 7 });
  expect(await s.as.query(api.extract.runFor, { narrativeId: await s.as.mutation(api.narratives.create, { kind: "career", title: "Unread", body: "A new story." }) })).toBeNull();
});

test("cross-kind selection retains Convex index order when creation timestamps tie", async () => {
  const s = await setup();
  const narrativeId = await s.as.mutation(api.narratives.create, { kind: "career", title: "Northwind", body: "A story." });
  await s.job("goals", "failed", { narrativeId, version: 2 });
  await s.job("extract", "done", { narrativeId, version: 3 });
  const expected = await s.t.run((ctx) => ctx.db.query("jobs").withIndex("by_workspace", (q) => q.eq("workspaceId", s.workspaceId)).order("desc").first());
  expect(await s.as.query(api.extract.runFor, { narrativeId })).toMatchObject({ status: expected!.status, version: expected!.args.version });
});

test("a paused fill pass remains joinable and active merge and undo states retain undo precedence", async () => {
  const s = await setup();
  const [from, into] = await s.t.run(async (ctx) => {
    const direction = (name: string) => ctx.db.insert("items", { workspaceId: s.workspaceId, kind: "direction", status: "approved", data: { name }, sources: [], at: 0 });
    return [await direction("Operations Lead"), await direction("Chief of Staff")];
  });
  const fill = await s.job("directions", "paused", { mode: "detail", ids: [from] });
  await s.job("merge", "running", { id: from, into, from: "Operations Lead", to: "Chief of Staff" });
  vi.advanceTimersByTime(1);
  await s.job("unmerge", "paused", { id: from, into, from: "Operations Lead", to: "Chief of Staff" });
  await s.noise("directions", { mode: "detail", ids: [] });
  expect(await s.t.run((ctx) => fillIn(ctx, s.workspaceId, [into], "you"))).toBe(fill);
  expect((await s.t.run((ctx) => ctx.db.get(fill)))!.args.ids).toEqual([from, into]);
  expect(await s.t.run((ctx) => mergeUnderway(ctx, s.workspaceId, [into]))).toMatchObject({ undoing: true });
  const list = await s.as.query(api.directions.list, {});
  expect(list.filling).toEqual({ done: 0, total: 2 });
  expect(list.directions.find((d) => d.id === into)?.merge).toBe("undoing");
});

test("an extraction retry ignores cancelled and failed reads but keeps the highest completed version", async () => {
  const s = await setup();
  const narrativeId = await s.as.mutation(api.narratives.create, { kind: "career", title: "Northwind", body: "A story." });
  await s.job("extract", "done", { narrativeId, version: 0 });
  await s.job("extract", "failed", { narrativeId, version: 1 });
  await s.job("extract", "cancelled", { narrativeId, version: 1 });
  await s.noise("extract", { narrativeId: "another-narrative", version: 1 });
  const jobId = await s.as.mutation(api.extract.start, { narrativeId });
  expect(await s.t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ args: { version: 1, fromVersion: 0 } });
  await expect(s.as.mutation(api.extract.start, { narrativeId })).rejects.toThrow("This version has already been read.");
});

test("line-check status includes older paused checks for the right resume and excludes finished checks", async () => {
  const s = await setup();
  const resumeId = await s.t.run((ctx) => ctx.db.insert("resumes", { workspaceId: s.workspaceId, text: "Resume", model: "test", at: 0 }));
  await s.job("lineCheck", "paused", { resumeId, line: "A supported line" });
  await s.job("lineCheck", "queued", { resumeId });
  await s.noise("lineCheck", { resumeId: "another-resume", line: "Elsewhere" });
  expect(await s.as.query(api.lineCheck.checking, { id: resumeId })).toEqual({ lines: ["A supported line"], summary: true });
});

test("project run maps retain each repository and same-work subject behind unrelated activity", async () => {
  const s = await setup();
  await s.job("project", "failed", { repo: "Octo/One" });
  await s.job("sameWork", "cancelled", { projectKey: "octo/one" });
  await s.noise();
  expect((await s.as.query(api.projects.runs, {})).runs).toEqual({ "octo/one": { status: "failed", error: null } });
  expect(await s.as.query(api.sameWork.last, {})).toEqual({ "octo/one": { status: "cancelled", error: null } });
});

test("outreach latest status follows the contact rather than requiring a pursuit argument on old jobs", async () => {
  const s = await setup();
  const { pursuitId, contactId } = await s.t.run(async (ctx) => {
    const companyId = await ctx.db.insert("companies", { workspaceId: s.workspaceId, name: "Northwind", found: [], at: 0 });
    const pursuitId = await ctx.db.insert("pursuits", { workspaceId: s.workspaceId, companyId, title: "Operations Lead", company: "Northwind", status: "preparing", timeline: [], changedAt: 0, at: 0 });
    const contactId = await ctx.db.insert("contacts", { workspaceId: s.workspaceId, pursuitId, name: "Dana Lee", at: 0 });
    return { pursuitId, contactId };
  });
  await s.job("outreach", "running", { contactId });
  await s.noise("outreach", { contactId: "another-contact" });
  expect((await s.as.query(api.people.list, { pursuitId })).people[0]).toMatchObject({ id: contactId, writing: true, failed: null });
  expect(await s.as.mutation(api.people.draft, { contactId })).toBeNull();
});

test("a paused message only occupies its own contact, not the whole pursuit", async () => {
  const s = await setup();
  const { contactId, second, pursuitId } = await s.t.run(async (ctx) => {
    const workspaceId = s.workspaceId;
    const companyId = await ctx.db.insert("companies", { workspaceId, name: "Northwind", found: [], at: 0 });
    const pursuitId = await ctx.db.insert("pursuits", { workspaceId, companyId, title: "Operations Lead", company: "Northwind", status: "preparing", timeline: [], changedAt: 0, at: 0 });
    const contact = (name: string) => ctx.db.insert("contacts", { workspaceId, pursuitId, name, at: 0 });
    return { contactId: await contact("Dana"), second: await contact("Alex"), pursuitId };
  });
  const outreach = await s.job("outreach", "paused", { contactId });
  expect(await s.as.mutation(api.people.draft, { contactId })).toBe(outreach);
  expect(await s.as.mutation(api.people.draft, { contactId: second })).not.toBeNull();
  const { people } = await s.as.query(api.people.list, { pursuitId });
  expect(people.find((c) => c.id === contactId)?.paused?.jobId).toBe(outreach);
  expect(people.find((c) => c.id === second)?.writing).toBe(true);
});

test("a paused line doesn't hold up a voice example but a paused example does", async () => {
  const s = await setup();
  await s.t.run((ctx) => ctx.db.insert("narratives", { workspaceId: s.workspaceId, kind: "career", title: "Operations", body: "I rebuilt onboarding.", version: 1, updatedAt: 0 }));
  await s.job("resume", "paused", { line: { factId: "a", resumeId: "b" } });
  const example = await s.as.mutation(api.resume.voiceExample, {});
  expect(example).not.toBeNull();
  await s.t.run((ctx) => ctx.db.patch(example!, { status: "paused" }));
  expect(await s.as.mutation(api.resume.voiceExample, {})).toBe(example);
});

test("only this workspace's paused question search holds its place", async () => {
  const s = await setup();
  const theirs = await s.t.run((ctx) => ctx.db.insert("jobs", { workspaceId: s.other, kind: "followups", status: "paused", args: {} }));
  const mine = await s.as.mutation(api.followups.start, {});
  expect(mine).not.toBeNull();
  await s.t.run((ctx) => ctx.db.patch(mine!, { status: "paused" }));
  expect(await s.as.mutation(api.followups.start, {})).toBeNull();
  await s.as.mutation(api.jobs.resume, { jobId: mine! });
  expect(await s.t.run((ctx) => ctx.db.get(theirs))).toMatchObject({ status: "paused" });
});

test("project deduplication includes older active reads after more than 300 same-kind completions", async () => {
  const s = await setup();
  await s.t.run((ctx) => ctx.db.insert("githubInstalls", { workspaceId: s.workspaceId, installationId: 77, account: "octo", selection: "selected", settingsUrl: "https://github.com/settings/installations/77", at: 0 }));
  await s.job("project", "running", { repo: "Octo/One" });
  await s.noise("project", { repo: "octo/other" });
  expect(await s.as.mutation(api.projects.read, { repos: ["octo/one"] })).toBe(0);
});
