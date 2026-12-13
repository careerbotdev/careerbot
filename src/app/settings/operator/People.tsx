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
import { SegmentedControl } from "@/components/SegmentedControl";
import { Select } from "@/components/Select";
import { StatusTag, type StatusTone } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { day } from "../../pursuits/dates";
import { usd } from "../Budgets";
import { SettingsPane } from "../ui";
import { MarginFigure } from "./Monitoring";
import { PersonDetailPane } from "./PersonDetail";

// People (Settings, an operator section): everyone with a workspace or an invite, with search and status/plan filters,
// their plan, where their invite stands, when they were last active, their AI this month against their allowance and
// their margin this month. Invite opens a dialog for either an email-locked invite or a single-use shareable link
// (great for iMessage/Slack), with plan, optional custom allowance and operator note. Each person's ⋯ menu: View
// details, Change plan, Set allowance, Suspend (with optional reason) or Restore, Delete account; an invite's: Copy
// link, Edit invite, Send a new link, Email a new link (when email is set), Withdraw. Zero workspace content ever shows.

export type People = FunctionReturnType<typeof api.adminPeople.people>["page"];
export type Person = People[number];
export type PlanList = (FunctionReturnType<typeof api.plans.list>["page"][number] & { people: number | null })[];

type FilterStatus = "all" | "active" | "suspended" | "payment" | "operators" | "invited" | "expired" | "revoked";
type PeopleTab = "people" | "waitlist";
type WaitlistFilter = "all" | "waiting" | "emailed" | "failed" | "invited" | "joined";
type WaitlistSourceFilter = "all" | "site" | "sign-in";

const STATUS: Record<Person["status"], { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "good" },
  invited: { label: "Invited", tone: "info" },
  expired: { label: "Expired", tone: "neutral" },
  revoked: { label: "Withdrawn", tone: "neutral" },
  suspended: { label: "Suspended", tone: "problem" },
};

const STATUS_OPTIONS: { value: FilterStatus; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
  { value: "payment", label: "Payment needed" },
  { value: "operators", label: "Operators" },
  { value: "invited", label: "Invited" },
  { value: "expired", label: "Expired" },
  { value: "revoked", label: "Withdrawn" },
];

const WAITLIST_TONE: Record<string, { label: string; tone: StatusTone }> = {
  waiting: { label: "Waiting", tone: "info" },
  sending: { label: "Sending", tone: "caution" },
  emailed: { label: "Emailed", tone: "good" },
  failed: { label: "Email failed", tone: "problem" },
  invited: { label: "Invited", tone: "neutral" },
  joined: { label: "Joined", tone: "good" },
};

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", support: "Support" };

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

