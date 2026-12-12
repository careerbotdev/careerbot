import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

// Combine is a fact feature: pinned on, the contract for the dormant facts-on code (factsSwitch).
vi.mock("./factsSwitch", () => ({ factsOn: () => true }));

// Combine facts: one story told as several facts becomes one, suggested by Find duplicates or asked for, and every
// resume shows it once.

const modules = import.meta.glob("./**/*.ts");
const reply = (o: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { cost: 0.001 } });
const FIX = "Shipped a fix within 90 days for an at-risk Ohio shipper spending $40,000 a month, blocking mislabeled pallet loads.";
const BLUEPRINT = "Turned that Ohio fix into the blueprint for a companywide effort that blocks mislabeled loads.";
const BOTH = "Shipped a fix within 90 days for an at-risk Ohio shipper spending $40,000 a month, blocking mislabeled pallet loads, and turned it into the blueprint for a companywide effort that blocks mislabeled loads.";

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "67".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const [a, b] = await t.run(async (ctx) => {
    const out = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      const u = await ctx.db.insert("users", { email });
      const w = await ensureWorkspace(ctx, u);
      await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
      await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "duplicates", model: "test/model" });
      out.push({ u, w });
    }
    return out;
  });
  const asA = t.withIdentity({ subject: `${a.u}|s` });
  const asB = t.withIdentity({ subject: `${b.u}|s` });
  const nid = await asA.mutation(api.narratives.create, { kind: "career", title: "Kestrel Freight", body: `${FIX} ${BLUEPRINT}` });
  const add = (text: string, roleKey = "kf") =>
    t.run((ctx) => ctx.db.insert("items", { workspaceId: a.w, kind: "fact", status: "approved", roleKey, data: { text }, sources: [{ narrativeId: nid, version: 1, quotes: [text] }], at: 0 }));
  const fix = await add(FIX);
  const blueprint = await add(BLUEPRINT);
  const other = await add("Grew the account book by $3 million.");
  const get = (id: Id<"items">) => t.run((ctx) => ctx.db.get(id));
  const run = async (content: unknown) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(content)));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  // A resume with a line on each, and an insight citing both.
  const { resume, insight } = await t.run(async (ctx) => ({
    resume: await ctx.db.insert("resumes", {
      workspaceId: a.w,
      at: 0,
      model: "test/model",
      doc: { summary: "S", experience: [{ employer: "Kestrel Freight", title: "Account Manager", roleKey: "kf", bullets: [{ text: FIX, factIds: [fix] }, { text: "Grew the book.", factIds: [other] }, { text: "Grew the book, again.", factIds: [other] }, { text: BLUEPRINT, factIds: [blueprint] }, { text: "The blueprint, told again.", factIds: [blueprint] }] }], skills: [] },
    }),
    insight: await ctx.db.insert("items", { workspaceId: a.w, kind: "insight", status: "approved", data: { text: "You fix causes.", factIds: [fix, blueprint] }, sources: [], at: 0 }),
  }));
  return { t, asA, asB, fix, blueprint, other, get, run, resume, insight };
}

test("Find duplicates suggests one story as a combine, and Combine makes it one fact, one resume line, with its insights back in Review", async () => {
  const { t, asA, fix, blueprint, other, get, run, resume, insight } = await setup();
  await asA.mutation(api.duplicates.start, {});
  await run({ groups: [{ ids: [blueprint, fix], story: true, combined: BOTH }] });
  const lead = await get(fix);
  expect(lead?.kind === "fact" && lead.data.combine).toEqual({ ids: [blueprint], text: BOTH });
  await asA.mutation(api.combine.accept, { id: fix });
  const kept = await get(fix);
  expect(kept?.kind === "fact" && [kept.status, kept.data.text, kept.sources.length]).toEqual(["approved", BOTH, 2]);
  expect((await get(blueprint))?.status).toBe("superseded");
  const r = await t.run((ctx) => ctx.db.get(resume));
  // The two lines of one story become one; lines that already shared their facts all stay.
  expect(r!.doc!.experience[0].bullets.map((b) => [b.text, b.factIds])).toEqual([[BOTH, [fix]], ["Grew the book.", [other]], ["Grew the book, again.", [other]]]);
  const i = await get(insight);
  expect(i?.kind === "insight" && [i.data.factIds, i.data.afterCombine]).toEqual([[fix], fix]);
  // Undo: both facts as they were; the resume's lines stay one.
  await asA.mutation(api.combine.undo, { id: fix });
  const back = await get(fix);
  expect(back?.kind === "fact" && [back.data.text, back.sources.length, back.data.combine?.ids]).toEqual([FIX, 1, [blueprint]]);
  expect((await get(blueprint))?.status).toBe("approved");
  const after = await t.run((ctx) => ctx.db.get(resume));
  expect(after!.doc!.experience[0].bullets[0]).toEqual({ text: BOTH, factIds: [fix, blueprint] });
  const ins = await get(insight);
  expect(ins?.kind === "insight" && ins.data.factIds).toEqual([fix, blueprint]);
});

