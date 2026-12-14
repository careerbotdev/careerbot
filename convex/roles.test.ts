import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { chat } from "./metering";
import { HELD_BY_UNSETTLED } from "./budgets";
import type { Id } from "./_generated/dataModel";
import { PROBLEM_LABELS } from "./limitBuckets";
import { seedModelPrices } from "./modelPrices.testing";
import { AUTO_ADAPT_MAX, AUTO_AI_CAP, matches, postedSince, type RoleFilters, saveRubricRun } from "./roles";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

import { roleKeyOf } from "./postingCrawls";
const modules = import.meta.glob("./**/*.ts");
// These run whole passes through convex-test (workers, scheduled steps, budgets): about a second each alone, but several
// times that while the rest of the suite runs beside them, past vitest's 5 s default on an otherwise idle machine.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "66".repeat(32);
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-09-20T09:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

type GhJob = { id: number; title: string; location: string };

// Two workspaces; A has a Target on a Greenhouse board, approved directions (Sales, and Design when asked for), and a
// US-only Location limit.
// bytesRead: the most one function may read, enforced as a deployment would (default: no limit).
async function setup(opts: { design?: boolean; bytesRead?: number } = {}) {
  const t = convexTest({ schema, modules, ...(opts.bytesRead ? { transactionLimits: { bytesRead: opts.bytesRead } } : {}) });
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const [a, b] = await t.run(async (ctx) => {
    const ids = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      const u = await ctx.db.insert("users", { email });
      const w = await ensureWorkspace(ctx, u);
      await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
      await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "companies", model: "test/model" });
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "roleSort", model: "test/sorter" });
      ids.push({ u, w });
    }
    return ids;
  });
  const { company, direction, design } = await t.run(async (ctx) => {
    const direction = await ctx.db.insert("items", { workspaceId: a.w, kind: "direction", status: "approved", data: { name: "Sales" }, sources: [], at: 0 });
    const design = opts.design ? await ctx.db.insert("items", { workspaceId: a.w, kind: "direction", status: "approved", data: { name: "Design" }, sources: [], at: 0 }) : null;
    await ctx.db.insert("items", { workspaceId: a.w, kind: "limit", status: "approved", data: { kind: "location", label: "Location", value: "US, remote is fine", firm: true, rule: { countries: ["US"], modes: ["remote", "onsite", "hybrid"] } }, sources: [], at: 0 });
    const company = await ctx.db.insert("companies", {
      workspaceId: a.w, name: "Acme", domain: "acme.com", found: [{ via: "hand", at: 0 }], rating: { value: "excited", at: 0 },
      details: { board: { provider: "greenhouse", slug: "acme", url: "https://boards.greenhouse.io/acme" }, sources: [], at: 0 }, at: 0,
    });
    return { company, direction, design };
  });
  const asA = t.withIdentity({ subject: `${a.u}|s` });
  return {
    t, a, b, company, direction, design: design!, asA, asB: t.withIdentity({ subject: `${b.u}|s` }),
    postings: () => t.run((ctx) => ctx.db.query("postings").collect()),
    // One whole roles pass, started at the given time.
    pass: async (at: string) => {
      vi.setSystemTime(Date.parse(at));
      await asA.mutation(api.roles.start, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    },
  };
}

// A Greenhouse board serving `board.jobs` (or failing when `board.down`), with each job's description from
// `board.detail` (by default one short line), and two models. The sort sends each posting to the directions
// `sortTo` names (by default every one); judging rates every posting "strong" (score 90) for every direction it's
// asked about, reads it as remote and senior with a pay range, and writes its brief. `sorted` records each posting
// title sent to the sort with the direction names it was sorted against; `judged` each posting sent for judging with
// the direction ids named on it, its description and what its board states; `prompts` each judging call's user message.
function stubWorld(board: { jobs: GhJob[]; down?: boolean; detail?: (id: string) => string }, sortTo?: (title: string, directions: string[]) => string[]) {
  const sorted: { title: string; directions: string[] }[] = [];
  const judged: { id: string; directionIds: string[]; description: string | null; board?: unknown }[] = [];
  const prompts: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "openrouter.ai") {
        const user = JSON.parse(String(init!.body)).messages[1].content as string;
        const listed: unknown = JSON.parse(user.split("Postings:\n")[1]);
        let out: unknown;
        if (!Array.isArray(listed)) {
          // The sort: directions keyed d1, d2, ...; postings keyed r1, r2, ...
          const dirs = JSON.parse(user.split("Directions:\n")[1].split("\n\nPostings:")[0]) as Record<string, { name: string }>;
          const names = Object.values(dirs).map((d) => d.name);
          out = Object.fromEntries(
            Object.entries(listed as Record<string, { title: string }>).map(([key, p]) => {
              sorted.push({ title: p.title, directions: names });
              const to = sortTo ? sortTo(p.title, names) : names;
              return [key, Object.keys(dirs).filter((k) => to.includes(dirs[k].name))];
            }),
          );
        } else {
          prompts.push(user);
          const postings = listed as { id: string; directionIds: string[]; description: string | null; board?: unknown }[];
          judged.push(...postings.map((p) => ({ id: p.id, directionIds: p.directionIds, description: p.description, ...(p.board ? { board: p.board } : {}) })));
          out = {
            postings: postings.map((p) => ({
              id: p.id,
              fit: p.directionIds.map((d) => ({ directionId: d, level: "strong", score: 90, reason: "Enterprise selling." })),
              details: { pay: { min: 150000, max: 190000, currency: "USD", period: "year" }, setup: "remote", seniority: "individual", yearsAsked: 5 },
              brief: { job: "Sells to large companies.", forYou: "Your enterprise deals fit." },
            })),
          };
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { cost: 0.001 } });
      }
      if (url.pathname === "/v1/boards/acme/jobs")
        return board.down ? new Response("", { status: 503 }) : Response.json({ jobs: board.jobs.map((j) => ({ id: j.id, title: j.title, absolute_url: `https://boards.greenhouse.io/acme/jobs/${j.id}`, location: { name: j.location } })) });
      const one = url.pathname.match(/^\/v1\/boards\/acme\/jobs\/(\d+)$/);
      if (one) return Response.json({ content: board.detail?.(one[1]) ?? "&lt;p&gt;Sell to large companies.&lt;/p&gt;", first_published: "2026-09-01T00:00:00Z" });
      return new Response("", { status: 404 });
    }),
  );
  return { sorted, judged, prompts };
}

type Role = FunctionReturnType<typeof api.roles.list>["page"][number];
// Every page of a paginated Roles query, `numItems` at a time.
async function pages(read: (cursor: string | null) => Promise<{ page: Role[]; continueCursor: string; isDone: boolean }>) {
  const out: Role[] = [];
  for (let cursor: string | null = null, done = false; !done; ) {
    const page = await read(cursor);
    out.push(...page.page);
    ({ continueCursor: cursor, isDone: done } = page);
  }
  return out;
}

// A direction's Roles page (or all directions') as A sees it: the judged roles that pass `filters`, best first, read
// `numItems` at a time, with their count; the ones sorted out; the ones they said Not for me to; and the overview's
// stale flag and whether any role was ranked.
async function view(s: Awaited<ReturnType<typeof setup>>, directionId?: Id<"items">, numItems = 100, filters: RoleFilters = {}) {
  const scope = directionId ? { directionId } : {};
  const ranked = await pages((cursor) => s.asA.query(api.roles.list, { ...scope, filters, paginationOpts: { cursor, numItems } }));
  const no = await pages((cursor) => s.asA.query(api.roles.list, { ...scope, filters: { rating: "no" }, paginationOpts: { cursor, numItems } }));
  const sortedOut = await pages((cursor) => s.asA.query(api.roles.sortedOut, { ...scope, paginationOpts: { cursor, numItems } }));
  const count = await s.asA.query(api.roles.count, { ...scope, filters });
  const o = await s.asA.query(api.roles.overview, scope);
  return { ranked, no, sortedOut, count, sortedOutCount: o.sortedOut, anyRanked: o.ranked, stale: o.stale };
}

// Postings written straight into the table: bring the Roles page's rows in step with them.
async function refresh(s: Awaited<ReturnType<typeof setup>>) {
  await s.t.mutation(internal.roles.refreshRanks, { workspaceId: s.a.w });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
}

test("a role listed twice is one row, a closed role is closed only by a complete read, and never by a failed one", async () => {
  const s = await setup();
  const board = { jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Account Executive ", location: "New York, NY" }, { id: 3, title: "Solutions Engineer", location: "Austin, TX" }] };
  stubWorld(board);
  await s.pass("2026-09-20T09:00:00Z");
  let rows = await s.postings();
  expect(rows.map((p) => p.externalId).sort()).toEqual(["1", "3"]);
  expect(rows.every((p) => !p.closedAt && p.hasDescription && p.postedAt === Date.parse("2026-09-01T00:00:00Z"))).toBe(true);
  const text = await s.t.run((ctx) => ctx.db.query("postingTexts").collect());
  expect(text.map((x) => x.text)).toEqual(["Sell to large companies.", "Sell to large companies."]);

  // The board can't be read: nothing closes, and the failure is recorded.
  board.jobs = [];
  (board as { down?: boolean }).down = true;
  await s.pass("2026-09-21T09:00:00Z");
  rows = await s.postings();
  expect(rows.every((p) => !p.closedAt)).toBe(true);
  const c = await s.t.run((ctx) => ctx.db.get(s.company));
  expect(c?.roles).toMatchObject({ at: Date.parse("2026-09-20T09:00:00Z"), failedAt: Date.parse("2026-09-21T09:00:00Z"), read: 2 });

  // Read in full without the Solutions Engineer role: it closes; the other stays, re-listed under a new id.
  (board as { down?: boolean }).down = false;
  board.jobs = [{ id: 9, title: "Account Executive", location: "New York, NY" }];
  await s.pass("2026-09-22T09:00:00Z");
  rows = await s.postings();
  expect(rows).toHaveLength(2);
  const ae = rows.find((p) => p.title === "Account Executive")!;
  expect(ae).toMatchObject({ externalId: "9", firstSeen: Date.parse("2026-09-20T09:00:00Z") });
  expect(ae.closedAt).toBeUndefined();
  expect(rows.find((p) => p.title === "Solutions Engineer")!.closedAt).toBe(Date.parse("2026-09-22T09:00:00Z"));
  // A closed role leaves the Roles page.
  expect((await view(s, s.direction)).ranked.map((r) => r.title)).toEqual(["Account Executive"]);

  // It comes back: open again, same row, listed again with its verdict.
  board.jobs.push({ id: 3, title: "Solutions Engineer", location: "Austin, TX" });
  await s.pass("2026-09-23T09:00:00Z");
  rows = await s.postings();
  expect(rows).toHaveLength(2);
  expect(rows.every((p) => !p.closedAt)).toBe(true);
  expect((await view(s, s.direction)).ranked.map((r) => r.title).sort()).toEqual(["Account Executive", "Solutions Engineer"]);
});

test("a title search never retires a saved role missing from the results, even when the reported total is zero", async () => {
  const s = await setup();
  const board = { provider: "workday", slug: "acme|wd5|External", url: "https://acme.wd5.myworkdayjobs.com/External" } as const;
  const old = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.company, { details: { board, sources: [], at: 0 } });
    await ctx.db.patch(s.direction, { data: { name: "Sales", criteria: { industries: [], sizes: [], stages: [], titles: ["Account Executive"], keywords: [] }, criteriaStatus: "approved" } });
    return ctx.db.insert("postings", {
      workspaceId: s.a.w, companyId: s.company, provider: "workday", externalId: "/job/1", url: `${board.url}/job/1`,
      title: "Solutions Engineer", remote: true, firstSeen: 1, descriptionAt: 1, hasDescription: false, fitAt: 1,
    });
  });
  const searches: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: URL, init: RequestInit) => {
    searches.push(JSON.parse(String(init.body)).searchText);
    return Response.json({ total: 0, jobPostings: [] });
  }));
  await s.pass("2026-09-20T09:00:00Z");
  expect(searches).toEqual(["", "Account Executive"]);
  expect((await s.t.run((ctx) => ctx.db.get(s.company)))?.roles).toMatchObject({ read: 0, searched: true, total: 0 });
  expect((await s.postings()).filter((p) => !p.closedAt).map((p) => p._id)).toEqual([old]);
});

test("a new or reposted role doesn't read company history, and an unchanged crawl leaves posting content alone", async () => {
  // History exceeds 6 MB; this cap covers a 50-role batch, including actually closing its unseen roles.
  const s = await setup({ bytesRead: 128 * 1024 });
  const old = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.company, { postingsIndexed: true });
    let last: Id<"postings"> | undefined;
    for (let i = 0; i < 1000; i++) {
      const title = `Sales role ${i}`;
      last = await ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: `old-${i}`,
        url: `https://example.com/${i}`, title, location: "Remote, US", remote: true,
        firstSeen: 1, closedAt: 2, descriptionAt: 1, hasDescription: false,
        brief: { job: "Description ".repeat(500), forYou: "Career fit.", at: 1 },
      });
      await ctx.db.insert("postingCrawls", { workspaceId: s.a.w, companyId: s.company, postingId: last, roleKey: roleKeyOf(title, "Remote, US"), lastSeen: 1, closedAt: 2 });
    }
    return last!;
  });
  const jobs = Array.from({ length: 50 }, (_, i) => ({
    externalId: `new-${i}`, title: i === 49 ? "Sales role 999" : `New sales role ${i}`,
    url: `https://example.com/new/${i}`, location: "Remote, US", remote: true,
  }));
  const touched = await s.t.mutation(internal.roles.saveJobs, { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", jobs, touched: [], at: 10 });
  expect(touched).toContain(old);
  const before = await s.t.run((ctx) => ctx.db.get(old));
  expect(before?.externalId).toBe("new-49");
  expect(before?.closedAt).toBeUndefined();
  await s.t.mutation(internal.roles.saveJobs, { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", jobs, touched: [], at: 20 });
  expect(await s.t.run((ctx) => ctx.db.get(old))).toEqual(before);
  // Separate freshness prevents a role seen on the newer pass from being closed by an older one.
  await s.t.mutation(internal.roles.closeUnseen, { workspaceId: s.a.w, companyId: s.company, at: 15, cursor: null });
  expect((await s.t.run((ctx) => ctx.db.get(old)))?.closedAt).toBeUndefined();
  await s.t.mutation(internal.roles.closeUnseen, { workspaceId: s.a.w, companyId: s.company, at: 21, cursor: null });
  expect((await s.t.run((ctx) => ctx.db.get(old)))?.closedAt).toBe(21);
});

test("distinct Japanese role titles and locations stay separate, while a repost keeps its role", async () => {
  const s = await setup();
  await s.t.mutation(internal.roles.indexCompany, { workspaceId: s.a.w, companyId: s.company, cursor: null });
  const jobs = [
    { externalId: "sales-tokyo", title: "営業", location: "東京", url: "https://example.com/1", remote: false },
    { externalId: "design-tokyo", title: "設計", location: "東京", url: "https://example.com/2", remote: false },
    { externalId: "sales-osaka", title: "営業", location: "大阪", url: "https://example.com/3", remote: false },
  ];
  const scope = { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse" as const, touched: [] };
  const saved = await s.t.mutation(internal.roles.saveJobs, { ...scope, jobs, at: 10 });
  expect((await s.postings()).map(({ title, location }) => ({ title, location }))).toEqual([
    { title: "営業", location: "東京" },
    { title: "設計", location: "東京" },
    { title: "営業", location: "大阪" },
  ]);
  const reposted = await s.t.mutation(internal.roles.saveJobs, { ...scope, jobs: [{ ...jobs[0], externalId: "reposted-sales" }], at: 20 });
  expect(reposted).toEqual([saved[0]]);
  expect((await s.postings()).map(({ externalId }) => externalId)).toEqual(["reposted-sales", "design-tokyo", "sales-osaka"]);
});

test("a board provider's reused id never overwrites a different role", async () => {
  const s = await setup();
  await s.t.mutation(internal.roles.indexCompany, { workspaceId: s.a.w, companyId: s.company, cursor: null });
  const scope = { workspaceId: s.a.w, companyId: s.company, touched: [], at: 10 };
  const first = await s.t.mutation(internal.roles.saveJobs, {
    ...scope, provider: "greenhouse", jobs: [{ externalId: "123", title: "Account Executive", url: "https://example.com/sales", remote: true }],
  });
  const second = await s.t.mutation(internal.roles.saveJobs, {
    ...scope, provider: "lever", jobs: [{ externalId: "123", title: "Product Designer", url: "https://example.com/design", remote: true }],
  });
  expect(second[0]).not.toBe(first[0]);
  expect((await s.postings()).map(({ provider, externalId, title }) => ({ provider, externalId, title }))).toEqual([
    { provider: "greenhouse", externalId: "123", title: "Account Executive" },
    { provider: "lever", externalId: "123", title: "Product Designer" },
  ]);
});

test("complete reads check compact freshness without loading the briefs of roles still on the board", async () => {
  const s = await setup({ bytesRead: 64 * 1024 });
  const { unseen, seen } = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.company, { postingsIndexed: true });
    let unseen!: Id<"postings">;
    let seen!: Id<"postings">;
    for (let i = 0; i < 1000; i++) {
      const title = `Open role ${i}`;
      const id = await ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: `open-${i}`,
        url: `https://example.com/open/${i}`, title, remote: true, firstSeen: 1,
        queue: "text", claimedAt: 1, claimedBy: "worker",
        brief: { job: "Description ".repeat(500), forYou: "Career fit.", at: 1 },
      });
      await ctx.db.insert("postingCrawls", {
        workspaceId: s.a.w, companyId: s.company, postingId: id, roleKey: roleKeyOf(title), lastSeen: i === 0 ? 10 : 20,
      });
      if (i === 0) unseen = id;
      else seen = id;
    }
    return { unseen, seen };
  });
  const before = await s.t.run((ctx) => ctx.db.get(seen));
  const page = await s.t.mutation(internal.roles.closeUnseen, { workspaceId: s.a.w, companyId: s.company, at: 15, cursor: null });
  expect(page.isDone).toBe(true);
  const closed = await s.t.run((ctx) => ctx.db.get(unseen));
  expect(closed?.closedAt).toBe(15);
  expect(closed?.queue).toBeUndefined();
  expect(closed?.claimedBy).toBeUndefined();
  expect(await s.t.run((ctx) => ctx.db.get(seen))).toEqual(before);
});

