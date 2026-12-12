import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useLayoutEffect, useRef, useState } from "react";
import type { RenderedEmail } from "../../../../convex/emailLayout";
import {
  allowanceEmail,
  deletedEmail,
  inviteEmail,
  openingEmail,
  paymentFailedEmail,
  paymentRecoveredEmail,
  planCancelledEmail,
  planChangedEmail,
  priceEmail,
  termsEmail,
  testEmail,
  welcomeEmail,
} from "../../../../convex/emailMessages";

// Every email CareerBot sends (the Email page in Paper), as the real HTML from the same layout and words the emails
// are sent with (convex/emailLayout.ts, convex/emailMessages.ts), each in a frame the width of an inbox, light and
// dark: the dark colours are the email's own, chosen by the frame's colour scheme as a mail app's would be. The subject
// and the preview line inboxes show sit above each. Every name, address, price and date is made up.

const meta = { title: "Emails", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const SITE = "https://careerbot.dev";
const AI_INCLUDED = { cents: 1900, interval: "month" as const };
const UNSUBSCRIBE = "https://calm-fox.convex.site/waitlist/unsubscribe?id=example&token=example";

// The email in a frame, sized to its content. The logo is the site's own file (public/email), served here by Storybook.
// In a dark pane the email's own dark rules (its prefers-color-scheme: dark block) apply, as a mail app in dark mode
// would have them, since a frame can't be told the reader's colour scheme on its own.
function Email({ email, preview }: { email: RenderedEmail; preview: string }) {
  const [height, setHeight] = useState(600);
  const [dark, setDark] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setDark(box.current?.closest<HTMLElement>("[data-theme]")?.dataset.theme === "dark"), []);
  const html = email.html.replaceAll(`${SITE}/email/`, "/email/");
  return (
    <div ref={box} className="flex w-full max-w-160 flex-col gap-2">
      <div className="flex flex-col gap-0.5 text-body-sm leading-body-sm">
        <span className="font-medium text-text">{email.subject}</span>
        <span className="text-muted">{preview}</span>
      </div>
      <iframe
        aria-label={email.subject}
        srcDoc={dark ? html.replace("@media (prefers-color-scheme: dark)", "@media all") : html}
        className="w-full rounded-sm border"
        style={{ height }}
        onLoad={(e) => setHeight(e.currentTarget.contentDocument?.body.scrollHeight ?? 600)}
      />
    </div>
  );
}

const story = (name: string, email: RenderedEmail, preview: string): Story => ({ name, render: () => <Email email={email} preview={preview} /> });

export const Invite = story("Invite", inviteEmail(SITE, { email: "wren@example.com", token: "7f3a9c", planName: "Beta", allowanceUsd: 5, price: null, days: 14 }), "Your invite works for 14 days.");
export const PaymentFailed = story("Payment failed", paymentFailedEmail(SITE, { planName: "AI included", price: AI_INCLUDED }), "AI work is paused until it’s paid. Nothing is lost.");
export const Opening = story("Hosted version is open", openingEmail(SITE, { fromPrice: { cents: 900, interval: "month" }, unsubscribeUrl: UNSUBSCRIBE }), "You asked us to tell you. Plans start at $9 a month.");
export const TermsChange = story(
  "Terms change",
  termsEmail(SITE, { effectiveAt: Date.UTC(2026, 10, 30), changes: ["Top-ups are refunded within 14 days if unused.", "Exports are kept for a day instead of an hour."] }),
  "They apply from November 30, 2026.",
);
export const PriceChange = story("Price change", priceEmail(SITE, { planName: "AI included", fromCents: 1900, cents: 2400, interval: "month", renewsAt: Date.UTC(2026, 11, 14) }), "From your renewal on December 14, 2026.");
export const Welcome = story("Welcome", welcomeEmail(SITE), "Start with one story about a job you liked.");
export const AllowanceUsedUp = story("AI allowance used up", allowanceEmail(SITE, { allowanceUsd: 19, resetsAt: Date.UTC(2026, 11, 1) }), "AI work is paused until December 1.");
export const AccountDeleted = story("Account deleted", deletedEmail(SITE, { email: "wren@example.com" }), "Your data is gone and your plan is cancelled.");
export const PlanChanged = story("Plan changed", planChangedEmail(SITE, { fromPlan: "AI included", toPlan: "Pro", price: { cents: 3900, interval: "month" }, allowanceUsd: 40 }), "Your new allowance applies straight away.");
export const PlanCancelled = story("Plan cancelled", planCancelledEmail(SITE, { planName: "AI included", endsAt: Date.UTC(2026, 11, 14) }), "It runs until December 14, 2026.");
export const PaymentWentThrough = story("Payment went through", paymentRecoveredEmail(SITE), "AI work has started again.");
export const Test = story("Test", testEmail(SITE), "Sending works.");
