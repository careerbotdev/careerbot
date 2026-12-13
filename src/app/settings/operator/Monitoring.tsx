"use client";

import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/Button";
import { Input } from "@/components/Field";
import { Select } from "@/components/Select";
import { toast } from "@/components/Toast";
import { useReport } from "./reports";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Margin } from "../../../../convex/adminPeople";
import { dollars } from "../../../../convex/prices";
import { Explained } from "@/components/Chart";
import type { ScreenSize } from "@/components/Panes";
import { Text } from "@/components/Text";
import { modelName } from "../../ModelChoice";
import { usd } from "../Budgets";
import { GroupHead, SettingsPane } from "../ui";

// Spending and Log (Settings, operator sections). Spending: this month's AI on CareerBot's key against the most it may
// spend, and the margin (what people paid, less that AI and Stripe's fees); what needs a look (Stripe subscriptions of
// deleted accounts still to cancel; background work that failed in the last week, in anyone's workspace; people near
// their allowance), and the margin by plan and spending by step and model. Log: every operator action, newest first,
// and CareerBot's own notes there (a subscription not cancelled yet).

export type Spending = FunctionReturnType<typeof api.adminPeople.spending>;
export type LogEntry = FunctionReturnType<typeof api.adminPeople.log>["page"][number];

// A step's name as usage keeps it ("role fit"), as a heading.
const stepName = (task: string) => task.charAt(0).toUpperCase() + task.slice(1);
const when = (at: number) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// What was paid, the AI on CareerBot's key and Stripe's fee behind a margin, in a line.
export const marginLine = (m: Margin) => `Paid ${dollars(m.paidCents)} · AI ${dollars(m.aiCents)} · Stripe ${dollars(m.feeCents)}`;

// A margin this month, with what it's made of in its tooltip.
export function MarginFigure({ margin, who, className = "" }: { margin: Margin; who: string; className?: string }) {
  return (
    <Explained
      explain={{
        title: `${who}’s margin this month`,
        detail: `Paid ${dollars(margin.paidCents)} through Stripe. AI on CareerBot’s key cost ${dollars(margin.aiCents)}, and Stripe’s fee was about ${dollars(margin.feeCents)}.`,
        note: "What was paid, less the AI on CareerBot’s key and Stripe’s fee. AI on their own key costs CareerBot nothing.",
      }}
      className={`font-medium text-text tabular-nums ${className}`}
    >
      {dollars(margin.marginCents)}
    </Explained>
  );
}

