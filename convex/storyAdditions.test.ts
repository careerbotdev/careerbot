import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { staleLines } from "./factChanges";
import { seedModelPrices } from "./modelPrices.testing";
import { backgroundNarratives } from "./recordContext";
import { storiesOf } from "./resume";
import { citeStatus } from "./resumeDoc";
import schema from "./schema";
import { seal } from "./secretBox";
import { titleOf } from "./storyAdditions";
import { ensureWorkspace } from "./workspaces";

// Additions to a job's story work with facts off: stories are the record.
vi.mock("./factsSwitch", () => ({ factsOn: () => false }));

const modules = import.meta.glob("./**/*.ts");
const reply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "55".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const STORY = "I joined Acme in 2021 and run customer success.";

// Someone working at Acme now, with a story for that job (linked to its role) and, optionally, none.
async function setup({ story = true } = {}) {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    for (const task of ["ask", "extract"] as const) await ctx.db.insert("aiSettings", { workspaceId: w, task, model: "test/model" });
    await ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey: "acme", sources: [], at: 0, data: { employer: "Acme", title: "Head of CS", start: "2021-01" } });
    return { u, w };
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  const storyId = story ? await asA.mutation(api.narratives.create, { kind: "career", title: "Acme", body: STORY }) : null;
  if (storyId) await asA.mutation(api.narratives.link, { id: storyId, roleKey: "acme" });
  // A pursuit at a company: Acme is an internal move.
  const pursuitAt = async (company: string) => {
    const postingId = await t.run(async (ctx) => {
      const c = await ctx.db.insert("companies", { workspaceId: w, name: company, found: [], at: 0 });
      return ctx.db.insert("postings", { workspaceId: w, companyId: c, provider: "lever", externalId: company, url: `https://jobs.lever.co/${company}/1`, title: "Director of CS", remote: false, firstSeen: 0, lastSeen: 0 });
    });
    return asA.mutation(api.pursuits.start, { postingId });
  };
  const approve = (pursuitId: Id<"pursuits">, texts: string[]) => t.run((ctx) => ctx.db.patch(pursuitId, { known: texts.map((text) => ({ kind: "record" as const, text, state: "approved" as const })) }));
  const notes = () => t.run((ctx) => ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", w).eq("kind", "note")).collect());
  return { t, w, asA, storyId, pursuitAt, approve, notes };
}

test("a title says what a note holds: its first sentence, cut short at a word", () => {
  expect(titleOf("Built the renewal forecast in Looker. It cut misses by half.")).toBe("Built the renewal forecast in Looker");
  expect(titleOf("Rebuilt the onboarding playbook for every mid-market customer we signed across three regions in a year")).toBe("Rebuilt the onboarding playbook for every mid-market…");
});

test("What you know at their own company is an addition to that job's story; taking it saves a new version with it at the end", async () => {
  const { t, asA, storyId, pursuitAt, approve, notes } = await setup();
  const pursuitId = await pursuitAt("Acme");
  await approve(pursuitId, ["Built the renewal forecast in Looker.", "Ran the QBR program."]);
  await t.mutation(internal.known.send, { pursuitId });
  expect(await notes()).toEqual([]);
  const update = await asA.query(api.storyUpdate.forStory, { id: storyId! });
  expect(update?.changes).toEqual([{ find: "", put: "Built the renewal forecast in Looker.\n\nRan the QBR program.", why: "From What you know at Acme", add: true, fits: true }]);
  // Sent: it can't be sent twice.
  expect(await t.mutation(internal.known.send, { pursuitId })).toBe(0);

  expect(await asA.mutation(api.storyUpdate.accept, { id: storyId! })).toBe(2);
  const story = await asA.query(api.narratives.get, { id: storyId! });
  expect(story?.body).toBe(`${STORY}\n\nBuilt the renewal forecast in Looker.\n\nRan the QBR program.`);
  expect(story?.versions.map((x) => x.version)).toEqual([2, 1]);
  expect(await asA.query(api.storyUpdate.forStory, { id: storyId! })).toBeNull();
});

test("leaving an addition keeps the story as it was", async () => {
  const { t, w, asA, storyId } = await setup();
  const id = await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "followup", status: "proposed", roleKey: "acme", sources: [], at: 0, data: { question: "How big was the team?", why: "", factId: null } }));
  await asA.mutation(api.followups.answer, { id, answer: "Eight people, two of them leads." });
  const update = await asA.query(api.storyUpdate.forStory, { id: storyId! });
  expect(update?.changes?.map((c) => [c.put, c.add])).toEqual([["Eight people, two of them leads.", true]]);
  await asA.mutation(api.storyUpdate.discard, { id: storyId! });
  const story = await asA.query(api.narratives.get, { id: storyId! });
  expect([story?.body, story?.version]).toEqual([STORY, 1]);
});

test("with no story for the job, What you know is a note linked to its role, titled by what it holds, nested under the story once there is one", async () => {
  const { t, asA, pursuitAt, approve, notes } = await setup({ story: false });
  const pursuitId = await pursuitAt("Acme");
  await approve(pursuitId, ["Built the renewal forecast in Looker. It cut misses by half."]);
  await t.mutation(internal.known.send, { pursuitId });
  const [note] = await notes();
  expect([note.title, note.roleKey]).toEqual(["Built the renewal forecast in Looker", "acme"]);
  expect((await asA.query(api.narratives.list)).find((n) => n.id === note._id)?.under).toBeNull();
  const storyId = await asA.mutation(api.narratives.create, { kind: "career", title: "Acme", body: STORY });
  await asA.mutation(api.narratives.link, { id: storyId, roleKey: "acme" });
  expect((await asA.query(api.narratives.list)).find((n) => n.id === note._id)?.under).toBe(storyId);
});

