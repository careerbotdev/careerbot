import { convexTest, type TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { admit } from "./invites";
import { chat } from "./metering";
import { seedModelPrices } from "./modelPrices.testing";
import { NOT_OPERATOR } from "./operators";
import { allowanceOf, MODELS_SET_BY_PLAN, NOT_ON_PLATFORM, PAYMENT_REQUIRED, platformAiOn, START_DAYS } from "./plan";
import schema from "./schema";
import { seal } from "./secretBox";
import { signed } from "./stripe";
import { ensureWorkspace } from "./workspaces";

// Plans, careerbot.dev's own settings (sign-ups, CareerBot's AI key and limit, email) and payments: what an operator
// sets in Settings, and what it does for the people on each plan.

const modules = import.meta.glob("./**/*.ts");
const ENV = ["MASTER_KEY_V1", "PLATFORM_OPENROUTER_API_KEY", "PLATFORM_AI_LIMIT_USD", "PLATFORM_AI_ALLOWANCE_USD", "CAREERBOT_MODE", "CLOUDFLARE_EMAIL_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
const NOW = Date.UTC(2026, 9, 30, 12);
const DAY = 86_400_000;
const MAIN = "deepseek/deepseek-v4.1-flash";

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "3a".repeat(32);
  process.env.PLATFORM_OPENROUTER_API_KEY = "sk-or-env";
  process.env.PLATFORM_AI_LIMIT_USD = "100";
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: "ok" } }], usage: { cost: 0.01 } })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ENV) delete process.env[key];
});

type T = TestConvex<typeof schema>;
type PlanInput = Omit<Doc<"plans">, "_id" | "_creationTime" | "order" | "at">;

const PLAN: PlanInput = {
  name: "Beta",
  visibility: "private",
  ai: { monthlyUsd: 10, startUsd: 10, ownKey: "optional" },
  apollo: "ownKey",
  models: { choice: "listed", listed: [MAIN, "openai/gpt-6-luna"], tasks: [] },
  price: null,
};

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t, [MAIN, "openai/gpt-6-luna", "test/model", "liquid/d1.1"]);
  const ids = await t.run(async (ctx) => {
    const op = await ctx.db.insert("users", { name: "Olive", email: "olive@example.com" });
    await ensureWorkspace(ctx, op);
    await ctx.db.insert("operators", { userId: op, role: "owner" });
    return { op };
  });
  return { t, ...ids, asOp: t.withIdentity({ subject: `${ids.op}|s` }) };
}

async function person(t: T, email: string, google?: string) {
  const { u, w } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, emailVerificationTime: 0 });
    if (google) await ctx.db.insert("authAccounts", { userId: u, provider: "google", providerAccountId: google });
    return { u, w: await ensureWorkspace(ctx, u) };
  });
  return { u, w, as: t.withIdentity({ subject: `${u}|s` }) };
}

const makePlan = (as: ReturnType<T["withIdentity"]>, plan: Partial<PlanInput> = {}) => as.mutation(api.plans.save, { ...PLAN, ...plan });

const paginationOpts = { cursor: null, numItems: 50 };

test("plans and careerbot.dev's own settings are for operators only", async () => {
  const { t } = await setup();
  const { as } = await person(t, "priya@example.com");
  for (const call of [
    () => as.query(api.plans.list, { paginationOpts }),
    () => as.query(api.plans.counts, { paginationOpts }),
    () => makePlan(as),
    () => as.query(api.platform.settings, {}),
    () => as.mutation(api.platform.setSignups, { signups: "open" }),
    () => as.mutation(api.platform.setEmail, { fromAddress: "hi@careerbot.dev", fromName: "CareerBot", replyTo: null }),
    () => as.query(api.platform.waitlist, { paginationOpts }),
    () => as.action(api.waitlist.opening, {}),
    () => as.action(api.waitlist.emailOpening, { through: Date.now() }),
    () => as.action(api.platform.setAiKey, { key: "sk-or-x", limitUsd: 10 }),
    () => as.action(api.stripe.connect, { key: "sk_test_x" }),
  ])
    await expect(call()).rejects.toThrow(NOT_OPERATOR);
  // Anyone may read the public plans and who can join.
  expect(await t.query(api.plans.offered, {})).toEqual([]);
  expect(await t.query(api.platform.signupMode, {})).toBe("invite");
});

test("a plan's allowance, its extra in the first days, an allowance for one person, and moving someone to another plan", async () => {
  const { t, asOp, op } = await setup();
  const beta = await makePlan(asOp);
  // The first plan made is the one new people start on.
  expect((await asOp.query(api.plans.list, { paginationOpts })).page.map((p) => [p.name, p.isDefault])).toEqual([["Beta", true]]);
  const { u, w } = await person(t, "priya@example.com");
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ source: "platform", allowanceUsd: 20, planName: "Beta", planId: beta, override: false });
  vi.setSystemTime(NOW + (START_DAYS + 1) * DAY);
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ allowanceUsd: 10 });
  await asOp.mutation(api.adminPeople.setAllowance, { userId: u, allowanceUsd: 15 });
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ allowanceUsd: 15, override: true });
  const pro = await makePlan(asOp, { name: "Pro", visibility: "public", ai: { monthlyUsd: 5, startUsd: 0, ownKey: "optional" } });
  await asOp.mutation(api.adminPeople.setPlan, { userId: u, planId: pro });
  // Their own allowance stays with them on the new plan.
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", allowanceUsd: 15 });
  await asOp.mutation(api.adminPeople.setAllowance, { userId: u, allowanceUsd: null });
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", allowanceUsd: 5, override: false });
  expect((await t.query(api.plans.offered, {})).map((p) => p.name)).toEqual(["Pro"]);
  // Archived: off offer, and not the plan new people start on.
  await expect(asOp.mutation(api.plans.archive, { id: beta, archived: true })).rejects.toThrow("New people start on this plan");
  await asOp.mutation(api.plans.archive, { id: pro, archived: true });
  expect(await t.query(api.plans.offered, {})).toEqual([]);
  expect((await t.run((ctx) => ctx.db.query("adminLog").collect())).filter((r) => r.by === op).map((r) => r.action)).toContain("planChanged");
});

