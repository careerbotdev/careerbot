import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { staleLines } from "./factChanges";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const reply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "77".repeat(32);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const CHURN = "At Acme I cut churn by 20% across the book.";
const DEMOS = "I ran 30 demos a month.";
const HIRED = "I hired 4 CSMs.";
const CHURN_Q = "cut churn by 20%";
const CHURN_25 = "At Acme I cut churn by 25% across the book.";

// A workspace whose documents cite three stories: the base resume (current and an older version), a direction resume,
// a pursuit being prepared (its tailored resume, cover letter and answers) and a pursuit already sent.
async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    for (const task of ["resume", "letter"] as const) await ctx.db.insert("aiSettings", { workspaceId: w, task, model: "test/model" });
    return { u, w };
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey: "acme", sources: [], at: 0, data: { employer: "Acme", title: "Head of CS", start: "2021-01" } });
    const story = async (title: string, body: string) => {
      const id = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title, body, version: 1, updatedAt: 0 });
      await ctx.db.insert("narrativeVersions", { workspaceId: w, narrativeId: id, version: 1, title, body, at: 0 });
      return id;
    };
    const churn = await story("Churn", CHURN);
    const demos = await story("Demos", DEMOS);
    const hired = await story("Hiring", HIRED);
    const src = (narrativeId: Id<"narratives">, quote: string) => [{ narrativeId, version: 1, quotes: [quote] }];
    const cs = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", sources: [], at: 0, data: { name: "Customer Success" } });
    type B = { text: string; factIds: string[]; sources: { narrativeId: Id<"narratives">; version: number; quotes: string[] }[] };
    const doc = (bullets: B[]) => ({ summary: "S", experience: [{ roleKey: "acme", employer: "Acme", title: "Head of CS", bullets }], skills: [] });
    const all: B[] = [
      { text: "Cut churn 20% across the book.", factIds: [], sources: src(churn, CHURN_Q) },
      { text: "Ran 30 demos a month.", factIds: [], sources: src(demos, "ran 30 demos a month") },
      { text: "Hired four CSMs.", factIds: [], sources: src(hired, "hired 4 CSMs") },
    ];
    const writtenFrom = { roles: [], facts: [], projects: [], insights: [], stories: [churn, demos, hired].map((id) => ({ id, mark: "1" })) };
    await ctx.db.insert("resumes", { workspaceId: w, doc: doc(all.slice(0, 1)), writtenFrom, model: "m", at: 0 });
    const base = await ctx.db.insert("resumes", { workspaceId: w, doc: doc(all), writtenFrom, model: "m", at: 1 });
    const direction = await ctx.db.insert("resumes", { workspaceId: w, doc: doc(all.slice(1, 2)), directionId: cs, model: "m", at: 1 });
    const company = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const posting = (externalId: string, title: string) =>
      ctx.db.insert("postings", { workspaceId: w, companyId: company, provider: "lever", externalId, url: `https://jobs.lever.co/beta/${externalId}`, title, remote: false, firstSeen: 0, lastSeen: 0 });
    const pursuit = (postingId: Id<"postings">, title: string) =>
      ctx.db.insert("pursuits", {
        workspaceId: w,
        postingId,
        companyId: company,
        title,
        company: "Beta",
        status: "preparing",
        answers: [{ question: "Why you?", answer: "I cut churn by a fifth.", factIds: [], sources: src(churn, CHURN_Q), at: 1 }],
        timeline: [{ at: 1, event: "started" }],
        changedAt: 1,
        at: 1,
      });
    const letter = (pursuitId: Id<"pursuits">) =>
      ctx.db.insert("letters", { workspaceId: w, pursuitId, paragraphs: [{ text: "Dear Beta,", factIds: [] }, { text: "At Acme I cut churn by 20%.", factIds: [], sources: src(churn, CHURN_Q) }], at: 1 });
    const open = await posting("1", "Onboarding Manager");
    const openPursuit = await pursuit(open, "Onboarding Manager");
    const tailored = await ctx.db.insert("resumes", { workspaceId: w, doc: doc(all.slice(0, 2)), directionId: cs, posting: "Onboarding Manager", postingId: open, model: "m", at: 1 });
    const openLetter = await letter(openPursuit);
    const sentPosting = await posting("2", "CS Lead");
    const sentPursuit = await pursuit(sentPosting, "CS Lead");
    const sentResume = await ctx.db.insert("resumes", { workspaceId: w, doc: doc(all.slice(0, 1)), directionId: cs, posting: "CS Lead", postingId: sentPosting, model: "m", at: 1 });
    const sentLetter = await letter(sentPursuit);
    return { churn, demos, hired, cs, base, direction, tailored, openPursuit, openLetter, sentPursuit, sentResume, sentLetter };
  });
  await asA.mutation(api.pursuits.setStatus, { id: ids.sentPursuit, status: "applied" });
  vi.setSystemTime(new Date("2026-09-02T12:00:00Z"));
  // Runs what's scheduled with the model replying `content`; returns the user messages sent.
  const run = async (content: unknown) => {
    const f = vi.fn(async () => reply(content));
    vi.stubGlobal("fetch", f);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return f.mock.calls.map((c) => (JSON.parse((c as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] }).messages[1].content);
  };
  const listed = async () => {
    const documents = await asA.query(api.factChanges.documents, {});
    expect(await asA.query(api.factChanges.slots, {})).toEqual(documents.map((d) => d.slot));
    return documents.map((d) => [d.target.kind, d.target.id, d.lines, d.rejected]);
  };
  const edit = (id: Id<"narratives">, body: string) => asA.mutation(api.narratives.save, { id, title: "", body });
  const reject = (narrativeId: Id<"narratives">) => asA.mutation(api.sources.reject, { source: { narrativeId } });
  const q = (story: Id<"narratives">, quote: string) => ({ story, quote });
  return { t, asA, run, listed, edit, reject, q, ...ids };
}

