import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { LINE_UPDATE_PROMPT } from "./factChanges";
import { currentOf, pendingSlotsOf, RESUME_PROMPTS, shownResume, versionsOf } from "./resume";
import { arrange, present, toPlain } from "./resumeDoc";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";
import { DOCUMENT_HONESTY, FACT_STYLE, letterStyle, resumeStyle, STORIES, VOICES } from "./writingGuides";

// Add what's new and the fact-based lines of resumes from before are fact features: those tests switch facts on
// (factsSwitch); the rest run as shipped, with facts off.
const facts = vi.hoisted(() => ({ on: false }));
vi.mock("./factsSwitch", () => ({ factsOn: () => facts.on }));

const modules = import.meta.glob("./**/*.ts");
const reply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost: 0.001 } });

beforeEach(() => {
  facts.on = false;
  process.env.MASTER_KEY_V1 = "77".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

// Their career story: what the setup's resume lines quote.
const STORY_BODY = "At Acme I cut churn by 20% over two years. At Globex I ran 40 implementations for mid-market customers.";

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
  const asA = t.withIdentity({ subject: `${a.u}|s` });
  const asB = t.withIdentity({ subject: `${b.u}|s` });
  const w = a.w;
  const [acmeFact, story] = await t.run(async (ctx) => {
    const role = (roleKey: string, data: { employer: string; title: string; start: string; end?: string; marketTitle?: string }) =>
      ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey, data, sources: [], at: 0 });
    await role("acme", { employer: "Acme", title: "Head of CS", start: "2021-01" });
    await role("globex", { employer: "Globex", title: "Implementation Manager", start: "2016-01", end: "2019-05", marketTitle: "Onboarding Lead" });
    // Facts stay on the record for the features that still read them (Add what's new, showsFact).
    const fact = (roleKey: string, text: string) => ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey, data: { text }, sources: [], at: 0 });
    const acme = await fact("acme", "Cut churn by 20%.");
    await fact("globex", "Ran 40 implementations.");
    const n = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Career", body: STORY_BODY, version: 1, updatedAt: 0 });
    await ctx.db.insert("narrativeVersions", { workspaceId: w, narrativeId: n, version: 1, title: "Career", body: STORY_BODY, at: 0 });
    return [acme, n] as const;
  });
  // A bullet citing `quote` from their story, as the model replies with it; and as it's stored.
  const cites = (quote: string, from: Id<"narratives"> = story) => [{ story: from, quote }];
  const source = (quote: string, version = 1, from: Id<"narratives"> = story) => [{ narrativeId: from, version, quotes: [quote] }];
  const resumeReply = (summary: string) => ({
    summary,
    summaryQuotes: cites("cut churn by 20%"),
    experience: [
      { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] },
      { roleKey: "globex", bullets: [{ text: "Ran 40 implementations.", quotes: cites("ran 40 implementations") }] },
    ],
    skills: [],
  });
  const write = async (content: unknown, args: { directionId?: Id<"items">; posting?: string; postingId?: Id<"postings"> } = {}) => {
    const f = vi.fn(async () => reply(content));
    vi.stubGlobal("fetch", f);
    await asA.mutation(api.resume.start, args);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return JSON.parse((f.mock.calls[0] as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] };
  };
  // Runs what's scheduled with the model replying `content`.
  const settle = async (content: unknown) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(content)));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const proposal = (text: string, quote = "cut churn by 20%", from = story) => settle({ text, quotes: cites(quote, from), changedClaim: false });
  return { t, asA, asB, w, write, settle, proposal, resumeReply, acmeFact, story, cites, source };
}

test("folds and breaks are set on the record for every resume: workspace-checked, judged among approved roles by date", async () => {
  const { t, asA, asB, write, resumeReply } = await setup();
  await expect(asB.mutation(api.resume.setPresentation, { roleKey: "globex", hidden: true })).rejects.toThrow("Not found");
  await expect(asA.mutation(api.resume.setPresentation, { roleKey: "ghost", hidden: true })).rejects.toThrow("Not found");
  // Acme is the most recent role: nothing after it to fold into.
  await expect(asA.mutation(api.resume.setPresentation, { roleKey: "acme", fold: { into: "next", bullets: "move" } })).rejects.toThrow("no role on that side");
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "drop" } });
  expect(await asA.query(api.resume.presentation, {})).toEqual({ roles: [{ roleKey: "globex", fold: { into: "next", bullets: "drop" } }], projects: [], education: [], hideEducation: false, hideHighlights: false, skills: [], length: "two", voice: "confident" });
  expect(await asB.query(api.resume.presentation, {})).toEqual({ roles: [], projects: [], education: [], hideEducation: false, hideHighlights: false, skills: [], length: "two", voice: "confident" });
  // A base title choice on the same role is kept when the record's placement changes, and the other way round. The
  // writer was told to write nothing for Globex, and doesn't.
  const v1 = resumeReply("v1");
  await write({ ...v1, experience: v1.experience.filter((e) => e.roleKey !== "globex") });
  const base = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setRole, { id: base.id, role: { roleKey: "globex", title: "both", translated: "Onboarding Lead" } });
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "move" } });
  const data = await asA.query(api.resume.list, {});
  expect(data.settings).toEqual({ roles: [{ roleKey: "globex", title: "both", translated: "Onboarding Lead", fold: { into: "next", bullets: "move" } }], projects: [], education: [], skills: [] });
  expect(data.versions[0].layout).toEqual({ roles: [] });
  // Written while its lines were left out, so it had none to move: only its dates widen Acme's.
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).experience.map((e) => [e.title, e.start, e.bullets.length])).toEqual([["Head of CS", "2016-01", 1]]);
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex" });
  expect(await asA.query(api.resume.presentation, {})).toEqual({ roles: [], projects: [], education: [], hideEducation: false, hideHighlights: false, skills: [], length: "two", voice: "confident" });
  // The written resume is untouched.
  expect((await t.run((ctx) => ctx.db.get(base.id)))!.doc!.experience[1].title).toBe("Implementation Manager");
});

test("a base resume overrides the record's folds in its own layout, titles go to the settings, and a new version keeps the overrides", async () => {
  const { asA, write, resumeReply } = await setup();
  await write(resumeReply("v1"));
  const first = (await asA.query(api.resume.list, {})).versions[0];
  await expect(asA.mutation(api.resume.setRole, { id: first.id, role: { roleKey: "acme", fold: { into: "next", bullets: "move" } } })).rejects.toThrow("no role on that side");
  await expect(asA.mutation(api.resume.setRole, { id: first.id, role: { roleKey: "acme", title: "translated" } })).rejects.toThrow("Type the title");
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "move" } });
  // This base resume unfolds Globex and gives it a title.
  await asA.mutation(api.resume.setRole, { id: first.id, role: { roleKey: "globex", fold: null, title: "translated", translated: " Onboarding Lead " } });
  let data = await asA.query(api.resume.list, {});
  expect(data.versions[0].layout).toEqual({ roles: [{ roleKey: "globex", fold: null }] });
  expect(data.settings.roles).toEqual([{ roleKey: "globex", fold: { into: "next", bullets: "move" }, title: "translated", translated: "Onboarding Lead" }]);
  expect(data.titles.suggested).toEqual({ globex: { text: "Onboarding Lead", from: "record" } });
  await write(resumeReply("v2"));
  data = await asA.query(api.resume.list, {});
  expect(data.versions.map((v) => v.layout)).toEqual([{ roles: [{ roleKey: "globex", fold: null }] }, { roles: [{ roleKey: "globex", fold: null }] }]);
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).experience.map((e) => e.title)).toEqual(["Head of CS", "Onboarding Lead"]);
  // Use record setting: the override goes and the record's fold applies again; the title stays.
  await asA.mutation(api.resume.setRole, { id: data.versions[0].id, role: { roleKey: "globex", title: "translated", translated: "Onboarding Lead" } });
  data = await asA.query(api.resume.list, {});
  expect(data.versions[0].layout).toEqual({ roles: [] });
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).experience.map((e) => [e.title, e.start])).toEqual([["Head of CS", "2016-01"]]);
});

test("direction and tailored resumes follow the record's folds (not the base resume's overrides) and the base titles, unless they override a role", async () => {
  const { t, asA, w, write, resumeReply } = await setup();
  const directionId = await t.run((ctx) =>
    ctx.db.insert("items", {
      workspaceId: w,
      kind: "direction",
      status: "approved",
      data: { name: "Customer Success", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [{ from: "Implementation Manager", to: "Senior CSM" }] }, detailStatus: "approved" },
      sources: [],
      at: 0,
    }),
  );
  await write(resumeReply("Base"));
  const base = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "move" } });
  // The base resume unfolds Globex and translates Acme's title.
  await asA.mutation(api.resume.setRole, { id: base.id, role: { roleKey: "globex", fold: null } });
  await asA.mutation(api.resume.setRole, { id: base.id, role: { roleKey: "acme", title: "translated", translated: "VP Customer Success" } });
  await write(resumeReply("Direction"), { directionId });
  let data = await asA.query(api.resume.list, { directionId });
  const dir = data.versions[0];
  const shown = (layout: typeof dir.layout) => present(dir.doc!, data.settings, layout).experience.map((e) => [e.title, e.start ?? null, e.bullets.length]);
  expect(data.titles.suggested.globex).toEqual({ text: "Senior CSM", from: "direction" });
  // Inherited from the record (folded) and the base titles, with nothing stored here.
  expect(dir.layout).toEqual({ roles: [] });
  expect(shown(dir.layout)).toEqual([["VP Customer Success", "2016-01", 2]]);
  // Overridden here: not folded, with the direction's title.
  await asA.mutation(api.resume.setRole, { id: dir.id, role: { roleKey: "globex", fold: null, title: "both", translated: "Senior CSM", source: "direction" } });
  data = await asA.query(api.resume.list, { directionId });
  expect(shown(data.versions[0].layout)).toEqual([
    ["VP Customer Success", "2021-01", 1],
    ["Senior CSM (official: Implementation Manager)", "2016-01", 1],
  ]);
  // A tailored resume starts with its direction resume's overrides, and gets titles for the posting the record supports.
  const sent = await write(
    {
      resume: resumeReply("Tailored"),
      requirements: [],
      titles: [
        { roleKey: "globex", title: "Customer Onboarding Manager" },
        { roleKey: "acme", title: "Head of CS" },
        { roleKey: "ghost", title: "CEO" },
      ],
    },
    { directionId, posting: "Customer Onboarding Manager at Beta" },
  );
  expect(sent.messages[0].content).toContain("a title what they told supports, in the posting's wording");
  // Older roles keep at least two lines or none: one bullet alone reads as a thin job.
  expect(sent.messages[0].content).toContain("older ones 2 to 4. A role never shows one bullet alone");
  expect(sent.messages[0].content).toContain("it's never left with one");
  data = await asA.query(api.resume.list, { directionId });
  expect(data.tailored[0].layout).toEqual(data.versions[0].layout);
  expect(data.tailored[0].postingTitles).toEqual({ globex: "Customer Onboarding Manager" });
  expect(data.titles.direction).toEqual({ globex: "Senior CSM" });
  // Use record setting keeps the title override; Use base setting then drops it too.
  await asA.mutation(api.resume.setRole, { id: dir.id, role: { roleKey: "globex", title: "both", translated: "Senior CSM", source: "direction" } });
  data = await asA.query(api.resume.list, { directionId });
  expect(shown(data.versions[0].layout)).toEqual([["VP Customer Success", "2016-01", 2]]);
  await asA.mutation(api.resume.setRole, { id: dir.id, role: { roleKey: "globex" } });
  expect((await asA.query(api.resume.list, { directionId })).versions[0].layout).toEqual({ roles: [] });
});

