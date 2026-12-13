"use client";

import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { EmailKind, FunnelStep } from "../../../../convex/schema";
import { dollars } from "../../../../convex/prices";
import { Button } from "@/components/Button";
import { Funnel } from "@/components/Chart";
import { DateField } from "@/components/DateField";
import { Dialog } from "@/components/Dialog";
import { Field, Input, Textarea } from "@/components/Field";
import { NumberField } from "@/components/NumberField";
import type { ScreenSize } from "@/components/Panes";
import { ProgressBar } from "@/components/Progress";
import { RadioGroup } from "@/components/RadioGroup";
import { Select } from "@/components/Select";
import { SegmentedControl } from "@/components/SegmentedControl";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { day } from "../../pursuits/dates";
import { usd } from "../Budgets";
import { GroupHead, Rows, SettingRow, SettingsPane } from "../ui";
import { failed, InviteDialog, type PlanList, planWords } from "./People";
import { usePlans, useReport } from "./reports";

// Sign-ups and Platform (Settings, operator sections). Sign-ups: who can join (invite only, a waitlist you let people in
// from, or open), the plan new people start on, the waitlist with Invite and, once sign-ups are open, Email the waitlist
// (the one email it sends, once each), and the funnel from signing up to a first pursuit (adminPeople.funnel), of those
// who signed up in the last 30 days or everyone. Platform: CareerBot's OpenRouter key and the most it spends a month
// across everyone, the address emails come from with a test send, notices of a Terms or price change, the emails sent,
// and Stripe. Keys are checked with their service before they're kept, and only their last 4 characters show.

export type PlatformSettings = FunctionReturnType<typeof api.platform.settings>;
export type SignupFunnel = FunctionReturnType<typeof api.adminPeople.funnel>;

