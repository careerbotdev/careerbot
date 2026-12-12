import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// Boards are read every day even while a pass waits for the AI budget, and a company made a Target is read right away.
const modules = import.meta.glob("./**/*.ts");

async function setup() {
  const t = convexTest({ schema, modules });
  const { u, w, acme } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    const acme = await ctx.db.insert("companies", { workspaceId: w, name: "Acme", domain: "acme.example", found: [{ via: "hand", at: 0 }], at: 0, details: { board: { provider: "lever", slug: "acme", url: "" }, sources: [], at: 1 } });
    return { u, w, acme };
  });
  return { t, w, acme, as: t.withIdentity({ subject: `${u}|s` }) };
}

test("the daily run takes up a pass paused for days with today's start, so every board is read again", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-06T09:00:00Z"));
  const s = await setup();
  const old = Date.parse("2026-11-04T20:43:58Z");
  const jobId = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.acme, { rating: { value: "excited", at: 0 } });
    return ctx.db.insert("jobs", { workspaceId: s.w, kind: "roles", args: { since: old, boards: false }, status: "paused", origin: "you" });
  });
  await s.t.mutation(internal.roles.startOne, { workspaceId: s.w });
  const job = (await s.t.run((ctx) => ctx.db.get(jobId)))!;
  vi.useRealTimers();
  expect(job.status).toBe("queued");
  expect(job.args).toMatchObject({ since: Date.parse("2026-11-06T09:00:00Z"), boards: true });
});

test("rating a company with a board a Target reads that board now, not every watched board; rating it again doesn't", async () => {
  vi.useFakeTimers();
  const s = await setup();
  await s.t.run((ctx) => ctx.db.insert("companies", { workspaceId: s.w, name: "Heron", domain: "heron.example", found: [{ via: "hand", at: 0 }], at: 0, rating: { value: "excited", at: 0 }, details: { board: { provider: "lever", slug: "heron", url: "" }, sources: [], at: 1 } }));
  await s.as.mutation(api.enrich.rate, { id: s.acme, value: "excited" });
  expect((await s.t.run((ctx) => ctx.db.get(s.acme)))!.rolesCheckAt).toBeGreaterThan(0);
  // The read it schedules starts a pass; the pass itself isn't run here.
  vi.advanceTimersByTime(1);
  await s.t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
  const job = (await s.t.run((ctx) => ctx.db.query("jobs").collect())).find((j) => j.kind === "roles")!;
  expect(job.args).toMatchObject({ boards: false });
  const { batch } = await s.t.query(internal.roles.todo, { workspaceId: s.w, since: job.args.since, boards: false });
  expect(batch.map((b: { board: { slug: string } }) => b.board.slug)).toEqual(["acme"]);
  await s.t.run((ctx) => ctx.db.patch(s.acme, { rolesCheckAt: undefined }));
  await s.as.mutation(api.enrich.rate, { id: s.acme, value: "maybe" });
  expect((await s.t.run((ctx) => ctx.db.get(s.acme)))!.rolesCheckAt).toBeUndefined();
});

test("a scoped read taking up a paused pass reads only the boards asked for", async () => {
  const s = await setup();
  const jobId = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.acme, { rating: { value: "excited", at: 0 }, rolesCheckAt: 1 });
    await ctx.db.insert("companies", { workspaceId: s.w, name: "Heron", domain: "heron.example", found: [{ via: "hand", at: 0 }], at: 0, rating: { value: "excited", at: 0 }, details: { board: { provider: "lever", slug: "heron", url: "" }, sources: [], at: 1 } });
    return ctx.db.insert("jobs", { workspaceId: s.w, kind: "roles", args: { since: Date.now() }, status: "paused", origin: "you" });
  });
  await s.t.mutation(internal.roles.readAsked, { workspaceId: s.w });
  const job = (await s.t.run((ctx) => ctx.db.get(jobId)))!;
  expect(job.args).toMatchObject({ boards: false });
  const { batch } = await s.t.query(internal.roles.todo, { workspaceId: s.w, since: job.args.since, boards: false });
  expect(batch.map((b: { board: { slug: string } }) => b.board.slug)).toEqual(["acme"]);
});

test("a pass still running at the daily run is told to read every watched board again before it ends", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.acme, { rating: { value: "maybe", at: 0 } });
    await ctx.db.insert("jobs", { workspaceId: s.w, kind: "roles", args: { since: 1 }, status: "running", origin: "you" });
  });
  expect(await s.t.mutation(internal.roles.startOne, { workspaceId: s.w })).toBeNull();
  expect((await s.t.run((ctx) => ctx.db.get(s.acme)))!.rolesCheckAt).toBeGreaterThan(0);
});