test("an invite starts someone on its plan with their own allowance; sign-ups follow invite only, waitlist or open", async () => {
  const { t, asOp } = await setup();
  await makePlan(asOp);
  const pro = await makePlan(asOp, { name: "Pro", ai: { monthlyUsd: 5, startUsd: 0, ownKey: "optional" } });
  await asOp.mutation(api.adminPeople.invite, { email: "sam@example.com", planId: pro, allowanceUsd: 7 });
  const lookup = await t.run(async (ctx) => (await ctx.db.query("invites").first())!);
  expect(await t.query(api.invites.lookup, { token: lookup.token })).toMatchObject({ allowanceUsd: 7, offer: { planName: "Pro", allowanceUsd: 7 } });

  // Signing in with the invited email: let in, on Pro at $7.
  const sam = await t.run((ctx) => ctx.db.insert("users", { email: "sam@example.com", emailVerificationTime: 0 }));
  const w = await t.run(async (ctx) => {
    await admit(ctx, sam);
    const ws = await ensureWorkspace(ctx, sam);
    await (await import("./invites")).applyInvite(ctx, sam, ws);
    return ws;
  });
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", allowanceUsd: 7, override: true });

  // Someone not invited: refused while invite only, refused as a waitlist sign-up while by waitlist, let in when open.
  const stranger = await t.run((ctx) => ctx.db.insert("users", { email: "stranger@example.com" }));
  const reason = (e: unknown) => (e as ConvexError<{ reason: string }>).data.reason;
  await expect(t.run((ctx) => admit(ctx, stranger))).rejects.toSatisfy((e) => reason(e) === "notInvited");
  await asOp.mutation(api.platform.setSignups, { signups: "waitlist" });
  await expect(t.run((ctx) => admit(ctx, stranger))).rejects.toSatisfy((e) => reason(e) === "waitlist");
  await asOp.mutation(api.platform.setSignups, { signups: "open" });
  await t.run((ctx) => admit(ctx, stranger));
  expect(await t.query(api.platform.signupMode, {})).toBe("open");
});

test("a plan that sets the models: its choices are used, and the person can't change them; a listed plan holds CareerBot's key to its list", async () => {
  const { t, asOp } = await setup();
  const set = await makePlan(asOp, {
    name: "Liquid test",
    ai: { monthlyUsd: 10, startUsd: 0, ownKey: "off" },
    models: { choice: "locked", listed: [], main: { model: MAIN, reasoning: "high" }, tasks: [{ task: "roleSort", model: "liquid/d1.1" }] },
  });
  const { u, w, as } = await person(t, "lena@example.com");
  await asOp.mutation(api.adminPeople.setPlan, { userId: u, planId: set });
  expect(await t.query(internal.aiSettings.choiceFor, { workspaceId: w, task: "roleSort" })).toEqual({ model: "liquid/d1.1" });
  expect(await t.query(internal.aiSettings.choiceFor, { workspaceId: w, task: "resume" })).toEqual({ model: MAIN, reasoning: "high" });
  await expect(as.mutation(api.aiSettings.setDefault, { model: "openai/gpt-6-luna" })).rejects.toThrow(MODELS_SET_BY_PLAN);
  await expect(as.mutation(api.aiSettings.set, { task: "resume", model: "openai/gpt-6-luna" })).rejects.toThrow(MODELS_SET_BY_PLAN);
  expect(await as.query(api.aiSettings.planModels, {})).toMatchObject({ planName: "Liquid test", locked: true });
  // Their own key isn't taken on this plan.
  await expect(as.mutation(internal.openrouterKey.store, { sealed: await seal("sk-or-own"), last4: "-own" })).rejects.toThrow("doesn’t take your own OpenRouter key");

  // A listed plan: on CareerBot's key, only what it lists.
  const listed = await makePlan(asOp, { name: "Listed" });
  await asOp.mutation(api.adminPeople.setPlan, { userId: u, planId: listed });
  await expect(as.mutation(api.aiSettings.setDefault, { model: "test/model" })).rejects.toThrow(NOT_ON_PLATFORM);
  await as.mutation(api.aiSettings.setDefault, { model: "openai/gpt-6-luna" });
  await expect(t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: "test/model", messages: [{ role: "user", content: "hi" }] }))).rejects.toThrow(NOT_ON_PLATFORM);
  await t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: "openai/gpt-6-luna", messages: [{ role: "user", content: "hi" }] }));
});