export function SignupsPane({ size, settings, plans }: { size: ScreenSize; settings: PlatformSettings | undefined; plans: PlanList | undefined }) {
  const setSignups = useMutation(api.platform.setSignups);
  const setDefault = useMutation(api.plans.setDefault);
  const { results: waitlist, status, loadMore } = usePaginatedQuery(api.platform.waitlist, {}, { initialNumItems: 50 });
  const [inviting, setInviting] = useState<string | null>(null);
  const onOffer = (plans ?? []).filter((p) => !p.archived);
  return (
    <SettingsPane title="Sign-ups" size={size}>
      {settings && (
        <section aria-label="Who can join" className="flex flex-col">
          <GroupHead label="Who can join" />
          <RadioGroup
            label="Who can join"
            hideLabel
            divided
            value={settings.signups}
            onChange={(signups) => void setSignups({ signups }).then(() => toast({ message: "Sign-ups saved" }), (e: unknown) => failed(e, "Couldn’t save it."))}
            options={[
              { value: "invite", label: "Invite only", description: "Only people you invite can sign in. Anyone else is told CareerBot is invite only, and can join the waitlist." },
              { value: "waitlist", label: "Waitlist, let in by hand", description: "Anyone who signs in is offered the waitlist; you let people in from People → Waitlist." },
              {
                value: "open",
                label: "Open",
                description: settings.openSignupPlanName
                  ? `Anyone can sign up with Google or GitHub and starts on ${settings.openSignupPlanName}. Paid plans require payment before AI runs.`
                  : "Anyone can sign up with Google or GitHub. Make a public plan in Plans first so sign-ups don’t fall back to Beta.",
              },
            ]}
          />
        </section>
      )}
      <section aria-label="New people" className="flex flex-col">
        <GroupHead label="New people" />
        <Rows>
          <SettingRow
            title="Default plan for invites"
            line={
              settings?.openSignupPlanName
                ? `Invites start here unless another plan is chosen. Open sign-ups start on ${settings.openSignupPlanName}.`
                : "Invites start here unless another plan is chosen."
            }
            control={
              onOffer.length ? (
                <Select
                  label="Plan they start on"
                  value={settings?.defaultPlanId ?? undefined}
                  onChange={(id) => void setDefault({ id: id as Id<"plans"> }).then(() => toast({ message: "New people’s plan saved" }), (e: unknown) => failed(e, "Couldn’t save it."))}
                  options={onOffer.map((p) => ({ value: p._id, label: `${p.name} · ${planWords(p)}` }))}
                  className="w-full @lg:w-72"
                />
              ) : (
                <Text size="sm" muted>
                  CareerBot’s built-in beta plan, until you make one in Plans.
                </Text>
              )
            }
          />
          {settings && (!settings.publicPlanCount || settings.unsyncedPublic.length > 0) && (
            <SettingRow
              title="Open sign-up check"
              line={
                !settings.publicPlanCount
                  ? "No public plan is on offer yet. Create or unarchive a public plan in Plans before opening sign-ups."
                  : `Paid public plans not synced to Stripe yet: ${settings.unsyncedPublic.join(", ")}. Sync them in Plans before opening sign-ups.`
              }
            />
          )}
        </Rows>
      </section>
      <section aria-label="Waitlist" className="flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GroupHead label="Waitlist" count={status === "Exhausted" ? waitlist.length : undefined} line={status === "Exhausted" && !waitlist.length ? "No one is waiting." : undefined} />
          <Link href="/settings?section=people&tab=waitlist" className="text-body-sm font-medium text-text hover:underline">
            Manage waitlist in People →
          </Link>
        </div>
        {settings?.signups === "open" && <OpeningEmail canSend={settings.email.canSend} />}
        {!!waitlist.length && (
          <ul className="flex flex-col border-b">
            {waitlist.map((w) => (
              <li key={w.id} className="flex items-center gap-4 border-t py-2.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body-sm leading-body-sm font-medium text-text">{w.email}</span>
                  <span className="truncate text-body-sm leading-body-sm text-muted">
                    {w.source === "sign-in" ? "Tried to sign in" : "From careerbot.dev"} · {day(w.at)}
                  </span>
                </div>
                <Button size="sm" detail={`Invites ${w.email} on a plan you choose.`} note="Free" onClick={() => setInviting(w.email)}>
                  Invite
                </Button>
              </li>
            ))}
          </ul>
        )}
        {status !== "Exhausted" && (
          <Button variant="ghost" size="sm" loading={status !== "CanLoadMore"} loadingLabel="Loading" onClick={() => loadMore(50)}>
            Show more
          </Button>
        )}
      </section>
      <FunnelSection size={size} />
      {inviting && <InviteDialog plans={onOffer} email={inviting} onClose={() => setInviting(null)} />}
    </SettingsPane>
  );
}

// Each step of the funnel: its label, and what reaching it means.
const STEPS: Record<FunnelStep, { label: string; means: string }> = {
  signedUp: { label: "Signed up", means: "Signed in for the first time, which made their workspace." },
  planChosen: { label: "Chose a plan", means: "Chose a plan to pay for, from Pricing, Getting started or Account." },
  checkoutStarted: { label: "Checkout", means: "Stripe’s checkout opened for their plan." },
  paid: { label: "Paid", means: "Their plan is paid, or its free trial started." },
  firstStory: { label: "First story", means: "Wrote a first story with words in it." },
  firstFact: { label: "First fact", means: "Approved a first fact from their stories." },
  firstResume: { label: "First resume", means: "Got a first resume written." },
  firstPursuit: { label: "First pursuit", means: "Started a first pursuit, of a role or at a company." },
};
const RANGES = [
  { value: "recent", label: "Last 30 days", detail: "People who signed up in the last 30 days, and how far each got." },
  { value: "all", label: "Everyone", detail: "Everyone who signed up since sign-ups were measured." },
] as const;

