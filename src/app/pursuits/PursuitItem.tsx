"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useWindowKey } from "@/components/useWindowKey";
import { api } from "../../../convex/_generated/api";
import { CLOSED_REASONS, type ClosedReason, DONE, PURSUIT_STATUSES, type PursuitStatus, REASON_LABELS, remindersOf, STATUS_LABELS, takesApply } from "../../../convex/pursuitSteps";
import { Button, type ButtonSize, buttonLook } from "@/components/Button";
import { CostAction } from "@/components/CostEstimate";
import { Icons } from "@/components/icons";
import { Menu, type MenuEntry } from "@/components/Menu";
import { Select } from "@/components/Select";
import { StatusTag } from "@/components/StatusTag";
import { TabPanel, Tabs } from "@/components/Tabs";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../costs";
import { useNow } from "../clock";
import { useBar } from "../shell/ShellContext";
import { AnswersTab } from "./Answers";
import { day } from "./dates";
import { MARK_SENT, SendActions, useFollowUp } from "./FollowUp";
import { LetterTab } from "./Letter";
import { Notes, PursuitOverview, showsFollowUp } from "./Overview";
import { PeopleTab } from "./People";
import { PostingDialog } from "./PostingDialog";
import { ResumeTab } from "./Resume";
import { RoleDecision } from "./RoleDecision";
import { Head, RoleBody, Section, useRoleEntries } from "./RoleItem";
import { type ItemNav, ItemTop, onItemKey, useThird } from "./third";
import { ASK_BESIDE, DONT_WORK_HERE, FROM_RECORD, placeAndPay, type Pursuit, RESUME_BESIDE, type Role, WORK_HERE } from "./words";

// A started pursuit: an Internal move tag when it's at the company they work at now (their own answer in ⋯, else told
// from their record), its status (Closed with why), when it was sent or the step to take (Apply, prepare for the
// interview), Ask and People, and the tailored resume beside it. Tabs: Overview (next step, the follow-up, the
// interview day, timeline), Role (the role as it showed before it was started), Resume, Letter, Answers, People, Notes;
// ?tab= opens it at one (Getting started's links). A role pursued for a direction it wasn't matched to says so on
// Overview, with Score it for … and the offer to add its title to the direction's titles. A pursuit with no open role
// (role null) has Overview, Role (the company, direction and choice of posting to attach), People
// and Notes, and no resume, letter or Ask beside it.

const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });
type Choice = Exclude<PursuitStatus, "closed"> | `closed:${ClosedReason}`;
const TABS = ["overview", "role", "resume", "letter", "answers", "people", "notes"] as const;
type Tab = (typeof TABS)[number];

// Its status as one choice: the open statuses, then Closed with each reason. A change can be undone.
function StatusSelect({ p }: { p: Pursuit }) {
  const setStatus = useMutation(api.pursuits.setStatus);
  const value: Choice = p.status === "closed" ? `closed:${p.closedReason ?? "rejected"}` : p.status;
  const choose = (c: Choice) => {
    const [status, reason] = c.split(":") as [PursuitStatus, ClosedReason | undefined];
    const before = { status: p.status, reason: p.closedReason ?? undefined };
    void setStatus({ id: p.id, status, reason }).then(
      () => toast({ message: `${p.company}: ${status === "closed" ? `Closed · ${REASON_LABELS[reason!]}` : STATUS_LABELS[status]}`, icon: "done", action: { label: "Undo", key: "U", run: () => void setStatus({ id: p.id, ...before }) } }),
      (e: unknown) => failed(e, "Couldn’t save that."),
    );
  };
  return (
    <Select
      label="Status"
      value={value}
      onChange={choose}
      className="min-w-0 md:min-w-0"
      options={[
        ...PURSUIT_STATUSES.filter((s): s is Exclude<PursuitStatus, "closed"> => s !== "closed").map((s) => ({ value: s as Choice, label: STATUS_LABELS[s] })),
        "separator",
        ...CLOSED_REASONS.map((r) => ({ value: `closed:${r}` as Choice, label: `Closed · ${REASON_LABELS[r]}` })),
      ]}
    />
  );
}