test("routine planning skips closed history and removes legacy closed queues without losing open work", async () => {
  const s = await setup({ bytesRead: 64 * 1024 });
  const open = await queued(s, [{ title: "Open role", queue: "text" }]);
  const closed = await s.t.run(async (ctx) => {
    let queuedId: Id<"postings"> | undefined;
    for (let i = 0; i < 1000; i++) {
      const id = await ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: `closed-${i}`,
        url: `https://example.com/${i}`, title: `Closed ${i}`, remote: true, firstSeen: 1, closedAt: 2,
        brief: { job: "History ".repeat(500), forYou: "Fit.", at: 1 },
        ...(i === 0 ? { queue: "judge" as const, claimedAt: 3, claimedBy: "old" } : {}),
      });
      if (i === 0) queuedId = id;
    }
    return queuedId!;
  });
  await s.t.mutation(internal.roles.clearClosedQueues, { workspaceId: s.a.w });
  const planned = await s.t.mutation(internal.roles.plan, { workspaceId: s.a.w, since: 10, cursor: null });
  expect(planned).toMatchObject({ text: 1, sort: 0, judge: 0, isDone: true });
  expect(await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since: 10, worker: "new" })).toEqual({ step: "text", ids: open });
  const cleaned = await s.t.run((ctx) => ctx.db.get(closed));
  expect([cleaned?.queue, cleaned?.claimedAt, cleaned?.claimedBy]).toEqual([undefined, undefined, undefined]);
});

test("pass problems don't mutate discovery settings or block claims, but a budget refusal stops only that pass's AI work", async () => {
  const s = await setup();
  const [id] = await queued(s, [{ title: "Ready", queue: "judge", sorted: true }]);
  const settings = await s.t.run((ctx) => ctx.db.insert("discovery", { workspaceId: s.a.w, resolved: [] }));
  const before = await s.t.run((ctx) => ctx.db.get(settings));
  for (let i = 0; i < 20; i++)
    await s.t.mutation(internal.roles.release, { workspaceId: s.a.w, since: 10, worker: `w${i}`, ids: [], problem: `Provider failure ${i}` });
  expect(await s.t.run((ctx) => ctx.db.get(settings))).toEqual(before);
  expect((await s.t.query(internal.roles.progress, { workspaceId: s.a.w, since: 10 })).problems).toEqual({ count: 20, error: "Provider failure 19" });
  const got = await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since: 10, worker: "a" });
  expect(got).toEqual({ step: "judge", ids: [id] });
  await s.t.mutation(internal.roles.release, { workspaceId: s.a.w, since: 10, worker: "a", ids: [id], budget: "Budget used" });
  expect(await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since: 10, worker: "b" })).toBeNull();
  expect(await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since: 11, worker: "c" })).toEqual({ step: "judge", ids: [id] });
});

test("judging records each verdict with its score, what the description says and a brief; only roles in their work area are judged", async () => {
  const s = await setup();
  const { judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Account Executive", location: "London, UK" }] });
  await s.pass("2026-09-20T09:00:00Z");
  const rows = await s.postings();
  const us = rows.find((p) => p.externalId === "1")!;
  const uk = rows.find((p) => p.externalId === "2")!;
  expect(judged.map((j) => j.id)).toEqual([us._id]);
  expect(us.fit).toEqual([{ directionId: s.direction, level: "strong", score: 90, reason: "Enterprise selling.", method: "model", sortedBy: "model", directionAt: 0, rubric: "v2" }]);
  expect(us.details).toMatchObject({ pay: { min: 150000, max: 190000, currency: "USD", period: "year" }, setup: "remote", seniority: "individual", yearsAsked: 5 });
  expect(us.brief).toMatchObject({ job: "Sells to large companies.", forYou: "Your enterprise deals fit." });
  expect(uk.fitAt).toBeUndefined();
  // Out of their area, it isn't listed, and its description wasn't fetched.
  expect(uk.descriptionAt).toBeUndefined();
  expect((await view(s, s.direction)).ranked.map((r) => r.id)).toEqual([us._id]);
  const unscored = await s.asA.query(api.roles.get, { id: uk._id });
  expect(unscored.unscored[0].decision.conflicts[0]).toContain("the UK");
  // No board reread or model call is needed to release a saved candidate once a direction allows it.
  await s.asA.mutation(api.goals.addLimit, { kind: "location", value: "UK also works", firm: true, appliesTo: ["Sales"], rule: { countries: ["US", "GB"] } });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const plan = await s.t.mutation(internal.roles.plan, { workspaceId: s.a.w, since: Date.now(), cursor: null });
  expect(plan).toMatchObject({ text: 1, sort: 0, judge: 0 });
  expect((await s.postings()).find((p) => p._id === uk._id)?.queue).toBe("text");
});

// Postings straight into the table: open, in their area, described, at the given step of a pass.
async function queued(s: Awaited<ReturnType<typeof setup>>, rows: { title: string; queue?: "text" | "sort" | "judge"; sorted?: boolean }[]) {
  return s.t.run(async (ctx) => {
    const ids: Id<"postings">[] = [];
    for (const r of rows) {
      const id = await ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: r.title, url: `https://x/${r.title}`, title: r.title, location: "Remote, US", remote: true, firstSeen: 0, lastSeen: 0,
        ...(r.queue === "text" ? {} : { descriptionAt: 1, hasDescription: false }),
        ...(r.sorted ? { sort: { directionIds: [s.direction], against: [{ directionId: s.direction, directionAt: 0 }], method: "model" as const, at: 0 } } : {}),
        ...(r.queue ? { queue: r.queue } : {}),
      });
      ids.push(id);
    }
    return ids;
  });
}

test("workers never hold the same role: descriptions first, sorting only once they're all in, and a claim lasts until saved or 10 minutes", async () => {
  const s = await setup();
  const [text] = await queued(s, [{ title: "text", queue: "text" }]);
  const toSort = await queued(s, [{ title: "s1", queue: "sort" }, { title: "s2", queue: "sort" }]);
  const toJudge = await queued(s, Array.from({ length: 7 }, (_, i) => ({ title: `j${i}`, queue: "judge" as const, sorted: true })));
  const since = Date.now();
  const claim = async (worker: string) => (await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since, worker })) as { step: string; ids: Id<"postings">[] } | { wait: true } | null;
  const ids = (c: Awaited<ReturnType<typeof claim>>) => (c && "ids" in c ? [...c.ids].sort() : []);

  const w0 = await claim("w0");
  expect(w0).toEqual({ step: "text", ids: [text] });
  // A description is still out, so the sort waits; judging goes ahead, five roles a claim, never the same one twice.
  const w1 = await claim("w1");
  const w2 = await claim("w2");
  expect([w1, w2].map((c) => c && "step" in c && c.step)).toEqual(["judge", "judge"]);
  expect([ids(w1).length, ids(w2).length]).toEqual([5, 2]);
  expect([...ids(w1), ...ids(w2)].sort()).toEqual([...toJudge].sort());
  expect(await claim("w3")).toEqual({ wait: true });

  // The description is in: that role and the other two go to the sort together.
  await s.t.mutation(internal.roles.saveTexts, { workspaceId: s.a.w, worker: "w0", texts: [{ id: text, text: "" }], at: Date.now() });
  const w3 = await claim("w3");
  expect(ids(w3)).toEqual([text, ...toSort].sort());
  await s.t.mutation(internal.roles.saveSort, { workspaceId: s.a.w, worker: "w3", method: "model", directions: [{ id: s.direction, changedAt: 0 }], results: ids(w3).map((id) => ({ id, against: [s.direction], directionIds: [] })) });

  // w1 is cut off. Ten minutes on, its roles are free again and w4 takes them; w2 saves in time.
  vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);
  const save = (worker: string, list: Id<"postings">[]) =>
    s.t.mutation(internal.roles.saveFit, { workspaceId: s.a.w, worker, rubric: "v2", directions: [{ id: s.direction, changedAt: 0 }], results: list.map((id) => ({ id, judged: [s.direction], fit: [{ directionId: s.direction, level: "some" as const, reason: worker }], stretch: [] })) });
  await save("w2", ids(w2));
  expect(ids(await claim("w4"))).toEqual(ids(w1));
  // w1's late answer is dropped; w4's stands.
  await save("w1", ids(w1));
  await save("w4", ids(w1));
  const rows = new Map((await s.postings()).map((p) => [p._id, p]));
  expect(toJudge.map((id) => rows.get(id)!.fit![0].reason)).toEqual(toJudge.map((id) => (ids(w2).includes(id) ? "w2" : "w4")));
  expect(toJudge.every((id) => rows.get(id)!.queue === undefined && rows.get(id)!.claimedBy === undefined)).toBe(true);
});

// Put Apollo boards first, with Acme's free board still to read after them.
async function apolloBoards(count: number, credits: number, answer: () => Response | Promise<Response>) {
  const s = await setup();
  const workspaceId = s.a.w;
  const sealed = await seal("test-apollo");
  await s.t.run(async (ctx) => {
    await ctx.db.insert("apiKeys", { workspaceId, service: "apollo", sealed, last4: "test", setAt: 0 });
    const budget = await ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    await ctx.db.patch(budget!._id, { apolloMode: "on" });
    await ctx.db.insert("discovery", { workspaceId, apolloJobs: true, resolved: [] });
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("companies", {
        workspaceId, name: `Company ${i}`, at: 0, found: [{ via: "hand", at: 0 }], rating: { value: "excited", at: 0 }, rolesCheckAt: 1,
        details: { board: { provider: "apollo", slug: `org${i}`, url: `https://example.com/${i}` }, sources: [], at: 0 },
      });
    }
  });
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  const world = globalThis.fetch;
  const calls = { balances: 0, postings: 0, free: 0, runningDetail: null as string | null };
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("credit_usage_stats")) {
      calls.balances++;
      return Response.json({ credit_usage_stats: { lead_credit: { left_over: credits } } });
    }
    if (url.pathname.endsWith("job_postings")) {
      calls.postings++;
      return answer();
    }
    if (url.pathname === "/v1/boards/acme/jobs") {
      calls.free++;
      const jobs = await s.asA.query(api.activity.list, {});
      calls.runningDetail = jobs.find((j) => j.kind === "roles" && j.state === "running")?.detail ?? null;
    }
    return world(input, init);
  });
  return { ...s, calls };
}

for (const [status, reason] of [
  [401, /accept your key/i],
  [403, /plan or key/i],
  [429, /rate limit/i],
  [0, /enough credits/i],
] as const) {
  test(`an Apollo ${status || "budget refusal"} stops only Apollo across daily runs and says why while free boards continue`, async () => {
    const s = await apolloBoards(11, status ? 10 : 0, () => new Response(null, { status: status || 500 }));
    await s.t.mutation(internal.roles.startOne, { workspaceId: s.a.w });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(s.calls).toMatchObject({ balances: 1, postings: status ? 1 : 0, free: 1 });
    expect(s.calls.runningDetail).toMatch(reason);
    expect(await lastPass(s)).toMatchObject({ status: "done", result: { judged: 1 } });
    const [latest] = await s.asA.query(api.activity.list, {});
    expect(latest.detail).toMatch(reason);
    expect((await s.postings())[0]).toMatchObject({ companyId: s.company, title: "Account Executive" });
  });
}

test("a missing Apollo organization does not stop the next lookup", async () => {
  const s = await apolloBoards(2, 10, () => new Response(null, { status: 404 }));
  await s.pass("2026-09-20T09:00:00Z");
  expect(s.calls.postings).toBe(2);
  expect((await s.asA.query(api.activity.list, {}))[0].detail).toMatch(/Apollo returned 404/);
});

test("cancelling during an Apollo request stops the pass without recording failed reads or starting the next boards", async () => {
  const s = await apolloBoards(5, 10, async () => {
    await s.asA.mutation(api.jobs.cancel, { jobId: (await lastPass(s))._id });
    return Response.json({ organization_job_postings: [{ title: "Cancelled", url: "https://example.com/job" }] });
  });
  await s.pass("2026-09-20T09:00:00Z");
  expect(s.calls).toMatchObject({ balances: 1, postings: 1, free: 0 });
  expect(await s.postings()).toEqual([]);
  expect(await s.t.run((ctx) => ctx.db.query("jobs").collect())).toEqual([expect.objectContaining({ status: "cancelled" })]);
  expect((await s.t.run((ctx) => ctx.db.query("companies").collect())).some((c) => c.roles)).toBe(false);
});

test("a fill-in pass carries the Apollo refusal into later batches while still finding public boards", async () => {
  const s = await apolloBoards(0, 10, () => new Response(null, { status: 403 }));
  await s.t.run(async (ctx) => {
    for (let i = 0; i < 18; i++) {
      await ctx.db.insert("companies", {
        workspaceId: s.a.w, name: `Company ${i}`, domain: `company${i}.com`, apolloId: `org${i}`, at: 0, found: [{ via: "hand", at: 0 }],
        boardUrl: `https://boards.greenhouse.io/${i === 17 ? "acme" : `empty${i}`}`, screened: { by: "you", kind: "employer", employer: true, at: 1 },
      });
    }
  });
  const world = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) =>
    new URL(String(input)).hostname === "openrouter.ai"
      ? Response.json({ choices: [{ message: { content: '{"companies":[]}' } }], usage: { cost: 0.001 } })
      : world(input, init));
  await s.asA.mutation(api.enrich.start, {});
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(s.calls).toMatchObject({ balances: 1, postings: 1, free: 1 });
  const companies = await s.t.run((ctx) => ctx.db.query("companies").collect());
  expect(companies.find((c) => c.apolloId === "org17")?.details?.board?.provider).toBe("greenhouse");
  expect(companies.every((c) => c.details)).toBe(true);
  expect((await s.asA.query(api.activity.list, {}))[0]).toMatchObject({ kind: "enrich", state: "done", detail: expect.stringMatching(/plan or key/) });
});

test("a pass cancelled from Activity hands its workers nothing more, queues no next run and isn't marked done", async () => {
  const s = await setup();
  await queued(s, [{ title: "j", queue: "judge", sorted: true }]);
  const since = Date.now();
  const jobId = await s.t.run((ctx) => ctx.db.insert("jobs", { workspaceId: s.a.w, kind: "roles", args: { since }, status: "cancelled", tallied: true }));
  expect(await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since, worker: `${jobId}:0`, jobId })).toBeNull();
  expect(await s.t.action(internal.roles.work, { workspaceId: s.a.w, since, worker: `${jobId}:0`, until: Date.now() + 1000, jobId })).toBe(0);
  expect((await s.t.query(internal.roles.progress, { workspaceId: s.a.w, since, jobId })).stopped).toBe(true);
  await s.t.mutation(internal.roles.next, { workspaceId: s.a.w, since, boards: true, after: jobId });
  await s.t.mutation(internal.enrich.next, { workspaceId: s.a.w, after: jobId });
  expect(await s.t.mutation(internal.roles.finish, { jobId, workspaceId: s.a.w, since, boards: true })).toBe(false);
  const jobs = await s.t.run((ctx) => ctx.db.query("jobs").collect());
  expect(jobs.map((j) => [j.kind, j.status])).toEqual([["roles", "cancelled"]]);
});