// How far people get from signing up to their first pursuit: how many reached each step, and what share of the step
// before. Each person's steps are counted once, when first reached.
function FunnelSection({ size }: { size: ScreenSize }) {
  const { value: funnel, control } = useReport(useAction(api.adminPeople.funnel), "sign-ups");
  const [range, setRange] = useState<"recent" | "all">("recent");
  if (!funnel) return control;
  const first = funnel.steps[0]?.[range] ?? 0;
  return (
    <section aria-label="From sign-up to first pursuit" className="flex flex-col gap-3">
      <GroupHead
        label="From sign-up to first pursuit"
        line={funnel.since === null ? "Sign-ups show here as people join." : `Each step counted once per person, since ${day(funnel.since)}.`}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl label="Who’s counted" hideLabel value={range} onChange={setRange} options={RANGES} />
        {control}
      </div>
      {first > 0 ? (
        <Funnel
          label="From sign-up to first pursuit"
          labelWidth={size === "small" ? 96 : 120}
          steps={funnel.steps.map((s) => ({
            key: s.step,
            label: STEPS[s.step].label,
            value: s[range],
            explain: { title: STEPS[s.step].label, detail: `${s[range]} of ${first} ${first === 1 ? "person" : "people"}.`, note: STEPS[s.step].means },
          }))}
        />
      ) : (
        <Text size="sm" muted>
          No one signed up {range === "recent" ? "in the last 30 days" : "yet"}.
        </Text>
      )}
    </section>
  );
}