test("staleLines: a newer version flags a line even when its quotes are still there; rejected or deleted wins; fact lines never", () => {
  const a = "a" as Id<"narratives">;
  const b = "b" as Id<"narratives">;
  const lines = [
    { text: "One", factIds: [], sources: [{ narrativeId: a, version: 1, quotes: ["cut churn"] }] },
    { text: "Two", factIds: [], sources: [{ narrativeId: a, version: 1, quotes: ["cut churn"] }, { narrativeId: b, version: 1, quotes: ["x"] }] },
    { text: "Three", factIds: ["f1"] },
    { text: "Four", factIds: [], sources: [{ narrativeId: a, version: 2, quotes: ["cut churn"] }] },
  ];
  const told = {
    now: new Map([["a", { version: 2, rejected: false }]]),
    stories: new Map([["a", { title: "A", kind: "career", body: "I cut churn a lot." }]]),
  };
  expect(staleLines(lines, told)).toEqual([
    { index: 0, text: "One", theirs: null, sources: lines[0].sources, change: "edited", stories: [{ id: a, title: "A", kind: "career", cited: 1, now: 2, quotes: ["cut churn"], gone: [] }] },
    {
      index: 1, text: "Two", theirs: null, sources: lines[1].sources, change: "rejected",
      stories: [
        { id: a, title: "A", kind: "career", cited: 1, now: 2, quotes: ["cut churn"], gone: [] },
        { id: b, title: "A deleted story", kind: "career", cited: 1, now: null, quotes: ["x"], gone: ["x"] },
      ],
    },
  ]);
});

test("Editing a cited story marks exactly the documents in use that cite it, never one sent, even with every quote still there", async () => {
  const s = await setup();
  expect(await s.listed()).toEqual([]);
  await s.edit(s.churn, `${CHURN} Mostly enterprise accounts.`);
  expect(await s.listed()).toEqual([
    ["resume", s.base, 1, false],
    ["resume", s.tailored, 1, false],
    ["letter", s.openLetter, 1, false],
    ["answers", s.openPursuit, 1, false],
  ]);
  const base = await s.asA.query(api.factChanges.forDocument, { target: { kind: "resume", id: s.base } });
  expect(base?.stale.map((x) => [x.index, x.text, x.change, x.stories.map((c) => [c.id, c.cited, c.now, c.gone])])).toEqual([[0, "Cut churn 20% across the book.", "edited", [[s.churn, 1, 2, []]]]]);
  expect(base?.stories[s.churn]).toEqual({ title: "Churn", kind: "career" });
  // Sent as it is: nothing offered, and nothing to start.
  expect(await s.asA.query(api.factChanges.forDocument, { target: { kind: "resume", id: s.sentResume } })).toBeNull();
  expect(await s.asA.query(api.factChanges.forDocument, { target: { kind: "letter", id: s.sentLetter } })).toBeNull();
  await expect(s.asA.mutation(api.factChanges.update, { target: { kind: "letter", id: s.sentLetter } })).rejects.toThrow("sent as it is");
});

