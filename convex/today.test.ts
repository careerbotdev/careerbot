import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";
import { type ReminderFacts, remindersOf } from "./pursuitSteps";

const modules = import.meta.glob("./**/*.ts");
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

// A workspace with Setup done but for Google Drive, and two roles at one company to pursue.
async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "sam@example.com" });
    const w = await ensureWorkspace(ctx, u);
    const other = await ensureWorkspace(ctx, await ctx.db.insert("users", { email: "b@example.com" }));
    for (const service of ["openrouter", "apollo"] as const) await ctx.db.insert("apiKeys", { workspaceId: w, service, sealed: "x", last4: "test", setAt: 0 });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 25, apolloMonthlyCredits: 400, apolloMode: "on" });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Keyway, 2021–2023", body: "I ran partnerships.", version: 1, updatedAt: 0 });
    await ctx.db.insert("items", { workspaceId: w, kind: "role", status: "approved", roleKey: "k", data: { employer: "Keyway", title: "Partnerships Lead", start: "2021-01" }, sources: [], at: 0 });
    const direction = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", sources: [], at: 0, data: { name: "Sales Engineering" } });
    await ctx.db.insert("resumes", { workspaceId: w, text: "Base", model: "m", at: 0 });
    const c = await ctx.db.insert("companies", { workspaceId: w, name: "Anduril", found: [], at: 0, rating: { value: "excited", at: 0 } });
    const posting = (n: string) =>
      ctx.db.insert("postings", { workspaceId: w, companyId: c, provider: "lever", externalId: n, url: `https://jobs.example.com/${n}`, title: `Sales Engineer ${n}`, remote: true, firstSeen: 0, lastSeen: 0, fit: [{ directionId: direction, level: "strong", score: 86, method: "model" }] });
    return { u, w, other, direction, a: await posting("a"), b: await posting("b") };
  });
  const as = t.withIdentity({ subject: `${ids.u}|s` });
  return { t, as, ...ids };
}

test("Setup counts the Apollo key and leaves Google Drive to be connected or skipped, with Undo; the first pursuit waits for one to start", async () => {
  const { t, as, other } = await setup();
  let s = await as.query(api.today.setup, {});
  expect(Object.entries(s.steps).filter(([, x]) => !x.done).map(([k]) => k).sort()).toEqual(["drive", "roles", "seeds"]);
  expect(s.steps.apollo).toMatchObject({ done: true, detail: "Key added · 400 credits a month" });
  expect(s.firstPursuit).toBeNull();

  await as.mutation(api.today.skipStep, { step: "drive", skipped: true });
  s = await as.query(api.today.setup, {});
  expect(s.steps.drive).toMatchObject({ done: true, detail: "Skipped" });
  expect(s.skipped).toEqual(["drive"]);
  expect(await t.run(async (ctx) => (await ctx.db.get(other))?.setupSkipped ?? null)).toBeNull();

  await as.mutation(api.today.skipStep, { step: "drive", skipped: false });
  expect((await as.query(api.today.setup, {})).steps.drive.done).toBe(false);
});

test("Companies take three steps: naming ones you like (or Skip, with Undo), a Target, then the first ranked role", async () => {
  const { t, as, w, a } = await setup();
  let s = await as.query(api.today.setup, {});
  expect(s.steps.seeds).toMatchObject({ done: false });
  expect(s.steps.companies).toMatchObject({ done: true, detail: "1 target" });
  expect(s.steps.roles).toMatchObject({ done: false });

  await as.mutation(api.today.skipStep, { step: "seeds", skipped: true });
  expect((await as.query(api.today.setup, {})).steps.seeds).toMatchObject({ done: true, detail: "Skipped" });
  await as.mutation(api.today.skipStep, { step: "seeds", skipped: false });
  await t.run((ctx) =>
    ctx.db.insert("discovery", {
      workspaceId: w,
      resolved: [],
      likes: ["stripe.com", "samsara.com", "project44.com", "flexport.com"].map((domain) => ({ domain, name: domain.split(".")[0], like: true })),
    }),
  );
  s = await as.query(api.today.setup, {});
  expect(s.steps.seeds).toMatchObject({ done: true, detail: "stripe, samsara, project44 and 1 more" });

  // The first check: its progress, then a ranked role finishes the step.
  expect(await as.query(api.roles.firstCheck, {})).toMatchObject({ boards: { read: 0, total: 0 }, ranked: 0 });
  await t.run(async (ctx) => {
    const c = (await ctx.db.query("companies").first())!;
    await ctx.db.insert("roleRanks", { workspaceId: w, postingId: a, companyId: c._id, companyRating: "excited", state: "judged", level: "strong", score: 86, newest: 0, at: 0 });
  });
  expect((await as.query(api.today.setup, {})).steps.roles).toMatchObject({ done: true, detail: "Roles ranked" });
  expect((await as.query(api.roles.firstCheck, {})).ranked).toBe(1);
});