export function PlatformPane({ size, settings }: { size: ScreenSize; settings: PlatformSettings | undefined }) {
  const setLimit = useMutation(api.platform.setAiLimit);
  const setEmail = useMutation(api.platform.setEmail);
  const setAutomaticTax = useMutation(api.platform.setStripeAutomaticTax);
  const sendTest = useAction(api.platform.sendTest);
  const [keyOpen, setKeyOpen] = useState(false);
  const [stripeOpen, setStripeOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [from, setFrom] = useState<{ fromAddress: string; fromName: string; replyTo: string } | null>(null);
  if (!settings) return <SettingsPane title="Platform" size={size}>{null}</SettingsPane>;
  const email = from ?? { fromAddress: settings.email.fromAddress, fromName: settings.email.fromName, replyTo: settings.email.replyTo ?? "" };
  const saveEmail = () =>
    void setEmail({ fromAddress: email.fromAddress, fromName: email.fromName, replyTo: email.replyTo || null }).then(
      () => {
        setFrom(null);
        toast({ message: "Email sender saved" });
      },
      (e: unknown) => failed(e, "Couldn’t save it."),
    );
  const test = async () => {
    setTesting(true);
    const r = await sendTest({});
    setTesting(false);
    toast(r.ok ? { message: `Test sent to ${r.to}` } : { message: r.message, icon: "failed" });
  };
  return (
    <SettingsPane title="Platform" size={size}>
      <section aria-label="CareerBot’s AI" className="flex flex-col">
        <GroupHead label="CareerBot’s AI" />
        <Rows>
          <SettingRow
            title="OpenRouter key"
            line={settings.ai?.from === "environment" ? "From the deployment’s settings for now. Add it here to manage it from Settings." : "Pays for the AI plans include. Kept encrypted; only the last 4 show."}
            control={
              <>
                {settings.ai?.last4 && <span className="font-mono text-body-sm text-text">sk-or-…{settings.ai.last4}</span>}
                <Button size="sm" detail="Checks the key with OpenRouter, then keeps it encrypted." note="Free" onClick={() => setKeyOpen(true)}>
                  {settings.ai?.last4 ? "Replace" : "Add key"}
                </Button>
              </>
            }
          />
          {settings.ai && (
            <SettingRow
              title="Most it spends a month"
              line="Across everyone. AI work pauses for everyone on CareerBot’s key at this, and picks up when it’s raised or next month."
              control={
                <NumberField
                  label="Most it spends a month"
                  hideLabel
                  currency
                  min={1}
                  value={settings.ai.limitUsd}
                  onChange={(n) => n && settings.ai?.from === "settings" && void setLimit({ limitUsd: n }).catch((e: unknown) => failed(e, "Couldn’t save it."))}
                  disabled={settings.ai.from !== "settings"}
                  className="w-28"
                />
              }
            >
              <ProgressBar label="Spent this month" value={settings.spentUsd} max={settings.ai.limitUsd} status={settings.spentUsd >= settings.ai.limitUsd ? "stopped" : "running"} valueText={`${usd(settings.spentUsd)} spent this month`} />
            </SettingRow>
          )}
        </Rows>
      </section>

      <section aria-label="Email" className="flex flex-col">
        <GroupHead label="Email" />
        <Rows>
          <SettingRow title="Sent from" line="Invites and notices. Any address at careerbot.dev.">
            <div className="flex flex-col gap-2 @lg:flex-row">
              <Field label="Name" hideLabel className="@lg:w-44">
                {(p) => <Input {...p} value={email.fromName} onChange={(e) => setFrom({ ...email, fromName: e.target.value })} />}
              </Field>
              <Field label="Address" hideLabel className="min-w-0 flex-1">
                {(p) => <Input {...p} type="email" value={email.fromAddress} onChange={(e) => setFrom({ ...email, fromAddress: e.target.value })} />}
              </Field>
            </div>
          </SettingRow>
          <SettingRow title="Replies go to" line="Where someone’s reply to an invite lands. Empty: the sending address.">
            <Field label="Replies go to" hideLabel>
              {(p) => <Input {...p} type="email" placeholder="you@example.com" value={email.replyTo} onChange={(e) => setFrom({ ...email, replyTo: e.target.value })} />}
            </Field>
            {from && (
              <div className="flex">
                <Button size="sm" variant="primary" detail="Saves who emails come from." note="Free" onClick={saveEmail}>
                  Save
                </Button>
              </div>
            )}
          </SettingRow>
          <SettingRow
            title={settings.email.canSend ? (settings.lastEmail ? (settings.lastEmail.status === "sent" ? `Sending works · last sent ${day(settings.lastEmail.at)}` : "The last email didn’t go out") : "Sending is set up") : "Email isn’t set up on this deployment"}
            line={settings.lastEmail?.status === "failed" ? (settings.lastEmail.error ?? undefined) : undefined}
            control={
              <Button size="sm" loading={testing} loadingLabel="Sending" reason={settings.email.canSend ? undefined : "Email isn’t set up on this deployment."} detail="Sends a test email to your address." note="Free" onClick={() => void test()}>
                Send me a test
              </Button>
            }
          />
        </Rows>
      </section>

      <NoticesSection />
      <SentSection />

      <section aria-label="Payments" className="flex flex-col">
        <GroupHead label="Payments" />
        <Rows>
          <SettingRow
            title="Stripe"
            line="CareerBot makes each paid plan’s product and price in Stripe, and listens for payments itself."
            control={
              <>
                {settings.stripe && <StatusTag tone={settings.stripe.live ? "good" : "caution"}>{settings.stripe.live ? "Live" : "Test mode"}</StatusTag>}
                {settings.stripe && <span className="font-mono text-body-sm text-text">…{settings.stripe.last4}</span>}
                <Button size="sm" detail="Checks the key with Stripe, then has CareerBot set up its payment updates there." note="Free" onClick={() => setStripeOpen(true)}>
                  {settings.stripe ? "Replace" : "Connect Stripe"}
                </Button>
              </>
            }
          />
          {settings.stripe && (
            <>
              <SettingRow
                title={settings.stripe.listening ? "Payment updates arriving" : "Payment updates aren’t set up"}
                line={`Account: ${settings.stripe.accountName ?? "Stripe"} (${settings.stripe.accountId})`}
              />
              <SettingRow
                title="Automatic tax"
                line="Turns on Stripe Tax in Checkout for plans and top-ups. Enable Stripe Tax in your Stripe Dashboard first."
                control={
                  <SegmentedControl
                    label="Automatic tax"
                    hideLabel
                    value={settings.stripe.automaticTax ? "on" : "off"}
                    onChange={(v) =>
                      void setAutomaticTax({ enabled: v === "on" }).then(
                        () => toast({ message: v === "on" ? "Stripe automatic tax turned on" : "Stripe automatic tax turned off" }),
                        (e: unknown) => failed(e, "Couldn’t update automatic tax."),
                      )
                    }
                    options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]}
                  />
                }
              />
            </>
          )}
        </Rows>
      </section>
      {keyOpen && <KeyDialog limitUsd={settings.ai?.limitUsd ?? null} onClose={() => setKeyOpen(false)} />}
      {stripeOpen && <StripeDialog onClose={() => setStripeOpen(false)} />}
    </SettingsPane>
  );
}