export function SpendingPane({ size }: { size: ScreenSize }) {
  const { value: spending, control } = useReport(useAction(api.adminPeople.spending), "this month’s spending");
  const { value: stepDist, control: distControl } = useReport(useAction(api.adminPeople.costByStep), "cost per person");
  const pendingCancels = useQuery(api.billingCancels.listPending);
  const retryCancel = useMutation(api.billingCancels.retryNow);
  const small = size === "small";
  const looks = (spending?.failed.length ?? 0) + (spending?.near.length ?? 0) + (spending?.cancels ? 1 : 0);
  return (
    <SettingsPane title="Spending" size={size} wide actions={control}>
      {spending && (
        <>
          <section aria-label="This month" className={`flex gap-x-10 gap-y-3 ${small ? "flex-col" : "flex-wrap"}`}>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-title-lg leading-title-lg font-semibold tracking-title-lg text-text tabular-nums">{usd(spending.spentUsd)}</span>
              <Text size="md" muted as="span">
                {spending.limitUsd === null ? "on CareerBot’s key this month" : `of ${usd(spending.limitUsd)} on CareerBot’s key this month`}
              </Text>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <MarginFigure margin={spending.margin} who="Everyone" className="text-title-lg leading-title-lg font-semibold tracking-title-lg" />
              <Text size="md" muted as="span">
                margin · {marginLine(spending.margin)}
              </Text>
            </div>
          </section>
          <section aria-label="Needs a look" className="flex flex-col">
            <GroupHead label="Needs a look" count={looks} line={!looks ? "Nothing failed this week, and no one is near their allowance." : spending.failed.length === 50 ? "Showing the latest 50 failures this week." : undefined} />
            {looks > 0 && (
              <ul className="flex flex-col border-b">
                {spending.cancels && (
                  <li className="flex flex-col gap-2 border-t py-2.5">
                    <div className="flex items-center gap-3">
                      <span aria-hidden="true" className="size-2 shrink-0 rounded-xs bg-red" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-body-sm leading-body-sm font-medium text-text">
                          {spending.cancels.count}{spending.cancels.more ? "+" : ""} Stripe {spending.cancels.count === 1 ? "subscription" : "subscriptions"} of deleted accounts still to cancel
                        </span>
                        <span className="truncate text-body-sm leading-body-sm text-muted">
                          {spending.cancels.more ? "Including one since" : "Since"} {when(spending.cancels.since)}
                          {spending.cancels.error ? ` · ${spending.cancels.error}` : ""}
                        </span>
                      </div>
                    </div>
                    {pendingCancels && pendingCancels.length > 0 && (
                      <ul className="flex flex-col gap-1.5 pl-5">
                        {pendingCancels.map((c) => (
                          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-body-sm leading-body-sm">
                            <span className="min-w-0 truncate font-mono text-label text-muted">
                              {c.subscriptionId} ({c.tries} {c.tries === 1 ? "try" : "tries"}{c.lastError ? ` · ${c.lastError}` : ""})
                            </span>
                            <Button
                              size="sm"
                              detail={`Retries cancelling ${c.subscriptionId} with Stripe right now.`}
                              note="Free"
                              onClick={() =>
                                void retryCancel({ id: c.id }).then(
                                  () => toast({ message: `Retrying cancel for ${c.subscriptionId}` }),
                                  () => toast({ message: "Couldn’t retry cancel.", icon: "failed" }),
                                )
                              }
                            >
                              Retry now
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )}
                {spending.failed.map((j) => (
                  <li key={j.id} className="flex items-center gap-3 border-t py-2.5">
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-xs bg-red" />
                    <Link href={`/settings?section=people&person=${j.userId}`} className="flex min-w-0 flex-1 flex-col hover:underline">
                      <span className="truncate text-body-sm leading-body-sm font-medium text-text">
                        {j.label} · {j.name}
                      </span>
                      <span className="truncate text-body-sm leading-body-sm text-muted">
                        {when(j.at)}
                      </span>
                    </Link>
                  </li>
                ))}
                {spending.near.map((p) => (
                  <li key={p.userId} className="flex items-center gap-3 border-t py-2.5">
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-xs bg-caution" />
                    <Link href={`/settings?section=people&person=${p.userId}`} className="flex min-w-0 flex-1 flex-col hover:underline">
                      <span className="truncate text-body-sm leading-body-sm font-medium text-text">
                        {p.name} has used {Math.round((100 * p.spentUsd) / p.allowanceUsd)}% of the allowance
                      </span>
                      <span className="truncate text-body-sm leading-body-sm text-muted tabular-nums">
                        {usd(p.spentUsd)} of {usd(p.allowanceUsd)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <div className={`flex gap-8 ${small ? "flex-col" : ""}`}>
            <section aria-label="By plan" className="flex min-w-0 flex-1 flex-col">
              <GroupHead label="By plan" />
              <ul className="flex flex-col border-b">
                {spending.byPlan.map((p) => (
                  <li key={p.plan} className="flex items-center justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-text">
                        {p.plan} · {p.people} {p.people === 1 ? "person" : "people"}
                      </span>
                      <span className="truncate text-muted tabular-nums">{marginLine(p)}</span>
                    </span>
                    <MarginFigure margin={p} who={p.plan} />
                  </li>
                ))}
              </ul>
            </section>
            <section aria-label="By step and model" className="flex min-w-0 flex-1 flex-col">
              <GroupHead label="By step and model" />
              <ul className="flex flex-col border-b">
                {spending.byStep.map((s) => (
                  <li key={`${s.step}-${s.model}`} className="flex justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                    <span className="truncate text-text">
                      {stepName(s.step)} · {modelName(s.model)}
                    </span>
                    <span className="font-medium text-text tabular-nums">{usd(s.usd)}</span>
                  </li>
                ))}
                {!spending.byStep.length && <li className="border-t py-2 text-body-sm text-muted">No AI used this month yet.</li>}
              </ul>
            </section>
          </div>
          <section aria-label="Cost per person" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <GroupHead label="Cost per person (median / p95)" />
              {distControl}
            </div>
            {stepDist && (
              <>
                <Text size="sm" muted>
                  Overall across {stepDist.person.people} active {stepDist.person.people === 1 ? "person" : "people"}: median {usd(stepDist.person.medianUsd)} · p95 {usd(stepDist.person.p95Usd)} · total {usd(stepDist.person.totalUsd)}
                </Text>
                <ul className="flex flex-col border-b">
                  {stepDist.steps.map((s) => (
                    <li key={s.step} className="flex flex-wrap items-center justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                      <span className="font-medium text-text">{stepName(s.step)}</span>
                      <span className="text-muted tabular-nums">
                        {s.people} {s.people === 1 ? "person" : "people"} · median {usd(s.medianUsd)} · p95 {usd(s.p95Usd)} · total {usd(s.totalUsd)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </>
      )}
    </SettingsPane>
  );
}

export function actionWords(e: Pick<LogEntry, "action" | "amountUsd" | "detail">) {
  switch (e.action) {
    case "invited":
      return e.detail ? `Invited · ${e.detail}` : "Invited";
    case "inviteResent":
      return "New invite link";
    case "inviteRevoked":
      return "Invite withdrawn";
    case "inviteUpdated":
      return e.detail ? `Invite updated · ${e.detail}` : "Invite updated";
    case "allowanceSet":
      return e.amountUsd === null ? "Allowance back to the plan’s" : `Allowance set to ${usd(e.amountUsd)}`;
    case "suspended":
      return e.detail ? `Suspended · ${e.detail}` : "Suspended";
    case "restored":
      return "Restored";
    case "accountDeleted":
      return "Account deleted";
    case "allowlistCarried":
      return "Carried over from the allowlist";
    case "planChanged":
      return `Moved to ${e.detail ?? "another plan"}`;
    case "planSaved":
      return `Plan saved: ${e.detail ?? ""}`;
    case "planArchived":
      return `Plan archived: ${e.detail ?? ""}`;
    case "plansReordered":
      return `Plans reordered (${e.detail ?? ""})`;
    case "platformSet":
      return e.detail ?? "Platform setting changed";
    case "signupsSet":
      return `Sign-ups: ${e.detail ?? ""}`;
    case "waitlistInvited":
      return e.detail ? `Invited from the waitlist · ${e.detail}` : "Invited from the waitlist";
    case "waitlistRemoved":
      return "Removed from waitlist";
    case "waitlistNoteUpdated":
      return e.detail ? `Waitlist note · ${e.detail}` : "Waitlist note cleared";
    case "operatorRoleChanged":
      return `Operator role: ${e.detail ?? ""}`;
    case "userUpdated":
      return e.detail ? `Account updated · ${e.detail}` : "Account updated";
    case "sessionsRevoked":
      return e.detail ? `Signed out everywhere · ${e.detail}` : "Signed out everywhere";
    case "emailVerified":
      return "Email marked verified";
    case "creditGranted":
      return `Granted ${e.amountUsd !== null && e.amountUsd !== undefined ? usd(e.amountUsd) : ""} AI credit${e.detail ? ` · ${e.detail}` : ""}`;
    case "chargeRefunded":
      return `Refund recorded: ${e.detail ?? ""}`;
    case "paymentDisputed":
      return `Payment dispute opened: ${e.detail ?? ""}`;
    case "billingCancelRetried":
      return `Retried Stripe cancellation: ${e.detail ?? ""}`;
    case "billingCancelFailed":
      return `Stripe subscription not cancelled yet: ${e.detail ?? ""}`;
    case "topUpUnmatched":
      return `Top-up not applied. Check the payment in Stripe before refunding: ${e.detail}`;
    case "waitlistEmailed":
      return `Emailed the waitlist: ${e.detail ?? ""}`;
    case "noticeSent":
      return `Notice sent: ${e.detail ?? ""}`;
  }
}

const LOG_ACTIONS = [
  { value: "all", label: "All actions" },
  { value: "invited", label: "Invites" },
  { value: "waitlistInvited", label: "Waitlist invited" },
  { value: "waitlistRemoved", label: "Waitlist removed" },
  { value: "operatorRoleChanged", label: "Operator roles" },
  { value: "userUpdated", label: "Account edits" },
  { value: "creditGranted", label: "Comp credits" },
  { value: "planChanged", label: "Plan changes" },
  { value: "allowanceSet", label: "Allowance overrides" },
  { value: "suspended", label: "Suspensions" },
  { value: "chargeRefunded", label: "Refunds" },
  { value: "paymentDisputed", label: "Disputes" },
  { value: "billingCancelFailed", label: "Cancel failures" },
  { value: "topUpUnmatched", label: "Unmatched top-ups" },
  { value: "accountDeleted", label: "Deletions" },
];

export function LogPane({ size }: { size: ScreenSize }) {
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("all");
  const { results: log, status, loadMore } = usePaginatedQuery(
    api.adminPeople.log,
    {
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(actionFilter !== "all" ? { action: actionFilter } : {}),
    },
    { initialNumItems: 50 },
  );
  const small = size === "small";
  return (
    <SettingsPane title="Log" size={size} wide>
      <div className="flex flex-wrap items-center gap-2 pb-3">
        <div className="min-w-48 flex-1">
          <Input aria-label="Search log" placeholder="Search by email, operator or detail…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select label="Action" value={actionFilter} onChange={setActionFilter} options={LOG_ACTIONS} />
      </div>
      <ul aria-label="Log" className="flex flex-col border-b">
        {log.map((e) => (
          <li key={e.id} className={`flex gap-x-4 border-t py-2 text-body-sm leading-body-sm ${small ? "flex-col" : "items-center"}`}>
            <span className="w-30 shrink-0 text-muted tabular-nums">{when(e.at)}</span>
            <span className="min-w-0 flex-1 font-medium wrap-anywhere text-text">{actionWords(e)}</span>
            {e.userId ? (
              <Link href={`/settings?section=people&person=${e.userId}`} className="truncate text-text hover:underline sm:w-56 sm:shrink-0">
                {e.email || "View account"}
              </Link>
            ) : (
              <span className="truncate text-text sm:w-56 sm:shrink-0">{e.email}</span>
            )}
            <span className="truncate text-muted sm:w-36 sm:shrink-0">{e.by ?? (e.action === "billingCancelFailed" || e.action === "topUpUnmatched" || e.action === "chargeRefunded" || e.action === "paymentDisputed" ? "CareerBot" : "Convex CLI")}</span>
          </li>
        ))}
      </ul>
      {status !== "Exhausted" && (
        <Button size="sm" variant="ghost" loading={status !== "CanLoadMore"} loadingLabel="Loading" onClick={() => loadMore(50)}>
          Show more
        </Button>
      )}
      {status === "Exhausted" && !log.length && <GroupHead label="No matching actions" />}
    </SettingsPane>
  );
}