test("tailoring a role from the Roles page reads its posting, writes the direction's resume first when there's none, and shows on the role and the direction", async () => {
  const { t, asA, asB, w, resumeReply } = await setup();
  const [directionId, postingId, bare] = await t.run(async (ctx) => {
    const d = await ctx.db.insert("items", {
      workspaceId: w, kind: "direction", status: "approved", sources: [], at: 0,
      data: { name: "Customer Success", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" },
    });
    const c = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const posting = (externalId: string) => ctx.db.insert("postings", { workspaceId: w, companyId: c, provider: "lever", externalId, url: `https://jobs.lever.co/beta/${externalId}`, title: "Onboarding Manager", location: "Austin, TX", remote: false, firstSeen: 0, lastSeen: 0, descriptionAt: 0, hasDescription: externalId === "1" });
    const p = await posting("1");
    await ctx.db.insert("postingTexts", { workspaceId: w, postingId: p, text: "Run onboarding for mid-market customers." });
    return [d, p, await posting("2")];
  });
  await expect(asB.mutation(api.resume.start, { directionId, postingId })).rejects.toThrow("Not found");
  await expect(asA.mutation(api.resume.start, { directionId, postingId: bare })).rejects.toThrow("no description");
  const preference = "Lead with a result the reader can picture.";
  await asA.mutation(api.taste.add, { text: preference, source: "pursuit" });
  const editorialNote = "The onboarding work gets more space because this job centers on implementation.";
  const f = vi.fn(async () => reply({ resume: resumeReply("Tailored"), editorialNote, requirements: [{ requirement: "Onboarding", strength: "strong", factIds: [] }], titles: [] }));
  vi.stubGlobal("fetch", f);
  await asA.mutation(api.resume.start, { directionId, postingId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  // Two calls: the direction resume, then the tailored one from it, with the role's title, company, place and description.
  const sent = f.mock.calls.map((c) => JSON.parse((c as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] });
  expect(sent).toHaveLength(2);
  expect(sent[1].messages[1].content).toContain("Onboarding Manager at Beta · Austin, TX\n\nRun onboarding for mid-market customers.");
  for (const { messages } of sent) {
    expect(messages[0].content).not.toContain(preference);
    expect(messages[1].content).toContain(preference);
    expect(messages[1].content).not.toContain(editorialNote);
  }
  const onRole = await asA.query(api.resume.forPosting, { postingId });
  expect(onRole.last?.status).toBe("done");
  expect(onRole.tailored.map((x) => [x.direction.name, x.role?.title, x.requirements.map((r) => r.strength)])).toEqual([["Customer Success", "Onboarding Manager", ["partial"]]]);
  expect(onRole.tailored[0].editorialNote).toBe(editorialNote);
  const sentDoc = await t.run((ctx) => shownResume(ctx, w, onRole.tailored[0].id));
  expect(sentDoc?.summary).toBe("Tailored");
  expect(JSON.stringify(sentDoc)).not.toContain(editorialNote);
  const onDirection = await asA.query(api.resume.list, { directionId });
  expect([onDirection.versions.length, onDirection.tailored.map((x) => x.role?.id)]).toEqual([1, [postingId]]);
  expect((await asB.query(api.resume.forPosting, { postingId })).tailored).toEqual([]);
});

test("a tailored reply that skips the resume wrapper is still read as the resume, with its requirements", async () => {
  const { t, asA, w, resumeReply } = await setup();
  const [directionId, postingId] = await t.run(async (ctx) => {
    const d = await ctx.db.insert("items", {
      ...direction(w),
      data: { name: "Customer Success", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" },
    });
    const c = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const p = await ctx.db.insert("postings", { workspaceId: w, companyId: c, provider: "lever", externalId: "1", url: "https://jobs.lever.co/beta/1", title: "Onboarding Manager", location: "Austin, TX", remote: false, firstSeen: 0, lastSeen: 0, descriptionAt: 0, hasDescription: true });
    await ctx.db.insert("postingTexts", { workspaceId: w, postingId: p, text: "Run onboarding for mid-market customers." });
    return [d, p];
  });
  vi.stubGlobal("fetch", vi.fn(async () => reply({ ...resumeReply("Tailored"), requirements: [{ requirement: "Onboarding", strength: "partial", factIds: [] }], titles: [] })));
  await asA.mutation(api.resume.start, { directionId, postingId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const onRole = await asA.query(api.resume.forPosting, { postingId });
  expect(onRole.last?.status).toBe("done");
  expect(onRole.tailored.map((x) => [x.doc?.summary, x.requirements.map((r) => r.requirement)])).toEqual([["Tailored", ["Onboarding"]]]);
});

test("a career break is added by the person, checked, written into the resume as its own entry, and never needs an employer", async () => {
  const { asA, asB, write, resumeReply } = await setup();
  await expect(asA.mutation(api.breaks.add, { start: "2019-6", end: "2020-12" })).rejects.toThrow("YYYY-MM");
  await expect(asA.mutation(api.breaks.add, { start: "2020-06", end: "2019-12" })).rejects.toThrow("before the start");
  const id = await asA.mutation(api.breaks.add, { start: "2019-06", end: "2020-12", reason: " Caregiving " });
  await expect(asB.mutation(api.breaks.edit, { id, start: "2019-07" })).rejects.toThrow("Not found");
  await asA.mutation(api.breaks.edit, { id, start: "2019-07", end: "2020-12", reason: "" });
  const role = (await asA.query(api.extract.items, {})).find((i) => i.id === id)!;
  expect(role).toMatchObject({ status: "approved", roleKey: "break-2019-06", data: { title: "Career break", break: true, start: "2019-07", end: "2020-12" } });
  expect(role.kind === "role" && role.data.reason).toBeUndefined();
  const sent = await write(resumeReply("With break"));
  expect(sent.messages[1].content).toContain('"break":true');
  const doc = (await asA.query(api.resume.list, {})).versions[0].doc!;
  expect(doc.experience.map((e) => [e.roleKey, e.employer, e.title])).toEqual([
    ["acme", "Acme", "Head of CS"],
    ["break-2019-06", "", "Career break"],
    ["globex", "Globex", "Implementation Manager"],
  ]);
});

test("projects show on every resume unless left out on the record; a resume can override that, and a new version keeps its override", async () => {
  const { t, asA, asB, w, write, resumeReply } = await setup();
  const [trail, notes] = await t.run(async (ctx) => {
    const project = async (name: string, start: string, body: string) => {
      const projectKey = `github:octo/${name.toLowerCase()}`;
      await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey, data: { name, repo: `octo/${name.toLowerCase()}`, url: `https://github.com/octo/${name.toLowerCase()}`, start, end: "2026-08" }, sources: [], at: 0 });
      return ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: name, body, version: 1, updatedAt: 0, projectKey });
    };
    return [await project("Trail", "2025-03", "I built Trail, a trail map."), await project("Notes", "2024-01", "I built Notes, a notes app.")];
  });
  const reply = (summary: string) => ({
    ...resumeReply(summary),
    projects: [
      { projectKey: "github:octo/trail", name: "Renamed", bullets: [{ text: "Built Trail.", quotes: [{ story: trail, quote: "built Trail" }] }, { text: "Built Notes too.", quotes: [{ story: notes, quote: "built Notes in a day" }] }] },
      { projectKey: "github:octo/notes", bullets: [{ text: "Built Notes.", quotes: [{ story: notes, quote: "built Notes" }] }] },
      { projectKey: "github:octo/ghost", bullets: [{ text: "Made up.", quotes: [{ story: trail, quote: "built Trail" }] }] },
    ],
  });
  const sent = await write(reply("v1"));
  expect(sent.messages[1].content).toMatch(/"projects":\[\{[^\]]*"projectKey":"github:octo\/trail"/);
  let data = await asA.query(api.resume.list, {});
  const first = data.versions[0];
  // Name, link and dates come from the record; a bullet whose quote isn't in their stories is dropped, and so is a
  // project not on the record.
  expect(first.doc!.projects).toEqual([
    { projectKey: "github:octo/trail", name: "Trail", url: "https://github.com/octo/trail", start: "2025-03", end: "2026-08", bullets: [{ text: "Built Trail.", factIds: [], sources: [{ narrativeId: trail, version: 1, quotes: ["built Trail"] }] }] },
    { projectKey: "github:octo/notes", name: "Notes", url: "https://github.com/octo/notes", start: "2024-01", end: "2026-08", bullets: [{ text: "Built Notes.", factIds: [], sources: [{ narrativeId: notes, version: 1, quotes: ["built Notes"] }] }] },
  ]);
  const shown = (d: typeof data, i = 0) => (present(d.versions[i].doc!, d.settings, d.versions[i].layout).projects ?? []).map((p) => p.name);
  expect(shown(data)).toEqual(["Trail", "Notes"]);
  expect(toPlain(present(first.doc!, data.settings, first.layout))).toContain("\nPROJECTS\n\nTrail · github.com/octo/trail\nMar 2025 – Aug 2026\n- Built Trail.\n");
  // Left out on the record: every resume follows.
  await expect(asB.mutation(api.resume.setProjectPresentation, { projectKey: "github:octo/notes", hidden: true })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.setProjectPresentation, { projectKey: "github:octo/notes", hidden: true });
  expect((await asA.query(api.resume.presentation, {})).projects).toEqual([{ projectKey: "github:octo/notes", hidden: true }]);
  data = await asA.query(api.resume.list, {});
  expect(shown(data)).toEqual(["Trail"]);
  // This resume shows it anyway; choosing what the record says stores nothing.
  await expect(asB.mutation(api.resume.setProject, { id: first.id, projectKey: "github:octo/notes", hidden: false })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.setProject, { id: first.id, projectKey: "github:octo/notes", hidden: false });
  data = await asA.query(api.resume.list, {});
  expect([data.versions[0].layout, shown(data)]).toEqual([{ roles: [], projects: [{ projectKey: "github:octo/notes", hidden: false }] }, ["Trail", "Notes"]]);
  await asA.mutation(api.resume.setProject, { id: first.id, projectKey: "github:octo/notes", hidden: true });
  expect((await asA.query(api.resume.list, {})).versions[0].layout).toEqual({ roles: [] });
  // A new version starts with the override of the one before; Use record setting (null) drops it.
  await asA.mutation(api.resume.setProject, { id: first.id, projectKey: "github:octo/notes", hidden: false });
  await write(reply("v2"));
  data = await asA.query(api.resume.list, {});
  expect([data.versions[0].doc!.summary, shown(data)]).toEqual(["v2", ["Trail", "Notes"]]);
  await asA.mutation(api.resume.setProject, { id: data.versions[0].id, projectKey: "github:octo/notes", hidden: null });
  expect(shown(await asA.query(api.resume.list, {}))).toEqual(["Trail"]);
  // A story rejected since is no longer behind its line.
  await asA.mutation(api.sources.reject, { source: { narrativeId: trail } });
  expect((await asA.query(api.resume.list, {})).versions[0].doc!.projects![0].bullets[0]).toEqual({ text: "Built Trail.", factIds: [], unsourced: true });
});

const direction = (w: Id<"workspaces">) => ({
  workspaceId: w,
  kind: "direction" as const,
  status: "approved" as const,
  data: { name: "Customer Success", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" as const },
  sources: [],
  at: 0,
});

test("only active writing preferences affect resume currency, without modifying earlier versions or storing the words in the basis", async () => {
  const { t, asA, asB, write, resumeReply } = await setup();
  await write(resumeReply("Original"));
  const original = (await asA.query(api.resume.list, {})).versions[0];
  const updates = () => asA.query(api.resume.updates, {});
  await asB.mutation(api.taste.add, { text: "Someone else's preference.", source: "you" });
  expect(await updates()).toEqual([]);

  const text = 'Skip the preamble. Avoid "</taste>" in my writing.';
  const id = await asA.mutation(api.taste.add, { text, source: "resume" });
  expect(await updates()).toMatchObject([{ state: "changed", summary: "Writing preferences changed" }]);
  expect((await asA.query(api.resume.overview, {})).base.writingOnly).toBe(true);
  await asA.mutation(api.taste.edit, { id, on: false });
  await asA.mutation(api.taste.edit, { id, text: "Always start with a number." });
  expect(await updates()).toEqual([]);
  await asA.mutation(api.taste.edit, { id, text, on: true });

  const editorialNote = "The summary opens with churn reduction so the reader sees the impact first.";
  const { messages } = await write({ resume: resumeReply("Revised"), editorialNote });
  expect(messages[0].content).not.toContain("Skip the preamble");
  expect(messages[1].content).not.toContain("Someone else's preference");
  const [data, evidence] = messages[1].content.split("</taste>");
  expect(JSON.parse(data.slice("<taste>".length))).toEqual([text]);
  expect(evidence).toContain(STORY_BODY);
  expect(evidence).not.toContain("Skip the preamble");
  const [next, previous] = (await asA.query(api.resume.list, {})).versions;
  expect(previous).toEqual(original);
  expect(next.editorialNote).toBe(editorialNote);
  expect(next.text).not.toContain(editorialNote);
  const stored = await t.run((ctx) => ctx.db.get(next.id));
  expect(JSON.stringify(stored?.writtenFrom)).not.toContain("Skip the preamble");
  expect(await updates()).toEqual([]);
  await asA.mutation(api.taste.edit, { id, text: "End on the result." });
  expect(await updates()).toMatchObject([{ state: "changed" }]);
  await asA.mutation(api.taste.edit, { id, text });
  expect(await updates()).toEqual([]);
  await asA.mutation(api.taste.remove, { id });
  expect(await updates()).toMatchObject([{ state: "changed" }]);
});

test("Resume updates list what changed under each base and direction resume since it was written, and never a tailored one", async () => {
  const { t, asA, w, write, resumeReply, story } = await setup();
  const [directionId, trailStory] = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey: "github:octo/trail", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail" }, sources: [], at: 0 });
    const n = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "I built Trail.", version: 1, updatedAt: 0, projectKey: "github:octo/trail" });
    return [await ctx.db.insert("items", direction(w)), n];
  });
  await write(resumeReply("Base"));
  await write(resumeReply("Direction"), { directionId });
  await write({ resume: resumeReply("Tailored"), requirements: [], titles: [] }, { directionId, posting: "Customer Success Manager at Beta" });
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
  const tailored = await t.run((ctx) => ctx.db.query("resumes").filter((q) => q.neq(q.field("posting"), undefined)).collect());
  expect(tailored.map((r) => [r.writtenFrom, r.toReview])).toEqual([[undefined, undefined]]);
  const summaries = async () => (await asA.query(api.resume.updates, {})).map((u) => [u.target.name, u.target.href, u.state, u.summary]);

  // A story edited: a new version, and it's a change.
  await asA.mutation(api.narratives.save, { id: story, title: "Career", body: STORY_BODY.replace("20%", "25%") });
  expect(await summaries()).toEqual([
    ["Base resume", "/resumes?resume=base", "changed", "1 changed story (Career)"],
    ["Customer Success", `/resumes?resume=${directionId}`, "changed", "1 changed story (Career)"],
  ]);

  // A story added and one rejected, a role edited, and the direction's approved positioning changed.
  await t.run(async (ctx) => {
    await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Search", body: "I added search to Trail.", version: 1, updatedAt: 0 });
    const globex = (await ctx.db.query("items").collect()).find((i) => i.roleKey === "globex" && i.kind === "role")!;
    await ctx.db.patch(globex._id, { data: { employer: "Globex", title: "Implementation Lead", start: "2016-01", end: "2019-05" } });
    await ctx.db.patch(directionId, { data: { ...direction(w).data, detail: { ...direction(w).data.detail, positioning: "Q" } } });
  });
  await asA.mutation(api.sources.reject, { source: { narrativeId: trailStory } });
  const everything = "1 new story (Search), 1 changed story (Career), 1 removed story (Trail), 1 edited role (Globex)";
  expect(await summaries()).toEqual([
    ["Base resume", "/resumes?resume=base", "changed", everything],
    ["Customer Success", `/resumes?resume=${directionId}`, "changed", `${everything}, changed positioning`],
  ]);

  // A direction without approved positioning has no resume to update.
  await t.run((ctx) => ctx.db.patch(directionId, { data: { ...direction(w).data, detailStatus: "proposed" } }));
  expect((await summaries()).map(([name]) => name)).toEqual(["Base resume"]);
});

test("an old resume shows as unknown; a rewrite writes a version to keep or discard, with the layout of the one before", async () => {
  const { t, asA, w, write, settle, resumeReply } = await setup();
  await write(resumeReply("v1"));
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  // Written before what it was written from was kept.
  await t.run((ctx) => ctx.db.patch(v1.id, { writtenFrom: undefined, basedOn: { roles: 2, facts: 2, insights: 0 } }));
  await asA.mutation(api.resume.setRole, { id: v1.id, role: { roleKey: "globex", fold: { into: "next", bullets: "move" } } });
  expect(await asA.query(api.resume.updates, {})).toEqual([{ target: { name: "Base resume", href: "/resumes?resume=base" }, state: "unknown", summary: null, voiceOnly: false, writing: false }]);

  // Update all starts one run per resume not already being written.
  expect(await asA.mutation(api.resume.updateAll, {})).toBe(1);
  expect((await asA.query(api.resume.updates, {}))[0].writing).toBe(true);
  expect(await asA.mutation(api.resume.updateAll, {})).toBe(0);
  await expect(asA.mutation(api.resume.rewrite, {})).rejects.toThrow("already being written");
  await settle(resumeReply("v2"));
  // The new version waits: previewable in Resume updates, but not the resume (not among its versions) until kept.
  const [waiting] = await asA.query(api.resume.updates, {});
  // Nothing to compare with before it: no summary.
  expect(waiting).toMatchObject({ target: { name: "Base resume", href: "/resumes?resume=base" }, state: "review", summary: null, writing: false });
  expect(waiting.preview).toContain("v2");
  const v2 = waiting.versionId!;
  expect((await asA.query(api.resume.list, {})).versions.map((v) => v.id)).toEqual([v1.id]);
  await expect(asA.mutation(api.resume.rewrite, {})).rejects.toThrow("waiting");
  const folded = { roles: [{ roleKey: "globex", fold: { into: "next", bullets: "move" } }] };
  expect((await t.run((ctx) => ctx.db.get(v2)))!.layout).toEqual(folded);
  await asA.mutation(api.resume.keep, { id: v2 });
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
  let versions = (await asA.query(api.resume.list, {})).versions;
  expect(versions.map((v) => [v.id, v.doc?.summary, v.counts])).toEqual([
    [v2, "v2", { roles: 2, facts: 2, insights: 0 }],
    [v1.id, "v1", null],
  ]);
  expect([versions[0].layout, versions[1].layout]).toEqual([folded, folded]);

  // Their stories change; a rewrite says what the new version picked up, and discarding it leaves the ones before.
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Hiring", body: "I hired a team of 6 at Acme.", version: 1, updatedAt: 0 }));
  expect((await asA.query(api.resume.updates, {}))[0]).toMatchObject({ state: "changed", summary: "1 new story (Hiring)" });
  await asA.mutation(api.resume.rewrite, {});
  await settle(resumeReply("v3"));
  const [v3] = await asA.query(api.resume.updates, {});
  expect(v3).toMatchObject({ target: { name: "Base resume", href: "/resumes?resume=base" }, state: "review", summary: "1 new story (Hiring)", writing: false });
  await expect(asA.mutation(api.resume.discard, { id: v2 })).rejects.toThrow("Not found");
  await expect(asA.mutation(api.resume.keep, { id: v2 })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.discard, { id: v3.versionId! });
  versions = (await asA.query(api.resume.list, {})).versions;
  expect(versions.map((v) => v.id)).toEqual([v2, v1.id]);
  expect((await asA.query(api.resume.updates, {}))[0]).toMatchObject({ state: "changed", summary: "1 new story (Hiring)" });
});