test("On careerbot.dev's own AI there's no key to add and Apollo can be skipped; on a copy without it, Apollo can't", async () => {
  const t = convexTest(schema, modules);
  const u = await t.run(async (ctx) => {
    const id = await ctx.db.insert("users", { email: "sam@example.com", emailVerificationTime: 0 });
    await ensureWorkspace(ctx, id);
    return id;
  });
  const as = t.withIdentity({ subject: `${u}|s` });
  await expect(as.mutation(api.today.skipStep, { step: "apollo", skipped: true })).rejects.toThrow("can’t be skipped");
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-platform";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  try {
    let s = await as.query(api.today.setup, {});
    expect(s.platformAi).toEqual({ allowanceUsd: 10 });
    expect(s.steps.key.done).toBe(true);
    expect(s.steps.apollo.done).toBe(false);
    await as.mutation(api.today.skipStep, { step: "apollo", skipped: true });
    s = await as.query(api.today.setup, {});
    expect(s.steps.apollo).toMatchObject({ done: true, detail: "Skipped" });
  } finally {
    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    delete process.env.PLATFORM_AI_LIMIT_USD;
  }
});

test("The first pursuit ticks off from the pursuit: tailored resume, path, contacts, the outreach message sent, letter and answers, Applied (undone by going back to Preparing), then following up", async () => {
  const { t, as, w, a, direction } = await setup();
  const id = await as.mutation(api.pursuits.start, { postingId: a, directionId: direction });
  const first = async () => (await as.query(api.today.setup, {})).firstPursuit!;
  let p = await first();
  expect(p).toMatchObject({ pursuitId: id, company: "Anduril", direction: "Sales Engineering", path: null, applyUrl: "https://jobs.example.com/a" });
  expect(Object.fromEntries(Object.entries(p.steps).map(([k, x]) => [k, x.done]))).toEqual({ pursuit: true, tailor: false, path: false, contacts: false, message: false, letter: false, applied: false, followUp: false });

  await t.run(async (ctx) => {
    const req = (strength: "strong" | "partial") => ({ requirement: "r", strength, factIds: [] });
    await ctx.db.insert("resumes", { workspaceId: w, text: "Tailored", model: "m", directionId: direction, posting: "SE", postingId: a, requirements: [req("strong"), req("strong"), req("partial")], at: 1 });
    await ctx.db.insert("letters", { workspaceId: w, pursuitId: id, paragraphs: [{ text: "Dear Anduril", factIds: [] }], at: 1 });
    await ctx.db.patch(id, { answers: [{ question: "Why us?", answer: "Because.", factIds: [], at: 1 }] });
    await ctx.db.insert("contacts", { workspaceId: w, pursuitId: id, apolloId: "p1", name: "Maya Chen", hiringManager: true, draft: { subject: "Hi", text: "Hello", factIds: [], at: 1 }, at: 1 });
  });
  p = await first();
  expect(p.steps.tailor).toMatchObject({ done: true, detail: "Tailored · covers 2 of 3 requirements" });
  expect(p.steps.letter).toMatchObject({ done: true, detail: "Letter written · 1 answer kept" });
  expect(p.steps.contacts).toMatchObject({ done: true, detail: "1 contact" });
  expect(p.steps.message.done).toBe(false);

  await as.mutation(api.pursuits.setPath, { id, path: "outreach" });
  expect((await first()).steps.path).toMatchObject({ done: true, detail: "Outreach" });
  const contactId = await t.run(async (ctx) => (await ctx.db.query("contacts").withIndex("by_pursuit", (q) => q.eq("pursuitId", id)).first())!._id);
  await as.mutation(api.people.markSent, { contactId });
  p = await first();
  expect(p.steps.message).toMatchObject({ done: true, detail: "Sent to Maya Chen", at: Date.now() });
  // A follow-up is due a week after the first outreach message, even once they apply as well.
  expect(p.steps.followUp).toMatchObject({ done: false, at: Date.now() + 7 * DAY });
  const sentAt = Date.now();

  vi.setSystemTime(Date.now() + DAY);
  await as.mutation(api.pursuits.setStatus, { id, status: "applied" });
  p = await first();
  expect(p.path).toBe("both");
  expect(p.steps.applied).toMatchObject({ done: true, at: Date.now() });
  expect(p.steps.followUp).toMatchObject({ done: false, at: sentAt + 7 * DAY });

  await as.mutation(api.pursuits.setStatus, { id, status: "preparing" });
  expect((await first()).steps.applied.done).toBe(false);

  vi.setSystemTime(Date.now() + 8 * DAY);
  await as.mutation(api.pursuits.done, { id, rule: "followUp" });
  expect((await first()).steps.followUp).toMatchObject({ done: true, at: Date.now() });
});

