"use client";

import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { BuiltOnPeek, type BuiltOnSource } from "@/components/BuiltOn";
import { quotesOf } from "../../storyQuotes";
import { factsOn } from "../../../../convex/factsSwitch";
import { Button, type ButtonSize } from "@/components/Button";
import { StatusTag } from "@/components/StatusTag";
import { CostEstimate } from "@/components/CostEstimate";
import { Dialog } from "@/components/Dialog";
import type { MenuEntry } from "@/components/Menu";
import { Menu } from "@/components/Menu";
import type { ScreenSize } from "@/components/Panes";
import { NoteBlock } from "@/components/NoteBlock";
import { Properties, Property } from "@/components/Properties";
import { ReasonField } from "@/components/ReasonField";
import { ReviewCard } from "@/components/ReviewCard";
import { TabPanel, Tabs } from "@/components/Tabs";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../../costs";
import { useBar } from "../../shell/ShellContext";
import type { Id } from "../../../../convex/_generated/dataModel";
import { failed, inlineLink, ItemBody, ItemHead, ItemTop, onItemKey, padOf, type Position, Section, ValueRows } from "../ui";
import { useDirectionActs } from "./acts";
import { CriteriaForm, DetailForm, DirectionForm } from "./forms";
import { criteriaRows, CriteriaView, facts, StateTag, Stories, TitlesView } from "./Parts";
import { ResumeProperty, ResumesTab } from "./Resume";
import { COPY_LINK_WORDS, type Direction, fillInWords, type Fit, fromOf, type ItemTab, type Pane, PART_WORDS, type Part, pathWord, positioningFacts, proposedParts, REJECT_NOTE_WORDS, REJECT_PICKS, REJECT_WORDS, rolesWord } from "./words";

// An approved direction: its top (where it is, the resume beside, ⋯), its head with Tailor a resume, a review card
// for a part still proposed, and its tabs: Overview (with Details), Criteria, Titles, Resumes and Notes.

const EDIT_PART = "Change it as you want it. Saving approves it.";

type Editing = "direction" | "criteria" | "detail" | null;