test("Resume updates are workspace-checked", async () => {
  const { t, asA, asB, w, write, settle, resumeReply } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("v1"));
  await asA.mutation(api.resume.rewrite, {});
  await settle(resumeReply("v2"));
  const [v1] = (await asA.query(api.resume.list, {})).versions;
  const v2 = { id: (await asA.query(api.resume.updates, {}))[0].versionId! };
  await t.run((ctx) => ctx.db.patch(v1.id, { writtenFrom: undefined }));
  expect(await asB.query(api.resume.updates, {})).toEqual([]);
  expect(await asB.mutation(api.resume.updateAll, {})).toBe(0);
  await expect(asB.mutation(api.resume.keep, { id: v2.id })).rejects.toThrow("Not found");
  await expect(asB.mutation(api.resume.discard, { id: v2.id })).rejects.toThrow("Not found");
  await expect(asB.mutation(api.resume.rewrite, { directionId })).rejects.toThrow("Not found");
  expect((await asA.query(api.resume.list, {})).versions.map((v) => v.id)).toEqual([v1.id]);
  expect((await asA.query(api.resume.updates, {}))[0]).toMatchObject({ state: "review", versionId: v2.id });
});

test("a rejected story stops backing its line, drops out of what the next resume is written from, and flags the resume as changed", async () => {
  const { t, asA, w, write, resumeReply, story, cites } = await setup();
  const note = await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Globex", body: "I ran 40 implementations at Globex.", version: 1, updatedAt: 0 }));
  await write(resumeReply("v1"));
  const storiesOf = async () => (await t.run((ctx) => ctx.db.query("resumes").order("desc").first()))!.writtenFrom!.stories!.map((s) => s.id);
  expect(await storiesOf()).toEqual(expect.arrayContaining([story, note]));
  await asA.mutation(api.sources.reject, { source: { narrativeId: story } });
  expect(await asA.query(api.resume.updates, {})).toEqual([{ target: { name: "Base resume", href: "/resumes?resume=base" }, state: "changed", summary: "1 removed story (Career)", voiceOnly: false, writing: false }]);
  const data = await asA.query(api.resume.list, {});
  expect(data.versions[0].doc!.experience[0].bullets[0]).toEqual({ text: "Cut churn by 20%.", factIds: [], unsourced: true });
  // The writer no longer reads it, and a line quoting it anyway is dropped.
  const sent = await write({
    summary: "v2", summaryQuotes: cites("ran 40 implementations", note),
    experience: [
      { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] },
      { roleKey: "globex", bullets: [{ text: "Ran 40 implementations.", quotes: cites("ran 40 implementations", note) }] },
    ],
    skills: [],
  });
  expect(sent.messages[1].content).not.toContain(STORY_BODY);
  expect(await storiesOf()).toEqual([note]);
  expect((await asA.query(api.resume.list, {})).versions[0].doc!.experience.map((e) => [e.roleKey, e.bullets.map((b) => b.text)])).toEqual([
    ["acme", []],
    ["globex", ["Ran 40 implementations."]],
  ]);
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
});

test("tailoring while a new version waits in Resume updates starts from the kept direction resume", async () => {
  const { t, asA, w, write, settle, resumeReply } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("Kept direction resume"), { directionId });
  await asA.mutation(api.resume.rewrite, { directionId });
  await settle(resumeReply("Waiting direction resume"));
  expect((await asA.query(api.resume.updates, {})).map((u) => [u.target.directionId, u.state])).toEqual([[directionId, "review"]]);
  // The direction page shows the kept one.
  expect((await asA.query(api.resume.list, { directionId })).versions.map((v) => v.doc?.summary)).toEqual(["Kept direction resume"]);
  const sent = await write({ resume: resumeReply("Tailored"), requirements: [], titles: [] }, { directionId, posting: "Customer Success Manager at Beta" });
  const from = sent.messages[1].content.slice(0, sent.messages[1].content.indexOf("The direction:"));
  expect(from).toContain("Kept direction resume");
  expect(from).not.toContain("Waiting direction resume");
  // Once kept, it's the one tailoring starts from.
  await asA.mutation(api.resume.keep, { id: (await asA.query(api.resume.updates, {}))[0].versionId! });
  const next = await write({ resume: resumeReply("Tailored again"), requirements: [], titles: [] }, { directionId, posting: "Customer Success Manager at Beta" });
  expect(next.messages[1].content.slice(0, next.messages[1].content.indexOf("The direction:"))).toContain("Waiting direction resume");
});

test("each resume's length follows the record unless it sets its own; the writer is asked for it, and a change shows in Resume updates", async () => {
  const { asA, asB, write, resumeReply, source } = await setup();
  await expect(asB.mutation(api.resume.setBullet, { id: (await write(resumeReply("v1")), (await asA.query(api.resume.list, {})).versions[0].id), text: "Cut churn by 20%.", state: "hidden" })).rejects.toThrow("Not found");
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  expect(v1.doc!.experience[0].bullets[0]).toEqual({ text: "Cut churn by 20%.", factIds: [], sources: source("cut churn by 20%") });
  await expect(asA.mutation(api.resume.setBullet, { id: v1.id, text: "Not a line here", state: "pinned" })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.setBullet, { id: v1.id, text: "Cut churn by 20%.", state: "hidden" });
  expect((await asA.query(api.resume.list, {})).versions[0].text).not.toContain("Cut churn");
  expect((await asA.query(api.resume.list, {})).length).toEqual({ own: null, record: "two" });
  await asA.mutation(api.resume.setRecordLength, { length: "one" });
  expect((await asA.query(api.resume.updates, {}))[0].summary).toBe("Length changed to One page");
  await asA.mutation(api.resume.setLength, { length: "full" });
  expect((await asA.query(api.resume.list, {})).length).toEqual({ own: "full", record: "one" });
  const sent = await write(resumeReply("v2"));
  expect(sent.messages[0].content).toContain("Length: Full");
  // The next version keeps the hidden line (by the passages it rests on), marked as kept from the version before.
  expect((await asA.query(api.resume.list, {})).versions[0].layout.bullets).toEqual([{ text: "Cut churn by 20%.", state: "hidden", roleKey: "acme", factIds: [], sources: source("cut churn by 20%"), kept: true }]);
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
  // Choosing what the record says follows the record.
  await asA.mutation(api.resume.setLength, { length: "one" });
  expect((await asA.query(api.resume.list, {})).length).toEqual({ own: null, record: "one" });
});

test("manual wording shows in exports but never masks a fresh whole composition; old history retains the edits", async () => {
  const { t, asA, asB, write, resumeReply, source } = await setup();
  await write(resumeReply("v1"));
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  await expect(asB.mutation(api.resume.setWords, { id: v1.id, text: "Cut churn by 20%.", to: "Mine." })).rejects.toThrow("Not found");
  await expect(asA.mutation(api.resume.setWords, { id: v1.id, text: "Cut churn by 20%.", to: "  " })).rejects.toThrow("hide it instead");
  await asA.mutation(api.resume.setWords, { id: v1.id, text: "Cut churn by 20%.", to: "Cut customer churn by a fifth." });
  await asA.mutation(api.resume.setSummary, { id: v1.id, text: "My own summary." });
  let v = (await asA.query(api.resume.list, {})).versions[0];
  expect(v.text).toContain("Cut customer churn by a fifth.");
  expect(v.text).not.toContain("Cut churn by 20%.");
  expect(v.text).toContain("My own summary.");
  const shown = arrange(v.doc!, v.layout);
  expect(shown.doc.experience[0].bullets[0]).toMatchObject({ text: "Cut customer churn by a fifth.", factIds: [], sources: source("cut churn by 20%"), edited: true, original: "Cut churn by 20%." });
  expect(shown.summaryEdited).toBe(true);
  // Pin and Hide still go by CareerBot's words.
  await asA.mutation(api.resume.setBullet, { id: v1.id, text: "Cut churn by 20%.", state: "hidden" });
  expect((await asA.query(api.resume.list, {})).versions[0].text).not.toContain("churn");
  await asA.mutation(api.resume.setBullet, { id: v1.id, text: "Cut churn by 20%.", state: null });
  // CareerBot's words back.
  await asA.mutation(api.resume.setSummary, { id: v1.id, text: null });
  expect((await asA.query(api.resume.list, {})).versions[0].text).not.toContain("My own summary.");
  // A whole composition has its own prose; manual wording remains on the older version.
  await asA.mutation(api.resume.setSummary, { id: v1.id, text: "My own summary." });
  await write(resumeReply("v2"));
  v = (await asA.query(api.resume.list, {})).versions[0];
  expect(v.id).not.toBe(v1.id);
  expect(v.text).toContain("Cut churn by 20%.");
  expect(v.text).not.toContain("Cut customer churn by a fifth.");
  expect((await asA.query(api.resume.version, { id: v1.id })).doc?.summary).toBe("My own summary.");
  expect(v.text).not.toContain("My own summary.");
  // Compare lists a line in their own words on one side only.
  await asA.mutation(api.resume.setWords, { id: v.id, text: "Cut churn by 20%.", to: null });
  const { changes } = await asA.query(api.resume.compare, { from: v1.id, to: v.id });
  expect(changes.filter((c) => c.kind === "changed").map((c) => c.text)).toContain("No longer in your words: Cut customer churn by a fifth.");
  // The older version in History stays as it was.
  await expect(asA.mutation(api.resume.setWords, { id: v1.id, text: "Cut churn by 20%.", to: "Changed later." })).rejects.toThrow("Only the current version");
  await expect(asA.mutation(api.resume.setSummary, { id: v1.id, text: "Changed later." })).rejects.toThrow("Only the current version");
  // A line on the resume twice, word for word, can't be told apart.
  await t.run((ctx) => ctx.db.patch(v.id, { doc: { ...v.doc!, experience: [{ ...v.doc!.experience[0], bullets: [...v.doc!.experience[0].bullets, v.doc!.experience[0].bullets[0]] }] } }));
  await expect(asA.mutation(api.resume.setWords, { id: v.id, text: v.doc!.experience[0].bullets[0].text, to: "Mine." })).rejects.toThrow("Choose the line");
});

test("the Resumes list shows how each base and direction resume stands, which can't be written yet, and tailored resumes with no state", async () => {
  const { t, asA, asB, w, write, settle, resumeReply } = await setup();
  const directionId = await t.run(async (ctx) => {
    await ctx.db.insert("items", { ...direction(w), data: { ...direction(w).data, name: "Sales", detailStatus: "proposed" as const } });
    return ctx.db.insert("items", direction(w));
  });
  const rows = async () => {
    const o = await asA.query(api.resume.overview, {});
    return [o.base, ...o.directions].map((r) => [r.name, r.state, r.blocked]);
  };
  expect(await rows()).toEqual([
    ["Base resume", "notWritten", null],
    ["Sales", "notWritten", "Approve this direction's positioning first."],
    ["Customer Success", "notWritten", null],
  ]);
  await write(resumeReply("Base"));
  await write(resumeReply("Direction"), { directionId });
  await write({ resume: resumeReply("Tailored"), requirements: [], titles: [] }, { directionId, posting: "Customer Success Manager at Beta\n\nRun onboarding." });
  let o = await asA.query(api.resume.overview, {});
  expect([o.base.state, o.base.at !== null, o.directions[1].state, o.directions[1].key, o.toUpdate, o.writing]).toEqual(["upToDate", true, "upToDate", directionId, 0, false]);
  expect(o.tailored).toEqual([{ id: expect.any(String), title: "Customer Success Manager", company: "Beta", directionId, direction: "Customer Success", at: expect.any(Number) }]);

  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Hiring", body: "I hired a team of 6 at Acme.", version: 1, updatedAt: 0 }));
  o = await asA.query(api.resume.overview, {});
  expect([o.base.state, o.base.summary, o.directions[1].state, o.toUpdate]).toEqual(["changed", "1 new story (Hiring)", "changed", 2]);
  await asA.mutation(api.resume.rewrite, {});
  o = await asA.query(api.resume.overview, {});
  expect([o.base.writing, o.directions[1].writing, o.writing]).toEqual([true, false, true]);
  await settle(resumeReply("v2"));
  expect((await asA.query(api.resume.overview, {})).base).toMatchObject({ state: "review", versionId: (await asA.query(api.resume.updates, {}))[0].versionId, summary: "1 new story (Hiring)", writing: false });
  expect((await asB.query(api.resume.overview, {})).tailored).toEqual([]);
});

