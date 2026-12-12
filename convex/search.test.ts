import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { matches } from "./search";
import { ensureWorkspace } from "./workspaces";

// Search (⌘K): everything in the workspace by its words, from anywhere, each with where it opens; never another
// workspace's.

// Fact hits are a fact feature: switched on (factsSwitch) where a test says so; otherwise as shipped, facts off.
const facts = vi.hoisted(() => ({ on: false }));
vi.mock("./factsSwitch", () => ({ factsOn: () => facts.on }));
beforeEach(() => {
  facts.on = false;
});

const modules = import.meta.glob("./**/*.ts");

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    const ou = await ctx.db.insert("users", { email: "b@example.com" });
    const other = await ensureWorkspace(ctx, ou);
    const item = (data: object) => ctx.db.insert("items", { workspaceId: w, sources: [], at: 0, ...data } as never) as Promise<Id<"items">>;

    const harbor = await ctx.db.insert("companies", { workspaceId: w, name: "Harbor Freightworks", domain: "harbor.example", rating: { value: "excited", at: 0 }, found: [{ via: "hand", at: 0 }], at: 0 });
    const old = await ctx.db.insert("companies", { workspaceId: w, name: "Harbor Old Co", archived: { at: 0 }, found: [{ via: "hand", at: 0 }], at: 0 });
    const theirs = await ctx.db.insert("companies", { workspaceId: other, name: "Harbor Secret", found: [{ via: "hand", at: 0 }], at: 0 });
    const posting = (companyId: Id<"companies">, title: string, extra: object = {}, workspaceId = w) =>
      ctx.db.insert("postings", { workspaceId, companyId, provider: "greenhouse", externalId: title, url: `https://jobs.example/${title}`, title, remote: true, firstSeen: 0, lastSeen: 0, ...extra });
    const ops = await posting(harbor, "Operations Manager");
    const closed = await posting(harbor, "Operations Lead", { closedAt: 5 });
    await posting(theirs, "Operations Secret", {}, other);
    const direction = await item({ kind: "direction", status: "approved", data: { name: "Startup Operations" } });
    await ctx.db.insert("roleRanks", { workspaceId: w, postingId: ops, companyId: harbor, companyRating: "excited", state: "judged", level: "strong", score: 82, newest: 0, at: 0 });
    await ctx.db.insert("roleRanks", { workspaceId: w, directionId: direction, postingId: ops, companyId: harbor, companyRating: "excited", state: "judged", level: "some", score: 60, newest: 0, at: 0 });

    const pursuit = await ctx.db.insert("pursuits", { workspaceId: w, postingId: ops, companyId: harbor, title: "Operations Manager", company: "Harbor Freightworks", status: "preparing", timeline: [{ at: 0, event: "started" }], changedAt: 0, at: 0 });
    const outreach = await ctx.db.insert("pursuits", { workspaceId: w, companyId: old, title: "Chief of Staff", company: "Harbor Old Co", status: "contacted", timeline: [{ at: 0, event: "started" }], changedAt: 1, at: 1 });
    const person = await ctx.db.insert("contacts", { workspaceId: w, pursuitId: outreach, name: "Dana Whitlock", title: "VP Operations", at: 0 });

    const role = await item({ kind: "role", status: "approved", data: { key: "brightwater", employer: "Brightwater", title: "Operations Analyst" } });
    const brk = await item({ kind: "role", status: "approved", data: { key: "sabbatical", title: "Sabbatical", break: true } });
    const fact = await item({ kind: "fact", status: "approved", roleKey: "brightwater", data: { text: "Cut freight costs 18% by renegotiating carrier contracts" } });
    const projectFact = await item({ kind: "fact", status: "proposed", projectKey: "github:me/ledger", data: { text: "Built a freight ledger in Rust" } });
    await item({ kind: "fact", status: "superseded", roleKey: "brightwater", data: { text: "Cut freight costs a lot" } });
    await ctx.db.insert("items", { workspaceId: other, kind: "fact", status: "approved", roleKey: "x", data: { text: "Secret freight fact" }, sources: [], at: 0 });
    const tool = await item({ kind: "tool", status: "approved", data: { name: "Freightview", from: { roles: [], projects: [], facts: [] } } });
    const rejectedSkill = await item({ kind: "skill", status: "rejected", data: { name: "Freight forwarding", from: { roles: [], projects: [], facts: [] } } });
    const insight = await item({ kind: "insight", status: "approved", data: { text: "Every role turned freight chaos into routine", factIds: [] } });
    const limit = await item({ kind: "limit", status: "approved", data: { kind: "pay", label: "Pay", value: "At least $150k", rule: null } });
    const story = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Freight years", body: "…", version: 1, updatedAt: 0 });
    const tailored = await ctx.db.insert("resumes", { workspaceId: w, directionId: direction, posting: "Operations Manager at Harbor Freightworks", postingId: ops, text: "Tailored.", model: "m", at: 2 });
    return { u, w, harbor, old, ops, closed, direction, pursuit, outreach, person, role, brk, fact, projectFact, tool, rejectedSkill, insight, limit, story, tailored };
  });
  return { t, ...ids, as: t.withIdentity({ subject: `${ids.u}|s` }) };
}

const find = (hits: { kind: string; id: string }[], kind: string) => hits.filter((h) => h.kind === kind);

