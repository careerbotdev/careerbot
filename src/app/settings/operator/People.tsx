"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { dollars } from "../../../../convex/prices";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { Dialog } from "@/components/Dialog";
import { Field, Input } from "@/components/Field";
import { Menu, type MenuEntry } from "@/components/Menu";
import { NumberField } from "@/components/NumberField";
import type { ScreenSize } from "@/components/Panes";
import { ProgressBar } from "@/components/Progress";
import { Select } from "@/components/Select";
import { StatusTag, type StatusTone } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { day } from "../../pursuits/dates";
import { useConfirm } from "../../shell/ShellContext";
import { usd } from "../Budgets";
import { SettingsPane } from "../ui";
import { MarginFigure } from "./Monitoring";

// People (Settings, an operator section): everyone with a workspace or an invite, with their plan, where their invite
// stands, when they were last active, their AI this month against their allowance and their margin this month (what
// they paid less their AI on CareerBot's key and Stripe's fee). Invite opens a dialog: the email,
// the plan they start on, an allowance for them alone, and whether to email the invite. Each person's ⋯ menu: Change
// plan, Set allowance, Suspend or Restore; an invite's: Copy link, Send a new link, Withdraw. Nothing from anyone's
// workspace shows here.

export type People = FunctionReturnType<typeof api.adminPeople.people>["page"];
export type Person = People[number];
export type PlanList = (FunctionReturnType<typeof api.plans.list>["page"][number] & { people: number | null })[];

const STATUS: Record<Person["status"], { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "good" },
  invited: { label: "Invited", tone: "info" },
  expired: { label: "Expired", tone: "neutral" },
  revoked: { label: "Withdrawn", tone: "neutral" },
  suspended: { label: "Suspended", tone: "problem" },
};

export const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });
const linkOf = (path: string) => `${location.origin}${path}`;
export const copyLink = (path: string, message: string) =>
  void navigator.clipboard.writeText(linkOf(path)).then(
    () => toast({ message, icon: "copy" }),
    () => toast({ message: `Couldn’t copy it. The link is ${linkOf(path)}`, icon: "failed" }),
  );

// A plan in a sentence: its AI and price ("$10 of AI a month · free").
export const planWords = (p: Pick<PlanList[number], "ai" | "price">) =>
  [p.ai.ownKey === "required" ? "Their own key" : `${usd(p.ai.monthlyUsd)} of AI a month`, p.price ? `${usd(p.price.cents / 100)} a ${p.price.interval}` : "free"].join(" · ");