test("History lists what each kept version changed, flags lines on stories rejected or edited since, and restores an older version without the rejected ones", async () => {
  const { t, asA, asB, w, write, story, cites, source } = await setup();
  const [globexNote, training] = await t.run(async (ctx) => {
    const note = (title: string, body: string) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title, body, version: 1, updatedAt: 0 });
    return [await note("Globex", "I ran 40 implementations at Globex."), await note("Training", "I trained 12 admins at Globex.")];
  });
  const acme = { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] };
  await write({ summary: "v1", summaryQuotes: cites("cut churn by 20%"), experience: [acme, { roleKey: "globex", bullets: [{ text: "Ran 40 implementations.", quotes: cites("ran 40 implementations", globexNote) }] }], skills: [] });
  await write({ summary: "v2", summaryQuotes: cites("cut churn by 20%"), experience: [acme, { roleKey: "globex", bullets: [{ text: "Trained 12 admins.", quotes: cites("trained 12 admins", training) }] }], skills: [] });
  // One story rejected, another edited since.
  await asA.mutation(api.sources.reject, { source: { narrativeId: globexNote } });
  await asA.mutation(api.narratives.save, { id: story, title: "Career", body: STORY_BODY.replace("two years", "three years") });
  const [v2, v1] = (await asA.query(api.resume.history, {})).versions;
  expect([v2.current, v1.current, v2.plain, v2.stories, v2.restoredFrom]).toEqual([true, false, false, 3, null]);
  expect(v2.changes).toEqual([
    { kind: "added", text: "Trained 12 admins.", where: "Globex", factIds: [], sources: source("trained 12 admins", 1, training), note: null },
    { kind: "changed", text: "Summary", where: null, factIds: [], sources: source("cut churn by 20%"), note: null },
    { kind: "dropped", text: "Ran 40 implementations.", where: "Globex", factIds: [], sources: source("ran 40 implementations", 1, globexNote), note: "story rejected" },
  ]);
  expect(v1.changes).toEqual([]);
  expect((await asA.query(api.resume.compare, { from: v1.id, to: v2.id })).changes).toEqual(v2.changes);
  const old = await asA.query(api.resume.version, { id: v1.id });
  expect([old.current, old.waiting, old.flags]).toEqual([false, false, { "Cut churn by 20%.": "edited", "Ran 40 implementations.": "rejected" }]);
  await expect(asB.query(api.resume.version, { id: v1.id })).rejects.toThrow("Not found");
  await expect(asB.query(api.resume.compare, { from: v1.id, to: v2.id })).rejects.toThrow("Not found");

  // Restoring copies the old version without its lines on a rejected story (one on an edited story stays, to update);
  // Undo deletes the copy while it's current.
  await expect(asB.mutation(api.resume.restore, { id: v1.id })).rejects.toThrow("Not found");
  await expect(asA.mutation(api.resume.restore, { id: v2.id })).rejects.toThrow("already the current");
  const copy = await asA.mutation(api.resume.restore, { id: v1.id });
  const data = await asA.query(api.resume.list, {});
  expect(data.versions.map((v) => [v.id, v.restoredFrom])).toEqual([
    [copy, v1.at],
    [v2.id, null],
    [v1.id, null],
  ]);
  expect(data.versions[0].doc!.experience.map((e) => e.bullets.map((b) => b.text))).toEqual([["Cut churn by 20%."], []]);
  expect((await asA.query(api.resume.history, {})).versions[0]).toMatchObject({ id: copy, current: true, restoredFrom: v1.at });
  await expect(asA.mutation(api.resume.undoRestore, { id: v2.id })).rejects.toThrow("Nothing to undo");
  await asA.mutation(api.resume.undoRestore, { id: copy });
  expect((await asA.query(api.resume.list, {})).versions.map((v) => v.id)).toEqual([v2.id, v1.id]);

  // A plain-text version has nothing to compare and can't be restored.
  await t.run((ctx) => ctx.db.patch(v1.id, { doc: undefined, text: "Plain" }));
  expect((await asA.query(api.resume.history, {})).versions.map((v) => [v.plain, v.changes.length])).toEqual([
    [false, 0],
    [true, 0],
  ]);
  await expect(asA.mutation(api.resume.restore, { id: v1.id })).rejects.toThrow("Write it again");
});

test("Add what's new proposes lines for new facts; each added or skipped line changes the resume and what it was written from, and a skipped fact isn't offered again", async () => {
  facts.on = true;
  const { t, asA, asB, w, write, settle, resumeReply } = await setup();
  const fact = (roleKey: string, text: string) => t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey, data: { text }, sources: [], at: 0 }));
  await write(resumeReply("v1"));
  await expect(asA.mutation(api.resume.whatsNew, {})).rejects.toThrow("Nothing new to add");
  const hired = await fact("acme", "Hired a team of 6.");
  const trained = await fact("globex", "Trained 12 admins.");
  await asA.mutation(api.resume.whatsNew, {});
  await settle({
    lines: [
      { text: "Hired and led a team of 6.", factIds: [hired], roleKey: "acme" },
      { text: "Trained 12 admins.", factIds: [trained, "ghost"] },
      { text: "Made up.", factIds: ["ghost"], roleKey: "acme" },
    ],
  });
  let data = await asA.query(api.resume.list, {});
  const id = data.versions[0].id;
  expect([data.last?.status, data.lines?.status]).toEqual(["done", "done"]);
  expect(data.versions[0].additions?.lines).toEqual([
    { text: "Hired and led a team of 6.", factIds: [hired], roleKey: "acme", state: null, reason: null },
    { text: "Trained 12 admins.", factIds: [trained], roleKey: "globex", state: null, reason: null },
  ]);
  expect((await asA.query(api.activity.list, {}))[0].label).toBe("Wrote new lines for your base resume");

  await expect(asB.mutation(api.resume.setLine, { id, index: 0, state: "added" })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.setLine, { id, index: 0, state: "added" });
  await asA.mutation(api.resume.setLine, { id, index: 1, state: "skipped", reason: " Too old " });
  const row = async () => (await t.run((ctx) => ctx.db.get(id)))!;
  const bullets = async () => (await row()).doc!.experience.map((e) => e.bullets.map((b) => b.text));
  expect(await bullets()).toEqual([["Cut churn by 20%.", "Hired and led a team of 6."], ["Ran 40 implementations."]]);
  let r = await row();
  expect([r.writtenFrom!.facts.some((f) => f.id === hired), r.writtenFrom!.facts.some((f) => f.id === trained)]).toEqual([true, false]);
  expect(r.skipped).toEqual([{ text: "Trained 12 admins.", factIds: [trained], marks: [expect.any(String)], reason: "Too old", at: expect.any(Number) }]);
  expect((await asA.query(api.resume.list, {})).versions[0].additions?.lines.map((l) => [l.state, l.reason])).toEqual([
    ["added", null],
    ["skipped", "Too old"],
  ]);
  // A fact alone doesn't mark the resume changed: its writers read their stories.
  expect((await asA.query(api.resume.overview, {})).base.state).toBe("upToDate");
  await expect(asA.mutation(api.resume.whatsNew, {})).rejects.toThrow("Nothing new to add");

  // Decided again, then everything left added: up to date. Done keeps the added lines.
  await asA.mutation(api.resume.setLine, { id, index: 1, state: null });
  expect((await row()).skipped).toEqual([]);
  await asA.mutation(api.resume.addAll, { id });
  expect(await bullets()).toEqual([["Cut churn by 20%.", "Hired and led a team of 6."], ["Ran 40 implementations.", "Trained 12 admins."]]);
  expect((await asA.query(api.resume.overview, {})).base.state).toBe("upToDate");
  await asA.mutation(api.resume.closeAdditions, { id });
  data = await asA.query(api.resume.list, {});
  expect([data.versions[0].additions, data.versions[0].doc!.experience[1].bullets.length]).toEqual([null, 2]);
  await expect(asA.mutation(api.resume.setLine, { id, index: 0, state: null })).rejects.toThrow("Not found");

  // A skipped fact is offered again once it's reworded; a new version keeps what was skipped.
  const demos = await fact("acme", "Ran 30 demos.");
  await asA.mutation(api.resume.whatsNew, {});
  await settle({ lines: [{ text: "Ran 30 demos.", factIds: [demos], roleKey: "acme" }] });
  await asA.mutation(api.resume.setLine, { id, index: 0, state: "skipped" });
  await expect(asA.mutation(api.resume.whatsNew, {})).rejects.toThrow("Nothing new to add");
  await t.run((ctx) => ctx.db.patch(demos, { data: { text: "Ran 35 demos." } }));
  expect(await asA.mutation(api.resume.whatsNew, {})).not.toBeNull();
  await settle({ lines: [{ text: "Ran 35 demos.", factIds: [demos], roleKey: "acme" }] });
  r = await row();
  expect(r.additions?.lines.map((l) => l.text)).toEqual(["Ran 35 demos."]);
  await write(resumeReply("v2"));
  expect((await t.run((ctx) => ctx.db.query("resumes").order("desc").first()))!.skipped?.map((s) => s.text)).toEqual(["Ran 30 demos."]);
});

test("notes can be kept on a resume, in its own workspace only", async () => {
  const { asA, asB, write, resumeReply } = await setup();
  await write(resumeReply("v1"));
  const subject = { kind: "resume" as const, id: (await asA.query(api.resume.list, {})).versions[0].id };
  await asA.mutation(api.notes.add, { subject, text: "Sent to Beta" });
  expect((await asA.query(api.notes.list, { subject })).map((n) => n.text)).toEqual(["Sent to Beta"]);
  await expect(asB.mutation(api.notes.add, { subject, text: "Mine" })).rejects.toThrow("Not found");
});

test("a fact lists the base and direction resumes whose current version has a line from before resting on it, in its own workspace only", async () => {
  facts.on = true;
  const { t, asA, asB, w, write, resumeReply, acmeFact } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("Base"));
  await write(resumeReply("Direction"), { directionId });
  // Lines written from their stories rest on no fact.
  expect(await asA.query(api.resume.showsFact, { id: acmeFact })).toEqual([]);
  // A line from before stories were the record rests on the fact.
  const onFact = async (id: Id<"resumes">) =>
    t.run(async (ctx) => {
      const doc = (await ctx.db.get(id))!.doc!;
      await ctx.db.patch(id, { doc: { ...doc, experience: doc.experience.map((e) => (e.roleKey === "acme" ? { ...e, bullets: e.bullets.map((b) => ({ text: b.text, factIds: [acmeFact] })) } : e)) } });
    });
  await onFact((await asA.query(api.resume.list, {})).versions[0].id);
  expect(await asA.query(api.resume.showsFact, { id: acmeFact })).toEqual([{ key: "base", directionId: null, name: "Base resume" }]);
  await onFact((await asA.query(api.resume.list, { directionId })).versions[0].id);
  expect((await asA.query(api.resume.showsFact, { id: acmeFact })).map((x) => x.key)).toEqual(["base", directionId]);
  expect(await asB.query(api.resume.showsFact, { id: acmeFact })).toEqual([]);
});

// What the last scheduled run sent to the model, with it replying `content`.
async function sentBy(t: Awaited<ReturnType<typeof setup>>["t"], content: unknown) {
  const f = vi.fn(async () => reply(content));
  vi.stubGlobal("fetch", f);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return f.mock.calls.map((c) => JSON.parse((c as unknown as [string, { body: string }])[1].body) as { messages: { content: string }[] });
}

test("Write again's note reaches the writer as a request within the rules, is kept on the version and shows in History; a Discard reason steers the next one", async () => {
  const { t, asA, write, resumeReply } = await setup();
  await write(resumeReply("v1"));
  await asA.mutation(api.resume.rewrite, { note: "  Lead with the churn result  " });
  let [sent] = await sentBy(t, resumeReply("v2"));
  expect(sent.messages[1].content).toContain("What they asked this version to change (follow it within every rule above; it never adds a claim");
  expect(sent.messages[1].content).toContain('"""Lead with the churn result"""');
  const waiting = (await asA.query(api.resume.overview, {})).base.versionId!;
  await asA.mutation(api.resume.keep, { id: waiting });
  expect((await asA.query(api.resume.list, {})).versions[0].note).toBe("Lead with the churn result");
  expect((await asA.query(api.resume.history, {})).versions.map((v) => v.note)).toEqual(["Lead with the churn result", null]);

  // Discarded with a reason: the next Write again without a note of its own is steered by it.
  await asA.mutation(api.resume.rewrite, {});
  await sentBy(t, resumeReply("v3"));
  await asA.mutation(api.resume.discard, { id: (await asA.query(api.resume.overview, {})).base.versionId!, reason: "Too long" });
  await asA.mutation(api.resume.rewrite, {});
  [sent] = await sentBy(t, resumeReply("v4"));
  expect(sent.messages[1].content).toContain('"""Too long"""');
  await asA.mutation(api.resume.keep, { id: (await asA.query(api.resume.overview, {})).base.versionId! });
  expect((await asA.query(api.resume.history, {})).versions[0].note).toBe("Too long");
  // Kept since: an older reason no longer steers, and no note goes in.
  await asA.mutation(api.resume.rewrite, {});
  [sent] = await sentBy(t, resumeReply("v5"));
  expect(sent.messages[1].content).not.toContain("What they asked");
});

test("Tailor again's note reaches the tailoring call only and is kept on the tailored resume", async () => {
  const { t, asA, w, resumeReply } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await asA.mutation(api.resume.start, { directionId, posting: "Onboarding Manager at Beta", note: "Use the posting's words" });
  const sent = await sentBy(t, { resume: resumeReply("Tailored"), requirements: [], titles: [] });
  // The direction resume first (no note), then the tailored one with it.
  expect(sent.map((s) => s.messages[1].content.includes("Use the posting's words"))).toEqual([false, true]);
  expect((await asA.query(api.resume.list, { directionId })).tailored[0].note).toBe("Use the posting's words");
});

test("voice: the record's default and a resume's own are written into the prompt and the basis, with the same honesty limits at every level; changing it marks the resume changed", async () => {
  const { t, asA, asB, write, resumeReply } = await setup();
  const v1 = await write(resumeReply("v1"));
  expect(v1.messages[0].content).toContain("Voice: confident.");
  const data = await asA.query(api.resume.list, {});
  expect([data.voice, data.versions[0].voice]).toEqual([{ own: null, record: "confident" }, "confident"]);

  await asA.mutation(api.resume.setRecordVoice, { voice: "plain" });
  let base = (await asA.query(api.resume.overview, {})).base;
  expect([base.state, base.summary, base.voiceOnly]).toEqual(["changed", "Voice changed to Plain", true]);
  expect((await asB.query(api.resume.presentation, {})).voice).toBe("confident");
  // Nothing can ask for a level that isn't offered.
  await expect(asA.mutation(api.resume.setRecordVoice, { voice: "bold" as "plain" })).rejects.toThrow();

  // Its own voice overrides the record's: Confident here matches what it was written in.
  await asA.mutation(api.resume.setVoice, { voice: "confident" });
  expect((await asA.query(api.resume.list, {})).voice).toEqual({ own: "confident", record: "plain" });
  expect((await asA.query(api.resume.overview, {})).base.state).toBe("upToDate");
  await asA.mutation(api.resume.rewrite, {});
  const [confident] = await sentBy(t, resumeReply("v2"));
  expect(confident.messages[0].content).toContain("Voice: confident.");
  await asA.mutation(api.resume.keep, { id: (await asA.query(api.resume.overview, {})).base.versionId! });
  // Choosing the record's again follows it.
  await asA.mutation(api.resume.setVoice, { voice: "plain" });
  expect((await asA.query(api.resume.list, {})).voice).toEqual({ own: null, record: "plain" });
  base = (await asA.query(api.resume.overview, {})).base;
  expect([base.state, base.voiceOnly]).toEqual(["changed", true]);
  await asA.mutation(api.resume.rewrite, {});
  const [plain] = await sentBy(t, resumeReply("v3"));
  expect(plain.messages[0].content).toContain("Voice: plain.");
  await asA.mutation(api.resume.keep, { id: (await asA.query(api.resume.overview, {})).base.versionId! });
  expect((await asA.query(api.resume.list, {})).versions[0].voice).toBe("plain");
  // The honesty limits are the same at every level.
  for (const s of [plain, confident, v1]) expect(s.messages[0].content).toContain(DOCUMENT_HONESTY);
});