export function PeoplePane({
  size,
  plans,
  openPerson,
  initialTab,
  onOpenPerson,
}: {
  size: ScreenSize;
  plans: PlanList | undefined;
  openPerson?: string | null;
  initialTab?: PeopleTab;
  onOpenPerson?: (person: string | null) => void;
}) {
  const [tab, setTab] = useState<PeopleTab>(initialTab ?? "people");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterStatus>("all");
  const [planFilter, setPlanFilter] = useState<string>("all");
  const [waitlistStatus, setWaitlistStatus] = useState<WaitlistFilter>("all");
  const [waitlistSource, setWaitlistSource] = useState<WaitlistSourceFilter>("all");
  const filtering = search.trim().length > 0 || statusFilter !== "all" || planFilter !== "all";

  const members = usePaginatedQuery(api.adminPeople.people, { invites: false }, { initialNumItems: 25 });
  const invites = usePaginatedQuery(api.adminPeople.people, { invites: true }, { initialNumItems: 25 });
  const filtered = useQuery(
    api.adminPeople.findPeople,
    tab === "people" && filtering
      ? {
          ...(search.trim() ? { search: search.trim() } : {}),
          status: statusFilter,
          ...(planFilter !== "all" ? { planId: planFilter as Id<"plans"> } : {}),
        }
      : "skip",
  );
  const waitlist = useQuery(
    api.adminPeople.findWaitlist,
    tab === "waitlist"
      ? {
          ...(search.trim() ? { search: search.trim() } : {}),
          status: waitlistStatus,
          source: waitlistSource,
        }
      : "skip",
  );
  const platform = useQuery(api.platform.settings);
  const canSendEmail = !!platform?.email.canSend;

  const restore = useMutation(api.adminPeople.restore);
  const resend = useMutation(api.adminPeople.resendInvite);
  const revoke = useMutation(api.adminPeople.revokeInvite);
  const removeWaitlist = useMutation(api.waitlist.removeEntry);
  const saveWaitlistNote = useMutation(api.waitlist.updateNote);

  const [allowanceFor, setAllowanceFor] = useState<Person | null>(null);
  const [planFor, setPlanFor] = useState<{ person: Person; hasStripeSub: boolean } | null>(null);
  const [detailsFor, setDetailsFor] = useState<Person | null>(null);
  const [suspendFor, setSuspendFor] = useState<Person | null>(null);
  const [deleteFor, setDeleteFor] = useState<Person | null>(null);
  const [editInviteFor, setEditInviteFor] = useState<Person | null>(null);
  const [inviting, setInviting] = useState<string | true | false>(false);
  const [editingWaitlist, setEditingWaitlist] = useState<{ id: Id<"waitlist">; email: string; note: string } | null>(null);

  const onOffer = (plans ?? []).filter((p) => !p.archived);
  const activeDetailId = (openPerson as Id<"users"> | null) ?? detailsFor?.userId ?? null;
  if (activeDetailId) {
    return (
      <>
        <PersonDetailPane
          size={size}
          userId={activeDetailId}
          onChangePlan={(person, hasStripeSub) => setPlanFor({ person, hasStripeSub })}
          onSetAllowance={(person) => setAllowanceFor(person)}
          onSuspend={(person) => setSuspendFor(person)}
          onDelete={(person) => setDeleteFor(person)}
        />
        {allowanceFor && <AllowanceDialog person={allowanceFor} onClose={() => setAllowanceFor(null)} />}
        {planFor && <PlanDialog person={planFor.person} plans={onOffer} hasStripeSub={planFor.hasStripeSub} onClose={() => setPlanFor(null)} />}
        {suspendFor && <SuspendDialog person={suspendFor} onClose={() => setSuspendFor(null)} />}
        {deleteFor && (
          <DeletePersonDialog
            person={deleteFor}
            onClose={() => {
              setDeleteFor(null);
              if (openPerson) onOpenPerson?.(null);
              else setDetailsFor(null);
            }}
          />
        )}
      </>
    );
  }

  const small = size === "small";
  const shownAccounts = filtering ? (filtered?.accounts ?? []) : members.results;
  const shownInvites = filtering ? (filtered?.invites ?? []) : invites.results;
  const spent = shownAccounts.reduce((n, p) => n + (p.spentUsd ?? 0), 0);
  const margin = shownAccounts.reduce((n, p) => n + (p.margin?.marginCents ?? 0), 0);
  const ready = shownAccounts.every((p) => p.margin !== null);

  const menu = (p: Person): MenuEntry[] => {
    const who = p.name ?? p.email ?? (p.claimable ? "Shareable link" : "them");
    if (!p.userId) {
      const inviteId = p.inviteId ?? undefined;
      const email = p.email ?? undefined;
      return [
        ...(p.link ? [{ label: "Copy invite link", icon: "copy" as const, detail: `Copies the link for ${who}.`, note: "Free", onSelect: () => copyLink(p.link!, "Invite link copied") }] : []),
        ...(inviteId
          ? [{ label: "Edit invite", icon: "edit" as const, detail: "Changes the plan, custom allowance, label or note on this invite.", note: "Free", onSelect: () => setEditInviteFor(p) }]
          : []),
        {
          label: "Send a new link",
          detail: `Makes a new invite link for ${who}, good for 14 days, and copies it. The old link stops working.`,
          note: "Free",
          onSelect: () =>
            void resend({ ...(inviteId ? { inviteId } : { email }) }).then(
              ({ link }) => copyLink(link, "New invite link copied"),
              (e: unknown) => failed(e, "Couldn’t make a new link."),
            ),
        },
        ...(email && canSendEmail
          ? [
              {
                label: "Email a new link",
                detail: `Makes a new 14-day invite link and emails it to ${email}. The old link stops working.`,
                note: "Free",
                onSelect: () =>
                  void resend({ ...(inviteId ? { inviteId } : { email }), send: true }).then(
                    () => toast({ message: `New invite emailed to ${email}`, icon: "done" }),
                    (e: unknown) => failed(e, "Couldn’t email a new link."),
                  ),
              },
            ]
          : []),
        ...(p.status !== "revoked"
          ? [
              "separator" as const,
              {
                label: "Withdraw invite",
                tone: "danger" as const,
                detail: `${who} can no longer sign up with this invite.`,
                note: "Free · Send a new link to undo",
                onSelect: () =>
                  void revoke({ ...(inviteId ? { inviteId } : { email }) }).then(
                    () => toast({ message: "Invite withdrawn" }),
                    (e: unknown) => failed(e, "Couldn’t withdraw it."),
                  ),
              },
            ]
          : []),
      ];
    }
    const userId = p.userId;
    const openDetails = () => (onOpenPerson ? onOpenPerson(userId) : setDetailsFor(p));
    return [
      { label: "Manage person", detail: `Opens ${who}’s account, permissions, billing, credits, usage and audit trail.`, note: "Free", onSelect: openDetails },
      ...(p.plan && p.status !== "suspended"
        ? [
            { label: "Change plan", detail: `Moves ${who} to another plan. An allowance set for them alone stays.`, note: "Free", onSelect: () => setPlanFor({ person: p, hasStripeSub: false }) },
            { label: "Set allowance", detail: `${who}’s monthly AI on CareerBot’s key, for them alone.`, note: "Free", onSelect: () => setAllowanceFor(p) },
          ]
        : []),
      "separator",
      p.status === "suspended"
        ? { label: "Restore", detail: `${who} can sign in again.`, note: "Free", onSelect: () => void restore({ userId }).then(() => toast({ message: `${who} restored` }), (e: unknown) => failed(e, "Couldn’t restore them.")) }
        : {
            label: "Suspend",
            tone: "danger" as const,
            detail: `Signs ${who} out everywhere; they can’t sign in until restored. Their workspace is kept.`,
            note: "Free · Asks for an optional reason · Restore to undo",
            onSelect: () => setSuspendFor(p),
          },
      {
        label: "Delete account",
        icon: "delete",
        tone: "danger",
        detail: `Cancels ${who}’s Stripe subscription, signs them out and deletes their workspace in the background.`,
        note: "Free · Requires typing their email · Can’t be undone",
        onSelect: () => setDeleteFor(p),
      },
    ];
  };

  const groups = [
    {
      label: "Accounts",
      rows: shownAccounts,
      show: !filtering || statusFilter === "all" || statusFilter === "active" || statusFilter === "suspended" || statusFilter === "payment" || statusFilter === "operators",
      more: !filtering && members.status !== "Exhausted" ? { loading: members.status !== "CanLoadMore", onMore: () => members.loadMore(25) } : null,
    },
    {
      label: "Invitations",
      rows: shownInvites,
      show: !filtering || statusFilter === "all" || statusFilter === "invited" || statusFilter === "expired" || statusFilter === "revoked",
      more: !filtering && invites.status !== "Exhausted" ? { loading: invites.status !== "CanLoadMore", onMore: () => invites.loadMore(25) } : null,
    },
  ].filter((g) => g.show);

  return (
    <SettingsPane
      title="People"
      size={size}
      wide
      actions={
        <Button variant="primary" icon="add" size={small ? "lg" : "md"} detail="Invites someone by email or creates a single-use shareable link on a plan you choose." note="Free" onClick={() => setInviting(true)}>
          Invite
        </Button>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <SegmentedControl
          label="People view"
          hideLabel
          value={tab}
          onChange={(v) => setTab(v as PeopleTab)}
          options={[
            { value: "people", label: "Accounts & Invitations" },
            { value: "waitlist", label: "Waitlist" },
          ]}
        />
      </div>

      {tab === "waitlist" ? (
        <section aria-label="Waitlist" className="flex flex-col">
          <div className="flex flex-wrap items-center gap-2 pb-4">
            <div className="min-w-48 flex-1">
              <Input aria-label="Search waitlist" placeholder="Search waitlist by email or note…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Select
              label="Waitlist status"
              value={waitlistStatus}
              onChange={(v) => setWaitlistStatus(v as WaitlistFilter)}
              options={[
                { value: "all", label: "All states" },
                { value: "waiting", label: "Waiting" },
                { value: "emailed", label: "Emailed" },
                { value: "failed", label: "Email failed" },
                { value: "invited", label: "Invited" },
                { value: "joined", label: "Joined" },
              ]}
            />
            <Select
              label="Source"
              value={waitlistSource}
              onChange={(v) => setWaitlistSource(v as WaitlistSourceFilter)}
              options={[
                { value: "all", label: "All sources" },
                { value: "site", label: "careerbot.dev" },
                { value: "sign-in", label: "Tried to sign in" },
              ]}
            />
          </div>
          {waitlist?.capped && (
            <Text size="sm" muted className="pb-3">
              Showing matches from the 200 most recent waitlist entries. Enter an exact email to find older entries.
            </Text>
          )}
          {!waitlist ? (
            <Text size="sm" muted className="py-2">Loading waitlist…</Text>
          ) : waitlist.rows.length === 0 ? (
            <Text size="sm" muted className="py-2">No matching waitlist entries.</Text>
          ) : (
            <ul aria-label="Waitlist entries" className="flex flex-col border-b">
              {waitlist.rows.map((w) => {
                const badge = WAITLIST_TONE[w.state] ?? WAITLIST_TONE.waiting;
                return (
                  <li key={w.id} className="flex flex-wrap items-center gap-3 border-t py-2.5">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-2 text-body-sm leading-body-sm font-medium text-text">
                        <span className="truncate">{w.email}</span>
                        <StatusTag tone={badge.tone}>{badge.label}</StatusTag>
                      </span>
                      <span className="truncate text-body-sm leading-body-sm text-muted">
                        {[
                          w.source === "sign-in" ? "Tried to sign in" : "From careerbot.dev",
                          `Joined ${day(w.at)}`,
                          w.emailedAt ? `Emailed ${day(w.emailedAt)}` : null,
                          w.note,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {(w.state === "waiting" || w.state === "emailed" || w.state === "failed") && (
                        <Button size="sm" detail={`Invites ${w.email} on a plan you choose.`} note="Free" onClick={() => setInviting(w.email)}>
                          Invite
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" detail={`Edits the internal operator note for ${w.email}.`} note="Free" onClick={() => setEditingWaitlist({ id: w.id, email: w.email, note: w.note ?? "" })}>
                        Note
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        detail={`Removes ${w.email} from the waitlist.`}
                        note="Free"
                        onClick={() =>
                          void removeWaitlist({ id: w.id }).then(
                            () => toast({ message: `Removed ${w.email} from waitlist` }),
                            (e: unknown) => failed(e, "Couldn’t remove from waitlist."),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
      <section aria-label="People" className="flex flex-col">
        <div className="flex flex-wrap items-center gap-2 pb-4">
          <div className="min-w-48 flex-1">
            <Input
              aria-label="Search people"
              placeholder="Search by name, email or note…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select label="Status" value={statusFilter} onChange={(v) => setStatusFilter(v as FilterStatus)} options={STATUS_OPTIONS} />
          {(plans?.length ?? 0) > 0 && (
            <Select
              label="Plan"
              value={planFilter}
              onChange={setPlanFilter}
              options={[{ value: "all", label: "All plans" }, ...(plans ?? []).map((p) => ({ value: p._id as string, label: p.name }))]}
            />
          )}
          {filtering && (
            <Button
              variant="ghost"
              size="sm"
              detail="Clears the search box and status/plan filters."
              note="Free"
              onClick={() => {
                setSearch("");
                setStatusFilter("all");
                setPlanFilter("all");
              }}
            >
              Clear
            </Button>
          )}
        </div>
        {filtering && filtered?.capped && (
          <Text size="sm" muted className="pb-3">
            Showing matches from the 200 most recent accounts and invitations. Narrow your search to see specific older entries.
          </Text>
        )}
        {shownAccounts.length > 0 && (
          <Text size="md" muted className="pb-4">
            {ready ? `This month for the ${shownAccounts.length} ${shownAccounts.length === 1 ? "account" : "accounts"} shown: ${usd(spent)} of AI · ${dollars(margin)} margin` : "Some spending totals aren’t ready yet."}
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
        {groups.map((group) => (
          <div key={group.label}>
            <h3 className="py-2 text-label font-medium text-muted">
              {group.label}
              {filtering && filtered ? ` · ${group.rows.length}` : ""}
            </h3>
            {filtering && !filtered ? (
              <Text size="sm" muted className="py-2">Searching…</Text>
            ) : group.rows.length === 0 ? (
              <Text size="sm" muted className="py-2">
                {filtering ? `No matching ${group.label.toLowerCase()}.` : `No ${group.label.toLowerCase()} yet.`}
              </Text>
            ) : (
              <ul aria-label={group.label} className="flex flex-col">
                {group.rows.map((p) => (
                  <li key={p.key} className="border-b">
                    <PersonRow
                      person={p}
                      small={small}
                      menu={menu(p)}
                      onOpen={p.userId ? () => (onOpenPerson ? onOpenPerson(p.userId!) : setDetailsFor(p)) : undefined}
                    />
                  </li>
                ))}
              </ul>
            )}
            {group.more && (
              <Button variant="ghost" size="sm" detail="Load the next 25 entries without losing your place." note="Free" loading={group.more.loading} loadingLabel="Loading" onClick={group.more.onMore}>
                Show more {group.label.toLowerCase()}
              </Button>
            )}
          </div>
        ))}
      </section>
      )}
      {inviting && <InviteDialog plans={onOffer} email={typeof inviting === "string" ? inviting : undefined} onClose={() => setInviting(false)} />}
      {editInviteFor && <EditInviteDialog person={editInviteFor} plans={onOffer} onClose={() => setEditInviteFor(null)} />}
      {editingWaitlist && (
        <Dialog
          open
          onOpenChange={(o) => !o && setEditingWaitlist(null)}
          title={`Waitlist note for ${editingWaitlist.email}`}
          footer={
            <Button
              variant="primary"
              detail="Saves the internal operator note on this waitlist entry."
              note="Free"
              onClick={() =>
                void saveWaitlistNote({ id: editingWaitlist.id, note: editingWaitlist.note.trim() || null }).then(
                  () => {
                    toast({ message: "Waitlist note saved", icon: "done" });
                    setEditingWaitlist(null);
                  },
                  (e: unknown) => failed(e, "Couldn’t save note."),
                )
              }
            >
              Save note
            </Button>
          }
        >
          <Field label="Operator note">
            {(p) => <Input {...p} autoComplete="off" placeholder="Only visible to operators" value={editingWaitlist.note} onChange={(e) => setEditingWaitlist({ ...editingWaitlist, note: e.target.value })} />}
          </Field>
        </Dialog>
      )}
      {allowanceFor && <AllowanceDialog person={allowanceFor} onClose={() => setAllowanceFor(null)} />}
      {planFor && <PlanDialog person={planFor.person} plans={onOffer} hasStripeSub={planFor.hasStripeSub} onClose={() => setPlanFor(null)} />}
      {suspendFor && <SuspendDialog person={suspendFor} onClose={() => setSuspendFor(null)} />}
      {deleteFor && <DeletePersonDialog person={deleteFor} onClose={() => setDeleteFor(null)} />}
    </SettingsPane>
  );
}

function PersonRow({ person: p, small, menu, onOpen }: { person: Person; small: boolean; menu: MenuEntry[]; onOpen?: () => void }) {
  const status = STATUS[p.status];
  const title = p.name ?? p.email ?? (p.claimable ? "Shareable link" : "Someone");
  const inviteParts = !p.userId
    ? [
        p.claimable && !p.email ? "Single-use link" : p.name && p.email ? p.email : null,
        p.expiresAt ? `Invited ${day(p.invitedAt!)} · ${p.status === "invited" ? "expires" : "expired"} ${day(p.expiresAt)}` : null,
        p.note,
      ].filter(Boolean)
    : [];
  const memberParts = p.userId
    ? [p.name ? p.email : null, p.status === "suspended" && p.suspensionReason ? `Reason: ${p.suspensionReason}` : p.note].filter(Boolean)
    : [];
  const sub = (p.userId ? memberParts : inviteParts).join(" · ") || null;
  const last = p.lastActive ? day(p.lastActive) : "—";
  const planName = p.plan?.planName ?? p.invitePlan;
  const planLine = p.plan?.override
    ? `Own allowance: ${usd(p.plan.allowanceUsd)}`
    : p.plan?.needsPayment
      ? "Payment needed"
      : p.plan?.needsVerifiedEmail
        ? "Email not verified"
        : !p.userId && p.inviteAllowanceUsd !== null && p.inviteAllowanceUsd !== undefined
          ? `Own allowance: ${usd(p.inviteAllowanceUsd)}`
          : null;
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
            {onOpen ? (
              <button type="button" onClick={onOpen} className="min-w-0 flex-1 truncate text-left text-body-md leading-body-md font-medium text-text hover:underline">
                {title}
              </button>
            ) : (
              <span className="min-w-0 flex-1 truncate text-body-md leading-body-md font-medium text-text">{title}</span>
            )}
            {p.operatorRole && <StatusTag tone="info">{ROLE_LABEL[p.operatorRole] ?? p.operatorRole}</StatusTag>}
            <StatusTag tone={status.tone}>{status.label}</StatusTag>
          </div>
          <Text size="sm" muted>
            {[planName, p.userId ? (p.lastActive ? `Active ${last}` : "Not active yet") : null, sub].filter(Boolean).join(" · ")}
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
        <span className="flex items-center gap-2">
          {onOpen ? (
            <button type="button" onClick={onOpen} className="truncate text-left text-body-sm leading-body-sm font-medium text-text hover:underline">
              {title}
            </button>
          ) : (
            <span className="truncate text-body-sm leading-body-sm font-medium text-text">{title}</span>
          )}
          {p.operatorRole && <StatusTag tone="info">{ROLE_LABEL[p.operatorRole] ?? p.operatorRole}</StatusTag>}
        </span>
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

// Invite someone: either locked to their email (with optional email delivery) or a single-use shareable link where
// they enter the email they'll sign in with (great for iMessage/Slack).
export function InviteDialog({ plans, email: preset = "", onClose }: { plans: PlanList; email?: string; onClose: () => void }) {
  const invite = useMutation(api.adminPeople.invite);
  const platform = useQuery(api.platform.settings);
  const fallback = plans.find((p) => p.isDefault) ?? plans[0];
  const [mode, setMode] = useState<"email" | "link">("email");
  const [email, setEmail] = useState(preset);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [planId, setPlanId] = useState<string | undefined>(fallback?._id);
  const [allowance, setAllowance] = useState<number | null>(null);
  const [send, setSend] = useState(true);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const plan = plans.find((p) => p._id === planId);
  const canSend = !!platform?.email.canSend;
  const submit = async () => {
    if (mode === "email" && !email.trim()) return setError("Type their email first.");
    setSaving(true);
    setError(undefined);
    try {
      const { link } = await invite({
        ...(mode === "link" ? { claimable: true, ...(label.trim() ? { label: label.trim() } : {}) } : { email, send: send && canSend }),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(planId ? { planId: planId as Id<"plans"> } : {}),
        ...(allowance !== null ? { allowanceUsd: allowance } : {}),
      });
      if (mode === "email" && send && canSend) toast({ message: `Invite sent to ${email.trim().toLowerCase()}` });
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
          detail={
            mode === "link"
              ? "Creates a single-use invite link good for 14 days and copies it. Whoever opens it enters the email they sign in with."
              : send && canSend
                ? "Makes an invite link for this email, good for 14 days, and emails it to them."
                : "Makes an invite link for this email, good for 14 days, and copies it for you to send."
          }
          note="Free"
          onClick={() => void submit()}
        >
          {mode === "link" ? "Create and copy link" : send && canSend ? "Invite and send" : "Invite and copy link"}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl
          label="Invite type"
          hideLabel
          value={mode}
          onChange={(v: "email" | "link") => {
            setMode(v);
            setError(undefined);
          }}
          options={[
            { value: "email", label: "By email" },
            { value: "link", label: "Shareable link" },
          ]}
        />
        {mode === "email" ? (
          <Field label="Email" error={error}>
            {(p) => <Input {...p} type="email" autoComplete="off" spellCheck={false} placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
        ) : (
          <Field label="Who it’s for (optional)" hint="Only shown in People and Log so you remember who you sent this link to." error={error}>
            {(p) => <Input {...p} autoComplete="off" placeholder="e.g. Alex via iMessage" value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
        )}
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
        <Field label="Operator note (optional)" hint="Only visible to operators; never shown to the person.">
          {(p) => <Input {...p} autoComplete="off" placeholder="e.g. Design partner, referred by Sam" value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {mode === "email" && (
          <Checkbox
            label="Send the invite by email"
            checked={send && canSend}
            disabled={!canSend}
            onChange={setSend}
            description={canSend ? `From ${platform?.email.fromAddress ?? "hello@careerbot.dev"}. You can also copy the link later.` : "Email isn’t set up on this deployment; the link is copied for you to send."}
          />
        )}
      </div>
    </Dialog>
  );
}

function EditInviteDialog({ person, plans, onClose }: { person: Person; plans: PlanList; onClose: () => void }) {
  const save = useMutation(api.adminPeople.updateInvite);
  const [planId, setPlanId] = useState<string>((person.invitePlanId as string) ?? "default");
  const [allowance, setAllowance] = useState<number | null>(person.inviteAllowanceUsd ?? null);
  const [label, setLabel] = useState(person.name ?? "");
  const [note, setNote] = useState(person.note ?? "");
  const [saving, setSaving] = useState(false);
  const who = person.name ?? person.email ?? "this invite";
  const submit = async () => {
    setSaving(true);
    try {
      await save({
        inviteId: person.inviteId as Id<"invites">,
        planId: planId === "default" ? null : (planId as Id<"plans">),
        allowanceUsd: allowance,
        ...(person.claimable ? { label: label.trim() || null } : {}),
        note: note.trim() || null,
      });
      toast({ message: "Invite updated", icon: "done" });
      onClose();
    } catch (e) {
      failed(e, "Couldn’t update the invite.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit invite for ${who}`}
      footer={
        <Button variant="primary" loading={saving} loadingLabel="Saving" detail="Updates the invite without changing its link." note="Free" onClick={() => void submit()}>
          Save invite
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {person.claimable && (
          <Field label="Label">
            {(p) => <Input {...p} autoComplete="off" placeholder="e.g. Alex via iMessage" value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
        )}
        <Select
          label="Plan"
          value={planId}
          onChange={setPlanId}
          options={[{ value: "default", label: "Default plan for new people" }, ...plans.map((p) => ({ value: p._id as string, label: `${p.name} · ${planWords(p)}` }))]}
          className="w-full"
        />
        <NumberField
          label="AI a month for this person"
          hint="Leave empty to use the plan’s allowance."
          currency
          min={0}
          value={allowance}
          onChange={setAllowance}
          className="w-32"
        />
        <Field label="Operator note">
          {(p) => <Input {...p} autoComplete="off" placeholder="Only visible to operators" value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

export function SuspendDialog({ person, onClose }: { person: Person; onClose: () => void }) {
  const suspend = useMutation(api.adminPeople.suspend);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const who = person.name ?? person.email ?? "them";
  const submit = async () => {
    setSaving(true);
    try {
      await suspend({ userId: person.userId as Id<"users">, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      toast({ message: `${who} suspended` });
      onClose();
    } catch (e) {
      failed(e, "Couldn’t suspend them.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Suspend ${who}?`}
      footer={
        <>
          <Button variant="ghost" detail="Leaves the account active." note="Free" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" loading={saving} loadingLabel="Suspending" detail="Signs them out everywhere and pauses CareerBot AI until restored." note="Free · Restore to undo" onClick={() => void submit()}>
            Suspend
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Text size="md" muted>
          Signs {who} out everywhere; they can’t sign in until you restore them, and their AI allowance pauses. Their workspace stays intact.
        </Text>
        <Field label="Reason (optional)" hint="Recorded in Log and shown in People while suspended. Never shown to the user.">
          {(p) => <Input {...p} autoComplete="off" placeholder="e.g. Abuse report, duplicate test account" value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

export function DeletePersonDialog({ person, onClose }: { person: Person; onClose: () => void }) {
  const remove = useMutation(api.adminPeople.deletePerson);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const who = person.name ?? person.email ?? "this person";
  const target = person.email ?? person.name ?? "";
  const matches = !!target && confirm.trim().toLowerCase() === target.trim().toLowerCase();
  const submit = async () => {
    if (!matches) return setError(`Type ${target} to confirm.`);
    setSaving(true);
    setError(undefined);
    try {
      await remove({ userId: person.userId as Id<"users">, confirm });
      toast({ message: `Deleting ${who}’s account` });
      onClose();
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Couldn’t delete that account.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${who}’s account?`}
      footer={
        <>
          <Button variant="ghost" detail="Keeps the account." note="Free" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" loading={saving} loadingLabel="Deleting" reason={matches ? undefined : `Type ${target} first.`} detail="Cancels Stripe billing, signs them out and deletes their workspace permanently." note="Free · Can’t be undone" onClick={() => void submit()}>
            Delete account
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Text size="md" muted>
          This immediately revokes their sessions, cancels any Stripe subscription, and permanently deletes their workspace in the background.
        </Text>
        <Field label={`Type ${target} to confirm`} error={error}>
          {(p) => <Input {...p} autoComplete="off" spellCheck={false} placeholder={target} value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

export function AllowanceDialog({ person, onClose }: { person: Person; onClose: () => void }) {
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

export function PlanDialog({ person, plans, hasStripeSub = false, onClose }: { person: Person; plans: PlanList; hasStripeSub?: boolean; onClose: () => void }) {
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
        {hasStripeSub && (
          <p className="text-body-sm leading-body-sm text-caution-text">
            Heads up: this account has an active Stripe subscription. Changing their plan here updates CareerBot only; update or cancel their subscription in Stripe so webhooks don’t revert it.
          </p>
        )}
        <Text size="sm" muted>
          A paid plan asks them to pay before its AI starts.
        </Text>
      </div>
    </Dialog>
  );
}