// The step the header offers: Apply while it's being prepared or contacted and not yet applied (unless its path is
// Outreach alone: Find contacts then), preparing for the interview while interviewing. null: the dates it was
// contacted and applied, or how far a closed one got, in words instead.
function Step({ p, role, size, primary, onPrepare, onPeople }: { p: Pursuit; role: Role | null; size: ButtonSize; primary: boolean; onPrepare: (() => void) | null; onPeople: () => void }) {
  if (p.status === "preparing" && p.path === "outreach")
    return (
      <Button variant={primary ? "primary" : "secondary"} size={size} className={size === "lg" ? "flex-1" : ""} icon="people" detail={`Shows people at ${p.company} to write to.`} note="Finding is free · an email is 1 credit" onClick={onPeople}>
        Find contacts
      </Button>
    );
  const href = role?.applyUrl ?? role?.url;
  if (href && !p.closed && (p.status === "preparing" || (p.status === "contacted" && takesApply(p.path))) && p.appliedAt === null) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={buttonLook(primary ? "primary" : "secondary", size === "lg" ? "flex-1" : "", size)}>
        <Icons.openElsewhere aria-hidden />
        Apply
      </a>
    );
  }
  if (p.status === "interviewing" && onPrepare)
    return (
      <Button variant={primary ? "primary" : "secondary"} size={size} className={size === "lg" ? "flex-1" : ""} icon="ask" detail="Opens Ask about this role, to prepare for the interview with your record and the posting." note="Free to open" onClick={onPrepare}>
        {size === "lg" ? "Prepare" : "Prepare for the interview"}
      </Button>
    );
  return null;
}

const stepWords = (p: Pursuit) =>
  p.status === "closed"
    ? p.reached
      ? `Got as far as ${STATUS_LABELS[p.reached]}`
      : null
    : [p.contactedAt !== null && `Contacted ${day(p.contactedAt)}`, p.appliedAt !== null ? `Applied ${day(p.appliedAt)}` : p.sent && `Sent ${day(p.sent.at)}`].filter(Boolean).join(" · ") || null;

