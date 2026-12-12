import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ALLOWANCE_USED_UP } from "./budgets";
import { renderEmail } from "./emailLayout";
import { renewalFrom } from "./notices";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

// careerbot.dev's email: one layout for every email, the waitlist's one email with its unsubscribe link, notices of a
// Terms or price change, and the emails about a person's own account and plan, each sent once per event.

const modules = import.meta.glob("./**/*.ts");
const ENV = ["MASTER_KEY_V1", "CLOUDFLARE_EMAIL_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CONVEX_SITE_URL", "SITE_URL", "PLATFORM_OPENROUTER_API_KEY", "PLATFORM_AI_LIMIT_USD"];
const NOW = Date.UTC(2026, 10, 1, 12);
const DAY = 86_400_000;
const CLOUDFLARE = "https://api.cloudflare.com/client/v4/accounts/acct/email/sending/send";
type T = TestConvex<typeof schema>;

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "3a".repeat(32);
  process.env.CLOUDFLARE_EMAIL_API_TOKEN = "cf-token";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
  process.env.CONVEX_SITE_URL = "https://calm-fox.convex.site";
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, errors: [], result: { delivered: [], permanent_bounces: [] } })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ENV) delete process.env[key];
});

// What went to Cloudflare, in order.
const sent = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url) === CLOUDFLARE)
    .map(([, init]) => JSON.parse(String(init!.body)) as { to: string[]; subject: string; text: string; html: string; headers?: Record<string, string> });
const kinds = (t: T) => t.run(async (ctx) => (await ctx.db.query("emails").collect()).map((e) => [e.kind, e.to]));
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function setup() {
  const t = convexTest(schema, modules);
  const op = await t.run(async (ctx) => {
    const op = await ctx.db.insert("users", { name: "Olive", email: "olive@example.com" });
    await ctx.db.insert("operators", { userId: op, role: "owner" });
    await ctx.db.insert("platform", { signups: "open", at: 0 });
    return op;
  });
  return { t, asOp: t.withIdentity({ subject: `${op}|s` }) };
}

const person = (t: T, email: string, extra: { demo?: boolean } = {}) =>
  t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, emailVerificationTime: 0 });
    const w = await ensureWorkspace(ctx, u);
    if (extra.demo) await ctx.db.patch(w, { demo: true });
    return { u, w };
  });

test("the layout escapes what it's given, and its plain text carries the same words, links and footer", () => {
  const { subject, html, text } = renderEmail("https://careerbot.dev", {
    subject: "Hi <b>",
    preview: "Look & see",
    heading: "A <script>alert(1)</script> heading",
    paragraphs: ['Quote " and \'apostrophe\'', "Second"],
    list: ["One <i>", "Two"],
    after: ["After"],
    button: { label: "Go <now>", url: 'https://careerbot.dev/x?a=1&b="2"' },
    reason: "Because <you>.",
    unsubscribe: { label: "Remove me", url: "https://calm-fox.convex.site/waitlist/unsubscribe?id=1&token=2" },
  });
  expect(subject).toBe("Hi <b>");
  expect(html).not.toMatch(/<script>|<b>|<i>|<now>|<you>/);
  expect(html).toContain("A &lt;script&gt;alert(1)&lt;/script&gt; heading");
  expect(html).toContain('href="https://careerbot.dev/x?a=1&amp;b=&quot;2&quot;"');
  expect(html).toMatch(/^<!doctype html>\n<html lang="en">/);
  expect(html).toContain('role="presentation"');
  expect(html).toContain("prefers-color-scheme: dark");
  expect(html).toContain('<img src="https://careerbot.dev/email/logo@2x.png"');
  // Every word and link of the email is in the plain text too.
  for (const words of ["A <script>alert(1)</script> heading", 'Quote " and \'apostrophe\'', "Second", "- One <i>", "- Two", "After", "Because <you>."]) expect(text).toContain(words);
  for (const url of ['https://careerbot.dev/x?a=1&b="2"', "https://calm-fox.convex.site/waitlist/unsubscribe?id=1&token=2", "https://careerbot.dev/docs/getting-help", "https://careerbot.dev/privacy", "https://careerbot.dev/terms"]) {
    expect(text).toContain(url);
  }
  expect(text).toContain("CareerBot, careerbot.dev");
  expect(html).toContain("CareerBot, careerbot.dev");
});