test("CareerBot's key and its monthly limit from Settings take over from the deployment's; the key is checked first and never shown", async () => {
  const { t, asOp } = await setup();
  const { w } = await person(t, "priya@example.com");
  vi.mocked(fetch).mockImplementation(async (url) => (String(url).endsWith("/api/v1/key") ? new Response("", { status: 401 }) : Response.json({})));
  expect(await asOp.action(api.platform.setAiKey, { key: "sk-or-bad", limitUsd: 50 })).toEqual({ ok: false, message: "OpenRouter didn't accept that key." });
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).endsWith("/api/v1/key") ? Response.json({ data: {} }) : Response.json({ choices: [{ message: { content: "ok" } }], usage: { cost: 0.01 } }),
  );
  expect(await asOp.action(api.platform.setAiKey, { key: "sk-or-settings-1234", limitUsd: 50 })).toEqual({ ok: true });
  expect(await t.run((ctx) => platformAiOn(ctx))).toEqual({ limitUsd: 50 });
  const settings = await asOp.query(api.platform.settings, {});
  expect(settings.ai).toEqual({ last4: "1234", limitUsd: 50, from: "settings" });
  expect(JSON.stringify(settings)).not.toContain("sk-or-settings");
  await t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: MAIN, messages: [{ role: "user", content: "hi" }] }));
  const sent = vi.mocked(fetch).mock.calls.at(-1)!;
  expect(new Headers(sent[1]?.headers).get("Authorization")).toBe("Bearer sk-or-settings-1234");
  await asOp.mutation(api.platform.setAiLimit, { limitUsd: 75 });
  expect(await t.run((ctx) => platformAiOn(ctx))).toEqual({ limitUsd: 75 });
});

test("email goes out from the address set in Settings, and every send is logged, sent or failed", async () => {
  const { t, asOp } = await setup();
  expect(await asOp.action(api.platform.sendTest, {})).toEqual({ ok: false, message: "Email isn’t set up on this deployment." });
  process.env.CLOUDFLARE_EMAIL_API_TOKEN = "cf-token";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
  await asOp.mutation(api.platform.setEmail, { fromAddress: "hello@careerbot.dev", fromName: "CareerBot", replyTo: "olive@example.com" });
  await expect(asOp.mutation(api.platform.setEmail, { fromAddress: "me@gmail.com", fromName: "CareerBot", replyTo: null })).rejects.toThrow("careerbot.dev");
  vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, errors: [], result: { delivered: ["olive@example.com"], permanent_bounces: [] } }));
  expect(await asOp.action(api.platform.sendTest, {})).toEqual({ ok: true, to: "olive@example.com" });
  const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
  expect(String(url)).toBe("https://api.cloudflare.com/client/v4/accounts/acct/email/sending/send");
  expect(JSON.parse(String(init!.body))).toMatchObject({ from: "CareerBot <hello@careerbot.dev>", to: ["olive@example.com"], reply_to: "olive@example.com" });
  expect((await t.run((ctx) => ctx.db.query("emails").collect())).map((e) => [e.kind, e.status])).toEqual([
    ["test", "failed"],
    ["test", "sent"],
  ]);
});

test("an invite can be emailed: the link and what the plan includes", async () => {
  const { t, asOp } = await setup();
  process.env.CLOUDFLARE_EMAIL_API_TOKEN = "cf-token";
  process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
  await makePlan(asOp);
  vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, errors: [], result: { delivered: ["sam@example.com"], permanent_bounces: [] } }));
  const { link } = await asOp.mutation(api.adminPeople.invite, { email: "sam@example.com", send: true });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body));
  expect(body).toMatchObject({ to: ["sam@example.com"], subject: "You’re invited to CareerBot" });
  expect(body.text).toContain(link);
  expect(body.text).toContain("$10 of AI a month");
});

