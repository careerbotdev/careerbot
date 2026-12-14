import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v, type Validator } from "convex/values";
import { aiTask, reasoningLevel, storedTask } from "./aiTasks";
import { bullet, layoutEducation, layoutProject, layoutSkill, layoutWords, lineCheck, resumeDoc, resumeLayout, resumeLength, shownDoc, storyMarks, storySource } from "./resumeDoc";
import { known } from "./knownShape";
import { CLOSED_REASONS, PATHS, PURSUIT_STATUSES, REMINDER_RULES } from "./pursuitSteps";
import { CONTACT_GROUPS } from "./contactGroups";
import { BOARD_PROVIDERS } from "./boardProviders";
import { CLEARANCES, detailsValidator, EMPLOYMENT_TYPES, LEVELS, SETUPS } from "./roleDetails";
import { INDUSTRIES, SIZES } from "./limitBuckets";
import { conflictData, contextData, directionData, educationData, factData, followupData, insightData, itemStatus, limitData, projectData, roleData, skillData } from "./itemShapes";
import { factMarks, resumeBasis } from "./resumeBasis";
import { voiceLevel } from "./writingGuides";
import { styleBrief } from "./styleReferenceRules";
import { release } from "./releases";
import { compareRow, rubric } from "./roleRubric";

const partState = v.object({ summary: v.optional(v.string()), summarySources: v.optional(v.array(storySource)), summaryCheck: v.optional(lineCheck), word: v.optional(layoutWords) });
const wording = {
  text: v.string(), original: v.string(), summary: v.boolean(),
  roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)), sourceText: v.optional(v.string()),
  model: v.string(), note: v.optional(v.string()), at: v.number(), marks: factMarks, stories: v.optional(storyMarks),
  sources: v.optional(v.array(storySource)), changedClaim: v.optional(v.boolean()),
};
const partEdit = v.object({
  ...wording,
  state: v.union(v.literal("kept"), v.literal("discarded"), v.literal("restored")),
  before: partState, after: partState, revision: v.string(),
});

const pursuitStatus = v.union(...PURSUIT_STATUSES.map((s) => v.literal(s)));
const closedReason = v.union(...CLOSED_REASONS.map((s) => v.literal(s)));
const reminderRule = v.union(...REMINDER_RULES.map((s) => v.literal(s)));
const pursuitPath = v.union(...PATHS.map((s) => v.literal(s)));
const timelineEntry = v.object({
  at: v.number(),
  event: v.union(v.literal("started"), v.literal("status"), v.literal("nextStep"), v.literal("notes"), v.literal("resume"), v.literal("letter"), v.literal("answer"), v.literal("interview"), v.literal("followedUp"), v.literal("prepared"), v.literal("checkedIn"), v.literal("people"), v.literal("revealed"), v.literal("outreach"), v.literal("snoozed"), v.literal("path"), v.literal("replied"), v.literal("added"), v.literal("posting")),
  status: v.optional(pursuitStatus),
  reason: v.optional(closedReason),
  text: v.optional(v.string()),
});
const applicationAnswer = v.object({ question: v.string(), answer: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)), cites: v.optional(factMarks), at: v.number() });
const sentAnswer = v.object({ question: v.string(), answer: v.string() });
const contactGroup = v.union(...CONTACT_GROUPS.map((s) => v.literal(s)));
// Extra areas the person chose on Connect. Older codes and grants have only the original read access.
export const mcpPermissions = v.array(v.union(v.literal("strategy"), v.literal("jobs"), v.literal("pursuits"), v.literal("documents")));
// What sorted a role: a chat model, or a decision model ("jev" from before Sorting roles took any decision model).
const sortedWith = v.union(v.literal("model"), v.literal("decision"), v.literal("jev"));

// What a note is on: a pursuit, a company, a role posting, an item of the record (fact, role, project, direction…), a
// resume (a base or direction resume's version, or a tailored resume), or a story (a narrative).
export const noteSubject = v.union(
  v.object({ kind: v.literal("pursuit"), id: v.id("pursuits") }),
  v.object({ kind: v.literal("company"), id: v.id("companies") }),
  v.object({ kind: v.literal("posting"), id: v.id("postings") }),
  v.object({ kind: v.literal("item"), id: v.id("items") }),
  v.object({ kind: v.literal("resume"), id: v.id("resumes") }),
  v.object({ kind: v.literal("narrative"), id: v.id("narratives") }),
);

// Who started a job, and so who a paid call was for: "you", the person (a button), or "automatic", CareerBot on its own
// (the daily roles check, insights after a review, reading a limit, a follow-on step). Unset on rows from before it was
// kept: unknown.
export const origin = v.union(v.literal("you"), v.literal("automatic"));

// The steps from signing up on careerbot.dev to a first pursuit, each recorded once per workspace when it's first
// reached (funnel.ts): signed up, chose a plan (asked to pay for one), Stripe's checkout opened, paid (or a trial
// started), first story written, first fact approved, first resume written, first pursuit started.
export const FUNNEL_STEPS = ["signedUp", "planChosen", "checkoutStarted", "paid", "firstStory", "firstFact", "firstResume", "firstPursuit"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

// What an email CareerBot sent was for (emails.kind; email.ts, emailMessages.ts): an invite, a test from Settings, the
// waitlist's one email that the hosted version is open, a Terms or price change notice, a welcome after the first
// sign-in, the month's AI allowance used up, a failed payment and the payment that then went through, a plan changed or
// cancelled, and an account deleted.
export const EMAIL_KINDS = ["invite", "test", "waitlist", "terms", "price", "welcome", "allowance", "payment", "paymentRecovered", "planChanged", "planCancelled", "deleted"] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];
export const emailKind = v.union(...EMAIL_KINDS.map((k) => v.literal(k)));

// One row shape per kind of item; `data` differs by kind.
function item<K extends string, D extends Validator<Record<string, unknown>, "required", string>>(kind: K, data: D) {
  return v.object({
    workspaceId: v.id("workspaces"),
    kind: v.literal(kind),
    status: itemStatus,
    data,
    // Where it came from: narrative + version + the passages it rests on. Every line has a root. It counts while any of
    // its sources does (recordContext.sourceCheck): a narrative they haven't rejected, or its approved project.
    sources: v.array(storySource),
    roleKey: v.optional(v.string()),
    // A project and its facts share the project's key (itemShapes.projectKeyOf).
    projectKey: v.optional(v.string()),
    runId: v.optional(v.id("jobs")),
    // Each time they undid its approval (extract.unapprove), or a direction part's (directions.unapprovePart).
    undone: v.optional(v.array(v.object({ at: v.number(), part: v.optional(v.union(v.literal("detail"), v.literal("criteria"))) }))),
    // A fact or insight whose approval is in the reports' count (tallies factsApproved, insightsApproved), so it's counted
    // once and taken back only if it was.
    tallied: v.optional(v.boolean()),
    at: v.number(),
  });
}

