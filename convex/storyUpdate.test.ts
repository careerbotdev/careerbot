import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

// Update story takes corrections made in facts: pinned on, the contract for the dormant facts-on code (factsSwitch).
vi.mock("./factsSwitch", () => ({ factsOn: () => true }));

const modules = import.meta.glob("./**/*.ts");
const modelReply = (content: string) =>
  Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.001 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "44".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

// Someone with one read story and two approved facts from it, one of which they corrected by hand afterwards.
async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const [a, b] = await t.run(async (ctx) => {
    const ids = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      const u = await ctx.db.insert("users", { email });
      const w = await ensureWorkspace(ctx, u);
      await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
      await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "extract", model: "test/model" });
      ids.push({ u, w });
    }
    return ids;
  });
  const asA = t.withIdentity({ subject: `${a.u}|s` });
  const asB = t.withIdentity({ subject: `${b.u}|s` });
  const body = "I joined Brightwater in 2021. I won the Golden Ladle award in 2023. I ran the co-packer program.";
  const id = await asA.mutation(api.narratives.create, { kind: "career", title: "Brightwater", body });
  // The story was read.
  await t.run(async (ctx) => void (await ctx.db.insert("jobs", { workspaceId: a.w, kind: "extract", args: { narrativeId: id, version: 1, again: false }, status: "done", origin: "you" })));
  const [award, program] = await t.run(async (ctx) => {
    const fact = (text: string, quote: string) => ctx.db.insert("items", { workspaceId: a.w, kind: "fact", status: "approved", roleKey: "bw", data: { text }, sources: [{ narrativeId: id, version: 1, quotes: [quote] }], at: 0 });
    return [await fact("Won the Golden Ladle award in 2023.", "I won the Golden Ladle award in 2023."), await fact("Ran the co-packer program.", "I ran the co-packer program.")];
  });
  // Runs what's scheduled with the model replying `changes`; returns what it was sent.
  const run = async (changes: unknown[]) => {
    const f = vi.fn(async () => modelReply(JSON.stringify({ changes })));
    vi.stubGlobal("fetch", f);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return f.mock.calls.map((c) => JSON.parse((c as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] });
  };
  return { t, asA, asB, id, award, program, body, run };
}