test("the waitlist's email goes once to each entry, a page at a time, leaving out anyone invited or with an account", async () => {
  const { t, asOp } = await setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 230; i++) await ctx.db.insert("waitlist", { email: `w${i}@example.com`, at: NOW - i * 1000 });
    await ctx.db.insert("invites", { email: "w0@example.com", token: "t", status: "open", expiresAt: NOW + DAY });
  });
  await person(t, "w1@example.com");
  // Only while sign-ups are open.
  await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("platform").first())!._id, { signups: "invite" }));
  await expect(asOp.action(api.waitlist.emailOpening, { through: NOW })).rejects.toThrow("Open sign-ups first");
  await t.run(async (ctx) => ctx.db.patch((await ctx.db.query("platform").first())!._id, { signups: "open" }));
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ waiting: 228, emailed: 0, through: NOW });

  expect(await asOp.action(api.waitlist.emailOpening, { through: NOW })).toEqual({ waiting: 228 });
  await settle(t);
  const to = sent().map((s) => s.to[0]);
  expect(to).toHaveLength(228);
  expect(new Set(to).size).toBe(228);
  expect(to).not.toContain("w0@example.com");
  expect(to).not.toContain("w1@example.com");
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ waiting: 0, emailed: 228 });
  // Each with its own one-click unsubscribe.
  const first = sent()[0];
  expect(first.headers).toMatchObject({ "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  expect(first.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/calm-fox\.convex\.site\/waitlist\/unsubscribe\?id=.+&token=[0-9a-f]{64}>$/);

  // Asked again: no one is left, and nothing more goes.
  await expect(asOp.action(api.waitlist.emailOpening, { through: NOW })).rejects.toThrow("No one on the waitlist is still to be emailed.");
  await t.mutation(internal.waitlist.openingPage, {});
  await settle(t);
  expect(sent()).toHaveLength(228);
});

test("the opening email skips a later join and an account created after the preview", async () => {
  const { t, asOp } = await setup();
  for (const email of ["first@example.com", "second@example.com"]) await t.mutation(api.waitlist.join, { email });
  const { through } = await asOp.action(api.waitlist.opening, {});
  vi.advanceTimersByTime(1000);
  await t.mutation(api.waitlist.join, { email: "later@example.com" });
  await t.run((ctx) => ctx.db.insert("users", { email: "second@example.com" }));
  await person(t, "second@example.com");
  await asOp.action(api.waitlist.emailOpening, { through });
  await settle(t);
  expect(sent().map((s) => s.to[0])).toEqual(["first@example.com"]);
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ waiting: 1, emailed: 1 });
});

test("the unsubscribe link asks first, a POST takes that entry off the waitlist; a wrong token changes nothing", async () => {
  const { t } = await setup();
  const [ada, bo] = await t.run(async (ctx) => [await ctx.db.insert("waitlist", { email: "ada@example.com", at: 1 }), await ctx.db.insert("waitlist", { email: "bo@example.com", at: 2 })]);
  await t.mutation(internal.waitlist.openingPage, {});
  await settle(t);
  const link = (who: string) => sent().find((s) => s.to[0] === who)!.headers!["List-Unsubscribe"].slice(1, -1);
  const path = (url: string) => url.replace("https://calm-fox.convex.site", "");

  // Someone else's id with Ada's token, or a made-up token: refused.
  const adaUrl = new URL(link("ada@example.com"));
  expect((await t.fetch(`/waitlist/unsubscribe?id=${bo}&token=${adaUrl.searchParams.get("token")}`)).status).toBe(400);
  expect((await t.fetch(`/waitlist/unsubscribe?id=${ada}&token=${"0".repeat(64)}`, { method: "POST" })).status).toBe(400);
  const token = adaUrl.searchParams.get("token")!;
  for (const bad of ["", token.slice(1), token + "0", token.slice(0, -1) + "x", `${token}&token=other`, `${token}&id=${bo}`]) {
    expect((await t.fetch(`/waitlist/unsubscribe?id=${ada}&token=${bad}`, { method: "POST" })).status).toBe(400);
  }
  expect(await t.run((ctx) => ctx.db.query("waitlist").collect())).toHaveLength(2);

  // Ada's own link opened (as a mail scanner would): a page asking, and nothing removed.
  const page = await t.fetch(path(link("ada@example.com")));
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('method="post"');
  // Anything else in the address stays out of the page.
  expect(await (await t.fetch(`${path(link("ada@example.com"))}&x="><script>`)).text()).not.toContain("<script>");
  expect(await t.run((ctx) => ctx.db.query("waitlist").collect())).toHaveLength(2);
  // Its Remove me button posts back: removed; again, the same.
  expect((await t.fetch(path(link("ada@example.com")), { method: "POST" })).status).toBe(200);
  expect((await t.fetch(path(link("ada@example.com")), { method: "POST" })).status).toBe(200);
  // Bo by mail apps' one-click POST.
  expect((await t.fetch(path(link("bo@example.com")), { method: "POST", body: "List-Unsubscribe=One-Click" })).status).toBe(200);
  expect(await t.run((ctx) => ctx.db.query("waitlist").collect())).toEqual([]);
  expect(await t.run((ctx) => ctx.db.get(ada as Id<"waitlist">))).toBeNull();
});

