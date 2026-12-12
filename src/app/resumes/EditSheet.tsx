"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useRouter } from "next/navigation";
import { Fragment, type ReactNode, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { type Bullet, type BulletScope, type Contact, type Entry, type LineCheck, type ResumeDoc, type ResumeLayout, type ResumeLength, type StorySource, arrange, bulletKey, bulletStates, dates, entryKey, factUse, inOrder, isScoped, orderFor, roomNote, shownLines } from "../../../convex/resumeDoc";
import { factsOn } from "../../../convex/factsSwitch";
import { Button } from "@/components/Button";
import { BuiltOn, BuiltOnPeek, type BuiltOnSource } from "@/components/BuiltOn";
import { quotesOf, type StoryNames } from "../storyQuotes";
import { Popover } from "@/components/Popover";
import { CostAction } from "@/components/CostEstimate";
import { Field, Textarea } from "@/components/Field";
import { Icons } from "@/components/icons";
import { ContextMenu, Menu, type MenuEntry } from "@/components/Menu";
import { ReasonField } from "@/components/ReasonField";
import { StatusTag } from "@/components/StatusTag";
import { toast } from "@/components/Toast";
import { AddLine, WritingLine } from "./AddLine";
import { ContactBlock } from "./Contact";
import { type At, Line, type LineLook, Page } from "./Sheet";
import { FREE_UNDO, type ResumeData, type Version } from "./words";
import { aboutUsd } from "../costs";
import { RewriteControl, WordingReview } from "./PartRewrite";

// A line's own role, project or Highlights: what its pin, hide and order go by.
type Place = BulletScope;

// The resume open for work: the page as it shows, the contact block edited in place, and each line opening onto what
// it's built on (the passages of their stories it quotes), with Pin (always shown) and Hide (left out here, kept as a
// struck line to bring back), and its ⋯ menu (Edit, Pin, Hide, Move up ⌥↑ and Move down ⌥↓ within its role, Check
// against your stories), which a right-click or a long press on a phone also opens; on a pointer, its handle drags it
// within its role. The summary and any line can be put in their own words on this resume (click the words, or Edit):
// it keeps what it rests on and shows Edited, with CareerBot's words a click away, and Check against your stories (paid,
// on their ask) says whether their words say only what the stories support, until they edit them again. While facts
// are on (factsSwitch), under each role or project with approved facts the resume doesn't use, Add a line puts one on
// (as written, or written for this resume), and while Add what's new is open, the lines it proposes sit in their
// roles, each to Add or Skip.

const failed = (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t save that.", icon: "failed" });

// What a check against their stories found, on the line: Supported, or Goes beyond with the words that do under it.
function checkTag(c: LineCheck | undefined, checking: boolean) {
  if (checking) return <StatusTag tone="info" icon="running">Checking</StatusTag>;
  if (!c) return null;
  return c.supported ? <StatusTag tone="good">Supported</StatusTag> : <StatusTag tone="caution">Goes beyond</StatusTag>;
}
function checkNote(c: LineCheck | undefined) {
  if (!c || c.supported) return null;
  return <span className="text-label leading-label text-caution-text">{c.beyond.length ? `Beyond your stories: ${c.beyond.map((p) => `“${p}”`).join(", ")}` : "Says more than your stories support"}</span>;
}

// Where a fact lives in Record.
export const factHref = (at: { roleKey?: string; projectKey?: string }) => (at.roleKey ? `/record/roles?role=${encodeURIComponent(at.roleKey)}` : "/record/projects");

// What a line rests on, as its Built on shows it: the passages of their stories it quotes, and on a line from before
// stories were the record, its facts.
export function sourcesOf(line: { factIds: string[]; sources?: StorySource[] }, facts: Record<string, string>, stories: StoryNames, at: At): BuiltOnSource[] {
  return [
    ...quotesOf(line.sources, stories),
    ...line.factIds.map((id): BuiltOnSource => ({ kind: "fact", text: facts[id] ?? "No longer in your record", source: `Fact · ${at.where}`, approved: id in facts, href: factHref(at) })),
  ];
}
// Where a line's Built on opens: its first story, else (from before) its role's or project's facts.
const builtOnHref = (line: { sources?: StorySource[] }, at: Place) => (line.sources?.length ? `/record/story?story=${line.sources[0].narrativeId}` : factHref(at));

// The muted line under a role's title for the roles folded into it: "includes Volunteer Logistics Lead, Three Rivers Pantry Network, Sep 2021 – Mar 2023".
export function foldedLine(folds: { roleKey: string; into: Entry }[], written: ResumeDoc) {
  return (e: Entry) => {
    const inside = folds.filter((f) => f.into.roleKey === e.roleKey).flatMap((f) => written.experience.filter((x) => x.roleKey === f.roleKey));
    return inside.length ? `includes ${inside.map((x) => [x.break ? x.title : `${x.title}, ${x.employer}`, dates(x)].filter(Boolean).join(", ")).join("; ")}` : null;
  };
}

export function EditSheet({
  id,
  version,
  settings,
  facts,
  stories,
  places,
  length,
  writing,
  contact,
  small,
  canAdd,
  skills = [],
}: {
  id: Id<"resumes">;
  version: Pick<Version, "doc" | "layout" | "additions">;
  settings: ResumeLayout;
  facts: Record<string, string>;
  // Their stories by id (list.stories), for each line's Built on.
  stories: StoryNames;
  // Where each approved fact goes on a resume (list.places), for Add a line.
  places: Record<string, { roleKey?: string; projectKey?: string }>;
  // The length it's written to, for the note on Add a line.
  length: ResumeLength;
  // The facts a line is being written from for this resume.
  writing: ResumeData["writingLines"];
  contact: Contact | null;
  small: boolean;
  // Add what's new lines can be added here (a base or direction resume's current version).
  canAdd: boolean;
  // Their approved skills with what each was gathered from, for a skill's Built on.
  skills?: ResumeData["skills"];
}) {
  const router = useRouter();
  const setBullet = useMutation(api.resume.setBullet);
  const setLine = useMutation(api.resume.setLine);
  const setWords = useMutation(api.resume.setWords);
  const setSummary = useMutation(api.resume.setSummary);
  const startCheck = useMutation(api.lineCheck.check);
  const moveLine = useMutation(api.resume.moveLine);
  const addLine = useMutation(api.resume.addLine);
  const removeLine = useMutation(api.resume.removeLine);
  const dropLine = useMutation(api.resume.dropLine);
  const putBackLine = useMutation(api.resume.putBackLine);
  const writeLine = useMutation(api.resume.writeLine);
  const checking = useQuery(api.lineCheck.checking, { id });
  const costs = useQuery(api.estimates.costs, {});
  const checkCost = aboutUsd(costs?.lineCheck) ?? "Uses your AI budget";
  const rework = useMutation(api.extract.rework);
  const reworkCost = aboutUsd(costs?.rewrite) ?? "Uses your AI budget";
  const lineCost = aboutUsd(costs?.resumeLine) ?? "Uses your AI budget";
  const rewriteLineCost = aboutUsd(costs?.resumeBulletRewrite) ?? "Uses your AI budget";
  const summaryCost = aboutUsd(costs?.resumeSummaryRewrite) ?? "Uses your AI budget";
  const [why, setWhy] = useState<number | null>(null);
  // The line being dragged by its handle: CareerBot's words and the role or project it's in.
  const [dragging, setDragging] = useState<{ text: string; at: Place } | null>(null);
  // The line the dragged one is over: the others make room for it there as it moves.
  const [over, setOver] = useState<string | null>(null);
  // What's open to edit: "summary", or a line by CareerBot's words.
  const [editing, setEditing] = useState<string | null>(null);
  const [rewriting, setRewriting] = useState<string | null>(null);
  const written = version.doc!;
  const layout = version.layout;
  const arranged = arrange(written, settings, layout);
  // Pins and hides go by a line's words within its own role or project.
  const stateIn = bulletStates(layout.bullets);
  // Add a line offers unused facts only while facts are on.
  const use = factsOn() ? factUse(written, layout, places) : { used: 0, of: 0, unused: {} as Record<string, string[]> };
  const room = roomNote(shownLines(arranged.doc), length);
  const lines = canAdd ? (version.additions?.lines ?? []) : [];
  const added = new Set(lines.filter((l) => l.state === "added").map((l) => l.text));
  const mark = (text: string, at: Place, state: "pinned" | "hidden" | null, undo: "pinned" | "hidden" | null) =>
    void setBullet({ id, text, state, ...at }).then(
      () => toast({ message: state === "pinned" ? "Pinned" : state === "hidden" ? "Hidden on this resume" : undo === "pinned" ? "Unpinned" : "Shown again", icon: state === "hidden" ? "setAside" : "done", action: { label: "Undo", key: "U", run: () => void setBullet({ id, text, state: undo, ...at }).catch(failed) } }),
      failed,
    );
  // A line's actions float in a small toolbar just above its top-right corner on hover or focus, so showing them never
  // moves a word or another line, and never covers the line's own words or its tags (Pinned, Edited). They stay while
  // a peek or menu they hold is open (the pointer leaves the line and focus goes into it), and stay out of the way
  // while a line is dragged. On a phone they're always there, in the row.
  const quiet = small
    ? "flex flex-wrap"
    : `invisible absolute bottom-[calc(100%-4px)] right-1 z-10 flex items-center gap-0.5 rounded-sm border bg-surface p-0.5 opacity-0 shadow-raised transition-opacity duration-100 group-hover/line:visible group-hover/line:opacity-100 group-focus-within/line:visible group-focus-within/line:opacity-100 has-[[data-state=open]]:visible has-[[data-state=open]]:opacity-100 ${dragging ? "!invisible" : ""}`;
  const theirs = new Map((layout.words ?? []).map((w) => [isScoped(w) ? bulletKey(w, w.text) : w.text, w.to]));
  const checks = new Map((layout.words ?? []).flatMap((w) => (w.check ? [[isScoped(w) ? bulletKey(w, w.text) : w.text, w.check] as const] : [])));
  // Check against your stories: a line by CareerBot's words, or the summary (no line).
  const check = (line?: string, at: Place = {}) =>
    void startCheck({ id, ...(line !== undefined ? { line, ...at } : {}) }).then(
      (jobId) => toast(jobId ? { message: line === undefined ? "Checking the summary against your stories" : "Checking the line against your stories", icon: "running" } : { message: "Already checking it.", icon: "failed" }),
      failed,
    );
  const checkAction = (line?: string) => (
    <CostAction
      variant="ghost"
      size="sm"
      className="h-6"
      amount={checkCost}
      detail={line === undefined ? "Checks whether your summary says only what the stories its lines quote support, and marks any words that go beyond them." : "Checks whether this line says only what the stories it quotes support, and marks any words that go beyond them."}
      note={`${checkCost} · The words stay as they are`}
      onClick={() => check(line)}
    >
      Check against your stories
    </CostAction>
  );
  // Saves a line in their words (null: CareerBot's again), with Undo back to what it read before.
  const reword = (text: string, to: string | null, at: Place) => {
    const before = theirs.get(bulletKey(at, text)) ?? theirs.get(text) ?? null;
    return setWords({ id, text, to, ...at }).then(() =>
      toast({ message: to === null ? "CareerBot’s words are back" : "Line saved in your words", icon: "done", action: { label: "Undo", key: "U", run: () => void setWords({ id, text, to: before, ...at }).catch(failed) } }),
    );
  };
  const resummarize = (text: string | null) => {
    const before = layout.summary ?? null;
    return setSummary({ id, text }).then(() =>
      toast({ message: text === null ? "CareerBot’s summary is back" : "Summary saved in your words", icon: "done", action: { label: "Undo", key: "U", run: () => void setSummary({ id, text: before }).catch(failed) } }),
    );
  };
  // The line beside what it rests on: the passages of their stories it quotes, each opening its story; on a line from
  // before, its facts, with Rewrite this fact… for an approved one while facts are on (a new wording with their
  // comment, to Review > Rewrites).
  const ask = (factId: string, note: string) =>
    rework({ id: factId as Id<"items">, note }).then(() => toast({ message: "Asked for a rewrite. It comes to Review under Rewrites.", icon: "running" }), failed);
  const peek = (b: Pick<Bullet, "text" | "factIds" | "sources">, at: At) => {
    const quoted = quotesOf(b.sources, stories);
    const sources = sourcesOf(b, facts, stories, at).map((s, i) => {
      if (s.kind !== "fact") return s;
      const factId = b.factIds[i - quoted.length];
      return { ...s, source: `In your record · ${at.where}`, ...(s.approved && factsOn() ? { rework: (note: string) => ask(factId, note) } : {}) };
    });
    return sources.length > 0 && <BuiltOnPeek align="end" line={b.text} reworkCost={reworkCost} sources={sources} onOpenRecord={() => router.push(builtOnHref(b, at))} />;
  };
  // A line's role or project as written (a folded role's own, not the one it shows in: `at` is where it shows), its
  // lines in their order with hidden ones, the ones shown, and where the line is among those.
  const placeOf = (text: string, at: Place) => {
    const entries = [
      ...(written.highlights?.length ? [{ at: { highlights: true as const } as Place, name: "Highlights", bullets: written.highlights }] : []),
      ...written.experience.map((e) => ({ at: { roleKey: e.roleKey } as Place, name: arranged.doc.experience.find((x) => x.roleKey === e.roleKey)?.title ?? e.title, bullets: e.bullets })),
      ...(written.projects ?? []).map((p) => ({ at: { projectKey: p.projectKey } as Place, name: p.name, bullets: p.bullets })),
    ];
    const here = (e: (typeof entries)[number]) =>
      at.highlights ? !!e.at.highlights : at.projectKey ? e.at.projectKey === at.projectKey : !e.at.highlights && !e.at.projectKey && within(at.roleKey).includes(e.at.roleKey);
    const entry = entries.find((e) => here(e) && e.bullets.some((b) => b.text === text));
    if (!entry) return null;
    const all = inOrder(entry.bullets, orderFor(layout.order, entry.at)?.lines);
    const shown = all.filter((b) => stateIn(entry.at, b.text) !== "hidden");
    return { at: entry.at, name: entry.name, all, shown, i: shown.findIndex((b) => b.text === text) };
  };
  // Moves a line to where `to` is among its role's lines, with Undo back to where it was.
  const moveTo = (text: string, place: Place, to: string, message: string) => {
    const p = placeOf(text, place);
    const at = p?.all.findIndex((b) => b.text === to) ?? -1;
    if (!p || at < 0 || to === text) return;
    void moveLine({ id, text, to: at, ...p.at }).then(
      (from) => toast({ message, icon: "done", action: { label: "Undo", key: "U", run: () => void moveLine({ id, text, to: from, ...p.at }).catch(failed) } }),
      failed,
    );
  };
  const move = (text: string, place: Place, by: -1 | 1) => {
    const p = placeOf(text, place);
    const next = p?.shown[p.i + by];
    if (next) moveTo(text, place, next.text, by < 0 ? "Moved up" : "Moved down");
  };
  // Remove: the line comes out of this version, so it takes no room.
  const REMOVE = factsOn() ? "Takes this line out of this version, leaving no gap. Its facts go back under Add a line." : "Takes this line out of this version, leaving no gap.";
  const drop = (text: string, place: Place) =>
    void dropLine({ id, text, ...place }).then(
      () => toast({ message: factsOn() ? "Removed. Its facts are back under Add a line." : "Removed.", icon: "done", action: { label: "Undo", key: "U", run: () => void putBackLine({ id, text, ...place }).catch(failed) } }),
      failed,
    );
  const MOVE = "Moves the line within its role on this resume. The order carries into new versions.";
  // A line's ⋯ menu, and what a right-click or a long press on a phone opens.
  const lineMenu = (b: Bullet, key: string, at: At): MenuEntry[] => {
    const p = placeOf(key, at);
    const own = p?.at ?? at;
    const pinned = stateIn(own, key) === "pinned";
    const built = sourcesOf(b, facts, stories, { ...own, where: "" }).length;
    return [
      { label: "Edit", icon: "edit", keys: "E", detail: "Puts this line in your own words on this resume. It stays built on the same passages, marked Edited.", note: FREE_UNDO, onSelect: () => setEditing(`line:${bulletKey(own, key)}`) },
      { label: "Rewrite this line…", icon: "tryAgain", hint: rewriteLineCost, detail: "Writes a wording draft for this line only, from your stories. Keep or Discard before anything changes.", note: rewriteLineCost, onSelect: () => setRewriting(bulletKey(own, key)) },
      ...(b.edited ? [{ label: "Use CareerBot’s", icon: "undo" as const, detail: `Puts CareerBot’s words back: “${key}”`, note: FREE_UNDO, onSelect: () => void reword(key, null, own).catch(failed) }] : []),
      { label: pinned ? "Unpin" : "Pin", icon: "pin", detail: pinned ? "Lets the layout decide whether it shows." : "Keeps this line on this resume, in every new version too, even when its role folds.", note: FREE_UNDO, onSelect: () => mark(key, own, pinned ? null : "pinned", pinned ? "pinned" : null) },
      { label: "Hide", icon: "hide", detail: "Takes this line off this resume and keeps it off in new versions. It stays here, struck, to bring back.", note: FREE_UNDO, onSelect: () => mark(key, own, "hidden", pinned ? "pinned" : null) },
      { label: "Remove", icon: "delete", keys: "⌫", detail: REMOVE, note: FREE_UNDO, onSelect: () => drop(key, own) },
      "separator",
      { label: "Move up", icon: "moveUp", keys: "⌥↑", detail: MOVE, note: FREE_UNDO, onSelect: () => move(key, at, -1), ...(!p || p.i <= 0 ? { disabled: true, reason: "It’s the first line here" } : {}) },
      { label: "Move down", icon: "moveDown", keys: "⌥↓", detail: MOVE, note: FREE_UNDO, onSelect: () => move(key, at, 1), ...(!p || p.i >= p.shown.length - 1 ? { disabled: true, reason: "It’s the last line here" } : {}) },
      ...(small && built ? ["separator" as const, { label: `Built on ${built}`, icon: "builtOn" as const, detail: "Opens what this line rests on in your stories.", note: "Free", onSelect: () => router.push(builtOnHref(b, own)) }] : []),
      ...(b.edited && !checking?.lines.includes(key) && !checking?.lines.includes(bulletKey(own, key))
        ? [
            ...(small && built ? [] : ["separator" as const]),
            { label: "Check against your stories", icon: "approve" as const, hint: checkCost, detail: "Checks whether this line says only what the stories it quotes support, and marks any words that go beyond them.", note: `${checkCost} · The words stay as they are`, onSelect: () => check(key, own) },
          ]
        : []),
    ];
  };
  // While a line is dragged over another of its role, it shows in that line's place and the others shift to make room.
  const preview = (list: Bullet[]) => {
    if (!dragging || !over || over === dragging.text) return list;
    const from = list.findIndex((b) => (b.original ?? b.text) === dragging.text);
    const to = list.findIndex((b) => (b.original ?? b.text) === over);
    if (from < 0 || to < 0) return list;
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  };
  // A skill opens what it was gathered from: the facts in its record (with their words), roles and projects.
  const skillFrom = new Map(skills.map((s) => [s.id, s.from]));
  const roleName = new Map(written.experience.flatMap((e) => (e.roleKey ? [[e.roleKey, `${e.title}, ${e.employer}`] as const] : [])));
  const projectName = new Map((written.projects ?? []).map((p) => [p.projectKey, p.name] as const));
  const skill = (name: string, key: string | undefined) => {
    const from = key ? skillFrom.get(key) : undefined;
    const sources: BuiltOnSource[] = from
      ? [
          ...from.facts.filter((f) => f in facts).map((f): BuiltOnSource => ({ kind: "fact", text: facts[f], source: "Fact in your record", approved: true })),
          ...from.roles.flatMap((r): BuiltOnSource[] => (roleName.has(r) ? [{ kind: "quote", text: roleName.get(r)!, source: "Role" }] : [])),
          ...from.projects.flatMap((p): BuiltOnSource[] => (projectName.has(p) ? [{ kind: "quote", text: projectName.get(p)!, source: "Project" }] : [])),
        ]
      : [];
    if (!sources.length || small) return name;
    return (
      <Popover title={`${name}: built on`} showTitle align="start" width={360} trigger={<button type="button" className="cursor-pointer underline decoration-border decoration-dotted underline-offset-2 hover:decoration-text">{name}</button>}>
        <BuiltOn sources={sources} />
      </Popover>
    );
  };
  const line = (b: Bullet, at: At) => {
    // Pins, hides, edits and moves go by CareerBot's words.
    const key = b.original ?? b.text;
    // Folded lines still belong to their original role. Evidence disambiguates identical words.
    if (!at.projectKey && !at.highlights && b.factIds.length) {
      const source = written.experience.find((e) => e.bullets.some((line) => line.text === key && line.factIds.length === b.factIds.length && line.factIds.every((id) => b.factIds.includes(id))));
      if (source?.roleKey) at = { ...at, roleKey: source.roleKey };
    }
    const p = placeOf(key, at);
    const own = p?.at ?? at;
    const identity = bulletKey(own, key);
    if (editing === `line:${identity}`) {
      return (
        <li className="px-1.5 py-1">
          <WordsEditor label="This line" initial={b.text} rows={2} onSave={(to) => reword(key, to, own)} onDone={() => setEditing(null)} />
        </li>
      );
    }
    const pinned = stateIn(own, key) === "pinned";
    const items = lineMenu(b, key, at);
    const title = p ? `${p.name} · line ${p.i + 1} of ${p.shown.length}` : at.where;
    const aside: ReactNode = (
      <>
        {added.has(key) && <StatusTag tone="good">Added</StatusTag>}
        {b.added && <StatusTag tone="neutral">Added</StatusTag>}
        {b.unsourced && <StatusTag tone="caution">No approved basis</StatusTag>}
        <span className={`${quiet} items-center gap-1`}>
          {peek(b, { ...own, where: p?.name ?? at.where })}
          <RewriteControl id={id} target={{ text: key, ...own }} amount={rewriteLineCost} open={rewriting === identity} onOpenChange={(open) => setRewriting(open ? identity : null)} />
          {small && (
            <>
              <Button variant="ghost" size="sm" className="h-6" detail={pinned ? "Lets the layout decide whether it shows." : "Keeps this line on this resume, in every new version too, even when its role folds."} note={FREE_UNDO} onClick={() => mark(key, own, pinned ? null : "pinned", pinned ? "pinned" : null)}>
                {pinned ? "Unpin" : "Pin"}
              </Button>
              <Button variant="ghost" size="sm" className="h-6" detail="Takes this line off this resume and keeps it off in new versions. It stays here, struck, to bring back." note={FREE_UNDO} onClick={() => mark(key, own, "hidden", pinned ? "pinned" : null)}>
                Hide
              </Button>
              <Button variant="ghost" size="sm" className="h-6" detail={REMOVE} note={FREE_UNDO} onClick={() => drop(key, own)}>
                Remove
              </Button>
            </>
          )}
          <Menu items={items} label="More for this line" title={title} description={b.text} trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label="More for this line" className="h-6 w-6 data-[state=open]:bg-border data-[state=open]:text-text" />} />
        </span>
        {b.edited && <StatusTag tone="neutral">Edited</StatusTag>}
        {b.edited && checkTag(checks.get(identity) ?? checks.get(key), !!checking?.lines.some((line) => line === key || line === identity))}
        {pinned && <StatusTag tone="info">Pinned</StatusTag>}
      </>
    );
    // Drag by the handle (on a pointer), within its role: dropped on another line of the same role, it takes its place.
    const handle = !small && p && p.shown.length > 1 && (
      <span
        draggable
        aria-hidden="true"
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", key);
          setDragging({ text: key, at: own });
        }}
        onDragEnd={() => {
          setDragging(null);
          setOver(null);
        }}
        // Always there (only faded until the line is hovered), and reaching to the line's edge, so moving the pointer
        // from the line to the handle never leaves both and hides it.
        className="absolute inset-y-0 -left-5 flex w-5 cursor-grab items-start pt-[5px] pl-0.5 text-muted opacity-0 transition-opacity duration-100 group-hover/line:opacity-100 hover:text-text active:cursor-grabbing"
      >
        <Icons.drag size={14} />
      </span>
    );
    // A drop lands anywhere in the dragged line's own role, its own preview place included.
    const sameRole = dragging !== null && entryKey(dragging.at) === entryKey(own);
    return (
      <ContextMenu items={items} title={title} description={b.text}>
        <Line
          text={b.text}
          look={{
            aside,
            stack: true,
            lead: handle,
            onEdit: () => setEditing(`line:${identity}`),
            note: b.edited ? checkNote(checks.get(identity) ?? checks.get(key)) : null,
            className: `outline-none hover:bg-subtle focus-within:bg-subtle has-[[data-state=open]]:bg-subtle ${dragging?.text === key && entryKey(dragging.at) === entryKey(own) ? "opacity-50" : ""}`,
          }}
          onKeyDown={(e) => {
            if (e.target instanceof Element && e.target.closest("input, textarea, [role=menu]")) return;
            if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              move(key, at, e.key === "ArrowUp" ? -1 : 1);
            } else if (!e.altKey && !e.metaKey && !e.ctrlKey && e.key.toLowerCase() === "e" && e.target === e.currentTarget.querySelector("[role=button]")) {
              e.preventDefault();
              setEditing(`line:${identity}`);
            } else if ((e.key === "Backspace" || e.key === "Delete") && e.target === e.currentTarget.querySelector("[role=button]")) {
              e.preventDefault();
              drop(key, own);
            }
          }}
          onDragOver={(e) => {
            if (!sameRole) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (key !== dragging.text && over !== key) setOver(key);
          }}
          onDrop={(e) => {
            if (!sameRole || !dragging) return;
            e.preventDefault();
            if (over) moveTo(dragging.text, dragging.at, over, "Moved");
            setDragging(null);
            setOver(null);
          }}
        />
      </ContextMenu>
    );
  };
  const summary = (text: string) =>
    editing === "summary" ? (
      <WordsEditor label="Summary" initial={text} rows={4} onSave={(to) => resummarize(to)} onDone={() => setEditing(null)} />
    ) : (
      <div data-tour="resumes.summary" className="group/line relative -mx-1.5 flex flex-col gap-1 rounded-sm px-1.5 py-[3px] hover:bg-subtle focus-within:bg-subtle">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p
            role="button"
            tabIndex={0}
            aria-label="Edit the summary"
            onClick={() => setEditing("summary")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setEditing("summary");
              }
            }}
            className="min-w-0 flex-1 cursor-text rounded-xs text-body-sm leading-body-sm text-text outline-none focus-visible:ring-1 focus-visible:ring-steel"
          >
            {text}
          </p>
          {arranged.summaryEdited && checkNote(layout.summaryCheck)}
        </span>
        <span className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
          <span className={`${quiet} items-center gap-1`}>
            <RewriteControl id={id} target={{}} amount={summaryCost} open={rewriting === "summary"} onOpenChange={(open) => setRewriting(open ? "summary" : null)} />
            <Button variant="ghost" size="sm" className="h-6" detail="Puts the summary in your own words on this resume. A new version is written with its own summary." note="Free · Undo with U" onClick={() => setEditing("summary")}>
              Edit
            </Button>
            {arranged.summaryEdited && (
              <Button variant="ghost" size="sm" className="h-6" detail="Puts CareerBot’s summary back." note="Free · Undo with U" onClick={() => void resummarize(null).catch(failed)}>
                Use CareerBot’s
              </Button>
            )}
            {arranged.summaryEdited && !checking?.summary && checkAction()}
          </span>
          {!!arranged.doc.summarySources?.length && <BuiltOnPeek align="end" line={text} sources={quotesOf(arranged.doc.summarySources, stories)} />}
          {arranged.doc.summarySources?.some((s) => stories[s.narrativeId]?.version !== undefined && stories[s.narrativeId].version !== s.version) && <StatusTag tone="problem">Story changed since</StatusTag>}
          {arranged.doc.summarySources?.length === 0 && <StatusTag tone="problem">Story unavailable</StatusTag>}
          {arranged.summaryEdited && <StatusTag tone="neutral">Edited</StatusTag>}
          {arranged.summaryEdited && checkTag(layout.summaryCheck, !!checking?.summary)}
        </span>
      </div>
    );
  // The entries folded into a shown one, so their lines left out show with it.
  const within = (roleKey?: string) => [roleKey, ...arranged.folds.filter((f) => f.into.roleKey === roleKey).map((f) => f.roleKey)];
  const hiddenIn = (at: At) => {
    const own = at.highlights
      ? (written.highlights ?? []).map((b) => ({ b, at: { highlights: true as const } as Place }))
      : at.roleKey
        ? written.experience.filter((e) => within(at.roleKey).includes(e.roleKey)).flatMap((e) => e.bullets.map((b) => ({ b, at: { roleKey: e.roleKey } as Place })))
        : (written.projects ?? []).filter((p) => p.projectKey === at.projectKey).flatMap((p) => p.bullets.map((b) => ({ b, at: { projectKey: p.projectKey } as Place })));
    return own.filter(({ b, at: place }) => stateIn(place, b.text) === "hidden");
  };
  // Add a line: puts a fact on as written (Undo takes it off again), or writes a line from it for this resume.
  const addAsWritten = (factId: string, name: string) =>
    void addLine({ id, factId: factId as Id<"items"> }).then(
      (text) => toast({ message: `Line added to ${name}`, icon: "done", action: { label: "Undo", key: "U", run: () => void removeLine({ id, text, ...places[factId] }).catch(failed) } }),
      failed,
    );
  const writeFor = (factId: string) =>
    void writeLine({ id, factId: factId as Id<"items"> }).then((jobId) => toast(jobId ? { message: "Writing a line for this resume from your record", icon: "running" } : { message: "Already writing that line.", icon: "failed" }), failed);
  const addRow = (at: At) => {
    const k = entryKey(at);
    const name = at.projectKey ? (written.projects?.find((p) => p.projectKey === at.projectKey)?.name ?? at.where) : (arranged.doc.experience.find((e) => e.roleKey === at.roleKey)?.title ?? at.where);
    const busy = writing.filter(({ factId }) => places[factId] && entryKey(places[factId]) === k);
    const open = (use.unused[k] ?? []).filter((f) => !busy.some((line) => line.factId === f) && facts[f]);
    return (
      <>
        {busy.map(({ factId, paused }) => paused ? (
          <StatusTag key={factId} tone="caution">Line paused · see Activity</StatusTag>
        ) : (
          <WritingLine key={factId} />
        ))}
        {open.length > 0 && (
          <AddLine
            where={name}
            facts={open.map((f) => ({ id: f, text: facts[f] }))}
            room={room}
            cost={lineCost}
            small={small}
            onAdd={(f) => addAsWritten(f, name)}
            onWrite={writeFor}
          />
        )}
      </>
    );
  };
  const after = (at: At) => {
    const hidden = hiddenIn(at);
    const proposed = at.highlights ? [] : lines.flatMap((l, i) => (l.state !== "added" && (at.roleKey ? within(at.roleKey).includes(l.roleKey) : l.projectKey === at.projectKey) ? [{ l, i }] : []));
    const k = entryKey(at);
    const adding = (use.unused[k]?.length ?? 0) > 0 || writing.some(({ factId }) => places[factId] && entryKey(places[factId]) === k);
    if (!hidden.length && !proposed.length && !adding) return null;
    return (
      <>
        {hidden.map(({ b, at: place }) => (
          <Line
            key={`h:${entryKey(place)}:${b.text}`}
            text={b.text}
            look={{
              tone: "struck",
              className: "outline-none",
              aside: (
                <>
                  <span className={quiet}>
                    <Button variant="ghost" size="sm" className="h-6" detail="Shows it on this resume again." note="Free" onClick={() => mark(b.text, place, null, "hidden")}>
                      Show
                    </Button>
                    <Button variant="ghost" size="sm" className="h-6" detail={REMOVE} note={FREE_UNDO} onClick={() => drop(b.text, place)}>
                      Remove
                    </Button>
                  </span>
                  <StatusTag tone="neutral">Hidden</StatusTag>
                </>
              ),
            }}
          />
        ))}
        {proposed.map(({ l, i }) => {
          const set = (state: "added" | "skipped" | null, reason?: string) => void setLine({ id, index: i, state, ...(reason ? { reason } : {}) }).catch(failed);
          const look: LineLook =
            l.state === "skipped"
              ? {
                  tone: "struck",
                  aside: (
                    <>
                      <span className={quiet}>
                        <Button variant="ghost" size="sm" className="h-6" detail="Brings the line back, to add or skip." note="Free" onClick={() => set(null)}>
                          Undo
                        </Button>
                      </span>
                      <StatusTag tone="neutral">Skipped</StatusTag>
                    </>
                  ),
                }
              : {
                  tone: "added",
                  stack: true,
                  aside: (
                    <>
                      {peek({ text: l.text, factIds: l.factIds }, at)}
                      <Button variant="ghost" size="sm" className="h-6" detail="Adds this line to the resume. The rest stays as it is." note="Free · Undo from the line" onClick={() => set("added")}>
                        Add
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6"
                        detail="Leaves it off. What it’s built on isn’t proposed again for this resume unless you change it."
                        note="Free"
                        onClick={() => {
                          set("skipped");
                          setWhy(i);
                        }}
                      >
                        Skip
                      </Button>
                    </>
                  ),
                };
          return (
            <Fragment key={`a:${i}`}>
              <Line text={l.text} look={look} />
              {why === i && (
                <li className="px-1.5 py-1">
                  <ReasonField
                    picks={["Not for this resume", "Already covered", "Wording"]}
                    onDone={({ reason }) => {
                      setWhy(null);
                      if (reason) set("skipped", reason);
                    }}
                  />
                </li>
              )}
            </Fragment>
          );
        })}
        {adding && addRow(at)}
      </>
    );
  };
  return <><WordingReview id={id} doc={written} stories={stories} /><Page doc={arranged.doc} small={small} parts={{ contact: <ContactBlock contact={contact} small={small} />, line, order: preview, skill, after, summary, folded: foldedLine(arranged.folds, written) }} /></>;
}

// Words edited where they're shown: the field takes focus at the end of the text; Enter or Save saves, Esc cancels.
function WordsEditor({ label, initial, rows, onSave, onDone }: { label: string; initial: string; rows: number; onSave: (value: string) => Promise<unknown>; onDone: () => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submit = () => {
    if (value.trim() === initial.trim()) return onDone();
    setSaving(true);
    onSave(value.trim())
      .then(onDone)
      .catch((e: unknown) => setError(e instanceof ConvexError ? String(e.data) : "Couldn’t save that."))
      .finally(() => setSaving(false));
  };
  return (
    <div className="flex flex-col gap-2">
      <Field label={label} hint="Your words, on this resume only. It stays built on the same passages." error={error} className="[&>label]:sr-only">
        {(p) => (
          <Textarea
            {...p}
            autoFocus
            rows={rows}
            value={value}
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            onChange={(e) => {
              setValue(e.target.value);
              setError(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onDone();
              }
            }}
          />
        )}
      </Field>
      <span className="flex items-center gap-1">
        <Button size="sm" loading={saving} loadingLabel="Saving" detail="Saves your words on this resume. Its PDF, Word and Google Doc follow." note="Free · Undo with U" onClick={submit}>
          Save
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </span>
    </div>
  );
}