export function PursuitItem({ p, role, nav, small }: { p: Pursuit; role: Role | null; nav: ItemNav | null; small: boolean }) {
  const { third, open: openThird } = useThird();
  // Ask and the tailored resume open beside a pursuit of a role.
  const open = role ? openThird : null;
  const asked = useSearchParams().get("tab");
  const [linking, setLinking] = useState(false);
  const tabNames: readonly Tab[] = role ? TABS : TABS.filter((t) => t === "overview" || t === "role" || t === "people" || t === "notes");
  const [tab, setTab] = useState<Tab>(() => tabNames.find((t) => t === asked) ?? "overview");
  const now = useNow(true);
  const done = useMutation(api.pursuits.done);
  const setInternal = useMutation(api.pursuits.setInternal);
  const people = useQuery(api.people.list, { pursuitId: p.id });
  const notes = useQuery(api.notes.list, { subject: { kind: "pursuit", id: p.id } });
  const f = useFollowUp(p.id);
  const common = useRoleEntries(role, p.direction?.id ?? null, p.id);
  const fit = role?.fit.find((f) => f.directionId === p.direction?.id);
  const decision = fit?.decision ?? role?.unscored.find((d) => d.directionId === p.direction?.id)?.decision;
  const due = remindersOf(p, now, p.rules)[0];
  const following = showsFollowUp(due, f);
  const toggle = (kind: "ask" | "resume") => open?.(third?.kind === kind ? null : { kind });
  const prepare = open ? () => open({ kind: "ask" }) : null;

  // Whether they work at its company now: their own answer, which Undo puts back as it was.
  const answer = (internal: boolean | null, message: string) =>
    void setInternal({ id: p.id, internal }).then(
      () => toast({ message: `${p.company}: ${message}`, icon: "done", action: { label: "Undo", key: "U", run: () => void setInternal({ id: p.id, internal: p.internal.own }).catch((e: unknown) => failed(e, "Couldn’t undo that.")) } }),
      (e: unknown) => failed(e, "Couldn’t save that."),
    );

  const linkRole = {
    label: role ? "Change linked role" : "Attach a role",
    icon: "link" as const,
    detail: `Choose a saved role at ${p.company} or paste a posting for interview prep. Your notes and sent materials stay.`,
    note: "Free · review before linking",
    onSelect: () => setLinking(true),
  };
  const menu: MenuEntry[] = [
    ...(open ? [{ label: "Ask about this role", icon: "ask" as const, keys: "/", ...ASK_BESIDE, onSelect: () => open({ kind: "ask" }) }] : []),
    { label: "People", icon: "people", detail: `Shows people at ${p.company} you could reach out to.`, note: "Free", onSelect: () => setTab("people") },
    linkRole,
    ...(open ? [{ label: "Tailored resume", icon: "thirdPane" as const, ...RESUME_BESIDE, onSelect: () => open({ kind: "resume" }) }] : []),
    ...(due && !due.step ? ["separator" as const, { label: DONE[due.rule].label, icon: "done" as const, hint: "Free", detail: "Marks it done on the timeline.", note: "Free", onSelect: () => void done({ id: p.id, rule: due.rule }).catch((e: unknown) => failed(e, "Couldn’t save that.")) }] : []),
    ...(small && following && f.data?.draft ? [{ label: "Mark as sent", icon: "done" as const, hint: "Free", ...MARK_SENT, onSelect: f.markSent }] : []),
    "separator",
    p.internal.on
      ? { label: "I don’t work here", icon: "roles" as const, hint: "Free", ...DONT_WORK_HERE, onSelect: () => answer(false, "Not an internal move") }
      : { label: "I work here now", icon: "roles" as const, hint: "Free", ...WORK_HERE, onSelect: () => answer(true, "Internal move") },
    ...(p.internal.own !== null ? [{ label: "Tell from my record", icon: "record" as const, hint: "Free", ...FROM_RECORD, onSelect: () => answer(null, "Told from your record") }] : []),
    ...(common.length ? ["separator" as const, ...common] : []),
  ];

  useWindowKey(onItemKey({ ...(open ? { "/": () => toggle("ask") } : {}), ...(role?.url ? { o: () => window.open(role.url, "_blank", "noreferrer") } : {}) }));

  // On a phone the bar holds ⋯, the resume (as its icon) and the pane's one main action. While a follow-up is due Copy
  // and open Mail takes the room, with Mark as sent and the resume in ⋯, so the bar never runs past the screen.
  const main = following ? <SendActions f={f} size="lg" small primaryOnly /> : <Step p={p} role={role} size="lg" primary onPrepare={prepare} onPeople={() => setTab("people")} />;
  useBar(
    small
      ? {
          kind: "actions",
          actions: (
            <>
              <Menu label={`More for ${p.title}`} title={p.title} items={menu} trigger={<Button size="lg" iconOnly icon="more" aria-label="More" />} />
              {open && !following && (
                <Button size="lg" iconOnly icon="resumes" aria-label="Tailored resume" {...RESUME_BESIDE} onClick={() => open({ kind: "resume" })} />
              )}
              {main}
            </>
          ),
        }
      : null,
  );

  const words = stepWords(p);
  const tabs = [
    { value: "overview", label: "Overview" },
    { value: "role", label: "Role" },
    { value: "resume", label: "Resume" },
    { value: "letter", label: "Letter" },
    { value: "answers", label: "Answers", count: p.answers.length || undefined },
    { value: "people", label: "People", count: people?.people.length || undefined },
    { value: "notes", label: "Notes", count: notes?.length || undefined },
  ].filter((t) => tabNames.includes(t.value as Tab));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-4">
      {nav && (
        <ItemTop
          nav={nav}
          small={small}
          menu={menu}
          title={p.title}
          actions={
            open && (
              <Button variant="ghost" iconOnly icon="thirdPane" aria-label="Tailored resume" aria-pressed={third?.kind === "resume"} className="aria-pressed:bg-border" {...RESUME_BESIDE} onClick={() => toggle("resume")} />
            )
          }
        />
      )}
      <Head score={p.score} level={p.level} title={p.title} tag={p.internal.on && <StatusTag tone="info">Internal move</StatusTag>} companyId={p.companyId} company={p.company} line={role ? placeAndPay(role) : "No open role"} closed={p.closed}>
        {decision && (fit?.stale || decision.conflicts.length > 0 || decision.preferences.length > 0 || decision.unknowns.length > 0) && (
          <RoleDecision level={fit?.level ?? null} decision={decision} stale={fit?.stale} />
        )}
        <div data-tour="pursuits.status" className="flex flex-wrap items-center gap-x-3 gap-y-2 md:pl-[54px]">
          <StatusSelect p={p} />
          {!small && <Step p={p} role={role} size="md" primary={!following} onPrepare={prepare} onPeople={() => setTab("people")} />}
          {words && <Text size="sm" muted>{words}</Text>}
          <span className="flex-1" />
          {open && !small && (
            <Button variant="ghost" iconOnly icon="ask" aria-label="Ask about this role" keys="/" aria-pressed={third?.kind === "ask"} className="aria-pressed:bg-border" {...ASK_BESIDE} onClick={() => toggle("ask")} />
          )}
          {!small && <Button variant="ghost" iconOnly icon="people" aria-label="People" aria-pressed={tab === "people"} className="aria-pressed:bg-border" detail={`Shows people at ${p.company} you could reach out to.`} note="Free" onClick={() => setTab("people")} />}
        </div>
      </Head>
      <Tabs tabs={tabs} value={tab} onValueChange={(v) => setTab(v as Tab)} label="Pursuit" inFlow className="sticky top-0 z-10 bg-surface px-4 md:px-6 lg:px-8">
        <TabPanel value="overview" className="px-4 py-6 md:px-6 lg:px-8">
          {role && <ChosenDirection p={p} role={role} small={small} />}
          <PursuitOverview p={p} f={f} due={due} onPeople={() => setTab("people")} />
        </TabPanel>
        <TabPanel value="role">
          <div className="flex flex-col gap-3 border-b px-4 py-4 md:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-2">
              <Text size="label" className="mr-auto">{p.savedPosting ? "Saved for interview prep" : role ? "Latest posting" : "No linked role"}</Text>
              <Button size={small ? "lg" : "md"} icon={linkRole.icon} detail={linkRole.detail} note={linkRole.note} onClick={linkRole.onSelect}>{linkRole.label}</Button>
            </div>
            {p.savedPosting ? <InterviewCopy saved={p.savedPosting} /> : role ? (
              <Text size="sm" muted>Choose this role again to save the current description for interview prep.</Text>
            ) : <OutreachRole p={p} />}
          </div>
          {role && p.savedPosting?.changed && (
            <Text size="label" className="px-4 pt-4 wrap-anywhere md:px-6 lg:px-8">Latest posting: {[role.title, role.location].filter(Boolean).join(" · ")}</Text>
          )}
          {role && <RoleBody role={role} showDescription={!p.savedPosting || p.savedPosting.changed} />}
        </TabPanel>
        {role && (
          <>
            <TabPanel value="resume" className="px-4 py-6 md:px-6 lg:px-8">
              <ResumeTab p={p} role={role} />
            </TabPanel>
            <TabPanel value="letter" className="px-4 py-6 md:px-6 lg:px-8">
              <LetterTab p={p} />
            </TabPanel>
            <TabPanel value="answers" className="px-4 py-6 md:px-6 lg:px-8">
              <AnswersTab p={p} />
            </TabPanel>
          </>
        )}
        <TabPanel value="people" className="px-4 py-6 md:px-6 lg:px-8">
          <PeopleTab pursuitId={p.id} company={p.company} due={due?.rule === "followUp" && (due.step || due.contact) ? due : undefined} canApply={!!role && p.appliedAt === null} />
        </TabPanel>
        <TabPanel value="notes" className="px-4 py-6 md:px-6 lg:px-8">
          <Notes subject={{ kind: "pursuit", id: p.id }} heading={false} />
        </TabPanel>
      </Tabs>
      {linking && <PostingDialog pursuit={p} small={small} close={() => setLinking(false)} />}
    </div>
  );
}

