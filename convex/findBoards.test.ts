import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// Searching again for the boards of Targets and Maybes filled in without one: only those are searched, and a board found
// is added to their details without touching anything else.
const modules = import.meta.glob("./**/*.ts");
afterEach(() => vi.unstubAllGlobals());

test("only board-less Targets and Maybes are searched again; a board found keeps their summary, fit and rating", async () => {
  const t = convexTest({ schema, modules });
  const { w, ids } = await t.run(async (ctx) => {
    const w = await ensureWorkspace(ctx, await ctx.db.insert("users", { email: "a@example.com" }));
    await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "Ops", criteria: { industries: [], sizes: [], stages: [], titles: ["Dispatcher"], keywords: [] }, criteriaStatus: "approved" }, sources: [], at: 0 });
    const add = (name: string, rating: "excited" | "maybe" | undefined, board?: boolean) =>
      ctx.db.insert("companies", {
        workspaceId: w, name, domain: `${name.toLowerCase()}.example`, found: [{ via: "hand", at: 0 }], at: 0,
        ...(rating ? { rating: { value: rating, at: 0 } } : {}),
        details: { summary: `${name} moves freight.`, sources: ["https://x.example"], at: 1, ...(board ? { board: { provider: "lever" as const, slug: name.toLowerCase(), url: "" } } : {}) },
        fit: [], fitAt: 1,
      });
    return { w, ids: { kestrel: await add("Kestrel", "excited"), heron: await add("Heron", "maybe"), plover: await add("Plover", undefined), wren: await add("Wren", "excited", true) } };
  });
  const fetched: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = String(input);
    fetched.push(url);
    const slug = url.match(/^https:\/\/([a-z]+)\.example\/?$/)?.[1];
    if (slug) return new Response(`<a href="https://jobs.lever.co/${slug}">Jobs</a>`);
    const lever = url.match(/api\.lever\.co\/v0\/postings\/([a-z]+)/)?.[1];
    if (lever) return Response.json([{ id: "a", text: "Dispatcher", hostedUrl: `https://jobs.lever.co/${lever}/a` }]);
    return new Response(null, { status: 404 });
  }));
  // A page of one at a time reaches both, each once.
  const first = await t.action(internal.admin.findBoards, { workspaceId: w, limit: 1 });
  expect(first).toMatchObject({ searched: 1, found: 1, remaining: 1 });
  const second = await t.action(internal.admin.findBoards, { workspaceId: w, limit: 1, after: first.after });
  expect(second).toMatchObject({ searched: 1, found: 1, kinds: { lever: 1 }, remaining: 0 });
  expect((await t.action(internal.admin.findBoards, { workspaceId: w, limit: 1, after: second.after })).searched).toBe(0);
  expect(fetched.some((u) => u.includes("plover") || u.includes("wren"))).toBe(false);
  const kestrel = (await t.run((ctx) => ctx.db.get(ids.kestrel)))!;
  expect(kestrel.details).toMatchObject({ summary: "Kestrel moves freight.", board: { provider: "lever", slug: "kestrel" }, jobs: { open: 1 } });
  expect(kestrel.details!.sources).toContain("https://x.example");
  expect(kestrel.rating?.value).toBe("excited");
  expect(kestrel.fitAt).toBe(1);
  // Its new board has a role matching a direction: fit is judged again with it.
  expect(kestrel.fitStale).toBeGreaterThan(0);
  expect((await t.run((ctx) => ctx.db.get(ids.plover)))!.details!.board).toBeUndefined();
});