test("Combine on facts they pick: two or more in one role, their own, written as one; Keep separate never suggests them again", async () => {
  const { asA, asB, fix, blueprint, other, get, run } = await setup();
  await expect(asA.mutation(api.combine.start, { ids: [fix] })).rejects.toThrow("at least two");
  await expect(asB.mutation(api.combine.start, { ids: [fix, blueprint] })).rejects.toThrow("isn’t in your record");
  await asA.mutation(api.combine.start, { ids: [other, blueprint, fix] });
  await run({ facts: [{ text: "All three, as one." }] });
  const lead = await get(fix);
  expect(lead?.kind === "fact" && lead.data.combine).toEqual({ ids: [blueprint, other], text: "All three, as one." });
  await asA.mutation(api.combine.keepSeparate, { id: fix });
  const after = await get(fix);
  expect(after?.kind === "fact" && [after.data.combine, after.data.keptApart]).toEqual([undefined, [blueprint, other]]);
  // Kept apart: a later story suggestion for them is dropped.
  await asA.mutation(api.duplicates.start, {});
  await run({ groups: [{ ids: [fix, blueprint], story: true, combined: BOTH }] });
  const again = await get(fix);
  expect(again?.kind === "fact" && again.data.combine).toBeUndefined();
});

test("Review lists a combine under Same work and, once combined, the insight on it; Keep as is clears it and its Undo brings it back", async () => {
  const { asA, fix, blueprint, get, run, insight } = await setup();
  await asA.mutation(api.combine.start, { ids: [fix, blueprint] });
  await run({ facts: [{ text: BOTH }] });
  const same = await asA.query(api.review.items, { kind: "sameWork" });
  expect(same.cards.map((c) => (c.type === "combine" ? [c.id, c.text, c.facts.map((f) => f.id)] : c.type))).toEqual([[fix, BOTH, [fix, blueprint]]]);
  await asA.mutation(api.combine.accept, { id: fix, text: "In my words." });
  const kept = await get(fix);
  expect(kept?.kind === "fact" && kept.data.text).toBe("In my words.");
  const insights = await asA.query(api.review.items, { kind: "insights" });
  expect(insights.cards.map((c) => c.type === "insight" && [c.id, c.afterCombine])).toEqual([[insight, fix]]);
  await asA.mutation(api.combine.keepInsight, { id: insight });
  expect((await asA.query(api.review.items, { kind: "insights" })).cards).toEqual([]);
  await asA.mutation(api.combine.reopenInsight, { id: insight, lead: fix });
  const back = await get(insight);
  expect(back?.kind === "insight" && back.data.afterCombine).toBe(fix);
});

test("three facts combine into one, with all three's sources, and a resume's lines on them become one", async () => {
  const { t, asA, fix, blueprint, other, get, run, resume } = await setup();
  await asA.mutation(api.combine.start, { ids: [other, blueprint, fix] });
  await run({ facts: [{ text: "All three, as one." }] });
  await asA.mutation(api.combine.accept, { id: fix });
  const kept = await get(fix);
  expect(kept?.kind === "fact" && [kept.status, kept.data.text, kept.sources.length]).toEqual(["approved", "All three, as one.", 3]);
  for (const id of [blueprint, other]) {
    const f = await get(id);
    expect(f?.kind === "fact" && [f.status, f.data.mergedInto]).toEqual(["superseded", fix]);
  }
  const r = await t.run((ctx) => ctx.db.get(resume));
  expect(r!.doc!.experience[0].bullets).toEqual([{ text: "All three, as one.", factIds: [fix] }]);
});