const secret = "whsec_test";
async function stripeSignature(body: string, timestamp: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

test("Stripe: a webhook is believed only with a recent, matching signature, and what it says sets the plan and its payment", async () => {
  const body = '{"id":"evt_1"}';
  const t0 = Math.floor(NOW / 1000);
  const sig = await stripeSignature(body, t0);
  expect(await signed(body, `t=${t0},v1=${sig}`, secret, NOW)).toBe(true);
  expect(await signed(body, `t=${t0},v1=${sig}`, "whsec_other", NOW)).toBe(false);
  expect(await signed(`${body} `, `t=${t0},v1=${sig}`, secret, NOW)).toBe(false);
  expect(await signed(body, `t=${t0},v1=${sig}`, secret, NOW + 10 * 60_000)).toBe(false);
  expect(await signed(body, null, secret, NOW)).toBe(false);
  const wrong = `${sig.slice(0, -1)}${sig.endsWith("a") ? "b" : "a"}`;
  expect(await signed(body, `t=${t0},v1=${wrong},v1=${sig}`, secret, NOW)).toBe(true);
  expect(await signed(body, `t=${t0},v1=${sig},v1=${wrong}`, secret, NOW)).toBe(true);
  for (const header of [`t=${t0},v1=${wrong}`, `t=${t0},v0=${sig}`, `t=${t0},v1=${sig}x`, `t=${t0},v1=${sig.slice(1)}`, `t=${t0},t=${t0},v1=${sig}`, `t=${t0}.0,v1=${sig}`, `t=${t0},v1=${sig},v1=`])
    expect(await signed(body, header, secret, NOW)).toBe(false);
  expect(await signed(body, `t=${t0},v1=${sig}`, secret, NOW - 10 * 60_000)).toBe(false);

  const { t, asOp } = await setup();
  await makePlan(asOp);
  const pro = await makePlan(asOp, { name: "Pro", visibility: "public", price: { cents: 1900, interval: "month", trialDays: 0 }, ai: { monthlyUsd: 5, startUsd: 0, ownKey: "optional" } });
  const { u, w } = await person(t, "pat@example.com");
  await asOp.mutation(api.adminPeople.setPlan, { userId: u, planId: pro });
  // On a paid plan with no payment yet: no AI on CareerBot's key.
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", needsPayment: true, allowanceUsd: 0 });
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_1" });
  const apply = (status: "active" | "pastDue" | "canceled", ended = false) =>
    t.mutation(internal.stripe.applySubscription, { customerId: "cus_1", subscriptionId: "sub_1", status, planId: pro, periodEnd: NOW + 30 * DAY, ended });
  await apply("active");
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", needsPayment: false, allowanceUsd: 5 });
  await apply("pastDue");
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ needsPayment: true, allowanceUsd: 0 });
  // Cancelled: stays on its paid plan with status canceled (needsPayment: true, no fallback to free Beta AI).
  await apply("canceled", true);
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Pro", needsPayment: true, allowanceUsd: 0 });
});

async function checkoutFixture() {
  const { t } = await setup();
  const buyer = await person(t, "buyer@example.com");
  await t.run(async (ctx) => ctx.db.insert("platform", {
    signups: "open", at: NOW,
    stripe: { sealed: await seal("test"), webhookSealed: await seal(secret), last4: "test", live: false, accountId: "acct_test", setAt: NOW },
  }));
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: buyer.w, customerId: "cus_buyer" });
  const checkout = {
    id: "cs_paid", customer: "cus_buyer", mode: "payment", payment_status: "paid", amount_total: 600, currency: "usd",
    client_reference_id: buyer.w, metadata: { kind: "topUp", workspaceId: buyer.w, usd: "5" },
  };
  const post = async (changes: Record<string, unknown> = {}, type = "checkout.session.completed") => {
    const body = JSON.stringify({ type, data: { object: { ...checkout, ...changes } } });
    const timestamp = Math.floor(Date.now() / 1000);
    const headers = { "stripe-signature": `t=${timestamp},v1=${await stripeSignature(body, timestamp)}` };
    return (await t.fetch("/stripe/webhook", { method: "POST", body, headers })).status;
  };
  const unmatched = () => t.run(async (ctx) => (await ctx.db.query("adminLog").order("desc").collect()).filter((e) => e.action === "topUpUnmatched"));
  return { t, buyer, checkout, post, unmatched };
}

test("only a paid Checkout credits its workspace, once, regardless of delayed payment and delivery order", async () => {
  const { t, buyer, post } = await checkoutFixture();
  const other = await person(t, "other@example.com");
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: other.w, customerId: "cus_other" });
  expect(await t.mutation(internal.stripe.saveCustomer, { workspaceId: buyer.w, customerId: "cus_second" })).toBe("cus_buyer");
  expect(await post({ payment_status: "unpaid" })).toBe(200);
  expect(await t.run((ctx) => ctx.db.query("charges").first())).toBeNull();
  expect(await post({}, "checkout.session.async_payment_succeeded")).toBe(200);
  expect(await post({ payment_status: "unpaid" })).toBe(200);
  expect(await post()).toBe(200);
  expect(await post({ id: "cs_immediate" })).toBe(200);
  expect(await post({ id: "cs_immediate" }, "checkout.session.async_payment_succeeded")).toBe(200);
  await t.run(async (ctx) => {
    expect((await ctx.db.query("topUps").collect()).map((r) => [r.workspaceId, r.sessionId, r.usd])).toEqual([[buyer.w, "cs_paid", 5], [buyer.w, "cs_immediate", 5]]);
    expect((await ctx.db.query("charges").collect()).map((r) => [r.workspaceId, r.stripeId, r.cents])).toEqual([[buyer.w, "cs_paid", 600], [buyer.w, "cs_immediate", 600]]);
    const subs = await ctx.db.query("subscriptions").collect();
    expect(subs.find((s) => s.workspaceId === buyer.w)?.credit?.usd).toBe(10);
    expect(subs.find((s) => s.workspaceId === other.w)?.credit).toBeUndefined();
    expect(await ctx.db.query("adminLog").first()).toBeNull();
  });
});

