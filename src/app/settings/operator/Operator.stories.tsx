import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { inPane } from "../../../../.storybook/storyPane";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ShellProvider } from "../../shell/ShellContext";
import { answer, StoryConvex, StoryRouter } from "../../storyConvex";
import { settingsFixtures } from "../fixtures";
import { Settings } from "../Settings";
import type { LogEntry, Spending } from "./Monitoring";
import type { People, PlanList } from "./People";
import type { PlatformSettings, SignupFunnel } from "./Platform";

// careerbot.dev's operator sections of Settings (Settings in Paper), large and on a phone: People (with each person's
// plan and margin this month, and inviting someone on a plan with the email sent), Plans (the list, and a plan whose
// models are set by it), Sign-ups (who can join, new people's plan, the waitlist, Email the waitlist once sign-ups are
// open with its question first, and the funnel from sign-up to first pursuit, for the last 30 days and everyone),
// Platform (CareerBot's AI key and monthly limit, email, notices of a Terms or price change with their dialogs, the
// emails sent, Stripe), Spending (with the margin in all and by plan) and Log; and with nobody and no plans yet. Every
// name, email and figure is made up.

const meta = {
  title: "Screens/Settings/CareerBot",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: "mobile2" } };
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 30, 15);
const user = (n: number) => `user${n}` as Id<"users">;
const plan = (planName: string, allowanceUsd = 10, override = false, source: "platform" | "own key" = "platform") => ({
  source,
  allowanceUsd,
  override,
  planId: `plan-${planName}` as Id<"plans">,
  planName,
  needsPayment: false,
  needsVerifiedEmail: false,
  creditUsd: 0,
  topUps: [5, 10, 20],
  topUpMarginPct: 0,
  baseUsd: allowanceUsd,
});

// A month's margin: paid, AI on CareerBot's key and Stripe's fee, in cents.
const margin = (paidCents: number, aiCents: number, feeCents: number) => ({ paidCents, aiCents, feeCents, marginCents: paidCents - aiCents - feeCents });

const inv = (n: number) => `inv${n}` as Id<"invites">;
const PEOPLE: People = [
  { key: "1", userId: user(1), inviteId: null, name: "Priya Raman", email: "priya@raman.example", claimable: false, note: "Design partner", status: "active", invitedAt: NOW - 20 * DAY, expiresAt: null, joinedAt: NOW - 19 * DAY, link: null, lastActive: NOW - 2 * 3_600_000, spentUsd: 4.1, platformUsd: 4.1, margin: margin(0, 410, 0), plan: plan("Beta", 8, true), invitePlan: null, invitePlanId: null, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: "owner", subscriptionStatus: "active" },
  { key: "2", userId: user(2), inviteId: null, name: "Marcus Hale", email: "marcus.hale@example.com", claimable: false, note: null, status: "active", invitedAt: NOW - 18 * DAY, expiresAt: null, joinedAt: NOW - 17 * DAY, link: null, lastActive: NOW - DAY, spentUsd: 9.7, platformUsd: 9.7, margin: margin(0, 970, 0), plan: plan("Beta"), invitePlan: null, invitePlanId: null, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: "active" },
  { key: "7", userId: user(7), inviteId: null, name: "Sam Ortiz", email: "sam.ortiz@example.com", claimable: false, note: null, status: "active", invitedAt: null, expiresAt: null, joinedAt: NOW - 12 * DAY, link: null, lastActive: NOW - 5 * 3_600_000, spentUsd: 2.58, platformUsd: 2.58, margin: margin(3150, 258, 151), plan: plan("Pro", 5), invitePlan: null, invitePlanId: null, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: "active" },
  { key: "3", userId: user(3), inviteId: null, name: "Lena Okafor", email: "lena@okafor.example", claimable: false, note: null, status: "active", invitedAt: NOW - 16 * DAY, expiresAt: null, joinedAt: NOW - 15 * DAY, link: null, lastActive: NOW - 3 * DAY, spentUsd: 0.84, platformUsd: 0.84, margin: margin(0, 84, 0), plan: plan("Beta: Liquid test"), invitePlan: null, invitePlanId: null, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: "active" },
  { key: "4", userId: user(4), inviteId: null, name: "Tomás Ferreira", email: "tomas@ferreira.example", claimable: false, note: null, status: "suspended", invitedAt: NOW - 25 * DAY, expiresAt: null, joinedAt: NOW - 24 * DAY, link: null, lastActive: NOW - 9 * DAY, spentUsd: 0.4, platformUsd: 0.4, margin: margin(0, 40, 0), plan: plan("Beta", 0, true), invitePlan: null, invitePlanId: null, inviteAllowanceUsd: null, suspensionReason: "Duplicate test account", operatorRole: null, subscriptionStatus: "active" },
  { key: "5", userId: null, inviteId: inv(5), name: null, email: "ana.silva@example.com", claimable: false, note: null, status: "invited", invitedAt: NOW - 2 * DAY, expiresAt: NOW + 12 * DAY, joinedAt: null, link: "/invite/abc", lastActive: null, spentUsd: null, platformUsd: null, margin: null, plan: null, invitePlan: "Beta", invitePlanId: "plan-Beta" as Id<"plans">, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: null },
  { key: "8", userId: null, inviteId: inv(8), name: "Alex via iMessage", email: null, claimable: true, note: "Friend from Austin", status: "invited", invitedAt: NOW - DAY, expiresAt: NOW + 13 * DAY, joinedAt: null, link: "/invite/def", lastActive: null, spentUsd: null, platformUsd: null, margin: null, plan: null, invitePlan: "Beta", invitePlanId: "plan-Beta" as Id<"plans">, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: null },
  { key: "6", userId: null, inviteId: inv(6), name: null, email: "jordan.kim@example.com", claimable: false, note: null, status: "expired", invitedAt: NOW - 20 * DAY, expiresAt: NOW - 6 * DAY, joinedAt: null, link: null, lastActive: null, spentUsd: null, platformUsd: null, margin: null, plan: null, invitePlan: "Pro", invitePlanId: "plan-Pro" as Id<"plans">, inviteAllowanceUsd: null, suspensionReason: null, operatorRole: null, subscriptionStatus: null },
];