test("Rejecting a cited story marks exactly the documents that cite it as rejected, until it's restored", async () => {
  const s = await setup();
  await s.reject(s.demos);
  expect(await s.listed()).toEqual([
    ["resume", s.base, 1, true],
    ["resume", s.direction, 1, true],
    ["resume", s.tailored, 1, true],
  ]);
  const direction = await s.asA.query(api.factChanges.forDocument, { target: { kind: "resume", id: s.direction } });
  expect(direction?.stale.map((x) => [x.text, x.change, x.stories.map((c) => [c.id, c.now])])).toEqual([["Ran 30 demos a month.", "rejected", [[s.demos, null]]]]);
  await s.asA.mutation(api.sources.restore, { source: { narrativeId: s.demos } });
  expect(await s.listed()).toEqual([]);
});

test("Applying an update changes only the affected lines, re-checks the quotes, keeps their own words unless chosen, and leaves what was sent alone", async () => {
  const s = await setup();
  const sentBefore = await s.t.run(async (ctx) => ({ pursuit: (await ctx.db.get(s.sentPursuit))!.sent, resume: (await ctx.db.get(s.sentResume))!.doc, letters: (await ctx.db.query("letters").collect()).length }));
  // A line of the tailored resume in their own words from before the story changed.
  await s.t.run((ctx) => ctx.db.patch(s.tailored, { layout: { roles: [], words: [{ text: "Cut churn 20% across the book.", to: "Brought churn down by a fifth." }] } }));
  await s.edit(s.churn, CHURN_25);
  await s.reject(s.demos);

  // The base resume: the edited story's line reworded, the rejected one's line gone.
  const base = { kind: "resume" as const, id: s.base };
  expect(await s.asA.mutation(api.factChanges.update, { target: base })).not.toBeNull();
  const sent = await s.run({ lines: [{ index: 0, text: "Cut churn 25% across the book.", quotes: [s.q(s.churn, "cut churn by 25%")] }, { index: 1, text: "", quotes: [] }] });
  // The story as it reads now, and as it read when the line was written.
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(CHURN_25);
  expect(sent[0]).toContain(CHURN);
  const offered = await s.asA.query(api.factChanges.forDocument, { target: base });
  expect(offered?.update?.lines.map((l) => [l.before, l.text, l.change, l.use, l.sources])).toEqual([
    ["Cut churn 20% across the book.", "Cut churn 25% across the book.", "edited", true, [{ narrativeId: s.churn, version: 2, quotes: ["cut churn by 25%"] }]],
    ["Ran 30 demos a month.", "", "rejected", true, []],
  ]);
  await s.asA.mutation(api.factChanges.apply, { target: base });
  const after = await s.t.run(async (ctx) => (await ctx.db.get(s.base))!);
  expect(after.doc!.experience[0].bullets).toEqual([
    { text: "Cut churn 25% across the book.", factIds: [], sources: [{ narrativeId: s.churn, version: 2, quotes: ["cut churn by 25%"] }] },
    { text: "Hired four CSMs.", factIds: [], sources: [{ narrativeId: s.hired, version: 1, quotes: ["hired 4 CSMs"] }] },
  ]);
  expect(after.writtenFrom!.stories!.map((m) => [m.id, m.mark])).toEqual([
    [s.churn, "2"],
    [s.demos, "1"],
    [s.hired, "1"],
  ]);
  expect((await s.asA.query(api.factChanges.forDocument, { target: base }))?.stale).toEqual([]);

  // The tailored resume: their own words stay unless they choose the new line, and stay flagged until they edit them.
  const tailored = { kind: "resume" as const, id: s.tailored };
  await s.asA.mutation(api.factChanges.update, { target: tailored });
  await s.run({ lines: [{ index: 0, text: "Cut churn 25% across the book.", quotes: [s.q(s.churn, "cut churn by 25%")] }, { index: 1, text: "", quotes: [] }] });
  expect((await s.asA.query(api.factChanges.forDocument, { target: tailored }))?.update?.lines.map((l) => [l.theirs, l.use])).toEqual([
    ["Brought churn down by a fifth.", false],
    [null, true],
  ]);
  await s.asA.mutation(api.factChanges.apply, { target: tailored });
  const t = await s.t.run(async (ctx) => (await ctx.db.get(s.tailored))!);
  expect(t.doc!.experience[0].bullets.map((b) => b.text)).toEqual(["Cut churn 20% across the book."]);
  expect(t.layout?.words?.map((w) => [w.text, w.to])).toEqual([["Cut churn 20% across the book.", "Brought churn down by a fifth."]]);
  const kept = (await s.asA.query(api.factChanges.forDocument, { target: tailored }))!;
  expect([kept.update, kept.stale.map((x) => [x.theirs, x.change])]).toEqual([null, [["Brought churn down by a fifth.", "edited"]]]);
  // Their words edited: the line holds the story as it reads now.
  await s.asA.mutation(api.resume.setWords, { id: s.tailored, text: "Cut churn 20% across the book.", to: "Brought churn down by a quarter." });
  expect((await s.asA.query(api.factChanges.forDocument, { target: tailored }))?.stale).toEqual([]);

  // The cover letter: a new version with only the paragraph on the edited story changed.
  const letter = { kind: "letter" as const, id: s.openLetter };
  await s.asA.mutation(api.factChanges.update, { target: letter });
  await s.run({ lines: [{ index: 0, text: "At Acme I cut churn by 25%.", quotes: [s.q(s.churn, "cut churn by 25%")] }] });
  await s.asA.mutation(api.factChanges.apply, { target: letter });
  const versions = await s.asA.query(api.letters.forPursuit, { pursuitId: s.openPursuit });
  expect(versions.versions.map((v) => v.paragraphs.map((p) => p.text))).toEqual([
    ["Dear Beta,", "At Acme I cut churn by 25%."],
    ["Dear Beta,", "At Acme I cut churn by 20%."],
  ]);
  expect(await s.listed()).toEqual([
    ["resume", s.direction, 1, true],
    ["answers", s.openPursuit, 1, false],
  ]);

  // What was sent is exactly as it was.
  const sentAfter = await s.t.run(async (ctx) => ({ pursuit: (await ctx.db.get(s.sentPursuit))!.sent, resume: (await ctx.db.get(s.sentResume))!.doc, letters: (await ctx.db.query("letters").collect()).length }));
  expect(sentAfter).toEqual({ ...sentBefore, letters: sentBefore.letters + 1 });
});