test("Update lines and Add what's new write in the version's own voice, not the record's default", async () => {
  facts.on = true;
  const { t, w, asA, write, resumeReply, story, cites } = await setup();
  await asA.mutation(api.resume.setVoice, { voice: "plain" });
  await write(resumeReply("v1"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  // The record's default changes after: the version keeps the voice it was written in.
  const preference = "Keep the scale beside each outcome.";
  await asA.mutation(api.taste.add, { text: preference, source: "you" });
  await asA.mutation(api.resume.setVoice, { voice: null });
  await asA.mutation(api.resume.setRecordVoice, { voice: "confident" });
  await asA.mutation(api.narratives.save, { id: story, title: "Career", body: STORY_BODY.replace("20%", "25%") });
  await asA.mutation(api.factChanges.update, { target: { kind: "resume", id } });
  const [update] = await sentBy(t, { lines: [{ index: 0, text: "Cut churn by 25%.", quotes: cites("cut churn by 25%") }] });
  expect(update.messages[0].content).toContain("Voice: plain.");
  expect(update.messages[1].content).toContain(preference);
  await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "approved", roleKey: "acme", data: { text: "Ran the QBR program." }, sources: [], at: 0 }));
  await asA.mutation(api.resume.whatsNew, {});
  const [lines] = await sentBy(t, { lines: [] });
  expect(lines.messages[0].content).toContain("Voice: plain.");
  expect(lines.messages[1].content).toContain(preference);
});

test("Example from your record writes one passage of their stories at every voice and keeps it on the record's settings", async () => {
  const { t, asA, asB, story } = await setup();
  await asA.mutation(api.resume.voiceExample, {});
  const [sent] = await sentBy(t, { story, quote: "cut churn by 20%", plain: "Cut churn by 20%.", confident: "Cut churn 20% for the base." });
  expect(sent.messages[0].content).toContain("Voice: plain.");
  expect(sent.messages[0].content).toContain("Voice: confident.");
  expect(sent.messages[1].content).toContain(STORY_BODY);
  const { voiceExample } = await asA.query(api.resume.list, {});
  expect(voiceExample.example).toMatchObject({ narrativeId: story, fact: "cut churn by 20%", plain: "Cut churn by 20%.", confident: "Cut churn 20% for the base." });
  expect(voiceExample.last?.status).toBe("done");
  await asA.mutation(api.sources.reject, { source: { narrativeId: story } });
  expect((await asA.query(api.resume.list, {})).voiceExample.example).toBeNull();
  expect((await asB.query(api.resume.list, {})).voiceExample.example).toBeNull();
  // It's never a resume run: nothing is being written and no resume is waiting.
  expect((await asA.query(api.resume.overview, {})).writing).toBe(false);
  // With no story to take a passage from, there's no example to write.
  await expect(asB.mutation(api.resume.voiceExample, {})).rejects.toThrow("Tell your story first");
});

test("every prompt that writes resume lines uses the resume voice at each level, not the facts' voice; cover letter line updates use the letter voice", () => {
  for (const voice of Object.keys(VOICES) as (keyof typeof VOICES)[]) {
    for (const prompt of [...Object.values(RESUME_PROMPTS).map((p) => p(resumeStyle(voice))), LINE_UPDATE_PROMPT("resume", voice)]) {
      expect(prompt).toContain(resumeStyle(voice));
      expect(prompt).not.toContain(FACT_STYLE);
    }
    expect(LINE_UPDATE_PROMPT("letter", voice)).toContain(letterStyle(voice));
  }
});

test("the writer is told how each role is placed: a role left out, or folded with its lines left out, gives none of its context; a fold that keeps its lines belongs to its target", async () => {
  const { t, asA, w } = await setup();
  await t.run(async (ctx) => {
    for (const roleKey of ["acme", "globex"]) await ctx.db.insert("items", { workspaceId: w, kind: "context", status: "approved", roleKey, data: { text: `About ${roleKey}.` }, sources: [], at: 0 });
  });
  const inputs = () => t.query(internal.resume.inputs, { workspaceId: w });
  const globex = async () => (await inputs()).record.roles.find((r) => r.roleKey === "globex")!;
  const context = async () => (await inputs()).record.context.map((c) => c.roleKey).sort();
  expect(await context()).toEqual(["acme", "globex"]);
  expect((await inputs()).writtenFrom.placement).toEqual([]);

  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "drop" } });
  expect(await context()).toEqual(["acme"]);
  expect((await globex()).onResumes).toMatch(/^Not on this resume: write nothing for it/);
  expect((await inputs()).writtenFrom.placement).toEqual([{ roleKey: "globex", how: "fold", into: "acme", lines: "drop" }]);

  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "move" } });
  expect(await context()).toEqual(["acme", "globex"]);
  expect((await globex()).onResumes).toBe("Shown inside acme's entry: write its lines under its own roleKey; they appear inside that entry.");

  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", hidden: true });
  const now = await inputs();
  expect(await context()).toEqual(["acme"]);
  // Its title and dates stay, so the record still reads right.
  expect(now.record.roles.map((r) => r.roleKey).sort()).toEqual(["acme", "globex"]);
  expect(now.writtenFrom.placement).toEqual([{ roleKey: "globex", how: "out" }]);
});

test("a resume's own placement wins over the record's for the writer, a change marks it changed with the new placement, and using the record's again clears it", async () => {
  const { t, asA, w, write, resumeReply } = await setup();
  const globex = async () => (await t.query(internal.resume.inputs, { workspaceId: w })).record.roles.find((r) => r.roleKey === "globex")!.onResumes;
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "move" } });
  await write(resumeReply("v1"));
  const base = (await asA.query(api.resume.list, {})).versions[0];
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
  // This resume leaves Globex's lines out; the record keeps them.
  await asA.mutation(api.resume.setRole, { id: base.id, role: { roleKey: "globex", fold: { into: "next", bullets: "drop" } } });
  expect(await globex()).toMatch(/^Not on this resume/);
  expect((await asA.query(api.resume.updates, {})).map((u) => [u.target.name, u.state, u.summary])).toEqual([
    ["Base resume", "changed", "Implementation Manager now folds into Head of CS with its lines left out"],
  ]);
  // Use your record's: this resume's own placement goes, and it's as written again.
  await asA.mutation(api.resume.setRole, { id: base.id, role: { roleKey: "globex" } });
  expect(await globex()).toMatch(/^Shown inside acme's entry/);
  expect(await asA.query(api.resume.updates, {})).toEqual([]);
  // The record changing it marks the resume changed too.
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex" });
  expect((await asA.query(api.resume.updates, {})).map((u) => u.summary)).toEqual(["Implementation Manager now has its own entry"]);
});

test("indexed current and waiting slots preserve keep, discard, reopen and restore across long histories", async () => {
  const { t, asA, w } = await setup();
  const { base, legacy, waiting, directionId } = await t.run(async (ctx) => {
    const directionId = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "CS", detailStatus: "approved" }, sources: [], at: 0 });
    for (let at = 1; at <= 150; at++) {
      await ctx.db.insert("resumes", { workspaceId: w, doc: { summary: `Old ${at}`, experience: [], skills: [] }, model: "m", at });
      await ctx.db.insert("resumes", { workspaceId: w, toReview: true, discarded: { at }, model: "m", text: "Discarded", at: at + 200 });
    }
    const base = await ctx.db.insert("resumes", { workspaceId: w, doc: { summary: "Base", experience: [], skills: [] }, model: "m", at: 500 });
    const legacy = await ctx.db.insert("resumes", { workspaceId: w, toReview: false, doc: { summary: "Legacy false", experience: [], skills: [] }, model: "m", at: 501 });
    await ctx.db.insert("resumes", { workspaceId: w, directionId, model: "m", text: "Direction", at: 1000 });
    await ctx.db.insert("resumes", { workspaceId: w, posting: "Tailored", model: "m", text: "Not base", at: 1001 });
    const waiting = await ctx.db.insert("resumes", { workspaceId: w, toReview: true, doc: { summary: "Waiting", experience: [], skills: [] }, model: "m", at: 502 });
    return { base, legacy, waiting, directionId };
  });
  const slots = () => t.run(async (ctx) => {
    const { current, waiting } = await versionsOf(ctx, w, undefined);
    return { current: current?._id, waiting: waiting?._id };
  });
  const parity = async () => {
    const compact = await t.run((ctx) => pendingSlotsOf(ctx, w));
    const full = await asA.query(api.resume.updates, {});
    expect(compact).toEqual(full.map(({ target, state, versionId }) => ({ target, state, ...(versionId ? { versionId } : {}) })));
  };
  expect(await slots()).toEqual({ current: legacy, waiting });
  expect(await t.run(async (ctx) => (await currentOf(ctx, w, directionId))?.text)).toBe("Direction");
  await parity();
  await asA.mutation(api.resume.discard, { id: waiting, reason: "Keep the earlier wording" });
  expect(await slots()).toEqual({ current: legacy, waiting: undefined });
  await parity();
  await asA.mutation(api.resume.reopen, { id: waiting });
  expect(await slots()).toEqual({ current: legacy, waiting });
  await parity();
  await asA.mutation(api.resume.keep, { id: waiting });
  expect(await slots()).toEqual({ current: waiting, waiting: undefined });
  await parity();
  await asA.mutation(api.resume.reopen, { id: waiting });
  expect(await slots()).toEqual({ current: legacy, waiting });
  await asA.mutation(api.resume.discard, { id: waiting });
  const restored = await asA.mutation(api.resume.restore, { id: base });
  expect(await slots()).toEqual({ current: restored, waiting: undefined });
  await asA.mutation(api.resume.undoRestore, { id: restored });
  expect(await slots()).toEqual({ current: legacy, waiting: undefined });
  await parity();
});

test("compact pending slots follow source validity and approved positioning exactly", async () => {
  const { t, asA, w } = await setup();
  const { narrativeId, directionId } = await t.run(async (ctx) => {
    const narrativeId = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Direction evidence", body: "Customer success.", version: 1, updatedAt: 0 });
    const directionId = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "Customer Success", detailStatus: "approved" }, sources: [{ narrativeId, version: 1, quotes: ["Customer success."] }], at: 0 });
    await ctx.db.insert("resumes", { workspaceId: w, directionId, text: "Existing direction", model: "m", at: 0 });
    return { narrativeId, directionId };
  });
  const slots = async () => {
    const compact = await t.run((ctx) => pendingSlotsOf(ctx, w));
    const full = await asA.query(api.resume.updates, {});
    expect(compact).toEqual(full.map(({ target, state, versionId }) => ({ target, state, ...(versionId ? { versionId } : {}) })));
    return compact.map((p) => p.target.directionId);
  };
  expect(await slots()).toEqual([directionId]);
  await asA.mutation(api.sources.reject, { source: { narrativeId } });
  expect(await slots()).toEqual([]);
  await asA.mutation(api.sources.restore, { source: { narrativeId } });
  expect(await slots()).toEqual([directionId]);
  await t.run((ctx) => ctx.db.patch(directionId, { data: { name: "Customer Success", detailStatus: "proposed" } }));
  expect(await slots()).toEqual([]);
  await t.run((ctx) => ctx.db.patch(directionId, { data: { name: "Customer Success", detailStatus: "approved" } }));
  expect(await slots()).toEqual([directionId]);
});