const base = { order: 1, at: NOW, _creationTime: NOW, summary: undefined, features: undefined, archived: undefined, stripe: undefined, apollo: "ownKey" as const };
const PLANS: PlanList = [
  {
    ...base,
    _id: "plan-Beta" as Id<"plans">,
    name: "Beta",
    visibility: "private",
    ai: { monthlyUsd: 10, startUsd: 10, ownKey: "optional" },
    models: { choice: "listed", listed: ["deepseek/deepseek-v4.1-flash", "openai/gpt-6-luna", "google/gemini-3.8-flash", "anthropic/claude-sonnet-5.5", "typesafe/jev-1.14", "liquid/d1.1"], tasks: [] },
    price: null,
    isDefault: true,
    people: 9,
  },
  {
    ...base,
    order: 2,
    _id: "plan-Beta: Liquid test" as Id<"plans">,
    name: "Beta: Liquid test",
    visibility: "private",
    ai: { monthlyUsd: 10, startUsd: 10, ownKey: "off" },
    models: {
      choice: "locked",
      listed: [],
      main: { model: "deepseek/deepseek-v4.1-flash", reasoning: "high" },
      tasks: [
        { task: "roleSort", model: "liquid/d1.1" },
        { task: "resume", model: "anthropic/claude-sonnet-5.5", reasoning: "medium" },
      ],
    },
    price: null,
    isDefault: false,
    people: 2,
  },
  {
    ...base,
    order: 3,
    _id: "plan-Pro" as Id<"plans">,
    name: "Pro",
    visibility: "public",
    summary: "For a focused search",
    ai: { monthlyUsd: 5, startUsd: 10, ownKey: "optional", topUps: [5, 10, 20], topUpMarginPct: 25 },
    models: { choice: "listed", listed: ["deepseek/deepseek-v4.1-flash", "anthropic/claude-sonnet-5.5"], tasks: [] },
    price: { cents: 1900, interval: "month", trialDays: 0 },
    isDefault: false,
    people: 1,
  },
];

const PLATFORM: PlatformSettings = {
  signups: "invite",
  defaultPlanId: "plan-Beta" as Id<"plans">,
  openSignupPlanName: "Pro",
  publicPlanCount: 1,
  unsyncedPublic: [],
  ai: { last4: "7f3c", limitUsd: 200, from: "settings" },
  spentUsd: 18.4,
  email: { fromAddress: "hello@careerbot.dev", fromName: "CareerBot", replyTo: "olive@careerbot.example", canSend: true },
  lastEmail: { at: NOW - 3_600_000, status: "sent", error: null },
  stripe: { last4: "41Qd", live: false, accountName: "CareerBot", accountId: "acct_1Example", listening: true, automaticTax: false },
};