test("A story edited or rejected after the lines were written: applying is refused and changes nothing", async () => {
  const s = await setup();
  const base = { kind: "resume" as const, id: s.base };
  const read = () => s.t.run(async (ctx) => (await ctx.db.get(s.base))!);
  await s.edit(s.churn, CHURN_25);
  await s.asA.mutation(api.factChanges.update, { target: base });
  await s.run({ lines: [{ index: 0, text: "Cut churn 25% across the book.", quotes: [s.q(s.churn, "cut churn by 25%")] }] });
  const before = await read();

  // Edited again before Apply.
  await s.edit(s.churn, "At Acme I cut churn by 30% across the book.");
  await expect(s.asA.mutation(api.factChanges.apply, { target: base })).rejects.toThrow("A story changed since these lines were written. Update them again.");
  expect(await read()).toEqual(before);

  // Written again, then the story rejected before Apply.
  await s.asA.mutation(api.factChanges.update, { target: base });
  await s.run({ lines: [{ index: 0, text: "Cut churn 30% across the book.", quotes: [s.q(s.churn, "cut churn by 30%")] }] });
  expect((await s.asA.query(api.factChanges.forDocument, { target: base }))?.update?.lines.map((l) => l.text)).toEqual(["Cut churn 30% across the book."]);
  await s.reject(s.churn);
  await expect(s.asA.mutation(api.factChanges.apply, { target: base })).rejects.toThrow("A story changed since these lines were written. Update them again.");
  expect(await read()).toEqual(before);
});