// Every save counts only for the worker holding the role, so a role two workers held at once would be saved twice here.
test("32 workers claiming at once never hold the same role: each role's description, sort and judging are done once, by the worker that held it", async () => {
  const s = await setup();
  const all = await queued(s, Array.from({ length: 150 }, (_, i) => ({ title: `r${i}`, queue: "text" as const })));
  // The pass's own queueing, which places each role in its queue.
  await s.t.mutation(internal.roles.plan, { workspaceId: s.a.w, since: Date.now(), cursor: null });
  const since = Date.now();
  const directions = [{ id: s.direction, changedAt: 0 }];
  const done: Record<string, Id<"postings">[]> = { text: [], sort: [], judge: [] };
  const judgedBy = new Map<Id<"postings">, string>();
  const work = async (worker: string) => {
    let letGo = false;
    for (;;) {
      const got = await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since, worker });
      if (!got) return;
      if ("wait" in got) {
        // Everything left is held by others: let them save first.
        await s.t.run(async () => {});
        continue;
      }
      if (got.step === "sort") expect(done.text).toHaveLength(all.length);
      // Each worker lets its first roles go once, as one does when it can't finish them; others take them.
      if (!letGo) {
        letGo = true;
        await s.t.mutation(internal.roles.release, { workspaceId: s.a.w, since, worker, ids: got.ids });
        continue;
      }
      // Noted before the save, so it's in by the time anything the save lets happen next (a sort) is claimed.
      done[got.step].push(...got.ids);
      if (got.step === "text") await s.t.mutation(internal.roles.saveTexts, { workspaceId: s.a.w, worker, texts: got.ids.map((id) => ({ id, text: "" })), at: Date.now() });
      if (got.step === "sort")
        await s.t.mutation(internal.roles.saveSort, { workspaceId: s.a.w, worker, method: "model", directions, results: got.ids.map((id) => ({ id, against: [s.direction], directionIds: [s.direction] })) });
      if (got.step === "judge") {
        for (const id of got.ids) judgedBy.set(id, worker);
        await s.t.mutation(internal.roles.saveFit, { workspaceId: s.a.w, worker, rubric: "v2", directions, results: got.ids.map((id) => ({ id, judged: [s.direction], fit: [{ directionId: s.direction, level: "some" as const, reason: worker }], stretch: [] })) });
      }
    }
  };
  await Promise.all(Array.from({ length: 32 }, (_, i) => work(`w${i}`)));

  for (const step of ["text", "sort", "judge"]) expect([...done[step]].sort()).toEqual([...all].sort());
  const rows = await s.postings();
  expect(rows.every((p) => p.queue === undefined && p.claimedBy === undefined && p.fit?.length === 1 && p.fit[0].reason === judgedBy.get(p._id))).toBe(true);
});

// rankAgain clears roles a page at a time, each page a write of its own after the request, so the request never meets
// the workers; the pages meet them as they claim and save the same roles, each page here running while a worker holds
// roles it claimed. A role cleared is sorted again for the direction alone, so each sort against Design alone is one
// role being ranked again for it.
test("ranking a direction again while 32 workers claim and save completes, and every role ends judged for it afresh, once", async () => {
  const s = await setup({ design: true });
  const all = await queued(s, Array.from({ length: 160 }, (_, i) => ({ title: `r${i}`, queue: "text" as const })));
  const since = Date.now();
  // The pass these workers belong to is running, so ranking again leaves the roles to it rather than starting another.
  await s.t.run((ctx) => ctx.db.insert("jobs", { workspaceId: s.a.w, kind: "roles", args: { since, boards: false }, status: "running", origin: "you" }));
  await s.t.mutation(internal.roles.plan, { workspaceId: s.a.w, since, cursor: null });
  const sortedOnce = new Set<Id<"postings">>();
  const sortedAgain = new Map<Id<"postings">, number>();
  const judgedAgain = new Map<Id<"postings">, number>();
  let asked = false;
  let paging = false;
  // A failed check stops every worker, so the test fails with it rather than the others waiting on a role forever.
  let failed = false;
  const work = async (worker: string) => {
    while (!failed) {
      const got = await s.t.mutation(internal.roles.claim, { workspaceId: s.a.w, since, worker });
      if (!got) return;
      if ("wait" in got) {
        await s.t.run(async () => {});
        continue;
      }
      // Once every role is sorted and judging is under way, Design is ranked again; from then on each worker lets the
      // next page of it run while it holds its roles, before doing their step.
      if (!asked && got.step === "judge" && sortedOnce.size === all.length) {
        asked = true;
        await s.asA.mutation(api.roles.rankAgain, { directionId: s.design });
        // The request itself clears no role, so it never meets the workers; its pages do.
        expect((await s.postings()).some((p) => p.rerank)).toBe(false);
        paging = true;
      }
      if (paging) {
        vi.advanceTimersByTime(1);
        await s.t.finishInProgressScheduledFunctions();
      }
      if (got.step === "text") await s.t.mutation(internal.roles.saveTexts, { workspaceId: s.a.w, worker, texts: got.ids.map((id) => ({ id, text: "" })), at: Date.now() });
      if (got.step === "sort") {
        // What the sort is asked, as a worker reads it: every direction the first time, Design alone once ranked again.
        const input = await s.t.query(internal.roles.sortInput, { workspaceId: s.a.w, ids: got.ids });
        for (const p of input.postings) {
          if (!sortedOnce.has(p.id)) expect(p.against.length).toBe(2);
          else {
            expect(p.against).toEqual([s.design]);
            sortedAgain.set(p.id, (sortedAgain.get(p.id) ?? 0) + 1);
          }
        }
        await s.t.mutation(internal.roles.saveSort, { workspaceId: s.a.w, worker, method: "model", directions: input.directions.map((d) => ({ id: d.id, changedAt: d.changedAt })), results: input.postings.map((p) => ({ id: p.id, against: p.against, directionIds: p.against })) });
        for (const p of input.postings) sortedOnce.add(p.id);
      }
      if (got.step === "judge") {
        const input = await s.t.query(internal.roles.judgeInput, { workspaceId: s.a.w, ids: got.ids });
        for (const p of input.postings) if (sortedAgain.has(p.id) && p.directionIds.includes(s.design)) judgedAgain.set(p.id, (judgedAgain.get(p.id) ?? 0) + 1);
        await s.t.mutation(internal.roles.saveFit, {
          workspaceId: s.a.w, worker, rubric: input.rubric, directions: input.times,
          results: input.postings.map((p) => ({ id: p.id, judged: p.directionIds, fit: p.directionIds.map((d) => ({ directionId: d, level: "some" as const, reason: sortedAgain.has(p.id) ? "again" : "first" })), stretch: [] })),
        });
      }
    }
  };
  const run = (name: string) =>
    Promise.all(
      Array.from({ length: 32 }, (_, i) =>
        work(`${name}${i}`).catch((e: unknown) => {
          failed = true;
          throw e;
        }),
      ),
    );
  await run("w");
  expect(asked).toBe(true);
  // Pages left once the workers ran out, then the pass's next run, which takes up the roles they queued.
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  await run("next");

  expect(all.map((id) => sortedAgain.get(id))).toEqual(all.map(() => 1));
  expect(all.map((id) => judgedAgain.get(id))).toEqual(all.map(() => 1));
  const rows = await s.postings();
  expect(rows.every((p) => p.queue === undefined && p.claimedBy === undefined && p.rerank === undefined)).toBe(true);
  expect(rows.map((p) => p.fit?.filter((f) => f.directionId === s.design).map((f) => f.reason))).toEqual(rows.map(() => ["again"]));
  expect(rows.every((p) => p.fit?.filter((f) => f.directionId === s.direction).length === 1)).toBe(true);
  // No second pass was started beside the running one.
  expect((await s.t.run((ctx) => ctx.db.query("jobs").collect())).filter((j) => j.kind === "roles")).toHaveLength(1);
  // About 3s alone; longer beside the rest of the suite.
}, 30_000);

test("a pass sorts each role to the directions it could be, judges it only for those from its description without the company's repeated text, and lists sorted-out roles apart", async () => {
  const s = await setup({ design: true });
  const pitch = "About Acme: we build the rockets that carry satellites to orbit, and we are growing fast.";
  const work = (what: string) => `${what} ${"with the team, day to day, for customers who depend on it. ".repeat(6)}`;
  const { sorted, judged } = stubWorld(
    { jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Barista", location: "New York, NY" }], detail: (id) => `&lt;p&gt;${pitch}&lt;/p&gt;&lt;p&gt;${work(id === "1" ? "Sell rockets" : "Make coffee")}&lt;/p&gt;` },
    (title, names) => (title === "Account Executive" ? names.filter((n) => n === "Sales") : []),
  );
  await s.pass("2026-09-20T09:00:00Z");
  const rows = await s.postings();
  const ae = rows.find((p) => p.title === "Account Executive")!;
  const barista = rows.find((p) => p.title === "Barista")!;
  expect(sorted.map((x) => x.title).sort()).toEqual(["Account Executive", "Barista"]);
  expect(sorted.every((x) => x.directions.length === 2)).toBe(true);
  // Only the Account Executive is judged, only for Sales, from its own text.
  expect(judged).toEqual([{ id: ae._id, directionIds: [s.direction], description: work("Sell rockets").trim() }]);
  expect(ae.fit).toEqual([expect.objectContaining({ directionId: s.direction, level: "strong", sortedBy: "model" })]);
  expect(ae.sort).toMatchObject({ directionIds: [s.direction], method: "model" });
  expect(barista.sort).toMatchObject({ directionIds: [], against: [{ directionId: s.direction, directionAt: 0 }, { directionId: s.design, directionAt: 0 }] });
  expect(barista.fitAt).toBeUndefined();
  // The raw description is kept as read.
  const texts = await s.t.run((ctx) => ctx.db.query("postingTexts").collect());
  expect(texts.find((x) => x.postingId === ae._id)).toMatchObject({ text: `${pitch}\n${work("Sell rockets").trim()}`, clean: work("Sell rockets").trim() });

  const sales = await view(s, s.direction);
  const design = await view(s, s.design);
  expect(sales.ranked.map((r) => [r.title, r.level])).toEqual([["Account Executive", "strong"]]);
  expect(sales.sortedOut.map((r) => [r.title, r.sortedBy])).toEqual([["Barista", "model"]]);
  expect([sales.count, sales.sortedOutCount]).toEqual([{ count: 1, more: false }, { count: 1, more: false }]);
  expect(design.ranked).toEqual([]);
  expect(design.sortedOut.map((r) => r.title).sort()).toEqual(["Account Executive", "Barista"]);
  expect([sales.stale, design.stale]).toEqual([false, false]);
  // All directions together: each role once, at its best direction; sorted out only when sorted out of every one.
  const all = await view(s);
  expect(all.ranked.map((r) => [r.title, r.direction?.name, r.level, r.score])).toEqual([["Account Executive", "Sales", "strong", 90]]);
  expect(all.sortedOut.map((r) => r.title)).toEqual(["Barista"]);

  // Nothing left: the next pass sorts and judges nothing.
  await s.pass("2026-09-21T09:00:00Z");
  expect([sorted.length, judged.length]).toEqual([2, 1]);
});

test("with autoAdapt off, a direction changed after its roles were ranked is marked, never ranked again by itself, and rankAgain ranks only that direction", async () => {
  const s = await setup({ design: true });
  await s.asA.mutation(api.discovery.setAutoAdapt, { on: false });
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] }, (_, names) => names.filter((n) => n === "Sales"));
  await s.pass("2026-09-20T09:00:00Z");
  const stale = async () => ({ Sales: (await view(s, s.direction)).stale, Design: (await view(s, s.design)).stale });
  expect(await stale()).toEqual({ Sales: false, Design: false });

  vi.setSystemTime(Date.parse("2026-09-20T12:00:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "New business with large companies." } });
  expect(await stale()).toEqual({ Sales: true, Design: false });
  // The next pass doesn't rank anything again by itself.
  await s.pass("2026-09-21T09:00:00Z");
  expect([sorted.length, judged.length]).toEqual([1, 1]);
  expect(await stale()).toEqual({ Sales: true, Design: false });

  vi.setSystemTime(Date.parse("2026-09-21T12:00:00Z"));
  await s.asA.mutation(api.roles.rankAgain, { directionId: s.direction });
  // Its page of roles marks rerank in a write of its own, keeping existing Sales rankings visible while the pass runs.
  vi.advanceTimersByTime(1);
  await s.t.finishInProgressScheduledFunctions();
  let sales = await view(s, s.direction);
  expect([sales.ranked.length, sales.sortedOut, sales.anyRanked, sales.stale]).toEqual([1, [], true, true]);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sorted.slice(1)).toEqual([{ title: "Account Executive", directions: ["Sales"] }]);
  expect(judged.slice(1).map((j) => j.directionIds)).toEqual([[s.direction]]);
  expect(await stale()).toEqual({ Sales: false, Design: false });
  sales = await view(s, s.direction);
  expect(sales.ranked.map((r) => r.level)).toEqual(["strong"]);
  const ae = (await s.postings())[0];
  expect(ae.fit).toEqual([expect.objectContaining({ directionId: s.direction, directionAt: Date.parse("2026-09-20T12:00:00Z") })]);
  // Design's sort is untouched: still sorted out.
  expect((await view(s, s.design)).sortedOut.map((r) => r.title)).toEqual(["Account Executive"]);
});

test("roles judged before sorting existed keep their verdicts, aren't ranked again by a pass, and rankAgain ranks one direction", async () => {
  const s = await setup({ design: true });
  // The board still lists it, so the pass keeps it open.
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] }, () => []);
  const id: Id<"postings"> = await s.t.run((ctx) =>
    ctx.db.insert("postings", {
      workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: "1", url: "https://x/1", title: "Account Executive", location: "New York, NY", remote: false, firstSeen: 0, lastSeen: 0,
      descriptionAt: 1, hasDescription: false, fit: [{ directionId: s.direction, level: "strong", reason: "Sells.", method: "model" }], fitAt: 1,
    }),
  );
  const levels = async () => {
    const [sales, design] = [await view(s, s.direction), await view(s, s.design)];
    return { Sales: [sales.ranked.map((r) => r.level), sales.sortedOut.length, sales.stale], Design: [design.ranked.map((r) => r.level), design.sortedOut.length, design.stale] };
  };
  await refresh(s);
  expect(await levels()).toEqual({ Sales: [["strong"], 0, false], Design: [["none"], 0, false] });
  await s.pass("2026-09-20T09:00:00Z");
  expect([sorted.length, judged.length]).toEqual([0, 0]);

  await s.asA.mutation(api.roles.rankAgain, { directionId: s.design });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  // Sorted for Design alone, and sorted out; Sales keeps its verdict.
  expect(sorted).toEqual([{ title: "Account Executive", directions: ["Design"] }]);
  expect(judged).toEqual([]);
  expect(await levels()).toEqual({ Sales: [["strong"], 0, false], Design: [[], 1, false] });
  const p = (await s.t.run((ctx) => ctx.db.get(id)))!;
  expect(p.fit).toEqual([{ directionId: s.direction, level: "strong", reason: "Sells.", method: "model", directionAt: 1 }]);
  expect(p.rerank).toBeUndefined();
});

test("two directions ranked again back to back, before the pass runs, are both sorted and judged afresh", async () => {
  const s = await setup({ design: true });
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] }, (_, names) => names.filter((n) => n === "Sales"));
  const id: Id<"postings"> = await s.t.run((ctx) =>
    ctx.db.insert("postings", {
      workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: "1", url: "https://x/1", title: "Account Executive", location: "New York, NY", remote: false, firstSeen: 0, lastSeen: 0,
      descriptionAt: 1, hasDescription: false, fit: [{ directionId: s.direction, level: "some", reason: "Sells.", method: "model" }], fitAt: 1,
    }),
  );
  await s.asA.mutation(api.roles.rankAgain, { directionId: s.design });
  await s.asA.mutation(api.roles.rankAgain, { directionId: s.direction });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sorted).toEqual([{ title: "Account Executive", directions: ["Sales", "Design"] }]);
  expect(judged.map((j) => j.directionIds)).toEqual([[s.direction]]);
  const p = (await s.t.run((ctx) => ctx.db.get(id)))!;
  expect(p.fit).toEqual([expect.objectContaining({ directionId: s.direction, level: "strong", reason: "Enterprise selling.", directionAt: 0 })]);
  const design = await view(s, s.design);
  expect([design.ranked, design.sortedOut.map((r) => r.id)]).toEqual([[], [id]]);
});