test("a Terms notice needs 14 days and reaches every account once; a price notice needs 30 and reaches only those paying for the plan", async () => {
  const { t, asOp } = await setup();
  const ana = await person(t, "ana@example.com");
  const bo = await person(t, "bo@example.com");
  await person(t, "demo@example.com", { demo: true });
  const { pro, beta } = await t.run(async (ctx) => {
    const plan = (name: string, cents: number) =>
      ctx.db.insert("plans", { name, visibility: "public", order: 1, at: 0, ai: { monthlyUsd: 10, startUsd: 0, ownKey: "optional" }, apollo: "off", models: { choice: "any", listed: [], tasks: [] }, price: { cents, interval: "month", trialDays: 0 } });
    return { pro: await plan("Pro", 1900), beta: await plan("Beta", 900) };
  });
  await t.run(async (ctx) => {
    await ctx.db.insert("subscriptions", { workspaceId: ana.w, planId: pro, status: "active", stripe: { customerId: "cus_ana", subscriptionId: "sub_ana", periodEnd: NOW + 10 * DAY }, at: 0 });
    // On the plan but not paying (past due), and paying for another plan: neither gets the price notice.
    await ctx.db.insert("subscriptions", { workspaceId: bo.w, planId: beta, status: "active", stripe: { customerId: "cus_bo", subscriptionId: "sub_bo" }, at: 0 });
  });
  const pastDue = await person(t, "cy@example.com");
  await t.run((ctx) => ctx.db.insert("subscriptions", { workspaceId: pastDue.w, planId: pro, status: "pastDue", stripe: { customerId: "cus_cy", subscriptionId: "sub_cy" }, at: 0 }));

  const day = (n: number) => new Date(NOW + n * DAY).toISOString().slice(0, 10);
  await expect(asOp.mutation(api.notices.sendTerms, { effectiveDay: day(13), changes: ["A change."] })).rejects.toThrow("at least 14 days");
  await expect(asOp.mutation(api.notices.sendPrice, { planId: pro, cents: 2400, effectiveDay: day(29) })).rejects.toThrow("at least 30 days");
  expect(await t.run((ctx) => ctx.db.query("notices").collect())).toEqual([]);

  await asOp.mutation(api.notices.sendTerms, { effectiveDay: day(14), changes: ["A change.", " ", "Another."] });
  await settle(t);
  // Every account, not the demo, once each.
  expect(sent().map((s) => s.to[0]).sort()).toEqual(["ana@example.com", "bo@example.com", "cy@example.com"]);
  expect(sent()[0].text).toContain("- A change.\n- Another.");
  const terms = (await t.run((ctx) => ctx.db.query("notices").collect()))[0];
  expect(terms).toMatchObject({ sent: 3, doneAt: expect.any(Number) });
  // A page run again for the same notice sends nothing more.
  await t.run((ctx) => ctx.db.patch(terms._id, { doneAt: undefined }));
  await t.mutation(internal.notices.page, { id: terms._id });
  await settle(t);
  expect(sent()).toHaveLength(3);

  vi.mocked(fetch).mockClear();
  await asOp.mutation(api.notices.sendPrice, { planId: pro, cents: 2400, effectiveDay: day(30) });
  await settle(t);
  expect(sent().map((s) => s.to[0])).toEqual(["ana@example.com"]);
  // Ana's renewal is on the 11th of each month: her first on or after the day it applies.
  expect(sent()[0].text).toContain("December 11, 2026");
  expect(await kinds(t)).toContainEqual(["price", "ana@example.com"]);
  expect((await t.run((ctx) => ctx.db.query("adminLog").collect())).map((l) => l.action)).toEqual(["noticeSent", "noticeSent"]);
});