test("The first pursuit follows the pursuit furthest along", async () => {
  const { t, as, w, a, b } = await setup();
  await as.mutation(api.pursuits.start, { postingId: a });
  vi.setSystemTime(Date.now() + DAY);
  const second = await as.mutation(api.pursuits.start, { postingId: b });
  await t.run(async (ctx) => {
    await ctx.db.insert("letters", { workspaceId: w, pursuitId: second, paragraphs: [{ text: "Dear Anduril", factIds: [] }], at: 1 });
  });
  expect((await as.query(api.today.setup, {})).firstPursuit?.pursuitId).toBe(second);
});

test("the count-only role query matches Today through freshness, rating, archive and pursuit changes", async () => {
  const { t, as, w, a, b, direction } = await setup();
  await t.run(async (ctx) => {
    const companyId = (await ctx.db.get(a))!.companyId;
    for (const [postingId, age] of [[a, 0], [b, 8 * DAY]] as const) {
      await ctx.db.patch(postingId, { fitAt: Date.now() - age });
      await ctx.db.insert("roleRanks", {
        workspaceId: w, postingId, companyId, companyRating: "excited", state: "judged",
        level: "strong", score: 86, newest: 0, best: direction, at: 0,
      });
    }
  });
  const parity = async (n: number) => {
    expect(await as.query(api.today.roleCount, {})).toBe(n);
    expect(await as.query(api.today.roles, {})).toHaveLength(n);
  };
  await parity(1);
  await t.run((ctx) => ctx.db.patch(b, { fitAt: Date.now() }));
  await parity(2);
  await as.mutation(api.pursuits.start, { postingId: a });
  await parity(1);
  await t.run(async (ctx) => {
    const rank = (await ctx.db.query("roleRanks").filter((q) => q.eq(q.field("postingId"), b)).first())!;
    await ctx.db.patch(rank._id, { rating: "interested" });
  });
  await parity(0);
  await t.run(async (ctx) => {
    const rank = (await ctx.db.query("roleRanks").filter((q) => q.eq(q.field("postingId"), b)).first())!;
    await ctx.db.patch(rank._id, { rating: undefined });
    await ctx.db.patch(rank.companyId, { archived: { at: Date.now() } });
  });
  await parity(0);
  await t.run(async (ctx) => ctx.db.patch((await ctx.db.get(b))!.companyId, { archived: undefined }));
  await parity(1);
});

test("compact reminders preserve reminder order and due counts, including snooze, rules, outreach and offers", async () => {
  const { t, as, w, a, b } = await setup();
  const first = await as.mutation(api.pursuits.start, { postingId: a });
  const offer = await as.mutation(api.pursuits.start, { postingId: b });
  await t.run(async (ctx) => {
    await ctx.db.patch(first, { status: "applied", appliedAt: Date.now() - 10 * DAY, changedAt: Date.now() - 22 * DAY, interviewAt: "2026-10-02" });
    await ctx.db.patch(offer, { status: "offer", changedAt: Date.now() });
    await ctx.db.insert("contacts", { workspaceId: w, pursuitId: first, apolloId: "c", name: "Nora", hiringManager: true, sent: [{ at: Date.now() - 8 * DAY, subject: "", text: "", to: "Nora" }], at: 0 });
  });
  const parity = async () => {
    const detailed = await as.query(api.pursuits.list, {});
    const compact = await as.query(api.today.reminders, {});
    const reminders = (rows: ReminderFacts[]) => rows.map((p) => remindersOf(p, Date.now(), compact.rules));
    expect(reminders(compact.pursuits)).toEqual(reminders(detailed.pursuits));
    expect(compact.rules).toEqual(detailed.rules);
    expect(JSON.stringify(compact)).not.toContain("hasResume");
    return compact;
  };
  expect((await parity()).pursuits).toHaveLength(2);
  await as.mutation(api.pursuits.snooze, { id: first, rule: "prepare", until: "2026-10-03" });
  await parity();
  await as.mutation(api.pursuits.setReminderRule, { rule: "followUp", on: false });
  await parity();
  await as.mutation(api.pursuits.done, { id: first, rule: "stale" });
  await parity();
  await as.mutation(api.pursuits.setStatus, { id: first, status: "closed", reason: "withdrawn" });
  const compact = await as.query(api.today.reminders, {});
  expect(compact.pursuits).toHaveLength(1);
  expect(compact.pursuits[0].status).toBe("offer");
});

test("compact resume slots match detailed updates while versions wait, are discarded, kept and reopened", async () => {
  const { t, as, w } = await setup();
  const parity = async () => {
    const detailed = await as.query(api.resume.updates, {});
    expect(await as.query(api.today.resumeSlots, {})).toEqual(detailed.map((u) => u.target.directionId ?? "base"));
  };
  await parity();
  const waiting = await t.run((ctx) => ctx.db.insert("resumes", { workspaceId: w, text: "Waiting preview", model: "m", toReview: true, at: 2 }));
  await parity();
  await as.mutation(api.resume.discard, { id: waiting });
  await parity();
  await as.mutation(api.resume.reopen, { id: waiting });
  await parity();
  await as.mutation(api.resume.keep, { id: waiting });
  await parity();
  await as.mutation(api.resume.reopen, { id: waiting });
  await parity();
});