test("roles list best score first, newest first within a score, a page at a time; Not for me left out unless asked for, and restorable; a company no longer watched leaves; coverage shows staleness", async () => {
  const s = await setup();
  const add = (title: string, postedAt: number, level?: "strong" | "some" | "weak" | "none", score?: number) =>
    s.t.run((ctx) =>
      ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: title, url: `https://x/${title}`, title, location: "Remote, US", remote: true, postedAt, firstSeen: 0, lastSeen: 0,
        ...(level ? { fit: [{ directionId: s.direction, level, ...(score !== undefined ? { score } : {}), reason: `${level} fit`, method: "model" as const }], fitAt: 1 } : {}),
      }),
    );
  await add("strong-old", 1, "strong", 88);
  await add("some", 5, "some", 60);
  // Judged before scores existed: after every scored role.
  await add("strong-unscored", 8, "strong");
  await add("unjudged", 9);
  await add("strong-new", 3, "strong", 88);
  const noneId = await add("none", 7, "none", 10);
  await refresh(s);
  await s.asA.mutation(api.roles.rate, { id: noneId, value: "no" });
  // One role a page: the order holds across pages. A role not ranked yet isn't listed.
  let sales = await view(s, s.direction, 1);
  expect(sales.ranked.map((r) => r.title)).toEqual(["strong-new", "strong-old", "some", "strong-unscored"]);
  expect(sales.count).toEqual({ count: 4, more: false });
  expect(sales.no).toEqual([expect.objectContaining({ id: noneId, rating: "no", level: "none", score: 10, reason: "none fit", company: { id: s.company, name: "Acme" } })]);
  await s.asA.mutation(api.roles.rate, { id: noneId, value: null });
  sales = await view(s, s.direction);
  expect([sales.ranked.map((r) => [r.title, r.rating]).at(-2), sales.no]).toEqual([["none", null], []]);
  const overview = await s.asA.query(api.roles.overview, {});
  expect(overview.coverage).toEqual([expect.objectContaining({ name: "Acme", read: 0, lastRead: null, stale: true })]);

  await s.t.run((ctx) => ctx.db.patch(s.company, { roles: { at: Date.now() - 2 * 86400000, read: 40, total: 55 } }));
  expect((await s.asA.query(api.roles.overview, {})).coverage[0]).toMatchObject({ read: 40, boardTotal: 55, stale: false });
  await s.t.run((ctx) => ctx.db.patch(s.company, { roles: { at: Date.now() - 4 * 86400000, read: 40 } }));
  expect((await s.asA.query(api.roles.overview, {})).coverage[0].stale).toBe(true);

  // Rated Not for me on Companies: its roles leave the page, and come back when it's a Target again.
  await s.asA.mutation(api.enrich.rate, { id: s.company, value: "no" });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  sales = await view(s, s.direction);
  expect([sales.ranked, sales.count, sales.anyRanked]).toEqual([[], { count: 0, more: false }, false]);
  await s.asA.mutation(api.enrich.rate, { id: s.company, value: "excited" });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await view(s, s.direction)).ranked.map((r) => r.title)).toEqual(["strong-new", "strong-old", "some", "none", "strong-unscored"]);
});

test("sorted by posted: newest posted first across every page, roles with no posted date last, the filters still apply, the count unchanged", async () => {
  const s = await setup();
  const add = (title: string, postedAt: number | undefined, score: number, setup: "remote" | "onsite" = "remote") =>
    s.t.run((ctx) =>
      ctx.db.insert("postings", {
        workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: title, url: `https://x/${title}`, title, location: setup === "remote" ? "Remote, US" : "Austin, TX", remote: setup === "remote", ...(postedAt !== undefined ? { postedAt } : {}), firstSeen: 50, lastSeen: 50,
        fit: [{ directionId: s.direction, level: "strong", score, reason: "fit", method: "model" as const }], fitAt: 1, details: { setup, at: 1 },
      }),
    );
  await add("undated-best", undefined, 95);
  await add("old-best", 10, 90);
  await add("newest", 40, 60);
  await add("middle", 20, 70);
  await add("undated", undefined, 50);
  await add("newer-onsite", 30, 80, "onsite");
  await refresh(s);
  const titles = (filters: RoleFilters, numItems: number, directionId?: Id<"items">) =>
    pages((cursor) => s.asA.query(api.roles.list, { ...(directionId ? { directionId } : {}), filters, sort: "posted", paginationOpts: { cursor, numItems } })).then((r) => r.map((x) => x.title));
  const sorted = await titles({}, 1, s.direction);
  expect(sorted.slice(0, 4)).toEqual(["newest", "newer-onsite", "middle", "old-best"]);
  expect(new Set(sorted.slice(4))).toEqual(new Set(["undated-best", "undated"]));
  expect(await titles({}, 2, s.direction)).toEqual(sorted);
  expect((await titles({}, 1)).slice(0, 4)).toEqual(sorted.slice(0, 4));
  expect(await titles({ setups: { value: ["remote"], unknown: false } }, 1, s.direction)).toEqual(sorted.filter((t) => t !== "newer-onsite"));
  expect(await s.asA.query(api.roles.count, { directionId: s.direction, filters: {} })).toEqual({ count: 6, more: false });
  expect((await view(s, s.direction)).ranked.map((r) => r.title)).toEqual(["undated-best", "old-best", "newer-onsite", "middle", "newest", "undated"]);
});

test("every filter keeps the roles that pass it, and the roles that don't say only when asked; the board's details win over what the AI read", async () => {
  const s = await setup();
  const DAY = 86400000;
  const { beta, pass, fail, unknown } = await s.t.run(async (ctx) => {
    const beta = await ctx.db.insert("companies", { workspaceId: s.a.w, name: "Beta", domain: "beta.com", found: [{ via: "hand", at: 0 }], rating: { value: "maybe", at: 0 }, at: 0 });
    const base = { workspaceId: s.a.w, provider: "greenhouse" as const, remote: false, firstSeen: 0, lastSeen: 0, fitAt: 1 };
    const fit = (score?: number) => [{ directionId: s.direction, level: "some" as const, ...(score !== undefined ? { score } : {}), method: "model" as const }];
    return {
      beta,
      // The board states everything; the AI read a lower pay, which loses.
      pass: await ctx.db.insert("postings", {
        ...base, companyId: s.company, externalId: "pass", url: "https://x/pass", title: "Pass", postedAt: Date.now() - 3 * DAY, fit: fit(80),
        boardDetails: { pay: { min: 160000, currency: "USD", period: "year" }, setup: "hybrid", locations: ["Austin, TX"], seniority: "manager", yearsAsked: 3, employmentType: "full-time", travel: 10, clearance: "secret", visa: true },
        details: { pay: { min: 90000, currency: "USD", period: "year" }, at: 1 },
      }),
      // What the AI read, all of it failing: $35–$45 an hour is at most $93,600 a year.
      fail: await ctx.db.insert("postings", {
        ...base, companyId: beta, externalId: "fail", url: "https://x/fail", title: "Fail", postedAt: Date.now() - 40 * DAY, fit: fit(40),
        details: { pay: { min: 35, max: 45, currency: "USD", period: "hour" }, setup: "onsite", locations: ["Chicago, IL"], seniority: "director", yearsAsked: 10, employmentType: "contract", travel: 50, clearance: "ts/sci", visa: false, at: 1 },
      }),
      // Says nothing, and was judged before scores.
      unknown: await ctx.db.insert("postings", { ...base, companyId: s.company, externalId: "unknown", url: "https://x/unknown", title: "Unknown", fit: fit() }),
    };
  });
  await refresh(s);
  const ids = async (filters: RoleFilters, numItems = 100) => (await view(s, s.direction, numItems, filters)).ranked.map((r) => r.id).sort();
  const cases: [string, (unknown: boolean) => RoleFilters][] = [
    ["score", (u) => ({ minScore: { value: 50, unknown: u } })],
    ["pay", (u) => ({ minPay: { value: 100000, unknown: u } })],
    ["place", (u) => ({ locations: { value: ["austin"], unknown: u } })],
    ["setup", (u) => ({ setups: { value: ["hybrid", "remote"], unknown: u } })],
    ["posted", (u) => ({ postedWithinDays: { value: 30, unknown: u } })],
    ["seniority", (u) => ({ seniority: { value: ["manager", "senior manager"], unknown: u } })],
    ["years", (u) => ({ maxYears: { value: 5, unknown: u } })],
    ["type", (u) => ({ employmentTypes: { value: ["full-time"], unknown: u } })],
    ["travel", (u) => ({ maxTravel: { value: 25, unknown: u } })],
    ["clearance", (u) => ({ clearance: { value: "top secret", unknown: u } })],
    ["visa", (u) => ({ visa: { unknown: u } })],
  ];
  for (const [name, filter] of cases) {
    expect([name, await ids(filter(false))]).toEqual([name, [pass]]);
    expect([name, await ids(filter(true))]).toEqual([name, [pass, unknown].sort()]);
    // A page at a time gives the same roles.
    expect([name, await ids(filter(true), 1)]).toEqual([name, [pass, unknown].sort()]);
    expect([name, (await s.asA.query(api.roles.count, { directionId: s.direction, filters: filter(true) })).count]).toEqual([name, 2]);
  }
  // A country by name or code matches every place in it.
  expect(await ids({ locations: { value: ["United States"], unknown: false } })).toEqual([pass, fail].sort());
  // Targets, Maybes, or chosen companies.
  expect(await ids({ companies: "targets" })).toEqual([pass, unknown].sort());
  expect(await ids({ companies: "maybes" })).toEqual([fail]);
  expect(await ids({ companies: [beta] })).toEqual([fail]);
  // Rated Interested, not rated, or Not for me (left out otherwise).
  await s.asA.mutation(api.roles.rate, { id: pass, value: "interested" });
  await s.asA.mutation(api.roles.rate, { id: fail, value: "no" });
  expect(await ids({})).toEqual([pass, unknown].sort());
  expect(await ids({ rating: "interested" })).toEqual([pass]);
  expect(await ids({ rating: "unrated" })).toEqual([unknown]);
  expect(await ids({ rating: "no" })).toEqual([fail]);
  // A remote role isn't held to a place.
  await s.t.run((ctx) => ctx.db.patch(unknown, { remote: true, location: "Remote, US" }));
  await refresh(s);
  expect(await ids({ locations: { value: ["austin"], unknown: false } })).toEqual([pass, unknown].sort());

  // Each detail says where it came from: the board's pay, not the AI's.
  const role = await s.asA.query(api.roles.get, { id: pass });
  expect(role.details.pay).toEqual({ value: { min: 160000, currency: "USD", period: "year" }, source: "board" });
  expect((await s.asA.query(api.roles.get, { id: fail })).details.pay).toEqual({ value: { min: 35, max: 45, currency: "USD", period: "hour" }, source: "ai" });
});

// The filter a page is read with, written down: Convex checks a page's cursor against it, so it must not move while the
// list is open (InvalidCursor made the list start over, again and again).
const filterOf = (f: RoleFilters, now: number) => {
  const q = new Proxy({}, { get: (_, op: string) => (op === "field" ? (field: string) => ({ field }) : (...args: unknown[]) => ({ op, args })) }) as Parameters<typeof matches>[0];
  return JSON.stringify(matches(q, f, now));
};

test("posted within days asks the same of the database all day, so the list's pages stay its own; 7 days is today and the six days before it, in UTC", () => {
  const week: RoleFilters = { postedWithinDays: { value: 7, unknown: false } };
  const morning = Date.parse("2026-10-13T00:00:00Z");
  for (const later of ["2026-10-13T00:00:00.001Z", "2026-10-13T09:19:00Z", "2026-10-13T23:59:59.999Z"]) expect(filterOf(week, Date.parse(later))).toBe(filterOf(week, morning));
  expect(filterOf(week, Date.parse("2026-10-14T00:00:00Z"))).not.toBe(filterOf(week, morning));
  const now = Date.parse("2026-10-13T21:19:00Z");
  expect(postedSince(now, 7)).toBe(Date.parse("2026-10-07T00:00:00Z"));
  expect(postedSince(now, 1)).toBe(Date.parse("2026-10-13T00:00:00Z"));
  expect(filterOf(week, now)).toContain(String(Date.parse("2026-10-07T00:00:00Z")));
});