test("a renewal date steps a month or a year at a time to the first on or after the day", () => {
  expect(renewalFrom(Date.UTC(2026, 10, 11), "month", Date.UTC(2026, 11, 1))).toBe(Date.UTC(2026, 11, 11));
  expect(renewalFrom(Date.UTC(2026, 10, 11), "year", Date.UTC(2026, 11, 1))).toBe(Date.UTC(2027, 10, 11));
  expect(renewalFrom(undefined, "month", Date.UTC(2026, 11, 1))).toBe(Date.UTC(2026, 11, 1));
});

test("work paused for the plan's allowance emails the person once a month", async () => {
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-or-env";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  const { t } = await setup();
  const { w } = await person(t, "ana@example.com");
  const pause = async () => {
    const jobId = await t.run((ctx) => ctx.db.insert("jobs", { workspaceId: w, kind: "firstCall", args: { prompt: "hi" }, status: "running" }));
    await t.mutation(internal.jobs.setState, { jobId, status: "paused", pausedFor: "openrouter", error: ALLOWANCE_USED_UP });
  };
  await pause();
  await pause();
  await settle(t);
  expect(await kinds(t)).toEqual([["allowance", "ana@example.com"]]);
  expect(sent()[0].text).toContain("December 1");
  // Paused for something else: nothing.
  const other = await t.run((ctx) => ctx.db.insert("jobs", { workspaceId: w, kind: "firstCall", args: { prompt: "hi" }, status: "running" }));
  await t.mutation(internal.jobs.setState, { jobId: other, status: "paused", pausedFor: "openrouter", error: "This month's AI budget is used up." });
  // Next month, once more.
  vi.setSystemTime(Date.UTC(2026, 11, 3));
  await pause();
  await settle(t);
  expect(await kinds(t)).toEqual([
    ["allowance", "ana@example.com"],
    ["allowance", "ana@example.com"],
  ]);
});

test("a deleted account is told at the address it had, once it's gone", async () => {
  const { t } = await setup();
  const { u } = await person(t, "Ana@Example.com");
  await t.withIdentity({ subject: `${u}|s` }).mutation(api.accountDelete.start, { confirm: "Ana@Example.com" });
  for (let i = 0; i < 50 && (await t.run(async (ctx) => (await ctx.db.query("accountDeletions").first())?.step)) !== "done"; i++) {
    vi.advanceTimersByTime(15_000);
    await t.finishInProgressScheduledFunctions();
  }
  await settle(t);
  expect(await t.run((ctx) => ctx.db.get(u))).toBeNull();
  expect(await kinds(t)).toEqual([["deleted", "ana@example.com"]]);
});

