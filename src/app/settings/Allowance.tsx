"use client";

import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { BudgetStatus } from "../../../convex/budgets";
import { dollars, topUpCents } from "../../../convex/prices";
import { Button, buttonLook } from "@/components/Button";
import { Icons } from "@/components/icons";
import { Menu } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { clockNow } from "../clock";
import { Notice } from "../goals/ui";
import { SUPPORT_EMAIL } from "../site/words";

// CareerBot's AI on careerbot.dev (convex/plan.ts): a workspace without an OpenRouter key of its own runs on CareerBot's
// key within a monthly allowance. When that's used up, Settings (Budgets and spending) and Today say so, with what they
// can do: wait for the month to turn, top up (when their plan sells top-ups; else ask for more), move to a larger plan
// (when one's on offer), or add their own key. Before a paid plan is paid, they say that instead, with Choose a plan;
// and with no card on file and an email that isn't verified, that CareerBot's AI needs one or the other.

// AI spend is counted by UTC month; it starts again on the first.
export const nextMonth = () => {
  const now = new Date(clockNow());
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
};
export const resetDay = () => new Date(nextMonth()).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// On CareerBot's AI, whether the allowance is what limits AI work (no lower budget of their own).
export const onAllowance = (s: BudgetStatus | undefined) => s?.plan?.source === "platform" && s.aiMonthlyUsd === s.plan.allowanceUsd;

// Why AI work is paused on CareerBot's AI (or a paid own-key plan awaiting payment), or null.
export function allowanceReached(s: BudgetStatus | undefined): "payment" | "verify" | "allowance" | "platform" | null {
  if (!s?.plan) return null;
  if (s.plan.needsPayment) return "payment";
  if (s.plan.source !== "platform") return null;
  if (s.plan.needsVerifiedEmail) return "verify";
  if (onAllowance(s) && s.aiSpentUsd >= s.aiMonthlyUsd) return "allowance";
  return s.plan.platformUsedUp ? "platform" : null;
}

