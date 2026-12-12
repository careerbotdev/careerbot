import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// A career site is read in part, so its saved roles are checked again, longest-unseen first, and the gone ones closed.
const modules = import.meta.glob("./**/*.ts");

async function setup() {
  const t = convexTest({ schema, modules });
  const ids = await t.run(async (ctx) => {
    const w = await ensureWorkspace(ctx, await ctx.db.insert("users", { email: "a@example.com" }));
    const other = await ensureWorkspace(ctx, await ctx.db.insert("users", { email: "b@example.com" }));
    const company = (workspaceId: Id<"workspaces">, name: string) => ctx.db.insert("companies", { workspaceId, name, domain: `${name.toLowerCase()}.example`, found: [{ via: "hand", at: 0 }], at: 0 });
    return { w, other, kestrel: await company(w, "Kestrel"), heron: await company(w, "Heron"), elsewhere: await company(other, "Kestrel") };
  });
  const save = async (workspaceId: Id<"workspaces">, companyId: Id<"companies">, provider: "careersite" | "greenhouse", externalIds: string[], at: number) => {
    for (let cursor: string | null = null, done = false; !done; ) ({ cursor, isDone: done } = await t.mutation(internal.roles.indexCompany, { workspaceId, companyId, cursor }));
    await t.mutation(internal.roles.saveJobs, { workspaceId, companyId, provider, touched: [], at, jobs: externalIds.map((id) => ({ externalId: id, title: `Planner ${id}`, url: `https://careers.kestrel.example/job/${id}/planner`, remote: false })) });
  };
  const open = (companyId: Id<"companies">) => t.run(async (ctx) => (await ctx.db.query("postings").withIndex("by_company", (q) => q.eq("companyId", companyId).eq("closedAt", undefined)).collect()).map((p) => p.externalId).sort());
  return { t, ...ids, save, open };
}

test("career-site roles to check again come longest-unseen first, only that company's career-site roles", async () => {
  const s = await setup();
  await s.save(s.w, s.kestrel, "careersite", ["10003"], 3);
  await s.save(s.w, s.kestrel, "careersite", ["10001"], 1);
  await s.save(s.w, s.kestrel, "careersite", ["10002"], 2);
  await s.save(s.w, s.kestrel, "greenhouse", ["9"], 0);
  await s.save(s.w, s.heron, "careersite", ["20001"], 0);
  const known = await s.t.query(internal.roles.openOnSite, { workspaceId: s.w, companyId: s.kestrel });
  expect(known.map((k) => k.externalId)).toEqual(["10001", "10002", "10003"]);
  expect(known[0].url).toBe("https://careers.kestrel.example/job/10001/planner");
});

test("closing gone career-site roles touches only those roles of that company in that workspace", async () => {
  const s = await setup();
  await s.save(s.w, s.kestrel, "careersite", ["10001", "10002"], 1);
  await s.save(s.w, s.kestrel, "greenhouse", ["9"], 1);
  await s.save(s.other, s.elsewhere, "careersite", ["10001"], 1);
  const ids = await s.t.run(async (ctx) => (await ctx.db.query("postings").collect()).map((p) => p._id));
  // Every posting id is offered; only Kestrel's own career-site role 10001 may close.
  const target = await s.t.run(async (ctx) => (await ctx.db.query("postings").collect()).find((p) => p.companyId === s.kestrel && p.externalId === "10001")!._id);
  await s.t.mutation(internal.roles.closeGone, { workspaceId: s.w, companyId: s.kestrel, postingIds: [target], at: 5 });
  expect(await s.open(s.kestrel)).toEqual(["10002", "9"]);
  await s.t.mutation(internal.roles.closeGone, { workspaceId: s.w, companyId: s.kestrel, postingIds: ids, at: 6 });
  expect(await s.open(s.kestrel)).toEqual(["9"]);
  expect(await s.open(s.elsewhere)).toEqual(["10001"]);
});