test("a paused single-role score is reused only for its direction", async () => {
  const s = await setup({ design: true });
  const { postingId, paused } = await s.t.run(async (ctx) => {
    const postingId = await ctx.db.insert("postings", { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", remote: false, firstSeen: 0, lastSeen: 0, title: "Lead", url: "https://example.com/lead", externalId: "123" });
    const paused = await ctx.db.insert("jobs", { workspaceId: s.a.w, kind: "roleFit", status: "paused", args: { postingId, directionId: s.direction } });
    return { postingId, paused };
  });
  expect(await s.asA.mutation(api.roles.score, { postingId, directionId: s.direction })).toBe(paused);
  expect(await s.asA.mutation(api.roles.score, { postingId, directionId: s.design })).not.toBe(paused);
  expect(await s.t.run((ctx) => ctx.db.get(paused))).toMatchObject({ status: "paused" });
});

test("an eligibility limit applies to roles already judged: firm sets apart those it rules out, a preference ranks them last, a role that doesn't say is kept", async () => {
  const s = await setup();
  const ids = await s.t.run(async (ctx) => {
    const base = { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse" as const, remote: false, firstSeen: 0, lastSeen: 0, fitAt: 1 };
    const role = (title: string, score: number, details: { clearance?: "secret" | "top secret"; visa?: boolean }) =>
      ctx.db.insert("postings", { ...base, externalId: title, url: `https://x/${title}`, title, fit: [{ directionId: s.direction, level: "strong", score, method: "model" }], details: { ...details, at: 1 } });
    return { ts: await role("TS", 90, { clearance: "top secret" }), noVisa: await role("NoVisa", 85, { visa: false }), secret: await role("Secret", 70, { clearance: "secret", visa: true }), silent: await role("Silent", 60, {}) };
  });
  const titles = async (directionId?: Id<"items">) => (await pages((cursor) => s.asA.query(api.roles.list, { ...(directionId ? { directionId } : {}), filters: {}, paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.preferences]);
  const against = async (directionId?: Id<"items">) => (await pages((cursor) => s.asA.query(api.roles.against, { ...(directionId ? { directionId } : {}), paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.conflicts]);
  await refresh(s);
  expect(await titles(s.direction)).toEqual([["TS", []], ["NoVisa", []], ["Secret", []], ["Silent", []]]);

  // Firm: roles needing more than Secret, or not sponsoring, are set apart with why; the rest keep their order.
  await s.asA.mutation(api.goals.addLimit, { kind: "eligibility", value: "", firm: true, rule: { clearance: "secret", sponsorshipNeeded: true } });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  for (const dir of [s.direction, undefined]) {
    expect(await titles(dir)).toEqual([["Secret", []], ["Silent", []]]);
    expect(await against(dir)).toEqual([["TS", [PROBLEM_LABELS.clearance]], ["NoVisa", [PROBLEM_LABELS.visa]]]);
    const o = await s.asA.query(api.roles.overview, dir ? { directionId: dir } : {});
    expect(o.against).toEqual({ count: 2, more: false });
    expect((await s.asA.query(api.roles.count, { ...(dir ? { directionId: dir } : {}), filters: {} })).count).toBe(2);
  }
  expect((await s.asA.query(api.roles.get, { id: ids.ts })).fit.map((f) => f.decision.conflicts)).toEqual([[PROBLEM_LABELS.clearance]]);

  // A preference: nothing set apart, those it rules out rank after the rest, still saying why; no filter starts from it.
  const limit = (await s.asA.query(api.goals.items, {})).find((i) => i.kind === "limit" && i.data.kind === "eligibility");
  if (limit?.kind !== "limit") throw new Error("no eligibility limit");
  await s.asA.mutation(api.goals.updateLimit, { id: limit.id, value: limit.data.value, firm: false, rule: { clearance: "secret", sponsorshipNeeded: true }, appliesTo: [], when: [] });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await titles(s.direction)).toEqual([["Secret", []], ["Silent", []], ["TS", [PROBLEM_LABELS.clearance]], ["NoVisa", [PROBLEM_LABELS.visa]]]);
  expect(await against(s.direction)).toEqual([]);
  expect((await view(s, s.direction, 10, { meetsPreferences: false })).ranked.map((r) => r.title)).toEqual(["TS", "NoVisa"]);

  // Rejected: every role back in its place.
  await s.asA.mutation(api.extract.review, { id: limit.id, status: "rejected" });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await titles(s.direction)).toEqual([["TS", []], ["NoVisa", []], ["Secret", []], ["Silent", []]]);
});

test("a firm location limit sets apart a role done somewhere they won't work, saying why; remote in their country, their place, a role that doesn't say, and a preference never are", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    const base = { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse" as const, remote: false, firstSeen: 0, lastSeen: 0, fitAt: 1 };
    const role = (title: string, score: number, extra: { remote?: boolean; location?: string; details?: { setup?: "onsite" | "hybrid"; locations?: string[] } }) =>
      ctx.db.insert("postings", { ...base, ...extra, externalId: title, url: `https://x/${title}`, title, fit: [{ directionId: s.direction, level: "strong", score, method: "model" }], details: { ...extra.details, at: 1 } });
    await role("SF", 90, { details: { setup: "onsite", locations: ["San Francisco, CA"] } });
    await role("RemoteUS", 85, { remote: true, location: "Remote, US" });
    await role("Denver", 80, { details: { setup: "hybrid", locations: ["Denver, CO"] } });
    await role("Silent", 70, { location: "San Francisco, CA" });
  });
  const titles = async (directionId?: Id<"items">) => (await pages((cursor) => s.asA.query(api.roles.list, { ...(directionId ? { directionId } : {}), filters: {}, paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.preferences]);
  const against = async (directionId?: Id<"items">) => (await pages((cursor) => s.asA.query(api.roles.against, { ...(directionId ? { directionId } : {}), paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.conflicts]);
  await refresh(s);
  const limit = (await s.asA.query(api.goals.items, {})).find((i) => i.kind === "limit" && i.data.kind === "location");
  if (limit?.kind !== "limit") throw new Error("no location limit");
  const renata = { value: "You work hybrid in Denver or remote anywhere in the US; you won’t relocate.", rule: { modes: ["hybrid", "remote"], countries: ["US"], places: [{ place: "Denver, CO", lat: 39.74, lng: -104.99 }] }, appliesTo: [], when: [] };

  await s.asA.mutation(api.goals.updateLimit, { id: limit.id, ...renata, firm: true });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const why = "On-site in San Francisco; you work hybrid from Denver or remote";
  for (const dir of [s.direction, undefined]) {
    expect(await titles(dir)).toEqual([["RemoteUS", []], ["Denver", []], ["Silent", []]]);
    expect(await against(dir)).toEqual([["SF", [why]]]);
    expect((await s.asA.query(api.roles.overview, dir ? { directionId: dir } : {})).against).toEqual({ count: 1, more: false });
  }
  const sf = (await s.postings()).find((p) => p.title === "SF")!;
  expect((await s.asA.query(api.roles.get, { id: sf._id })).fit.map((f) => f.decision.conflicts)).toEqual([[why]]);
  expect((await view(s, s.direction, 10, { hasUnknowns: true })).ranked.map((r) => r.title)).toEqual(["Silent"]);

  // A preference sets nothing apart but lowers priority without changing professional fit.
  await s.asA.mutation(api.goals.updateLimit, { id: limit.id, ...renata, firm: false });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await titles(s.direction)).toEqual([["RemoteUS", []], ["Denver", []], ["Silent", []], ["SF", [why]]]);
  expect(await against(s.direction)).toEqual([]);
});

test("a firm pay limit sets apart a role whose stated pay tops out below the floor, saying which limit; a role that doesn't say pay or its most, and a preference, never are", async () => {
  const s = await setup();
  const limitId = await s.t.run(async (ctx) => {
    const base = { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse" as const, remote: true, location: "Remote, US", firstSeen: 0, lastSeen: 0, fitAt: 1 };
    const role = (title: string, score: number, pay?: { min?: number; max?: number; currency: string; period: "year" | "hour" }) =>
      ctx.db.insert("postings", { ...base, externalId: title, url: `https://x/${title}`, title, fit: [{ directionId: s.direction, level: "strong", score, method: "model" }], details: { ...(pay ? { pay } : {}), at: 1 } });
    await role("Low", 90, { min: 90000, max: 120000, currency: "USD", period: "year" });
    await role("Range", 85, { min: 120000, max: 160000, currency: "USD", period: "year" });
    await role("Hourly", 80, { max: 50, currency: "USD", period: "hour" });
    await role("From", 75, { min: 120000, currency: "USD", period: "year" });
    await role("Silent", 70);
    return ctx.db.insert("items", { workspaceId: s.a.w, kind: "limit", status: "approved", data: { kind: "pay", label: "Pay", value: "At least $150k", rule: { min: 150000, currency: "USD", period: "year" } }, sources: [], at: 0 });
  });
  const titles = async () => (await pages((cursor) => s.asA.query(api.roles.list, { directionId: s.direction, filters: {}, paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.preferences]);
  const against = async () => (await pages((cursor) => s.asA.query(api.roles.against, { directionId: s.direction, paginationOpts: { cursor, numItems: 1 } }))).map((r) => [r.title, r.decision.conflicts]);
  const pay = { value: "At least $150k", rule: { min: 150000, currency: "USD", period: "year" }, appliesTo: [], when: [] };

  await s.asA.mutation(api.goals.updateLimit, { id: limitId, ...pay, firm: true });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await titles()).toEqual([["Range", []], ["From", []], ["Silent", []]]);
  expect(await against()).toEqual([
    ["Low", ["Pays at most $120,000 a year, below your $150,000 floor"]],
    ["Hourly", ["Pays at most $104,000 a year, below your $150,000 floor"]],
  ]);

  await s.asA.mutation(api.goals.updateLimit, { id: limitId, ...pay, firm: false });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await against()).toEqual([]);
  expect((await titles()).map(([t]) => t)).toEqual(["Range", "From", "Silent", "Low", "Hourly"]);
});

test("live decisions, preview, stored ranks and reports follow the viable direction and board facts without buying new assessments", async () => {
  const s = await setup({ design: true });
  const { w: workspaceId } = s.a;
  const { company: companyId } = s;
  const limit = (await s.asA.query(api.goals.items, {})).find((i) => i.kind === "limit")!;
  const ids = await s.t.run(async (ctx) => {
    await ctx.db.patch(companyId, { postingsIndexed: true });
    const add = (title: string, location: string, score: number, alsoDesign = false) => ctx.db.insert("postings", {
      workspaceId, companyId, provider: "greenhouse", externalId: title, title, url: `https://x/${title}`, remote: false, firstSeen: 1, fitAt: Date.now(), location,
      boardDetails: { setup: title === "Austin" ? "hybrid" : "onsite" },
      details: { at: 1, setup: "remote", locations: ["Austin, TX"] },
      fit: [{ directionId: s.direction, level: "strong", method: "model", score }, ...(alsoDesign ? [{ directionId: s.design, level: "some" as const, method: "model" as const, score: 60 }] : [])],
      sort: { directionIds: alsoDesign ? [s.direction, s.design] : [s.direction], against: [{ directionId: s.direction, directionAt: 1 }, { directionId: s.design, directionAt: 1 }], at: 1, method: "model" },
    });
    return [await add("SF", "San Francisco, CA", 85), await add("NY", "New York, NY", 85), await add("Austin", "Austin, TX", 78), await add("Both", "New York, NY", 92, true)];
  });
  const repair = async () => {
    await s.t.mutation(internal.roles.refreshAllRanks, {});
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  await repair();
  const paid = (await s.postings()).map((p) => p.fit);
  const fields = { id: limit.id, firm: true, appliesTo: ["Sales"], when: [], rule: { modes: ["remote", "hybrid"], places: [{ place: "Austin, TX" }] } };
  const draft = { ...fields, kind: "location" };
  const preview = await s.asA.query(api.goals.effects, { draft });
  expect(preview.draft).toMatchObject({ hidden: 2, fails: 2, unknown: 0 });
  const examples = await s.asA.query(api.goals.hiddenBy, { id: limit.id, draft });
  expect(new Set(examples.map((r) => r.postingId))).toEqual(new Set(ids.slice(0, 2)));
  await s.asA.mutation(api.goals.updateLimit, { ...fields, value: "Remote or Austin hybrid" });
  // The newly conflicting scores are gone immediately, even before the index refresh.
  expect((await s.asA.query(api.today.roles, {})).map((r) => r.id)).toEqual([ids[2]]);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const after = await s.asA.query(api.goals.effects, {});
  expect(after.limits[0]).toMatchObject({ examples: preview.draft!.examples, fails: 2 });
  expect(await s.asA.query(api.goals.hiddenBy, { id: limit.id })).toEqual(examples);
  expect((await view(s)).ranked.map((r) => [r.id, r.direction?.id, r.score])).toEqual([[ids[2], s.direction, 78], [ids[3], s.design, 60]]);
  const detail = await s.asA.query(api.roles.get, { id: ids[3] });
  expect(detail.fit.map((f) => [f.name, f.score, f.decision.conflicts.length])).toEqual([["Design", 60, 0], ["Sales", 92, 1]]);
  const company = await s.asA.query(api.roles.atCompany, { companyId, paginationOpts: { numItems: 10, cursor: null } });
  expect(company.page.find((r) => r.id === ids[3])).toMatchObject({ group: "fit", score: 60, directionId: s.design });
  const pursuit = await s.asA.mutation(api.pursuits.start, { postingId: ids[3] });
  expect((await s.t.run((ctx) => ctx.db.get(pursuit)))?.directionId).toBe(s.design);
  const report = async () => (await s.asA.query(api.reports.search, { period: "all" })).roles;
  expect(await report()).toMatchObject([{ against: 3, strong: 1 }, { some: 1, against: 0 }]);
  const snapshot = () => s.t.run(async (ctx) => ({ ranks: await ctx.db.query("roleRanks").collect(), counts: await ctx.db.query("tallies").collect(), usage: await ctx.db.query("usage").collect() }));
  const before = await snapshot();
  await repair();
  await repair();
  expect(await snapshot()).toEqual(before);
  expect(before.usage).toEqual([]);
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { name: "Field Sales" } });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await s.asA.query(api.roles.overview, { directionId: s.direction })).against.count).toBe(3);
  await s.asA.mutation(api.extract.review, { id: s.design, status: "rejected" });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await s.asA.query(api.roles.overview, {})).against.count).toBe(3);
  await s.t.mutation(internal.roles.saveJobs, { workspaceId, companyId, provider: "greenhouse", touched: [], at: 2, jobs: [
    { title: "SF", externalId: "SF", location: "Remote, US", remote: true, url: "https://x/SF" },
  ] });
  expect((await view(s)).ranked.map((r) => r.id)).toEqual([ids[0], ids[2]]);
  expect(await report()).toMatchObject([{ against: 2, strong: 2 }]);
  await s.asA.mutation(api.goals.setLimitOn, { id: limit.id, on: false });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await view(s)).count.count).toBe(4);
  expect((await s.postings()).map((p) => p.fit)).toEqual(paid);
});

test("the board's own details are kept from every read and sent to judging; the brief reads their stories first and approved roles, never facts", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: s.a.w, kind: "role", status: "approved", roleKey: "r1", data: { employer: "Globex", title: "Account Manager", start: "2020-01" }, sources: [], at: 0 });
    await ctx.db.insert("narratives", { workspaceId: s.a.w, kind: "career", title: "Globex", body: "At Globex I closed a $2M enterprise deal.", version: 1, updatedAt: 0 });
    await ctx.db.insert("narratives", { workspaceId: s.a.w, kind: "career", title: "Old", body: "Led a team of fifty.", version: 1, updatedAt: 0, rejectedAt: 0 });
    await ctx.db.insert("items", { workspaceId: s.a.w, kind: "fact", status: "approved", roleKey: "r1", data: { text: "Ran the support desk." }, sources: [], at: 0 });
  });
  const { judged, prompts } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  // The board lists its pay (in cents) and employment type.
  const inner = globalThis.fetch as (input: string | URL, init?: RequestInit) => Promise<Response>;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/boards/acme/jobs")
        return Response.json({
          jobs: [{ id: 1, title: "Account Executive", absolute_url: "https://boards.greenhouse.io/acme/jobs/1", location: { name: "New York, NY" }, pay_input_ranges: [{ min_cents: 12000000, max_cents: 14000000, currency_type: "USD", title: "US Salary Range" }], metadata: [{ name: "Employment Type", value: "Full-time" }] }],
        });
      return inner(input, init);
    }),
  );
  await s.pass("2026-09-20T09:00:00Z");
  const [p] = await s.postings();
  expect(p.boardDetails).toMatchObject({ pay: { min: 120000, max: 140000, currency: "USD", period: "year" }, employmentType: "full-time" });
  expect(judged.map((j) => j.board)).toEqual([p.boardDetails]);
  expect(prompts[0]).toContain("closed a $2M enterprise deal.");
  expect(prompts[0].indexOf("closed a $2M")).toBeLessThan(prompts[0].indexOf("Account Manager"));
  expect(prompts[0]).not.toContain("Ran the support desk.");
  expect(prompts[0]).not.toContain("Led a team of fifty.");
  // The board's pay wins over the AI's (the stub reads $150k–$190k); the rest the board doesn't state is the AI's.
  const [row] = (await view(s, s.direction)).ranked;
  expect(row.details).toMatchObject({ pay: { value: { min: 120000, max: 140000 }, source: "board" }, employmentType: { source: "board" }, seniority: { value: "individual", source: "ai" } });
  expect((await view(s, s.direction, 100, { minPay: { value: 145000, unknown: false } })).ranked).toEqual([]);
  // A range reaching the floor ($120k–$140k) passes a $135k minPay filter, matching how Pay limits evaluate ranges.
  expect((await view(s, s.direction, 100, { minPay: { value: 135000, unknown: false } })).ranked).toHaveLength(1);
});

test("rankAgain with no direction ranks every open role again for every approved direction, in one sort", async () => {
  const s = await setup({ design: true });
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.pass("2026-09-20T09:00:00Z");
  expect([sorted.length, judged.length]).toEqual([1, 1]);
  await s.t.run(async (ctx) => {
    const [p] = await ctx.db.query("postings").collect();
    await ctx.db.patch(p._id, { brief: undefined, details: undefined });
  });
  vi.setSystemTime(Date.parse("2026-09-21T09:00:00Z"));
  await s.asA.mutation(api.roles.rankAgain, {});
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sorted.slice(1)).toEqual([{ title: "Account Executive", directions: ["Sales", "Design"] }]);
  expect(judged.slice(1).map((j) => [...j.directionIds].sort())).toEqual([[s.direction, s.design].sort()]);
  const [p] = await s.postings();
  expect([p.rerank, p.brief?.job, p.fit?.map((f) => f.score)]).toEqual([undefined, "Sells to large companies.", [90, 90]]);
});

// Judging calls answered by `answer` (by call number, with the titles sent) instead of the stub's model; everything
// else as stubWorld.
function judgeAnswers(answer: (n: number, titles: string[]) => Response | null) {
  const inner = globalThis.fetch as (input: string | URL, init?: RequestInit) => Promise<Response>;
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const user = new URL(String(input)).hostname === "openrouter.ai" ? (JSON.parse(String(init!.body)).messages[1].content as string) : "";
      const listed: unknown = user ? JSON.parse(user.split("Postings:\n")[1]) : null;
      return (Array.isArray(listed) && answer(++n, (listed as { title: string }[]).map((x) => x.title))) || inner(input, init);
    }),
  );
}

test("judging OpenRouter turns away as busy is tried again", async () => {
  const s = await setup();
  const { judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  judgeAnswers((n) => (n <= 2 ? Response.json({ error: { message: "Rate limited." } }, { status: 429, headers: { "retry-after": "3" } }) : null));
  await s.pass("2026-09-20T09:00:00Z");
  expect(judged).toHaveLength(1);
  expect((await s.postings())[0].fit).toEqual([expect.objectContaining({ level: "strong" })]);
});

test("roles failing together are tried alone: only the one whose own input keeps failing is set aside, with why", async () => {
  const s = await setup();
  const { judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Garbled", location: "New York, NY" }] });
  // Any judging call that includes the garbled role gets a reply that can't be read.
  judgeAnswers((_, titles) => (titles.includes("Garbled") ? Response.json({ choices: [{ message: { content: "I can't." } }], usage: { cost: 0 } }) : null));
  await s.pass("2026-09-20T09:00:00Z");
  const rows = await s.postings();
  expect(rows.find((p) => p.title === "Account Executive")!.fit).toEqual([expect.objectContaining({ level: "strong" })]);
  expect(rows.find((p) => p.title === "Garbled")).toMatchObject({ failed: { count: 3, error: "The model's reply wasn't readable. Try again." } });
  expect(rows.find((p) => p.title === "Garbled")!.queue).toBeUndefined();
  expect(judged.length).toBeGreaterThan(0);
  const job = await s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").first())!);
  expect(job).toMatchObject({ status: "done", result: { setAside: 1, judged: 1 } });
});

test("a failure that isn't about any role sets none aside; when it keeps happening the pass stops and fails with it", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Sales Engineer", location: "New York, NY" }] });
  judgeAnswers(() => Response.json({ error: { message: "No such model." } }, { status: 400 }));
  await s.pass("2026-09-20T09:00:00Z");
  expect((await s.postings()).map((p) => [p.failed, p.fitAt, p.queue])).toEqual([[undefined, undefined, "judge"], [undefined, undefined, "judge"]]);
  const job = await s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").first())!);
  expect(job.status).toBe("failed");
  expect(job.error).toMatch(/^Roles stopped after \d+ failures: No such model\.$/);

  // The operator clears what was recorded; the next pass judges both.
  await s.t.mutation(internal.admin.clearRoleFailures, { workspaceId: s.a.w });
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }, { id: 2, title: "Sales Engineer", location: "New York, NY" }] });
  await s.pass("2026-09-21T09:00:00Z");
  expect((await s.postings()).every((p) => p.fitAt && !p.failed)).toBe(true);
});

test("a write that keeps losing to other workers' writes at once frees its roles without counting as a failure, however often it happens", async () => {
  const s = await setup();
  const { judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  // More times than a pass takes failures that aren't about any role before it stops (MAX_PROBLEMS), judging fails
  // with what Convex says of a write that lost on every one of its retries.
  const conflict = 'Documents read from or written to the "aiSpend" table changed while this mutation was being run and on every subsequent retry.';
  judgeAnswers((n) => {
    if (n <= 25) throw new Error(conflict);
    return null;
  });
  await s.pass("2026-09-20T09:00:00Z");
  expect(await lastPass(s)).toMatchObject({ status: "done", result: { judged: 1 } });
  expect(judged).toHaveLength(1);
  const [role] = await s.postings();
  expect([role.failed, role.fitAt, role.queue]).toEqual([undefined, expect.any(Number), undefined]);
  expect(await s.t.run(async (ctx) => (await ctx.db.query("discovery").collect()).some((d) => d.rolesProblems))).toBe(false);
});

test("the operator can clear roles set aside, and the next pass takes them up again", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.pass("2026-09-20T09:00:00Z");
  const p = (await s.postings())[0];
  await s.t.run((ctx) => ctx.db.patch(p._id, { fit: undefined, fitAt: undefined, sort: undefined, failed: { count: 3, at: Date.now(), error: "x" }, queue: undefined }));
  await s.t.mutation(internal.admin.clearRoleFailures, { workspaceId: s.a.w });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await s.postings())[0].failed).toBeUndefined();
  await s.pass("2026-09-21T09:00:00Z");
  expect((await s.postings())[0].fitAt).toBeDefined();
});