const SPENDING: Spending = {
  month: Date.UTC(2026, 9, 1),
  spentUsd: 18.4,
  limitUsd: 200,
  margin: margin(3150, 1840, 151),
  byPlan: [
    { plan: "Pro", people: 1, ...margin(3150, 258, 151) },
    { plan: "Beta", people: 9, ...margin(0, 1420, 0) },
    { plan: "Beta: Liquid test", people: 2, ...margin(0, 162, 0) },
  ],
  byStep: [
    { step: "role fit", model: "deepseek/deepseek-v4.1-flash", usd: 9.1, calls: 820 },
    { step: "resume", model: "anthropic/claude-sonnet-5.5", usd: 4.4, calls: 14 },
    { step: "role sort", model: "typesafe/jev-1.14", usd: 0.31, calls: 40 },
    { step: "role sort", model: "liquid/d1.1", usd: 0.12, calls: 22 },
  ],
  failed: [{ id: "j1" as Id<"jobs">, userId: user(1), kind: "roles", label: "Couldn’t check roles", name: "Priya Raman", at: NOW - 6 * 3_600_000 }],
  near: [{ userId: user(2), name: "Marcus Hale", spentUsd: 9.7, allowanceUsd: 10 }],
  cancels: { count: 1, more: false, since: NOW - 3 * 3_600_000, error: "An error occurred with our connection to Stripe. Request was retried 2 times." },
};

// Sign-up to first pursuit: everyone since Sep 1, and those who signed up in the last 30 days.
const FUNNEL: SignupFunnel = {
  since: NOW - 59 * DAY,
  steps: [
    { step: "signedUp", all: 48, recent: 21 },
    { step: "planChosen", all: 31, recent: 15 },
    { step: "checkoutStarted", all: 29, recent: 14 },
    { step: "paid", all: 22, recent: 10 },
    { step: "firstStory", all: 19, recent: 9 },
    { step: "firstFact", all: 16, recent: 7 },
    { step: "firstResume", all: 12, recent: 5 },
    { step: "firstPursuit", all: 7, recent: 3 },
  ],
};

const LOG: LogEntry[] = [
  { id: "l6", at: NOW - 60_000, action: "topUpUnmatched", email: "", detail: "cs_test_examplePaymentWithNoMatchingWorkspaceThatNeedsReviewInStripe", amountUsd: null, by: null },
  { id: "l1", at: NOW - 3_600_000, action: "invited", email: "ana.silva@example.com", detail: null, amountUsd: null, by: "Olive Operator" },
  { id: "l2", at: NOW - 2 * 3_600_000, action: "planSaved", email: "", detail: "Beta: Liquid test", amountUsd: null, by: "Olive Operator" },
  { id: "l3", at: NOW - 5 * 3_600_000, action: "allowanceSet", email: "priya@raman.example", detail: null, amountUsd: 8, by: "Olive Operator" },
  { id: "l4", at: NOW - 2 * DAY, action: "suspended", email: "tomas@ferreira.example", detail: null, amountUsd: null, by: "Olive Operator" },
  { id: "l5", at: NOW - 3 * DAY, action: "billingCancelFailed", email: "", detail: "sub_1Q8xZt2eZvKYlo2C (customer cus_R2kd8), tried 1 time: Stripe returned 503.", amountUsd: null, by: null },
] as LogEntry[];

const WAITLIST = [
  { id: "w1" as Id<"waitlist">, email: "maya.chen@example.com", at: NOW - 2 * DAY, source: null },
  { id: "w2" as Id<"waitlist">, email: "jonah.wells@example.com", at: NOW - 3 * DAY, source: "sign-in" },
  { id: "w3" as Id<"waitlist">, email: "r.okoye@example.com", at: NOW - 5 * DAY, source: null },
];

const NOTICES = {
  notices: [
    { id: "n1" as Id<"notices">, kind: "terms" as const, at: NOW - 3 * DAY, effectiveAt: Date.UTC(2026, 10, 16), changes: ["Top-ups are refunded within 14 days if unused."], planName: null, cents: null, fromCents: null, interval: null, sent: 48, done: true },
  ],
  accounts: 48,
  payers: null,
  canSend: true,
};