test("A story rejected when the lines were written and restored before Apply: applying is refused and changes nothing", async () => {
  const s = await setup();
  const base = { kind: "resume" as const, id: s.base };
  const read = () => s.t.run(async (ctx) => (await ctx.db.get(s.base))!);
  await s.reject(s.demos);
  await s.asA.mutation(api.factChanges.update, { target: base });
  await s.run({ lines: [{ index: 0, text: "", quotes: [] }] });
  expect((await s.asA.query(api.factChanges.forDocument, { target: base }))?.update?.lines.map((l) => [l.before, l.text])).toEqual([["Ran 30 demos a month.", ""]]);
  const before = await read();
  await s.asA.mutation(api.sources.restore, { source: { narrativeId: s.demos } });
  await expect(s.asA.mutation(api.factChanges.apply, { target: base })).rejects.toThrow("A story changed since these lines were written. Update them again.");
  expect(await read()).toEqual(before);
});

test("per-document line updates do not disappear or duplicate behind unrelated job traffic", async () => {
  const s = await setup();
  await s.edit(s.churn, CHURN_25);
  const target = { kind: "resume" as const, id: s.base };
  await s.t.run(async (ctx) => {
    const workspaceId = (await ctx.db.get(s.base))!.workspaceId;
    await ctx.db.insert("jobs", { workspaceId, kind: "lineUpdate", args: { target }, status: "paused" });
    for (let i = 0; i < 120; i++) await ctx.db.insert("jobs", { workspaceId, kind: "roles", args: {}, status: "done" });
  });
  expect((await s.asA.query(api.factChanges.forDocument, { target }))?.run?.status).toBe("paused");
  expect((await s.asA.query(api.factChanges.documents, {})).find((d) => d.target.id === s.base)?.writing).toBe(true);
  expect(await s.asA.mutation(api.factChanges.update, { target })).toBeNull();
});

test("updating one role preserves a different role's own wording of the same sentence", async () => {
  const s = await setup();
  const sentence = "Reduced customer churn.";
  await s.t.run(async (ctx) => {
    const r = (await ctx.db.get(s.base))!;
    await ctx.db.insert("items", { workspaceId: r.workspaceId, kind: "role", status: "approved", roleKey: "beta", sources: [], at: 0, data: { employer: "Beta", title: "CS Lead" } });
    await ctx.db.patch(s.base, {
      doc: { summary: "S", experience: [
        { roleKey: "acme", employer: "Acme", title: "Head of CS", bullets: [{ text: sentence, factIds: [], sources: [{ narrativeId: s.churn, version: 1, quotes: [CHURN_Q] }] }] },
        { roleKey: "beta", employer: "Beta", title: "CS Lead", bullets: [{ text: sentence, factIds: [], sources: [{ narrativeId: s.hired, version: 1, quotes: ["hired 4 CSMs"] }] }] },
      ], skills: [] },
    });
  });
  await s.asA.mutation(api.resume.setWords, { id: s.base, text: sentence, roleKey: "acme", to: "Acme's wording." });
  await s.asA.mutation(api.resume.setWords, { id: s.base, text: sentence, roleKey: "beta", to: "Beta's wording." });
  await s.edit(s.churn, CHURN_25);
  const target = { kind: "resume" as const, id: s.base };
  await s.asA.mutation(api.factChanges.update, { target });
  await s.run({ lines: [{ index: 0, text: "Cut churn by 25%.", quotes: [s.q(s.churn, "cut churn by 25%")] }] });
  expect((await s.asA.query(api.factChanges.forDocument, { target }))?.update?.lines.map((l) => l.theirs)).toEqual(["Acme's wording."]);
  await s.asA.mutation(api.factChanges.setUse, { target, index: 0, use: true });
  await s.asA.mutation(api.factChanges.apply, { target });
  const after = await s.t.run((ctx) => ctx.db.get(s.base));
  expect(after!.doc!.experience.map((e) => e.bullets[0].text)).toEqual(["Cut churn by 25%.", sentence]);
  expect(after!.layout!.words!.map((w) => [w.roleKey, w.text, w.to])).toEqual([["beta", sentence, "Beta's wording."]]);
});