test("a story takes the corrections made in its facts: only passages found once change, the new version counts as read, and the fact points at its passage", async () => {
  const { t, asA, asB, id, award, program, body, run } = await setup();
  // Nothing corrected yet: nothing to bring up to date.
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(0);
  await expect(asA.mutation(api.storyUpdate.start, { id })).rejects.toThrow("already says");
  await asA.mutation(api.extract.edit, { id: award, text: "Won the Golden Ladle award in 2024." });
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(1);
  await expect(asB.mutation(api.storyUpdate.start, { id })).rejects.toThrow("Not found");
  expect(await asB.query(api.storyUpdate.forStory, { id })).toBeNull();

  expect(await asA.mutation(api.storyUpdate.start, { id })).not.toBeNull();
  expect(await asA.mutation(api.storyUpdate.start, { id })).toBeNull();
  const sent = await run([
    { find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2024.", factId: award, why: "The award was in 2024" },
    // Left out: a passage that isn't in the story, one that's there twice, and one that changes nothing.
    { find: "I never said this.", put: "x", factId: award, why: "" },
    { find: "I ", put: "We ", factId: program, why: "" },
    { find: "I ran the co-packer program.", put: "I ran the co-packer program.", factId: program, why: "" },
    // And one that names no corrected fact.
    { find: "I joined Brightwater in 2021.", put: "I joined Brightwater in 2020.", factId: "made-up", why: "" },
  ]);
  // Only the fact they corrected is sent, as it was read and as it reads now.
  expect(sent[0].messages[1].content).toContain("Won the Golden Ladle award in 2023.");
  expect(sent[0].messages[1].content).toContain("Won the Golden Ladle award in 2024.");
  expect(sent[0].messages[1].content).not.toContain("Ran the co-packer program.");
  let s = await asA.query(api.storyUpdate.forStory, { id });
  expect(s).toMatchObject({ corrections: 0, last: { status: "done" }, changes: [{ find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2024.", why: "The award was in 2024", fits: true }] });
  // The story itself is untouched until they take the changes, and a second run waits for that.
  expect((await asA.query(api.narratives.get, { id }))?.body).toBe(body);
  await expect(asA.mutation(api.storyUpdate.start, { id })).rejects.toThrow("waiting first");

  await expect(asB.mutation(api.storyUpdate.accept, { id })).rejects.toThrow("Nothing to update");
  expect(await asA.mutation(api.storyUpdate.accept, { id })).toBe(2);
  const story = await asA.query(api.narratives.get, { id });
  expect([story?.version, story?.body]).toEqual([2, body.replace("2023", "2024")]);
  expect(story?.versions.map((v) => v.version)).toEqual([2, 1]);
  // Version 2 counts as read: nothing asks for a paid read of what the record already says.
  expect((await asA.query(api.extract.runFor, { narrativeId: id }))?.lastRead).toBe(2);
  // The corrected fact's source is the passage that now holds it; the other fact's is as it was.
  const facts = await t.run(async (ctx) => [await ctx.db.get(award), await ctx.db.get(program)]);
  expect(facts.map((f) => f?.sources)).toEqual([[{ narrativeId: id, version: 2, quotes: ["I won the Golden Ladle award in 2024."] }], [{ narrativeId: id, version: 1, quotes: ["I ran the co-packer program."] }]]);
  s = await asA.query(api.storyUpdate.forStory, { id });
  expect([s?.corrections, s?.changes]).toEqual([0, null]);
});

test("changes can be left: one by one, or all, and what was left isn't offered again until they correct something new", async () => {
  const { asA, id, award, program, body, run } = await setup();
  await asA.mutation(api.extract.edit, { id: award, text: "Won the Golden Ladle award in 2024." });
  await asA.mutation(api.extract.edit, { id: program, text: "Ran the co-packer program for 12 plants." });
  await asA.mutation(api.storyUpdate.start, { id });
  await run([
    { find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2024.", factId: award, why: "" },
    { find: "I ran the co-packer program.", put: "I ran the co-packer program for 12 plants.", factId: program, why: "" },
  ]);
  // Without the first: only the second is made.
  await asA.mutation(api.storyUpdate.accept, { id, without: [0] });
  expect((await asA.query(api.narratives.get, { id }))?.body).toBe(body.replace("program.", "program for 12 plants."));
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(0);

  // A new correction is offered; leaving its change keeps the story as it is and doesn't offer it again.
  vi.setSystemTime(Date.now() + 60_000);
  await asA.mutation(api.extract.edit, { id: award, text: "Won the Golden Ladle award in 2025." });
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(1);
  await asA.mutation(api.storyUpdate.start, { id });
  await run([{ find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2025.", factId: award, why: "" }]);
  await asA.mutation(api.storyUpdate.discard, { id });
  const s = await asA.query(api.storyUpdate.forStory, { id });
  expect([s?.corrections, s?.changes, (await asA.query(api.narratives.get, { id }))?.version]).toEqual([0, null, 2]);
});

test("a run that finds nothing to change marks the story up to date and leaves it as it is", async () => {
  const { asA, id, award, body, run } = await setup();
  await asA.mutation(api.extract.edit, { id: award, text: "Won the 2023 Golden Ladle award." });
  await asA.mutation(api.storyUpdate.start, { id });
  await run([]);
  const s = await asA.query(api.storyUpdate.forStory, { id });
  expect([s?.corrections, s?.changes, (await asA.query(api.narratives.get, { id }))?.body]).toEqual([0, null, body]);
});

test("what a fact has from another story stays there: a combine across stories isn't a correction, and an edit says what the other story tells", async () => {
  const { t, asA, id, award, program, run } = await setup();
  const other = await asA.mutation(api.narratives.create, { kind: "note", title: "More", body: "The program covered 12 plants." });
  // The program fact now rests on both stories, as a combine across them leaves it.
  await t.run(async (ctx) => {
    const f = (await ctx.db.get(program))!;
    await ctx.db.patch(program, { sources: [...f.sources, { narrativeId: other, version: 1, quotes: ["The program covered 12 plants."] }], data: { text: "Ran the co-packer program for 12 plants.", history: [{ text: "Ran the co-packer program.", how: "read", at: 0 }, { text: "Ran the co-packer program for 12 plants.", how: "merged", at: Date.now() }] } });
  });
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(0);
  // Edited afterwards, it's a correction, sent with what the other story says of it.
  await asA.mutation(api.extract.edit, { id: program, text: "Ran the co-packer program for 14 plants." });
  await asA.mutation(api.extract.edit, { id: award, text: "Won the Golden Ladle award in 2024." });
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(2);
  await asA.mutation(api.storyUpdate.start, { id });
  const sent = await run([{ find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2024.", factId: award, why: "" }]);
  expect(sent[0].messages[1].content).toContain('"elsewhere":["The program covered 12 plants."]');
  await asA.mutation(api.storyUpdate.accept, { id });
  // The other story's source is untouched.
  expect((await t.run((ctx) => ctx.db.get(program)))?.sources).toEqual([{ narrativeId: id, version: 1, quotes: ["I ran the co-packer program."] }, { narrativeId: other, version: 1, quotes: ["The program covered 12 plants."] }]);
});

test("a story they changed while changes waited keeps the changes that still fit, and their new words are still to be read", async () => {
  const { asA, id, award, program, body, run } = await setup();
  await asA.mutation(api.extract.edit, { id: award, text: "Won the Golden Ladle award in 2024." });
  await asA.mutation(api.extract.edit, { id: program, text: "Ran the co-packer program for 12 plants." });
  await asA.mutation(api.storyUpdate.start, { id });
  await run([
    { find: "I won the Golden Ladle award in 2023.", put: "I won the Golden Ladle award in 2024.", factId: award, why: "" },
    { find: "I ran the co-packer program.", put: "I ran the co-packer program for 12 plants.", factId: program, why: "" },
  ]);
  // They rewrite the award sentence themselves and add a line: one change no longer fits.
  const theirs = `${body.replace("I won the Golden Ladle award in 2023.", "The Golden Ladle came in 2024.")} I also hired six people.`;
  await asA.mutation(api.narratives.save, { id, title: "Brightwater", body: theirs });
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.changes?.map((c) => c.fits)).toEqual([false, true]);
  expect(await asA.mutation(api.storyUpdate.accept, { id })).toBe(3);
  expect((await asA.query(api.narratives.get, { id }))?.body).toBe(theirs.replace("program.", "program for 12 plants."));
  // The change that didn't fit wasn't made, so its correction is still offered (with the other, which the next run
  // finds already said).
  expect((await asA.query(api.storyUpdate.forStory, { id }))?.corrections).toBe(2);
  // Version 2 was never read, so version 3 isn't counted as read: Read still offers their new line.
  expect((await asA.query(api.extract.runFor, { narrativeId: id }))?.lastRead).toBe(1);
});