test("late top-ups during and after deletion reach the operator once, never the erased or a new account", async () => {
  const { t, buyer, post, unmatched } = await checkoutFixture();
  expect(await post()).toBe(200);
  await buyer.as.mutation(api.accountDelete.start, { confirm: "buyer@example.com" });
  expect(await post({ id: "cs_during" })).toBe(200);
  expect(await t.run((ctx) => ctx.db.query("charges").unique())).toMatchObject({ stripeId: "cs_paid" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.get(buyer.w))).toBeNull();
  await person(t, "buyer@example.com");
  expect(await post()).toBe(200);
  expect(await post({ id: "cs_late" }, "checkout.session.async_payment_succeeded")).toBe(200);
  expect(await post({ id: "cs_late" })).toBe(200);
  const log = await unmatched();
  expect(log.map((e) => [e.detail, e.email])).toEqual([["cs_late", ""], ["cs_during", ""]]);
  await t.run(async (ctx) => {
    for (const table of ["charges", "topUps", "subscriptions"] as const) expect(await ctx.db.query(table).collect()).toEqual([]);
    const receipts = await ctx.db.query("topUpReceipts").collect();
    expect(receipts).toHaveLength(3);
    const kept = JSON.stringify([receipts, await ctx.db.query("adminLog").collect()]);
    for (const personal of [buyer.u, buyer.w, "cus_buyer", "buyer@example.com", "cs_paid"]) expect(kept).not.toContain(personal);
  });
});

test("a malformed or conflicting paid checkout never grants credit; uncertain payments have a Stripe reference to review", async () => {
  const { t, post, checkout, unmatched } = await checkoutFixture();
  const other = await person(t, "other@example.com");
  const cases = [
    { metadata: null }, { metadata: { kind: "topUp" } }, { metadata: { ...checkout.metadata, workspaceId: other.w } },
    { client_reference_id: other.w, metadata: { ...checkout.metadata, workspaceId: other.w } },
    { client_reference_id: "bad", metadata: { ...checkout.metadata, workspaceId: "bad" } }, { customer: "cus_other" },
    { currency: "eur" }, { mode: "subscription" }, { amount_total: null }, { amount_total: 0 }, { amount_total: 499 }, { amount_total: 600.5 },
    ...["", "0", "-1", "1.2", "Infinity", "5e0", "501"].map((usd) => ({ metadata: { ...checkout.metadata, usd } })),
  ];
  for (const [i, changes] of cases.entries()) expect(await post({ id: `cs_bad${i}`, ...changes })).toBe(200);
  // Stripe can show the event itself for a failed delivery; don't put arbitrary input in the log.
  for (const id of [null, "buyer@example.com", ""]) expect(await post({ id })).toBe(400);
  expect(await post({ id: "cs_bad0" })).toBe(200);
  const log = await unmatched();
  expect(log.map((e) => e.detail).sort()).toEqual(cases.map((_, i) => `cs_bad${i}`).sort());
  expect(await t.run((ctx) => ctx.db.query("charges").collect())).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("topUps").collect())).toEqual([]);
  expect((await t.run((ctx) => ctx.db.query("subscriptions").unique()))?.credit).toBeUndefined();
});

// A paid public plan Stripe sells, with its price there (Stripe's sync is left out: no Stripe key here).
async function soldPlan(t: T, asOp: ReturnType<T["withIdentity"]>, name: string, monthlyUsd: number, trialDays = 0) {
  const id = await makePlan(asOp, { name, visibility: "public", price: { cents: 1900 + 100 * monthlyUsd, interval: "month", trialDays }, ai: { monthlyUsd, startUsd: 0, ownKey: "optional" } });
  await t.run((ctx) => ctx.db.patch(id, { stripe: { productId: `prod_${name}`, priceId: `price_${name}`, priceKey: "x" } }));
  return id;
}

test("one free trial per person: a new account with the same email or the same Google account gets none, even after the first was deleted", async () => {
  const { t, asOp } = await setup();
  const pro = await soldPlan(t, asOp, "Pro", 5, 14);
  const ben = await person(t, "Ben.Okafor+jobs@gmail.com", "google-ben");
  expect(await ben.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 14 });
  // Stripe says the trial started: it's used up, kept as keyed digests of the email and the Google account, never
  // either one, and not a plain hash anyone could match against a list of emails.
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: ben.w, customerId: "cus_ben" });
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_ben", subscriptionId: "sub_ben", status: "trialing", planId: pro, periodEnd: NOW + 14 * DAY });
  const uses = await t.run((ctx) => ctx.db.query("trialUses").collect());
  expect(uses).toHaveLength(2);
  expect(JSON.stringify(uses)).not.toMatch(/ben|okafor|gmail|google/i);
  const plain = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("benokafor@gmail.com"));
  expect(uses.map((u) => u.hash)).not.toContain(Array.from(new Uint8Array(plain), (b) => b.toString(16).padStart(2, "0")).join(""));
  // While trialing, a duplicate subscription checkout is refused. After canceling, re-checkout gets no second trial.
  await expect(ben.as.mutation(internal.stripe.checkoutInput, { planId: pro })).rejects.toThrow(/already have an active subscription/);
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_ben", subscriptionId: "sub_ben", status: "canceled", planId: pro, ended: true });
  expect(await ben.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 0 });

  await ben.as.mutation(api.accountDelete.start, { confirm: "Ben.Okafor+jobs@gmail.com" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.get(ben.u))).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("trialUses").collect())).toHaveLength(2);

  // The same Google account comes back with another email: no trial.
  const sameGoogle = await person(t, "ben@newjob.example", "google-ben");
  expect(await sameGoogle.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 0 });
  // The same inbox written another way, from other accounts: no trial.
  for (const [email, google] of [
    ["benokafor@googlemail.com", "google-2"],
    ["BEN.OKAFOR@Gmail.com", "google-3"],
    ["b.e.n.okafor+again@gmail.com", undefined],
  ] as const) {
    const again = await person(t, email, google);
    expect(await again.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 0 });
  }
  // Someone else still gets one.
  const bo = await person(t, "bo@example.com", "google-bo");
  expect(await bo.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 14 });
});