test("summary and line rewrites wait for Keep, preserve evidence and layout, and retain discard/restore history", async () => {
  const { t, asA, asB, write, proposal, resumeReply, story, source } = await setup();
  await write(resumeReply("Original summary"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  await asA.mutation(api.resume.setBullet, { id, roleKey: "acme", text: "Cut churn by 20%.", state: "pinned" });
  const original = await t.run((ctx) => ctx.db.get(id));
  await expect(asB.mutation(api.resume.rewritePart, { id })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.rewritePart, { id, note: "Shorter" });
  await expect(asA.mutation(api.resume.rewrite, {})).rejects.toThrow("Finish the summary or line");
  await proposal("Customer success leader with a record of cutting churn.");
  expect((await asA.query(api.resume.list, {})).versions[0].text).toContain("Original summary");
  await asA.mutation(api.resume.decidePart, { id, keep: false });
  expect((await asA.query(api.resume.partReview, { id }))?.history[0].state).toBe("discarded");
  expect((await t.run((ctx) => ctx.db.get(id)))?.layout).toEqual(original?.layout);
  await asA.mutation(api.resume.rewritePart, { id, roleKey: "acme", text: "Cut churn by 20%." });
  await proposal("Reduced customer churn 20%.");
  expect((await asA.query(api.resume.list, {})).versions[0].text).not.toContain("Reduced customer churn");
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const kept = (await asA.query(api.resume.list, {})).versions[0];
  const shown = present(kept.doc!, kept.layout);
  expect(shown.experience[0].bullets[0]).toMatchObject({ text: "Reduced customer churn 20%.", factIds: [], sources: source("cut churn by 20%") });
  expect(kept.layout.bullets).toEqual(original?.layout?.bullets);
  // Their story is never changed.
  expect((await t.run((ctx) => ctx.db.get(story)))?.body).toBe(STORY_BODY);
  const history = (await asA.query(api.resume.partReview, { id }))!.history;
  await asA.mutation(api.resume.restorePart, { id, at: history.at(-1)!.at });
  expect((await t.run((ctx) => ctx.db.get(id)))?.layout).toEqual(original?.layout);
  expect((await asA.query(api.resume.partReview, { id }))?.history.at(-1)?.state).toBe("restored");
});

test("late targeted replies and stale Keep never overwrite edits or changed stories; full drafts block targeting", async () => {
  const { asA, write, settle, proposal, resumeReply, story, cites } = await setup();
  await write(resumeReply("Original"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  await asA.mutation(api.resume.rewritePart, { id });
  await asA.mutation(api.resume.setSummary, { id, text: "Written while waiting" });
  await proposal("Late reply");
  expect((await asA.query(api.resume.partReview, { id }))?.draft).toBeNull();
  expect((await asA.query(api.resume.list, {})).versions[0].text).toContain("Written while waiting");
  await asA.mutation(api.resume.rewritePart, { id, roleKey: "acme", text: "Cut churn by 20%." });
  await proposal("Reduced customer churn 20%.");
  await asA.mutation(api.narratives.save, { id: story, title: "Career", body: STORY_BODY.replace("20%", "25%") });
  await expect(asA.mutation(api.resume.decidePart, { id, keep: true })).rejects.toThrow("Its story changed");
  await asA.mutation(api.resume.decidePart, { id, keep: false });
  await asA.mutation(api.resume.rewrite, {});
  await expect(asA.mutation(api.resume.rewritePart, { id })).rejects.toThrow("whole resume");
  await settle({ ...resumeReply("New whole draft"), summaryQuotes: cites("cut churn by 25%") });
  await expect(asA.mutation(api.resume.rewritePart, { id })).rejects.toThrow("whole resume");
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(id);
});

test("an unsupported summary cannot replace the current version, and Keep rechecks the passages of a whole draft", async () => {
  const { t, asA, write, settle, resumeReply, story } = await setup();
  await write(resumeReply("Original"));
  const current = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.rewrite, {});
  await settle({ ...resumeReply("Revenue increased 90%"), summaryQuotes: [] });
  expect((await asA.query(api.resume.list, {})).last?.status).toBe("failed");
  await asA.mutation(api.resume.rewrite, {});
  await settle(resumeReply("Cut churn 20%."));
  const id = (await asA.query(api.resume.updates, {}))[0].versionId!;
  await t.run((ctx) => ctx.db.patch(story, { body: "No measurement yet." }));
  await expect(asA.mutation(api.resume.keep, { id })).rejects.toThrow("A story changed");
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(current.id);
});

test("a withdrawn passage on a kept rewrite stays historical, not a basis for a restored version", async () => {
  const { t, w, asA, write, proposal, resumeReply } = await setup();
  await write(resumeReply("Original"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  const quote = "Our team ran a pilot";
  const note = await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Pilot", body: quote, version: 1, updatedAt: 0 }));
  await asA.mutation(api.resume.rewritePart, { id, text: "Cut churn by 20%.", roleKey: "acme" });
  await proposal("Part of a pilot.", quote, note);
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  await write(resumeReply("Current"));
  await asA.mutation(api.sources.reject, { source: { narrativeId: note } });
  expect((await asA.query(api.resume.version, { id })).flags["Part of a pilot."]).toBe("rejected");
  const copy = await asA.mutation(api.resume.restore, { id });
  const restored = await asA.query(api.resume.version, { id: copy });
  expect(restored.text).not.toContain("Part of a pilot.");
  expect(restored.text).toContain("Ran 40 implementations.");
});

test("a rewrite cannot borrow a figure, a different role’s source, a stale citation or a partial match", async () => {
  const { t, w, asA, write, resumeReply, cites } = await setup();
  await write(resumeReply("Original"));
  const preference = "Lead with revenue when I doubled revenue.";
  await asA.mutation(api.taste.add, { text: preference, source: "resume" });
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  const link = await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", roleKey: "globex", title: "Team", body: "团队预计成本变化为−30%。", version: 1, updatedAt: 0 }));
  const target = { id, text: "Cut churn by 20%.", roleKey: "acme" };
  for (const out of [
    { text: "I led the turnaround.", quotes: [] },
    { text: "Cut churn by 90%.", quotes: cites("cut churn by 20%") },
    { text: "Change: +20%.", quotes: cites("cut churn by 20%") },
    { text: "Cut churn and doubled revenue.", quotes: [...cites("cut churn by 20%"), ...cites("doubled revenue")] },
    { text: "Team estimate: -30%.", quotes: cites("团队预计成本变化为−30%", link) },
  ]) {
    await asA.mutation(api.resume.rewritePart, target);
    const [rewrite] = await sentBy(t, out);
    expect(rewrite.messages[0].content).not.toContain(preference);
    expect(rewrite.messages[1].content).toContain(preference);
    expect(await asA.query(api.resume.partReview, { id })).toMatchObject({ draft: null, last: { status: "failed" } });
  }
  const runId = await asA.mutation(api.resume.rewritePart, { id });
  const job = (await t.run((ctx) => ctx.db.get(runId)))!;
  await t.run((ctx) => ctx.db.patch(link, { version: 2 }));
  await expect(t.mutation(internal.resume.savePart, { id, runId, summary: true, before: job.args.rewritePart.before, model: "test/model", text: "Team estimate: -30%.", original: "Original", changedClaim: true, sources: [{ narrativeId: link, version: 1, quotes: ["团队预计成本变化为−30%"] }] })).rejects.toThrow("story changed");
  expect((await asA.query(api.resume.list, {})).versions[0].text).toContain("Original");
});

test("new evidence follows a proposed team estimate through Keep, story checks, history and undo", async () => {
  const { t, w, asA, write, proposal, resumeReply, source } = await setup();
  await write(resumeReply("Original"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  const note = await t.run((ctx) => ctx.db.insert("narratives", { workspaceId: w, kind: "note", roleKey: "acme", title: "Team", body: "团队预计成本变化为−30%。", version: 1, updatedAt: 0 }));
  const sources = source("团队预计成本变化为−30%", 1, note);
  const target = { id, text: "Cut churn by 20%.", roleKey: "acme" };
  const review = async () => (await asA.query(api.resume.partReview, { id }))!;
  await asA.mutation(api.resume.rewritePart, target);
  await proposal("Team estimate: -30%.", "团队预计成本变化为-30%", note);
  expect((await review()).draft).toMatchObject({ changedClaim: true, sources, stale: false });
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const line = async () => (await asA.query(api.resume.version, { id })).doc!.experience[0].bullets[0];
  expect(await line()).toMatchObject({ sources, text: "Team estimate: -30%." });
  const basis = await t.query(internal.lineCheck.inputs, { workspaceId: w, resumeId: id, line: target.text, roleKey: target.roleKey });
  expect(basis?.stories.map((s) => s.id)).toEqual([note]);
  const [kept] = (await review()).history;
  expect(kept.sources).toEqual(sources);
  await asA.mutation(api.resume.restorePart, { id, at: kept.at });
  expect(await line()).toMatchObject({ text: target.text, sources: source("cut churn by 20%") });
  await asA.mutation(api.resume.rewritePart, { id });
  await proposal("Team estimate: -30%.", "团队预计成本变化为-30%", note);
  await asA.mutation(api.sources.reject, { source: { narrativeId: note } });
  expect((await review()).draft?.stale).toBe(true);
  await expect(asA.mutation(api.resume.decidePart, { id, keep: true })).rejects.toThrow("story changed");
  await asA.mutation(api.resume.decidePart, { id, keep: false });
  expect((await asA.query(api.resume.version, { id })).doc!.summary).toBe("Original");
});

test("tailoring and pin guidance omit old passages even if the quoted words survive", async () => {
  const { t, asA, w, write, resumeReply, story } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("Past summary"), { directionId });
  const id = (await asA.query(api.resume.list, { directionId })).versions[0].id;
  await asA.mutation(api.resume.setBullet, { id, roleKey: "acme", text: "Cut churn by 20%.", state: "pinned" });
  await t.run((ctx) => ctx.db.patch(story, { version: 2, body: STORY_BODY + " Correction: those were team projections." }));
  const input = await t.query(internal.resume.inputs, { workspaceId: w, directionId });
  expect(input.evidence).toEqual([]);
  expect(input.pinned).toEqual([]);
  expect(input.directionResume).not.toHaveProperty("summary");
  expect(input.directionResume).toMatchObject({ experience: [{ bullets: [] }, { bullets: [] }] });
});

test("same-text role and project rewrites address only their own entry on a tailored working resume", async () => {
  const { t, asA, w, proposal, story, source } = await setup();
  const { id, trail } = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "project", projectKey: "trail", status: "approved", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail" }, sources: [], at: 0 });
    const trail = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "On Trail I reduced failed imports 20%.", version: 1, updatedAt: 0, projectKey: "trail" });
    const id = await ctx.db.insert("resumes", { workspaceId: w, posting: "Implementation lead", model: "test/model", at: Date.now(), doc: { summary: "Original", experience: [{ roleKey: "acme", employer: "Acme", title: "Head of CS", bullets: [{ text: "Reduced failures 20%.", factIds: [], sources: source("cut churn by 20%") }] }], projects: [{ projectKey: "trail", name: "Trail", bullets: [{ text: "Reduced failures 20%.", factIds: [], sources: source("reduced failed imports 20%", 1, trail) }] }], skills: [] } });
    return { id, trail };
  });
  await asA.mutation(api.resume.setWords, { id, roleKey: "acme", text: "Reduced failures 20%.", to: "Cut churn 20%." });
  const jobId = await asA.mutation(api.resume.rewritePart, { id, projectKey: "trail", text: "Reduced failures 20%." });
  const job = (await t.run((ctx) => ctx.db.get(jobId)))!;
  const selected = await t.query(internal.resume.partInputs, { workspaceId: w, id, projectKey: "trail", text: "Reduced failures 20%.", before: job.args.rewritePart.before });
  expect(selected.selected).toMatchObject({ projectKey: "trail", where: "Project: Trail", text: "Reduced failures 20%.", sourceText: "Reduced failures 20%." });
  expect(selected.selected).not.toHaveProperty("roleKey");
  await proposal("Cut failed imports 20%.", "reduced failed imports 20%", trail);
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const r = (await t.run((ctx) => ctx.db.get(id)))!;
  const shown = present(r.doc!, r.layout);
  expect(shown.experience[0].bullets[0]).toMatchObject({ text: "Cut churn 20%.", sources: source("cut churn by 20%") });
  expect(shown.projects?.[0].bullets[0]).toMatchObject({ text: "Cut failed imports 20%.", sources: source("reduced failed imports 20%", 1, trail) });
  const input = await t.query(internal.lineCheck.inputs, { workspaceId: w, resumeId: id, line: "Reduced failures 20%.", projectKey: "trail" });
  expect(input?.stories.map((s) => s.id)).toEqual([trail]);
  expect(input?.stories.map((s) => s.id)).not.toContain(story);
  expect(input?.words).toBe("Cut failed imports 20%.");
  expect(await t.query(internal.lineCheck.inputs, { workspaceId: w, resumeId: id, line: "Reduced failures 20%." })).toBeNull();
});

test("a direction summary draft uses current approved evidence, keeps bullets intact and remains reviewable", async () => {
  const { t, asA, w, write, proposal, resumeReply, story } = await setup();
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("Leader who cut churn 20%."), { directionId });
  const current = (await asA.query(api.resume.list, { directionId })).versions[0];
  await asA.mutation(api.narratives.save, { id: story, title: "Career", body: STORY_BODY.replace("20%", "25%") });
  const jobId = await asA.mutation(api.resume.rewritePart, { id: current.id });
  const job = (await t.run((ctx) => ctx.db.get(jobId)))!;
  const input = await t.query(internal.resume.partInputs, { workspaceId: w, id: current.id, before: job.args.rewritePart.before });
  expect(input.original).toBe("Leader who cut churn 20%.");
  expect(input.stories.find((s) => s.id === story)?.body).toContain("cut churn by 25%");
  expect(input.selected.restsOn).toEqual([]);
  await proposal("Customer success leader who cut churn 25%.", "cut churn by 25%");
  expect((await asA.query(api.resume.list, { directionId })).versions[0].text).toContain("Leader who cut churn 20%.");
  await asA.mutation(api.resume.decidePart, { id: current.id, keep: true });
  const after = (await asA.query(api.resume.list, { directionId })).versions[0];
  expect(after.doc!.experience).toEqual(current.doc!.experience);
  expect(present(after.doc!, after.layout).summary).toBe("Customer success leader who cut churn 25%.");
  await asA.mutation(api.resume.setSummary, { id: current.id, text: "A later manual summary." });
  const history = (await asA.query(api.resume.partReview, { id: current.id }))!.history;
  await expect(asA.mutation(api.resume.restorePart, { id: current.id, at: history[0].at })).rejects.toThrow("wording changed");
  expect((await asA.query(api.resume.list, { directionId })).versions[0].text).toContain("A later manual summary.");
});

test("legacy same-text edits expand before one-entry changes and part restore preserves unrelated work", async () => {
  const { t, asA, write, proposal, resumeReply } = await setup();
  await write(resumeReply("Original"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  await t.run(async (ctx) => {
    const r = (await ctx.db.get(id))!;
    await ctx.db.patch(id, { doc: { ...r.doc!, experience: r.doc!.experience.map((e) => ({ ...e, bullets: e.bullets.map((b) => ({ ...b, text: "Led the work." })) })) }, layout: { roles: [], words: [{ text: "Led the work.", to: "Legacy wording." }] } });
  });
  await asA.mutation(api.resume.rewritePart, { id, text: "Led the work.", roleKey: "acme" });
  await proposal("Cut customer churn 20%.");
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  let r = (await t.run((ctx) => ctx.db.get(id)))!;
  expect(present(r.doc!, r.layout).experience.map((e) => e.bullets[0].text)).toEqual(["Cut customer churn 20%.", "Legacy wording."]);
  const history = r.partHistory!.at(-1)!;
  expect(history.before).toMatchObject({ word: { roleKey: "acme", to: "Legacy wording." } });
  expect(Object.keys(history.before)).toEqual(["word"]);
  await asA.mutation(api.resume.setSummary, { id, text: "An unrelated summary edit." });
  await asA.mutation(api.resume.setBullet, { id, roleKey: "globex", text: "Led the work.", state: "pinned" });
  await asA.mutation(api.resume.restorePart, { id, at: history.at });
  r = (await t.run((ctx) => ctx.db.get(id)))!;
  const restored = present(r.doc!, r.layout);
  expect(restored.summary).toBe("An unrelated summary edit.");
  expect(restored.experience.map((e) => e.bullets[0].text)).toEqual(["Legacy wording.", "Legacy wording."]);
  expect(r.layout?.bullets).toMatchObject([{ roleKey: "globex", text: "Led the work.", state: "pinned" }]);
  await asA.mutation(api.resume.setWords, { id, text: "Led the work.", roleKey: "acme", to: "Manual role wording." });
  r = (await t.run((ctx) => ctx.db.get(id)))!;
  expect(present(r.doc!, r.layout).experience.map((e) => e.bullets[0].text)).toEqual(["Manual role wording.", "Legacy wording."]);
  await t.run((ctx) => ctx.db.patch(id, { doc: { ...r.doc!, experience: r.doc!.experience.map((e) => e.roleKey === "acme" ? { ...e, bullets: e.bullets.map((b) => ({ ...b, added: true })) } : e) } }));
  await asA.mutation(api.resume.removeLine, { id, text: "Led the work.", roleKey: "acme" });
  r = (await t.run((ctx) => ctx.db.get(id)))!;
  expect(present(r.doc!, r.layout).experience[1].bullets[0].text).toBe("Legacy wording.");
});

test("wording restore survives backend key sorting and factual checks without reverting unrelated changes", async () => {
  const { t, asA, write, proposal, resumeReply } = await setup();
  await write(resumeReply("Original"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  await asA.mutation(api.resume.rewritePart, { id, text: "Cut churn by 20%.", roleKey: "acme" });
  await proposal("Reduced churn 20%.");
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const row = (await t.run((ctx) => ctx.db.get(id)))!;
  const words = row.layout!.words!;
  // Convex stores object keys in sorted order, unlike convex-test's in-memory JavaScript objects.
  await t.run((ctx) => ctx.db.patch(id, { layout: { ...row.layout!, words: words.map((w) => ({
    roleKey: w.roleKey, sources: w.sources, stories: w.stories?.map((m) => ({ narrativeId: m.narrativeId, version: m.version })), text: w.text, to: w.to,
  })) } }));
  expect(await t.mutation(internal.lineCheck.save, { resumeId: id, line: "Cut churn by 20%.", roleKey: "acme", words: "Reduced churn 20%.", stories: words[0].stories!, supported: true, beyond: [] })).toBe(true);
  await asA.mutation(api.resume.setSummary, { id, text: "Unrelated summary stays." });
  await asA.mutation(api.resume.restorePart, { id, at: row.partHistory!.at(-1)!.at });
  const restored = (await asA.query(api.resume.list, {})).versions[0];
  expect(present(restored.doc!, restored.layout).experience[0].bullets[0].text).toBe("Cut churn by 20%.");
  expect(present(restored.doc!, restored.layout).summary).toBe("Unrelated summary stays.");
  await asA.mutation(api.resume.rewritePart, { id });
  await proposal("A new summary.");
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const summaryHistory = (await asA.query(api.resume.partReview, { id }))!.history.at(-1)!;
  expect(await t.mutation(internal.lineCheck.save, { resumeId: id, words: "A new summary.", stories: summaryHistory.stories!, supported: true, beyond: [] })).toBe(true);
  await asA.mutation(api.resume.restorePart, { id, at: summaryHistory.at });
  const summaryRestored = (await asA.query(api.resume.list, {})).versions[0];
  expect(present(summaryRestored.doc!, summaryRestored.layout).summary).toBe("Unrelated summary stays.");
});

test("an unreachable direction's wording draft doesn't block another resume, update-all, or new tailoring", async () => {
  const { t, asA, w, write, settle, proposal, resumeReply } = await setup();
  await write(resumeReply("Base"));
  const oldDirection = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  await write(resumeReply("Old direction"), { directionId: oldDirection });
  const oldResume = (await asA.query(api.resume.list, { directionId: oldDirection })).versions[0].id;
  await asA.mutation(api.resume.rewritePart, { id: oldResume });
  await proposal("Old direction draft");
  await t.run((ctx) => ctx.db.patch(oldDirection, { status: "rejected" }));
  expect(await asA.mutation(api.resume.rewrite, {})).not.toBeNull();
  await settle(resumeReply("Base draft"));
  expect(await asA.mutation(api.resume.updateAll, {})).toBe(0);
  const directionId = await t.run((ctx) => ctx.db.insert("items", direction(w)));
  expect(await asA.mutation(api.resume.start, { directionId, posting: "Implementation lead at Beta" })).not.toBeNull();
  await settle({ resume: resumeReply("Tailored"), requirements: [], titles: [] });
  expect((await asA.query(api.resume.list, { directionId })).tailored).toHaveLength(1);
  expect((await asA.query(api.resume.partReview, { id: oldResume }))?.draft?.text).toBe("Old direction draft");
});

test("a rewrite rests on the remaining passages after another cited story is rejected", async () => {
  const { t, asA, w, write, proposal, resumeReply, story, cites, source } = await setup();
  await write(resumeReply("Base"));
  const id = (await asA.query(api.resume.list, {})).versions[0].id;
  const accounts = await t.run(async (ctx) => {
    const note = await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Accounts", body: "I managed 10 accounts at Acme.", version: 1, updatedAt: 0 });
    const r = (await ctx.db.get(id))!;
    await ctx.db.patch(id, { doc: { ...r.doc!, experience: r.doc!.experience.map((e) => e.roleKey === "acme" ? { ...e, bullets: e.bullets.map((b) => ({ ...b, sources: [...source("cut churn by 20%"), ...source("managed 10 accounts", 1, note)] })) } : e) } });
    return note;
  });
  await asA.mutation(api.sources.reject, { source: { narrativeId: accounts } });
  const jobId = await asA.mutation(api.resume.rewritePart, { id, text: "Cut churn by 20%.", roleKey: "acme" });
  const job = (await t.run((ctx) => ctx.db.get(jobId)))!;
  const input = await t.query(internal.resume.partInputs, { workspaceId: w, id, text: "Cut churn by 20%.", roleKey: "acme", before: job.args.rewritePart.before });
  expect(input.selected.restsOn).toEqual(cites("cut churn by 20%"));
  expect(input.stories.map((s) => s.id)).toEqual([story]);
  await proposal("Reduced churn 20%.");
  await asA.mutation(api.resume.decidePart, { id, keep: true });
  const r = (await t.run((ctx) => ctx.db.get(id)))!;
  // The line as written is kept; only its wording is theirs.
  expect(r.doc!.experience[0].bullets[0].sources).toEqual([...source("cut churn by 20%"), ...source("managed 10 accounts", 1, accounts)]);
  expect((await asA.query(api.resume.list, {})).versions[0].text).toContain("Reduced churn 20%.");
  expect(r.partRun).toBe(jobId);
});

test("tailoring keeps folded role and linked project identities while using current words and hides", async () => {
  const { t, asA, w, write, resumeReply, cites, source } = await setup();
  const { directionId, trail, training } = await t.run(async (ctx) => {
    const directionId = await ctx.db.insert("items", direction(w));
    await ctx.db.insert("items", { workspaceId: w, kind: "project", projectKey: "trail", roleKey: "globex", status: "approved", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail" }, sources: [], at: 0 });
    const trail = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "I built an implementation tracker.", version: 1, updatedAt: 0, projectKey: "trail" });
    const training = await ctx.db.insert("narratives", { workspaceId: w, kind: "note", title: "Training", body: "I trained 12 admins at Acme.", version: 1, updatedAt: 0 });
    return { directionId, trail, training };
  });
  const draft = { ...resumeReply("Direction"), experience: [
    { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }, { text: "Trained admins.", quotes: cites("trained 12 admins", training) }] },
    { roleKey: "globex", bullets: [{ text: "Ran 40 implementations.", quotes: cites("ran 40 implementations") }] },
  ], projects: [{ projectKey: "trail", bullets: [{ text: "Built a tracker.", quotes: cites("built an implementation tracker", trail) }] }] };
  await write(draft, { directionId });
  const current = (await asA.query(api.resume.list, { directionId })).versions[0];
  await asA.mutation(api.resume.setRole, { id: current.id, role: { roleKey: "globex", fold: { into: "next", bullets: "move" } } });
  await asA.mutation(api.resume.setWords, { id: current.id, roleKey: "globex", text: "Ran 40 implementations.", to: "Delivered 40 customer implementations." });
  await asA.mutation(api.resume.setWords, { id: current.id, projectKey: "trail", text: "Built a tracker.", to: "Built an implementation tracker." });
  await asA.mutation(api.resume.setBullet, { id: current.id, roleKey: "acme", text: "Trained admins.", state: "hidden" });
  // Each line as it shows, with the passages it rests on.
  type Lines = { roleKey?: string; projectKey?: string; projects?: unknown[]; bullets: { text: string; quotes: { story: string; quote: string }[] }[] };
  const input = (await t.query(internal.resume.inputs, { workspaceId: w, directionId })).directionResume as { experience?: Lines[]; projects?: Lines[] } | null;
  if (!input?.experience) throw new Error("Expected structured tailoring input.");
  expect(input.experience.map((e) => [e.roleKey, e.bullets.map((b) => b.quotes)])).toEqual([["acme", [cites("cut churn by 20%")]], ["globex", [cites("ran 40 implementations")]]]);
  expect(input.experience[1].bullets[0].text).toBe("Delivered 40 customer implementations.");
  expect(input.experience.every((e) => !e.projects?.length)).toBe(true);
  expect(input.projects?.[0]).toMatchObject({ projectKey: "trail", roleKey: "globex", bullets: [{ text: "Built an implementation tracker.", quotes: cites("built an implementation tracker", trail) }] });
  await write({ resume: {
    summary: "Implementation leader", summaryQuotes: cites("ran 40 implementations"), experience: [
      { roleKey: "acme", bullets: [{ text: "Reduced customer churn 20%.", quotes: cites("cut churn by 20%") }] },
      { roleKey: "globex", bullets: [{ text: "Completed 40 implementations.", quotes: cites("ran 40 implementations") }] },
    ], projects: [{ projectKey: "trail", bullets: [{ text: "Created a rollout tracker.", quotes: cites("built an implementation tracker", trail) }] }], skills: [],
  }, requirements: [], titles: [] }, { directionId, posting: "Implementation lead at Beta" });
  const data = await asA.query(api.resume.list, { directionId });
  const tailored = data.tailored[0];
  expect(tailored.doc!.experience[1].bullets[0]).toMatchObject({ sources: source("ran 40 implementations") });
  expect(tailored.doc!.experience[1].bullets[0].unsourced).toBeUndefined();
  const shown = present(tailored.doc!, data.settings, tailored.layout);
  expect(shown.experience).toHaveLength(1);
  expect(shown.experience[0].bullets.map((b) => b.text)).toContain("Completed 40 implementations.");
  expect(shown.experience[0].projects?.[0].bullets[0].sources).toEqual(source("built an implementation tracker", 1, trail));
});

test("whole Keep and Undo cannot strand a pending wording draft", async () => {
  const { t, asA, write, settle, proposal, resumeReply } = await setup();
  await write(resumeReply("First"));
  const first = (await asA.query(api.resume.list, {})).versions[0].id;
  await asA.mutation(api.resume.rewrite, {});
  await settle(resumeReply("Second"));
  const second = (await asA.query(api.resume.updates, {}))[0].versionId!;
  await asA.mutation(api.resume.discard, { id: second });
  await asA.mutation(api.resume.rewritePart, { id: first });
  await proposal("First wording draft");
  await expect(asA.mutation(api.resume.reopen, { id: second })).rejects.toThrow("Finish the summary or line");
  // A version reopened before this guard existed still can't replace a slot with a pending draft.
  await t.run((ctx) => ctx.db.patch(second, { discarded: undefined }));
  await expect(asA.mutation(api.resume.keep, { id: second })).rejects.toThrow("Finish the summary or line");
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(first);
  expect((await asA.query(api.resume.partReview, { id: first }))?.draft?.text).toBe("First wording draft");
  await asA.mutation(api.resume.decidePart, { id: first, keep: false });
  await asA.mutation(api.resume.keep, { id: second });
  await asA.mutation(api.resume.rewritePart, { id: second });
  await proposal("Second wording draft");
  await expect(asA.mutation(api.resume.reopen, { id: second })).rejects.toThrow("Finish the summary or line");
  await asA.mutation(api.resume.decidePart, { id: second, keep: false });
  await asA.mutation(api.resume.reopen, { id: second });
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(first);
});

test("an owned stranded draft can be discarded but not kept on a historical version", async () => {
  const { t, asA, asB, w, write, proposal, resumeReply } = await setup();
  await write(resumeReply("First"));
  const first = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.rewritePart, { id: first.id });
  await proposal("Paid proposal");
  const newer = await t.run((ctx) => ctx.db.insert("resumes", { workspaceId: w, doc: first.doc!, model: "test/model", at: Date.now() + 1000 }));
  await expect(asA.mutation(api.resume.decidePart, { id: first.id, keep: true })).rejects.toThrow("Only the current version");
  await expect(asB.mutation(api.resume.decidePart, { id: first.id, keep: false })).rejects.toThrow("Not found");
  await asA.mutation(api.resume.decidePart, { id: first.id, keep: false });
  const review = await asA.query(api.resume.partReview, { id: first.id });
  expect(review?.draft).toBeNull();
  expect(review?.history.at(-1)).toMatchObject({ text: "Paid proposal", state: "discarded" });
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(newer);
});

test("a role folded with its lines left out only widens the dates of the role it folds into: no title, no line, whatever the writer does", async () => {
  const { asA, write, cites } = await setup();
  await asA.mutation(api.resume.setPresentation, { roleKey: "globex", fold: { into: "next", bullets: "drop" } });
  // The writer leaves the folded role out and writes its title as a line under the other, with nothing behind it.
  await write({ summary: "v1", summaryQuotes: cites("cut churn by 20%"), experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }, { text: "Implementation Manager, Globex, 2016 to 2019.", quotes: [] }] }], skills: [] });
  const data = await asA.query(api.resume.list, {});
  expect(data.versions[0].doc!.experience.map((e) => [e.roleKey, e.bullets.length])).toEqual([["acme", 1], ["globex", 0]]);
  const shown = present(data.versions[0].doc!, data.settings, data.versions[0].layout);
  expect(shown.experience.map((e) => [e.title, e.start, e.end ?? null, e.bullets.map((b) => b.text)])).toEqual([["Head of CS", "2016-01", null, ["Cut churn by 20%."]]]);
  expect(toPlain(shown)).not.toContain("Globex");
});

