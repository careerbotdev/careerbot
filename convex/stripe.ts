import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, httpAction, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { recordCharge } from "./adminTotals";
import { sendLater, sendOnce, siteUrl, workspaceEmail } from "./email";
import { paymentFailedEmail, paymentRecoveredEmail, planCancelledEmail, planChangedEmail } from "./emailMessages";
import { action } from "./functions";
import { reach } from "./funnel";
import { normalEmail } from "./invites";
import { requireOperator } from "./operators";
import { addTopUp, allowanceOf, ensureSubscription, largerPlans, movePlan, platformRow, switchablePlans } from "./plan";
import { MAX_MARGIN_PCT, MAX_TOP_UP, stripeFeeCents, topUpCents } from "./prices";
import { digest, open, sameSignature, seal } from "./secretBox";
import { requireWorkspace } from "./workspaces";

// Payments through Stripe, built in so an operator does almost nothing in Stripe itself. Connecting (Settings, Platform)
// checks the secret key with Stripe and has CareerBot make its own webhook endpoint (/stripe/webhook, its signing secret
// kept sealed). A plan with a price gets its Stripe product and price when it's saved (syncPlan; a changed price is a new
// Stripe price, as Stripe's prices can't change). People pay through Stripe Checkout and manage it in Stripe's customer
// portal; what Stripe says about their subscription comes back by the webhook and sets their plan and its status
// (subscriptions): a failed payment pauses AI on CareerBot's key (plan.allowanceOf) until it's paid, and a cancelled
// subscription returns them to the plan new people start on. A top-up is a one-time Checkout payment for one of the
// amounts their plan sells; once Stripe says it's paid, its dollars of AI join their credit (plan.addTopUp). Receipts,
// tax and cards are Stripe's. The person is emailed once per change: a payment that failed and then went through, a
// plan changed, and a plan cancelled to end with its period.

const API = "https://api.stripe.com/v1";
// What CareerBot listens to.
const EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "charge.refunded",
  "charge.dispute.created",
];
// How old a webhook's signature may be.
const TOLERANCE_S = 300;