test("something Ask learned about Acme on a pursuit at Beta stays an unlinked note: never under Beta, never an addition by itself", async () => {
  const { t, asA, storyId, pursuitAt, notes } = await setup();
  const pursuitId = await pursuitAt("Beta");
  await asA.mutation(api.ask.ask, { pursuitId, text: "Should I mention I ran the Zendesk migration at Acme?" });
  vi.stubGlobal("fetch", vi.fn(async () => reply({ answer: "Yes, once it's in your record.", framing: true, quotes: [], learned: ["Ran the Zendesk migration at Acme"] })));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const [note] = await notes();
  expect([note.title, note.roleKey]).toEqual(["Ran the Zendesk migration at Acme", undefined]);
  expect((await asA.query(api.narratives.list)).find((n) => n.id === note._id)?.under).toBeNull();
  expect(await asA.query(api.storyUpdate.forStory, { id: storyId! })).toBeNull();
});

test("folding a job's notes into its story is idempotent; taken, the note is kept, out of the evidence, and a line citing it is flagged as changed", async () => {
  const { t, w, asA, storyId, pursuitAt, notes } = await setup();
  const pursuitId = await pursuitAt("Acme");
  // A note from before, made by What you know.
  const noteId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "What you know at Acme", body: "At Acme, where I work now:\n\nBuilt the renewal forecast in Looker.", version: 1, updatedAt: 0 });
    await ctx.db.patch(pursuitId, { known: [{ kind: "record", text: "Built the renewal forecast in Looker.", state: "approved", noteId: id }] });
    return id;
  });
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 1 });
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 0 });
  const update = await asA.query(api.storyUpdate.forStory, { id: storyId! });
  expect(update?.changes?.map((c) => c.put)).toEqual(["Built the renewal forecast in Looker."]);
  // Waiting, it shows under the story.
  expect((await asA.query(api.narratives.list)).find((n) => n.id === noteId)?.under).toBe(storyId);

  await asA.mutation(api.storyUpdate.accept, { id: storyId! });
  expect((await notes())[0].foldedInto).toBe(storyId);
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 0 });
  expect((await asA.query(api.narratives.list)).map((n) => n.id)).not.toContain(noteId);
  expect((await asA.query(api.narratives.get, { id: noteId }))?.foldedInto).toBe(storyId);
  const evidence = await t.run((ctx) => backgroundNarratives(ctx, w));
  expect(evidence.map((s) => s.id)).toEqual([storyId]);

  const sources = [{ narrativeId: noteId, version: 1, quotes: ["Built the renewal forecast in Looker."] }];
  const { now, all } = await t.run(async (ctx) => {
    const s = await storiesOf(ctx, w);
    return { now: [...s.now], all: s.all.map((n) => ({ id: String(n._id), title: n.title, kind: n.kind, body: n.body })) };
  });
  const told = { now: new Map(now), stories: new Map(all.map((n) => [n.id, n])) };
  expect(citeStatus(sources, told.now)).toBe("edited");
  const [stale] = staleLines([{ text: "Built a renewal forecast.", factIds: [], sources }], told);
  expect(stale.change).toBe("edited");
  expect(stale.stories.map((c) => [c.id, c.now, c.gone])).toEqual([
    [noteId, 1, []],
    [storyId, 2, []],
  ]);
});

test("leaving a folded note's addition leaves the note as it was", async () => {
  const { t, w, asA, storyId, notes } = await setup();
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Team", body: "I hired the first two leads.", version: 1, updatedAt: 0, roleKey: "acme" }));
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 1 });
  await asA.mutation(api.storyUpdate.discard, { id: storyId! });
  const [note] = await notes();
  expect([note.foldedInto, note.body]).toEqual([undefined, "I hired the first two leads."]);
  expect((await asA.query(api.narratives.get, { id: storyId! }))?.version).toBe(1);
});

test("two notes CareerBot made with the same title are renamed for what each holds before you take or leave them; a title you wrote is kept", async () => {
  const { t, w, asA, storyId, notes } = await setup();
  await t.run(async (ctx) => {
    for (const body of ["At Acme, where I work now:\n\nBuilt the renewal forecast in Looker.", "At Acme, where I work now:\n\nRan the Gainsight rollout for 40 accounts."])
      await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "What you know at Acme", body, version: 1, updatedAt: 0, roleKey: "acme" });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Team", body: "I hired the first two leads.", version: 1, updatedAt: 0, roleKey: "acme" });
  });
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 3 });
  expect((await notes()).map((n) => n.title).sort()).toEqual(["Built the renewal forecast in Looker", "Ran the Gainsight rollout for 40 accounts", "Team"]);
  const labels = (await asA.query(api.storyUpdate.forStory, { id: storyId! }))!.changes!.map((c) => c.why);
  expect(new Set(labels).size).toBe(3);
  expect(labels).toContain("From your note “Team”");
});

test("an older What you know note with no job on it, left as a note, stays under that job's story", async () => {
  const { t, w, asA, storyId, pursuitAt } = await setup();
  const pursuitId = await pursuitAt("Acme");
  const noteId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "What you know at Acme", body: "At Acme, where I work now:\n\nBuilt the renewal forecast in Looker.", version: 1, updatedAt: 0 });
    await ctx.db.patch(pursuitId, { known: [{ kind: "record", text: "Built the renewal forecast in Looker.", state: "approved", noteId: id }] });
    return id;
  });
  expect(await t.mutation(internal.storyAdditions.foldNotes, { workspaceId: w })).toEqual({ proposed: 1 });
  await asA.mutation(api.storyUpdate.discard, { id: storyId! });
  expect((await asA.query(api.narratives.list)).find((n) => n.id === noteId)?.under).toBe(storyId);
});