export function PeoplePane({ size, plans }: { size: ScreenSize; plans: PlanList | undefined }) {
  const members = usePaginatedQuery(api.adminPeople.people, { invites: false }, { initialNumItems: 25 });
  const invites = usePaginatedQuery(api.adminPeople.people, { invites: true }, { initialNumItems: 25 });
  const people = members.results;
  const ask = useConfirm();
  const suspend = useMutation(api.adminPeople.suspend);
  const restore = useMutation(api.adminPeople.restore);
  const resend = useMutation(api.adminPeople.resendInvite);
  const revoke = useMutation(api.adminPeople.revokeInvite);
  const [allowanceFor, setAllowanceFor] = useState<Person | null>(null);
  const [planFor, setPlanFor] = useState<Person | null>(null);
  const [inviting, setInviting] = useState(false);
  const small = size === "small";
  const spent = people.reduce((n, p) => n + (p.spentUsd ?? 0), 0);
  const margin = people.reduce((n, p) => n + (p.margin?.marginCents ?? 0), 0);
  const ready = people.every((p) => p.margin !== null);
  const onOffer = (plans ?? []).filter((p) => !p.archived);

  const menu = (p: Person): MenuEntry[] => {
    const who = p.name ?? p.email ?? "them";
    if (!p.userId) {
      const email = p.email!;
      return [
        ...(p.link ? [{ label: "Copy invite link", icon: "copy" as const, detail: `Copies the link to send ${email}.`, note: "Free", onSelect: () => copyLink(p.link!, "Invite link copied") }] : []),
        {
          label: "Send a new link",
          detail: `Makes a new invite link for ${email}, good for 14 days, and copies it. The old link stops working.`,
          note: "Free",
          onSelect: () => void resend({ email }).then(({ link }) => copyLink(link, "New invite link copied"), (e: unknown) => failed(e, "Couldn’t make a new link.")),
        },
        ...(p.status !== "revoked"
          ? [
              {
                label: "Withdraw invite",
                tone: "danger" as const,
                detail: `${email} can no longer sign up with this invite.`,
                note: "Free · Send a new link to undo",
                onSelect: () => void revoke({ email }).then(() => toast({ message: "Invite withdrawn" }), (e: unknown) => failed(e, "Couldn’t withdraw it.")),
              },
            ]
          : []),
      ];
    }
    const userId = p.userId;
    return [
      ...(p.plan && p.status !== "suspended"
        ? [
            { label: "Change plan", detail: `Moves ${who} to another plan. An allowance set for them alone stays.`, note: "Free", onSelect: () => setPlanFor(p) },
            { label: "Set allowance", detail: `${who}’s monthly AI on CareerBot’s key, for them alone.`, note: "Free", onSelect: () => setAllowanceFor(p) },
          ]
        : []),
      p.status === "suspended"
        ? { label: "Restore", detail: `${who} can sign in again.`, note: "Free", onSelect: () => void restore({ userId }).then(() => toast({ message: `${who} restored` }), (e: unknown) => failed(e, "Couldn’t restore them.")) }
        : {
            label: "Suspend",
            tone: "danger" as const,
            detail: `Signs ${who} out everywhere; they can’t sign in until restored. Their workspace is kept.`,
            note: "Free · Asks first · Restore to undo",
            onSelect: () =>
              void (async () => {
                if (!(await ask({ title: `Suspend ${who}?`, body: `Signs ${who} out everywhere; they can’t sign in until you restore them. Their workspace is kept.`, confirmLabel: "Suspend" }))) return;
                await suspend({ userId }).then(() => toast({ message: `${who} suspended` }), (e: unknown) => failed(e, "Couldn’t suspend them."));
              })(),
          },
    ];
  };

  return (
    <SettingsPane
      title="People"
      size={size}
      wide
      actions={
        <Button variant="primary" icon="add" size={small ? "lg" : "md"} detail="Invites someone by email, on a plan you choose." note="Free" onClick={() => setInviting(true)}>
          Invite
        </Button>
      }
    >
      <section aria-label="People" className="flex flex-col">
        {people.length > 0 && (
          <Text size="md" muted className="pb-4">
            {ready ? `This month for the ${people.length} ${people.length === 1 ? "account" : "accounts"} shown: ${usd(spent)} of AI · ${dollars(margin)} margin` : "Some spending totals aren’t ready yet."}
          </Text>
        )}
        {!small && (
          <div className="flex items-center gap-4 border-b py-1.5 text-label leading-label font-medium text-muted">
            <span className="min-w-0 flex-1">Person</span>
            <span className="w-36 shrink-0">Plan</span>
            <span className="w-28 shrink-0">Status</span>
            <span className="w-26 shrink-0">Last active</span>
            <span className="w-36 shrink-0">AI this month</span>
            <span className="w-20 shrink-0 text-right">Margin</span>
            <span className="w-8 shrink-0" />
          </div>
        )}
        {([["Accounts", members], ["Invitations", invites]] as const).map(([label, group]) => (
          <div key={label}>
            <h3 className="py-2 text-label font-medium text-muted">{label}</h3>
            <ul aria-label={label} className="flex flex-col">
              {group.results.map((p) => (
                <li key={p.key} className="border-b">
                  <PersonRow person={p} small={small} menu={menu(p)} />
                </li>
              ))}
            </ul>
            {group.status !== "Exhausted" && (
              <Button variant="ghost" size="sm" detail="Load the next 25 entries without losing your place." note="Free" loading={group.status !== "CanLoadMore"} loadingLabel="Loading" onClick={() => group.loadMore(25)}>
                Show more {label.toLowerCase()}
              </Button>
            )}
          </div>
        ))}
      </section>
      {inviting && <InviteDialog plans={onOffer} onClose={() => setInviting(false)} />}
      {allowanceFor && <AllowanceDialog person={allowanceFor} onClose={() => setAllowanceFor(null)} />}
      {planFor && <PlanDialog person={planFor} plans={onOffer} onClose={() => setPlanFor(null)} />}
    </SettingsPane>
  );
}