type Form = Record<string, string | number | boolean | undefined>;
const encode = (form: Form) =>
  Object.entries(form)
    .filter(([, value]) => value !== undefined)
    .map(([k, value]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(value))}`)
    .join("&");

async function stripe<T>(key: string, method: "GET" | "POST" | "DELETE", path: string, form?: Form): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    ...(form ? { body: encode(form) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new ConvexError(body.error?.message ?? `Stripe returned ${res.status}.`);
  return body;
}

export const keys = internalQuery({
  args: {},
  handler: async (ctx) => {
    const s = (await platformRow(ctx))?.stripe;
    return s
      ? {
          sealed: s.sealed,
          webhookSealed: s.webhookSealed ?? null,
          webhookId: s.webhookId ?? null,
          live: s.live,
          accountId: s.accountId,
          automaticTax: !!s.automaticTax,
        }
      : null;
  },
});

async function stripeConfig(ctx: ActionCtx) {
  const k = await ctx.runQuery(internal.stripe.keys, {});
  if (!k) throw new ConvexError("Stripe isn’t connected. An operator connects it in Settings, Platform.");
  return { key: await open(k.sealed), automaticTax: k.automaticTax };
}

async function secretKey(ctx: ActionCtx) {
  return (await stripeConfig(ctx)).key;
}

// Connects Stripe with its secret key (or a restricted key that may manage products, prices, customers, Checkout,
// the billing portal, subscriptions and webhook endpoints): checked with Stripe, then CareerBot makes its webhook
// endpoint there. Connecting again replaces the key and the endpoint.
export const connect = action({
  args: { key: v.string() },
  handler: async (ctx, { key }): Promise<{ ok: true } | { ok: false; message: string }> => {
    await ctx.runQuery(internal.platform.operator, { minRole: "owner" });
    const trimmed = key.trim();
    if (!/^(sk|rk)_(test|live)_/.test(trimmed)) return { ok: false, message: "Paste a Stripe secret key (sk_live_… or sk_test_…)." };
    try {
      const account = await stripe<{ id: string; settings?: { dashboard?: { display_name?: string } }; business_profile?: { name?: string } }>(trimmed, "GET", "/account");
      const before = await ctx.runQuery(internal.stripe.keys, {});
      const live = trimmed.includes("_live_");
      const switched = !!before && (before.live !== live || before.accountId !== account.id);
      if (before?.webhookId) await stripe(await open(before.sealed), "DELETE", `/webhook_endpoints/${before.webhookId}`).catch(() => null);
      const hook: Form = { url: `${process.env.CONVEX_SITE_URL}/stripe/webhook`, description: "CareerBot" };
      EVENTS.forEach((e, i) => (hook[`enabled_events[${i}]`] = e));
      const endpoint = await stripe<{ id: string; secret: string }>(trimmed, "POST", "/webhook_endpoints", hook);
      await ctx.runMutation(internal.stripe.store, {
        sealed: await seal(trimmed),
        last4: trimmed.slice(-4),
        live,
        accountId: account.id,
        accountName: account.settings?.dashboard?.display_name ?? account.business_profile?.name,
        webhookId: endpoint.id,
        webhookSealed: await seal(endpoint.secret),
        ...(before?.automaticTax ? { automaticTax: true } : {}),
      });
      if (switched) await ctx.runMutation(internal.stripe.resetIdsForAccountSwitch, {});
      for (const planId of await ctx.runQuery(internal.stripe.pricedPlans, {})) await ctx.runAction(internal.stripe.syncPlan, { planId });
      await portalConfiguration(trimmed, true);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  },
});

// npx convex run stripe:listen: has Stripe send CareerBot's webhook every event it listens to now (EVENTS), for an
// endpoint made before one was added. Connecting again does the same.
export const listen = internalAction({
  args: {},
  handler: async (ctx) => {
    const k = await ctx.runQuery(internal.stripe.keys, {});
    if (!k?.webhookId) throw new Error("Stripe isn’t connected.");
    const form: Form = {};
    EVENTS.forEach((e, i) => (form[`enabled_events[${i}]`] = e));
    await stripe(await open(k.sealed), "POST", `/webhook_endpoints/${k.webhookId}`, form);
  },
});

export const store = internalMutation({
  args: {
    sealed: v.string(),
    last4: v.string(),
    live: v.boolean(),
    accountId: v.string(),
    accountName: v.optional(v.string()),
    webhookId: v.string(),
    webhookSealed: v.string(),
    automaticTax: v.optional(v.boolean()),
  },
  handler: async (ctx, stripeFields) => {
    const { userId } = await requireOperator(ctx, "owner");
    const p = await platformRow(ctx);
    const fields = { stripe: { ...stripeFields, setAt: Date.now() }, at: Date.now() };
    if (p) await ctx.db.patch(p._id, fields);
    else await ctx.db.insert("platform", { signups: "invite", ...fields });
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "platformSet", email: "", detail: `Stripe (${stripeFields.live ? "live" : "test"}, …${stripeFields.last4})` });
  },
});

// When switching Stripe between test and live mode or between Stripe accounts, old product/price/customer IDs belong
// to the previous Stripe environment and would 404 on syncPlan or checkout. Clear them cleanly so plans re-sync fresh.
export const resetIdsForAccountSwitch = internalMutation({
  args: {},
  handler: async (ctx) => {
    const { userId } = await requireOperator(ctx, "owner");
    for (const plan of await ctx.db.query("plans").collect()) {
      if (plan.stripe) await ctx.db.patch(plan._id, { stripe: undefined });
    }
    for (const sub of await ctx.db.query("subscriptions").collect()) {
      if (sub.stripe) await ctx.db.patch(sub._id, { stripe: undefined });
    }
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "platformSet", email: "", detail: "Cleared previous Stripe product, price and customer IDs after account/mode switch" });
  },
});

export const pricedPlans = internalQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("plans").collect()).filter((p) => p.price && !p.archived).map((p) => p._id),
});

// A plan's product and price in Stripe, made or brought in step: the product's name and summary follow the plan's, and
// a price that changed is a new Stripe price (the old one is left for those already paying it). Archived or newly free
// plans deactivate the Stripe product and clear stale price IDs. Missing product IDs (e.g. after switching accounts)
// fall back to creating a fresh product.
export const syncPlan = internalAction({
  args: { planId: v.id("plans") },
  handler: async (ctx, { planId }) => {
    const plan = await ctx.runQuery(internal.plans.get, { id: planId });
    const k = await ctx.runQuery(internal.stripe.keys, {});
    if (!plan || !k) return;
    const key = await open(k.sealed);
    if (!plan.price) {
      if (plan.stripe?.productId) {
        await stripe(key, "POST", `/products/${plan.stripe.productId}`, { active: false }).catch(() => null);
        await ctx.runMutation(internal.stripe.savePlanIds, { planId, productId: plan.stripe.productId });
      }
      return;
    }
    let product: { id: string } | null = null;
    let freshProduct = false;
    if (plan.stripe?.productId) {
      try {
        product = await stripe<{ id: string }>(key, "POST", `/products/${plan.stripe.productId}`, {
          name: plan.name,
          description: plan.summary || undefined,
          active: !plan.archived,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/no such product/i.test(msg)) throw e;
      }
    }
    if (!product) {
      product = await stripe<{ id: string }>(key, "POST", "/products", {
        name: plan.name,
        description: plan.summary || undefined,
        active: !plan.archived,
        "metadata[planId]": planId,
      });
      freshProduct = true;
    }
    let priceId = freshProduct ? undefined : plan.stripe?.priceId;
    const priceKey = `${plan.price.cents}/${plan.price.interval}`;
    if (freshProduct || !priceId || priceKey !== plan.stripe?.priceKey) {
      const price = await stripe<{ id: string }>(key, "POST", "/prices", {
        product: product.id,
        currency: "usd",
        unit_amount: plan.price.cents,
        "recurring[interval]": plan.price.interval,
        "metadata[planId]": planId,
      });
      priceId = price.id;
      await stripe(key, "POST", `/products/${product.id}`, { default_price: price.id });
    }
    await ctx.runMutation(internal.stripe.savePlanIds, { planId, productId: product.id, ...(priceId ? { priceId } : {}), priceKey });
  },
});

// Operator-triggered retry for a plan whose Stripe product/price failed to sync.
export const resyncPlan = action({
  args: { planId: v.id("plans") },
  handler: async (ctx, { planId }): Promise<{ ok: true }> => {
    await ctx.runQuery(internal.platform.operator, { minRole: "admin" });
    await ctx.runAction(internal.stripe.syncPlan, { planId });
    return { ok: true };
  },
});

export const savePlanIds = internalMutation({
  args: { planId: v.id("plans"), productId: v.string(), priceId: v.optional(v.string()), priceKey: v.optional(v.string()) },
  handler: async (ctx, { planId, ...stripeIds }) => {
    await ctx.db.patch(planId, { stripe: stripeIds });
  },
});

// What a free trial is kept under (trialUses): keyed one-way digests (secretBox.digest) of the person's sign-in email
// and of each sign-in account (provider and its id), never the email or id itself. The email is trimmed and
// lowercased, without a +tag, and a Gmail address without its dots, so one inbox gets one trial however it's written;
// the account catches the same Google or GitHub account coming back with another email.
async function trialKeys(ctx: QueryCtx, userId: Id<"users">) {
  const keys: string[] = [];
  const email = (await ctx.db.get(userId))?.email;
  if (email) {
    const [local = "", domain = ""] = normalEmail(email).split("@");
    const name = local.split("+")[0];
    keys.push(await digest("trial email", domain === "gmail.com" || domain === "googlemail.com" ? `${name.replaceAll(".", "")}@gmail.com` : `${name}@${domain}`));
  }
  for (const account of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", userId)).collect()) {
    keys.push(await digest("trial account", `${account.provider}:${account.providerAccountId}`));
  }
  return keys;
}

// How long a checkout offering a trial holds it (trialUses.claimedAt): Stripe's longest checkout session, which is
// also when the session made with it expires (expires_at), so a checkout left open can't start a trial after its
// claim stopped counting.
export const TRIAL_CLAIM_MS = 24 * 60 * 60 * 1000;

// Whether a trialUses row still stands: a trial that started, or a claim whose checkout hasn't expired.
const counts = (row: Doc<"trialUses">, now: number) => row.claimedAt === undefined || row.claimedAt + TRIAL_CLAIM_MS > now;

// What a checkout for a plan needs, and whether it offers the plan's free trial: one per person, none once their email
// or a sign-in account has had one (in any account, deleted ones too) or while another checkout holds it, nor without
// an email. Offering it claims it (trialUses.claimedAt) in this same transaction, so two checkouts opened at once can't
// both offer it; `claim` is when, to release it if the checkout can't be opened (releaseTrial).
export const checkoutInput = internalMutation({
  args: { planId: v.id("plans") },
  handler: async (ctx, { planId }) => {
    const { workspaceId, userId } = await requireWorkspace(ctx);
    const plan = await ctx.db.get(planId);
    if (!plan || plan.archived || !plan.price || !plan.stripe?.priceId) throw new ConvexError("That plan can’t be bought right now.");
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    if (sub?.stripe?.subscriptionId && (sub.status === "active" || sub.status === "trialing"))
      throw new ConvexError("You already have an active subscription. Manage or change your plan in Settings, Account.");
    if (plan.visibility !== "public" && sub?.planId !== planId) throw new ConvexError("That plan can’t be bought right now.");
    const email = (await ctx.db.get(userId))?.email ?? null;
    const base = { workspaceId, email, priceId: plan.stripe.priceId, customerId: sub?.stripe?.customerId ?? null };
    const now = Date.now();
    if (!plan.price.trialDays || !email) return { ...base, trialDays: 0, claim: null };
    const rows = [];
    for (const hash of await trialKeys(ctx, userId)) {
      const row = await ctx.db.query("trialUses").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
      if (row && counts(row, now)) return { ...base, trialDays: 0, claim: null };
      rows.push({ hash, row });
    }
    for (const { hash, row } of rows) {
      if (row) await ctx.db.patch(row._id, { at: now, claimedAt: now });
      else await ctx.db.insert("trialUses", { hash, at: now, claimedAt: now });
    }
    return { ...base, trialDays: plan.price.trialDays, claim: now };
  },
});

// A checkout that couldn't be opened gives back the trial it claimed (checkoutInput), unless a trial already started.
export const releaseTrial = internalMutation({
  args: { claim: v.number() },
  handler: async (ctx, { claim }) => {
    const { userId } = await requireWorkspace(ctx);
    for (const hash of await trialKeys(ctx, userId)) {
      const row = await ctx.db.query("trialUses").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
      if (row?.claimedAt === claim) await ctx.db.delete(row._id);
    }
  },
});

// Where Stripe's checkout returns to: Settings (Account), or signing up, Today and Getting started.
const returnTo = v.optional(v.union(v.literal("account"), v.literal("start")));

// Pays for a plan: a Stripe Checkout page for it, opened by the app. The plan starts when Stripe says it's paid.
export const checkout = action({
  args: { planId: v.id("plans"), from: returnTo },
  handler: (ctx, { planId, from }): Promise<{ url: string }> => openCheckout(ctx, planId, from),
});

async function openCheckout(ctx: ActionCtx, planId: Id<"plans">, from?: "account" | "start") {
  const input = await ctx.runMutation(internal.stripe.checkoutInput, { planId });
  let session: { url: string };
  try {
    await ctx.runMutation(internal.funnel.reached, { workspaceId: input.workspaceId, step: "planChosen" });
    const { key, automaticTax } = await stripeConfig(ctx);
    const customer = await checkoutCustomer(ctx, key, input);
    session = await stripe<{ url: string }>(key, "POST", "/checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: input.workspaceId,
      "line_items[0][price]": input.priceId,
      "line_items[0][quantity]": 1,
      ...(automaticTax ? { "automatic_tax[enabled]": true, "customer_update[address]": "auto" } : {}),
      // A trial's checkout expires when its claim stops counting (TRIAL_CLAIM_MS).
      ...(input.claim ? { "subscription_data[trial_period_days]": input.trialDays, expires_at: Math.floor((input.claim + TRIAL_CLAIM_MS) / 1000) } : {}),
      "metadata[planId]": planId,
      "subscription_data[metadata][planId]": planId,
      "subscription_data[metadata][workspaceId]": input.workspaceId,
      success_url: from === "start" ? `${siteUrl()}/?paid=1` : `${siteUrl()}/settings?section=account&paid=1`,
      cancel_url: from === "start" ? `${siteUrl()}/` : `${siteUrl()}/settings?section=account`,
    });
  } catch (e) {
    if (input.claim) await ctx.runMutation(internal.stripe.releaseTrial, { claim: input.claim });
    throw e;
  }
  await ctx.runMutation(internal.funnel.reached, { workspaceId: input.workspaceId, step: "checkoutStarted" });
  return { url: session.url };
}

export const changePlanInput = internalQuery({
  args: { planId: v.id("plans") },
  handler: async (ctx, { planId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const allowed = await switchablePlans(ctx, workspaceId);
    const plan = allowed.some((p) => p.id === planId) ? await ctx.db.get(planId) : null;
    if (!plan?.stripe?.priceId || !plan.price) throw new ConvexError("That plan can’t be chosen right now.");
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    const currentPlan = sub?.planId ? await ctx.db.get(sub.planId) : null;
    const paying = sub?.stripe?.subscriptionId && (sub.status === "active" || sub.status === "trialing") ? sub.stripe.subscriptionId : null;
    const currentMonthly = currentPlan?.price ? (currentPlan.price.interval === "year" ? currentPlan.price.cents / 12 : currentPlan.price.cents) : 0;
    const targetMonthly = plan.price.interval === "year" ? plan.price.cents / 12 : plan.price.cents;
    return { subscriptionId: paying, priceId: plan.stripe.priceId, isUpgrade: targetMonthly > currentMonthly };
  },
});

// Self-serve plan switch (upgrade, downgrade, or monthly/annual switch) for a paying workspace.
export const changePlan = action({
  args: { planId: v.id("plans"), from: returnTo },
  handler: async (ctx, { planId, from }): Promise<{ url: string } | { changed: true }> => {
    const input = await ctx.runQuery(internal.stripe.changePlanInput, { planId });
    if (!input.subscriptionId) return openCheckout(ctx, planId, from);
    const key = await secretKey(ctx);
    const current = await stripe<StripeSubscription>(key, "GET", `/subscriptions/${input.subscriptionId}`);
    const item = current.items?.data?.[0]?.id;
    if (!item) throw new ConvexError("Couldn’t change your plan. Try again.");
    const sub = await stripe<StripeSubscription>(key, "POST", `/subscriptions/${input.subscriptionId}`, {
      "items[0][id]": item,
      "items[0][price]": input.priceId,
      proration_behavior: input.isUpgrade ? "always_invoice" : "create_prorations",
      payment_behavior: "error_if_incomplete",
      ...(input.isUpgrade && current.status === "trialing" ? { trial_end: "now" } : {}),
      "metadata[planId]": planId,
    });
    await ctx.runMutation(internal.stripe.applySubscription, fromStripe(sub));
    return { changed: true };
  },
});

export const upgradeInput = internalQuery({
  args: { planId: v.id("plans") },
  handler: async (ctx, { planId }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const plan = (await largerPlans(ctx, workspaceId)).some((p) => p.id === planId) ? await ctx.db.get(planId) : null;
    if (!plan?.stripe?.priceId) throw new ConvexError("That plan can’t be bought right now.");
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    const paying = sub?.stripe?.subscriptionId && (sub.status === "active" || sub.status === "trialing") ? sub.stripe.subscriptionId : null;
    return { subscriptionId: paying, priceId: plan.stripe.priceId };
  },
});

// Moves up to a larger plan (plan.largerPlans). Someone already paying has their Stripe subscription changed at once:
// the difference for the rest of the period is charged now (a free trial ends, so the larger plan is paid from today),
// and nothing changes when the card is refused. Anyone else goes to Stripe's checkout for it, as Choose does.
export const upgrade = action({
  args: { planId: v.id("plans"), from: returnTo },
  handler: async (ctx, { planId, from }): Promise<{ url: string } | { changed: true }> => {
    const input = await ctx.runQuery(internal.stripe.upgradeInput, { planId });
    if (!input.subscriptionId) return openCheckout(ctx, planId, from);
    const key = await secretKey(ctx);
    const current = await stripe<StripeSubscription>(key, "GET", `/subscriptions/${input.subscriptionId}`);
    const item = current.items?.data?.[0]?.id;
    if (!item) throw new ConvexError("Couldn’t change your plan. Try again.");
    const sub = await stripe<StripeSubscription>(key, "POST", `/subscriptions/${input.subscriptionId}`, {
      "items[0][id]": item,
      "items[0][price]": input.priceId,
      proration_behavior: "always_invoice",
      payment_behavior: "error_if_incomplete",
      ...(current.status === "trialing" ? { trial_end: "now" } : {}),
      "metadata[planId]": planId,
    });
    await ctx.runMutation(internal.stripe.applySubscription, fromStripe(sub));
    return { changed: true };
  },
});

// A deletion purges the workspace in pages before removing the workspace itself. Do not write behind it.
async function canBill(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return !!(await ctx.db.get(workspaceId)) && !(await ctx.db.query("accountDeletions").withIndex("by_workspace", (q) => q.eq("workspace", workspaceId)).first());
}

export const topUpInput = internalQuery({
  args: { usd: v.number() },
  handler: async (ctx, { usd }) => {
    const { workspaceId, userId } = await requireWorkspace(ctx);
    if (!(await canBill(ctx, workspaceId))) throw new ConvexError("This account is being deleted.");
    const plan = await allowanceOf(ctx, workspaceId);
    if (!plan?.topUps.includes(usd)) throw new ConvexError("Your plan doesn’t offer that top-up.");
    const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
    return { workspaceId, email: (await ctx.db.get(userId))?.email ?? null, customerId: sub?.stripe?.customerId ?? null, cents: topUpCents(usd, plan.topUpMarginPct) };
  },
});

// Buys a top-up: a Stripe Checkout page for one of the amounts the plan sells, paid once, at its price with the plan's
// margin (prices.topUpCents). Its dollars of AI are added when Stripe says it's paid (the webhook).
export const topUp = action({
  args: { usd: v.number() },
  handler: async (ctx, { usd }): Promise<{ url: string }> => {
    const input = await ctx.runQuery(internal.stripe.topUpInput, { usd });
    const { key, automaticTax } = await stripeConfig(ctx);
    const customer = await checkoutCustomer(ctx, key, input);
    const session = await stripe<{ url: string }>(key, "POST", "/checkout/sessions", {
      mode: "payment",
      customer,
      client_reference_id: input.workspaceId,
      ...(automaticTax ? { "automatic_tax[enabled]": true, "customer_update[address]": "auto" } : {}),
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": input.cents,
      "line_items[0][price_data][product_data][name]": `CareerBot AI top-up, $${usd} of AI`,
      "line_items[0][quantity]": 1,
      "metadata[kind]": "topUp",
      "metadata[usd]": usd,
      "metadata[workspaceId]": input.workspaceId,
      success_url: `${siteUrl()}/settings?section=budgets&toppedUp=1`,
      cancel_url: `${siteUrl()}/settings?section=budgets`,
    });
    return { url: session.url };
  },
});

const SESSION_ID = /^cs_[A-Za-z0-9_]{1,252}$/;

// One transaction per paid Checkout session. Keep only a digest beyond the workspace's lifetime. A session
// without trustworthy details goes to the operators, never to a guessed workspace, even on a later delivery.
export const applyTopUp = internalMutation({
  args: { sessionId: v.string(), workspaceId: v.optional(v.string()), customerId: v.optional(v.string()), usd: v.optional(v.number()), cents: v.optional(v.number()) },
  handler: async (ctx, { sessionId, workspaceId, customerId, usd, cents }) => {
    if (!SESSION_ID.test(sessionId)) return false;
    const hash = await digest("Stripe top-up", sessionId);
    if (await ctx.db.query("topUpReceipts").withIndex("by_hash", (q) => q.eq("hash", hash)).first()) return false;
    await ctx.db.insert("topUpReceipts", { hash });

    const ws = workspaceId && ctx.db.normalizeId("workspaces", workspaceId);
    // A whole-dollar top-up, plus a whole percentage margin. Don't reprice against a plan edited since checkout.
    const priced = usd !== undefined && cents !== undefined && Number.isInteger(usd) && usd > 0 && usd <= MAX_TOP_UP &&
      cents >= topUpCents(usd) && cents <= topUpCents(usd, MAX_MARGIN_PCT) && cents % usd === 0;
    if (ws && customerId && priced && await canBill(ctx, ws)) {
      const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", ws)).unique();
      if (sub?.stripe?.customerId === customerId) {
        if (!(await addTopUp(ctx, ws, usd, sessionId))) return false;
        await addCharge(ctx, ws, "topUp", cents, sessionId);
        return true;
      }
    }
    await ctx.db.insert("adminLog", { at: Date.now(), action: "topUpUnmatched", email: "", detail: sessionId });
    return false;
  },
});

// A payment onto the workspace's charges (the operators' margin), once per Stripe session or invoice.
async function addCharge(ctx: MutationCtx, workspaceId: Id<"workspaces">, kind: Doc<"charges">["kind"], cents: number, stripeId: string) {
  if (await ctx.db.query("charges").withIndex("by_stripe_id", (q) => q.eq("stripeId", stripeId)).unique()) return;
  const charge = { workspaceId, kind, cents, feeCents: stripeFeeCents(cents), stripeId, at: Date.now() };
  await ctx.db.insert("charges", { ...charge, counted: true });
  await recordCharge(ctx, charge);
}

// A plan's invoice paid (the first, each renewal, a move to a larger plan): what was charged, for the customer's
// workspace.
export const recordInvoice = internalMutation({
  args: { customerId: v.string(), invoiceId: v.string(), cents: v.number() },
  handler: async (ctx, { customerId, invoiceId, cents }) => {
    const sub = await ctx.db.query("subscriptions").withIndex("by_stripe_customer", (q) => q.eq("stripe.customerId", customerId)).first();
    if (sub && cents > 0 && await canBill(ctx, sub.workspaceId)) await addCharge(ctx, sub.workspaceId, "plan", cents, invoiceId);
  },
});

async function checkoutCustomer(ctx: ActionCtx, key: string, input: { workspaceId: Id<"workspaces">; customerId: string | null; email: string | null }): Promise<string> {
  if (input.customerId) return input.customerId;
  const { id } = await stripe<{ id: string }>(key, "POST", "/customers", { email: input.email ?? undefined, "metadata[workspaceId]": input.workspaceId });
  return ctx.runMutation(internal.stripe.saveCustomer, { workspaceId: input.workspaceId, customerId: id });
}

export const saveCustomer = internalMutation({
  args: { workspaceId: v.id("workspaces"), customerId: v.string() },
  handler: async (ctx, { workspaceId, customerId }) => {
    if (!(await canBill(ctx, workspaceId))) throw new ConvexError("This account is being deleted.");
    const sub = await ensureSubscription(ctx, workspaceId);
    // Simultaneous first checkouts must both use the customer that won the race.
    if (sub.stripe?.customerId) return sub.stripe.customerId;
    await ctx.db.patch(sub._id, { stripe: { customerId } });
    return customerId;
  },
});

export const customerOf = internalQuery({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return (await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique())?.stripe?.customerId ?? null;
  },
});

// Stripe's customer portal, to change the card, see receipts or cancel, under CareerBot's own portal settings.
export const portal = action({
  args: {},
  handler: async (ctx): Promise<{ url: string }> => {
    const customer = await ctx.runQuery(internal.stripe.customerOf, {});
    if (!customer) throw new ConvexError("There’s no payment to manage yet.");
    const key = await secretKey(ctx);
    const configuration = await portalConfiguration(key, false);
    const session = await stripe<{ url: string }>(key, "POST", "/billing_portal/sessions", { customer, configuration, return_url: `${siteUrl()}/settings?section=account` });
    return { url: session.url };
  },
});

// The portal as the Terms describe it: cancelling keeps the plan to the end of the period paid for, with no refund for
// the rest; the card, billing details and receipts can be changed or seen; changing plan happens in CareerBot (Larger
// plan, Move up), not there. Kept as one Stripe portal configuration marked metadata[careerbot]=portal, found or made
// when the portal opens; apply (on connecting, and npx convex run stripe:portalSettings) writes these settings again.
const PORTAL: Form = {
  "business_profile[privacy_policy_url]": `${siteUrl()}/privacy`,
  "business_profile[terms_of_service_url]": `${siteUrl()}/terms`,
  "features[subscription_cancel][enabled]": true,
  "features[subscription_cancel][mode]": "at_period_end",
  "features[subscription_cancel][proration_behavior]": "none",
  "features[subscription_update][enabled]": false,
  "features[payment_method_update][enabled]": true,
  "features[invoice_history][enabled]": true,
  "features[customer_update][enabled]": true,
  "features[customer_update][allowed_updates][0]": "email",
  "features[customer_update][allowed_updates][1]": "address",
  "metadata[careerbot]": "portal",
};

async function portalConfiguration(key: string, apply: boolean): Promise<string> {
  const list = await stripe<{ data: { id: string; active: boolean; metadata?: Record<string, string> }[] }>(key, "GET", "/billing_portal/configurations?limit=100");
  const mine = list.data.find((c) => c.active && c.metadata?.careerbot === "portal");
  if (!mine) return (await stripe<{ id: string }>(key, "POST", "/billing_portal/configurations", PORTAL)).id;
  if (apply) await stripe(key, "POST", `/billing_portal/configurations/${mine.id}`, PORTAL);
  return mine.id;
}

export const portalSettings = internalAction({
  args: {},
  handler: async (ctx): Promise<string> => portalConfiguration(await secretKey(ctx), true),
});

// Cancels a subscription at once, with no refund for the rest of its period (Stripe's defaults: no proration, no final
// invoice): deleting an account (billingCancels.attempt). Only Stripe's confirmation, or its answer that it has no
// such subscription (404), counts as cancelled; Stripe not connected, unreachable or refusing throws, to try again.
export async function cancelSubscription(ctx: ActionCtx, subscriptionId: string): Promise<void> {
  const k = await ctx.runQuery(internal.stripe.keys, {});
  if (!k) throw new Error("Stripe isn’t connected, so it can’t be cancelled yet. An operator connects it in Settings, Platform.");
  const res = await fetch(`${API}/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${await open(k.sealed)}` } });
  if (res.ok || res.status === 404) return;
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  throw new Error(body.error?.message ?? `Stripe returned ${res.status}.`);
}

// ---- The webhook ----

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// Stripe's signature: an HMAC-SHA256 of "<timestamp>.<body>" with the endpoint's signing secret, recent.
export async function signed(body: string, header: string | null, secret: string, now = Date.now()) {
  if (!header || !secret) return false;
  let t: number | undefined;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [field, value, extra] = part.trim().split("=");
    if (!value || extra !== undefined) return false;
    if (field === "t") {
      if (t !== undefined || !/^[1-9]\d*$/.test(value)) return false;
      t = Number(value);
    } else if (/^v\d+$/.test(field) && /^[0-9a-f]{64}$/.test(value)) {
      if (field === "v1") sigs.push(value);
    } else return false;
  }
  if (t === undefined || Math.abs(now / 1000 - t) > TOLERANCE_S || !sigs.length) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  // Stripe can sign with both secrets during rotation. Compare every v1, regardless of order.
  let valid = false;
  for (const sig of sigs) valid = sameSignature(expected, sig) || valid;
  return valid;
}

type StripeSubscription = {
  id: string;
  customer: string;
  status: string;
  metadata?: { planId?: string; workspaceId?: string };
  current_period_end?: number;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  items?: {
    data?: {
      id?: string;
      current_period_end?: number;
      price?: { unit_amount?: number | null; recurring?: { interval?: string } | null };
    }[];
  };
};
const STATUS: Record<string, Doc<"subscriptions">["status"]> = {
  active: "active",
  trialing: "trialing",
  past_due: "pastDue",
  unpaid: "pastDue",
  incomplete: "pending",
  incomplete_expired: "canceled",
  canceled: "canceled",
  paused: "pastDue",
};

export const webhook = httpAction(async (ctx, request) => {
  const body = await request.text();
  const k = await ctx.runQuery(internal.stripe.keys, {});
  if (!k?.webhookSealed || !(await signed(body, request.headers.get("stripe-signature"), await open(k.webhookSealed)))) return new Response("Bad signature", { status: 400 });
  let event: { type: string; data: { object: Record<string, unknown> } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Invalid event", { status: 400 });
  }
  const o = event?.data?.object;
  if (!o || typeof o !== "object" || typeof event.type !== "string") return new Response("Invalid event", { status: 400 });
  const meta = (o.metadata ?? {}) as { kind?: string; usd?: string; workspaceId?: string };
  const checkout = event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded";
  if (checkout && (meta.kind === "topUp" || (o.mode === "payment" && !meta.kind && (o.client_reference_id || meta.usd !== undefined)))) {
    if (o.payment_status === "paid") {
      if (typeof o.id !== "string" || !SESSION_ID.test(o.id)) return new Response("Invalid Checkout session. Review this payment in Stripe.", { status: 400 });
      const details = meta.kind === "topUp" && o.mode === "payment" && o.currency === "usd" &&
        typeof meta.workspaceId === "string" && meta.workspaceId === o.client_reference_id &&
        typeof meta.usd === "string" && /^[1-9]\d*$/.test(meta.usd) && typeof o.amount_total === "number" && typeof o.customer === "string"
        ? { workspaceId: meta.workspaceId, customerId: o.customer, usd: Number(meta.usd), cents: o.amount_total }
        : {};
      await ctx.runMutation(internal.stripe.applyTopUp, { sessionId: o.id, ...details });
    }
  } else if (event.type === "checkout.session.completed" && o.subscription) {
    const sub = await stripe<StripeSubscription>(await open(k.sealed), "GET", `/subscriptions/${o.subscription as string}`);
    await ctx.runMutation(internal.stripe.applySubscription, { ...fromStripe(sub), workspaceId: (o.client_reference_id as string) ?? sub.metadata?.workspaceId });
  } else if (event.type.startsWith("customer.subscription.")) {
    await ctx.runMutation(internal.stripe.applySubscription, { ...fromStripe(o as unknown as StripeSubscription), ended: event.type === "customer.subscription.deleted" });
  } else if (event.type === "invoice.paid" && typeof o.customer === "string" && typeof o.amount_paid === "number") {
    await ctx.runMutation(internal.stripe.recordInvoice, { customerId: o.customer, invoiceId: o.id as string, cents: o.amount_paid });
  } else if (event.type === "invoice.payment_failed" && typeof o.customer === "string") {
    await ctx.runMutation(internal.stripe.paymentFailed, {
      customerId: o.customer,
      ...(typeof o.id === "string" ? { invoiceId: o.id } : {}),
      ...(typeof o.attempt_count === "number" ? { attempt: o.attempt_count } : {}),
    });
  } else if (event.type === "charge.refunded" && typeof o.customer === "string" && typeof o.id === "string" && typeof o.amount_refunded === "number") {
    const refunds = (o.refunds as { data?: { id?: string; amount?: number }[] } | undefined)?.data ?? [];
    if (refunds.length) {
      for (const r of refunds) {
        if (typeof r.id === "string" && typeof r.amount === "number" && r.amount > 0)
          await ctx.runMutation(internal.stripe.recordRefund, { customerId: o.customer, refundId: r.id, cents: r.amount, chargeId: o.id });
      }
    } else if (o.amount_refunded > 0) {
      await ctx.runMutation(internal.stripe.recordRefund, { customerId: o.customer, refundId: `refund:${o.id}:${o.amount_refunded}`, cents: o.amount_refunded, chargeId: o.id });
    }
  } else if (event.type === "charge.dispute.created" && typeof o.id === "string") {
    let customerId = typeof o.customer === "string" ? o.customer : null;
    if (!customerId && typeof o.charge === "string") {
      const ch = await stripe<{ customer?: string }>(await open(k.sealed), "GET", `/charges/${o.charge}`).catch(() => null);
      if (typeof ch?.customer === "string") customerId = ch.customer;
    }
    await ctx.runMutation(internal.stripe.recordDispute, {
      disputeId: o.id,
      ...(customerId ? { customerId } : {}),
      ...(typeof o.amount === "number" ? { cents: o.amount } : {}),
      ...(typeof o.reason === "string" ? { reason: o.reason } : {}),
    });
  }
  return new Response("ok");
});

const fromStripe = (sub: StripeSubscription) => {
  const firstItem = sub.items?.data?.[0];
  const end = sub.current_period_end ?? firstItem?.current_period_end;
  // Cancelled in the portal: it runs to the end of the period (or the day Stripe names) and stops there.
  const cancelAt = sub.cancel_at ?? (sub.cancel_at_period_end ? end : undefined);
  const unitAmount = firstItem?.price?.unit_amount;
  const interval = firstItem?.price?.recurring?.interval;
  const billedCents = typeof unitAmount === "number" && unitAmount > 0 ? unitAmount : undefined;
  const billedInterval: "month" | "year" | undefined = interval === "month" || interval === "year" ? interval : undefined;
  return {
    customerId: sub.customer,
    subscriptionId: sub.id,
    status: STATUS[sub.status] ?? "pending",
    ...(sub.metadata?.planId ? { planId: sub.metadata.planId } : {}),
    ...(end ? { periodEnd: end * 1000 } : {}),
    ...(cancelAt ? { cancelAt: cancelAt * 1000 } : {}),
    ...(billedCents !== undefined && billedInterval ? { billedCents, billedInterval } : {}),
  };
};

// What Stripe says about a subscription, onto the workspace's: its plan and status (a raised allowance carries their
// budget up with it, plan.movePlan). One that ended keeps them on their plan with status "canceled" (needsPayment: true)
// rather than falling back to a free beta default plan. Paid or on trial marks the step in the funnel, and a trial uses
// up the person's one free trial (trialUses). A change the person should hear about is emailed once (planEmails).
export const applySubscription = internalMutation({
  args: {
    customerId: v.string(),
    subscriptionId: v.string(),
    status: v.union(v.literal("active"), v.literal("trialing"), v.literal("pastDue"), v.literal("canceled"), v.literal("pending")),
    planId: v.optional(v.string()),
    periodEnd: v.optional(v.number()),
    cancelAt: v.optional(v.number()),
    billedCents: v.optional(v.number()),
    billedInterval: v.optional(v.union(v.literal("month"), v.literal("year"))),
    workspaceId: v.optional(v.string()),
    ended: v.optional(v.boolean()),
  },
  handler: async (ctx, { customerId, subscriptionId, status, planId, periodEnd, cancelAt, billedCents, billedInterval, workspaceId, ended }) => {
    let sub = await ctx.db.query("subscriptions").withIndex("by_stripe_customer", (q) => q.eq("stripe.customerId", customerId)).first();
    const ws = workspaceId ? ctx.db.normalizeId("workspaces", workspaceId) : null;
    const target = sub?.workspaceId ?? ws;
    if (!target || !(await canBill(ctx, target))) return;
    sub ??= await ensureSubscription(ctx, target);
    const plan = planId ? ctx.db.normalizeId("plans", planId) : null;
    if (ended || status === "canceled") {
      await ctx.db.patch(sub._id, {
        ...(plan ? { planId: plan } : {}),
        status: "canceled",
        stripe: { customerId },
        at: Date.now(),
      });
      return;
    }
    const workspace = sub.workspaceId;
    const before = sub;
    const raised = await movePlan(ctx, workspace, async (row) => {
      const nextBilledCents = billedCents ?? (plan && plan !== row.planId ? undefined : row.stripe?.billedCents);
      const nextBilledInterval = billedInterval ?? (plan && plan !== row.planId ? undefined : row.stripe?.billedInterval);
      await ctx.db.patch(row._id, {
        ...(plan ? { planId: plan } : {}),
        status,
        stripe: {
          customerId,
          subscriptionId,
          ...(periodEnd ? { periodEnd } : {}),
          ...(cancelAt ? { cancelAt } : {}),
          ...(nextBilledCents !== undefined && nextBilledInterval ? { billedCents: nextBilledCents, billedInterval: nextBilledInterval } : {}),
          ...(status === "active" || status === "trialing" ? {} : row.stripe?.disputed ? { disputed: true } : {}),
        },
        at: Date.now(),
      });
    });
    await planEmails(ctx, before, (await ctx.db.get(sub._id))!);
    if (status !== "active" && status !== "trialing") return;
    if (!raised) await ctx.runMutation(internal.jobs.resumePaused, { workspaceId: workspace });
    await reach(ctx, workspace, "paid");
    if (status === "trialing") {
      // The trial started: its claim (checkoutInput) is confirmed, for good.
      const member = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspace)).first();
      for (const hash of member ? await trialKeys(ctx, member.userId) : []) {
        const row = await ctx.db.query("trialUses").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
        if (!row) await ctx.db.insert("trialUses", { hash, at: Date.now() });
        else if (row.claimedAt !== undefined) await ctx.db.patch(row._id, { claimedAt: undefined });
      }
    }
  },
});

// The emails a change to a subscription brings, each once (email.sendOnce, keyed by the subscription and what changed,
// so Stripe sending the same news again, or CareerBot's own upgrade and then the webhook, sends nothing more): moved to
// another plan while paying (Move up); cancelled in the portal, to end with its period; and paid again after a failed
// payment.
async function planEmails(ctx: MutationCtx, before: Doc<"subscriptions">, after: Doc<"subscriptions">) {
  const to = await workspaceEmail(ctx, after.workspaceId);
  const id = after.stripe?.subscriptionId;
  if (!to || !id) return;
  const site = siteUrl();
  const paying = after.status === "active" || after.status === "trialing";
  const toPlan = after.planId ? await ctx.db.get(after.planId) : null;
  if (paying && toPlan && before.stripe?.subscriptionId === id && before.planId && before.planId !== after.planId) {
    const fromPlan = await ctx.db.get(before.planId);
    await sendOnce(ctx, `planChanged:${id}:${toPlan._id}:${after.stripe?.periodEnd ?? ""}`, {
      to,
      kind: "planChanged",
      ...planChangedEmail(site, { fromPlan: fromPlan?.name ?? "your old plan", toPlan: toPlan.name, price: toPlan.price, allowanceUsd: after.allowanceUsd ?? toPlan.ai.monthlyUsd }),
    });
  }
  const cancelAt = after.stripe?.cancelAt;
  if (cancelAt && !before.stripe?.cancelAt && toPlan)
    await sendOnce(ctx, `planCancelled:${id}:${cancelAt}`, { to, kind: "planCancelled", ...planCancelledEmail(site, { planName: toPlan.name, endsAt: cancelAt }) });
  if (before.status === "pastDue" && after.status === "active")
    await sendOnce(ctx, `paymentRecovered:${id}:${after.stripe?.periodEnd ?? ""}`, { to, kind: "paymentRecovered", ...paymentRecoveredEmail(site) });
}

// A failed payment: the subscription is past due (AI on CareerBot's key pauses), and the person is told, naming their
// plan and its price: once per invoice and attempt, so Stripe sending the same event again emails nothing more. Their
// email, or null.
export const paymentFailed = internalMutation({
  args: { customerId: v.string(), invoiceId: v.optional(v.string()), attempt: v.optional(v.number()) },
  handler: async (ctx, { customerId, invoiceId, attempt }) => {
    const sub = await ctx.db.query("subscriptions").withIndex("by_stripe_customer", (q) => q.eq("stripe.customerId", customerId)).first();
    if (!sub) return null;
    await ctx.db.patch(sub._id, { status: "pastDue", at: Date.now() });
    const to = await workspaceEmail(ctx, sub.workspaceId);
    if (!to) return null;
    const plan = sub.planId ? await ctx.db.get(sub.planId) : null;
    const billedPrice = sub.stripe?.billedCents && sub.stripe?.billedInterval ? { cents: sub.stripe.billedCents, interval: sub.stripe.billedInterval } : null;
    const email = { to, kind: "payment" as const, ...paymentFailedEmail(siteUrl(), { planName: plan?.name ?? "CareerBot", price: billedPrice ?? plan?.price ?? null }) };
    if (invoiceId) await sendOnce(ctx, `payment:${invoiceId}:${attempt ?? 0}`, email);
    else await sendLater(ctx, email);
    return to;
  },
});

// Records a Stripe refund against the workspace's charges & margin totals, once per refund ID.
export const recordRefund = internalMutation({
  args: { customerId: v.string(), refundId: v.string(), cents: v.number(), chargeId: v.string() },
  handler: async (ctx, { customerId, refundId, cents, chargeId }) => {
    if (!(cents > 0)) return;
    const sub = await ctx.db.query("subscriptions").withIndex("by_stripe_customer", (q) => q.eq("stripe.customerId", customerId)).first();
    if (!sub || !(await canBill(ctx, sub.workspaceId))) return;
    if (await ctx.db.query("charges").withIndex("by_stripe_id", (q) => q.eq("stripeId", refundId)).unique()) return;
    const charge = { workspaceId: sub.workspaceId, kind: "refund" as const, cents: -cents, feeCents: 0, stripeId: refundId, at: Date.now() };
    await ctx.db.insert("charges", { ...charge, counted: true });
    await recordCharge(ctx, charge);
    const email = (await workspaceEmail(ctx, sub.workspaceId)) ?? "";
    const member = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", sub.workspaceId)).first();
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      action: "chargeRefunded",
      email,
      ...(member ? { userId: member.userId } : {}),
      detail: `$${(cents / 100).toFixed(2)} refunded (${refundId}, charge ${chargeId})`,
    });
  },
});

// Records a Stripe chargeback/dispute: flags operators in adminLog and pauses AI (pastDue + disputed) until resolved.
export const recordDispute = internalMutation({
  args: { disputeId: v.string(), customerId: v.optional(v.string()), cents: v.optional(v.number()), reason: v.optional(v.string()) },
  handler: async (ctx, { disputeId, customerId, cents, reason }) => {
    const sub = customerId
      ? await ctx.db.query("subscriptions").withIndex("by_stripe_customer", (q) => q.eq("stripe.customerId", customerId)).first()
      : null;
    let email = "";
    let userId: Id<"users"> | undefined;
    if (sub && (await canBill(ctx, sub.workspaceId))) {
      await ctx.db.patch(sub._id, {
        status: "pastDue",
        ...(sub.stripe ? { stripe: { ...sub.stripe, disputed: true } } : {}),
        at: Date.now(),
      });
      email = (await workspaceEmail(ctx, sub.workspaceId)) ?? "";
      userId = (await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", sub.workspaceId)).first())?.userId;
    }
    const parts = [disputeId, cents ? `$${(cents / 100).toFixed(2)}` : null, reason ?? null, customerId ? `customer ${customerId}` : null].filter(Boolean);
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      action: "paymentDisputed",
      email,
      ...(userId ? { userId } : {}),
      detail: parts.join(" · "),
    });
  },
});