export default defineSchema({
  ...authTables,

  // Convex Auth's people, with what a self-hosted copy adds (account.ts): username, the name they sign in with
  // (password accounts only; also their account's id); owner, the first account, made with the setup code, who adds the
  // others; temporaryPassword, the password was set by the owner (added, or reset) and is changed at the next sign-in.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    username: v.optional(v.string()),
    owner: v.optional(v.boolean()),
    temporaryPassword: v.optional(v.boolean()),
    // When they last signed in (a new session; auth.ts), for the owner's list of people.
    lastSignInAt: v.optional(v.number()),
    // The newest version of CareerBot they've used (updates.sawVersion): a newer one shows What's new once.
    seenVersion: v.optional(v.string()),
    // Terms of Service acceptance (cb-3yp.5 / cb-4dn.4): version string matching Terms.tsx UPDATED, and when accepted.
    termsAcceptedVersion: v.optional(v.string()),
    termsAcceptedAt: v.optional(v.number()),
    // Operator note on an active user (adminPeople.ts): persists regardless of invite vs open sign-up.
    operatorNote: v.optional(v.string()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_owner", ["owner"]),

  // A self-hosted copy's setup codes (account.ts): only the newest unused one creates the owner account, once, and only
  // while there's no owner. Kept as a SHA-256 hash; wrongTries counts guesses, and past a few the code stops working.
  setupCodes: defineTable({
    hash: v.string(),
    usedAt: v.optional(v.number()),
    wrongTries: v.number(),
  }),

  // A self-hosted copy's check for a new version (updates.ts), one row: off, its owner turned it off in Settings,
  // Updates; checkedAt, when careerbot.dev/releases.json was last read; newer, the releases it listed that were newer
  // than this copy then, newest first.
  updateCheck: defineTable({
    off: v.optional(v.boolean()),
    checkedAt: v.optional(v.number()),
    newer: v.optional(v.array(release)),
  }),

  // One person's search. Everything else CareerBot stores belongs to exactly one workspace. setupHidden: Getting started
  // on Today was put away until later (Today, Hide until later, or Show Today once it's done); it shows again when
  // unset. setupSkipped: Getting started steps they chose to leave out (Google Drive; Apollo, on careerbot.dev's own AI;
  // "people" is kept only so rows from before the first pursuit had paths still read; nothing sets or reads it).
  // toursOffered: the screens whose tour was offered once already (tours.ts), so the offer never comes back on its own.
  // demo: the read-only demo workspace
  // (demo.ts): nothing in it can be changed, and its one member is the shared user the demo signs visitors in as. began:
  // when the search began, on a copy of another workspace (the demo, demoSeed.ts), whose row is newer than what it
  // holds; Reports count from it (unset: when the row was made). asOf: the moment a workspace is held at, the demo's
  // snapshot (demoSeed.ts): what's new, due, recent or out of date, and this month's, count from it instead of the
  // clock (workspaces.clockOf), so a demo seeded once never ages; unset: now.
  workspaces: defineTable({
    name: v.string(),
    setupHidden: v.optional(v.boolean()),
    setupSkipped: v.optional(v.array(v.union(v.literal("drive"), v.literal("apollo"), v.literal("people"), v.literal("seeds")))),
    toursOffered: v.optional(v.array(v.string())),
    demo: v.optional(v.boolean()),
    began: v.optional(v.number()),
    asOf: v.optional(v.number()),
  }).index("by_demo", ["demo"]),

  // Who can use a workspace. For now each person has exactly one, created on first sign-in.
  memberships: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
  })
    .index("by_user", ["userId"])
    .index("by_workspace", ["workspaceId"]),

  // Bring-your-own service keys, encrypted with secretBox. Never sent to a client.
  apiKeys: defineTable({
    workspaceId: v.id("workspaces"),
    service: v.union(v.literal("openrouter"), v.literal("apollo"), v.literal("brave")),
    sealed: v.string(),
    last4: v.string(),
    setAt: v.number(),
  }).index("by_workspace_service", ["workspaceId", "service"]),

  // One row per paid call to an outside service. Budgets and usage reports read from here.
  usage: defineTable({
    workspaceId: v.id("workspaces"),
    service: v.union(v.literal("openrouter"), v.literal("apollo")),
    purpose: v.string(),
    model: v.optional(v.string()),
    endpoint: v.optional(v.string()),
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    costUsd: v.optional(v.number()),
    // An AI call's reservation: the most it could cost (its model's highest prices, the prompt and its max_tokens),
    // held against the budget until it settles. An indeterminate group keeps the share of its unknown requests.
    reservedUsd: v.optional(v.number()),
    // Only this lease can take back the unused part. A worker might hold a different one when the reply arrives.
    leaseId: v.optional(v.id("aiLeases")),
    credits: v.optional(v.number()),
    ok: v.boolean(),
    // OpenRouter's id for the generation, so a call can be looked up in OpenRouter's activity later.
    generationId: v.optional(v.string()),
    // "reserved": the call is running, holding its maximum cost. "settled": the real cost. "indeterminate": it may have
    // been charged more than recorded (the request failed on the way, or the reply didn't say what it cost); the daily
    // check (metering.reconcile) settles it from the provider's own figures. "unresolved": the provider couldn't say
    // either, so only what's recorded is known (Apollo: at most `credits`). Rows from before reservations existed have no
    // state and are settled.
    state: v.optional(v.union(v.literal("reserved"), v.literal("settled"), v.literal("indeterminate"), v.literal("unresolved"))),
    // An indeterminate AI call: the generations whose cost the reply didn't give (looked up by id), and how many requests
    // got no reply at all (nothing to look up).
    lookup: v.optional(v.array(v.string())),
    unseen: v.optional(v.number()),
    // What it was spent on: the job it ran in, who started that (origin), and the pursuit it was for. Unset on calls from
    // before these were kept, and on the operator's own runs.
    jobId: v.optional(v.id("jobs")),
    origin: v.optional(origin),
    pursuitId: v.optional(v.id("pursuits")),
    // Set once its settled cost is in spendTotals, so it's added once.
    inTotals: v.optional(v.boolean()),
    // Known cost already included in the operator's monthly totals, including a partial charge before reconciliation.
    adminUsd: v.optional(v.number()),
    adminPending: v.optional(v.literal(true)),
    // Paid with CareerBot's own OpenRouter key (plan.ts), not the workspace's: it counts against the platform's
    // monthly limit too (platformAiSpend), and the daily check looks it up with that key.
    platform: v.optional(v.literal(true)),
    at: v.number(),
  })
    .index("by_workspace_service_at", ["workspaceId", "service", "at"])
    .index("by_workspace_platform_at", ["workspaceId", "platform", "at"])
    .index("by_workspace_state", ["workspaceId", "state", "at"])
    .index("by_admin", ["workspaceId", "service", "state", "adminUsd", "at"]),

  // A workspace's monthly money (no task), and its AI by task and model. Same sharding as spendTotals, but
  // independent of pursuits and origins. Only the summary includes Stripe charges and fees (adminTotals.ts).
  adminTotals: defineTable({
    workspaceId: v.id("workspaces"),
    month: v.number(),
    task: v.optional(v.string()),
    model: v.optional(v.string()),
    shard: v.number(),
    usd: v.number(),
    platformUsd: v.number(),
    settledUsd: v.number(),
    calls: v.number(),
    paidCents: v.number(),
    feeCents: v.number(),
  })
    .index("by_workspace", ["workspaceId", "month", "task", "model", "shard"])
    .index("by_month", ["month", "task", "workspaceId"]),

  // Settled spending as running totals for the reports (reports.ts), so a year of calls reads as a few rows a month: per
  // workspace, month (UTC), service, task (the call's purpose without its detail: "find companies", not "find
  // companies: Sales"), origin (unset: unknown) and pursuit (when the call was for one). Each settled call adds to one
  // of a few shards, picked at random, so calls settling at once rarely write the same row.
  spendTotals: defineTable({
    workspaceId: v.id("workspaces"),
    month: v.number(),
    service: v.union(v.literal("openrouter"), v.literal("apollo")),
    task: v.string(),
    origin: v.optional(origin),
    pursuitId: v.optional(v.id("pursuits")),
    shard: v.number(),
    usd: v.number(),
    credits: v.number(),
    calls: v.number(),
  }).index("by_key", ["workspaceId", "month", "service", "task", "origin", "pursuitId", "shard"]),

  // Counts for the reports (reports.ts, tallies.ts), kept up where things happen, so a report reads a few rows a day
  // instead of every job, company, fact or resume. day: the UTC day it happened (0 for standing counts, "roles"). key:
  // what it's split by (a job's kind; for "roles", a direction and its level or state). A change is a row of its own
  // (no `folded`), never a change to a row another write may change, so writes at once never collide over a count;
  // tallies.fold adds changes into the count's one folded row (folded) every few minutes. A report adds up both.
  // shard: rows from before changes were rows of their own, folded like changes.
  // Each row a count is about carries whether it's in the count (its `tallied`), so it's counted once, however the
  // counting of what was there before (reports.backfill) and changes as they happen interleave.
  // Metrics: jobDone, jobFailed (by kind); companies (found); targets (made a target, less those no longer one);
  // factsApproved, insightsApproved (approvals, less undone ones); resumeKept (base and direction resume versions
  // kept), resumeUpdated (of those, written from Resume updates), tailored (tailored resumes written); strongRoles
  // (roles that became a strong fit for any direction); roles (listed roles now, by direction and level).
  tallies: defineTable({
    workspaceId: v.id("workspaces"),
    metric: v.union(
      v.literal("jobDone"), v.literal("jobFailed"), v.literal("companies"), v.literal("targets"), v.literal("factsApproved"), v.literal("insightsApproved"),
      v.literal("resumeKept"), v.literal("resumeUpdated"), v.literal("tailored"), v.literal("strongRoles"), v.literal("roles"),
    ),
    day: v.number(),
    key: v.optional(v.string()),
    n: v.number(),
    folded: v.optional(v.literal(true)),
    shard: v.optional(v.number()),
  })
    .index("by_metric", ["workspaceId", "metric", "day", "key", "folded"])
    .index("by_folded", ["folded"]),

  // Each workspace's AI spending per month as a running total, so an AI call's budget check reads a few rows, not every
  // call of the month (budgets.ts). Shard 0: what was spent and held before the month's total started, summed once from
  // usage. Shards 1 to 8: each settled call adds its cost to one, picked at random. held: reservations of calls not
  // settled yet, added when a call is reserved and taken off when it settles.
  aiSpend: defineTable({
    workspaceId: v.id("workspaces"),
    month: v.number(),
    shard: v.number(),
    usd: v.number(),
    held: v.optional(v.number()),
    // Subset on CareerBot's key. Absent on shard 0 until usage has been split by payer.
    platformUsd: v.optional(v.number()),
    platformHeld: v.optional(v.number()),
  }).index("by_workspace_month", ["workspaceId", "month", "shard"]),

  // What a worker of a roles pass holds of its workspace's AI budget for its calls (budgets.ts), so its calls take their
  // share here and settle here without writing the month's running total. left: what's left to take;
  // spent: what its settled calls cost. Both are also held in aiSpend for its month (and in platformAiSpend when it's on
  // CareerBot's key, platform), with what its calls still running hold; given back when the worker waits or stops,
  // when what was spent becomes settled there.
  aiLeases: defineTable({
    workspaceId: v.id("workspaces"),
    holder: v.string(),
    month: v.number(),
    // Starts paid for against the rate limit in the minute of issue. Older leases authorize no more starts.
    callsLeft: v.optional(v.number()),
    left: v.number(),
    spent: v.number(),
    platform: v.optional(v.literal(true)),
  })
    .index("by_workspace_holder", ["workspaceId", "holder"])
    .index("by_platform_month_spent", ["platform", "month", "spent"]),

  // AI spending on CareerBot's own OpenRouter key across every workspace, per month (UTC), as a running total (plan.ts),
  // so workspaces calling at once can't jointly spend past the platform's limit. usd: settled cost; held: reservations
  // of calls not settled yet. Each call adds to one of a few shards, picked at random.
  platformAiSpend: defineTable({
    month: v.number(),
    shard: v.number(),
    usd: v.number(),
    held: v.number(),
  }).index("by_month", ["month", "shard"]),

  // careerbot.dev's plans, made and changed by an operator in Settings (plans.ts): what someone on it gets and pays.
  // ai: monthlyUsd of AI included on CareerBot's key each month (0: none), startUsd more in a workspace's first 30 days,
  // ownKey whether they may (optional), must (required) or may not (off) use their own OpenRouter key. models: who
  // chooses (any model, one from `listed`, or set by the plan), the plan's main model (main) and each task's own (tasks).
  // price: null for free, else cents a month or a year, with trialDays; stripe: the product and price CareerBot made for
  // it (stripe.ts). Public plans show on the pricing page and at sign-up; archived ones take no one new.
  plans: defineTable({
    name: v.string(),
    summary: v.optional(v.string()),
    features: v.optional(v.array(v.string())),
    visibility: v.union(v.literal("public"), v.literal("private")),
    archived: v.optional(v.boolean()),
    order: v.number(),
    // topUps: the amounts (dollars of AI) someone on it can buy at a time when their allowance isn't enough; none: no
    // top-ups. topUpMarginPct: what a top-up costs over the AI it buys, in percent (prices.ts); none: at cost.
    ai: v.object({
      monthlyUsd: v.number(),
      startUsd: v.number(),
      ownKey: v.union(v.literal("optional"), v.literal("required"), v.literal("off")),
      topUps: v.optional(v.array(v.number())),
      topUpMarginPct: v.optional(v.number()),
    }),
    apollo: v.union(v.literal("ownKey"), v.literal("off")),
    models: v.object({
      choice: v.union(v.literal("any"), v.literal("listed"), v.literal("locked")),
      listed: v.array(v.string()),
      main: v.optional(v.object({ model: v.string(), reasoning: v.optional(reasoningLevel) })),
      tasks: v.array(v.object({ task: aiTask, model: v.string(), reasoning: v.optional(reasoningLevel) })),
    }),
    price: v.union(v.null(), v.object({ cents: v.number(), interval: v.union(v.literal("month"), v.literal("year")), trialDays: v.number() })),
    stripe: v.optional(v.object({ productId: v.string(), priceId: v.optional(v.string()), priceKey: v.optional(v.string()) })),
    at: v.number(),
  }).index("by_order", ["order"]),

  // A workspace's plan (plans) and what an operator set for it alone (allowanceUsd). No row: the default plan
  // (platform.defaultPlanId). status: active, or for a paid plan where its payment stands (Stripe, stripe.ts): trialing,
  // pastDue (AI work pauses), canceled (back to the default plan at the period's end), pending (checkout not finished).
  // credit: AI bought as top-ups and not used yet (plan.ts): usd left when `month` began (UTC month start), used each
  // month only past that month's allowance (baseUsd, on CareerBot's AI: platform), and carried into the next.
  // stripe.cancelAt: when a subscription cancelled in Stripe's portal ends (it runs to the end of the period paid for).
  subscriptions: defineTable({
    workspaceId: v.id("workspaces"),
    planId: v.optional(v.id("plans")),
    allowanceUsd: v.optional(v.number()),
    credit: v.optional(v.object({
      usd: v.number(), month: v.number(), baseUsd: v.number(), platform: v.boolean(),
      // Prior months with calls still out: the portion above paidThrough hasn't been deducted yet.
      pending: v.optional(v.array(v.object({ month: v.number(), paidThrough: v.number() }))),
    })),
    status: v.union(v.literal("active"), v.literal("trialing"), v.literal("pastDue"), v.literal("canceled"), v.literal("pending")),
    stripe: v.optional(
      v.object({
        customerId: v.string(),
        subscriptionId: v.optional(v.string()),
        periodEnd: v.optional(v.number()),
        cancelAt: v.optional(v.number()),
        billedCents: v.optional(v.number()),
        billedInterval: v.optional(v.union(v.literal("month"), v.literal("year"))),
        disputed: v.optional(v.boolean()),
      }),
    ),
    at: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_plan", ["planId"])
    .index("by_stripe_customer", ["stripe.customerId"]),

  // careerbot.dev's own settings, one row, set by an operator in Settings (platform.ts): who can join (signups), the
  // plan new people start on, CareerBot's OpenRouter key (sealed, secretBox) and the most it spends a month across
  // everyone, the address emails come from, and Stripe (its secret key and webhook signing secret, sealed).
  platform: defineTable({
    signups: v.union(v.literal("invite"), v.literal("waitlist"), v.literal("open")),
    defaultPlanId: v.optional(v.id("plans")),
    ai: v.optional(v.object({ sealed: v.string(), last4: v.string(), limitUsd: v.number(), setAt: v.number() })),
    email: v.optional(v.object({ fromAddress: v.string(), fromName: v.string(), replyTo: v.optional(v.string()) })),
    stripe: v.optional(
      v.object({
        sealed: v.string(),
        last4: v.string(),
        live: v.boolean(),
        accountId: v.string(),
        accountName: v.optional(v.string()),
        webhookId: v.optional(v.string()),
        webhookSealed: v.optional(v.string()),
        automaticTax: v.optional(v.boolean()),
        setAt: v.number(),
      }),
    ),
    at: v.number(),
  }),

  // Work held for CareerBot's AI being looked through to start again (plan.resumePlatformHeld), one look at a time:
  // since when (a look older than a few minutes counts as over) and whether another was asked for meanwhile. One row.
  // Not on the platform row, which every AI reservation reads, so writing it doesn't conflict with reservations.
  platformResume: defineTable({
    scanningSince: v.optional(v.number()),
    again: v.optional(v.boolean()),
  }),

  // One keyed digest per paid top-up session handled, even if unmatched. No person or workspace reference:
  // a replay after account deletion must not restore credit or send an already handled payment for a refund.
  topUpReceipts: defineTable({ hash: v.string() }).index("by_hash", ["hash"]),

  // Each top-up bought (stripe.ts): the Stripe Checkout session it was paid in, so a webhook sent twice adds it once.
  topUps: defineTable({
    workspaceId: v.id("workspaces"),
    usd: v.number(),
    sessionId: v.string(),
    at: v.number(),
  })
    .index("by_session", ["sessionId"])
    .index("by_workspace", ["workspaceId", "at"]),

  // What a workspace paid through Stripe (stripe.ts), once per payment (stripeId: a top-up's Checkout session, a plan's
  // invoice): cents charged, and feeCents, Stripe's fee on it (prices.stripeFeeCents, an estimate). The operators' margin
  // per person and plan reads it (adminPeople.ts).
  charges: defineTable({
    workspaceId: v.id("workspaces"),
    kind: v.union(v.literal("plan"), v.literal("topUp"), v.literal("refund")),
    cents: v.number(),
    feeCents: v.number(),
    stripeId: v.string(),
    at: v.number(),
    counted: v.optional(v.literal(true)),
  })
    .index("by_stripe_id", ["stripeId"])
    .index("by_admin", ["workspaceId", "counted", "at"])
    .index("by_workspace", ["workspaceId", "at"]),

  // Free trials used, one per person (stripe.ts trialKeys): one row per keyed one-way digest (HMAC-SHA-256 under a key
  // from MASTER_KEY_V1) of the normalized email they signed in with and of each sign-in account (provider and its id),
  // never the email or id itself. Belongs to no workspace, so it stays when an account is deleted, and a new account
  // with the same email or the same Google or GitHub account gets no second trial. claimedAt: written when a checkout
  // offering a trial opens (stripe.checkoutInput), so a second checkout opened meanwhile gets none; unset once Stripe
  // says the trial started. A claim no trial came of stops counting when its checkout expires (TRIAL_CLAIM_MS).
  trialUses: defineTable({
    hash: v.string(),
    at: v.number(),
    claimedAt: v.optional(v.number()),
  }).index("by_hash", ["hash"]),

  // Stripe subscriptions to cancel because their account is being deleted (billingCancels.ts). Kept outside any
  // workspace, so deleting the workspace goes on while cancelling is tried again until Stripe confirms it (or says it
  // has no such subscription). tries and lastError: how it's gone so far; nextAt: when it's tried next (a try under way
  // holds it a few minutes); loggedAt: when it was last written to the operators' log; doneAt: when Stripe confirmed,
  // and the row goes 30 days after.
  billingCancels: defineTable({
    subscriptionId: v.string(),
    customerId: v.string(),
    tries: v.number(),
    lastError: v.optional(v.string()),
    nextAt: v.number(),
    loggedAt: v.optional(v.number()),
    doneAt: v.optional(v.number()),
    at: v.number(),
  })
    .index("by_subscription", ["subscriptionId"])
    .index("by_open", ["doneAt", "nextAt"]),

  // How fast a workspace starts work this minute (rateLimits.ts): AI calls (ai) and jobs started (jobs), one row per
  // workspace and kind for the minute that starts at `window`; the last minute's row goes when a new one starts.
  rateLimits: defineTable({
    workspaceId: v.id("workspaces"),
    kind: v.union(v.literal("ai"), v.literal("jobs")),
    window: v.number(),
    n: v.number(),
  }).index("by_workspace_kind", ["workspaceId", "kind", "window"]),

  // When a workspace first reached each step from sign-up to its first pursuit (FUNNEL_STEPS; funnel.ts), once each.
  funnel: defineTable({
    workspaceId: v.id("workspaces"),
    step: v.union(...FUNNEL_STEPS.map((s) => v.literal(s))),
    at: v.number(),
  })
    .index("by_workspace_step", ["workspaceId", "step"])
    .index("by_step", ["step", "at"]),

  // What one AI call of each step (task: the call's purpose without its detail, adminTotals.taskOf) costs across everyone,
  // the median of each workspace's average over this month and last (estimates.ts), refreshed daily: the estimate
  // before a person's own first call. workspaces: how many it's the median of.
  stepCosts: defineTable({
    task: v.string(),
    medianUsd: v.number(),
    workspaces: v.number(),
    at: v.number(),
  }).index("by_task", ["task"]),

  // Every email CareerBot sent (email.ts): to whom, what for, and how it went.
  emails: defineTable({
    to: v.string(),
    kind: emailKind,
    subject: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
    by: v.optional(v.id("users")),
    at: v.number(),
  })
    .index("by_at", ["at"])
    .index("by_to", ["to", "at"]),

  // Emails that go once per event (email.ts, sendOnce): the event's key (the kind and what it's about, like a workspace
  // and a month, or a notice and a workspace), claimed in the same transaction that decides to send, so a webhook
  // delivered again or work paused twice sends nothing more. status: pending while it's being sent (tried again after a
  // failure that may pass), then sent, or failed with why (a bounce, a refusal that won't change, or every try used);
  // attempts: how many tries it took. A failed one isn't sent again on its own. Names no workspace or person by id field.
  emailOnce: defineTable({
    key: v.string(),
    status: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    attempts: v.number(),
    error: v.optional(v.string()),
    at: v.number(),
  }).index("by_key", ["key"]),

  // Notices an operator sent from Settings, Platform (notices.ts): a change to the Terms (to every account) or to a
  // plan's price (to everyone paying for it), when it applies (effectiveAt, UTC day start), what changes (the Terms'
  // changes in plain words; the plan, its new price in cents and the interval), who sent it, and how many emails went
  // out (sent) as its pages ran; doneAt once every page ran.
  notices: defineTable({
    kind: v.union(v.literal("terms"), v.literal("price")),
    effectiveAt: v.number(),
    changes: v.optional(v.array(v.string())),
    planId: v.optional(v.id("plans")),
    planName: v.optional(v.string()),
    fromCents: v.optional(v.number()),
    cents: v.optional(v.number()),
    interval: v.optional(v.union(v.literal("month"), v.literal("year"))),
    by: v.id("users"),
    at: v.number(),
    sent: v.number(),
    doneAt: v.optional(v.number()),
  }).index("by_at", ["at"]),

  // Each AI model's highest prices across the providers OpenRouter may route it to (USD per token, and per request),
  // what AI calls reserve against the budget (modelPrices.ts). fixed: false for routers whose price depends on the
  // model they pick. maxTokens: the most any provider writes in one reply. context: the most tokens any provider takes
  // in one request, prompt and reply together. structured: some provider keeps a reply to a JSON schema. target: for an
  // alias ("~vendor/name-latest"), the model it pointed at when read, whose prices these are and which calls go to.
  // Refreshed hourly and when a call finds one missing or an hour old.
  modelPrices: defineTable({
    model: v.string(),
    prompt: v.number(),
    completion: v.number(),
    request: v.number(),
    fixed: v.boolean(),
    maxTokens: v.optional(v.number()),
    context: v.optional(v.number()),
    structured: v.optional(v.boolean()),
    // No provider of it takes JSON mode (response_format json_object; Perplexity refuses it): asked for JSON in words only.
    noJsonMode: v.optional(v.boolean()),
    // A decision model (OpenRouter's output_modalities "decisions"): answered through the Decisions API, not chat.
    decisions: v.optional(v.boolean()),
    target: v.optional(v.string()),
    at: v.number(),
  }).index("by_model", ["model"]),

  // Monthly limits the person sets. No row means no AI budget yet, so nothing is spent.
  budgets: defineTable({
    workspaceId: v.id("workspaces"),
    aiMonthlyUsd: v.number(),
    apolloMonthlyCredits: v.number(),
    // Maximum cycle usage authorized by Apollo, including local calls already made. A delayed
    // balance response can't restore debits. Exclude consumption predating our first balance.
    apolloWindow: v.optional(v.object({ start: v.number(), end: v.optional(v.number()), ceiling: v.number(), limit: v.number(), prior: v.number() })),
    // "on": automated Apollo work runs; "onRequest": only when the person asks; "paused": never.
    apolloMode: v.union(v.literal("on"), v.literal("onRequest"), v.literal("paused")),
  }).index("by_workspace", ["workspaceId"]),

  // Background work. A job that hits a budget is paused, not failed, and resumes where it left off. Cancelled: stopped
  // from Activity (jobs.cancel); a running one stops at its next step, and what it already finished stays.
  jobs: defineTable({
    workspaceId: v.id("workspaces"),
    kind: v.union(v.literal("firstCall"), v.literal("extract"), v.literal("storyUpdate"), v.literal("rework"), v.literal("compare"), v.literal("goals"), v.literal("check"), v.literal("limitRule"), v.literal("insights"), v.literal("followups"), v.literal("resume"), v.literal("style"), v.literal("taste"), v.literal("directions"), v.literal("duplicates"), v.literal("discover"), v.literal("enrich"), v.literal("roles"), v.literal("roleFit"), v.literal("project"), v.literal("skills"), v.literal("sameWork"), v.literal("letter"), v.literal("ask"), v.literal("outreach"), v.literal("followUp"), v.literal("driveSync"), v.literal("lineCheck"), v.literal("lineUpdate"), v.literal("merge"), v.literal("unmerge")),
    args: v.any(),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("paused"), v.literal("done"), v.literal("failed"), v.literal("cancelled")),
    pausedFor: v.optional(v.union(v.literal("openrouter"), v.literal("apollo"))),
    result: v.optional(v.any()),
    error: v.optional(v.string()),
    // When it last started running, and how many times it was started; an interrupted run is picked up again.
    startedAt: v.optional(v.number()),
    attempts: v.optional(v.number()),
    // Steps a run has finished (e.g. each paid Apollo search), so a resumed run doesn't pay for them again.
    done: v.optional(v.array(v.object({ step: v.string(), result: v.any() }))),
    // Done or failed and in the reports' count of it (tallies jobDone, jobFailed).
    tallied: v.optional(v.boolean()),
    // Who started it (unset: from before it was kept).
    origin: v.optional(origin),
    // When it was cleared off Activity's list (activity.clear); the job itself stays.
    clearedAt: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_kind", ["workspaceId", "kind"])
    .index("by_status", ["status"])
    // by_workspace_status: a workspace's paused work (jobs.resumePaused); by_status_started: running work past STALE_MS
    // (jobs.recoverStuck).
    .index("by_workspace_status", ["workspaceId", "status"])
    .index("by_status_started", ["status", "startedAt"])
    .index("by_status_cleared", ["status", "clearedAt"]),

  // A person's own account of a job, project or what they want next. Written in any order.
  // "goals" is the single goals narrative; "career" covers an employer or project; "note" is a quick addition.
  narratives: defineTable({
    workspaceId: v.id("workspaces"),
    kind: v.union(v.literal("career"), v.literal("goals"), v.literal("note")),
    title: v.string(),
    body: v.string(),
    version: v.number(),
    updatedAt: v.number(),
    // Set when they rejected it as a source: what came from it stops counting (sources.ts) until they restore it.
    rejectedAt: v.optional(v.number()),
    // Why they rejected it, when they said (cleared on restore).
    rejectedBecause: v.optional(v.string()),
    // The role it's about, when they linked it to one (a quick note on Brightwater): the role item's roleKey.
    roleKey: v.optional(v.string()),
    // The project it tells, when it's a project's story: written from its repository when the project is read, theirs
    // to edit like any story (the project item's projectKey).
    projectKey: v.optional(v.string()),
    // Update my story (storyUpdate.ts): changes waiting to be taken or left. Each is a passage found once in
    // `version`'s words and how it should read, with the fact it comes from, or (`add`) a paragraph of their own words
    // to add at the end (storyAdditions.ts), with the note it comes from (`noteId`), folded in once taken. `runId`: the
    // run that proposed corrections (none when only additions wait). `caughtUpAt`: when the story last held every
    // correction made by then.
    update: v.optional(v.object({
      runId: v.optional(v.id("jobs")), at: v.number(), version: v.number(),
      changes: v.array(v.object({ find: v.string(), put: v.string(), why: v.string(), factId: v.optional(v.id("items")), add: v.optional(v.boolean()), noteId: v.optional(v.id("narratives")) })),
    })),
    caughtUpAt: v.optional(v.number()),
    // A note taken into a job's story (storyAdditions.ts): kept, so what cites it still resolves, but out of the
    // evidence and the list; a line citing it counts as resting on a changed story (the one it's folded into).
    foldedInto: v.optional(v.id("narratives")),
  })
    .index("by_workspace", ["workspaceId", "updatedAt"])
    .index("by_workspace_kind", ["workspaceId", "kind"])
    .index("by_rejected", ["workspaceId", "rejectedAt"])
    .index("by_project", ["workspaceId", "projectKey"]),

  // Every saved version of a narrative, so changes can be compared and rolled back.
  narrativeVersions: defineTable({
    workspaceId: v.id("workspaces"),
    narrativeId: v.id("narratives"),
    version: v.number(),
    title: v.string(),
    body: v.string(),
    at: v.number(),
  })
    .index("by_narrative", ["narrativeId", "version"])
    .index("by_workspace", ["workspaceId"]),

  // Everything CareerBot understands about a person, as proposals they review.
  // kind "direction": a kind of work they want next (from the goals narrative). "limit": a hard limit (pay, place, travel...).
  // kind "role": a structured record entry (employer, title, dates...). "fact": what they did in a role.
  // "followup": an optional question whose answer would sharpen the record; "approved" once answered, "skipped" if not now.
  // "conflict": a question where a narrative disagrees with the approved record; "approved" once answered.
  // "context": background that sharpens facts but isn't reviewed. "insight": a cross-record observation.
  // "project": one of their GitHub repositories as an entry of its own, with facts read from its files.
  // "skill", "tool", "certification": what the record shows they know or hold, with where it shows it (skills.ts).
  // Each kind has its own `data` shape (itemShapes.ts); the database refuses a row that doesn't match its kind.
  items: defineTable(
    v.union(
      item("role", roleData),
      item("fact", factData),
      item("context", contextData),
      item("insight", insightData),
      item("direction", directionData),
      item("limit", limitData),
      item("conflict", conflictData),
      item("followup", followupData),
      item("project", projectData),
      item("skill", skillData),
      item("tool", skillData),
      item("certification", skillData),
      item("education", educationData),
    ),
  )
    .index("by_workspace_kind_status", ["workspaceId", "kind", "status"])
    .index("by_run", ["runId"])
    // Search (⌘K, search.everything): facts and insights by their words, and the named kinds (projects, skills, tools,
    // certifications, directions) by their names.
    .searchIndex("search_text", { searchField: "data.text", filterFields: ["workspaceId", "kind"] })
    .searchIndex("search_name", { searchField: "data.name", filterFields: ["workspaceId", "kind"] }),

  // A task's own model and reasoning effort, when it has one. No row: the task uses the workspace's default
  // (aiDefaults), except decision tasks (aiTasks.ts DECISION_TASKS), which only ever use their own.
  aiSettings: defineTable({
    workspaceId: v.id("workspaces"),
    task: storedTask,
    model: v.string(),
    reasoning: v.optional(reasoningLevel),
  }).index("by_workspace_task", ["workspaceId", "task"]),

  // The one model and reasoning effort a workspace uses for every task without its own choice. At most one per workspace.
  aiDefaults: defineTable({
    workspaceId: v.id("workspaces"),
    model: v.string(),
    reasoning: v.optional(reasoningLevel),
  }).index("by_workspace", ["workspaceId"]),

  // The contact block at the top of every exported resume. One per workspace, written by the person.
  profiles: defineTable({
    workspaceId: v.id("workspaces"),
    name: v.string(),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    location: v.optional(v.string()),
    links: v.array(v.string()),
  }).index("by_workspace", ["workspaceId"]),

  // Companies found for the workspace, from Apollo searches, the web search or added by hand. One row per company.
  companies: defineTable({
    workspaceId: v.id("workspaces"),
    apolloId: v.optional(v.string()),
    name: v.string(),
    domain: v.optional(v.string()),
    websiteUrl: v.optional(v.string()),
    linkedinUrl: v.optional(v.string()),
    foundedYear: v.optional(v.number()),
    // Filled in from free sources: the company's own website and its public job board. Each part says where it came from.
    details: v.optional(
      v.object({
        summary: v.optional(v.string()),
        siteDescription: v.optional(v.string()),
        industry: v.optional(v.union(...INDUSTRIES.map((x) => v.literal(x)))),
        size: v.optional(v.union(...SIZES.map((x) => v.literal(x)))),
        board: v.optional(v.object({ provider: v.union(...BOARD_PROVIDERS.map((p) => v.literal(p))), slug: v.string(), url: v.string(), foundBy: v.optional(v.string()) })),
        jobs: v.optional(v.object({ open: v.number(), remote: v.number(), matching: v.array(v.object({ title: v.string(), url: v.string(), location: v.optional(v.string()), direction: v.string() })) })),
        sources: v.array(v.string()),
        at: v.number(),
      }),
    ),
    // How well it fits each direction, judged from its details against the approved direction and limits.
    fit: v.optional(v.array(v.object({ directionId: v.id("items"), level: v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none")), reason: v.string() }))),
    fitAt: v.optional(v.number()),
    // When a roles pass's read of its board found its matching roles changed since fitAt (a matching title appeared or
    // went): its fit is judged again in the next fill-in batch (enrich.refreshFit), which clears this.
    fitStale: v.optional(v.number()),
    // A job board link they gave, used instead of looking for one (for sites that hide their board).
    boardUrl: v.optional(v.string()),
    // Set when they ask for a company to be checked again; checked before anything else.
    recheckAt: v.optional(v.number()),
    // Their roles, as last read from the job board: when it last read (at) or last failed (failedAt), how many roles were
    // read, the board's own total when it gives one, and whether the board was searched by their titles rather than read
    // whole (searched; unset on reads from before it was kept). rolesCheckAt: they asked for the roles to be read again
    // (for a company that isn't a Target or Maybe, read once).
    roles: v.optional(v.object({ at: v.optional(v.number()), failedAt: v.optional(v.number()), read: v.number(), total: v.optional(v.number()), searched: v.optional(v.boolean()) })),
    rolesCheckAt: v.optional(v.number()),
    // The compact posting crawl index has been built for this company's pre-existing postings.
    postingsIndexed: v.optional(v.boolean()),
    // A roles worker working out what the company repeats across its postings, so others wait instead of doing it too.
    textsCleaning: v.optional(v.object({ by: v.string(), at: v.number() })),
    // AI judgment against their approved company goals: a signal with a reason, never a verdict. keep: their override.
    goals: v.optional(v.object({ level: v.union(v.literal("fits"), v.literal("partly"), v.literal("doesnt"), v.literal("unknown")), reason: v.string(), keep: v.optional(v.boolean()), at: v.number() })),
    // Their own rating. "excited" makes it a target. reason: why it's not for them, when they said.
    rating: v.optional(v.object({ value: v.union(v.literal("excited"), v.literal("maybe"), v.literal("no")), reason: v.optional(v.string()), at: v.number() })),
    // Not a place to work (a recruiter, job board, association…). Kept and shown, so it can be restored.
    screened: v.optional(v.object({ employer: v.boolean(), kind: v.string(), by: v.union(v.literal("rule"), v.literal("ai"), v.literal("you")), at: v.number() })),
    // Archived: out of every list until restored, its rating kept as it was; its roles aren't read while it is. Says
    // nothing about the company (unlike Not for me, which steers the search).
    archived: v.optional(v.object({ at: v.number() })),
    // Every way it was found: which direction, by its criteria or as a lookalike of seed companies (Apollo), or by the
    // web search (findCompanies.ts): "relevant" fits the direction, hiring or not; "hiringNow" has an open role for it.
    // A web find says where it came from (source: a web search, or a job-board search) and the page it was seen on.
    found: v.array(
      v.object({
        directionId: v.optional(v.id("items")),
        via: v.union(v.literal("criteria"), v.literal("lookalike"), v.literal("hiring"), v.literal("large"), v.literal("hand"), v.literal("relevant"), v.literal("hiringNow")),
        source: v.optional(v.union(v.literal("aiSearch"), v.literal("jobBoards"))),
        evidence: v.optional(v.string()),
        runId: v.optional(v.id("jobs")),
        at: v.number(),
      }),
    ),
    // In the reports' counts: of companies found (tallies companies), and of targets while it is one (targets).
    talliedFound: v.optional(v.boolean()),
    talliedTarget: v.optional(v.boolean()),
    at: v.number(),
  })
    .index("by_workspace", ["workspaceId", "at"])
    .index("by_workspace_apollo", ["workspaceId", "apolloId"])
    .index("by_workspace_domain", ["workspaceId", "domain"])
    .index("by_rating", ["workspaceId", "rating.value"])
    // Companies you like: their own companies as a name is typed (companyLookup.suggest).
    .searchIndex("search_name", { searchField: "name", filterFields: ["workspaceId"] }),

  // Every role read from the job boards of Targets and Maybe companies (and of any company whose roles they asked to
  // check once). One row per role at a company: a role listed twice (same board id, or same title and location) is one
  // row. closedAt: gone from a complete read of the board.
  postings: defineTable({
    workspaceId: v.id("workspaces"),
    companyId: v.id("companies"),
    provider: v.union(v.literal("manual"), ...BOARD_PROVIDERS.map((p) => v.literal(p))),
    // The board's own id for the role, or its link when the board has none.
    externalId: v.string(),
    url: v.string(),
    // The board's own application link, when it gives one apart from the role's page.
    applyUrl: v.optional(v.string()),
    title: v.string(),
    location: v.optional(v.string()),
    remote: v.boolean(),
    // When its full description was looked for, and whether there was one (the text is in postingTexts).
    descriptionAt: v.optional(v.number()),
    hasDescription: v.optional(v.boolean()),
    postedAt: v.optional(v.number()),
    // Its details as the job board states them (pay, setup, employment type…), kept from every read; they win over
    // what the AI read (details). The two are merged, each field with where it came from (roleDetails.ts).
    boardDetails: v.optional(detailsValidator),
    // What judging read from its description (details), and its two-part brief: job, what it is (from the posting
    // only); forYou, why it fits them and what's thin (from their approved record only). at: when judged.
    details: v.optional(v.object({ ...detailsValidator.fields, at: v.number() })),
    brief: v.optional(v.object({ job: v.string(), forYou: v.string(), at: v.number() })),
    firstSeen: v.number(),
    // Old exports may carry this; indexing consumes it once. New crawl freshness lives in postingCrawls.
    lastSeen: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    // How well it fits each approved direction, judged from its description. Judged only for directions the sort passed
    // it to; "none" when judged and not fitting. score: 0 to 100 (unset on verdicts from before scores). method: what
    // judged it; sortedBy: what sorted it there; directionAt: when the direction had last changed as of this verdict, so
    // a verdict from before a change shows. Verdicts from before sorting have neither. rubric: how it was scored
    // (roleRubric.ts; unset: v1, from before rubrics); stretch: under v2, the gaps between the role and them, in short
    // plain words (unset: none).
    fit: v.optional(
      v.array(
        v.object({
          directionId: v.id("items"),
          level: v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none")),
          reason: v.optional(v.string()),
          score: v.optional(v.number()),
          method: v.union(v.literal("model"), v.literal("jev")),
          sortedBy: v.optional(sortedWith),
          directionAt: v.optional(v.number()),
          rubric: v.optional(rubric),
          stretch: v.optional(v.array(v.string())),
        }),
      ),
    ),
    fitAt: v.optional(v.number()),
    // The quick sort before judging: the directions it could plausibly be (only those are judged; the rest are sorted
    // out), every direction it was sorted against with when that direction had last changed, and what sorted it.
    sort: v.optional(
      v.object({
        directionIds: v.array(v.id("items")),
        against: v.array(v.object({ directionId: v.id("items"), directionAt: v.number() })),
        method: sortedWith,
        at: v.number(),
      }),
    ),
    // Directions they asked to rank this role for again (roles.rankAgain): sorted, then judged, on the next pass.
    // Existing verdicts stay intact until new ones replace them (`rejudge` marks directions awaiting a fresh verdict).
    rerank: v.optional(v.array(v.id("items"))),
    rejudge: v.optional(v.array(v.id("items"))),
    // A pass's next step for it: its description, the sort, or judging. A worker claims it (claimedBy, claimedAt) before
    // working on it, so no two work on the same role; a claim older than 10 minutes is free again.
    queue: v.optional(v.union(v.literal("text"), v.literal("sort"), v.literal("judge"))),
    claimedAt: v.optional(v.number()),
    claimedBy: v.optional(v.string()),
    // Where it sits among the free roles of its step: a random number from 0 to 1, given when it's first queued. Workers
    // claiming at once each start at a random place, so they rarely reach for the same roles.
    spot: v.optional(v.number()),
    // A step that failed: how many times this pass, when last, and why. Three in one pass set it aside until the next.
    failed: v.optional(v.object({ count: v.number(), at: v.number(), error: v.string() })),
    // Their own rating, and for "no" the reason they gave (optional). "no" keeps the role, set aside, so it can be restored.
    rating: v.optional(v.object({ value: v.union(v.literal("interested"), v.literal("no")), at: v.number(), reason: v.optional(v.string()) })),
  })
    .index("by_workspace", ["workspaceId", "closedAt"])
    .index("by_company", ["companyId", "closedAt"])
    .index("by_external", ["workspaceId", "companyId", "provider", "externalId"])
    .index("by_url", ["workspaceId", "companyId", "url"])
    .index("by_queue", ["workspaceId", "queue", "claimedAt", "spot"])
    .index("by_closed_queue", ["workspaceId", "queue", "closedAt"])
    // Roles they turned down, for ranking's preferences.
    .index("by_rating", ["workspaceId", "rating.value"])
    // Roles by title: a company's, for its page in Companies; the workspace's, for search (⌘K, search.everything).
    .searchIndex("search_title", { searchField: "title", filterFields: ["companyId", "workspaceId"] }),

  // Crawl identity and freshness, separate from content so an unchanged daily board read doesn't wake role lists.
  postingCrawls: defineTable({
    workspaceId: v.id("workspaces"),
    companyId: v.id("companies"),
    postingId: v.id("postings"),
    roleKey: v.string(),
    lastSeen: v.number(),
    closedAt: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_posting", ["postingId"])
    .index("by_company_seen", ["companyId", "closedAt", "lastSeen"])
    .index("by_role", ["companyId", "roleKey", "closedAt"]),

  // A worker records its own pass-level problem or budget refusal without contending on shared discovery settings.
  rolePassEvents: defineTable({
    workspaceId: v.id("workspaces"),
    since: v.number(),
    kind: v.union(v.literal("problem"), v.literal("budget")),
    at: v.number(),
    message: v.string(),
  })
    .index("by_workspace", ["workspaceId", "since"])
    .index("by_pass_kind", ["workspaceId", "since", "kind"]),

  // Where each listed role stands for each approved direction, and for all of them together (no directionId: its best
  // verdict, from `best`), kept in step with its posting (roles.ts, ranker), so the Roles page reads a page at a time,
  // best score first, filtered, however many there are. One row per role and direction it has a verdict for or was
  // sorted out of, while it's open at a Target or Maybe company; a role waiting to be ranked has none.
  // state: judged, sortedOut, or against a firm limit. A preference gap ranks below other eligible roles;
  // missing evidence is flagged separately. The rest are what the Roles page filters on, copied from the role,
  // its details (board first) and its company: payMin is the low end of its pay in yearly US dollars (unset when it
  // isn't in dollars or not listed); newest: when it was posted, else first seen. at: when the direction had last
  // changed as of the ranking (the oldest of its directions for the all-directions row).
  roleRanks: defineTable({
    workspaceId: v.id("workspaces"),
    directionId: v.optional(v.id("items")),
    best: v.optional(v.id("items")),
    postingId: v.id("postings"),
    companyId: v.id("companies"),
    companyRating: v.union(v.literal("excited"), v.literal("maybe")),
    state: v.union(v.literal("judged"), v.literal("sortedOut"), v.literal("against")),
    meetsPreferences: v.optional(v.boolean()),
    hasUnknowns: v.optional(v.boolean()),
    level: v.optional(v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none"))),
    score: v.optional(v.number()),
    rating: v.optional(v.union(v.literal("interested"), v.literal("no"))),
    payMin: v.optional(v.number()),
    payMax: v.optional(v.number()),
    setup: v.optional(v.union(...SETUPS.map((s) => v.literal(s)))),
    seniority: v.optional(v.union(...LEVELS.map((s) => v.literal(s)))),
    employmentType: v.optional(v.union(...EMPLOYMENT_TYPES.map((s) => v.literal(s)))),
    yearsAsked: v.optional(v.number()),
    travel: v.optional(v.number()),
    clearance: v.optional(v.union(...CLEARANCES.map((s) => v.literal(s)))),
    visa: v.optional(v.boolean()),
    // Its places, lower case, joined by "|", and the countries they name: the location filter reads these.
    places: v.optional(v.string()),
    countries: v.optional(v.array(v.string())),
    postedAt: v.optional(v.number()),
    newest: v.number(),
    // In the reports' counts: a direction's row in its count of listed roles (tallies roles), the all-directions row's
    // becoming a strong fit in strongRoles.
    tallied: v.optional(v.boolean()),
    at: v.number(),
  })
    .index("by_posting", ["postingId"])
    .index("by_score", ["workspaceId", "directionId", "state", "meetsPreferences", "score", "newest"])
    .index("by_newest", ["workspaceId", "directionId", "state", "newest"])
    .index("by_posted", ["workspaceId", "directionId", "state", "postedAt"])
    .index("by_ranked", ["workspaceId", "directionId", "at"]),

  // A role's full description as plain text (up to 8,000 characters), as read. Kept apart so lists of roles stay small.
  // clean: the same without what the company repeats across its postings (boilerplate.ts); what the AI reads.
  postingTexts: defineTable({
    workspaceId: v.id("workspaces"),
    postingId: v.id("postings"),
    text: v.string(),
    clean: v.optional(v.string()),
  })
    .index("by_posting", ["postingId"])
    .index("by_workspace", ["workspaceId"]),

  // Company search settings: the companies they like (by website), and what Apollo knows the ones to find more like as.
  discovery: defineTable({
    workspaceId: v.id("workspaces"),
    // Companies you like (Search settings): each one's website and its name when known. Every one is added to their
    // companies at every search; `like`: every direction's search also finds more like it (on unless they turn it off).
    // `add` is from before one list (0.14.0's Add to my companies): discovery.foldLikes drops it, a row not folded yet
    // reads without it (discovery.likesOf), and it goes once every deployment has folded.
    likes: v.optional(v.array(v.object({ domain: v.string(), name: v.optional(v.string()), like: v.boolean(), add: v.optional(v.boolean()) }))),
    // Before likes: seed websites (find more like) and websites they'd name (add). discovery.foldLikes moves them into
    // likes; a row not folded yet reads as folded (discovery.likesOf). Dropped once every deployment has folded.
    seeds: v.optional(v.array(v.string())),
    named: v.optional(v.array(v.string())),
    // Last resort when no public job board is found: Apollo's job postings (1 credit per company). Off unless they turn it on.
    apolloJobs: v.optional(v.boolean()),
    // How companies are found (findCompanies.ts): Apollo, Apollo plus the web search, or the web search alone. Unset:
    // Apollo when they've added an Apollo key, else the web search.
    finding: v.optional(v.union(v.literal("apollo"), v.literal("apolloWeb"), v.literal("web"))),
    // Roles passes started before this are stopped at their next step.
    rolesStoppedAt: v.optional(v.number()),
    // Failures in the roles pass started at `since` that weren't about any one role (a bug, a limit, OpenRouter down):
    // how many, when last, and the last error. Too many stop the pass.
    rolesProblems: v.optional(v.object({ since: v.number(), count: v.number(), at: v.number(), error: v.string() })),
    // The AI budget refused a call in the roles pass started at `since` (why, as budgets.reserve said): the pass hands
    // out no more AI work, and pauses with this once no AI call is still running. Cleared when the pass runs again.
    rolesBudget: v.optional(v.object({ since: v.number(), at: v.number(), message: v.string() })),
    // From before Sorting roles took any model: "jev" meant sorting used the workspace's "roleSortJev" model (still read by
    // aiSettings.choiceFor until they choose a Sorting roles model, which clears this). Nothing sets it now.
    roleSort: v.optional(v.union(v.literal("model"), v.literal("jev"))),
    // Whether judging counts how big a stretch a role is (rubric v2, roleRubric.ts): unset or true, it does; false, v1.
    stretch: v.optional(v.boolean()),
    // Learn from your ratings: targets seed lookalike searches, turned-down companies aren't found again, and what
    // they turned down (companies, roles) and why reaches fit and ranking as preferences. Unset or true: on.
    learn: v.optional(v.boolean()),
    // Update fit as roles change: a company whose matching roles change in a roles pass has its fit judged again
    // (automated AI work in their budget). Unset or true: on.
    fitRefresh: v.optional(v.boolean()),
    // Auto-update scores & rules when goals change: small stale-role refreshes (<= 500 roles for an edited direction)
    // and reworded limit rule updates run quietly in the background. Unset or true: on.
    autoAdapt: v.optional(v.boolean()),
    // Directions whose stale-roles banner the user dismissed for that exact changedAt timestamp.
    staleDismissed: v.optional(v.array(v.object({ directionId: v.id("items"), changedAt: v.number() }))),
    // How goals shape the company search (BUILD.md "Goals are explicit"). Unset: steer and rank.
    lens: v.optional(v.object({ industries: v.union(v.literal("steer"), v.literal("only"), v.literal("ignore")), judge: v.union(v.literal("off"), v.literal("rank"), v.literal("hide")) })),
    // Seeds looked up in Apollo: its id and name, or null when Apollo has no such company.
    resolved: v.array(v.object({ domain: v.string(), apolloId: v.union(v.string(), v.null()), name: v.optional(v.string()) })),
  }).index("by_workspace", ["workspaceId"]),

  // Plain-text resumes written from the approved record. Every version is kept.
  resumes: defineTable({
    workspaceId: v.id("workspaces"),
    // Structured resume (resumeDoc.ts). Early versions only have plain text.
    doc: v.optional(resumeDoc),
    text: v.optional(v.string()),
    // Where this resume differs from the resume settings, chosen by the person. `doc` changes only when they add a
    // proposed line (Add what's new, `additions`). A base resume overrides folds and career breaks; a direction or
    // tailored one also titles. A new one starts with the overrides of the one it's made from.
    layout: v.optional(resumeLayout),
    // A paid summary/line rewrite waits without changing the usable resume. History keeps only the changed part.
    // stories: the story versions it was written from (marks: fact marks, on drafts from before).
    partRun: v.optional(v.id("jobs")),
    partDraft: v.optional(v.object({ ...wording, runId: v.id("jobs"), before: v.string() })),
    partHistory: v.optional(v.array(partEdit)),
    // Number of older decisions already moved to resumeEdits.
    archivedEdits: v.optional(v.number()),
    // What it was written from (resumeBasis.ts): each approved role, fact, project and insight, and a direction resume's
    // direction, with a mark of its content, so what changed since can be listed. Base and direction resumes only;
    // tailored ones are frozen. Unset on versions from before it was kept: unknown until rewritten.
    writtenFrom: v.optional(resumeBasis),
    // The facts its lines cite as they read after a line update was applied (factChanges.ts).
    cites: v.optional(factMarks),
    // Versions from before writtenFrom kept only counts of what they were written from. Nothing reads them.
    basedOn: v.optional(v.object({ roles: v.number(), facts: v.number(), insights: v.number() })),
    // A version written from Resume updates, waiting for them to keep or discard it.
    toReview: v.optional(v.boolean()),
    // A waiting version they discarded, with their reason if they gave one. Kept (never current, never waiting) so Undo
    // can bring it back and Review can show the reason.
    // Set aside: discarded from Resume updates (with their reason), or trashed with the whole resume (Start over), which
    // is never listed, restored or read for a reason; the row stays for what points to it (a pursuit, a letter).
    discarded: v.optional(v.object({ at: v.number(), reason: v.optional(v.string()), trashed: v.optional(v.literal(true)) })),
    // A version kept from Resume updates: when it was written (at is when it was kept), so Undo can put it back.
    writtenAt: v.optional(v.number()),
    model: v.string(),
    // The job that wrote it, so a retried run never saves a second copy.
    runId: v.optional(v.id("jobs")),
    // Optional post-write audit: any 6+ word phrases matching the style reference that weren't in the user's stories/record.
    styleOverlaps: v.optional(v.array(v.string())),
    // Private explanation of this draft’s emphasis, outside the document and its sent copies.
    editorialNote: v.optional(v.string()),
    // A direction resume has a direction; a tailored one also has the posting it was tailored to (its text, and the role
    // on the Roles page it came from when it came from one) and a requirements map. Neither: the base resume.
    directionId: v.optional(v.id("items")),
    posting: v.optional(v.string()),
    postingId: v.optional(v.id("postings")),
    // Each requirement with the passages of their stories it rests on (sources; factIds on maps from before).
    requirements: v.optional(
      v.array(v.object({ requirement: v.string(), strength: v.union(v.literal("strong"), v.literal("partial"), v.literal("thin")), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)), note: v.optional(v.string()) })),
    ),
    // Tailored resumes: per role, a title in the posting's wording that the role's approved facts support. Suggestions only.
    postingTitles: v.optional(v.array(v.object({ roleKey: v.string(), title: v.string() }))),
    // A version restored from History: the older version it copies.
    restoredFrom: v.optional(v.id("resumes")),
    // Lines taken out of this version with Remove (dropLine), the last few, so Undo puts back exactly what was there.
    removedLines: v.optional(v.array(v.object({ bullet, index: v.number(), state: v.union(v.literal("pinned"), v.literal("hidden"), v.null()), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)) }))),
    // What they asked this version to change when they wrote it again (Write again, Tailor again, or a Discard reason).
    note: v.optional(v.string()),
    // In the reports' counts of versions kept (resumeKept, and resumeUpdated when it has writtenAt) or of tailored ones.
    tallied: v.optional(v.boolean()),
    // Add what's new, on the current version while they go through it: lines proposed for what's new in the record
    // since it was written. `before`: the version as it was when proposed; `basis`: the record's basis then (the marks
    // of the facts the lines rest on). Each line is added, skipped (with their reason) or not yet decided.
    additions: v.optional(
      v.object({
        at: v.number(),
        runId: v.id("jobs"),
        before: v.object({ doc: resumeDoc, writtenFrom: v.optional(resumeBasis) }),
        basis: resumeBasis,
        lines: v.array(
          v.object({
            text: v.string(),
            factIds: v.array(v.string()),
            sources: v.optional(v.array(storySource)),
            roleKey: v.optional(v.string()),
            projectKey: v.optional(v.string()),
            state: v.optional(v.union(v.literal("added"), v.literal("skipped"))),
            reason: v.optional(v.string()),
          }),
        ),
      }),
    ),
    // Lines they skipped from Add what's new: a fact with the same mark is never proposed again for this resume. Carried
    // to the next version, like its bullets.
    skipped: v.optional(v.array(v.object({ text: v.string(), factIds: v.array(v.string()), marks: v.array(v.string()), reason: v.optional(v.string()), at: v.number() }))),
    at: v.number(),
  })
    .index("by_workspace", ["workspaceId", "at"])
    .index("by_run", ["runId"])
    .index("by_direction", ["workspaceId", "directionId", "at"])
    .index("by_current", ["workspaceId", "directionId", "posting", "toReview", "at"])
    .index("by_waiting", ["workspaceId", "directionId", "posting", "toReview", "discarded.at", "at"])
    .index("by_review", ["workspaceId", "toReview"])
    .index("by_posting_text", ["workspaceId", "posting", "postingId", "at"])
    .index("by_posting", ["workspaceId", "postingId", "at"]),

  resumeEdits: defineTable({
    workspaceId: v.id("workspaces"), resumeId: v.id("resumes"),
    start: v.number(), lastAt: v.number(), edits: v.array(partEdit),
  }).index("by_resume", ["workspaceId", "resumeId", "start"])
    .index("by_date", ["workspaceId", "resumeId", "lastAt"]),

  // A role they're going after, started from the Roles page (Start), or a company they write to with no open role
  // (Start outreach: no posting, titled with what they're after, on the Outreach path). They set its status; every
  // change is on its timeline, dated. Its role and company are copied when started, so it stands when the posting
  // closes. direction, score and level: the direction it's pursued for (the role's best fit, or any approved direction
  // they chose for it) and how the role scored for it then (unset when it had no score for that direction), kept for
  // outcomes. path: the path they chose (Apply, Outreach or both; pursuitSteps.pathOf joins it with what they did).
  // contactedAt: the first outreach message marked sent; appliedAt: the first time it was marked Applied; repliedAt:
  // the first reply from a person there. resumeId: the tailored resume they chose for it (unset: the newest tailored
  // to its role; with no role, its direction's resume); its cover letter is its newest (letters). answers: answers to
  // application questions they saved, each with the approved facts it rests on. sent: set when it reaches Applied,
  // Interviewing or Offer: the resume exactly as shown then, the cover letter and the answers, kept as sent (answers
  // unset: sent before answers were kept); cleared if they go back to Preparing. changedAt: its last activity.
  pursuits: defineTable({
    workspaceId: v.id("workspaces"),
    postingId: v.optional(v.id("postings")),
    companyId: v.id("companies"),
    title: v.string(),
    company: v.string(),
    directionId: v.optional(v.id("items")),
    direction: v.optional(v.string()),
    score: v.optional(v.number()),
    level: v.optional(v.union(v.literal("strong"), v.literal("some"), v.literal("weak"), v.literal("none"))),
    status: pursuitStatus,
    closedReason: v.optional(closedReason),
    nextStep: v.optional(v.string()),
    path: v.optional(pursuitPath),
    contactedAt: v.optional(v.number()),
    appliedAt: v.optional(v.number()),
    repliedAt: v.optional(v.number()),
    // The interview day they set (YYYY-MM-DD, their calendar), for the Prepare reminder.
    interviewAt: v.optional(v.string()),
    // A reminder put off until a day (YYYY-MM-DD, their calendar): it doesn't show before then, and comes back with the
    // same step (pursuitSteps.remindersOf). Snoozing isn't activity, so changedAt stays.
    snoozed: v.optional(v.object({ rule: reminderRule, until: v.string() })),
    resumeId: v.optional(v.id("resumes")),
    // An internal move (internalMove.ts). internal: their own answer to whether they work at its company now (unset:
    // told from their record). known: what they know as an insider, sorted and approved item by item.
    internal: v.optional(v.boolean()),
    known: v.optional(v.array(known)),
    // sources: the passages of their stories an answer rests on (factIds and cites: facts, on answers from before).
    answers: v.optional(v.array(applicationAnswer)),
    answerCount: v.optional(v.number()), // when stored separately in pursuitMaterials
    sent: v.optional(
      v.object({
        at: v.number(),
        resumeId: v.optional(v.id("resumes")),
        resume: v.optional(shownDoc),
        letterId: v.optional(v.id("letters")),
        letter: v.optional(v.string()),
        answers: v.optional(v.array(sentAnswer)),
        separate: v.optional(v.number()), // number of frozen pieces
      }),
    ),
    // Once paged, only the facts used by reminders and reports stay here; pursuitEvents has the full timeline.
    timeline: v.array(timelineEntry),
    eventNumber: v.optional(v.number()),
    eventCount: v.optional(v.number()), // includes the prefix, excludes undone events
    changedAt: v.number(),
    at: v.number(),
  })
    .index("by_workspace", ["workspaceId", "changedAt"])
    .index("by_posting", ["workspaceId", "postingId"]),

  pursuitEvents: defineTable({
    workspaceId: v.id("workspaces"), pursuitId: v.id("pursuits"),
    // Initial pages (negative numbers), then one row per event. Number, not date, breaks ties.
    number: v.number(), entries: v.array(timelineEntry),
    kind: v.optional(v.string()), at: v.optional(v.number()), active: v.optional(v.boolean()),
  }).index("by_pursuit", ["workspaceId", "pursuitId", "number"])
    .index("by_event", ["workspaceId", "pursuitId", "kind", "at", "number"])
    .index("by_activity", ["workspaceId", "pursuitId", "active", "number"]),

  pursuitMaterials: defineTable({
    workspaceId: v.id("workspaces"), pursuitId: v.id("pursuits"), sent: v.boolean(), part: v.number(),
    answers: v.optional(v.array(applicationAnswer)), sentAnswers: v.optional(v.array(sentAnswer)),
    resume: v.optional(shownDoc), letter: v.optional(v.string()),
  }).index("by_pursuit", ["workspaceId", "pursuitId", "sent", "part"]),

  // One confirmed version per pursuit, separate from board refreshes and the pursuit list. Replaced only on
  // explicit relink or refresh. Old pursuits without one still read their current posting until confirmed.
  pursuitPostings: defineTable({
    workspaceId: v.id("workspaces"),
    pursuitId: v.id("pursuits"),
    postingId: v.id("postings"),
    savedAt: v.number(),
    title: v.string(),
    location: v.optional(v.string()),
    url: v.string(),
    description: v.optional(v.string()),
    manual: v.boolean(),
  }).index("by_pursuit", ["workspaceId", "pursuitId"]),

  // People at a pursuit's company, found through Apollo when they asked (People: Find again). hiringManager: the one
  // most likely to be the role's hiring manager. group: the group they moved this person to (unset: worked out from the
  // title, contactGroups.groupOf). email: revealed only when they chose this person (1 Apollo credit, never twice for
  // the same Apollo person in a workspace). No apolloId: someone they added by hand, with the email they typed.
  // repliedAt: when they marked that this person answered.
  // draft: an outreach message written from the approved record (parts: what each of its four parts says), which they
  // send from their own email. sent: every message they marked sent, exactly as it was (subject, text, to whom, when);
  // a later draft never changes it.
  contacts: defineTable({
    workspaceId: v.id("workspaces"),
    pursuitId: v.id("pursuits"),
    apolloId: v.optional(v.string()),
    name: v.string(),
    title: v.optional(v.string()),
    hiringManager: v.optional(v.boolean()),
    group: v.optional(contactGroup),
    email: v.optional(v.string()),
    linkedinUrl: v.optional(v.string()),
    revealedAt: v.optional(v.number()),
    repliedAt: v.optional(v.number()),
    draft: v.optional(v.object({ subject: v.string(), text: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)), parts: v.optional(v.object({ who: v.string(), why: v.string(), fit: v.string(), ask: v.string() })), at: v.number() })),
    sent: v.optional(v.array(v.object({ subject: v.string(), text: v.string(), to: v.string(), at: v.number() }))),
    at: v.number(),
  })
    .index("by_pursuit", ["pursuitId", "at"])
    .index("by_apollo", ["workspaceId", "apolloId"]),

  // Which reminders a workspace wants (pursuitSteps.REMINDER_RULES). No row: all on.
  reminderSettings: defineTable({
    workspaceId: v.id("workspaces"),
    followUp: v.boolean(),
    prepare: v.boolean(),
    stale: v.boolean(),
  }).index("by_workspace", ["workspaceId"]),

  // Ask about this role: the conversation kept with a pursuit. from "you": their message (learned: the note it became
  // when it told something new about them, read into the record as proposals to review); from "careerbot": an answer
  // with the approved facts it rests on (kept: saved to the pursuit's answers). runId: the run that wrote an answer.
  pursuitMessages: defineTable({
    workspaceId: v.id("workspaces"),
    pursuitId: v.id("pursuits"),
    from: v.union(v.literal("you"), v.literal("careerbot")),
    text: v.string(),
    factIds: v.optional(v.array(v.string())),
    sources: v.optional(v.array(storySource)),
    kept: v.optional(v.boolean()),
    learned: v.optional(v.id("narratives")),
    runId: v.optional(v.id("jobs")),
    at: v.number(),
  })
    .index("by_pursuit", ["pursuitId", "at"])
    .index("by_workspace", ["workspaceId"])
    .index("by_run", ["runId"]),

  // Cover letters written for a pursuit, every version kept, newest in use. Paragraphs cite the passages of their
  // stories they rest on (sources; factIds on letters from before); edited: their own wording (a paragraph they changed
  // keeps no citations).
  letters: defineTable({
    workspaceId: v.id("workspaces"),
    pursuitId: v.id("pursuits"),
    paragraphs: v.array(v.object({ text: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)) })),
    edited: v.optional(v.boolean()),
    resumeId: v.optional(v.id("resumes")),
    model: v.optional(v.string()),
    runId: v.optional(v.id("jobs")),
    // The facts its paragraphs cite as they read, on a version made by a line update (factChanges.ts).
    cites: v.optional(factMarks),
    // What they asked this letter to change when they wrote it again.
    note: v.optional(v.string()),
    // The voice it was written in (writingGuides.VOICES); unset on letters from before there was one, or in their words.
    voice: v.optional(voiceLevel),
    at: v.number(),
  })
    .index("by_pursuit", ["pursuitId", "at"])
    .index("by_workspace", ["workspaceId"])
    .index("by_run", ["runId"]),

  // Line updates (factChanges.ts): the lines of a resume, cover letter or set of answers resting on a story that has a
  // newer version or was rejected since, rewritten on their ask by one paid call from the whole story as it reads now,
  // waiting to be applied or discarded. One per document (target: "resume:<id>", "letter:<id>", "answers:<pursuitId>").
  // Each line: as it was (before, with their own words for it, theirs), what it becomes (text, empty when the line goes)
  // with the passages it rests on now (sources), and whether to use it (a line in their own words stays theirs unless
  // they choose it). stories: the story versions the new lines were written from. Updates from before (facts) keep
  // cited, factIds, marks and gone.
  lineUpdates: defineTable({
    workspaceId: v.id("workspaces"),
    target: v.string(),
    runId: v.id("jobs"),
    lines: v.array(
      v.object({
        before: v.string(),
        entry: v.optional(v.string()),
        cited: v.array(v.string()),
        theirs: v.optional(v.string()),
        change: v.union(v.literal("edited"), v.literal("rejected")),
        text: v.string(),
        factIds: v.array(v.string()),
        sources: v.optional(v.array(storySource)),
        use: v.boolean(),
      }),
    ),
    marks: factMarks,
    gone: v.optional(v.array(v.string())),
    stories: v.optional(storyMarks),
    at: v.number(),
  }).index("by_target", ["workspaceId", "target"]),

  // Follow-up emails for a pursuit when its application goes quiet, written from the approved record. "draft": the one
  // they're working on (at most one per pursuit); "rewrite": a newer version waiting to be kept, the draft staying until
  // then (at most one); "sent": a draft they marked sent, kept exactly as it was (to whom, when) and never changed.
  // contactId: who it's written to (unset: no one in particular); to: on a sent one, that person as they were then.
  // factIds: the approved facts it rests on; edited: their own wording. runId: the run that wrote it.
  followUps: defineTable({
    workspaceId: v.id("workspaces"),
    pursuitId: v.id("pursuits"),
    state: v.union(v.literal("draft"), v.literal("rewrite"), v.literal("sent")),
    contactId: v.optional(v.id("contacts")),
    to: v.optional(v.string()),
    subject: v.string(),
    text: v.string(),
    factIds: v.array(v.string()),
    sources: v.optional(v.array(storySource)),
    edited: v.optional(v.boolean()),
    runId: v.optional(v.id("jobs")),
    at: v.number(),
  })
    .index("by_pursuit", ["pursuitId", "state", "at"])
    .index("by_workspace", ["workspaceId"])
    .index("by_run", ["runId"]),

  // Revise a resume by conversation (reviseResume.ts): messages on a base or direction resume. Each CareerBot turn
  // explains what changed and links to the proposed version (toReview: true) to Compare, Keep or Discard.
  resumeMessages: defineTable({
    workspaceId: v.id("workspaces"),
    directionId: v.optional(v.id("items")),
    from: v.union(v.literal("you"), v.literal("careerbot")),
    text: v.string(),
    proposedId: v.optional(v.id("resumes")),
    learned: v.optional(v.id("narratives")),
    runId: v.optional(v.id("jobs")),
    at: v.number(),
  })
    .index("by_slot", ["workspaceId", "directionId", "at"])
    .index("by_workspace", ["workspaceId"])
    .index("by_run", ["runId"]),

  // How each role, project, education and skill shows on every resume. One per workspace: folds, career breaks (shown, with reason,
  // left out), and projects, education, highlights and skills left out, set on the record; titles set on the base resume. Each resume
  // overrides it per role, project, education and skill in its own `layout`.
  resumeSettings: defineTable({
    workspaceId: v.id("workspaces"),
    roles: resumeLayout.fields.roles,
    projects: v.optional(v.array(layoutProject)),
    education: v.optional(v.array(layoutEducation)),
    hideEducation: v.optional(v.boolean()),
    hideHighlights: v.optional(v.boolean()),
    skills: v.optional(v.array(layoutSkill)),
    // How long resumes are written (resumeDoc.LENGTHS): the record's default for every resume (unset: two pages), and the
    // base resume's (no directionId) or a direction resume's own.
    length: v.optional(resumeLength),
    lengths: v.optional(v.array(v.object({ directionId: v.optional(v.id("items")), length: resumeLength }))),
    // The voice documents are written in (writingGuides.VOICES): the record's default for every resume, cover letter and
    // outreach message (unset: confident), and the base resume's (no directionId) or a direction resume's own.
    voice: v.optional(voiceLevel),
    voices: v.optional(v.array(v.object({ directionId: v.optional(v.id("items")), voice: voiceLevel }))),
    // Layout's Example from your record: one passage of their stories (or, from before, one approved fact) written at
    // every voice, to compare. `fact`: the words it was written from.
    voiceExample: v.optional(v.object({ factId: v.optional(v.id("items")), narrativeId: v.optional(v.id("narratives")), version: v.optional(v.number()), fact: v.string(), plain: v.string(), confident: v.string(), at: v.number() })),
    // Style reference on/off: record default (unset = on whenever a style reference exists) and per-resume overrides.
    style: v.optional(v.boolean()),
    styles: v.optional(v.array(v.object({ directionId: v.optional(v.id("items")), on: v.boolean() }))),
  }).index("by_workspace", ["workspaceId"]),

  // Only decisions the person saved. Suggestions never share this table or enter a writer directly.
  tastePreferences: defineTable({
    workspaceId: v.id("workspaces"),
    text: v.string(),
    source: v.union(v.literal("you"), v.literal("sample"), v.literal("resume"), v.literal("pursuit")),
    on: v.boolean(),
  }).index("by_workspace", ["workspaceId"]),

  tasteSamples: defineTable({
    workspaceId: v.id("workspaces"),
    jobId: v.id("jobs"),
    label: v.string(),
    text: v.optional(v.string()),
    keys: v.optional(v.array(v.string())),
    at: v.number(),
  }).index("by_workspace", ["workspaceId"]),

  // Optional "north star" writing-style reference (paste, file upload, or read-only Google Doc). Stores only the
  // claim-free extracted style brief, code-measured traits, restyled invented examples, and salted 4-gram shingles;
  // raw source text is held only temporarily in `pending` while an extraction job runs or is budget-paused, then deleted.
  // Never read by recordContext, fact extraction, or MCP.
  styleReferences: defineTable({
    workspaceId: v.id("workspaces"),
    source: v.union(v.literal("paste"), v.literal("file"), v.literal("drive")),
    label: v.string(),
    drive: v.optional(v.object({
      fileId: v.string(),
      name: v.string(),
      url: v.string(),
      account: v.string(),
      modifiedTime: v.string(),
      checkedAt: v.number(),
      updateAvailable: v.optional(v.object({ modifiedTime: v.string(), at: v.number() })),
      broken: v.optional(v.union(v.literal("account"), v.literal("trashed"), v.literal("gone"), v.literal("noExport"))),
      misses: v.optional(v.number()),
    })),
    contentHash: v.string(),
    salt: v.string(),
    shingles: v.string(),
    extractor: v.number(),
    brief: v.optional(styleBrief),
    reviewedTaste: v.optional(v.array(v.string())),
    off: v.optional(v.array(v.string())),
    example: v.optional(v.object({
      narrativeId: v.id("narratives"),
      version: v.number(),
      fact: v.string(),
      without: v.string(),
      with: v.string(),
      voice: voiceLevel,
      styleMark: v.string(),
      at: v.number(),
    })),
    pending: v.optional(v.object({
      jobId: v.id("jobs"),
      text: v.string(),
      contentHash: v.string(),
      source: v.union(v.literal("paste"), v.literal("file"), v.literal("drive")),
      label: v.string(),
      drive: v.optional(v.object({
        fileId: v.string(),
        name: v.string(),
        url: v.string(),
        account: v.string(),
        modifiedTime: v.string(),
      })),
      at: v.number(),
    })),
    at: v.number(),
  }).index("by_workspace", ["workspaceId"]).index("by_pending_at", ["pending.at"]),

  // CareerBot's GitHub App (read-only repository contents and metadata), created once by the operator through GitHub's
  // manifest flow (githubApp.ts). Its private key, client secret and webhook secret are sealed with secretBox. One row.
  githubApp: defineTable({
    appId: v.number(),
    slug: v.string(),
    clientId: v.string(),
    owner: v.string(),
    sealedPem: v.string(),
    sealedClientSecret: v.string(),
    sealedWebhookSecret: v.string(),
    at: v.number(),
  }),

  // A workspace's GitHub connection: the app's installation on their account, on all their repositories or the ones they
  // chose (github.ts). Gone when they disconnect (which uninstalls the app) or uninstall it on GitHub.
  githubInstalls: defineTable({
    workspaceId: v.id("workspaces"),
    installationId: v.number(),
    account: v.string(),
    selection: v.union(v.literal("all"), v.literal("selected")),
    // Where they change which repositories it has, on GitHub.
    settingsUrl: v.string(),
    at: v.number(),
  })
    .index("by_workspace", ["workspaceId"])
    .index("by_installation", ["installationId"]),

  // One-time links for GitHub's round trips, each good for a short while: "app" creates the GitHub App (made by the
  // operator); "connect" connects a workspace, holding the installation GitHub came back with until GitHub confirms it's
  // theirs. userId: who started connecting (unset on links made before it was kept, which then can't be finished).
  githubLinks: defineTable({
    token: v.string(),
    purpose: v.union(v.literal("app"), v.literal("connect")),
    workspaceId: v.optional(v.id("workspaces")),
    userId: v.optional(v.id("users")),
    installationId: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_expires", ["expiresAt"])
    .index("by_workspace", ["workspaceId"]),

  // A workspace's Google Drive connection (drive.ts): its own Google consent, separate from signing in, for the
  // drive.file scope only, so CareerBot sees nothing but the files it makes and the folder they pick. The refresh token
  // and the latest access token are sealed with secretBox and never sent to a client. parentId: the folder they chose
  // for the CareerBot folder (unset: the top of their Drive). broken: Google stopped accepting the connection; syncing
  // waits until they connect again. checkAt: a look for changes is scheduled for then (one at a time).
  driveConnections: defineTable({
    workspaceId: v.id("workspaces"),
    account: v.string(),
    sealedRefresh: v.string(),
    sealedAccess: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    parentId: v.optional(v.string()),
    parentName: v.optional(v.string()),
    broken: v.optional(v.string()),
    checkAt: v.optional(v.number()),
    at: v.number(),
  }).index("by_workspace", ["workspaceId"]),

  // What CareerBot keeps in a workspace's Drive, one row per place (drivePaths.ts): the CareerBot folder ("root"), its
  // folders and the Google Docs in them. fileId: Drive's id, kept so every update lands in the same file (unset: not
  // made yet). hash: the content last written; sourceId: the resume, letter or pursuit it was written from. frozen: a
  // tailored file written as sent, never changed again while its pursuit stays past Preparing. error: the last try
  // failed; failedHash: the content that failed, so looking for changes doesn't try it again on its own (a change to it,
  // or Try again, does). Left in place on disconnect, so connecting the same account again reuses them.
  driveFiles: defineTable({
    workspaceId: v.id("workspaces"),
    key: v.string(),
    name: v.string(),
    parentKey: v.optional(v.string()),
    fileId: v.optional(v.string()),
    hash: v.optional(v.string()),
    sourceId: v.optional(v.string()),
    frozen: v.optional(v.boolean()),
    syncedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    failedAt: v.optional(v.number()),
    failedHash: v.optional(v.string()),
  }).index("by_workspace_key", ["workspaceId", "key"]),

  // One-time links for connecting Google Drive, each good for half an hour, used once. from: where connecting began
  // ("today": Getting started), so Google comes back there; unset: Settings. userId: who started it (unset on links
  // made before it was kept, which then can't be finished). Taste links never connect Drive: a PKCE challenge,
  // then a fresh return ticket with a sealed, short-lived code and Doc id. No Doc contents or access token.
  driveLinks: defineTable({
    sample: v.optional(v.object({ challenge: v.string(), sealedSelection: v.optional(v.string()) })),
    token: v.string(),
    workspaceId: v.id("workspaces"),
    userId: v.optional(v.id("users")),
    expiresAt: v.number(),
    from: v.optional(v.literal("today")),
  })
    .index("by_token", ["token"])
    .index("by_expires", ["expiresAt"])
    .index("by_workspace", ["workspaceId"]),

  // A GitHub or Google Drive connection back from its consent screen, not kept yet (connections.ts): the signed-in app
  // finishes it with the token, only for the person and workspace that started it, within a few minutes, once. Drive's
  // tokens stay sealed here as in driveConnections.
  pendingConnections: defineTable({
    token: v.string(),
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    expiresAt: v.number(),
    connection: v.union(
      v.object({
        kind: v.literal("github"),
        installationId: v.number(),
        account: v.string(),
        selection: v.union(v.literal("all"), v.literal("selected")),
        settingsUrl: v.string(),
      }),
      v.object({ kind: v.literal("drive"), account: v.string(), sealedRefresh: v.string(), sealedAccess: v.string(), accessExpiresAt: v.number() }),
    ),
  })
    .index("by_token", ["token"])
    .index("by_workspace", ["workspaceId"]),

  // Side-by-side runs of the same task with different models, for judging cost, speed and quality: reading a story
  // (extract, with the story it read), writing the base resume (resume) or finding insights (insights). Outputs go to
  // comparisonOutputs, with older outputs still here; nothing from a comparison enters the record or resumes.
  comparisons: defineTable({
    workspaceId: v.id("workspaces"),
    measured: v.optional(v.boolean()), // at least one completed contender with token counts
    task: v.union(v.literal("extract"), v.literal("resume"), v.literal("insights"), v.literal("sort"), v.literal("fit")),
    narrativeId: v.optional(v.id("narratives")),
    narrativeTitle: v.optional(v.string()),
    narrativeVersion: v.optional(v.number()),
    // Sorting and role fit: the open roles every model gets, and their verdicts when the comparison started (the answer
    // key: for each, the directions it fits strong or some, and each direction's level).
    roles: v.optional(v.array(v.object({ id: v.id("postings"), title: v.string(), fits: v.array(v.object({ directionId: v.id("items"), level: v.string() })) }))),
    contenders: v.array(
      v.object({
        model: v.string(),
        reasoning: v.optional(reasoningLevel),
        status: v.union(v.literal("running"), v.literal("done"), v.literal("failed"), v.literal("paused")),
        output: v.optional(v.any()),
        storedOutput: v.optional(v.literal(true)),
        costUsd: v.optional(v.number()),
        // The model that actually answered (an alias like "~vendor/latest" resolves to a specific one).
        resolvedModel: v.optional(v.string()),
        seconds: v.optional(v.number()),
        inputTokens: v.optional(v.number()),
        outputTokens: v.optional(v.number()),
        error: v.optional(v.string()),
      }),
    ),
    at: v.number(),
  }).index("by_workspace", ["workspaceId", "at"])
    .index("by_story", ["workspaceId", "narrativeId"])
    .index("by_task", ["workspaceId", "task", "narrativeId", "narrativeVersion", "measured", "at"]),

  comparisonOutputs: defineTable({
    workspaceId: v.id("workspaces"), comparisonId: v.id("comparisons"), index: v.number(), output: v.any(),
  }).index("by_comparison", ["workspaceId", "comparisonId", "index"]),

  // A rubric tried on a sample of a workspace's judged roles before it's applied (roles.compareRubric): the roles they
  // rated, the best `sample` per approved direction, and `sample` more at random. One row per role and direction it has
  // a live verdict for (roleRubric.compareRow): that verdict (old) beside what the rubric judged (new), with reasons and
  // the stretch. Live verdicts are never touched. status: running, done, or failed; failed: roles whose judging failed,
  // error: the last reason; costUsd: what the AI calls cost.
  rubricRuns: defineTable({
    workspaceId: v.id("workspaces"),
    rubric,
    at: v.number(),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    sample: v.number(),
    rows: v.array(compareRow),
    archivedRows: v.optional(v.number()),
    failed: v.optional(v.number()),
    costUsd: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index("by_workspace", ["workspaceId", "at"]),

  rubricPages: defineTable({
    workspaceId: v.id("workspaces"), runId: v.id("rubricRuns"), start: v.number(), rows: v.array(compareRow),
    // The first posting of a disjoint judge batch identifies its first page on a save retry.
    batch: v.optional(v.id("postings")),
  }).index("by_run", ["workspaceId", "runId", "start"])
    .index("by_batch", ["workspaceId", "runId", "batch"]),

  // Notes in their own words on anything (notes.ts), dated: at when written, editedAt when last changed. Never evidence:
  // nothing reads them into the record, a resume, a letter or an AI prompt.
  notes: defineTable({
    workspaceId: v.id("workspaces"),
    subject: noteSubject,
    text: v.string(),
    at: v.number(),
    editedAt: v.optional(v.number()),
  }).index("by_subject", ["workspaceId", "subject.kind", "subject.id", "at"]),

  // What merging a direction into another moved or changed, one row per record (goals.merge), so Undo puts each back
  // exactly (goals.unmerge, which then deletes them). directionId: the direction merged away. before: that record's
  // part as it was (goals.ts MoveBefore): a company's or role's verdict for the kept direction and the finds or sort
  // entries moved to it, a pursuit's direction, a limit's scope and label, a resume's own length and voice.
  mergeMoves: defineTable({
    workspaceId: v.id("workspaces"),
    directionId: v.id("items"),
    table: v.union(v.literal("companies"), v.literal("postings"), v.literal("pursuits"), v.literal("resumes"), v.literal("notes"), v.literal("items"), v.literal("resumeSettings")),
    docId: v.string(),
    before: v.any(),
  }).index("by_direction", ["workspaceId", "directionId", "table"]),

  // Settings, Your data (yourData.ts): a whole-workspace export, made in the background (yourDataRun.ts) as one ZIP in
  // file storage (fileId) and deleted an hour after it's made (expiresAt). One per workspace; a new export replaces it.
  // step, done and total: what it's reading now, and how many of its parts are done. beat: the last sign it was running.
  exports: defineTable({
    workspaceId: v.id("workspaces"),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    step: v.optional(v.string()),
    done: v.number(),
    total: v.number(),
    fileId: v.optional(v.id("_storage")),
    name: v.optional(v.string()),
    bytes: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    error: v.optional(v.string()),
    beat: v.number(),
    at: v.number(),
  }).index("by_workspace", ["workspaceId"]),

  // Settings, Your data: an export brought in from another copy, into an empty workspace. The ZIP (fileId) arrives through
  // the site's upload address (yourData.importUpload), which stores it and makes this row for the signed-in person who
  // sent it (userId) in one go, so no one can point an import at a file they didn't upload. It's checked first
  // (checking, then ready with its preview, or refused with why), then put in on their say (importing, then done or
  // failed). preview: the file's format and CareerBot version, when it was exported, how many of each kind it holds, and
  // what would be left out (omitted, by kind). step, done, total: the kind going in now, and rows in so far of all. beat:
  // the last sign it was running, so a stopped import can be continued. result: rows and files in, and rows left out
  // because what they needed wasn't in the file (left; omitted, by kind). The ZIP is deleted once it's in. One per
  // workspace.
  imports: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    fileId: v.optional(v.id("_storage")),
    // While it's uploading (a piece of at most CHUNK_BYTES per request): the pieces in so far, and how many there are.
    // The last piece's arrival joins them into fileId before the check.
    chunks: v.optional(v.array(v.id("_storage"))),
    parts: v.optional(v.number()),
    name: v.string(),
    bytes: v.number(),
    status: v.union(v.literal("uploading"), v.literal("checking"), v.literal("ready"), v.literal("refused"), v.literal("importing"), v.literal("done"), v.literal("failed")),
    preview: v.optional(
      v.object({
        format: v.number(),
        version: v.string(),
        exportedAt: v.string(),
        counts: v.array(v.object({ kind: v.string(), n: v.number() })),
        omitted: v.array(v.object({ kind: v.string(), n: v.number() })),
      }),
    ),
    step: v.optional(v.string()),
    done: v.number(),
    total: v.number(),
    error: v.optional(v.string()),
    result: v.optional(v.object({ rows: v.number(), files: v.number(), left: v.number(), omitted: v.array(v.object({ kind: v.string(), n: v.number() })) })),
    // The workspace already had spending when the import began (a reset keeps it): the file's spending stays out, so
    // spending already counted is never rolled back. Unset: the file's spending goes in.
    keepSpending: v.optional(v.boolean()),
    beat: v.number(),
    at: v.number(),
  }).index("by_workspace", ["workspaceId"]),

  // While an import runs: each row put in, by its id in the file (old) and here (id), with the top-level fields still to
  // patch in once every row is in (later). Written with the row itself, so an import that stops picks up after the rows
  // already in and never puts one in twice. Deleted when the import is done. A stored file is here too (old: its id in
  // the file).
  importIds: defineTable({
    workspaceId: v.id("workspaces"),
    importId: v.id("imports"),
    old: v.string(),
    id: v.string(),
    later: v.array(v.string()),
  })
    .index("by_import", ["importId", "old"])
    .index("by_workspace", ["workspaceId"]),

  // People who asked on the public website (careerbot.dev) to hear when CareerBot opens up (waitlist.ts). Not tied to a
  // workspace. email: lowercased and trimmed, one row each; source: where on the site they joined, if the page says;
  // emailedAt: when the one email the waitlist sends (that the hosted version is open) went to them.
  waitlist: defineTable({
    email: v.string(),
    at: v.number(),
    source: v.optional(v.string()),
    emailedAt: v.optional(v.number()),
    note: v.optional(v.string()),
  })
    .index("by_email", ["email"])
    .index("by_at", ["at"]),

  // careerbot.dev's invites (invites.ts): who may sign up with Google or GitHub. One row per email (lowercased). token:
  // the invite link's (/invite/<token>), replaced when it's sent again. status: "open" until it's used (accepted, by
  // acceptedUserId) or withdrawn (revoked); an open invite past expiresAt has expired. invitedBy: the operator, unset
  // for invites carried over from the old allowlist.
  invites: defineTable({
    email: v.optional(v.string()),
    claimable: v.optional(v.boolean()),
    label: v.optional(v.string()),
    note: v.optional(v.string()),
    token: v.string(),
    status: v.union(v.literal("open"), v.literal("accepted"), v.literal("revoked")),
    expiresAt: v.number(),
    invitedBy: v.optional(v.id("users")),
    // The plan they start on, and an allowance for them alone; unset: the default plan and its allowance.
    planId: v.optional(v.id("plans")),
    allowanceUsd: v.optional(v.number()),
    acceptedUserId: v.optional(v.id("users")),
    acceptedAt: v.optional(v.number()),
  })
    .index("by_email", ["email"])
    .index("by_token", ["token"])
    .index("by_accepted_user", ["acceptedUserId"]),

  // careerbot.dev's operators (operators.ts): who may use the admin screen and its functions. Tiered roles:
  // owner (full access + operator management + platform keys + delete), admin (plans, sign-ups, people),
  // support (view, notes, invites, waitlist, email verify, force sign-out, comp credit).
  operators: defineTable({
    userId: v.id("users"),
    role: v.union(v.literal("owner"), v.literal("admin"), v.literal("support")),
  }).index("by_user", ["userId"]),

  // People an operator suspended (adminPeople.ts): they can't sign in until restored, their sessions end, and their
  // allowance on CareerBot's AI is 0 meanwhile. allowanceBefore: the operator's own allowance for them before (null:
  // the default), put back on restore.
  suspensions: defineTable({
    userId: v.id("users"),
    at: v.number(),
    by: v.id("users"),
    allowanceBefore: v.union(v.number(), v.null()),
    reason: v.optional(v.string()),
  }).index("by_user", ["userId"]),

  // Every operator action (admin*.ts, invites.ts), newest read first. by: the operator, unset for the Convex CLI.
  // email: the person it was about, kept as written so the log still reads after they're gone. amountUsd: an
  // allowance set (null: back to the default).
  adminLog: defineTable({
    at: v.number(),
    by: v.optional(v.id("users")),
    action: v.union(
      v.literal("invited"), v.literal("inviteResent"), v.literal("inviteRevoked"), v.literal("inviteUpdated"), v.literal("allowanceSet"),
      v.literal("suspended"), v.literal("restored"), v.literal("accountDeleted"), v.literal("allowlistCarried"),
      v.literal("planChanged"), v.literal("planSaved"), v.literal("planArchived"), v.literal("plansReordered"), v.literal("platformSet"), v.literal("signupsSet"),
      v.literal("waitlistInvited"), v.literal("waitlistRemoved"), v.literal("waitlistNoteUpdated"),
      v.literal("operatorRoleChanged"), v.literal("userUpdated"), v.literal("sessionsRevoked"), v.literal("emailVerified"), v.literal("creditGranted"),
      v.literal("chargeRefunded"), v.literal("paymentDisputed"), v.literal("billingCancelRetried"),
      v.literal("billingCancelFailed"), v.literal("topUpUnmatched"), v.literal("waitlistEmailed"), v.literal("noticeSent"),
    ),
    detail: v.optional(v.string()),
    email: v.string(),
    userId: v.optional(v.id("users")),
    amountUsd: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_at", ["at"])
    .index("by_user", ["userId", "at"])
    .index("by_email", ["email", "at"]),

  // A person's account being deleted, by themselves (Settings, Your data) or by a self-hosted copy's owner (Settings,
  // Account, Remove), in the background (accountDelete.ts), one row each. workspace: the workspace it deletes, the one
  // only they use (named so, not workspaceId, so the row isn't one of the workspace's own and outlives it). step:
  // revoking (Google Drive and GitHub), deleting (the workspace's rows a page at a time; table, the place in its tables,
  // and cursor, in a table without a workspace index), signingOut (all but the account is gone; their screens sign out),
  // done (the account too). deleted: rows so far. beat: the last sign it was running. Forgotten an hour after done.
  accountDeletions: defineTable({
    userId: v.id("users"),
    workspace: v.optional(v.id("workspaces")),
    by: v.union(v.literal("self"), v.literal("owner")),
    step: v.union(v.literal("revoking"), v.literal("deleting"), v.literal("signingOut"), v.literal("done")),
    table: v.number(),
    cursor: v.optional(v.string()),
    deleted: v.number(),
    beat: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_workspace", ["workspace"]),

  // A workspace being reset from Settings, Your data (accountReset.ts): everything in it cleared but the sign-in,
  // settings, spending, connections and (unless keys) the keys; one row per workspace, started again by the next reset.
  // workspace: named so, not workspaceId, so the row isn't one of the workspace's own. keys: the keys go too. step:
  // counting (total, the rows to clear), clearing (a page of one table at a time; table, the place in its tables), done.
  // cleared: rows so far. beat: the last sign it was running.
  accountResets: defineTable({
    workspace: v.id("workspaces"),
    userId: v.id("users"),
    keys: v.boolean(),
    step: v.union(v.literal("counting"), v.literal("clearing"), v.literal("done")),
    table: v.number(),
    cursor: v.optional(v.string()),
    total: v.number(),
    cleared: v.number(),
    beat: v.number(),
  })
    .index("by_workspace", ["workspace"])
    .index("by_user", ["userId"]),

  // Chats connected to CareerBot (mcpAuth.ts, mcp.ts): Claude or ChatGPT reading a person's own record through
  // CareerBot's MCP server. A client is the chat app as it registered itself (OAuth dynamic registration), before
  // anyone connected it, so it belongs to no workspace; one nobody ever connected is deleted after a day.
  mcpClients: defineTable({
    clientId: v.string(),
    name: v.string(),
    redirectUris: v.array(v.string()),
    at: v.number(),
    // Set once someone connects it: kept from then on, since a chat app registers once and reuses its client.
    connected: v.optional(v.boolean()),
  })
    .index("by_client", ["clientId"])
    .index("by_at", ["at"])
    .index("by_connected_at", ["connected", "at"]),

  // A chat a person connected: what it may read (their workspace, as them), until they disconnect it in Settings.
  // Only hashes of its tokens are kept. The access token lasts an hour; the refresh token is replaced on every use.
  mcpGrants: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    clientId: v.string(),
    clientName: v.string(),
    permissions: v.optional(mcpPermissions),
    accessHash: v.string(),
    accessUntil: v.number(),
    // The initial hash locates the family. After rotation only the newest hash is usable.
    refreshHash: v.string(),
    rotatedHash: v.optional(v.string()),
    calls: v.optional(v.object({ minute: v.number(), count: v.number() })),
    at: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_workspace", ["workspaceId", "at"])
    .index("by_access", ["accessHash"])
    .index("by_access_until", ["accessUntil"])
    .index("by_refresh", ["refreshHash"])
    .index("by_client", ["clientId"]),

  // A one-time code a person's Allow gave a chat, exchanged for its tokens within ten minutes: bound to the client, the
  // address it goes back to and the chat's PKCE challenge.
  mcpCodes: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.id("users"),
    codeHash: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    challenge: v.string(),
    permissions: v.optional(mcpPermissions),
    until: v.number(),
  })
    .index("by_code", ["codeHash"])
    .index("by_workspace", ["workspaceId"])
    .index("by_until", ["until"]),
});