test("a free trial is held by the checkout that offers it: a second checkout meanwhile gets none, until the first expires unused", async () => {
  const { t, asOp } = await setup();
  const pro = await soldPlan(t, asOp, "Pro", 5, 14);
  const ana = await person(t, "ana@example.com", "google-ana");
  // Two checkouts back to back (or at once: each decides and claims in one transaction): only the first has the trial.
  const [first, second] = await Promise.all([
    ana.as.mutation(internal.stripe.checkoutInput, { planId: pro }),
    ana.as.mutation(internal.stripe.checkoutInput, { planId: pro }),
  ]);
  expect([first.trialDays, second.trialDays].sort()).toEqual([0, 14]);
  // The same person on another account, same email: also none while the claim stands.
  const again = await person(t, "ana@example.com");
  expect(await again.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 0 });

  // The checkout was left: once it has expired, the trial is offered again.
  vi.setSystemTime(NOW + DAY + 1);
  expect(await ana.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 14 });
  // This time Stripe says the trial started: it's used for good, however long after.
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: ana.w, customerId: "cus_ana" });
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_ana", subscriptionId: "sub_ana", status: "trialing", planId: pro, periodEnd: NOW + 15 * DAY });
  expect((await t.run((ctx) => ctx.db.query("trialUses").collect())).map((u) => u.claimedAt)).toEqual([undefined, undefined]);
  vi.setSystemTime(NOW + 60 * DAY);
  await expect(ana.as.mutation(internal.stripe.checkoutInput, { planId: pro })).rejects.toThrow(/already have an active subscription/);
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_ana", subscriptionId: "sub_ana", status: "canceled", planId: pro, ended: true });
  expect(await ana.as.mutation(internal.stripe.checkoutInput, { planId: pro })).toMatchObject({ trialDays: 0 });
});

test("a checkout that can't be opened gives its trial back; one that opens expires when the trial's hold does", async () => {
  const { t, asOp } = await setup();
  const pro = await soldPlan(t, asOp, "Pro", 5, 14);
  await t.run(async (ctx) => {
    const stripe = { sealed: await seal("sk_test_x"), last4: "_x", live: false, accountId: "acct_1", setAt: 0 };
    const p = await ctx.db.query("platform").first();
    if (p) await ctx.db.patch(p._id, { stripe });
    else await ctx.db.insert("platform", { signups: "open", stripe, at: 0 });
  });
  const ana = await person(t, "ana@example.com");
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: ana.w, customerId: "cus_ana" });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "Stripe is down." } }, { status: 500 })));
  await expect(ana.as.action(api.stripe.checkout, { planId: pro })).rejects.toThrow();
  expect(await t.run((ctx) => ctx.db.query("trialUses").collect())).toEqual([]);

  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(init?.body as string);
      return Response.json({ url: "https://checkout.stripe.com/c/1" });
    }),
  );
  expect(await ana.as.action(api.stripe.checkout, { planId: pro })).toEqual({ url: "https://checkout.stripe.com/c/1" });
  const form = new URLSearchParams(sent[0]);
  expect([form.get("subscription_data[trial_period_days]"), form.get("expires_at")]).toEqual(["14", String((NOW + DAY) / 1000)]);
  expect(await t.run((ctx) => ctx.db.query("trialUses").collect())).toHaveLength(1);
});

test("someone paying moves up to a larger plan at once, paying the difference now; a smaller plan isn't offered", async () => {
  const { t, asOp } = await setup();
  const pro = await soldPlan(t, asOp, "Pro", 5);
  const plus = await soldPlan(t, asOp, "Plus", 20);
  await t.run(async (ctx) => {
    const p = await ctx.db.query("platform").first();
    const stripe = { sealed: await seal("sk_test_x"), last4: "_x", live: false, accountId: "acct_1", setAt: 0 };
    if (p) await ctx.db.patch(p._id, { stripe });
    else await ctx.db.insert("platform", { signups: "open", stripe, at: 0 });
  });
  const { w, as } = await person(t, "pat@example.com");
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_1" });
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_1", subscriptionId: "sub_1", status: "active", planId: pro, periodEnd: NOW + 30 * DAY });
  expect((await as.query(api.plans.mine, {}))?.larger.map((p) => p.name)).toEqual(["Plus"]);
  await expect(as.query(internal.stripe.upgradeInput, { planId: pro })).rejects.toThrow("can’t be bought");

  const sent: { url: string; method?: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: init?.body as string | undefined });
      if (init?.method === "GET") return Response.json({ id: "sub_1", customer: "cus_1", status: "active", items: { data: [{ id: "si_1" }] }, metadata: { planId: pro } });
      return Response.json({ id: "sub_1", customer: "cus_1", status: "active", metadata: { planId: plus, workspaceId: w }, current_period_end: (NOW + 30 * DAY) / 1000 });
    }),
  );
  expect(await as.action(api.stripe.upgrade, { planId: plus })).toEqual({ changed: true });
  const change = new URLSearchParams(sent[1].body);
  expect([sent[1].url, change.get("items[0][id]"), change.get("items[0][price]"), change.get("proration_behavior"), change.get("payment_behavior")]).toEqual([
    "https://api.stripe.com/v1/subscriptions/sub_1",
    "si_1",
    "price_Plus",
    "always_invoice",
    "error_if_incomplete",
  ]);
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ planName: "Plus", allowanceUsd: 20, needsPayment: false });
});