function PersonRow({ person: p, small, menu }: { person: Person; small: boolean; menu: MenuEntry[] }) {
  const status = STATUS[p.status];
  const title = p.name ?? p.email ?? "Someone";
  const sub = p.userId ? (p.name ? p.email : null) : p.expiresAt && `Invited ${day(p.invitedAt!)} · ${p.status === "invited" ? "expires" : "expired"} ${day(p.expiresAt)}`;
  const last = p.lastActive ? day(p.lastActive) : "—";
  const planName = p.plan?.planName ?? p.invitePlan;
  const planLine = p.plan?.override ? `Own allowance: ${usd(p.plan.allowanceUsd)}` : p.plan?.needsPayment ? "Payment needed" : p.plan?.needsVerifiedEmail ? "Email not verified" : null;
  const ai =
    p.spentUsd === null ? (
      <Text size="sm" muted as="span">
        —
      </Text>
    ) : (
      <AiSpent spentUsd={p.spentUsd} platformUsd={p.platformUsd ?? 0} plan={p.plan} />
    );
  const margin = p.margin && (p.margin.paidCents || p.margin.aiCents) ? <MarginFigure margin={p.margin} who={title} className="text-body-sm leading-body-sm" /> : null;
  const more = <Menu label={`More for ${title}`} title={title} items={menu} />;
  if (small)
    return (
      <div className="flex items-start gap-3 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-body-md leading-body-md font-medium text-text">{title}</span>
            <StatusTag tone={status.tone}>{status.label}</StatusTag>
          </div>
          <Text size="sm" muted>
            {[planName, p.userId ? (p.lastActive ? `Active ${last}` : "Not active yet") : sub].filter(Boolean).join(" · ")}
          </Text>
          {p.spentUsd !== null && ai}
          {margin && (
            <span className="flex items-baseline gap-1 text-body-sm leading-body-sm">
              {margin}
              <span className="text-muted">margin this month</span>
            </span>
          )}
        </div>
        {more}
      </div>
    );
  return (
    <div className="flex items-center gap-4 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-sm leading-body-sm font-medium text-text">{title}</span>
        {sub && <span className="truncate text-body-sm leading-body-sm text-muted">{sub}</span>}
      </div>
      <span className="flex w-36 shrink-0 flex-col text-body-sm leading-body-sm">
        <span className="truncate text-text">{planName ?? "—"}</span>
        {planLine && <span className="truncate text-muted">{planLine}</span>}
      </span>
      <span className="flex w-28 shrink-0">
        <StatusTag tone={status.tone}>{status.label}</StatusTag>
      </span>
      <span className="w-26 shrink-0 text-body-sm leading-body-sm text-text first-letter:uppercase">{last}</span>
      <span className="flex w-36 shrink-0">{ai}</span>
      <span className="flex w-20 shrink-0 justify-end text-body-sm leading-body-sm">
        {margin ?? (
          <Text size="sm" muted as="span">
            —
          </Text>
        )}
      </span>
      <span className="flex w-8 shrink-0 justify-end">{more}</span>
    </div>
  );
}

// What someone's AI cost this month: against their allowance on CareerBot's key, or on their own key.
function AiSpent({ spentUsd, platformUsd, plan }: { spentUsd: number; platformUsd: number; plan: Person["plan"] }) {
  const onPlan = plan?.source === "platform";
  const of = onPlan ? `of ${usd(plan.allowanceUsd)}` : plan && !platformUsd ? "own key" : "";
  return (
    <div className="flex w-full flex-col gap-1">
      <span className="flex items-baseline gap-1 text-body-sm leading-body-sm">
        <span className="font-medium text-text tabular-nums">{usd(onPlan ? platformUsd : spentUsd)}</span>
        {of && <span className="text-muted">{of}</span>}
      </span>
      {onPlan && plan.allowanceUsd > 0 && (
        <ProgressBar label="AI this month" value={platformUsd} max={plan.allowanceUsd} status={platformUsd >= plan.allowanceUsd ? "stopped" : "running"} valueText={`${usd(platformUsd)} ${of}`} />
      )}
      {onPlan && spentUsd > platformUsd && <Text size="sm" muted>{usd(spentUsd - platformUsd)} on own key</Text>}
    </div>
  );
}