test("with the AI budget used up, a pass pauses and keeps its roles queued", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.t.run(async (ctx) => {
    const b = (await ctx.db.query("budgets").collect()).find((x) => x.workspaceId === s.a.w)!;
    await ctx.db.patch(b._id, { aiMonthlyUsd: 0.001 });
    await ctx.db.insert("usage", { workspaceId: s.a.w, service: "openrouter", purpose: "role fit", costUsd: 0.002, ok: true, state: "settled", at: Date.now() });
  });
  await s.pass("2026-09-20T09:00:00Z");
  const job = await s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").first())!);
  expect(job).toMatchObject({ status: "paused", pausedFor: "openrouter" });
  expect(await s.postings()).toEqual([expect.objectContaining({ queue: "sort", descriptionAt: expect.any(Number) })]);
  expect((await s.postings())[0].failed).toBeUndefined();
});

// Sets A's monthly AI budget, with what was already spent this month.
async function budget(s: Awaited<ReturnType<typeof setup>>, usd: number, spent = 0) {
  await s.t.run(async (ctx) => {
    const b = (await ctx.db.query("budgets").collect()).find((x) => x.workspaceId === s.a.w)!;
    await ctx.db.patch(b._id, { aiMonthlyUsd: usd });
    if (spent) await ctx.db.insert("usage", { workspaceId: s.a.w, service: "openrouter", purpose: "earlier", costUsd: spent, ok: true, state: "settled", at: Date.now() });
  });
}
const lastPass = (s: Awaited<ReturnType<typeof setup>>) => s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").collect()).find((j) => j.kind === "roles")!);
const TOO_LITTLE = "This call could cost more than what's left of this month's AI budget.";

test("with the AI budget nearly used, a pass whose next call can't fit pauses with why, and picks up when the budget is raised", async () => {
  const s = await setup();
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  // Less than a cent left, below the sort reservation.
  await budget(s, 5, 4.999);
  await s.pass("2026-09-20T09:00:00Z");
  expect(await lastPass(s)).toMatchObject({ status: "paused", pausedFor: "openrouter", error: TOO_LITTLE });
  expect(sorted).toEqual([]);
  expect(await s.postings()).toEqual([expect.objectContaining({ queue: "sort", descriptionAt: expect.any(Number) })]);
  const shown = (await s.asA.query(api.activity.list, {})).find((r) => r.kind === "roles" && r.state === "running");
  expect(shown?.detail).toBe(`Paused until your AI budget allows. ${TOO_LITTLE}`);

  await s.asA.mutation(api.budgets.set, { aiMonthlyUsd: 10, apolloMonthlyCredits: 0, apolloMode: "paused" });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await lastPass(s)).toMatchObject({ status: "done" });
  expect(sorted.map((x) => x.title)).toEqual(["Account Executive"]);
  expect(judged).toHaveLength(1);
  const [role] = await s.postings();
  expect(role.fitAt).toEqual(expect.any(Number));
  expect(role.queue).toBeUndefined();
});

// An AI call already running, holding about $0.08 of the budget until it's answered; settle answers it at what it cost.
async function callRunning(s: Awaited<ReturnType<typeof setup>>) {
  const world = globalThis.fetch as (input: string | URL, init?: RequestInit) => Promise<Response>;
  let answer: ((cost: number) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL, init?: RequestInit) =>
      String(init?.body).includes("already running")
        ? new Promise<Response>((resolve) => (answer = (cost) => resolve(Response.json({ choices: [{ message: { content: "ok" } }], usage: { cost } }))))
        : world(input, init),
    ),
  );
  const running = s.t.action((ctx) => chat(ctx, { workspaceId: s.a.w, purpose: "running", model: "test/model", messages: [{ role: "user", content: "already running" }] }));
  await vi.waitFor(() => expect(answer).toBeDefined());
  return async (cost: number) => {
    answer!(cost);
    await running;
  };
}

// A pass started while the budget can't fit its sort call beside what a running call holds: its description is read,
// and for minutes its sort is refused and tried again, the pass still running, its role queued, nothing recorded.
async function waitsOnRunning(s: Awaited<ReturnType<typeof setup>>, sorted: unknown[]) {
  await s.asA.mutation(api.roles.start, {});
  // Waited for in small steps: reading the OpenRouter key isn't on the fake clock.
  await vi.waitFor(async () => expect((await s.postings())[0]?.descriptionAt).toBeDefined(), { interval: 20, timeout: 4000 });
  for (let i = 0; i < 36; i++) await vi.advanceTimersByTimeAsync(5_000);
  expect(await lastPass(s)).toMatchObject({ status: "running" });
  expect(await s.postings()).toEqual([expect.objectContaining({ queue: "sort" })]);
  expect(sorted).toEqual([]);
  expect(await s.t.run(async (ctx) => (await ctx.db.query("discovery").collect()).some((d) => d.rolesBudget))).toBe(false);
}

test("a pass the budget refuses for what running calls hold waits for them to settle, then carries on and finishes", async () => {
  const s = await setup();
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  // The running call holds about $0.08. Once settled at $0.01 there is room to sort and judge.
  await budget(s, 0.11);
  const settle = await callRunning(s);
  await waitsOnRunning(s, sorted);

  await settle(0.01);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await lastPass(s)).toMatchObject({ status: "done" });
  expect(sorted.length).toBeGreaterThan(0);
  expect(judged).toHaveLength(1);
  expect((await s.postings())[0].fitAt).toEqual(expect.any(Number));
});

test("a pass the budget refuses for what running calls hold waits for them to settle, then pauses with why when what's left is too little", async () => {
  const s = await setup();
  const { sorted } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  // The running call fits alone, but after settlement only a cent remains.
  await budget(s, 0.085);
  const settle = await callRunning(s);
  await waitsOnRunning(s, sorted);

  await settle(0.075);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await lastPass(s)).toMatchObject({ status: "paused", pausedFor: "openrouter", error: TOO_LITTLE });
  expect(sorted).toEqual([]);
  expect(await s.postings()).toEqual([expect.objectContaining({ queue: "sort" })]);
});

test("all single retries of an unfinished sort failing is one pass problem, not input errors on those roles", async () => {
  const s = await setup();
  await queued(s, Array.from({ length: 19 }, (_, i) => ({ title: `r${i}`, queue: "sort" as const })));
  const { sorted } = stubWorld({ jobs: [] });
  const world = globalThis.fetch;
  const since = Date.now();
  let inFlight = 0;
  let peak = 0;
  const retried: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const prompt = JSON.parse(String(init!.body)).messages[1].content as string;
    const rows = Object.values(JSON.parse(prompt.split("Postings:\n")[1])) as { title: string }[];
    if (rows.length === 10) return world(input, init);
    if (rows.length === 1) {
      retried.push(rows[0].title);
      peak = Math.max(peak, ++inFlight);
      const gate = Promise.withResolvers<void>();
      setTimeout(gate.resolve, 20);
      await gate.promise;
      inFlight--;
      if (retried.length === 9 && !inFlight) await s.t.mutation(internal.roles.halt, { workspaceId: s.a.w });
    }
    return Response.json({ error: { message: "Request too large." } }, { status: 413 });
  });
  const worked = s.t.action(internal.roles.work, { workspaceId: s.a.w, since, worker: "w0", until: since + 60_000 });
  await vi.waitFor(() => expect(retried).toHaveLength(9), { interval: 10, timeout: 4000 });
  await vi.advanceTimersByTimeAsync(20);
  expect(await worked).toBe(10);
  expect(peak).toBeLessThanOrEqual(2);
  const rows = await s.postings();
  expect(rows.filter((r) => !!r.sort).map((p) => p.title).sort()).toEqual(sorted.map((r) => r.title).sort());
  const left = rows.filter((r) => !r.sort);
  expect(retried.sort()).toEqual(left.map((p) => p.title).sort());
  expect(left.every((r) => !r.failed && !r.claimedBy && r.queue === "sort")).toBe(true);
  expect((await s.t.query(internal.roles.progress, { workspaceId: s.a.w, since })).problems).toEqual({ count: 1, error: "Request too large." });
});

for (const reason of ["cancellation", "the worker deadline"] as const) {
  test(`${reason} during single retries releases the whole unfinished claim without further retries or failures`, async () => {
    const s = await setup();
    const workspaceId = s.a.w;
    const since = Date.now();
    await queued(s, Array.from({ length: 8 }, (_, i) => ({ title: `r${i}`, queue: "sort" as const })));
    const jobId = await s.t.run((ctx) => ctx.db.insert("jobs", { workspaceId, kind: "roles", args: { since }, status: "running" }));
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      if (++calls === 2) {
        if (reason === "cancellation") await s.asA.mutation(api.jobs.cancel, { jobId });
        else vi.setSystemTime(since + 1000);
      }
      return Response.json({ error: { message: "Request too large." } }, { status: 413 });
    });
    expect(await s.t.action(internal.roles.work, { workspaceId, since, worker: `${jobId}:0`, jobId, until: since + 1000 })).toBe(0);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(calls).toBeLessThanOrEqual(3);
    expect((await s.postings()).every((r) => r.queue === "sort" && !r.failed && !r.claimedBy)).toBe(true);
    expect((await s.t.query(internal.roles.progress, { workspaceId, since })).problems).toBeNull();
  });
}

// A worker's sort claim of 40 roles is four calls at once. Each holds about $0.04 of $0.15, so the budget refuses the
// fourth for what the other three hold while they run.
test("a sort claim whose last call the budget refuses saves the roles of the calls that came back and lets go only the rest: nothing paid for is lost", async () => {
  const s = await setup();
  const all = await queued(s, Array.from({ length: 40 }, (_, i) => ({ title: `r${i}`, queue: "sort" as const })));
  const { sorted } = stubWorld({ jobs: [] });
  await budget(s, 0.15);
  // Each call is answered only once three are out, so all four have asked the budget before any settles.
  const world = globalThis.fetch;
  const out: (() => void)[] = [];
  vi.stubGlobal("fetch", vi.fn((input: string | URL, init?: RequestInit) => new Promise<Response>((resolve) => out.push(() => resolve(world(input, init))))));
  const worked = s.t.action(internal.roles.work, { workspaceId: s.a.w, since: Date.now(), worker: "w0", until: Date.now() + 1000 });
  await vi.waitFor(() => expect(out).toHaveLength(3), { interval: 20, timeout: 4000 });
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(5);
  expect(out).toHaveLength(3);
  for (const answer of out) answer();
  // The worker waits on the calls it was refused for, then its time is up.
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(5_000);
  expect(await worked).toBe(30);

  const rows = await s.postings();
  const saved = rows.filter((p) => p.sort);
  // Every role a call came back for is saved, and on to judging; only the other ten are back in the queue, free to be
  // claimed, without counting as failed.
  expect(saved).toHaveLength(30);
  expect(saved.map((p) => p.title).sort()).toEqual(sorted.map((x) => x.title).sort());
  expect(saved.every((p) => p.queue === "judge" && p.claimedBy === undefined)).toBe(true);
  const left = rows.filter((p) => !p.sort);
  expect(left).toHaveLength(10);
  expect(left.every((p) => p.queue === "sort" && p.claimedBy === undefined && p.claimedAt === undefined && p.failed === undefined)).toBe(true);
  expect(rows.map((p) => p._id).sort()).toEqual([...all].sort());
  const usage = (await s.t.run((ctx) => ctx.db.query("usage").collect())).filter((u) => u.purpose === "role sort");
  expect(usage).toHaveLength(3);
  expect(usage.every((u) => u.state === "settled")).toBe(true);
  // A refusal waiting on running calls changes isn't recorded for the pass.
  expect(await s.t.run(async (ctx) => (await ctx.db.query("discovery").collect()).some((d) => d.rolesBudget))).toBe(false);
});

test("a pass the budget refuses for what a call that isn't running holds pauses, and finishes once the daily check settles that call", async () => {
  const s = await setup();
  // A call answered without saying what it cost holds about $0.08 of $0.12 until the daily check looks it up.
  await budget(s, 0.12);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "gen-1", choices: [{ message: { content: "ok" } }] })));
  await s.t.action((ctx) => chat(ctx, { workspaceId: s.a.w, purpose: "earlier", model: "test/model", messages: [{ role: "user", content: "hi" }] }));
  const [unsure] = await s.t.run((ctx) => ctx.db.query("usage").collect());
  expect(unsure.state).toBe("indeterminate");
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.pass("2026-09-20T09:00:00Z");
  expect(await lastPass(s)).toMatchObject({ status: "paused", pausedFor: "openrouter", error: HELD_BY_UNSETTLED });
  expect(sorted).toEqual([]);

  await s.t.mutation(internal.metering.resolve, { usageId: unsure._id, addUsd: 0.01, unresolved: false });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await lastPass(s)).toMatchObject({ status: "done" });
  expect(judged).toHaveLength(1);
});

test("ranking again while a pass is paused for the budget takes that pass up rather than starting a second beside it", async () => {
  const s = await setup();
  const { judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await budget(s, 5, 4.95);
  await s.pass("2026-09-20T09:00:00Z");
  const paused = await lastPass(s);
  expect(paused).toMatchObject({ status: "paused", error: TOO_LITTLE });

  // The budget allows again (a new month, say) but nothing resumed the pass yet; they rank again.
  await budget(s, 10);
  await s.asA.mutation(api.roles.rankAgain, { directionId: s.direction });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const passes = await s.t.run(async (ctx) => (await ctx.db.query("jobs").collect()).filter((j) => j.kind === "roles"));
  expect(new Set(passes.map((j) => j.args.since))).toEqual(new Set([paused.args.since]));
  expect(await lastPass(s)).toMatchObject({ status: "done" });
  expect(judged).toHaveLength(1);

  // With nothing paused or running, ranking again starts a pass of its own.
  await s.asA.mutation(api.roles.rankAgain, { directionId: s.direction });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await lastPass(s)).args.since).not.toBe(paused.args.since);
});

test("a pass for some companies reads, describes, sorts and judges only their roles; the next full pass picks up the rest", async () => {
  const s = await setup();
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  const waiting = await s.t.run(async (ctx) => {
    const beta = await ctx.db.insert("companies", {
      workspaceId: s.a.w, name: "Beta", domain: "beta.com", found: [{ via: "hand", at: 0 }], rating: { value: "excited", at: 0 },
      details: { board: { provider: "greenhouse", slug: "beta", url: "https://boards.greenhouse.io/beta" }, sources: [], at: 0 }, at: 0,
    });
    // A Beta role waiting for its description, and one waiting to be sorted.
    const base = { workspaceId: s.a.w, companyId: beta, provider: "greenhouse" as const, location: "Remote, US", remote: true, firstSeen: 0, lastSeen: 0 };
    return [
      await ctx.db.insert("postings", { ...base, externalId: "7", url: "https://x/7", title: "Sales Lead" }),
      await ctx.db.insert("postings", { ...base, externalId: "8", url: "https://x/8", title: "Sales Director", descriptionAt: 1, hasDescription: false, queue: "sort" as const }),
    ];
  });
  const boardsRead = () => vi.mocked(fetch).mock.calls.map(([u]) => new URL(String(u)).pathname).filter((p) => p.startsWith("/v1/boards/"));

  await s.t.mutation(internal.admin.startJob, { workspaceId: s.a.w, kind: "roles", args: { since: Date.now(), only: [s.company] } });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(boardsRead().every((p) => p.startsWith("/v1/boards/acme/"))).toBe(true);
  const job = await s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").first())!);
  expect(job).toMatchObject({ status: "done", args: { only: [s.company] }, result: { sorted: 1, judged: 1 } });
  expect(sorted.map((x) => x.title)).toEqual(["Account Executive"]);
  expect(judged).toHaveLength(1);
  let rows = await s.t.run((ctx) => Promise.all(waiting.map((id) => ctx.db.get(id))));
  expect(rows.map((p) => [p!.descriptionAt, p!.sort, p!.queue])).toEqual([[undefined, undefined, undefined], [1, undefined, undefined]]);

  await s.pass("2026-09-21T09:00:00Z");
  expect(boardsRead().some((p) => p.startsWith("/v1/boards/beta/"))).toBe(true);
  rows = await s.t.run((ctx) => Promise.all(waiting.map((id) => ctx.db.get(id))));
  expect(rows.every((p) => p!.sort && p!.fitAt)).toBe(true);
});

test("a company asked to be checked again while a pass ranks its roles is read again before the pass is done", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  const world = globalThis.fetch;
  let reads = 0;
  let askedAt = 0;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/boards/acme/jobs") reads++;
    // The boards are read and the role is being ranked: they ask for Acme to be checked again.
    if (url.hostname === "openrouter.ai" && !askedAt) {
      askedAt = Date.now();
      await s.asA.mutation(api.roles.checkCompany, { companyId: s.company });
    }
    return world(input, init);
  });
  await s.pass("2026-09-20T09:00:00Z");
  expect(askedAt).toBeGreaterThan(0);
  expect(reads).toBe(2);
  const c = await s.t.run((ctx) => ctx.db.get(s.company));
  expect(c!.roles!.at).toBeGreaterThanOrEqual(askedAt);
  expect((await s.asA.query(api.roles.overview, {})).coverage.find((x) => x.id === s.company)?.checking).toBe(false);
  const jobs = await s.t.run((ctx) => ctx.db.query("jobs").collect());
  expect(jobs.every((j) => j.status === "done")).toBe(true);
});