test("Manage payment opens the portal under CareerBot's settings: cancelling keeps the paid period, with no refund", async () => {
  const { t } = await setup();
  await t.run(async (ctx) => {
    const p = await ctx.db.query("platform").first();
    const stripe = { sealed: await seal("sk_test_x"), last4: "_x", live: false, accountId: "acct_1", setAt: 0 };
    if (p) await ctx.db.patch(p._id, { stripe });
    else await ctx.db.insert("platform", { signups: "open", stripe, at: 0 });
  });
  const { w, as } = await person(t, "pat@example.com");
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_1" });
  const configs: { id: string; active: boolean; metadata: Record<string, string> }[] = [{ id: "bpc_stripe", active: true, metadata: {} }];
  const sent: { url: string; method?: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: init?.body as string | undefined });
      if (url.includes("/billing_portal/configurations") && init?.method === "GET") return Response.json({ data: configs });
      if (url.endsWith("/billing_portal/configurations")) {
        configs.push({ id: "bpc_careerbot", active: true, metadata: { careerbot: "portal" } });
        return Response.json({ id: "bpc_careerbot" });
      }
      return Response.json({ url: "https://billing.stripe.com/p/1" });
    }),
  );
  expect(await as.action(api.stripe.portal, {})).toEqual({ url: "https://billing.stripe.com/p/1" });
  const made = new URLSearchParams(sent.find((s) => s.url.endsWith("/billing_portal/configurations"))!.body);
  expect([made.get("features[subscription_cancel][mode]"), made.get("features[subscription_cancel][proration_behavior]"), made.get("features[subscription_update][enabled]")]).toEqual(["at_period_end", "none", "false"]);
  expect(new URLSearchParams(sent.at(-1)!.body).get("configuration")).toBe("bpc_careerbot");

  // Opened again, the same configuration is used, not another one.
  sent.length = 0;
  await as.action(api.stripe.portal, {});
  expect(sent.filter((s) => s.method === "POST").map((s) => s.url)).toEqual(["https://api.stripe.com/v1/billing_portal/sessions"]);
  expect(new URLSearchParams(sent.at(-1)!.body).get("configuration")).toBe("bpc_careerbot");
});

test("unpaid paid-plan accounts cannot bypass payment with their own OpenRouter key and are skipped by daily roles cron", async () => {
  const { t, asOp } = await setup();
  const ownKeyPlan = await makePlan(asOp, {
    name: "Own key",
    visibility: "public",
    price: { cents: 900, interval: "month", trialDays: 0 },
    ai: { monthlyUsd: 0, startUsd: 0, ownKey: "required" },
  });
  const { u, w, as } = await person(t, "bypass@example.com");
  await asOp.mutation(api.adminPeople.setPlan, { userId: u, planId: ownKeyPlan });
  // Cannot save own OpenRouter key while unpaid.
  await expect(as.mutation(internal.openrouterKey.store, { sealed: await seal("sk-or-own"), last4: "-own" })).rejects.toThrow(PAYMENT_REQUIRED);
  // Even if a key already existed before switching to an unpaid plan, AI calls are blocked by PAYMENT_REQUIRED.
  await t.run(async (ctx) => {
    await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed: await seal("sk-or-own"), last4: "-own", setAt: NOW });
    await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 25, apolloMonthlyCredits: 0, apolloMode: "paused" });
    await ctx.db.insert("companies", { workspaceId: w, name: "Acme", rating: { value: "excited", at: NOW }, found: [], at: NOW });
  });
  await expect(t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: MAIN, messages: [{ role: "user", content: "hi" }] }))).rejects.toThrow(PAYMENT_REQUIRED);
  // Daily roles cron skips unpaid workspaces.
  expect(await t.mutation(internal.roles.startOne, { workspaceId: w })).toBeNull();
  // Once Stripe confirms payment, AI runs cleanly on their own key.
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_bypass" });
  await t.mutation(internal.stripe.applySubscription, { customerId: "cus_bypass", subscriptionId: "sub_bypass", status: "active", planId: ownKeyPlan, periodEnd: NOW + 30 * DAY });
  await t.action((ctx) => chat(ctx, { workspaceId: w, purpose: "x", model: MAIN, messages: [{ role: "user", content: "hi" }] }));
});