test("Stripe's news emails the person once each: a failed payment, the payment going through, a plan changed, a plan cancelled", async () => {
  const { t } = await setup();
  const { w } = await person(t, "pat@example.com");
  const { ai, pro } = await t.run(async (ctx) => {
    const plan = (name: string, cents: number, monthlyUsd: number) =>
      ctx.db.insert("plans", { name, visibility: "public", order: 1, at: 0, ai: { monthlyUsd, startUsd: 0, ownKey: "optional" }, apollo: "off", models: { choice: "any", listed: [], tasks: [] }, price: { cents, interval: "month", trialDays: 0 } });
    return { ai: await plan("AI included", 1900, 19), pro: await plan("Pro", 3900, 40) };
  });
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_1" });
  const apply = (fields: { status?: "active" | "pastDue"; planId?: string; cancelAt?: number } = {}) =>
    t.mutation(internal.stripe.applySubscription, { customerId: "cus_1", subscriptionId: "sub_1", status: "active", planId: ai, periodEnd: NOW + 30 * DAY, ...fields });

  // The first payment: nothing to tell.
  await apply();
  await apply();
  await settle(t);
  expect(await kinds(t)).toEqual([]);

  // A payment fails, and Stripe sends the same event twice: one email naming the plan and its price.
  await t.mutation(internal.stripe.paymentFailed, { customerId: "cus_1", invoiceId: "in_1", attempt: 1 });
  await t.mutation(internal.stripe.paymentFailed, { customerId: "cus_1", invoiceId: "in_1", attempt: 1 });
  await apply({ status: "pastDue" });
  await settle(t);
  expect(await kinds(t)).toEqual([["payment", "pat@example.com"]]);
  expect(sent()[0].text).toContain("AI included plan ($19 a month)");

  // Paid: once, however often Stripe says it's active again.
  await apply();
  await apply();
  await settle(t);
  expect((await kinds(t)).map(([k]) => k)).toEqual(["payment", "paymentRecovered"]);

  // Moved up to Pro (CareerBot's own upgrade, then the webhook with the same news).
  await apply({ planId: pro });
  await apply({ planId: pro });
  await settle(t);
  expect((await kinds(t)).map(([k]) => k)).toEqual(["payment", "paymentRecovered", "planChanged"]);
  expect(sent().at(-1)!.text).toContain("from AI included to Pro, $39 a month, with up to $40 of AI a month");

  // Cancelled in the portal: once, with the day it ends.
  const end = Date.UTC(2026, 11, 14);
  await apply({ planId: pro, cancelAt: end });
  await apply({ planId: pro, cancelAt: end });
  await settle(t);
  expect((await kinds(t)).map(([k]) => k)).toEqual(["payment", "paymentRecovered", "planChanged", "planCancelled"]);
  expect(sent().at(-1)!.text).toContain("It runs until December 14, 2026");
});

// Cloudflare's answer per address: the failures each gets first (a status), then success.
function cloudflare(failures: Record<string, number[]>) {
  const left = Object.fromEntries(Object.entries(failures).map(([to, f]) => [to, [...f]]));
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const to = (JSON.parse(String(init!.body)) as { to: string[] }).to[0];
    const status = left[to]?.shift();
    return status ? Response.json({ success: false, errors: [{ message: `Refused with ${status}.` }] }, { status }) : Response.json({ success: true, errors: [], result: { delivered: [to], permanent_bounces: [] } });
  });
}
const triesTo = (to: string) => sent().filter((s) => s.to[0] === to).length;
const logged = (t: T) => t.run(async (ctx) => (await ctx.db.query("emails").collect()).map((e) => [e.kind, e.to, e.status]));
const claims = (t: T) => t.run(async (ctx) => (await ctx.db.query("emailOnce").collect()).map((c) => [c.key.split(":")[0], c.status, c.attempts]));