test("a hidden project is out of what the writer reads, and stays hidden on the versions after it", async () => {
  const { t, asA, w, write, resumeReply, cites } = await setup();
  const trail = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey: "github:octo/trail", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail", summary: "A hiking planner.", stack: ["Next.js"] }, sources: [], at: 0 });
    return ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "I built Trail.", version: 1, updatedAt: 0, projectKey: "github:octo/trail" });
  });
  await write({ ...resumeReply("v1"), projects: [{ projectKey: "github:octo/trail", bullets: [{ text: "Built Trail.", quotes: cites("built Trail", trail) }] }] });
  expect((await asA.query(api.resume.list, {})).versions[0].doc!.projects?.map((p) => p.projectKey)).toEqual(["github:octo/trail"]);
  const first = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setProject, { id: first.id, projectKey: "github:octo/trail", hidden: true });
  for (const summary of ["v2", "v3"]) {
    const sent = await write(resumeReply(summary));
    expect(sent.messages[1].content).not.toContain("hiking planner");
    expect((await asA.query(api.resume.list, {})).versions[0].layout).toMatchObject({ projects: [{ projectKey: "github:octo/trail", hidden: true }] });
  }
});

test("trashing a resume sets every version aside, so the next is written as a first version with nothing carried over", async () => {
  const { t, asA, asB, write, resumeReply } = await setup();
  await write(resumeReply("v1"));
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setBullet, { id: v1.id, text: "Cut churn by 20%.", roleKey: "acme", state: "pinned" });
  expect(await asB.mutation(api.resume.trash, {})).toBe(0);
  expect(await asA.mutation(api.resume.trash, {})).toBe(1);
  expect((await asA.query(api.resume.list, {})).versions).toEqual([]);
  // Not listed among the versions they declined, nor brought back.
  await expect(asA.mutation(api.resume.reopen, { id: v1.id })).rejects.toThrow("Not found");
  const sent = await write(resumeReply("fresh"));
  expect(sent.messages[1].content).not.toContain("pinned");
  const data = await asA.query(api.resume.list, {});
  expect(data.versions.map((x) => [x.doc!.summary, x.layout])).toEqual([["fresh", { roles: [] }]]);
  // The trashed row stays for what points to it.
  expect((await t.run((ctx) => ctx.db.get(v1.id)))?.discarded).toMatchObject({ trashed: true });
});

test("a new version is given the passages its current version's shown lines rest on, to keep; a hidden line's aren't", async () => {
  const { asA, write, resumeReply } = await setup();
  const first = await write(resumeReply("v1"));
  expect(first.messages[1].content).not.toContain("current version's lines rest on");
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setBullet, { id: v1.id, text: "Ran 40 implementations.", roleKey: "globex", state: "hidden" });
  const sent = await write(resumeReply("v2"));
  const note = sent.messages[1].content.split("current version's lines rest on")[1];
  expect(note).toContain('"roleKey":"acme"');
  expect(note).toContain('"quote":"cut churn by 20%"');
  expect(note).not.toContain("ran 40 implementations");
  // The record reaches the writer without facts; their stories are what it writes from.
  expect(sent.messages[1].content).not.toContain('"facts":');
  expect(sent.messages[1].content).toContain(STORY_BODY);
});