const SENT = [
  { id: "e1" as Id<"emails">, at: NOW - 3_600_000, to: "ana.silva@example.com", kind: "invite" as const, subject: "You’re invited to CareerBot", status: "sent" as const, error: null },
  { id: "e2" as Id<"emails">, at: NOW - 5 * 3_600_000, to: "sam.ortiz@example.com", kind: "planChanged" as const, subject: "You’re on the Pro plan now", status: "sent" as const, error: null },
  { id: "e3" as Id<"emails">, at: NOW - DAY, to: "marcus.hale@example.com", kind: "allowance" as const, subject: "This month’s AI allowance is used up", status: "sent" as const, error: null },
  { id: "e4" as Id<"emails">, at: NOW - 3 * DAY, to: "old@example.com", kind: "terms" as const, subject: "Changes to CareerBot’s Terms", status: "failed" as const, error: "The address bounced." },
];

const complete = <T,>(page: T[]) => ({ page, isDone: true, continueCursor: "" });

function Screen({ section = "people", query = "", empty = false, open = false, paged = false }: { section?: string; query?: string; empty?: boolean; open?: boolean; paged?: boolean }) {
  const [answers] = useState(() => ({
    ...settingsFixtures(),
    ...answer(api.operators.isOperator, () => true),
    ...answer(api.operators.me, () => ({ isOperator: true, role: "owner" as const, userId: user(1) })),
    ...answer(api.billingCancels.listPending, () => []),
    ...answer(api.adminPeople.findWaitlist, () => ({ rows: [], capped: false })),
    ...answer(api.adminPeople.people, ({ invites, paginationOpts }) => {
      const rows = empty ? [] : PEOPLE.filter((r) => !r.userId === invites);
      if (!paged || invites) return complete(rows);
      return paginationOpts.cursor ? complete(rows.slice(2)) : { page: rows.slice(0, 2), isDone: false, continueCursor: "next" };
    }),
    ...answer(api.plans.list, () => complete(empty ? [] : PLANS)),
    ...answer(api.plans.counts, () => complete(empty ? [] : PLANS.map((p) => ({ id: p._id, n: p.people ?? 0 })))),
    ...answer(api.platform.settings, () => (empty ? { ...PLATFORM, ai: null, stripe: null, lastEmail: null } : { ...PLATFORM, signups: open ? "open" : PLATFORM.signups })),
    ...answer(api.waitlist.opening, () => ({ waiting: empty ? 0 : WAITLIST.length, emailed: 0, sending: 0, failed: 0, lastEmailedAt: null, through: NOW })),
    ...answer(api.waitlist.emailOpening, () => ({ waiting: WAITLIST.length })),
    ...answer(api.notices.list, (args) => (empty ? { notices: [], accounts: 0, payers: null, canSend: true } : { ...NOTICES, payers: args.planId ? 1 : null })),
    ...answer(api.email.recent, () => (empty ? [] : SENT)),
    ...answer(api.platform.waitlist, () => complete(empty ? [] : WAITLIST)),
    ...answer(api.adminPeople.spending, () => (empty ? { ...SPENDING, spentUsd: 0, margin: margin(0, 0, 0), byPlan: [], byStep: [], failed: [], near: [], cancels: null } : SPENDING)),
    ...answer(api.adminPeople.funnel, () => (empty ? { since: null, steps: FUNNEL.steps.map((s) => ({ ...s, all: 0, recent: 0 })) } : FUNNEL)),
    ...answer(api.adminPeople.log, () => complete(empty ? [] : LOG)),
    ...answer(api.adminPeople.invite, () => ({ link: "/invite/7f3a9c", inviteId: inv(9) })),
  }));
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <StoryRouter path="/settings" query={section ? `section=${section}${query}` : ""}>
          <div className="-m-6 flex h-screen flex-col overflow-hidden">
            <Settings signOut={() => {}} />
          </div>
        </StoryRouter>
      </StoryConvex>
    </ShellProvider>
  );
}

