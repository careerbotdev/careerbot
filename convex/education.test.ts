import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { record as readableRecord } from "./readableExport";
import { present } from "./resumeDoc";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "77".repeat(32);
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
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "resume", model: "test/model" });
      out.push({ u, w });
    }
    return out;
  });
  return {
    t,
    wA: a.w,
    wB: b.w,
    asA: t.withIdentity({ subject: `${a.u}|s` }),
    asB: t.withIdentity({ subject: `${b.u}|s` }),
  };
}

test("education.add and edit validate fields, preserve workspace isolation, and surface in search and readable export", async () => {
  const { t, asA, asB } = await setup();
  await expect(asA.mutation(api.education.add, { school: "   " })).rejects.toThrow("Enter the school");
  await expect(asA.mutation(api.education.add, { school: "MIT", start: "2020-13" })).rejects.toThrow("YYYY or YYYY-MM");
  await expect(asA.mutation(api.education.add, { school: "MIT", start: "2020", end: "2018" })).rejects.toThrow("before the start");

  const id = await asA.mutation(api.education.add, {
    school: "University of Michigan",
    degree: "B.S.",
    field: "Industrial Engineering",
    location: "Ann Arbor, MI",
    start: "2012",
    end: "2016-05",
    honors: "Magna Cum Laude",
  });
  await expect(asB.mutation(api.education.edit, { id, school: "Other" })).rejects.toThrow("Not found");

  await asA.mutation(api.education.edit, {
    id,
    school: "University of Michigan",
    degree: "B.S.E.",
    field: "Industrial Engineering",
    end: "2016",
  });

  const items = await asA.query(api.extract.items, {});
  const ed = items.find((i) => i.id === id);
  expect(ed?.kind).toBe("education");
  expect(ed?.status).toBe("approved");
  if (ed?.kind === "education") {
    expect(ed.data).toMatchObject({ school: "University of Michigan", degree: "B.S.E.", field: "Industrial Engineering", end: "2016", edited: true });
    expect(ed.data.honors).toBeUndefined();
  }

  const hits = await asA.query(api.search.everything, { q: "Michigan" });
  expect(hits.some((h) => h.kind === "education" && h.id === id && h.href.includes("/record/education"))).toBe(true);
  expect(await asB.query(api.search.everything, { q: "Michigan" })).toEqual([]);

  const rawRow = await t.run((ctx) => ctx.db.get(id));
  const md = readableRecord([rawRow as never], undefined, false);
  expect(md).toContain("## Education");
  expect(md).toContain("### University of Michigan");
  expect(md).toContain("B.S.E. in Industrial Engineering");
});

test("education extracted from stories deduplicates, appears in Review, and flows to resumes with layout toggles", async () => {
  const { t, wA, asA, asB } = await setup();
  const [narrativeId, runId] = await t.run(async (ctx) => {
    const n = await ctx.db.insert("narratives", {
      workspaceId: wA,
      kind: "career",
      title: "Career",
      body: "I earned my MBA at Ross School of Business in 2020 and cut churn by 20% at Acme.",
      version: 1,
      updatedAt: 0,
    });
    await ctx.db.insert("narrativeVersions", { workspaceId: wA, narrativeId: n, version: 1, title: "Career", body: "I earned my MBA at Ross School of Business in 2020 and cut churn by 20% at Acme.", at: 0 });
    await ctx.db.insert("items", { workspaceId: wA, kind: "role", status: "approved", roleKey: "acme", data: { employer: "Acme", title: "VP Ops", start: "2021-01" }, sources: [], at: 0 });
    const j = await ctx.db.insert("jobs", { workspaceId: wA, kind: "extract", args: { narrativeId: n, version: 1 }, status: "running", origin: "you" });
    return [n, j] as const;
  });

  await t.mutation(internal.extract.saveProposals, {
    workspaceId: wA,
    runId,
    narrativeId,
    version: 1,
    extracted: {
      roles: [],
      context: [],
      education: [
        { school: "Ross School of Business", degree: "M.B.A.", end: "2020", quotes: ["earned my MBA at Ross School of Business in 2020"] },
        { school: "Ross School of Business", degree: "M.B.A.", end: "2020", quotes: ["earned my MBA at Ross School of Business in 2020"] },
      ],
    },
  });

  const review = await asA.query(api.review.items, { kind: "facts" });
  const eduCards = review.cards.filter((c) => c.type === "education");
  expect(eduCards).toHaveLength(1);
  expect(eduCards[0]).toMatchObject({ title: "Ross School of Business", degree: "M.B.A.", end: "2020" });

  // Approve it so resumes show it.
  await asA.mutation(api.extract.review, { id: eduCards[0].id, status: "approved" });

  // Write a base resume and verify education appears and layout toggles work.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Ops leader who cut churn by 20%.",
                summaryQuotes: [{ story: narrativeId, quote: "cut churn by 20%" }],
                highlights: [{ text: "Cut churn by 20% at Acme.", quotes: [{ story: narrativeId, quote: "cut churn by 20% at Acme" }] }],
                experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: [{ story: narrativeId, quote: "cut churn by 20%" }] }] }],
                projects: [],
                skills: [],
              }),
            },
          },
        ],
        usage: { cost: 0.001 },
      }),
    ),
  );
  await asA.mutation(api.resume.start, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  let data = await asA.query(api.resume.list, {});
  const v = data.versions[0];
  expect(v.doc?.education).toHaveLength(1);
  expect(v.doc?.education?.[0].school).toBe("Ross School of Business");
  expect(v.doc?.highlights).toHaveLength(1);

  // Toggle Highlights and Education off per resume, then globally, with workspace isolation.
  await expect(asB.mutation(api.resume.setHighlights, { id: v.id, hidden: true })).rejects.toThrow("Not found");
  await expect(asB.mutation(api.resume.setEducation, { id: v.id, hidden: true })).rejects.toThrow("Not found");

  await asA.mutation(api.resume.setHighlights, { id: v.id, hidden: true });
  await asA.mutation(api.resume.setEducation, { id: v.id, hidden: true });
  data = await asA.query(api.resume.list, {});
  let shown = present(data.versions[0].doc!, data.settings, data.versions[0].layout);
  expect(shown.highlights).toBeUndefined();
  expect(shown.education).toBeUndefined();

  // Reset overrides, then hide globally via presentation settings.
  await asA.mutation(api.resume.setHighlights, { id: v.id, hidden: null });
  await asA.mutation(api.resume.setEducation, { id: v.id, hidden: null });
  await asA.mutation(api.resume.setHighlightsPresentation, { hidden: true });
  await asA.mutation(api.resume.setEducationPresentation, { hidden: true });
  data = await asA.query(api.resume.list, {});
  shown = present(data.versions[0].doc!, data.settings, data.versions[0].layout);
  expect(shown.highlights).toBeUndefined();
  expect(shown.education).toBeUndefined();
});