export function DirectionItem({
  d,
  others,
  fit,
  size,
  position,
  back,
  tab,
  onTab,
  pane,
  onPane,
  onGone,
  onMerged,
}: {
  d: Direction;
  // The other approved directions, to merge into.
  others: Direction[];
  fit: Fit | undefined;
  size: ScreenSize;
  position: Position | null;
  back: { label: string; onBack: () => void };
  tab: ItemTab;
  onTab: (t: ItemTab) => void;
  pane: Pane | null;
  onPane: (p: Pane | null, version?: string | null) => void;
  // After it leaves the list (rejected, back in review): the screen opens the next.
  onGone: () => void;
  // After it's merged into another: the screen opens the kept one.
  onMerged: (into: Id<"items">) => void;
}) {
  const small = size === "small";
  const acts = useDirectionActs();
  const detail = useMutation(api.directions.detail);
  const costs = useQuery(api.estimates.costs, {});
  const resumes = useQuery(api.resume.list, { directionId: d.id });
  const notes = useQuery(api.notes.list, { subject: { kind: "item", id: d.id } });
  const addNote = useMutation(api.notes.add);
  // What its positioning rests on: the facts behind its stories, or, with facts off, the words of the stories it quotes.
  const stories = useQuery(api.narratives.list, factsOn() ? "skip" : {});
  const builtOn: BuiltOnSource[] = factsOn() ? facts(positioningFacts(d)) : quotesOf(d.sources, Object.fromEntries((stories ?? []).map((s) => [s.id, s])));
  const editNote = useMutation(api.notes.edit);
  const removeNote = useMutation(api.notes.remove);
  const gains = useQuery(api.goals.mergeGains, others.length ? { id: d.id } : "skip");
  const rankAgain = useMutation(api.roles.rankAgain);
  const [editing, setEditing] = useState<Editing>(null);
  const [rejecting, setRejecting] = useState(false);
  const [confirmRank, setConfirmRank] = useState(false);
  const [partAt, setPartAt] = useState(0);

  const parts = proposedParts(d);
  const part: Part | undefined = parts[Math.min(partAt, parts.length - 1)];
  const positioned = d.data.detailStatus === "approved";
  const tailorCost = aboutUsd(costs?.tailor);
  const fillCost = aboutUsd(costs?.directionDetail);
  const resumeCount = (resumes?.versions.length ?? 0) + (resumes?.tailored.length ?? 0);

  const edit = (what: Exclude<Editing, null>) => {
    setRejecting(false);
    setEditing(what);
    if (what === "criteria") onTab("criteria");
    if (what === "detail") onTab("titles");
  };
  const editPart = (p: Part) => edit(p === "detail" ? "detail" : "criteria");
  const tailor = () => (positioned ? onPane("tailor") : undefined);
  const toggleResume = () => onPane(pane === "resume" ? null : "resume");
  const fillIn = () =>
    void detail({ id: d.id }).then(
      () => toast({ message: d.data.detail ? `Filling in ${d.data.name} again` : `Filling in ${d.data.name}`, icon: "running" }),
      (e: unknown) => failed(e, "Couldn’t start."),
    );
  const filling = d.fill === "filling";
  // Records still moving into it (a merge) or back out (its Undo): what would clash waits until that's done.
  const mergeWords = d.merge === "undoing" ? { tag: "Undoing the merge…", reason: "Undoing the merge now" } : d.merge ? { tag: "Merging…", reason: "Merging now" } : null;
  const merging = mergeWords ? { disabled: true, reason: mergeWords.reason } : {};
  const reject = (reason?: string) => {
    setRejecting(false);
    void acts.reject(d, reason).then(onGone);
  };
  const fill = fillInWords(!!d.data.detail, fillCost);
  const refill = fillInWords(true, fillCost);
  const approvePartWords = { detail: `Approves this ${part === "detail" ? "positioning: resumes are written from it" : "criteria: search looks for them"}.`, note: "Free · Undo with U" };
  const rankCost = costs?.rankPerRole != null && fit?.count ? aboutUsd(costs.rankPerRole * fit.count) : null;
  const startRank = () => {
    setConfirmRank(false);
    void rankAgain({ directionId: d.id }).then(() => toast({ message: `Ranking roles for ${d.data.name} again`, icon: "running" }), (e: unknown) => failed(e, "Couldn’t start."));
  };
  const rank = () => setConfirmRank(true);
  // Roles ranked before another direction was merged into it, until they rank again.
  const rankedBeforeMerge = !!fit?.stale && !!d.data.mergedAt && d.data.mergedAt === d.data.changedAt;
  const moving = gains && [gains.pursuits && `${gains.pursuits} ${gains.pursuits === 1 ? "pursuit" : "pursuits"}`, gains.notes && `${gains.notes} ${gains.notes === 1 ? "note" : "notes"}`].filter(Boolean).join(" and ");
  const resumeDetail = pane === "resume" ? "Closes the resume beside this direction." : "Opens this direction’s resume beside it.";

  const menu: MenuEntry[] = [
    { label: "Edit direction", icon: "edit", keys: part ? undefined : "E", detail: "Change its title, what it covers, its fit and what it is.", note: "Free", onSelect: () => edit("direction") },
    { label: "Edit positioning", icon: "edit", detail: "Change the positioning, the titles to aim at and the words to use. Saving approves it.", note: "Free", onSelect: () => edit("detail"), ...(d.data.detail ? {} : { disabled: true, reason: "Not filled in yet" }) },
    {
      label: d.data.detail ? "Fill in again" : "Fill in",
      icon: "tryAgain",
      hint: fillCost ?? undefined,
      detail: fill.detail,
      note: fill.note,
      onSelect: fillIn,
      ...(filling ? { disabled: true, reason: "Filling in now" } : merging),
    },
    {
      label: "Merge into…",
      icon: "switch",
      detail: "Moves this direction into the one you pick. That one keeps its name and positioning and gains these titles, companies, roles, pursuits and notes, each company and role at its better fit. This one leaves your directions; its resume stays with it.",
      note: "Free · Undo with U",
      ...(d.merge
        ? merging
        : others.length
        ? {
            title: `Merge ${d.data.name} into`,
            foot: (
              <>
                {moving ? <span className="block">Its {moving} move with it.</span> : null}
                <span className="block">{small ? "Free · Undo" : "Free · Undo with U"}</span>
              </>
            ),
            items: others.map((o) => {
              const g = gains?.into.find((x) => x.id === o.id);
              return {
                label: o.data.name,
                line: g ? `${g.titles} new ${g.titles === 1 ? "title" : "titles"} · ${g.roles} new ${g.roles === 1 ? "role" : "roles"} · ${g.companies} new ${g.companies === 1 ? "company" : "companies"}` : undefined,
                onSelect: () => void acts.merge(d, { id: o.id, name: o.data.name }).then((ok) => ok && onMerged(o.id)),
              };
            }),
          }
        : { disabled: true, reason: "No other approved directions" }),
    },
    "separator",
    { label: "Undo approval", icon: "undo", detail: "Moves it back to Proposed; roles aren’t ranked for it until you approve it again.", note: "Free · Undo with U", onSelect: () => void acts.undoApproval(d).then(onGone), ...merging },
    ...(positioned ? [{ label: "Undo positioning approval", icon: "undo" as const, detail: "Puts the positioning back up for review; resumes aren’t written from it until you approve it again.", note: "Free · Undo with U", onSelect: () => acts.unapprovePart(d, "detail") }] : []),
    ...(d.data.criteriaStatus === "approved" && d.data.criteria ? [{ label: "Undo criteria approval", icon: "undo" as const, detail: "Puts the criteria back up for review; search doesn’t look for them until you approve them again.", note: "Free · Undo with U", onSelect: () => acts.unapprovePart(d, "criteria") }] : []),
    { label: pane === "resume" ? "Hide resume" : "Show resume", icon: "thirdPane", keys: ".", detail: resumeDetail, note: "Free", onSelect: toggleResume },
    { label: "Copy link", icon: "link", detail: COPY_LINK_WORDS.detail, note: COPY_LINK_WORDS.note, onSelect: () => acts.copyLink(d) },
    "separator",
    { label: "Reject", icon: "reject", keys: "R", detail: REJECT_WORDS.detail, note: REJECT_WORDS.note, onSelect: () => reject(), ...merging },
    { label: "Reject with a note", icon: "reject", detail: REJECT_NOTE_WORDS.detail, note: REJECT_NOTE_WORDS.note, onSelect: () => setRejecting(true), ...merging },
  ];

  useEffect(() => {
    if (editing) return;
    const onKey = onItemKey({
      e: () => (part ? editPart(part) : edit("direction")),
      ...(d.merge ? {} : { r: () => reject() }),
      t: tailor,
      ".": toggleResume,
      ...(part ? { a: () => acts.approvePart(d, part) } : {}),
    });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const tailorButton = (btn: ButtonSize) => (
    <Button
      variant="primary"
      size={btn}
      icon="resumes"
      keys={btn === "lg" ? undefined : "T"}
      className={btn === "lg" ? "flex-1" : ""}
      reason={positioned ? undefined : "Approve the positioning first"}
      detail={`Paste a posting and get a resume for it, written from your ${d.data.name} resume. It’s kept as written.`}
      note={tailorCost ?? "Uses your AI budget"}
      onClick={tailor}
    >
      Tailor a resume
    </Button>
  );
  const more = (btn: ButtonSize) => <Menu label={`More for ${d.data.name}`} title={d.data.name} items={menu} trigger={<Button size={btn} iconOnly icon="more" aria-label="More" />} />;
  useBar(
    small && !editing
      ? rejecting
        ? { kind: "reason", decision: `Reject ${d.data.name}`, picks: REJECT_PICKS, onDone: ({ reason }) => reject(reason) }
        : {
            kind: "actions",
            actions: part ? (
              <>
                {more("lg")}
                <Button size="lg" detail={EDIT_PART} note="Free" onClick={() => editPart(part)}>
                  Edit
                </Button>
                <Button size="lg" variant="primary" className="flex-1" detail={approvePartWords.detail} note={approvePartWords.note} onClick={() => acts.approvePart(d, part)}>
                  Approve {PART_WORDS[part].toLowerCase()}
                </Button>
              </>
            ) : (
              <>
                {more("lg")}
                {tailorButton("lg")}
              </>
            ),
          }
      : null,
  );

  const line = `${pathWord(d)} · approved${editing === "criteria" ? " · editing criteria" : editing === "detail" ? " · editing positioning" : ""}${small && fit ? ` · ${rolesWord(fit.count).toLowerCase()}` : ""}`;
  const count = (n: number) => (n ? n : undefined);
  const tabs = [
    { value: "overview", label: "Overview" },
    { value: "criteria", label: "Criteria" },
    { value: "titles", label: "Titles", count: count(d.data.detail?.titleMap.length ?? 0) },
    { value: "resumes", label: "Resumes", count: count(resumeCount) },
    { value: "notes", label: "Notes", count: count(notes?.length ?? 0) },
  ];

  const review = part && !editing && (
    <ReviewCard
      kind={PART_WORDS[part]}
      context="proposed"
      position={parts.length > 1 ? { index: parts.indexOf(part) + 1, total: parts.length } : undefined}
      onNext={() => setPartAt(parts.indexOf(part) + 1)}
      onPrevious={() => setPartAt(parts.indexOf(part) - 1)}
      builtOn={
        part === "detail" && builtOn.length > 0 ? (
          <div className="flex">
            <BuiltOnPeek sources={builtOn} onEdit={() => editPart("detail")} />
          </div>
        ) : undefined
      }
      actions={[
        { label: "Approve", keys: "A", intent: "approve", detail: approvePartWords.detail, note: approvePartWords.note, onSelect: () => acts.approvePart(d, part) },
        { label: "Edit", keys: "E", detail: EDIT_PART, note: "Free", onSelect: () => editPart(part) },
      ]}
      more={[{ label: "Fill in again", icon: "tryAgain", hint: fillCost ?? undefined, detail: refill.detail, note: refill.note, onSelect: fillIn }]}
      moreLabel={`More for this ${PART_WORDS[part].toLowerCase()}`}
    >
      {part === "detail" ? <p className="text-body-md leading-body-md text-text">{d.data.detail!.positioning}</p> : <ValueRows rows={criteriaRows(d, false)} lane="w-24" />}
    </ReviewCard>
  );

  const from = fromOf(d);
  const details = (columns: 1 | 2, className: string) => (
    <Properties columns={columns} className={className}>
      <Property label="Path">{pathWord(d)}</Property>
      {!!d.data.includes?.length && <Property label="Covers">{d.data.includes.join(", ")}</Property>}
      <Property label="Roles">
        {fit?.count ? (
          <>
            <Link href="/pursuits?status=all" className={`tap self-start ${inlineLink}`}>
              {rolesWord(fit.count)}
              {fit.more ? "+" : ""}
            </Link>
            <span className="text-muted">
              {fit.strong} Strong · {fit.some} Some
            </span>
            {rankedBeforeMerge && (
              <span className="flex flex-wrap items-center gap-2">
                <StatusTag tone="caution">Ranked before the merge</StatusTag>
                <Button variant="ghost" size="sm" icon="tryAgain" reason={mergeWords?.reason} detail="Ranks this direction’s open roles again, for what it says now." note="Uses your AI budget" onClick={rank}>
                  Rank again
                </Button>
              </span>
            )}
          </>
        ) : (
          <span className="text-muted">No roles yet</span>
        )}
      </Property>
      <Property label="Resume">
        <ResumeProperty d={d} onOpen={() => onPane("resume")} />
      </Property>
      <Property label="From">
        {from.href ? (
          <Link href={from.href} className={`tap self-start ${inlineLink}`}>
            {from.label}
          </Link>
        ) : (
          from.label
        )}
      </Property>
    </Properties>
  );

  const positioning = d.data.detail;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <ItemTop
        small={small}
        position={position}
        back={back}
        menu={menu}
        title={d.data.name}
        actions={
          !small && (
            <Button variant={pane === "resume" ? "secondary" : "ghost"} iconOnly icon="thirdPane" keys="." aria-label={pane === "resume" ? "Hide resume" : "Show resume"} aria-pressed={pane === "resume"} detail={resumeDetail} note="Free" onClick={toggleResume} />
          )
        }
      />
      <ItemHead icon="directions" title={d.data.name} line={line} size={size}>
        {!small && !editing && pane !== "tailor" && (
          <div className="flex min-w-0 items-center gap-3">
            {tailorButton("md")}
            {tailorCost && <CostEstimate amount={tailorCost} />}
            {mergeWords && <StatusTag tone="info">{mergeWords.tag}</StatusTag>}
          </div>
        )}
        {small && mergeWords && (
          <div className="flex">
            <StatusTag tone="info">{mergeWords.tag}</StatusTag>
          </div>
        )}
        {!small && rejecting && <ReasonField decision={`Reject ${d.data.name}`} picks={REJECT_PICKS} onDone={({ reason }) => reject(reason)} className="max-w-[560px]" />}
      </ItemHead>
      {editing === "direction" ? (
        <div className={`max-w-[720px] py-6 ${padOf(size)}`}>
          <DirectionForm d={d} onDone={() => setEditing(null)} />
        </div>
      ) : (
        <Tabs label={`${d.data.name} views`} value={tab} onValueChange={(v) => onTab(v as ItemTab)} tabs={tabs} inFlow className={padOf(size)}>
          <TabPanel value="overview">
            <ItemBody size={size} details={details}>
              {review}
              {d.data.summary && (
                <Section label="Summary">
                  <Text>{d.data.summary}</Text>
                </Section>
              )}
              {positioning && positioned && (
                <Section label="Positioning" tag={<StateTag approved />} extra={builtOn.length > 0 && <BuiltOnPeek sources={builtOn} align="end" onEdit={() => edit("detail")} />}>
                  <Text>{positioning.positioning}</Text>
                </Section>
              )}
              {!positioning && (
                <Section label="Positioning" tag={filling ? <StatusTag tone="info">Filling in</StatusTag> : undefined}>
                  {filling ? (
                    <Text size="sm" muted>
                      Writing how to position your record for this direction, the titles to aim at and what search looks for. It’s proposed for you to review when it’s done.
                    </Text>
                  ) : (
                    <>
                      <Text size="sm" muted>
                        {d.fill === "failed" ? "Couldn’t fill in. Try again: " : "Not filled in yet: "}how to position your record for this direction, the titles to aim at, and what search looks for.
                      </Text>
                      <div className="flex items-center gap-3">
                        <Button icon="tryAgain" reason={mergeWords?.reason} detail={fill.detail} note={fill.note} onClick={fillIn}>
                          Fill in
                        </Button>
                        {fillCost && <CostEstimate amount={fillCost} />}
                      </div>
                    </>
                  )}
                </Section>
              )}
              <Stories label="Carries over" stories={d.carriesOver} />
              <Stories label="Reframe" stories={d.reframe} />
            </ItemBody>
          </TabPanel>
          <TabPanel value="criteria">
            <Body size={size}>{editing === "criteria" ? <CriteriaForm d={d} onDone={() => setEditing(null)} /> : <CriteriaView d={d} onEdit={() => edit("criteria")} fill={{ run: fillIn, cost: fillCost }} />}</Body>
          </TabPanel>
          <TabPanel value="titles">
            <Body size={size}>{editing === "detail" ? <DetailForm d={d} onDone={() => setEditing(null)} /> : <TitlesView d={d} onEdit={() => edit("detail")} fill={{ run: fillIn, cost: fillCost }} />}</Body>
          </TabPanel>
          <TabPanel value="resumes">
            <Body size={size}>
              <ResumesTab d={d} onOpen={(v) => onPane("resume", v)} />
            </Body>
          </TabPanel>
          <TabPanel value="notes">
            <Body size={size}>
              <NoteBlock
                notes={notes ?? []}
                onAdd={(text) => void addNote({ subject: { kind: "item", id: d.id }, text }).catch((e: unknown) => failed(e, "Couldn’t save the note."))}
                onEdit={(id, text) => void editNote({ id: id as Id<"notes">, text }).catch((e: unknown) => failed(e, "Couldn’t save the note."))}
                onDelete={(id) => void removeNote({ id: id as Id<"notes"> }).catch((e: unknown) => failed(e, "Couldn’t delete the note."))}
              />
            </Body>
          </TabPanel>
        </Tabs>
      )}
      <Dialog
        open={confirmRank}
        onOpenChange={setConfirmRank}
        title={`Rank roles for ${d.data.name} again?`}
        footer={
          <>
            <Button variant="secondary" data-autofocus onClick={() => setConfirmRank(false)}>
              Cancel
            </Button>
            <Button variant="primary" detail="Ranks this direction’s open roles again, keeping existing scores visible until replacements finish." note={rankCost ?? "Uses your AI budget"} onClick={startRank}>
              Rank again
            </Button>
          </>
        }
      >
        <p className="text-body-md leading-body-md text-text">
          This re-ranks open roles in your work area against {d.data.name}
          {fit?.count ? ` (${fit.count.toLocaleString("en-US")}${fit.more ? "+" : ""} roles currently listed)` : ""}.
        </p>
        <p className="text-body-sm leading-body-sm text-muted">
          {rankCost ? `Estimated cost: ${rankCost} from your AI budget.` : "Uses your AI budget."} Your current scores stay visible while each role updates.
        </p>
      </Dialog>
    </div>
  );
}

// A tab's body without Details: the item's padding, sections a step apart.
function Body({ size, children }: { size: ScreenSize; children: ReactNode }) {
  return <div className={`flex max-w-[880px] flex-col gap-7 py-6 ${padOf(size)}`}>{children}</div>;
}
