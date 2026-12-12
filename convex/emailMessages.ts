import { renderEmail } from "./emailLayout";
import { dollars as money } from "./prices";

// The words of each email CareerBot sends (the Email page in Paper), from the real figures each is about, rendered in
// the one layout (emailLayout.ts). Pure, so Storybook shows the same emails. site: careerbot.dev or the deployment's
// SITE_URL; every link starts there.

export type Price = { cents: number; interval: "month" | "year" };

// Dollars of AI, as an amount of money ($19, $2.50).
const usd = (amount: number) => money(Math.round(amount * 100));
export const priceWords = (p: Price | null) => (p ? `${money(p.cents)} a ${p.interval}` : "free");
// A day as the emails write it (UTC, as notices and renewals are counted): November 30, 2026; or without the year.
export const dayWords = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
export const monthDayWords = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

const PAID = "You got this because you have a paid CareerBot plan.";
const at = (site: string, path: string) => `${site.replace(/\/$/, "")}${path}`;

export function inviteEmail(site: string, i: { email: string; token: string; planName: string; allowanceUsd: number; price: Price | null; days: number }) {
  const plan = i.allowanceUsd ? `Your plan is ${i.planName}, with up to ${usd(i.allowanceUsd)} of AI a month, ${priceWords(i.price)}.` : `Your plan is ${i.planName}, ${priceWords(i.price)}.`;
  return renderEmail(site, {
    subject: "You’re invited to CareerBot",
    preview: `Your invite works for ${i.days} days.`,
    heading: "You’re invited",
    paragraphs: [
      "CareerBot turns the story of your work into a record of what you’ve done, then finds the companies and roles that fit and writes the resumes and letters for them.",
      plan,
      `Sign in with Google or GitHub as ${i.email}. The invite works for ${i.days} days.`,
    ],
    button: { label: "Accept the invite", url: at(site, `/invite/${i.token}`) },
    reason: `You got this because someone at CareerBot invited ${i.email}. If you weren’t expecting it, you can ignore it.`,
  });
}

export function paymentFailedEmail(site: string, p: { planName: string; price: Price | null }) {
  const price = p.price ? ` (${priceWords(p.price)})` : "";
  return renderEmail(site, {
    subject: "Your CareerBot payment didn’t go through",
    preview: "AI work is paused until it’s paid. Nothing is lost.",
    heading: "Your payment didn’t go through",
    paragraphs: [
      `We couldn’t take the payment for your ${p.planName} plan${price}. AI work is paused until it’s paid; nothing you’ve done is lost.`,
      "Update your card and your work picks up where it left off.",
    ],
    button: { label: "Update payment", url: at(site, "/settings?section=account") },
    reason: PAID,
  });
}

export function paymentRecoveredEmail(site: string) {
  return renderEmail(site, {
    subject: "Your CareerBot payment went through",
    preview: "AI work has started again.",
    heading: "You’re all set",
    paragraphs: ["Your payment went through, so AI work has started again where it left off."],
    reason: "You got this because a CareerBot payment that failed has now been paid.",
  });
}

export function testEmail(site: string) {
  return renderEmail(site, {
    subject: "A test from CareerBot",
    preview: "Sending works.",
    heading: "Sending works",
    paragraphs: ["This is a test from CareerBot’s Settings."],
    reason: "You got this because you asked for a test in CareerBot’s Settings.",
  });
}

// The waitlist's one email. fromPrice: the lowest price of a plan on sale, if any.
export function openingEmail(site: string, o: { fromPrice: Price | null; unsubscribeUrl: string }) {
  const from = o.fromPrice ? `Plans start at ${priceWords(o.fromPrice)}.` : null;
  return renderEmail(site, {
    subject: "CareerBot is open",
    preview: from ? `You asked us to tell you. ${from}` : "You asked us to tell you.",
    heading: "CareerBot is open",
    paragraphs: [
      "You asked us to tell you when the hosted version of CareerBot opened. It has.",
      "Tell it your career in your own words. It builds a record of what you’ve done, finds the companies and roles that fit, and writes the resumes and letters for each one.",
      ...(from ? [from] : []),
    ],
    button: { label: "See plans", url: at(site, "/pricing") },
    reason: "You got this because you joined the waitlist at careerbot.dev. This is the one email the waitlist sends.",
    unsubscribe: { label: "Remove me", url: o.unsubscribeUrl },
  });
}