// Email the waitlist (Sign-ups), offered once sign-ups are open: how many it would reach, asked first, then sent in the
// background, once each.
function OpeningEmail({ canSend }: { canSend: boolean }) {
  const { value: opening, control, refresh } = useReport(useAction(api.waitlist.opening), "who still needs the opening email");
  const send = useAction(api.waitlist.emailOpening);
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  if (!opening) return control;
  const line = [
    opening.waiting ? `${people(opening.waiting)} still to email.` : null,
    opening.lastEmailedAt ? `Emailed ${people(opening.emailed)}, last ${day(opening.lastEmailedAt)}.` : null,
    opening.sending ? `${people(opening.sending)} being sent.` : null,
    opening.failed ? `${opening.failed} didn’t go out; Emails sent, in Platform, says why.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const submit = async () => {
    setSending(true);
    await send({ through: opening.through }).then(
      (r) => {
        toast({ message: `Emailing ${people(r.waiting)} on the waitlist` });
        refresh();
      },
      (e: unknown) => failed(e, "Couldn’t email the waitlist."),
    );
    setSending(false);
    setAsking(false);
  };
  return (
    <div className="flex flex-col gap-3 pb-4 @lg:flex-row @lg:items-center @lg:gap-6">
      <Text size="sm" muted className="min-w-0 flex-1">
        {line || "No one left to email."}
      </Text>
      {control}
      {!!opening.waiting && (
        <Button
          size="sm"
          variant="primary"
          reason={canSend ? undefined : "Email isn’t set up on this deployment."}
          detail="Tells everyone on the waitlist that CareerBot is open, once each, with a link to be taken off the list. Anyone already invited or with an account is left out."
          note="Free"
          onClick={() => setAsking(true)}
        >
          Email the waitlist
        </Button>
      )}
      {asking && (
        <Dialog
          open
          onOpenChange={(o) => !o && setAsking(false)}
          title="Email the waitlist"
          footer={
            <>
              <Button onClick={() => setAsking(false)}>Cancel</Button>
              <Button variant="primary" loading={sending} loadingLabel="Sending" detail="Sends the email that CareerBot is open, once to each." note="Free" onClick={() => void submit()}>
                Email {people(opening.waiting)}
              </Button>
            </>
          }
        >
          <Text size="md" muted>
            Up to {people(opening.waiting)} on the waitlist get the email that CareerBot is open. Anyone who’s since signed up, been invited or left the list is skipped. It can’t be taken back.
          </Text>
        </Dialog>
      )}
    </div>
  );
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
const shortDay = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

// Notices of a change to the Terms or to a plan's price, as the Terms promise them, and the ones sent.
function NoticesSection() {
  const notices = useQuery(api.notices.list, {});
  const [open, setOpen] = useState<"terms" | "price" | null>(null);
  if (!notices) return null;
  const reason = notices.canSend ? undefined : "Email isn’t set up on this deployment.";
  return (
    <section aria-label="Notices" className="flex flex-col">
      <GroupHead label="Notices" />
      <Rows>
        <SettingRow
          title="Terms change"
          line="Emails every account at least 14 days before new Terms apply."
          control={
            <Button size="sm" reason={reason} detail="Asks for the day the new Terms apply and what changes, then emails every account once." note="Free" onClick={() => setOpen("terms")}>
              Send a notice
            </Button>
          }
        />
        <SettingRow
          title="Price change"
          line="Emails everyone paying for a plan. The new price applies from each one’s first renewal at least 30 days later."
          control={
            <Button size="sm" reason={reason} detail="Asks for the plan, its new price and the earliest day it applies, then emails everyone paying for it once." note="Free" onClick={() => setOpen("price")}>
              Send a notice
            </Button>
          }
        />
        {notices.notices.map((n) => (
          <SettingRow
            key={n.id}
            title={n.kind === "terms" ? `Terms change from ${shortDay(n.effectiveAt)}` : `${n.planName}: ${dollars(n.fromCents ?? 0)} to ${dollars(n.cents ?? 0)} a ${n.interval}, from renewals on or after ${shortDay(n.effectiveAt)}`}
            line={`Sent ${day(n.at)} to ${people(n.sent)}${n.done ? "" : " so far"}.`}
          />
        ))}
      </Rows>
      {open === "terms" && <TermsDialog accounts={notices.accounts} onClose={() => setOpen(null)} />}
      {open === "price" && <PriceDialog onClose={() => setOpen(null)} />}
    </section>
  );
}

function TermsDialog({ accounts, onClose }: { accounts: number; onClose: () => void }) {
  const send = useMutation(api.notices.sendTerms);
  const [effective, setEffective] = useState<string | null>(null);
  const [changes, setChanges] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async () => {
    setSending(true);
    await send({ effectiveDay: effective ?? "", changes: changes.split("\n") }).then(
      (r) => {
        toast({ message: `Emailing the Terms change to ${r.reach} ${r.reach === 1 ? "account" : "accounts"}` });
        onClose();
      },
      (e: unknown) => failed(e, "Couldn’t send the notice."),
    );
    setSending(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Terms change"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={sending} loadingLabel="Sending" detail="Emails every account once. It can’t be taken back." note="Free" onClick={() => void submit()}>
            Email {accounts} {accounts === 1 ? "account" : "accounts"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <DateField label="New Terms apply" hint="At least 14 days from today." value={effective} onChange={setEffective} />
        <Field label="What changes" hint="One change a line, in plain words.">
          {(p) => <Textarea {...p} rows={4} value={changes} onChange={(e) => setChanges(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

function PriceDialog({ onClose }: { onClose: () => void }) {
  const plans = usePlans(true, false);
  const send = useMutation(api.notices.sendPrice);
  const paid = (plans ?? []).filter((p) => p.price);
  const [planId, setPlanId] = useState<Id<"plans"> | undefined>(undefined);
  const chosen = paid.find((p) => p._id === planId);
  const audience = useQuery(api.notices.list, planId ? { planId } : "skip");
  const [price, setPrice] = useState<number | null>(null);
  const [effective, setEffective] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const payers = audience?.payers ?? 0;
  const submit = async () => {
    if (!planId) return toast({ message: "Choose a paid plan.", icon: "failed" });
    setSending(true);
    await send({ planId, cents: Math.round((price ?? 0) * 100), effectiveDay: effective ?? "" }).then(
      (r) => {
        toast({ message: `Emailing the price change to ${people(r.reach)}` });
        onClose();
      },
      (e: unknown) => failed(e, "Couldn’t send the notice."),
    );
    setSending(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Price change"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={sending} loadingLabel="Sending" detail="Emails everyone paying for this plan once. It can’t be taken back." note="Free" onClick={() => void submit()}>
            {planId ? `Email ${people(payers)}` : "Send"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Select label="Plan" value={planId} onChange={(id) => setPlanId(id as Id<"plans">)} options={paid.map((p) => ({ value: p._id, label: `${p.name} · ${dollars(p.price!.cents)} a ${p.price!.interval}` }))} />
        <NumberField label={chosen?.price ? `New price a ${chosen.price.interval}` : "New price"} currency min={1} value={price} onChange={setPrice} className="w-32" />
        <DateField label="Earliest day it applies" hint="At least 30 days from today. Each person’s new price starts at their first renewal on or after it." value={effective} onChange={setEffective} />
      </div>
    </Dialog>
  );
}

// What each email CareerBot sends is for, as the list of emails sent names it.
export const EMAIL_KIND_WORDS: Record<EmailKind, string> = {
  invite: "Invite",
  test: "Test",
  waitlist: "CareerBot is open (waitlist)",
  terms: "Terms change",
  price: "Price change",
  welcome: "Welcome",
  allowance: "AI allowance used up",
  payment: "Payment didn’t go through",
  paymentRecovered: "Payment went through",
  planChanged: "Plan changed",
  planCancelled: "Plan cancelled",
  deleted: "Account deleted",
};

// The emails CareerBot sent lately, newest first: filterable by address/subject and delivery status.
function SentSection() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "sent" | "failed">("all");
  const sent = useQuery(api.email.recent, { ...(search.trim() ? { search: search.trim() } : {}), status });
  if (!sent) return null;
  return (
    <section aria-label="Emails sent" className="flex flex-col gap-2">
      <GroupHead label="Emails sent" line={sent.length ? undefined : "No matching emails."} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-44 flex-1">
          <Input aria-label="Search emails sent" placeholder="Filter by recipient, subject or error…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select
          label="Email status"
          value={status}
          onChange={(v) => setStatus(v as "all" | "sent" | "failed")}
          options={[
            { value: "all", label: "All statuses" },
            { value: "sent", label: "Sent" },
            { value: "failed", label: "Failed" },
          ]}
        />
      </div>
      {!!sent.length && (
        <ul className="flex flex-col border-b">
          {sent.map((e) => (
            <li key={e.id} className="flex flex-col gap-x-4 border-t py-2 text-body-sm leading-body-sm @lg:flex-row @lg:items-start">
              <span className="shrink-0 text-muted tabular-nums @lg:w-16">{day(e.at)}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-text">{EMAIL_KIND_WORDS[e.kind]}</span>
                <span className="truncate text-muted">{e.to}</span>
              </span>
              <span className="text-muted @lg:w-40 @lg:shrink-0 @lg:text-right">{e.status === "sent" ? "Sent" : `Didn’t go out: ${e.error ?? "no reason given"}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function KeyDialog({ limitUsd, onClose }: { limitUsd: number | null; onClose: () => void }) {
  const save = useAction(api.platform.setAiKey);
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState<number | null>(limitUsd ?? 200);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    const r = await save({ key, limitUsd: limit ?? 0 });
    setSaving(false);
    if (!r.ok) return setError(r.message);
    toast({ message: "CareerBot’s OpenRouter key saved" });
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="CareerBot’s OpenRouter key"
      footer={
        <Button variant="primary" loading={saving} loadingLabel="Checking" detail="Checks the key with OpenRouter, then keeps it encrypted." note="Free" onClick={() => void submit()}>
          Save key
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Key" error={error}>
          {(p) => <Input {...p} type="password" autoComplete="off" spellCheck={false} placeholder="sk-or-…" value={key} onChange={(e) => setKey(e.target.value)} />}
        </Field>
        <NumberField label="Most it spends a month" hint="Set the key’s own limit at OpenRouter to this or a little more, as a second cap." currency min={1} value={limit} onChange={setLimit} className="w-32" />
      </div>
    </Dialog>
  );
}

function StripeDialog({ onClose }: { onClose: () => void }) {
  const connect = useAction(api.stripe.connect);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    const r = await connect({ key });
    setSaving(false);
    if (!r.ok) return setError(r.message);
    toast({ message: "Stripe connected" });
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Connect Stripe"
      footer={
        <Button variant="primary" loading={saving} loadingLabel="Connecting" detail="Checks the key with Stripe, sets up payment updates, and puts paid plans in Stripe." note="Free" onClick={() => void submit()}>
          Connect
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="md" muted>
          Paste the secret key from Stripe’s Developers page. A test key (sk_test_…) connects test mode; a live key takes real payments.
        </Text>
        <Field label="Secret key" error={error}>
          {(p) => <Input {...p} type="password" autoComplete="off" spellCheck={false} placeholder="sk_live_… or sk_test_…" value={key} onChange={(e) => setKey(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}