test("Stripe test-to-live switch clears old IDs cleanly, automatic tax passes to checkout, and refund/dispute/grandfathered-price/downgrade work", async () => {
  const { t, asOp } = await setup();
  const small = await soldPlan(t, asOp, "Starter", 5);
  const big = await soldPlan(t, asOp, "Plus", 20);
  const { w, as } = await person(t, "sam@example.com");
  await t.run(async (ctx) => {
    const p = await ctx.db.query("platform").first();
    const stripe = { sealed: await seal("sk_test_old"), webhookSealed: await seal(secret), webhookId: "we_old", last4: "_old", live: false, accountId: "acct_old", setAt: NOW };
    if (p) await ctx.db.patch(p._id, { stripe });
    else await ctx.db.insert("platform", { signups: "open", stripe, at: NOW });
  });
  await t.mutation(internal.stripe.saveCustomer, { workspaceId: w, customerId: "cus_old" });

  // Switch from test to live: old product/customer IDs must be cleared so syncPlan creates fresh live products instead of 404ing.
  const calls: { url: string; method?: string; body?: string }[] = [];
  let prodSeq = 0;
  let priceSeq = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body as string | undefined });
      if (url.endsWith("/account")) return Response.json({ id: "acct_live", business_profile: { name: "CareerBot LLC" } });
      if (url.includes("/webhook_endpoints")) return Response.json({ id: "we_live", secret });
      if (url.endsWith("/products")) return Response.json({ id: `prod_live_${++prodSeq}` });
      if (url.endsWith("/prices")) return Response.json({ id: `price_live_${++priceSeq}` });
      if (url.includes("/billing_portal/configurations") && init?.method === "GET") return Response.json({ data: [] });
      if (url.endsWith("/billing_portal/configurations")) return Response.json({ id: "bpc_live" });
      if (url.endsWith("/customers")) return Response.json({ id: "cus_live" });
      if (url.endsWith("/checkout/sessions")) return Response.json({ url: "https://checkout.stripe.com/c/live" });
      if (url.includes("/subscriptions/sub_live") && init?.method === "GET")
        return Response.json({ id: "sub_live", customer: "cus_live", status: "active", items: { data: [{ id: "si_1", price: { unit_amount: 3900, recurring: { interval: "month" } } }] }, metadata: { planId: big } });
      if (url.includes("/subscriptions/sub_live") && init?.method === "POST")
        return Response.json({ id: "sub_live", customer: "cus_live", status: "active", items: { data: [{ id: "si_1", price: { unit_amount: 2400, recurring: { interval: "month" } } }] }, metadata: { planId: small }, current_period_end: (NOW + 30 * DAY) / 1000 });
      return Response.json({ id: "ok" });
    }),
  );
  expect(await asOp.action(api.stripe.connect, { key: "sk_live_x" })).toEqual({ ok: true });
  expect(calls.some((c) => c.url.includes("/products/prod_Starter"))).toBe(false);
  expect((await t.run((ctx) => ctx.db.get(small)))?.stripe?.productId).toMatch(/^prod_live_/);

  // Automatic tax toggle flows through to Stripe Checkout.
  await asOp.mutation(api.platform.setStripeAutomaticTax, { enabled: true });
  await as.action(api.stripe.checkout, { planId: big });
  const checkoutBody = new URLSearchParams(calls.find((c) => c.url.endsWith("/checkout/sessions"))!.body);
  expect(checkoutBody.get("automatic_tax[enabled]")).toBe("true");
  expect(checkoutBody.get("customer_update[address]")).toBe("auto");

  // Grandfathered billed price + cancelAt + self-serve downgrade via changePlan.
  await t.mutation(internal.stripe.applySubscription, {
    customerId: "cus_live",
    subscriptionId: "sub_live",
    status: "active",
    planId: big,
    periodEnd: NOW + 30 * DAY,
    cancelAt: NOW + 30 * DAY,
    billedCents: 3500,
    billedInterval: "month",
  });
  const mine = await as.query(api.plans.mine, {});
  expect(mine?.price).toEqual({ cents: 3500, interval: "month" });
  expect(mine?.cancelAt).toBe(NOW + 30 * DAY);
  expect(mine?.switchable.map((s) => s.id)).toContain(small);
  expect(await as.action(api.stripe.changePlan, { planId: small })).toEqual({ changed: true });
  const downgradeBody = new URLSearchParams(calls.filter((c) => c.url.includes("/subscriptions/sub_live") && c.method === "POST").at(-1)!.body);
  expect(downgradeBody.get("proration_behavior")).toBe("create_prorations");

  // Refund & dispute webhooks.
  await t.mutation(internal.stripe.recordInvoice, { customerId: "cus_live", invoiceId: "in_live", cents: 2400 });
  const postEvent = async (type: string, object: Record<string, unknown>) => {
    const body = JSON.stringify({ type, data: { object } });
    const ts = Math.floor(Date.now() / 1000);
    return (await t.fetch("/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": `t=${ts},v1=${await stripeSignature(body, ts)}` } })).status;
  };
  expect(await postEvent("charge.refunded", { id: "ch_1", customer: "cus_live", amount_refunded: 1000, refunds: { data: [{ id: "re_1", amount: 1000 }] } })).toBe(200);
  expect(await postEvent("charge.dispute.created", { id: "dp_1", customer: "cus_live", amount: 2400, reason: "fraudulent" })).toBe(200);
  expect(await t.run((ctx) => allowanceOf(ctx, w))).toMatchObject({ needsPayment: true, allowanceUsd: 0 });
  const logs = await t.run((ctx) => ctx.db.query("adminLog").collect());
  expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(["chargeRefunded", "paymentDisputed"]));

  // Terms acceptance tracking on users.me / acceptTerms.
  expect((await as.query(api.users.me, {}))?.needsTermsAcceptance).toBe(true);
  await as.mutation(api.users.acceptTerms, {});
  expect((await as.query(api.users.me, {}))?.needsTermsAcceptance).toBe(false);
});