test("a story Find duplicates groups across a role and its linked project's fact is left out, and the run still saves", async () => {
  const { t, asA, fix, get, run } = await setup();
  const projectFact = await t.run(async (ctx) => {
    const w = (await ctx.db.get(fix))!.workspaceId;
    return ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey: "kf", projectKey: "github:octo/leads", data: { text: "Wrote the lead filter." }, sources: [], at: 0 });
  });
  await asA.mutation(api.duplicates.start, {});
  await run({ groups: [{ ids: [fix, projectFact], story: true, combined: "Both." }] });
  const f = await get(fix);
  expect(f?.kind === "fact" && f.data.combine).toBeUndefined();
});

for (const [name, LAYOUT] of Object.entries({
  "its own words": { words: [{ text: FIX, to: "My own words.", roleKey: "kf" }] },
  "a pin": { bullets: [{ text: FIX, state: "pinned" as const, roleKey: "kf", factIds: [] }] },
  "its place in an order": { order: [{ roleKey: "kf", lines: [{ text: FIX, factIds: [] }] }] },
  "a hide on the second line": { bullets: [{ text: BLUEPRINT, state: "hidden" as const, roleKey: "kf", factIds: [] }] },
}))
test(`a line with ${name} on the resume keeps its words when its facts combine`, async () => {
  const { t, asA, fix, blueprint, run, resume } = await setup();
  await t.run((ctx) => ctx.db.patch(resume, { layout: { roles: [], ...LAYOUT } }));
  await asA.mutation(api.combine.start, { ids: [fix, blueprint] });
  await run({ facts: [{ text: BOTH }] });
  await asA.mutation(api.combine.accept, { id: fix });
  const r = await t.run((ctx) => ctx.db.get(resume));
  // Neither line goes: both stay for Update lines.
  expect(r!.doc!.experience[0].bullets.filter((b) => b.factIds[0] === fix).map((b) => b.text)).toEqual([FIX, BLUEPRINT, "The blueprint, told again."]);
});

test("Undo has positioning and requirements that cited the combined fact rest on every fact again", async () => {
  const { t, asA, fix, blueprint, run, resume } = await setup();
  const w = (await t.run((ctx) => ctx.db.get(fix)))!.workspaceId;
  const direction = await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "Ops", evidence: [blueprint] } as never, sources: [], at: 0 }));
  await t.run((ctx) => ctx.db.patch(resume, { requirements: [{ requirement: "Lead quality", strength: "strong" as const, factIds: [blueprint] }] }));
  await asA.mutation(api.combine.start, { ids: [fix, blueprint] });
  await run({ facts: [{ text: BOTH }] });
  await asA.mutation(api.combine.accept, { id: fix });
  await asA.mutation(api.combine.undo, { id: fix });
  const d = await t.run((ctx) => ctx.db.get(direction));
  expect(d?.kind === "direction" && d.data.evidence).toEqual([fix, blueprint]);
  expect((await t.run((ctx) => ctx.db.get(resume)))!.requirements![0].factIds).toEqual([fix, blueprint]);
});

test("combines of different facts, and Find duplicates, start while a combine runs; the same facts wait", async () => {
  const { t, asA, fix, blueprint, other } = await setup();
  const w = (await t.run((ctx) => ctx.db.get(fix)))!.workspaceId;
  const more = await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey: "kf", data: { text: "Grew renewals." }, sources: [], at: 0 }));
  expect(await asA.mutation(api.combine.start, { ids: [fix, blueprint] })).not.toBeNull();
  expect(await asA.mutation(api.combine.start, { ids: [blueprint, other] })).toBeNull();
  expect(await asA.mutation(api.combine.start, { ids: [other, more] })).not.toBeNull();
  expect(await asA.mutation(api.duplicates.start, {})).not.toBeNull();
  expect(await asA.query(api.duplicates.last, {})).toEqual({ status: "queued", error: undefined });
});

test("Find duplicates doesn't write over a combine waiting on the same facts", async () => {
  const { asA, fix, blueprint, get, run } = await setup();
  await asA.mutation(api.combine.start, { ids: [fix, blueprint] });
  await run({ facts: [{ text: "Theirs, asked for." }] });
  await asA.mutation(api.duplicates.start, {});
  await run({ groups: [{ ids: [fix, blueprint], story: true, combined: BOTH }, { ids: [fix, blueprint] }] });
  const lead = await get(fix);
  expect(lead?.kind === "fact" && lead.data.combine?.text).toBe("Theirs, asked for.");
  // Nor flags them as duplicates while it waits.
  const second = await get(blueprint);
  expect(second?.kind === "fact" && second.data.duplicateOf).toBeUndefined();
});