export function termsEmail(site: string, t: { effectiveAt: number; changes: string[] }) {
  const day = dayWords(t.effectiveAt);
  return renderEmail(site, {
    subject: "Changes to CareerBot’s Terms",
    preview: `They apply from ${day}.`,
    heading: "We’re updating our Terms",
    paragraphs: [`Our Terms change on ${day}. The main changes:`],
    list: t.changes,
    after: ["Using CareerBot after that date means you accept them. If you don’t, you can export everything and delete your account in Settings, Your data, before then."],
    button: { label: "Read the new Terms", url: at(site, "/terms") },
    reason: "You got this because you have a CareerBot account. We only send notices like this when something important changes.",
  });
}

export function priceEmail(site: string, p: { planName: string; fromCents: number; cents: number; interval: Price["interval"]; renewsAt: number }) {
  const day = dayWords(p.renewsAt);
  return renderEmail(site, {
    subject: "Your CareerBot plan’s price is changing",
    preview: `From your renewal on ${day}.`,
    heading: "Your plan’s price is changing",
    paragraphs: [
      `From your renewal on ${day}, the ${p.planName} plan goes from ${money(p.fromCents)} to ${money(p.cents)} a ${p.interval}, with the same AI allowance.`,
      "Nothing changes before then. To keep the current price’s last month and stop there, cancel any time before your renewal in Settings, Account.",
    ],
    button: { label: "Manage your plan", url: at(site, "/settings?section=account") },
    reason: PAID,
  });
}

export function welcomeEmail(site: string) {
  return renderEmail(site, {
    subject: "Welcome to CareerBot",
    preview: "Start with one story about a job you liked.",
    heading: "Welcome to CareerBot",
    paragraphs: [
      "You’re in. The quickest start is one story: pick a job you liked and tell CareerBot about it, the way you’d tell a friend.",
      "Getting started walks you through the rest, a step at a time.",
    ],
    button: { label: "Open Getting started", url: at(site, "/") },
    reason: "You got this because you created a CareerBot account.",
  });
}

export function allowanceEmail(site: string, a: { allowanceUsd: number; resetsAt: number }) {
  const resets = monthDayWords(a.resetsAt);
  return renderEmail(site, {
    subject: "This month’s AI allowance is used up",
    preview: `AI work is paused until ${resets}.`,
    heading: "This month’s AI is used up",
    paragraphs: [
      `You’ve used this month’s ${usd(a.allowanceUsd)} of AI on your plan. AI work is paused until it resets on ${resets}; nothing is lost.`,
      "To keep going now, top up or move to a larger plan.",
    ],
    button: { label: "Top up or move up", url: at(site, "/settings?section=budgets") },
    reason: "You got this because your CareerBot AI paused. It comes at most once a month.",
  });
}

export function deletedEmail(site: string, d: { email: string }) {
  return renderEmail(site, {
    subject: "Your CareerBot account is deleted",
    preview: "Your data is gone and your plan is cancelled.",
    heading: "Your account is deleted",
    paragraphs: [
      "Your CareerBot account and everything in it are deleted, and your plan is cancelled, so you won’t be charged again.",
      "If you didn’t do this, write to team@careerbot.dev.",
    ],
    reason: `You got this because the account for ${d.email} was deleted.`,
  });
}

export function planChangedEmail(site: string, c: { fromPlan: string; toPlan: string; price: Price | null; allowanceUsd: number }) {
  const what = [c.toPlan, ...(c.price ? [priceWords(c.price)] : []), ...(c.allowanceUsd ? [`with up to ${usd(c.allowanceUsd)} of AI a month`] : [])].join(", ");
  return renderEmail(site, {
    subject: `You’re on the ${c.toPlan} plan now`,
    preview: "Your new allowance applies straight away.",
    heading: `You’re on the ${c.toPlan} plan`,
    paragraphs: [`Your plan changed from ${c.fromPlan} to ${what}.`, "Your new allowance applies straight away. The difference for the rest of this period was charged today."],
    button: { label: "See your plan", url: at(site, "/settings?section=account") },
    reason: "You got this because your CareerBot plan changed.",
  });
}

export function planCancelledEmail(site: string, c: { planName: string; endsAt: number }) {
  const day = dayWords(c.endsAt);
  return renderEmail(site, {
    subject: "Your CareerBot plan is cancelled",
    preview: `It runs until ${day}.`,
    heading: "Your plan is cancelled",
    paragraphs: [
      `Your ${c.planName} plan is cancelled. It runs until ${day}, and you won’t be charged again.`,
      "Your record, resumes and everything else stay in your account. Choose a plan again any time.",
    ],
    button: { label: "Choose a plan", url: at(site, "/settings?section=account") },
    reason: "You got this because your CareerBot plan was cancelled.",
  });
}
