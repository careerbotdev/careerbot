"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { OperatorRole } from "../../../../convex/operators";
import { dollars } from "../../../../convex/prices";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { ExternalLink } from "@/components/ExternalLink";
import { Field, Input } from "@/components/Field";
import { NumberField } from "@/components/NumberField";
import type { ScreenSize } from "@/components/Panes";
import { Properties, Property } from "@/components/Properties";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Select } from "@/components/Select";
import { StatusTag, type StatusTone } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { day } from "../../pursuits/dates";
import { usd } from "../Budgets";
import { GroupHead, Rows, SettingRow, SettingsPane } from "../ui";
import { actionWords, MarginFigure } from "./Monitoring";

type Person = FunctionReturnType<typeof api.adminPeople.people>["page"][number];
const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });

type Tab = "account" | "billing" | "usage" | "activity";

const ROLE_LABELS: Record<OperatorRole, string> = { owner: "Owner", admin: "Admin", support: "Support" };
const ROLE_TONES: Record<OperatorRole, StatusTone> = { owner: "info", admin: "info", support: "neutral" };
const SUB_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "good" },
  trialing: { label: "Trial", tone: "info" },
  pastDue: { label: "Past due", tone: "problem" },
  canceled: { label: "Canceled", tone: "neutral" },
  pending: { label: "Pending", tone: "caution" },
};
const JOB_TONE: Record<string, StatusTone> = { failed: "problem", paused: "caution", running: "info", queued: "neutral" };

const when = (at: number) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const monthLabel = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const providerLabel = (p: string) => (p === "google" ? "Google" : p === "github" ? "GitHub" : p === "password" ? "Password" : p);