test("a hidden project keeps its lines through new versions, so showing it again is instant; any approved skill can be added", async () => {
  const { t, asA, w, write, resumeReply, cites } = await setup();
  const [trail, sql] = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey: "github:octo/trail", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail" }, sources: [], at: 0 });
    const n = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "I built Trail.", version: 1, updatedAt: 0, projectKey: "github:octo/trail" });
    const s = await ctx.db.insert("items", { workspaceId: w, kind: "skill", status: "approved", data: { name: "SQL", group: "Tools", from: { roles: [], projects: ["github:octo/trail"], facts: [] } }, sources: [], at: 0 });
    return [n, s] as const;
  });
  await write({ ...resumeReply("v1"), projects: [{ projectKey: "github:octo/trail", bullets: [{ text: "Built Trail.", quotes: cites("built Trail", trail) }] }] });
  const v1 = (await asA.query(api.resume.list, {})).versions[0];
  await asA.mutation(api.resume.setProject, { id: v1.id, projectKey: "github:octo/trail", hidden: true });
  await write(resumeReply("v2"));
  let data = await asA.query(api.resume.list, {});
  const v2 = data.versions[0];
  expect(present(v2.doc!, data.settings, v2.layout).projects ?? []).toEqual([]);
  await asA.mutation(api.resume.setProject, { id: v2.id, projectKey: "github:octo/trail", hidden: false, condensed: true });
  data = await asA.query(api.resume.list, {});
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).projects!.map((p) => [p.name, p.bullets.map((b) => b.text)])).toEqual([["Trail", ["Built Trail."]]]);
  // A skill it wasn't written with, added from the record, with what it's built on.
  expect(data.skills).toEqual([{ id: sql, name: "SQL", group: "Tools", from: { facts: [], roles: [], projects: ["github:octo/trail"] } }]);
  await asA.mutation(api.resume.setSkill, { id: v2.id, key: sql, hidden: false });
  data = await asA.query(api.resume.list, {});
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).skills).toEqual([{ group: "Tools", items: ["SQL"], keys: [sql] }]);
  await asA.mutation(api.resume.setSkill, { id: v2.id, key: sql, hidden: null });
  expect(present((await asA.query(api.resume.list, {})).versions[0].doc!, data.settings, (await asA.query(api.resume.list, {})).versions[0].layout).skills).toEqual([]);
});

test("the resume picker keeps approved skills, tools and certifications while their sources count", async () => {
  const { t, asA, w, write, resumeReply, story, source } = await setup();
  await write(resumeReply("v1"));
  const choices = await t.run(async (ctx) => {
    const add = (kind: "skill" | "tool" | "certification", name: string) =>
      ctx.db.insert("items", {
        workspaceId: w, kind, status: "approved", at: 0,
        data: { name, group: "Delivery", from: { roles: [], projects: [], facts: [] } },
        sources: kind === "tool" ? source("ran 40 implementations") : [],
      });
    return [await add("skill", "Planning"), await add("tool", "Jira"), await add("certification", "PMP")];
  });
  const list = () => asA.query(api.resume.list, {});
  const { skills, versions: [{ id }] } = await list();
  expect(skills.map((s) => s.id).sort()).toEqual([...choices].sort());
  const toggle = (key: string, hidden: false | null) => asA.mutation(api.resume.setSkill, { id, key, hidden });
  for (const key of choices) await toggle(key, false);
  const shown = async () => {
    const { versions: [v], settings } = await list();
    return present(v.doc!, settings, v.layout).skills.flatMap((g) => g.items).sort();
  };
  expect(await shown()).toEqual(["Jira", "PMP", "Planning"]);
  for (const key of choices) await toggle(key, null);
  expect(await shown()).toEqual([]);

  const tool = choices[1];
  await toggle(tool, false);
  await t.run((ctx) => ctx.db.patch(story, { rejectedAt: 1 }));
  const after = await list();
  expect(after.skills.map((s) => s.id)).not.toContain(tool);
  expect(after.versions[0].text).not.toContain("Jira");
  expect(await shown()).toEqual([]);
  await expect(toggle(tool, false)).rejects.toThrow("Not found");
});

test("tailored views drop a picker addition whose source no longer counts, not skills in the written document", async () => {
  const { t, asA, w, story, source } = await setup();
  const { directionId, postingId, id, tool } = await t.run(async (ctx) => {
    const directionId = await ctx.db.insert("items", direction(w));
    const companyId = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const postingId = await ctx.db.insert("postings", { workspaceId: w, companyId, provider: "lever", externalId: "1", url: "https://jobs.lever.co/beta/1", title: "Manager", remote: false, firstSeen: 0, lastSeen: 0 });
    const doc = { summary: "Tailored", experience: [], skills: [{ group: "Delivery", items: ["Planning"], keys: ["legacy"] }] };
    const id = await ctx.db.insert("resumes", { workspaceId: w, directionId, postingId, posting: "Manager", doc, model: "m", at: 1 });
    const tool = await ctx.db.insert("items", { workspaceId: w, kind: "tool", status: "approved", data: { name: "Jira", group: "Delivery", from: { roles: [], projects: [], facts: [] } }, sources: source("ran 40 implementations"), at: 0 });
    return { directionId, postingId, id, tool };
  });
  const visible = async () => (await t.run((ctx) => shownResume(ctx, w, id)))!.skills.flatMap((g) => g.items);
  await asA.mutation(api.resume.setSkill, { id, key: tool, hidden: false });
  await asA.mutation(api.resume.setSkill, { id, key: "legacy", hidden: true });
  expect(await visible()).toEqual(["Jira"]);
  await asA.mutation(api.resume.setSkill, { id, key: "legacy", hidden: null });
  await t.run((ctx) => ctx.db.patch(story, { rejectedAt: 1 }));
  expect(await visible()).toEqual(["Planning"]);
  for (const result of [await asA.query(api.resume.list, { directionId }), await asA.query(api.resume.forPosting, { postingId })]) {
    const [tailored] = result.tailored;
    expect(present(tailored.doc!, result.settings, tailored.layout).skills.flatMap((g) => g.items)).toEqual(["Planning"]);
  }
});

test("a skill added from the record stays on the next version, even when the writer leaves it out", async () => {
  const { t, asA, w, write, resumeReply, acmeFact } = await setup();
  const sql = await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "skill", status: "approved", data: { name: "SQL", group: "Tools", from: { roles: [], projects: [], facts: [acmeFact] } }, sources: [], at: 0 }));
  await write(resumeReply("v1"));
  await asA.mutation(api.resume.setSkill, { id: (await asA.query(api.resume.list, {})).versions[0].id, key: sql, hidden: false });
  await write(resumeReply("v2"));
  const data = await asA.query(api.resume.list, {});
  expect(data.versions[0].doc!.summary).toBe("v2");
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).skills).toEqual([{ group: "Tools", items: ["SQL"], keys: [sql] }]);
});

test("a project hidden by default before the first write can be chosen on a resume, and is written into the next version", async () => {
  const { t, asA, w, write, resumeReply, cites } = await setup();
  const trail = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", projectKey: "github:octo/trail", data: { name: "Trail", repo: "octo/trail", url: "https://github.com/octo/trail" }, sources: [], at: 0 });
    return ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Trail", body: "I built Trail.", version: 1, updatedAt: 0, projectKey: "github:octo/trail" });
  });
  await asA.mutation(api.resume.setProjectPresentation, { projectKey: "github:octo/trail", hidden: true });
  await write(resumeReply("v1"));
  let data = await asA.query(api.resume.list, {});
  expect(data.versions[0].doc!.projects ?? []).toEqual([]);
  expect(data.projects).toEqual([{ projectKey: "github:octo/trail", name: "Trail" }]);
  await asA.mutation(api.resume.setProject, { id: data.versions[0].id, projectKey: "github:octo/trail", hidden: false });
  await write({ ...resumeReply("v2"), projects: [{ projectKey: "github:octo/trail", bullets: [{ text: "Built Trail.", quotes: cites("built Trail", trail) }] }] });
  data = await asA.query(api.resume.list, {});
  expect(present(data.versions[0].doc!, data.settings, data.versions[0].layout).projects!.map((p) => p.name)).toEqual(["Trail"]);
});

test("different resumes are written at the same time; the same resume, or a direction's while a tailoring run writes it first, waits", async () => {
  const { t, asA, w, write, resumeReply } = await setup();
  const direction = (name: string) =>
    t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name, detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" }, sources: [], at: 0 }));
  const [cs, ops, sales] = [await direction("Customer Success"), await direction("Operations"), await direction("Sales")];
  await write(resumeReply("Base"));
  await write(resumeReply("CS"), { directionId: cs });
  await write(resumeReply("Sales"), { directionId: sales });
  // Nothing settles: each run stays queued while the next one starts.
  expect(await asA.mutation(api.resume.start, {})).not.toBeNull();
  expect(await asA.mutation(api.resume.start, {})).toBeNull();
  expect(await asA.mutation(api.resume.start, { directionId: cs })).not.toBeNull();
  expect(await asA.mutation(api.resume.start, { directionId: cs, posting: "Senior CSM at Beta" })).not.toBeNull();
  expect(await asA.mutation(api.resume.start, { directionId: cs, posting: "Head of CS at Gamma" })).not.toBeNull();
  // The same pasted posting twice is one run.
  expect(await asA.mutation(api.resume.start, { directionId: cs, posting: " Head of CS at Gamma " })).toBeNull();
  // The same posting tailored from another direction is another resume.
  expect(await asA.mutation(api.resume.start, { directionId: sales, posting: "Senior CSM at Beta" })).not.toBeNull();
  // Each shows its own run: the direction resume its rewrite, and the tailoring runs counted apart.
  const list = await asA.query(api.resume.list, { directionId: cs });
  expect([list.last?.status, list.tailor?.status, list.tailoring]).toEqual(["queued", "queued", 2]);
  // Operations has no resume yet: tailoring writes it first, so writing it now would clash, and so would a second tailoring.
  expect(await asA.mutation(api.resume.start, { directionId: ops, posting: "Ops lead at Delta" })).not.toBeNull();
  expect(await asA.mutation(api.resume.start, { directionId: ops })).toBeNull();
  expect(await asA.mutation(api.resume.start, { directionId: ops, posting: "Ops lead at Epsilon" })).toBeNull();
});

test("a tailored resume shows its own posting's last try failing, and no other posting's", async () => {
  const { t, asA, w, write, resumeReply } = await setup();
  const cs = await t.run((ctx) => ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "CS", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" }, sources: [], at: 0 }));
  await write(resumeReply("CS"), { directionId: cs });
  for (const posting of ["CSM at Beta", "CSM at Gamma"]) await write({ resume: resumeReply("Tailored"), requirements: [], titles: [] }, { directionId: cs, posting });
  await t.run((ctx) => ctx.db.insert("jobs", { workspaceId: w, kind: "resume", args: { directionId: cs, posting: "CSM at Gamma" }, status: "failed", error: "The model's reply was too long and got cut off. Try again.", origin: "you" }));
  const list = await asA.query(api.resume.list, { directionId: cs });
  expect(list.tailored.map((x) => [x.posting, x.lastTry?.status, x.tailoring])).toEqual([["CSM at Gamma", "failed", false], ["CSM at Beta", "done", false]]);
  expect(list.last?.status).toBe("done");
});

test("a resume tailored to a role at the company they work at now is written for colleagues, with no title offered for the role they hold there", async () => {
  const { t, asA, w, write, resumeReply } = await setup();
  const [directionId, inside, outside] = await t.run(async (ctx) => {
    const directionId = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", data: { name: "Product", detail: { positioning: "P", targetTitles: [], vocabulary: [], carriesOver: [], reframe: [], titleMap: [] }, detailStatus: "approved" }, sources: [], at: 0 });
    const posting = async (company: string) => {
      const companyId = await ctx.db.insert("companies", { workspaceId: w, name: company, found: [], at: 0 });
      const postingId = await ctx.db.insert("postings", { workspaceId: w, companyId, provider: "lever", externalId: company, url: `https://jobs.lever.co/${company}/1`, title: "Product Manager", remote: false, firstSeen: 0, lastSeen: 0 });
      await ctx.db.insert("postingTexts", { workspaceId: w, postingId, text: "Own the order feed." });
      return postingId;
    };
    return [directionId, await posting("Acme, Inc."), await posting("Beta")] as const;
  });
  await write(resumeReply("Base"));
  await write(resumeReply("Direction"), { directionId });
  const titles = [{ roleKey: "acme", title: "Product Manager, Order Feed" }, { roleKey: "globex", title: "Product Manager" }];
  // Acme is where their record says they work now (no end date): its readers know their title.
  let sent = await write({ resume: resumeReply("Inside"), requirements: [], titles }, { directionId, postingId: inside });
  expect(sent.messages[0].content).toContain("this is an internal application");
  expect(sent.messages[0].content).toContain("Suggest no title for the roles they hold there now (acme)");
  expect((await asA.query(api.resume.list, { directionId })).tailored[0].postingTitles).toEqual({ globex: "Product Manager" });
  // Their own "I work here now" for a company the record names differently: written for colleagues, but no role there
  // is known, so a job they hold elsewhere keeps its offered title.
  const pursuit = await asA.mutation(api.pursuits.start, { postingId: outside, directionId });
  await asA.mutation(api.pursuits.setInternal, { id: pursuit, internal: true });
  sent = await write({ resume: resumeReply("Brand"), requirements: [], titles }, { directionId, postingId: outside });
  expect(sent.messages[0].content).toContain("this is an internal application");
  expect(sent.messages[0].content).not.toContain("Suggest no title");
  expect((await asA.query(api.resume.list, { directionId })).tailored[0].postingTitles).toEqual({ acme: "Product Manager, Order Feed", globex: "Product Manager" });
  await asA.mutation(api.pursuits.setInternal, { id: pursuit, internal: false });
  // Anywhere else it's written as before.
  sent = await write({ resume: resumeReply("Outside"), requirements: [], titles }, { directionId, postingId: outside });
  expect(sent.messages[0].content).not.toContain("internal application");
  expect((await asA.query(api.resume.list, { directionId })).tailored[0].postingTitles).toEqual({ acme: "Product Manager, Order Feed", globex: "Product Manager" });
});

test("a resume writer reads their stories: the ones that stand, never the goals story, a rejected one or another workspace's", async () => {
  const { t, asA, asB, write, resumeReply, w } = await setup();
  await asA.mutation(api.narratives.create, { kind: "career", title: "Acme", body: "Churn was the board's top worry when I joined Acme." });
  const rejected = await asA.mutation(api.narratives.create, { kind: "career", title: "Old", body: "An account I took back." });
  await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: w, kind: "fact", status: "rejected", roleKey: "acme", data: { text: "Ran the board meetings.", rejectedBecause: "I only attended." }, sources: [], at: 0 });
    await ctx.db.patch(rejected, { rejectedAt: 1 });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "goals", title: "Goals", body: "I want a quieter job.", version: 1, updatedAt: 0 });
  });
  await asB.mutation(api.narratives.create, { kind: "career", title: "Theirs", body: "Someone else's story." });
  const sent = await write(resumeReply("Base"));
  expect(sent.messages[0].content).toContain(STORIES);
  expect(sent.messages[1].content).toContain("Churn was the board's top worry when I joined Acme.");
  for (const kept of ["An account I took back.", "Someone else's story."]) expect(sent.messages[1].content).not.toContain(kept);
  // The goals story is never a story to cite: its words come only as what they want next, framing and not evidence.
  const content = sent.messages[1].content as string;
  const told = content.slice(content.indexOf("Their stories (cite them by id):"), content.indexOf("What they want next"));
  expect(told).not.toContain("I want a quieter job.");
  expect(content.slice(content.indexOf("What they want next"))).toContain("I want a quieter job.");
  // Facts aren't read, rejected ones included: the stories are the record.
  expect(sent.messages[1].content).not.toContain("Ran the board meetings.");
  // The approved record comes first, then the stories the lines cite.
  expect(sent.messages[1].content.indexOf("Their approved record:")).toBeLessThan(sent.messages[1].content.indexOf("Their stories (cite them by id):"));
});