test("a failure that may pass is tried again later and delivered exactly once, and only then counted", async () => {
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-or-env";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  const { t, asOp } = await setup();
  const ana = await person(t, "ana@example.com");
  await person(t, "bo@example.com");
  const wait = await t.run((ctx) => ctx.db.insert("waitlist", { email: "wyn@example.com", at: 1 }));
  // Ana's first two tries are rate-limited (the allowance email's and the notice's), Wyn's meet a Cloudflare outage twice.
  cloudflare({ "ana@example.com": [429, 429], "wyn@example.com": [503, 502] });

  // A lifecycle email: the allowance used up.
  const jobId = await t.run((ctx) => ctx.db.insert("jobs", { workspaceId: ana.w, kind: "firstCall", args: { prompt: "hi" }, status: "running" }));
  await t.mutation(internal.jobs.setState, { jobId, status: "paused", pausedFor: "openrouter", error: ALLOWANCE_USED_UP });
  // A Terms notice, to Ana and Bo.
  const day = new Date(NOW + 20 * DAY).toISOString().slice(0, 10);
  await asOp.mutation(api.notices.sendTerms, { effectiveDay: day, changes: ["A change."] });
  // The waitlist.
  await asOp.action(api.waitlist.emailOpening, { through: NOW });

  // The first tries: what went out counts; what failed waits, uncounted.
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(1000);
    await t.finishInProgressScheduledFunctions();
  }
  const notice = async () => (await t.run((ctx) => ctx.db.query("notices").first()))!;
  expect((await notice()).sent).toBe(1);
  expect((await t.run((ctx) => ctx.db.get(wait)))?.emailedAt).toBeUndefined();
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ emailed: 0, sending: 1, waiting: 0 });

  await settle(t);
  expect((await notice()).sent).toBe(2);
  expect((await t.run((ctx) => ctx.db.get(wait)))?.emailedAt).toEqual(expect.any(Number));
  // Ana: the allowance email and the notice each tried twice, delivered once each; Wyn three times, delivered once.
  expect(triesTo("ana@example.com")).toBe(4);
  expect(triesTo("wyn@example.com")).toBe(3);
  expect((await logged(t)).sort()).toEqual(
    [
      ["allowance", "ana@example.com", "sent"],
      ["terms", "ana@example.com", "sent"],
      ["terms", "bo@example.com", "sent"],
      ["waitlist", "wyn@example.com", "sent"],
    ].sort(),
  );
  expect((await claims(t)).every(([, status]) => status === "sent")).toBe(true);
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ emailed: 1, sending: 0, failed: 0 });
});

test("a permanent failure isn't tried again, counts nothing, and doesn't block another email", async () => {
  const { t, asOp } = await setup();
  await person(t, "ana@example.com");
  const wait = await t.run((ctx) => ctx.db.insert("waitlist", { email: "wyn@example.com", at: 1 }));
  cloudflare({ "ana@example.com": [400], "wyn@example.com": [422] });
  await asOp.mutation(api.notices.sendTerms, { effectiveDay: new Date(NOW + 20 * DAY).toISOString().slice(0, 10), changes: ["A change."] });
  await asOp.action(api.waitlist.emailOpening, { through: NOW });
  await settle(t);
  expect(triesTo("ana@example.com")).toBe(1);
  expect(triesTo("wyn@example.com")).toBe(1);
  expect((await t.run((ctx) => ctx.db.query("notices").first()))!.sent).toBe(0);
  expect((await t.run((ctx) => ctx.db.get(wait)))?.emailedAt).toBeUndefined();
  expect(await claims(t)).toEqual(expect.arrayContaining([["notice", "failed", 1], ["waitlist", "failed", 1]]));
  expect((await logged(t)).map(([, , s]) => s)).toEqual(["failed", "failed"]);
  // Not sent again on its own: the waitlist has no one left to email.
  expect(await asOp.action(api.waitlist.opening, {})).toMatchObject({ waiting: 0, failed: 1 });
  await expect(asOp.action(api.waitlist.emailOpening, { through: NOW })).rejects.toThrow("No one on the waitlist is still to be emailed.");
  // Another notice (another key) to the same person still goes.
  await asOp.mutation(api.notices.sendTerms, { effectiveDay: new Date(NOW + 21 * DAY).toISOString().slice(0, 10), changes: ["Another."] });
  await settle(t);
  expect(triesTo("ana@example.com")).toBe(2);
  expect((await logged(t)).filter(([, , s]) => s === "sent")).toEqual([["terms", "ana@example.com", "sent"]]);
});

test("a failure that may pass but never does is tried five times over about seven hours, then given up once", async () => {
  const { t, asOp } = await setup();
  await person(t, "ana@example.com");
  cloudflare({ "ana@example.com": [503, 503, 503, 503, 503, 503] });
  await asOp.mutation(api.notices.sendTerms, { effectiveDay: new Date(NOW + 20 * DAY).toISOString().slice(0, 10), changes: ["A change."] });
  await settle(t);
  expect(triesTo("ana@example.com")).toBe(5);
  expect(await claims(t)).toEqual([["notice", "failed", 5]]);
  expect(await logged(t)).toEqual([["terms", "ana@example.com", "failed"]]);
  expect((await t.run((ctx) => ctx.db.query("notices").first()))!.sent).toBe(0);
});