// Invite someone: their email, the plan they start on, an allowance for them alone, and whether to email them the link.
export function InviteDialog({ plans, email: preset = "", onClose }: { plans: PlanList; email?: string; onClose: () => void }) {
  const invite = useMutation(api.adminPeople.invite);
  const platform = useQuery(api.platform.settings);
  const fallback = plans.find((p) => p.isDefault) ?? plans[0];
  const [email, setEmail] = useState(preset);
  const [planId, setPlanId] = useState<string | undefined>(fallback?._id);
  const [allowance, setAllowance] = useState<number | null>(null);
  const [send, setSend] = useState(true);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const plan = plans.find((p) => p._id === planId);
  const canSend = !!platform?.email.canSend;
  const submit = async () => {
    if (!email.trim()) return setError("Type their email first.");
    setSaving(true);
    setError(undefined);
    try {
      const { link } = await invite({ email, ...(planId ? { planId: planId as Id<"plans"> } : {}), ...(allowance !== null ? { allowanceUsd: allowance } : {}), send: send && canSend });
      if (send && canSend) toast({ message: `Invite sent to ${email.trim().toLowerCase()}` });
      else copyLink(link, "Invite link copied");
      onClose();
    } catch (err) {
      setError(err instanceof ConvexError ? String(err.data) : "Couldn’t invite them. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Invite someone"
      footer={
        <Button
          variant="primary"
          loading={saving}
          loadingLabel="Inviting"
          detail={send && canSend ? "Makes an invite link for this email, good for 14 days, and emails it to them." : "Makes an invite link for this email, good for 14 days, and copies it for you to send."}
          note="Free"
          onClick={() => void submit()}
        >
          {send && canSend ? "Invite and send" : "Invite and copy link"}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Email" error={error}>
          {(p) => <Input {...p} type="email" autoComplete="off" spellCheck={false} placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        {plans.length > 0 && (
          <Select label="Plan" value={planId} onChange={setPlanId} options={plans.map((p) => ({ value: p._id, label: `${p.name} · ${planWords(p)}` }))} className="w-full" />
        )}
        <NumberField
          label="AI a month for this person"
          hint={plan ? `Leave empty to use the plan’s ${usd(plan.ai.monthlyUsd)}.` : "Leave empty to use the plan’s."}
          currency
          min={0}
          value={allowance}
          onChange={setAllowance}
          className="w-32"
        />
        <Checkbox
          label="Send the invite by email"
          checked={send && canSend}
          disabled={!canSend}
          onChange={setSend}
          description={canSend ? `From ${platform?.email.fromAddress ?? "hello@careerbot.dev"}. You can also copy the link later.` : "Email isn’t set up on this deployment; the link is copied for you to send."}
        />
      </div>
    </Dialog>
  );
}

function AllowanceDialog({ person, onClose }: { person: Person; onClose: () => void }) {
  const save = useMutation(api.adminPeople.setAllowance);
  const [amount, setAmount] = useState<number | null>(person.plan?.allowanceUsd ?? null);
  const [saving, setSaving] = useState(false);
  const who = person.name ?? person.email ?? "them";
  const set = async (allowanceUsd: number | null) => {
    setSaving(true);
    try {
      await save({ userId: person.userId as Id<"users">, allowanceUsd });
      toast({ message: allowanceUsd === null ? `${who}’s allowance is back to the plan’s` : `${who}’s allowance set to ${usd(allowanceUsd)} a month` });
      onClose();
    } catch (e) {
      failed(e, "Couldn’t set it. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Allowance for ${who}`}
      footer={
        <>
          {person.plan?.override && (
            <Button variant="ghost" detail="Puts their allowance back to their plan’s." note="Free" onClick={() => void set(null)}>
              Use the plan’s
            </Button>
          )}
          <Button variant="primary" loading={saving} loadingLabel="Saving" detail="Sets how much of CareerBot’s AI they can use each month. Paused work picks up when it’s raised." note="Free" onClick={() => amount !== null && void set(amount)}>
            Set allowance
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="md" muted>
          For {who} alone, on the {person.plan?.planName ?? "default"} plan. AI work pauses when they reach it and picks up next month or when you raise it.
        </Text>
        <NumberField label="Monthly allowance" currency min={0} example={10} value={amount} onChange={setAmount} className="w-32" />
      </div>
    </Dialog>
  );
}

function PlanDialog({ person, plans, onClose }: { person: Person; plans: PlanList; onClose: () => void }) {
  const save = useMutation(api.adminPeople.setPlan);
  const [planId, setPlanId] = useState<string | undefined>(person.plan?.planId ?? undefined);
  const [saving, setSaving] = useState(false);
  const who = person.name ?? person.email ?? "them";
  const set = async () => {
    if (!planId) return;
    setSaving(true);
    try {
      await save({ userId: person.userId as Id<"users">, planId: planId as Id<"plans"> });
      toast({ message: `${who} moved to ${plans.find((p) => p._id === planId)?.name}` });
      onClose();
    } catch (e) {
      failed(e, "Couldn’t move them. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Plan for ${who}`}
      footer={
        <Button variant="primary" loading={saving} loadingLabel="Saving" detail="Moves them to this plan now. An allowance set for them alone stays." note="Free" onClick={() => void set()}>
          Change plan
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Select label="Plan" value={planId} onChange={setPlanId} options={plans.map((p) => ({ value: p._id, label: `${p.name} · ${planWords(p)}` }))} className="w-full" />
        <Text size="sm" muted>
          A paid plan asks them to pay before its AI starts.
        </Text>
      </div>
    </Dialog>
  );
}