test("the daily check starts a pass for a workspace whose only watched companies are Maybe", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.t.run((ctx) => ctx.db.patch(s.company, { rating: { value: "maybe", at: 0 } }));
  await s.t.mutation(internal.roles.startAll, {});
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await s.postings()).map((p) => p.title)).toEqual(["Account Executive"]);
});

test("the daily check reaches every workspace however many there are, a page at a time: a pass where a company is watched", async () => {
  const t = convexTest(schema, modules);
  vi.stubGlobal("fetch", vi.fn());
  const watching = await t.run(async (ctx) => {
    const out = [];
    // More workspaces than a page holds; every third watches a company (with no board, so a pass reads nothing).
    for (let i = 0; i < 300; i++) {
      const workspaceId = await ctx.db.insert("workspaces", { name: `W${i}` });
      const rating = i % 3 === 0 ? { value: "excited" as const, at: 0 } : undefined;
      await ctx.db.insert("companies", { workspaceId, name: "Example Co", found: [], at: 0, ...(rating ? { rating } : {}) });
      if (rating) out.push(workspaceId);
    }
    return out;
  });
  await t.mutation(internal.roles.startAll, {});
  const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(scheduled.filter((f) => f.scheduledTime <= Date.now()).length).toBeLessThanOrEqual(20);
  expect(scheduled.some((f) => f.scheduledTime >= Date.now() + 1000)).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const jobs = await t.run((ctx) => ctx.db.query("jobs").collect());
  expect(jobs.map((j) => j.workspaceId).sort()).toEqual([...watching].sort());
  expect(jobs.every((j) => j.kind === "roles" && j.status === "done")).toBe(true);
});

test("a company with 2,500 roles is cleaned, sorted and listed a page at a time, within what one function may read", async () => {
  // One function may read 2.5 MB here, less than the company's descriptions.
  const s = await setup({ bytesRead: 2_500_000 });
  const { sorted, judged } = stubWorld({ jobs: [] }, (title, names) => (title === "Role 7" ? names : []));
  const pitch = ["About Big: we build rockets that carry satellites to orbit, and we are growing fast every year.", "Benefits", "- Medical, dental and vision for you and your family.", "- Unlimited paid time off.", "Big is an equal opportunity employer. All qualified applicants will receive consideration."];
  const own = (i: number) => Array.from({ length: 12 }, (_, k) => `- Role ${i}, duty ${k}: work on part ${i * 100 + k} of the launch system with the team every day.`);
  const big = await s.t.run((ctx) =>
    ctx.db.insert("companies", { workspaceId: s.a.w, name: "Big", domain: "big.com", found: [{ via: "hand", at: 0 }], rating: { value: "excited", at: 0 }, details: { sources: [], at: 0 }, at: 0 }),
  );
  for (let start = 0; start < 2500; start += 250)
    await s.t.run(async (ctx) => {
      for (let i = start; i < start + 250; i++) {
        const id = await ctx.db.insert("postings", {
          workspaceId: s.a.w, companyId: big, provider: "greenhouse", externalId: String(i), url: `https://x/${i}`, title: `Role ${i}`, location: "Remote, US", remote: true, firstSeen: 0, lastSeen: 0, descriptionAt: 1, hasDescription: true,
        });
        await ctx.db.insert("postingTexts", { workspaceId: s.a.w, postingId: id, text: [...pitch.slice(0, 1), ...own(i), ...pitch.slice(1)].join("\n") });
      }
    });
  // Reading every description at once is more than one function may read.
  await expect(s.t.run((ctx) => ctx.db.query("postingTexts").collect())).rejects.toThrow("Read too much data");

  await s.pass("2026-09-20T09:00:00Z");
  const job = await s.t.run(async (ctx) => (await ctx.db.query("jobs").order("desc").first())!);
  expect(job).toMatchObject({ status: "done", result: { sorted: 2500, sortedOut: 2499, judged: 1 } });
  expect(job.result.setAside).toBeUndefined();
  expect(sorted).toHaveLength(2500);
  expect(judged.map((j) => j.description)).toEqual([own(7).join("\n")]);
  // Every description was cleaned once, and the raw text kept.
  const sample = await s.t.run(async (ctx) => (await ctx.db.query("postingTexts").take(50)).map((x) => [x.text.includes(pitch[0]), x.clean?.includes(pitch[0])]));
  expect(sample.every(([raw, clean]) => raw && clean === false)).toBe(true);
  expect((await s.t.run((ctx) => ctx.db.get(big)))?.textsCleaning).toBeUndefined();

  // Listed a page at a time, each within the same limit.
  const sales = await view(s, s.direction);
  expect([sales.ranked.map((r) => r.title), sales.sortedOut.length, sales.count, sales.sortedOutCount]).toEqual([["Role 7"], 2499, { count: 1, more: false }, { count: 2000, more: true }]);
  // What this checks is the read limit, not speed: 2,500 roles through every step takes about 40s locally and over 60s
  // on CI's runners.
}, 180_000);

test("another workspace can't see, rate or check a workspace's roles", async () => {
  const s = await setup();
  const id: Id<"postings"> = await s.t.run((ctx) =>
    ctx.db.insert("postings", {
      workspaceId: s.a.w, companyId: s.company, provider: "greenhouse", externalId: "1", url: "https://x/1", title: "AE", location: "Remote, US", remote: true, firstSeen: 0, lastSeen: 0,
      fit: [{ directionId: s.direction, level: "strong", score: 80, method: "model" }], fitAt: 1,
    }),
  );
  await refresh(s);
  expect((await view(s)).ranked.map((r) => r.id)).toEqual([id]);
  await expect(s.asB.mutation(api.roles.rate, { id, value: "interested" })).rejects.toThrow("Not found");
  await expect(s.asB.query(api.roles.get, { id })).rejects.toThrow("Not found");
  await expect(s.asB.query(api.roles.list, { directionId: s.direction, filters: {}, paginationOpts: { cursor: null, numItems: 10 } })).rejects.toThrow("Not found");
  await expect(s.asB.query(api.roles.count, { directionId: s.direction, filters: {} })).rejects.toThrow("Not found");
  await expect(s.asB.query(api.roles.sortedOut, { directionId: s.direction, paginationOpts: { cursor: null, numItems: 10 } })).rejects.toThrow("Not found");
  await expect(s.asB.query(api.roles.overview, { directionId: s.direction })).rejects.toThrow("Not found");
  await expect(s.asB.mutation(api.roles.checkCompany, { companyId: s.company })).rejects.toThrow("Not found");
  await expect(s.asB.mutation(api.roles.rankAgain, { directionId: s.direction })).rejects.toThrow("Not found");
  // All directions: none of A's roles.
  expect((await s.asB.query(api.roles.list, { filters: {}, paginationOpts: { cursor: null, numItems: 10 } })).page).toEqual([]);
  expect(await s.asB.query(api.roles.count, { filters: {} })).toEqual({ count: 0, more: false });
  expect(await s.asB.query(api.roles.overview, {})).toMatchObject({ directions: [], ranked: false, companies: [], coverage: [] });
  expect((await s.t.run((ctx) => ctx.db.get(id)))?.rating).toBeUndefined();
});

// Judging replies from stubWorld's model, each posting's reshaped by `reshape`; `systems` records each judging call's
// system prompt.
type Judged = { id: string; fit: { level: string; score: number }[] };
function reshapeJudging(reshape: (posting: Judged) => object) {
  const inner = globalThis.fetch as (input: string | URL, init?: RequestInit) => Promise<Response>;
  const systems: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const res = await inner(input, init);
      if (new URL(String(input)).hostname !== "openrouter.ai") return res;
      const out: { postings?: Judged[] } = JSON.parse((await res.json()).choices[0].message.content);
      if (out.postings) {
        systems.push(JSON.parse(String(init!.body)).messages[0].content);
        out.postings = out.postings.map((p) => ({ ...p, ...reshape(p) }));
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { cost: 0.001 } });
    }),
  );
  return systems;
}

// Approved roles: 2016 to 2020, one overlapping it into May 2021, a career break, then one from February 2022 to now
// (September 2026): 121 months of work.
async function career(s: Awaited<ReturnType<typeof setup>>) {
  await s.t.run(async (ctx) => {
    const role = (roleKey: string, data: Record<string, unknown>) => ctx.db.insert("items", { workspaceId: s.a.w, kind: "role", status: "approved", roleKey, data, sources: [], at: 0 });
    await role("r1", { employer: "Globex", title: "Account Manager", start: "2016-01", end: "2020-12" });
    await role("r2", { employer: "Initech", title: "Advisor", start: "2019-06", end: "2021-05" });
    await role("r3", { title: "Career break", break: true, start: "2021-06", end: "2022-01" });
    await role("r4", { employer: "Hooli", title: "Account Director", start: "2022-02" });
  });
}

test("counting the stretch is on unless turned off: judging sends their years of work and saves each verdict with its rubric and the role's stretch, shown on the role's page", async () => {
  const s = await setup();
  await career(s);
  const { prompts } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  const systems = reshapeJudging((p) => ({ fit: p.fit.map((f) => ({ ...f, score: 70 })), stretch: [" asks for 15+ years of enterprise sales ", 7, "", "director level"] }));
  expect((await s.asA.query(api.roles.overview, {})).stretch).toBe(true);
  await s.pass("2026-09-20T09:00:00Z");
  expect(systems[0]).toContain('"stretch"');
  expect(prompts[0]).toContain("Their years of work, from their approved roles' dates: 10.1");
  const [p] = await s.postings();
  const stretch = ["asks for 15+ years of enterprise sales", "director level"];
  // A stretch may take a strong role below its band; the level stays.
  expect(p.fit).toEqual([expect.objectContaining({ level: "strong", score: 70, rubric: "v2", stretch })]);
  expect((await s.asA.query(api.roles.get, { id: p._id })).fit).toEqual([expect.objectContaining({ level: "strong", score: 70, stretch })]);
});

test("with counting the stretch off, judging uses rubric v1: no stretch asked for or kept, and no years sent", async () => {
  const s = await setup();
  await career(s);
  const { prompts } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  const systems = reshapeJudging(() => ({ stretch: ["director level"] }));
  await s.asA.mutation(api.roles.setStretch, { on: false });
  expect((await s.asA.query(api.roles.overview, {})).stretch).toBe(false);
  await s.pass("2026-09-20T09:00:00Z");
  expect(systems[0]).toContain("gaps in their background are handled when tailoring, so they never lower a level or a score");
  expect(systems[0]).not.toContain('"stretch"');
  expect(prompts[0]).not.toContain("years of work");
  const [p] = await s.postings();
  expect(p.fit).toEqual([expect.objectContaining({ level: "strong", score: 90, rubric: "v1" })]);
  expect(p.fit![0].stretch).toBeUndefined();
});

test("a legacy rubric pages near-limit rows in order and keeps whole-run figures across rated pages", async () => {
  const s = await setup({ bytesRead: 4 * 1024 * 1024 });
  const [postingId] = await queued(s, [{ title: "Field CTO", sorted: true }]);
  const row = { postingId, directionId: s.direction, oldLevel: "some" as const, oldScore: 50, newLevel: "strong" as const, newScore: 70, stretch: [] };
  const workspaceId = s.a.w;
  const runId = await s.t.run(async (ctx) => {
    await ctx.db.patch(postingId, { rating: { value: "interested", at: 0 } });
    return ctx.db.insert("rubricRuns", { workspaceId, rubric: "v2", at: 1, sample: 30, status: "running",
      rows: Array.from({ length: 120 }, (_, i) => ({ ...row, oldReason: `${i}`, newReason: "é".repeat(4000) })) });
  });
  const batch = { runId, batch: postingId, rows: [{ ...row, oldReason: "120", newScore: 10 }], failed: 0, costUsd: 1 };
  await s.t.mutation(internal.roles.saveRubricRun, batch);
  await s.t.mutation(internal.roles.saveRubricRun, batch);
  await s.t.mutation(internal.roles.saveRubricRun, { runId, rows: [], failed: 0, costUsd: 0, status: "done" });
  const first = await s.t.action(internal.roles.rubricRun, { workspaceId, runId });
  expect(first).toMatchObject({ roles: 1, costUsd: 1, all: { rows: 121, up: 120, down: 1 }, interested: { rows: 121 }, nextRated: 100, drops: [{ oldReason: "120" }] });
  const next = await s.t.action(internal.roles.rubricRun, { workspaceId, runId, ratedFrom: first.nextRated! });
  expect(next.nextRated).toBeNull();
  expect([...first.rated, ...next.rated].map((r) => r.oldReason)).toEqual(Array.from({ length: 121 }, (_, i) => String(i)));
  await expect(s.t.query(internal.roles.rubricPage, { workspaceId: s.b.w, runId, start: 0 })).rejects.toThrow("Not found");
});

test("a rubric write conflict keeps the paid comparison and retries only the save", async () => {
  const s = await setup();
  const [id] = await queued(s, [{ title: "Field CTO", sorted: true }]);
  await s.t.run((ctx) => ctx.db.patch(id, {
    rating: { value: "no", at: 1 }, fitAt: 1,
    fit: [{ directionId: s.direction, level: "some", score: 60, reason: "Earlier", directionAt: 0, method: "model" }],
  }));
  const { judged } = stubWorld({ jobs: [] });
  // convex-test serializes writes; inject the same conflict Convex reports when its own retries are exhausted.
  const write = vi.spyOn(saveRubricRun as typeof saveRubricRun & { _handler: () => Promise<void> }, "_handler");
  try {
    write.mockRejectedValueOnce(new Error('Documents in "rubricRuns" changed while this mutation was being run.'));
    const comparison = s.t.action(internal.roles.compareRubric, { workspaceId: s.a.w, rubric: "v2" });
    await vi.waitFor(() => expect(write).toHaveBeenCalled(), { timeout: 4000 });
    await vi.runAllTimersAsync();
    const runId = await comparison;
    const run = await s.t.action(internal.roles.rubricRun, { workspaceId: s.a.w, runId });
    expect(run).toMatchObject({ status: "done", failed: 0, costUsd: 0.001, rated: [{ postingId: id, oldScore: 60, newScore: 90 }] });
    expect(judged.map((p) => p.id)).toEqual([id]);
  } finally {
    write.mockRestore();
  }
});

test("a comparison judges the roles they rated, the best per direction and some at random under a rubric, beside their live verdicts, and never touches those", async () => {
  const s = await setup();
  stubWorld({ jobs: [{ id: 1, title: "Field CTO", location: "New York, NY" }, { id: 2, title: "Account Executive", location: "Austin, TX" }, { id: 3, title: "Sales Engineer", location: "Remote, US" }] });
  await s.asA.mutation(api.roles.setStretch, { on: false });
  await s.pass("2026-09-20T09:00:00Z");
  const cto = (await s.postings()).find((p) => p.title === "Field CTO")!;
  await s.asA.mutation(api.roles.rate, { id: cto._id, value: "no" });
  const live = () => s.t.run(async (ctx) => ({ postings: await ctx.db.query("postings").collect(), ranks: await ctx.db.query("roleRanks").collect() }));
  const before = await live();

  // Under v2, the Field CTO drops to 45 with its stretch; the others to 80.
  reshapeJudging((p) => (p.id === cto._id ? { fit: p.fit.map((f) => ({ ...f, score: 45 })), stretch: ["asks for 15+ years of technical leadership"] } : { fit: p.fit.map((f) => ({ ...f, score: 80 })), stretch: [] }));
  const runId = await s.t.action(internal.roles.compareRubric, { workspaceId: s.a.w, rubric: "v2", sample: 2 });
  expect(await live()).toEqual(before);

  const run = await s.t.action(internal.roles.rubricRun, { workspaceId: s.a.w, runId });
  // Rated (Field CTO), the best two for Sales, and two more at random: every role here.
  expect(run).toMatchObject({ rubric: "v2", status: "done", sample: 2, failed: 0, roles: 3 });
  expect(run.all).toEqual({ rows: 3, scored: 3, up: 0, down: 3, same: 0, meanChange: -21.7, levelUp: 0, levelDown: 0 });
  expect(run.notForMe).toMatchObject({ rows: 1, down: 1, meanChange: -45 });
  expect(run.rated).toEqual([
    expect.objectContaining({ title: "Field CTO", company: "Acme", rating: "no", direction: "Sales", oldLevel: "strong", oldScore: 90, newLevel: "strong", newScore: 45, change: -45, stretch: ["asks for 15+ years of technical leadership"] }),
  ]);
  expect(run.drops.map((r) => r.title)[0]).toBe("Field CTO");
  expect(run.rises).toEqual([]);
});