test("finds companies and roles by name, marked, with where they open and a role's fit; never another workspace's", async () => {
  const s = await setup();
  const companies = find(await s.as.query(api.search.everything, { q: "harbor" }), "company");
  expect(companies).toEqual(
    expect.arrayContaining([
      { kind: "company", id: s.harbor, label: "Harbor Freightworks", detail: "harbor.example · Target", href: `/companies?company=${s.harbor}` },
      { kind: "company", id: s.old, label: "Harbor Old Co", detail: "Archived", href: `/companies?company=${s.old}` },
    ]),
  );
  expect(companies).toHaveLength(2);

  const roles = find(await s.as.query(api.search.everything, { q: "operations" }), "role");
  expect(roles.map((r) => r.id)).toEqual([s.ops, s.closed]);
  expect(roles[0]).toMatchObject({ label: "Operations Manager", detail: "Harbor Freightworks", href: `/pursuits?role=${s.ops}`, score: { value: 82, level: "strong" } });
  expect(roles[1]).toMatchObject({ detail: "Harbor Freightworks · Closed" });
});

test("finds pursuits and the people at them, opening the pursuit", async () => {
  const s = await setup();
  const hits = await s.as.query(api.search.everything, { q: "chief" });
  expect(find(hits, "pursuit")).toEqual([{ kind: "pursuit", id: s.outreach, label: "Chief of Staff", detail: "Harbor Old Co", href: `/pursuits?pursuit=${s.outreach}` }]);
  const people = find(await s.as.query(api.search.everything, { q: "dana whit" }), "person");
  expect(people).toEqual([{ kind: "person", id: s.person, label: "Dana Whitlock", detail: "VP Operations · Harbor Old Co", href: `/pursuits?pursuit=${s.outreach}` }]);
});

test("finds the record by its words: facts, insights, named entries and stories; rejected marked, replaced not", async () => {
  const s = await setup();
  const hits = await s.as.query(api.search.everything, { q: "freight" });
  // With facts off, no fact is a hit.
  expect(find(hits, "fact")).toEqual([]);
  facts.on = true;
  const withFacts = await s.as.query(api.search.everything, { q: "freight" });
  expect(find(withFacts, "fact")).toEqual(
    expect.arrayContaining([
      { kind: "fact", id: s.fact, label: "Cut freight costs 18% by renegotiating carrier contracts", detail: "Brightwater", href: `/record/roles?role=brightwater&fact=${s.fact}` },
      { kind: "fact", id: s.projectFact, label: "Built a freight ledger in Rust", detail: "Proposed", href: `/record/projects?fact=${s.projectFact}` },
    ]),
  );
  expect(find(withFacts, "fact")).toHaveLength(2);
  expect(find(hits, "insight")).toEqual([expect.objectContaining({ id: s.insight, href: `/record/insights?insight=${s.insight}` })]);
  expect(find(hits, "skill")).toEqual([{ kind: "skill", id: s.rejectedSkill, label: "Freight forwarding", detail: "Rejected", href: `/record/skills?item=${s.rejectedSkill}` }]);
  expect(find(hits, "story")).toEqual([expect.objectContaining({ id: s.story, label: "Freight years", href: `/record/story?story=${s.story}` })]);
  expect(find(await s.as.query(api.search.everything, { q: "freightview" }), "tool")).toEqual([expect.objectContaining({ id: s.tool, href: `/record/tools?item=${s.tool}` })]);
});

test("finds record roles and breaks, goals and resumes", async () => {
  const s = await setup();
  expect(find(await s.as.query(api.search.everything, { q: "brightwater" }), "recordRole")).toEqual([
    { kind: "recordRole", id: s.role, label: "Operations Analyst", detail: "Brightwater", href: "/record/roles?role=brightwater" },
  ]);
  expect(find(await s.as.query(api.search.everything, { q: "sabbat" }), "recordRole")).toEqual([
    { kind: "recordRole", id: s.brk, label: "Sabbatical", detail: "Career break", href: "/record/breaks?break=sabbatical" },
  ]);
  const startup = await s.as.query(api.search.everything, { q: "startup" });
  expect(find(startup, "direction")).toEqual([expect.objectContaining({ id: s.direction, href: `/goals/directions?direction=${s.direction}` })]);
  expect(find(startup, "resume")).toEqual([{ kind: "resume", id: s.direction, label: "Startup Operations resume", href: `/resumes?resume=${s.direction}` }]);
  expect(find(await s.as.query(api.search.everything, { q: "pay" }), "limit")).toEqual([expect.objectContaining({ id: s.limit, href: `/goals/limits?limit=${s.limit}` })]);
  const tailored = find(await s.as.query(api.search.everything, { q: "manager resume" }), "resume");
  expect(tailored).toEqual([{ kind: "resume", id: s.tailored, label: "Operations Manager", detail: "Harbor Freightworks · Tailored resume", href: `/resumes?resume=${s.tailored}` }]);
  expect(find(await s.as.query(api.search.everything, { q: "base" }), "resume")).toEqual([expect.objectContaining({ id: "base", href: "/resumes?resume=base" })]);
});

test("nothing for under two characters, and nothing signed out", async () => {
  const s = await setup();
  expect(await s.as.query(api.search.everything, { q: " h " })).toEqual([]);
  await expect(s.t.query(api.search.everything, { q: "harbor" })).rejects.toThrow();
});

test("every typed word must appear, the last possibly as the start of one", () => {
  expect(matches(["dana", "whit"], "Dana Whitlock")).toBe(true);
  expect(matches(["dana", "smith"], "Dana Whitlock")).toBe(false);
  expect(matches(["ops"], undefined, null)).toBe(false);
});