export function PersonDetailPane({
  size,
  userId,
  onChangePlan,
  onSetAllowance,
  onSuspend,
  onDelete,
}: {
  size: ScreenSize;
  userId: Id<"users">;
  onChangePlan: (person: Person, hasStripeSub: boolean) => void;
  onSetAllowance: (person: Person) => void;
  onSuspend: (person: Person) => void;
  onDelete: (person: Person) => void;
}) {
  const details = useQuery(api.adminPeople.personDetails, { userId });
  const opMe = useQuery(api.operators.me);
  const updateUser = useMutation(api.adminPeople.updateUser);
  const updateNote = useMutation(api.adminPeople.updateUserNote);
  const verifyEmail = useMutation(api.adminPeople.verifyUserEmail);
  const signOutUser = useMutation(api.adminPeople.signOutUser);
  const restore = useMutation(api.adminPeople.restore);
  const setRole = useMutation(api.operators.setRole);

  const [tab, setTab] = useState<Tab>("account");
  const [draft, setDraft] = useState<{ name: string; email: string; note: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);

  const role = opMe?.role ?? null;
  const isOwner = role === "owner";
  const isAdmin = role === "owner" || role === "admin";
  const isSelf = opMe?.userId === userId;

  if (details === undefined) {
    return (
      <SettingsPane title="Account" back={{ href: "/settings?section=people", label: "People" }} size={size} wide>
        <Text size="sm" muted>Loading details…</Text>
      </SettingsPane>
    );
  }

  const baseProfile = {
    name: details.name ?? "",
    email: details.email ?? "",
    note: details.operatorNote ?? details.invite?.note ?? "",
  };
  const profile = draft ?? baseProfile;
  const dirty = draft !== null;

  const who = details.name ?? details.email ?? "Account";
  const stripeBase = `https://dashboard.stripe.com${details.stripeLive ? "" : "/test"}`;
  const stripeCustomerUrl = details.subscription.stripeCustomerId ? `${stripeBase}/customers/${details.subscription.stripeCustomerId}` : null;
  const stripeSubUrl = details.subscription.stripeSubscriptionId ? `${stripeBase}/subscriptions/${details.subscription.stripeSubscriptionId}` : null;

  // Lightweight Person adapter for reusing existing dialogs cleanly.
  const personAdapter: Person = {
    key: details.userId,
    userId: details.userId,
    inviteId: null,
    name: details.name,
    email: details.email,
    claimable: false,
    note: details.operatorNote ?? details.invite?.note ?? null,
    status: details.status,
    invitedAt: details.invite?.invitedAt ?? null,
    expiresAt: null,
    joinedAt: details.joinedAt,
    link: null,
    lastActive: details.lastActive,
    spentUsd: details.spentUsd,
    platformUsd: details.platformUsd,
    margin: details.margin,
    plan: details.plan,
    invitePlan: null,
    invitePlanId: null,
    inviteAllowanceUsd: null,
    suspensionReason: details.suspensionReason,
    operatorRole: details.operatorRole,
    subscriptionStatus: details.subscription.status,
  };

  const saveProfile = async () => {
    setSaving(true);
    try {
      if (isAdmin) {
        await updateUser({
          userId,
          name: profile.name.trim() || null,
          ...(profile.email.trim() ? { email: profile.email.trim() } : {}),
          operatorNote: profile.note.trim() || null,
        });
      } else {
        await updateNote({ userId, note: profile.note.trim() || null });
      }
      setDraft(null);
      toast({ message: "Account updated", icon: "done" });
    } catch (e) {
      failed(e, "Couldn’t update the account.");
    } finally {
      setSaving(false);
    }
  };

  const billedWords =
    details.subscription.billedCents && details.subscription.billedInterval
      ? `${dollars(details.subscription.billedCents)} a ${details.subscription.billedInterval}`
      : null;

  return (
    <SettingsPane
      title={who}
      back={{ href: "/settings?section=people", label: "People" }}
      size={size}
      wide
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <StatusTag tone={details.status === "suspended" ? "problem" : "good"}>{details.status === "suspended" ? "Suspended" : "Active"}</StatusTag>
          {details.operatorRole && <StatusTag tone={ROLE_TONES[details.operatorRole]}>{ROLE_LABELS[details.operatorRole]}</StatusTag>}
        </div>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Person section"
          hideLabel
          value={tab}
          onChange={(v) => setTab(v as Tab)}
          options={[
            { value: "account", label: "Account" },
            { value: "billing", label: "Billing & credits" },
            { value: "usage", label: "Usage & jobs" },
            { value: "activity", label: "Activity" },
          ]}
        />
        <Text size="sm" muted>
          Privacy-safe metadata only — never shows career stories, resumes or pursuits.
        </Text>
      </div>

      {tab === "account" && (
        <div className="flex flex-col gap-6">
          <section aria-label="Overview" className="flex flex-col gap-3">
            <GroupHead label="Overview" />
            <Properties columns={2}>
              <Property label="Joined">{when(details.joinedAt)}</Property>
              <Property label="Last active">{details.lastActive ? when(details.lastActive) : "Not active yet"}</Property>
              <Property label="Sign-in providers">{details.providers.length ? details.providers.map(providerLabel).join(", ") : "—"}</Property>
              <Property label="Email verified">
                {details.emailVerified ? (
                  <StatusTag tone="good">Verified</StatusTag>
                ) : (
                  <span className="flex items-center gap-2">
                    <StatusTag tone="caution">Unverified</StatusTag>
                    <Button
                      size="sm"
                      detail="Marks this email verified so free platform AI can run."
                      note="Free"
                      onClick={() =>
                        void verifyEmail({ userId }).then(
                          () => toast({ message: "Email marked verified", icon: "done" }),
                          (e: unknown) => failed(e, "Couldn’t verify email."),
                        )
                      }
                    >
                      Mark verified
                    </Button>
                  </span>
                )}
              </Property>
              <Property label="Terms accepted">
                {details.termsAcceptedVersion ? `${details.termsAcceptedVersion}${details.termsAcceptedAt ? ` (${day(details.termsAcceptedAt)})` : ""}` : "Not recorded yet"}
              </Property>
              <Property label="Active sessions">
                <span className="flex items-center gap-2">
                  <span className="tabular-nums">{details.activeSessions}</span>
                  {details.activeSessions > 0 && !isSelf && (
                    <Button
                      size="sm"
                      detail="Ends all active sign-in sessions without suspending the account."
                      note="Free"
                      onClick={() =>
                        void signOutUser({ userId }).then(
                          ({ count }) => toast({ message: `Signed out ${count} ${count === 1 ? "session" : "sessions"}` }),
                          (e: unknown) => failed(e, "Couldn’t sign them out."),
                        )
                      }
                    >
                      Sign out everywhere
                    </Button>
                  )}
                </span>
              </Property>
              {details.suspendedAt && (
                <Property label="Suspended">
                  {when(details.suspendedAt)}
                  {details.suspensionReason ? ` · ${details.suspensionReason}` : ""}
                </Property>
              )}
            </Properties>
          </section>

          <section aria-label="Profile and notes" className="flex flex-col">
            <GroupHead label="Profile & operator notes" />
            <Rows>
              <SettingRow
                title="Name"
                line={isAdmin ? "Display name shown in account metadata." : "Admin role required to edit profile fields."}
                control={
                  <Input
                    aria-label="Name"
                    disabled={!isAdmin}
                    value={profile.name}
                    onChange={(e) => setDraft({ ...profile, name: e.target.value })}
                    className="w-full @lg:w-72"
                  />
                }
              />
              <SettingRow
                title="Email"
                line="Sign-in & transactional email address."
                control={
                  <Input
                    aria-label="Email"
                    type="email"
                    disabled={!isAdmin}
                    value={profile.email}
                    onChange={(e) => setDraft({ ...profile, email: e.target.value })}
                    className="w-full @lg:w-72"
                  />
                }
              />
              <SettingRow
                title="Operator note"
                line="Internal note visible only to CareerBot operators."
                control={
                  <Input
                    aria-label="Operator note"
                    placeholder="Context for support or billing…"
                    value={profile.note}
                    onChange={(e) => setDraft({ ...profile, note: e.target.value })}
                    className="w-full @lg:w-72"
                  />
                }
              />
              {dirty && (
                <SettingRow
                  title="Unsaved changes"
                  control={
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" detail="Discards unsaved profile and note edits." note="Free" onClick={() => setDraft(null)}>
                        Reset
                      </Button>
                      <Button size="sm" variant="primary" loading={saving} loadingLabel="Saving" detail="Saves account metadata and operator note changes." note="Free" onClick={() => void saveProfile()}>
                        Save changes
                      </Button>
                    </div>
                  }
                />
              )}
            </Rows>
          </section>

          <section aria-label="Permissions" className="flex flex-col">
            <GroupHead label="Operator permissions" />
            <Rows>
              <SettingRow
                title="Role"
                line={
                  isOwner
                    ? "Owner has full access. Admin manages plans, sign-ups and people. Support handles notes, invites, waitlist and verification."
                    : "Only owners can change operator roles."
                }
                control={
                  <Select
                    label="Operator role"
                    disabled={!isOwner || isSelf}
                    value={details.operatorRole ?? "none"}
                    onChange={(v) => {
                      const next = v === "none" ? null : (v as OperatorRole);
                      void setRole({ userId, role: next }).then(
                        () => toast({ message: next ? `Role set to ${ROLE_LABELS[next]}` : "Operator access revoked", icon: "done" }),
                        (e: unknown) => failed(e, "Couldn’t update role."),
                      );
                    }}
                    options={[
                      { value: "none", label: "Standard user (no operator access)" },
                      { value: "support", label: "Support" },
                      { value: "admin", label: "Admin" },
                      { value: "owner", label: "Owner" },
                    ]}
                    className="w-full @lg:w-72"
                  />
                }
              />
            </Rows>
          </section>

          <section aria-label="Workspace configuration" className="flex flex-col gap-3">
            <GroupHead label="Workspace configuration (metadata only)" />
            <Properties columns={2}>
              <Property label="Own AI budget cap">{details.config.ownBudgetAiUsd !== null ? `${usd(details.config.ownBudgetAiUsd)} / month` : "Default"}</Property>
              <Property label="Apollo cap & mode">
                {details.config.ownBudgetApolloCredits !== null ? `${details.config.ownBudgetApolloCredits} credits · ${details.config.apolloMode ?? "on"}` : "Default"}
              </Property>
              <Property label="BYO API keys">
                {details.config.ownKeys.length ? details.config.ownKeys.map((k) => `${k.service} (…${k.last4})`).join(", ") : "None"}
              </Property>
              <Property label="Connected integrations">
                {[
                  details.config.hasDrive ? "Google Drive" : null,
                  details.config.hasGithub ? "GitHub" : null,
                  details.config.mcpGrantCount > 0 ? `${details.config.mcpGrantCount} MCP ${details.config.mcpGrantCount === 1 ? "connection" : "connections"}` : null,
                ]
                  .filter(Boolean)
                  .join(", ") || "None"}
              </Property>
            </Properties>
          </section>

          {isAdmin && !isSelf && (
            <section aria-label="Account actions" className="flex flex-col">
              <GroupHead label="Account status" />
              <Rows>
                <SettingRow
                  title={details.status === "suspended" ? "Restore account" : "Suspend account"}
                  line={
                    details.status === "suspended"
                      ? "Lets them sign in again and restores their previous AI allowance."
                      : details.operatorRole
                        ? "Revoke operator access before suspending this account."
                        : "Signs them out everywhere and pauses CareerBot AI until restored."
                  }
                  control={
                    details.status === "suspended" ? (
                      <Button
                        size="sm"
                        detail={`Restores ${who}’s access and previous AI allowance.`}
                        note="Free"
                        onClick={() =>
                          void restore({ userId }).then(
                            () => toast({ message: `${who} restored` }),
                            (e: unknown) => failed(e, "Couldn’t restore them."),
                          )
                        }
                      >
                        Restore
                      </Button>
                    ) : (
                      <Button size="sm" variant="destructive" disabled={!!details.operatorRole} detail="Signs them out everywhere and pauses CareerBot AI until restored." note="Free · Restore to undo" onClick={() => onSuspend(personAdapter)}>
                        Suspend
                      </Button>
                    )
                  }
                />
                {isOwner && (
                  <SettingRow
                    title="Delete account"
                    line={details.operatorRole ? "Revoke operator access before deleting this account." : "Cancels Stripe billing, signs them out and deletes their workspace permanently."}
                    control={
                      <Button size="sm" variant="destructive" disabled={!!details.operatorRole} detail="Cancels Stripe billing, signs them out and deletes their workspace permanently." note="Free · Requires typing their email" onClick={() => onDelete(personAdapter)}>
                        Delete account
                      </Button>
                    }
                  />
                )}
              </Rows>
            </section>
          )}
        </div>
      )}

      {tab === "billing" && (
        <div className="flex flex-col gap-6">
          <section aria-label="Subscription" className="flex flex-col gap-3">
            <GroupHead label="Subscription & allowance" />
            <Properties columns={2}>
              <Property label="Plan">{details.plan?.planName ?? "—"}</Property>
              <Property label="Subscription status">
                <span className="flex flex-wrap items-center gap-2">
                  <StatusTag tone={(SUB_STATUS[details.subscription.status] ?? SUB_STATUS.active).tone}>
                    {(SUB_STATUS[details.subscription.status] ?? SUB_STATUS.active).label}
                  </StatusTag>
                  {details.subscription.disputed && <StatusTag tone="problem">Disputed</StatusTag>}
                  {details.plan?.needsPayment && <StatusTag tone="caution">Payment needed</StatusTag>}
                </span>
              </Property>
              <Property label="Billed price">{billedWords ?? "Plan default / Free"}</Property>
              <Property label="Current period">
                {details.subscription.cancelAt
                  ? `Ends ${day(details.subscription.cancelAt)}`
                  : details.subscription.periodEnd
                    ? `Renews ${day(details.subscription.periodEnd)}`
                    : "—"}
              </Property>
              <Property label="AI allowance & credit">
                {details.plan
                  ? details.plan.source === "own key"
                    ? "Own OpenRouter key"
                    : `${usd(details.plan.allowanceUsd)} total (${usd(details.plan.baseUsd)} base${details.plan.creditUsd > 0 ? ` + ${usd(details.plan.creditUsd)} credit` : ""}${details.plan.override ? " · override" : ""})`
                  : "—"}
              </Property>
              <Property label="This month">
                {details.margin ? (
                  <span className="flex items-center gap-2">
                    <span className="tabular-nums">{usd(details.spentUsd ?? 0)} AI</span>
                    <span>·</span>
                    <MarginFigure margin={details.margin} who={who} />
                    <span className="text-muted">margin</span>
                  </span>
                ) : (
                  "—"
                )}
              </Property>
              {stripeCustomerUrl && (
                <Property label="Stripe customer">
                  <ExternalLink href={stripeCustomerUrl} label={details.subscription.stripeCustomerId!} />
                </Property>
              )}
              {stripeSubUrl && (
                <Property label="Stripe subscription">
                  <ExternalLink href={stripeSubUrl} label={details.subscription.stripeSubscriptionId!} />
                </Property>
              )}
            </Properties>

            <div className="flex flex-wrap gap-2 pt-1">
              {isAdmin && details.plan && details.status !== "suspended" && (
                <>
                  <Button size="sm" detail={`Moves ${who} to another plan.`} note="Free" onClick={() => onChangePlan(personAdapter, !!details.subscription.stripeSubscriptionId)}>
                    Change plan
                  </Button>
                  <Button size="sm" detail={`Sets ${who}’s monthly AI allowance override.`} note="Free" onClick={() => onSetAllowance(personAdapter)}>
                    Set allowance
                  </Button>
                </>
              )}
              <Button size="sm" variant="primary" detail={`Adds complimentary AI top-up credit for ${who}.`} note="Free" onClick={() => setCreditOpen(true)}>
                Grant comp AI credit
              </Button>
            </div>
          </section>

          <section aria-label="Charges" className="flex flex-col">
            <GroupHead label="Charges & refunds" count={details.charges.length} />
            {details.charges.length === 0 ? (
              <Text size="sm" muted>No Stripe charges recorded.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.charges.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2 font-medium text-text">
                        {c.kind === "plan" ? "Plan invoice" : c.kind === "topUp" ? "AI top-up" : "Refund"}
                        <StatusTag tone={c.kind === "refund" ? "problem" : "good"}>{dollars(c.cents)}</StatusTag>
                      </span>
                      <span className="truncate font-mono text-label text-muted">{c.stripeId}</span>
                    </span>
                    <span className="shrink-0 text-right text-muted tabular-nums">
                      {when(c.at)}
                      {c.feeCents > 0 ? ` · fee ${dollars(c.feeCents)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Top-ups" className="flex flex-col">
            <GroupHead label="Top-ups & comp credits" count={details.topUps.length} />
            {details.topUps.length === 0 ? (
              <Text size="sm" muted>No top-ups or comp credits yet.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.topUps.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2 font-medium text-text">
                        +{usd(t.usd)} AI credit
                        <StatusTag tone={t.sessionId.startsWith("comp:") ? "info" : "good"}>{t.sessionId.startsWith("comp:") ? "Comp" : "Paid"}</StatusTag>
                      </span>
                      <span className="truncate font-mono text-label text-muted">{t.sessionId}</span>
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">{when(t.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === "usage" && (
        <div className="flex flex-col gap-6">
          <section aria-label="Monthly history" className="flex flex-col">
            <GroupHead label="Monthly spend & margin (last 6 months)" />
            {details.monthlyHistory.length === 0 ? (
              <Text size="sm" muted>No monthly totals recorded yet.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.monthlyHistory.map((m) => (
                  <li key={m.month} className="flex flex-wrap items-center justify-between gap-4 border-t py-2 text-body-sm leading-body-sm">
                    <span className="w-24 font-medium text-text">{monthLabel(m.month)}</span>
                    <span className="text-muted tabular-nums">{m.calls} calls · {usd(m.spentUsd)} total ({usd(m.platformUsd)} platform)</span>
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="text-muted">Paid {dollars(m.margin.paidCents)}</span>
                      <MarginFigure margin={m.margin} who={`${who} (${monthLabel(m.month)})`} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Background work" className="flex flex-col">
            <GroupHead label="Active, paused & failed background jobs" count={details.activeJobs.length} />
            {details.activeJobs.length === 0 ? (
              <Text size="sm" muted>No active, paused or failed background jobs.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.activeJobs.map((j) => (
                  <li key={j.id} className="flex items-center justify-between gap-3 border-t py-2 text-body-sm leading-body-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusTag tone={JOB_TONE[j.status] ?? "neutral"}>{j.status}</StatusTag>
                      <span className="truncate font-medium text-text">{j.label}</span>
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">{when(j.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === "activity" && (
        <div className="flex flex-col gap-6">
          <section aria-label="Emails sent" className="flex flex-col">
            <GroupHead label="Emails sent to this account" count={details.recentEmails.length} />
            {details.recentEmails.length === 0 ? (
              <Text size="sm" muted>No emails logged for this address.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.recentEmails.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 border-t py-2 text-body-sm leading-body-sm">
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-2 font-medium text-text">
                        <StatusTag tone={e.status === "sent" ? "good" : "problem"}>{e.status}</StatusTag>
                        <span className="truncate">{e.subject}</span>
                      </span>
                      {e.error && <span className="truncate text-problem">{e.error}</span>}
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">{when(e.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Audit log" className="flex flex-col">
            <GroupHead label="Operator audit trail" count={details.recentLog.length} />
            {details.recentLog.length === 0 ? (
              <Text size="sm" muted>No operator actions logged for this person.</Text>
            ) : (
              <ul className="flex flex-col border-b">
                {details.recentLog.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-2 text-body-sm leading-body-sm">
                    <span className="font-medium text-text">{actionWords(e)}</span>
                    <span className="text-muted tabular-nums">
                      {e.by ?? "System"} · {when(e.at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {creditOpen && <GrantCreditDialog userId={userId} who={who} maxUsd={isAdmin ? 500 : 50} onClose={() => setCreditOpen(false)} />}
    </SettingsPane>
  );
}

function GrantCreditDialog({ userId, who, maxUsd, onClose }: { userId: Id<"users">; who: string; maxUsd: number; onClose: () => void }) {
  const grant = useMutation(api.adminPeople.grantCredit);
  const [amount, setAmount] = useState<number | null>(5);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!amount || amount <= 0) return;
    setSaving(true);
    try {
      await grant({ userId, usd: amount, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      toast({ message: `Granted ${usd(amount)} AI credit to ${who}`, icon: "done" });
      onClose();
    } catch (e) {
      failed(e, "Couldn’t grant credit.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Grant AI credit to ${who}`}
      footer={
        <Button variant="primary" loading={saving} loadingLabel="Granting" disabled={!amount || amount <= 0} detail={`Adds $${amount ?? 0} of complimentary AI credit to ${who}’s balance.`} note="Free" onClick={() => void submit()}>
          Grant credit
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Text size="sm" muted>
          Adds complimentary AI top-up credit that carries over month to month and resumes paused jobs. Limit for your role: ${maxUsd}.
        </Text>
        <NumberField label="Credit amount" currency min={1} max={maxUsd} value={amount} onChange={setAmount} className="w-32" />
        <Field label="Reason (optional)" hint="Logged in the operator audit trail.">
          {(p) => <Input {...p} autoComplete="off" placeholder="e.g. Support credit for failed pass" value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}
