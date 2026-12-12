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

// Keep separate on a combine is taken back by combine.reopen: from its Undo, or from Review's turned-down list, where
// it shows as Kept separate (never as a duplicate pair).

const modules = import.meta.glob("./**/*.ts");
const reply = (o: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { cost: 0.001 } });
const FIX = "Shipped a fix within 90 days for an at-risk Ohio shipper spending $40,000 a month.";
const BLUEPRINT = "Turned that Ohio fix into the blueprint for a companywide effort.";
const BOTH = "Shipped a fix within 90 days for an at-risk Ohio shipper spending $40,000 a month and turned it into the blueprint for a companywide effort.";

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
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
    await ctx.db.insert("aiSettings", { workspaceId: w, task: "duplicates", model: "test/model" });
    return { u, w };
  });
  const asA = t.withIdentity({ subject: `${u}|s` });
  const nid = await asA.mutation(api.narratives.create, { kind: "career", title: "Kestrel Freight", body: `${FIX} ${BLUEPRINT}` });
  const add = (text: string) =>
    t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey: "kf", data: { text }, sources: [{ narrativeId: nid, version: 1, quotes: [text] }], at: 0 }));
  const fix = await add(FIX);
  const blueprint = await add(BLUEPRINT);
  const get = (id: Id<"items">) => t.run((ctx) => ctx.db.get(id));
  const run = async (content: unknown) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(content)));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  return { asA, fix, blueprint, get, run };
}

test("Keep separate keeps the combine to restore; it lists as Kept separate, and reopen brings the suggestion back", async () => {
  const { asA, fix, blueprint, get, run } = await setup();
  await asA.mutation(api.combine.start, { ids: [fix, blueprint] });
  await run({ facts: [{ text: BOTH }] });
  await asA.mutation(api.combine.keepSeparate, { id: fix });
  const kept = await get(fix);
  expect(kept?.kind === "fact" && [kept.data.combine, kept.data.combineDeclined, kept.data.keptApart]).toEqual([undefined, { ids: [blueprint], text: BOTH }, [blueprint]]);

  const same = await asA.query(api.review.items, { kind: "sameWork" });
  expect(same.cards).toEqual([]);
  expect(same.declined.map((d) => [d.decision, d.restore])).toEqual([["Kept separate", { via: "combine", id: fix }]]);

  await asA.mutation(api.combine.reopen, { id: fix });
  const back = await get(fix);
  expect(back?.kind === "fact" && [back.data.combine, back.data.combineDeclined, back.data.keptApart]).toEqual([{ ids: [blueprint], text: BOTH }, undefined, []]);
  const other = await get(blueprint);
  expect(other?.kind === "fact" && other.data.keptApart).toEqual([]);
  const again = await asA.query(api.review.items, { kind: "sameWork" });
  expect([again.cards.map((c) => c.type), again.declined]).toEqual([["combine"], []]);
  await expect(asA.mutation(api.combine.reopen, { id: fix })).rejects.toThrow("Nothing to restore");
});