export function AllowanceNotice({ status, size = "md" }: { status: BudgetStatus | undefined; size?: "md" | "lg" }) {
  const reached = allowanceReached(status);
  if (!reached) return null;
  if (reached === "payment") {
    const ownKey = status?.plan?.source === "own key";
    return (
      <Notice
        tone="caution"
        title={ownKey ? "Your plan starts once it’s paid" : "CareerBot’s AI starts once your plan is paid"}
        actions={
          <Link href="/settings?section=account" className={buttonLook("primary", "", size)}>
            Pay or choose a plan
          </Link>
        }
      >
        Pay for {status?.plan?.planName} or choose another plan in Settings, Account before AI runs.
      </Notice>
    );
  }
  if (reached === "verify")
    return (
      <Notice
        tone="caution"
        title="CareerBot’s AI needs a verified email"
        actions={
          <>
            <Link href="/settings?section=account" className={buttonLook("primary", "", size)}>
              Choose a plan
            </Link>
            <Link href="/settings?section=connections" className={buttonLook("secondary", "", size)}>
              <Icons.goIn aria-hidden="true" />
              Add your own key
            </Link>
          </>
        }
      >
        The email you signed in with isn’t verified, so CareerBot’s AI can’t start without a card on file. Verify your email with GitHub and sign in again, choose a paid plan, or add your
        own OpenRouter key.
      </Notice>
    );
  const topUps = reached === "allowance" && !!status?.plan?.topUps.length;
  const larger = reached === "allowance" ? (status?.plan?.larger ?? []) : [];
  return (
    <Notice
      tone="caution"
      title={reached === "allowance" ? "This month’s AI allowance is used up" : "CareerBot’s AI is used up for this month"}
      actions={
        <>
          {topUps ? (
            <TopUp amounts={status!.plan!.topUps} marginPct={status!.plan!.topUpMarginPct} size={size} />
          ) : (
            <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("More AI allowance")}`} className={buttonLook("secondary", "", size)}>
              <Icons.email aria-hidden="true" />
              Ask for more
            </a>
          )}
          {larger.length > 0 && <LargerPlan plans={larger} size={size} />}
          <Link href="/settings?section=connections" className={buttonLook("secondary", "", size)}>
            <Icons.goIn aria-hidden="true" />
            Add your own key
          </Link>
        </>
      }
    >
      AI work is paused and picks up again on {resetDay()}. To keep going sooner, {topUps ? "top up" : "ask for more"}
      {larger.length ? ", move to a larger plan," : ""} or add your own OpenRouter key.
    </Notice>
  );
}

type Larger = NonNullable<BudgetStatus["plan"]>["larger"][number];

// Switches to another public paid plan (upgrade, downgrade, or billing interval switch).
export function useSwitchPlan() {
  const changePlan = useAction(api.stripe.changePlan);
  const [going, setGoing] = useState(false);
  const switchTo = async (plan: Pick<Larger, "id" | "name">) => {
    setGoing(true);
    try {
      const done = await changePlan({ planId: plan.id, from: "account" });
      if ("url" in done) return location.assign(done.url);
      toast({ message: `Switched to ${plan.name}` });
    } catch (e) {
      toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t change your plan. Try again.", icon: "failed" });
    }
    setGoing(false);
  };
  return { switchTo, going };
}

// Moves up to a larger plan (convex/stripe.ts upgrade): someone paying has their plan changed at once, paying the
// difference now through Stripe; anyone else goes to Stripe's checkout for it. What it says when it's done or refused.
export function useMoveUp() {
  const upgrade = useAction(api.stripe.upgrade);
  const [going, setGoing] = useState(false);
  const move = async (plan: Pick<Larger, "id" | "name">) => {
    setGoing(true);
    try {
      const done = await upgrade({ planId: plan.id, from: "account" });
      if ("url" in done) return location.assign(done.url);
      toast({ message: `Moved to ${plan.name}` });
    } catch (e) {
      toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t change your plan. Try again.", icon: "failed" });
    }
    setGoing(false);
  };
  return { move, going };
}

// Larger plan: the public plans with more AI a month, each with its price; choosing one moves them up (useMoveUp).
function LargerPlan({ plans, size = "md" }: { plans: Larger[]; size?: "md" | "lg" }) {
  const { move, going } = useMoveUp();
  return (
    <Menu
      label="Larger plan"
      title="Move to a larger plan"
      description="More AI every month, paid through Stripe."
      items={plans.map((p) => ({
        label: p.name,
        line: `$${p.aiMonthlyUsd} of AI a month`,
        note: `${dollars(p.price.cents)} a ${p.price.interval}`,
        detail: "Opens Stripe’s checkout for this plan. If you’re paying already, it starts now and you pay the difference for this period; a free trial ends.",
        onSelect: () => void move(p),
      }))}
      trigger={
        <Button variant="secondary" size={size} loading={going} loadingLabel="Opening" detail="Shows the plans with more AI each month, with their prices." note="Free">
          Larger plan
        </Button>
      }
    />
  );
}

// Top up: the amounts of AI their plan sells, each at its price (with the plan's margin), opening Stripe's checkout; the
// AI is added once it's paid, and what isn't used carries over.
export function TopUp({ amounts, marginPct, size = "md", variant = "secondary" }: { amounts: number[]; marginPct: number; size?: "md" | "lg"; variant?: "primary" | "secondary" }) {
  const topUp = useAction(api.stripe.topUp);
  const [going, setGoing] = useState(false);
  const buy = async (usd: number) => {
    setGoing(true);
    try {
      location.assign((await topUp({ usd })).url);
    } catch (e) {
      toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t open payment. Try again.", icon: "failed" });
      setGoing(false);
    }
  };
  return (
    <Menu
      label="Top up"
      title="Top up your AI"
      description="Paid once through Stripe. What you don’t use carries over to next month."
      items={amounts.map((usd) => ({ label: `$${usd} of AI`, note: dollars(topUpCents(usd, marginPct)), detail: "Opens Stripe’s secure checkout. The AI is added once it’s paid.", onSelect: () => void buy(usd) }))}
      trigger={
        <Button variant={variant} size={size} icon="add" loading={going} loadingLabel="Opening" detail="Shows the amounts of AI you can buy, each paid once through Stripe." note="Free">
          Top up
        </Button>
      }
    />
  );
}