test("a preference (non-firm) Location limit with countries still skips overseas postings before fetching or calling AI", async () => {
  const s = await setup();
  // Flip the workspace Location limit from firm: true to firm: false (a preference for remote/hybrid in the US).
  await s.t.run(async (ctx) => {
    const [loc] = (await ctx.db.query("items").collect()).filter((i) => i.workspaceId === s.a.w && i.kind === "limit");
    await ctx.db.patch(loc._id, {
      data: {
        kind: "location",
        label: "Location",
        value: "Remote or hybrid in Austin, TX",
        firm: false,
        rule: { countries: ["US"], modes: ["remote", "hybrid"], places: [{ place: "Austin, TX" }] },
      },
    });
  });
  const { sorted, judged } = stubWorld({
    jobs: [
      { id: 1, title: "Account Executive", location: "Austin, TX" },
      { id: 2, title: "Remote AE", location: "Remote" },
      { id: 3, title: "Senior Developer", location: "CHANDIGARH, CHANDIGARH, India" },
      { id: 4, title: "HR Operations Partner", location: "PH, Taguig" },
      { id: 5, title: "Software Engineer", location: "BRNO, Czech Republic" },
    ],
  });
  await s.pass("2026-09-20T09:00:00Z");
  expect(sorted.map((x) => x.title).sort()).toEqual(["Account Executive", "Remote AE"]);
  expect(judged).toHaveLength(2);
  const rows = await s.postings();
  for (const ext of ["3", "4", "5"]) {
    const abroad = rows.find((p) => p.externalId === ext)!;
    expect(abroad.descriptionAt).toBeUndefined();
    expect(abroad.fitAt).toBeUndefined();
    expect(abroad.queue).toBeUndefined();
  }
});

test("rankAgain keeps existing fit verdicts and Roles rows intact when OpenRouter fails with insufficient credits", async () => {
  const s = await setup({ design: true });
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.pass("2026-09-20T09:00:00Z");
  const beforeRanks = (await view(s, undefined)).ranked;
  expect(beforeRanks).toHaveLength(1);
  expect(beforeRanks[0]).toMatchObject({ title: "Account Executive", score: 90, level: "strong" });

  // OpenRouter now rejects every call with 402 Insufficient credits.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: { message: "Insufficient credits. Add more using https://openrouter.ai/settings/credits" } }, { status: 402 })),
  );
  vi.setSystemTime(Date.parse("2026-09-21T09:00:00Z"));
  await s.asA.mutation(api.roles.rankAgain, {});
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);

  const failed = await lastPass(s);
  expect(failed.status).toBe("failed");
  expect(failed.error).toContain("Insufficient credits");
  // Existing verdicts and Roles page rows are still intact — nothing was wiped.
  const afterRanks = (await view(s, undefined)).ranked;
  expect(afterRanks).toHaveLength(1);
  expect(afterRanks[0]).toMatchObject({ title: "Account Executive", score: 90, level: "strong" });
  const [p] = await s.postings();
  expect(p.fit?.map((f) => f.score)).toEqual([90, 90]);
});

test("rankAgain replaces scores only after new verdicts land, keeping old scores visible while re-ranking", async () => {
  const s = await setup({ design: true });
  stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] });
  await s.pass("2026-09-20T09:00:00Z");
  const [p0] = await s.postings();
  expect(p0.fit?.map((f) => f.score)).toEqual([90, 90]);

  // Trigger rankAgain, advance only through rankAgainPage (before workers run judging): old scores stay visible.
  vi.setSystemTime(Date.parse("2026-09-21T09:00:00Z"));
  await s.t.mutation(internal.roles.rankAgainPage, { workspaceId: s.a.w, directionIds: [s.direction], cursor: null, origin: "you" });
  const duringRanks = (await view(s, s.direction)).ranked;
  expect(duringRanks).toHaveLength(1);
  expect(duringRanks[0]).toMatchObject({ score: 90, level: "strong" });

  // Once judging runs with a new score (65), the new score replaces the old one cleanly and clears rejudge/rerank.
  reshapeJudging((p) => ({ fit: p.fit.map((f) => ({ ...f, score: 65, level: "some" })) }));
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  const afterRanks = (await view(s, s.direction)).ranked;
  expect(afterRanks).toHaveLength(1);
  expect(afterRanks[0]).toMatchObject({ score: 65, level: "some" });
  const [p1] = await s.postings();
  expect(p1.rerank).toBeUndefined();
  expect(p1.rejudge).toBeUndefined();
  expect(p1.fit?.find((f) => f.directionId === s.design)?.score).toBe(90);
});

test("an automatic daily pass pauses before spending AI credits when queued roles exceed AUTO_AI_CAP, stays paused on resumePaused, and runs on explicit user Resume", async () => {
  const s = await setup();
  // Seed AUTO_AI_CAP + 1 open, described US postings waiting to be sorted.
  await s.t.run(async (ctx) => {
    for (let i = 0; i <= AUTO_AI_CAP; i++) {
      await ctx.db.insert("postings", {
        workspaceId: s.a.w,
        companyId: s.company,
        provider: "greenhouse",
        externalId: `bulk-${i}`,
        url: `https://x/bulk-${i}`,
        title: `Account Executive ${i}`,
        location: "Remote, US",
        remote: true,
        firstSeen: 0,
        descriptionAt: 1,
        hasDescription: false,
      });
    }
    // Mark board already read so the automatic pass goes straight to plan -> AI workers.
    await ctx.db.patch(s.company, { roles: { at: Date.parse("2026-09-20T09:05:00Z"), read: AUTO_AI_CAP + 1 } });
  });

  const openrouterCalls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("openrouter.ai")) openrouterCalls.push(url);
      return Response.json({ jobs: [] });
    }),
  );

  vi.setSystemTime(Date.parse("2026-09-20T09:00:00Z"));
  await s.t.mutation(internal.roles.startOne, { workspaceId: s.a.w });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);

  const paused = await lastPass(s);
  expect(paused.status).toBe("paused");
  expect(paused.error).toContain("Paused before AI scoring:");
  expect(openrouterCalls).toHaveLength(0);

  // Automatic budget reset / resumePaused must NOT resume a volume-capped automatic pass.
  await s.t.mutation(internal.jobs.resumePaused, { workspaceId: s.a.w });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await lastPass(s)).status).toBe("paused");
  expect(openrouterCalls).toHaveLength(0);

  // Explicit user Resume marks the job approved so it can proceed (trimming backlog to 1 role here to verify execution).
  await s.t.run(async (ctx) => {
    const all = await ctx.db.query("postings").collect();
    for (const p of all.slice(1)) await ctx.db.delete(p._id);
  });
  const { sorted, judged } = stubWorld({ jobs: [] });
  await s.asA.mutation(api.jobs.resume, { jobId: paused._id });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await lastPass(s)).status).toBe("done");
  expect(sorted).toHaveLength(1);
  expect(judged).toHaveLength(1);
}, 30_000);

test("editing a direction with autoAdapt on quietly refreshes stale roles after the debounce, collapses rapid edits, and skips over AUTO_ADAPT_MAX", async () => {
  const s = await setup({ design: true });
  const { sorted, judged } = stubWorld({ jobs: [{ id: 1, title: "Account Executive", location: "New York, NY" }] }, (_, names) => names.filter((n) => n === "Sales"));
  await s.pass("2026-09-20T09:00:00Z");
  expect([sorted.length, judged.length]).toEqual([1, 1]);

  // Two rapid edits within 5 minutes: only the latest changedAt fires an automatic stale-only refresh for Sales.
  vi.setSystemTime(Date.parse("2026-09-20T12:00:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "First edit." } });
  vi.setSystemTime(Date.parse("2026-09-20T12:01:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "Second edit." } });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sorted.slice(1)).toEqual([{ title: "Account Executive", directions: ["Sales"] }]);
  expect(judged.slice(1).map((j) => j.directionIds)).toEqual([[s.direction]]);
  expect((await s.asA.query(api.roles.overview, {})).staleDirections).toEqual([]);

  // Over AUTO_ADAPT_MAX stale rows: autoAdaptDirection skips without queuing AI work so the banner asks first.
  const changedAt = Date.parse("2026-09-21T12:00:00Z");
  await s.t.run(async (ctx) => {
    const d = (await ctx.db.get(s.direction))!;
    if (d.kind === "direction") await ctx.db.patch(s.direction, { data: { ...d.data, changedAt } });
    const [p] = await ctx.db.query("postings").collect();
    for (let i = 0; i <= AUTO_ADAPT_MAX; i++) {
      await ctx.db.insert("roleRanks", {
        workspaceId: s.a.w,
        postingId: p._id,
        companyId: s.company,
        directionId: s.direction,
        companyRating: "excited",
        state: "judged",
        meetsPreferences: true,
        hasUnknowns: false,
        level: "strong",
        score: 85,
        newest: 1,
        at: 1,
      });
    }
  });
  const res = await s.t.mutation(internal.roles.autoAdaptDirection, { workspaceId: s.a.w, directionId: s.direction, changedAt });
  expect(res).toMatchObject({ skipped: "overCap" });
});

test("rankAgain with staleOnly updates only stale roles for changed directions, and dismissStale hides the banner until edited again", async () => {
  const s = await setup({ design: true });
  const board = { jobs: [{ id: 1, title: "Old AE", location: "New York, NY" }] };
  const { sorted, judged } = stubWorld(board);
  await s.pass("2026-09-20T09:00:00Z");
  // Turn autoAdapt off so we can inspect the stale banner, dismiss it, and run targeted staleOnly update.
  await s.asA.mutation(api.discovery.setAutoAdapt, { on: false });

  // Edit Sales, then add a brand-new role that gets scored AFTER the edit (so Old AE is stale for Sales, New AE is fresh).
  vi.setSystemTime(Date.parse("2026-09-20T12:00:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "Updated enterprise sales." } });
  board.jobs.push({ id: 2, title: "New AE", location: "New York, NY" });
  await s.pass("2026-09-20T15:00:00Z");

  const ov1 = await s.asA.query(api.roles.overview, {});
  expect(ov1.stale).toBe(true);
  expect(ov1.staleDirections).toEqual([
    expect.objectContaining({ id: s.direction, name: "Sales", count: 1, more: false }),
  ]);

  // Dismissing hides the banner for this changedAt; editing again brings it back.
  await s.asA.mutation(api.roles.dismissStale, { directionIds: [s.direction] });
  const ovDismissed = await s.asA.query(api.roles.overview, {});
  expect(ovDismissed.stale).toBe(false);
  expect(ovDismissed.staleDirections).toEqual([]);

  vi.setSystemTime(Date.parse("2026-09-20T16:00:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "Updated enterprise sales again." } });
  const ovAgain = await s.asA.query(api.roles.overview, {});
  expect(ovAgain.staleDirections).toEqual([
    expect.objectContaining({ id: s.direction, name: "Sales", count: 2, more: false }),
  ]);

  // Targeted staleOnly update on Sales ranks only Sales (not Design), and skips any role already fresh for Sales.
  // First mark New AE as fresh at 16:00 so only Old AE is stale.
  await s.t.run(async (ctx) => {
    const newAe = (await ctx.db.query("postings").collect()).find((p) => p.title === "New AE")!;
    await ctx.db.patch(newAe._id, {
      fit: newAe.fit!.map((f) => (f.directionId === s.direction ? { ...f, directionAt: Date.parse("2026-09-20T16:00:00Z") } : f)),
    });
  });
  const beforeSorted = sorted.length;
  const beforeJudged = judged.length;
  await s.asA.mutation(api.roles.rankAgain, { directionIds: [s.direction], staleOnly: true });
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sorted.slice(beforeSorted)).toEqual([{ title: "Old AE", directions: ["Sales"] }]);
  expect(judged.slice(beforeJudged).map((j) => j.directionIds)).toEqual([[s.direction]]);
});

test("stale roles blocked by a firm limit are not counted in overview.staleDirections and do not trigger an un-clearable banner", async () => {
  const s = await setup({ design: true });
  // Start with a US-only firm location limit (remote/hybrid/onsite), rank a Costa Mesa onsite role as sortedOut, then
  // tighten the firm Location limit to remote-only so that role is now blocked by a firm limit.
  const { sorted } = stubWorld(
    { jobs: [{ id: 1, title: "Onsite Engineer", location: "Costa Mesa, CA" }] },
    () => [],
  );
  await s.pass("2026-09-20T09:00:00Z");
  expect(sorted).toHaveLength(1);
  await s.asA.mutation(api.discovery.setAutoAdapt, { on: false });

  await s.t.run(async (ctx) => {
    const [p] = await ctx.db.query("postings").collect();
    await ctx.db.patch(p._id, { boardDetails: { setup: "onsite", locations: ["Costa Mesa, CA"] } });
    const [loc] = (await ctx.db.query("items").collect()).filter((i) => i.workspaceId === s.a.w && i.kind === "limit");
    await ctx.db.patch(loc._id, {
      data: {
        kind: "location",
        label: "Location",
        value: "Remote or hybrid in Austin, TX",
        firm: true,
        rule: { countries: ["US"], modes: ["remote", "hybrid"], places: [{ place: "Austin, TX" }] },
      },
    });
  });

  vi.setSystemTime(Date.parse("2026-09-20T12:00:00Z"));
  await s.asA.mutation(api.goals.edit, { id: s.direction, fields: { summary: "Updated Sales." } });
  const ov = await s.asA.query(api.roles.overview, {});
  expect(ov.stale).toBe(false);
  expect(ov.staleDirections).toEqual([]);
});

test("judging extracts work activities and citizenship, combines company industry and size, and clears Check first on Roles", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.company, {
      details: {
        board: { provider: "greenhouse", slug: "acme", url: "https://boards.greenhouse.io/acme" },
        industry: "ai",
        size: "201-1000",
        sources: [],
        at: 0,
      },
    });
    await ctx.db.insert("items", {
      workspaceId: s.a.w, kind: "limit", status: "approved",
      data: { kind: "companies", label: "Companies", value: "AI companies", firm: true, rule: { industriesWant: ["ai"], industriesAvoid: ["staffing"] } },
      sources: [], at: 0,
    });
    await ctx.db.insert("items", {
      workspaceId: s.a.w, kind: "limit", status: "approved",
      data: { kind: "work", label: "Work", value: "No cold calling; want partnerships", firm: true, rule: { avoid: ["cold calling"], want: ["partnerships"] } },
      sources: [], at: 0,
    });
    await ctx.db.insert("items", {
      workspaceId: s.a.w, kind: "limit", status: "approved",
      data: { kind: "eligibility", label: "Eligibility", value: "US citizen", firm: true, rule: { citizenship: ["US"], sponsorshipNeeded: false } },
      sources: [], at: 0,
    });
  });
  stubWorld({ jobs: [{ id: 1, title: "Partner Sales Lead", location: "Remote, US" }] });
  reshapeJudging((p) => ({
    ...p,
    details: { setup: "remote", locations: ["Remote, US"], seniority: "lead", activities: ["partnerships", "closing deals"], citizenship: [] },
  }));
  await s.pass("2026-09-20T09:00:00Z");

  const listed = (await view(s, undefined)).ranked;
  expect(listed).toHaveLength(1);
  expect(listed[0].decision).toEqual({ conflicts: [], preferences: [], unknowns: [] });
});

test("Work setup None excludes stated setups, Pay at least checks range top, and Location filters foreign remote roles", async () => {
  const s = await setup();
  await s.t.run(async (ctx) => {
    const base = { workspaceId: s.a.w, companyId: s.company, provider: "greenhouse" as const, firstSeen: 0, lastSeen: 0, fitAt: 1, fit: [{ directionId: s.direction, level: "strong" as const, score: 85, method: "model" as const }] };
    await ctx.db.insert("postings", { ...base, externalId: "r-us", url: "https://x/r-us", title: "Remote US", remote: true, location: "Remote, US", details: { setup: "remote", locations: ["Remote, US"], pay: { min: 150000, max: 210000, currency: "USD", period: "year" }, at: 1 } });
    await ctx.db.insert("postings", { ...base, externalId: "r-uk", url: "https://x/r-uk", title: "Remote UK", remote: true, location: "Remote, UK", details: { setup: "remote", locations: ["Remote, UK"], at: 1 } });
    await ctx.db.insert("postings", { ...base, externalId: "u-setup", url: "https://x/u-setup", title: "No Setup", remote: false, details: { at: 1 } });
  });
  await refresh(s);

  // Work setup None (value: []) with unknown: false returns 0; with unknown: true returns only roles with no setup.
  expect((await view(s, s.direction, 100, { setups: { value: [], unknown: false } })).ranked).toEqual([]);
  expect((await view(s, s.direction, 100, { setups: { value: [], unknown: true } })).ranked.map((r) => r.title)).toEqual(["No Setup"]);

  // Pay at least $180k keeps $150k-$210k because the top of the range reaches $180k.
  expect((await view(s, s.direction, 100, { minPay: { value: 180000, unknown: false } })).ranked.map((r) => r.title)).toEqual(["Remote US"]);

  // Location Austin, TX keeps Remote US (same country) and excludes Remote UK.
  expect((await view(s, s.direction, 100, { locations: { value: ["Austin, TX"], unknown: false } })).ranked.map((r) => r.title)).toEqual(["Remote US"]);
});