export const PeopleSection: Story = { name: "People", render: () => <Screen /> };
export const PeoplePhone: Story = { name: "People, phone", globals: phone, render: () => <Screen /> };
export const PeoplePages: Story = {
  name: "People, more accounts",
  render: () => <Screen paged />,
  play: async ({ canvasElement }) => {
    const page = inPane(canvasElement);
    await expect(await page.findByText(/for the 2 accounts shown/)).toBeVisible();
    await userEvent.click(await page.findByRole("button", { name: "Show more accounts" }));
    await expect(await page.findByText(/for the 5 accounts shown/)).toBeVisible();
    await expect(await page.findByText("Sam Ortiz")).toBeVisible();
  },
};
export const Inviting: Story = {
  name: "Inviting someone",
  render: () => <Screen />,
  play: async ({ canvasElement }) => {
    const page = within(document.body);
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Invite" }));
    await userEvent.type(await page.findByRole("textbox", { name: "Email" }), "sam.ortiz@example.com");
  },
};
export const PlansSection: Story = { name: "Plans", render: () => <Screen section="plans" /> };
export const APlan: Story = { name: "Plans, a plan with models set", render: () => <Screen section="plans" query="&plan=plan-Beta: Liquid test" /> };
// A paid public plan: what its price leaves after its AI and Stripe's fee, and its top-ups with their margin.
export const APaidPlan: Story = { name: "Plans, a paid plan with top-ups and their margin", render: () => <Screen section="plans" query="&plan=plan-Pro" /> };
export const PlanPhone: Story = { name: "Plans, a plan, phone", globals: phone, render: () => <Screen section="plans" query="&plan=plan-Beta: Liquid test" /> };
export const SignupsSection: Story = { name: "Sign-ups", render: () => <Screen section="signups" /> };
export const SignupsPhone: Story = { name: "Sign-ups, phone", globals: phone, render: () => <Screen section="signups" /> };
// The funnel of everyone who signed up, not only the last 30 days.
export const SignupsEveryone: Story = {
  name: "Sign-ups, the funnel of everyone",
  render: () => <Screen section="signups" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("radio", { name: "Everyone" }));
  },
};
export const SignupsEmpty: Story = { name: "Sign-ups, no one yet", render: () => <Screen section="signups" empty /> };
export const PlatformSection: Story = { name: "Platform", render: () => <Screen section="platform" /> };
// Sign-ups open, with the waitlist still to be told: Email the waitlist, and the question before it sends.
export const SignupsOpen: Story = { name: "Sign-ups open, emailing the waitlist", render: () => <Screen section="signups" open /> };
export const EmailingWaitlist: Story = {
  name: "Sign-ups open, emailing the waitlist, asked first",
  render: () => <Screen section="signups" open />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Email the waitlist" }));
    await expect(await within(document.body).findByRole("button", { name: "Email 3 people" })).toBeVisible();
  },
};
// Notices: the Terms change asks for the day it applies and what changes; the price change for the plan, its new
// price and the earliest day.
export const TermsNotice: Story = {
  name: "Platform, a Terms change notice",
  render: () => <Screen section="platform" />,
  play: async ({ canvasElement }) => {
    const buttons = await inPane(canvasElement).findAllByRole("button", { name: "Send a notice" });
    await userEvent.click(buttons[0]);
    await userEvent.type(await within(document.body).findByRole("textbox", { name: "What changes" }), "Top-ups are refunded within 14 days if unused.");
  },
};
export const PriceNotice: Story = {
  name: "Platform, a price change notice",
  render: () => <Screen section="platform" />,
  play: async ({ canvasElement }) => {
    const buttons = await inPane(canvasElement).findAllByRole("button", { name: "Send a notice" });
    await userEvent.click(buttons[1]);
    await expect(await within(document.body).findByRole("dialog", { name: "Price change" })).toBeVisible();
  },
};
export const PlatformPhone: Story = { name: "Platform, phone", globals: phone, render: () => <Screen section="platform" /> };
// Needs a look, with a deleted account's Stripe subscription still to cancel at the top.
export const SpendingSection: Story = {
  name: "Spending",
  render: () => <Screen section="spending" />,
  play: async ({ canvasElement }) => {
    await expect(await inPane(canvasElement).findByText("1 Stripe subscription of deleted accounts still to cancel")).toBeVisible();
  },
};
export const SpendingPhone: Story = { name: "Spending, phone", globals: phone, render: () => <Screen section="spending" /> };
export const LogSection: Story = { name: "Log", render: () => <Screen section="log" /> };
export const Sections: Story = { name: "Sections, phone", globals: phone, render: () => <Screen section="" /> };
export const Empty: Story = { name: "Nobody and no plans yet", render: () => <Screen empty /> };
export const EmptyPlatform: Story = { name: "Platform, nothing set up", render: () => <Screen section="platform" empty /> };