function InterviewCopy({ saved }: { saved: NonNullable<Pursuit["savedPosting"]> }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-2 wrap-anywhere">
      <Text size="sm">{[saved.title, saved.location, saved.manual && "Added by hand", `Saved ${day(saved.savedAt)}`].filter(Boolean).join(" · ")}</Text>
      {saved.changed && <Text size="sm" className="border-l-2 border-caution pl-3">The listing changed. Ask still uses your saved copy.</Text>}
      {!saved.description ? <Text size="sm" muted>No description saved. Interview prep won’t read a link.</Text> : (
        <>
          <Button detail="Read the exact posting saved for interview preparation." note="Free" variant="ghost" className="self-start" icon={expanded ? "expand" : "goIn"} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Saved description</Button>
          {expanded && <Text measure size="sm" className="whitespace-pre-wrap">{saved.description}</Text>}
        </>
      )}
      {saved.url && <Text size="sm" muted>{saved.url}</Text>}
    </div>
  );
}

// A pursuit with no open role, in place of the role: what the company does and the direction it's for.
function OutreachRole({ p }: { p: Pursuit }) {
  return (
    <div className="flex flex-col gap-6">
      <Section title={`About ${p.company}`}>
        {p.companySummary ? (
          <Text measure>{p.companySummary}</Text>
        ) : (
          <Text size="sm" muted>
            Its website hasn’t been read yet.
          </Text>
        )}
        <Link href={`/companies?company=${p.companyId}`} className="w-fit text-body-sm leading-body-sm underline decoration-border underline-offset-3 hover:decoration-text">
          Open in Companies
        </Link>
      </Section>
      {p.direction && (
        <Section title="Direction">
          <Text measure>
            <span className="font-medium">{p.direction.name}</span>
            {p.directionSummary && <> · {p.directionSummary}</>}
          </Text>
          <Link href={`/goals/directions?direction=${p.direction.id}`} className="w-fit text-body-sm leading-body-sm underline decoration-border underline-offset-3 hover:decoration-text">
            Open in Directions
          </Link>
        </Section>
      )}
      <Text size="sm" muted measure>
        No open role: this pursuit reaches out to {p.company} directly.
      </Text>
    </div>
  );
}

// A role pursued for a direction it wasn't matched to (it has no score for it): says so, and offers to score it for
// that direction (one judging call), and, when its title isn't one of the direction's titles yet, to add it there so
// roles like it are matched next time (Undo takes it off again).
function ChosenDirection({ p, role, small }: { p: Pursuit; role: Role; small: boolean }) {
  const scoreFor = useMutation(api.roles.score);
  const addTitle = useMutation(api.directions.addTitle);
  const removeTitle = useMutation(api.directions.removeTitle);
  const costs = useQuery(api.estimates.costs, {});
  const d = p.direction;
  if (!d || d.matched) return null;
  const cost = aboutUsd(costs?.scoreRole) ?? "Uses your AI budget";
  const score = () => void scoreFor({ postingId: role.id, directionId: d.id }).then(() => toast({ message: `Scoring it for ${d.name}`, icon: "running" }), (e: unknown) => failed(e, "Couldn’t start."));
  const teach = () =>
    void addTitle({ id: d.id, title: role.title }).then(
      (was) =>
        was &&
        toast({
          message: `Added to ${d.name}’s titles`,
          icon: "done",
          action: { label: "Undo", key: "U", run: () => void removeTitle({ id: d.id, title: role.title, created: was.created, changedAt: was.changedAt }).catch((e: unknown) => failed(e, "Couldn’t undo that.")) },
        }),
      (e: unknown) => failed(e, "Couldn’t save that."),
    );
  return (
    <div className="mb-6 flex flex-col gap-3 border-b pb-5">
      <Text size="sm" muted measure>
        <span className="font-medium text-text">For {d.name}</span> · Not matched to this direction; you chose it.
      </Text>
      <CostAction size="sm" amount={cost} budget="From your AI budget" detail={`Scores this role for ${d.name} against your record, with why and what it means for you.`} note={`${cost} · Scoring again replaces it`} onClick={score}>
        Score it for {d.name}
      </CostAction>
      {!d.titled && (
        <span className="flex min-w-0">
          <Button
            size="sm"
            icon="add"
            className="max-w-full"
            detail={
              d.criteriaApproved
                ? `Roles called “${role.title}” are matched to ${d.name} from the next check. Its titles stay approved; Rank again sorts the roles you already have.`
                : `Adds “${role.title}” to ${d.name}’s titles, which wait for your review in Goals; roles are matched on them once you approve.`
            }
            note="Free · Undo with U"
            onClick={teach}
          >
            {small ? "Add to its titles" : `Add “${role.title}” to ${d.name}’s titles`}
          </Button>
        </span>
      )}
    </div>
  );
}
