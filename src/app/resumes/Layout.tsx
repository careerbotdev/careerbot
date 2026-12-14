"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { type Entry, LENGTHS, type ResumeDoc, type ResumeLayout, type ResumeLength, breakLine, mergeLayout } from "../../../convex/resumeDoc";
import type { Voice as VoiceLevel } from "../../../convex/writingGuides";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { Input } from "@/components/Field";
import { Menu, type MenuEntry } from "@/components/Menu";
import { Popover } from "@/components/Popover";
import { SegmentedControl } from "@/components/SegmentedControl";
import { StatusTag } from "@/components/StatusTag";
import { Switch } from "@/components/Switch";
import { toast } from "@/components/Toast";
import { useSmall } from "@/components/useSmall";
import { aboutUsd } from "../costs";
import { type Level, placementWords, type Titles, titleChoices, useArrangement } from "./arrangement";
import { StyleReference } from "./StyleReference";
import { EXPLAIN, type ResumeData, VOICE_ABOUT, VOICE_HONESTY, VOICE_ORDER, VOICES, day } from "./words";

// Layout: how this resume shows, or the default for every resume. Length and voice (the next version's target), each
// role's title, fold and whether it shows (a career break with or without its reason), and the projects and skills on it.
// Every choice applies at once and leaves the written resume as it is; "Use the default" puts this resume back.

export type LayoutInput = {
  id: Id<"resumes">;
  doc: ResumeDoc;
  settings: ResumeLayout;
  layout: ResumeLayout | null;
  titles: Titles;
  level: Exclude<Level, "record">;
  directionId: Id<"items"> | null;
  // How long the next version is written: its own length, or the default. Null for a tailored resume (it follows its
  // direction's).
  length: { own: ResumeLength | null; record: ResumeLength } | null;
  // The voice the next version is written in, the same way, with the example of each voice from their record.
  voice: (ResumeData["voice"] & ResumeData["voiceExample"]) | null;
  // Every approved skill, tool and certification in their record, to add beyond the ones the resume was written with.
  skills: ResumeData["skills"];
  // Every approved project in their record.
  projects: ResumeData["projects"];
  // Every approved education entry in their record.
  education?: ResumeData["education"];
};

const failed = (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t save that choice.", icon: "failed" });
const name = (e: Entry) => (e.break ? e.title : `${e.title}, ${e.employer}`);

export function LayoutPane(input: LayoutInput) {
  const [scope, setScope] = useState<"this" | "default">("this");
  const every = scope === "default";
  return (
    <div className="-mx-4 flex flex-col gap-3.5 pt-1">
      <Group label="Applies to">
        <SegmentedControl
          label="Applies to"
          hideLabel
          value={scope}
          onChange={setScope}
          options={[
            { value: "this", label: "This resume" },
            { value: "default", label: "Default for every resume" },
          ]}
        />
      </Group>
      {input.length && <Length directionId={input.directionId} length={input.length} every={every} />}
      {input.voice && <Voice directionId={input.directionId} voice={input.voice} every={every} />}
      {input.voice && <StyleReference directionId={input.directionId} every={every} currentLength={input.length ? (every ? input.length.record : (input.length.own ?? input.length.record)) : undefined} />}
      <Highlights {...input} every={every} />
      <Roles {...input} every={every} />
      <Projects {...input} every={every} />
      <EducationSection {...input} every={every} />
      <Skills {...input} every={every} />
    </div>
  );
}

function Group({ label, count, aside, children }: { label: string; count?: number; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 px-4 pb-4">
      <div className="flex min-h-5 items-center gap-2">
        <h3 className="text-label leading-label font-medium text-text">{label}</h3>
        {count !== undefined && <span className="text-label leading-label text-muted tabular-nums">{count}</span>}
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

// "Set here · Use the default", or "Same as default".
function Inherit({ own, onReset }: { own: boolean; onReset: () => void }) {
  if (!own) return <span className="text-label leading-label text-muted">Same as default</span>;
  return (
    <span className="flex items-center gap-1.5 text-label leading-label">
      <span className="text-muted">Set here ·</span>
      <button type="button" onClick={onReset} className="rounded-sm font-medium text-text underline decoration-border underline-offset-3 hover:decoration-text">
        Use the default
      </button>
    </span>
  );
}

function Length({ directionId, length, every }: { directionId: Id<"items"> | null; length: NonNullable<LayoutInput["length"]>; every: boolean }) {
  const setLength = useMutation(api.resume.setLength);
  const setRecordLength = useMutation(api.resume.setRecordLength);
  const scope = directionId ? { directionId } : {};
  const value = every ? length.record : (length.own ?? length.record);
  return (
    <Group label="Length">
      <div className="flex flex-wrap items-center gap-2.5">
        <SegmentedControl
          label="Length"
          hideLabel
          value={value}
          onChange={(l) => void (every ? setRecordLength({ length: l }) : setLength({ ...scope, length: l })).catch(failed)}
          options={(Object.keys(LENGTHS) as ResumeLength[]).map((l) => ({ value: l, label: LENGTHS[l] }))}
        />
        {!every && <Inherit own={length.own !== null} onReset={() => void setLength({ ...scope, length: null }).catch(failed)} />}
      </div>
      <span className="text-label leading-label text-muted">For the next version written.</span>
    </Group>
  );
}

// Voice: Plain or Confident, what it does, and one passage of their stories written at every level beside the passage
// as they wrote it (the level chosen marked). On a phone, only the passage and the level chosen.
function Voice({ directionId, voice, every }: { directionId: Id<"items"> | null; voice: NonNullable<LayoutInput["voice"]>; every: boolean }) {
  const setVoice = useMutation(api.resume.setVoice);
  const setRecordVoice = useMutation(api.resume.setRecordVoice);
  const writeExample = useMutation(api.resume.voiceExample);
  const costs = useQuery(api.estimates.costs, {});
  const small = useSmall();
  const scope = directionId ? { directionId } : {};
  const value = every ? voice.record : (voice.own ?? voice.record);
  const amount = aboutUsd(costs?.voiceExample) ?? "Uses your AI budget";
  const writing = voice.last?.status === "queued" || voice.last?.status === "running";
  const example = voice.example;
  const write = () =>
    void writeExample({}).then(
      (jobId) => toast(jobId ? { message: "Writing an example of each voice", icon: "running" } : { message: "An example is being written. Try again when it’s done.", icon: "failed" }),
      (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t start.", icon: "failed" }),
    );
  const levels = small ? [value] : VOICE_ORDER;
  return (
    <Group
      label="Voice"
      aside={
        !every && voice.own ? (
          <span className="flex items-center gap-1.5 text-label leading-label">
            <span className="text-muted">Default: {VOICES[voice.record].label} ·</span>
            <button type="button" onClick={() => void setVoice({ ...scope, voice: null }).catch(failed)} className="rounded-sm font-medium text-text underline decoration-border underline-offset-3 hover:decoration-text">
              Use the default
            </button>
          </span>
        ) : undefined
      }
    >
      <SegmentedControl
        label="Voice"
        hideLabel
        value={value}
        onChange={(x: VoiceLevel) => void (every ? setRecordVoice({ voice: x }) : setVoice({ ...scope, voice: x })).catch(failed)}
        options={VOICE_ORDER.map((x) => ({ value: x, label: VOICES[x].label }))}
      />
      <p className="pt-1 text-body-sm leading-body-sm text-text">{VOICES[value].line}</p>
      <p className="text-body-sm leading-body-sm text-muted">{VOICE_ABOUT}</p>
      <div className="flex min-h-5 items-center gap-2 pt-2">
        <h4 className="text-label leading-label font-medium text-text">Example from your record</h4>
        <span className="flex-1" />
        {example && <span className="text-label leading-label text-muted">Written {day(example.at)} ·</span>}
        <Button variant="ghost" size="sm" loading={writing} loadingLabel="Writing" reason={voice.last?.status === "paused" ? "An example is paused. See Activity." : undefined} detail={EXPLAIN.voiceExample} note={`${amount}. From your AI budget`} onClick={write}>
          {example ? "Preview again" : "Preview voice"}
        </Button>
      </div>
      {voice.last?.status === "paused" && <p className="text-body-sm leading-body-sm text-muted">Example paused. {voice.last.error}</p>}
      {voice.last?.status === "failed" && <p className="text-body-sm leading-body-sm text-muted">The last try failed: {voice.last.error}</p>}
      {example && (
        <div className="flex flex-col overflow-hidden rounded-sm border">
          <div className="flex flex-col gap-0.5 bg-subtle px-3 py-2">
            <span className="text-label leading-label text-muted">{example.narrativeId ? "From your story" : "Your fact, as written"}</span>
            <span className="text-body-sm leading-body-sm text-text">{example.fact}</span>
          </div>
          {levels.map((x) => (
            <div key={x} className={`flex flex-col gap-0.5 border-t px-3 py-2 ${x === value ? "shadow-[inset_2px_0_0_var(--color-steel)]" : ""}`}>
              <span className="flex items-center gap-1.5 text-label leading-label font-medium text-text">
                {VOICES[x].label}
                {x === voice.record && !small && <span className="font-normal text-muted">Default</span>}
              </span>
              <span className="text-body-sm leading-body-sm text-text">{example[x]}</span>
            </div>
          ))}
        </div>
      )}
      <p className="pt-1 text-body-sm leading-body-sm text-muted">{VOICE_HONESTY}</p>
    </Group>
  );
}

function Roles({ id, doc, settings, layout, titles, level, every }: LayoutInput & { every: boolean }) {
  const a = useArrangement({ id, doc, settings, layout, level: every ? "record" : level });
  // Titles on the base resume are the default for every resume, so they're chosen in either scope there.
  const titled = !every || level === "base";
  const t = useArrangement({ id, doc, settings, layout, level });
  const [typing, setTyping] = useState<{ roleKey: string; text: string } | null>(null);
  const entries = doc.experience.filter((e) => e.roleKey);
  const differing = every ? [] : entries.filter((e) => Object.values(a.differs(e.roleKey!)).some(Boolean));
  const reset = () =>
    differing.forEach((e) => {
      const d = a.differs(e.roleKey!);
      if (d.placement) a.resetPlacement(e.roleKey!);
      if (d.title) a.resetTitle(e.roleKey!);
    });
  return (
    <Group label="Roles" count={entries.filter((e) => !e.break).length} aside={differing.length > 0 && <Inherit own onReset={reset} />}>
      <ul className="flex flex-col border-b">
        {entries.map((e) => {
          const roleKey = e.roleKey!;
          const eff = a.effOf(roleKey);
          const into = a.folds.find((f) => f.roleKey === roleKey)?.into;
          const shown = !eff?.hidden;
          const fold = (to: "previous" | "next") => {
            const target = a.foldTarget(roleKey, to);
            return target
              ? [{ label: `Fold into ${to === "previous" ? "the role before" : "the role after"}`, hint: target.employer || target.title, checked: into === target, onSelect: () => a.place(roleKey, { fold: { into: to, bullets: eff?.fold?.bullets ?? "move" } }) }]
              : [];
          };
          const placement: MenuEntry[] = [
            ...fold("previous"),
            ...fold("next"),
            ...(into
              ? [
                  { label: "Don’t fold", detail: "Shows this role on its own again.", note: "Free", onSelect: () => a.place(roleKey, { fold: undefined, hidden: eff?.hidden, showReason: eff?.showReason }) },
                  ...(e.bullets.length
                    ? [
                        { label: "Keep its lines", checked: eff?.fold?.bullets !== "drop", onSelect: () => a.place(roleKey, { fold: { into: eff!.fold!.into, bullets: "move" } }) },
                        { label: "Leave its lines out", checked: eff?.fold?.bullets === "drop", onSelect: () => a.place(roleKey, { fold: { into: eff!.fold!.into, bullets: "drop" } }) },
                      ]
                    : []),
                ]
              : []),
            shown
              ? { label: "Leave this role out", icon: "setAside", detail: "Takes this role off. It stays listed here, to show again.", note: "Free · Undo from this menu", onSelect: () => a.place(roleKey, { hidden: true }) }
              : { label: "Show this role", icon: "undo", detail: "Puts this role back on.", note: "Free", onSelect: () => a.place(roleKey, {}) },
          ];
          if (e.break)
            return (
              <li key={roleKey} className="flex items-center gap-2 border-t py-2 pr-2 pl-6">
                <span className="min-w-0 flex-1 truncate text-body-sm leading-body-sm text-muted">{breakLine({ ...e, reason: undefined })}</span>
                {e.reason && shown && !into && (
                  <span className="flex items-center gap-2">
                    <span className="text-label leading-label text-muted">Show reason</span>
                    <Switch label={`Show the reason for ${e.title}`} hideLabel checked={!!eff?.showReason} onChange={(on) => a.place(roleKey, { showReason: on || undefined })} />
                  </span>
                )}
                {!shown && <StatusTag tone="neutral">Left out</StatusTag>}
                <Menu label={`${e.title} on resumes`} items={placement} />
              </li>
            );
          const c = titleChoices(t, e, titles);
          const titleItems: MenuEntry[] = titled
            ? [
                { group: `Title on resumes · ${e.employer}` },
                { label: c.official, hint: "Official title", checked: c.mode === "official", onSelect: () => t.title(roleKey, { title: "official" }) },
                ...c.candidates.map((x, i) => ({ label: x.text, hint: x.from, checked: c.mode === "translated" && c.at === i, onSelect: () => t.title(roleKey, { title: "translated", translated: x.text, source: x.source }) })),
                ...c.candidates.map((x, i) => ({ label: `${x.text} (${c.official})`, hint: "Both", checked: c.mode === "both" && c.at === i, onSelect: () => t.title(roleKey, { title: "both", translated: x.text, source: x.source }) })),
                { label: "Type a title", icon: "edit", detail: "Opens a field to write the title yourself.", note: "Free", onSelect: () => setTyping({ roleKey, text: t.effOf(roleKey)?.translated ?? "" }) },
                "separator",
              ]
            : [];
          const shownTitle = t.shown.experience.find((x) => x.roleKey === roleKey)?.title ?? (into ? (t.effOf(roleKey)?.translated ?? e.title) : e.title);
          const sourceWord = c.mode === "official" ? "official title" : c.source === "you" ? "your title" : "suggested title";
          return (
            <li key={roleKey} className="flex flex-col border-t">
              <div className="flex items-center gap-2 py-[7px] pr-2 pl-0.5">
                <Checkbox label={`Show ${name(e)}`} hideLabel checked={shown} onChange={(on) => a.place(roleKey, on ? { fold: eff?.fold ?? undefined } : { hidden: true })} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={`truncate text-body-sm leading-body-sm font-medium ${shown ? "text-text" : "text-muted"}`}>{shownTitle}</span>
                  <span className="truncate text-label leading-label text-muted">
                    {e.employer} · {sourceWord}
                  </span>
                </span>
                {into && <StatusTag tone="info">Folded into {into.employer || into.title}</StatusTag>}
                {!shown && <StatusTag tone="neutral">Left out</StatusTag>}
                <Menu label={`${e.employer} on resumes`} items={[...titleItems, ...placement]} trigger={<Button variant="ghost" size="sm" iconOnly icon="expand" aria-label={`Title and fold for ${name(e)}`} />} />
              </div>
              {!every && a.differs(roleKey).placement && (
                <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-1.5 pb-3 pl-7 text-body-sm leading-body-sm">
                  <span className="text-muted">This resume</span>
                  <span className="text-text">{placementWords(eff)}</span>
                  <StatusTag tone="neutral">Used</StatusTag>
                  <span className="text-muted">Your record</span>
                  <span className="col-span-2 text-text">{placementWords(a.lowerOf(roleKey))}</span>
                  <span className="col-span-3 pt-1">
                    <Button
                      size="sm"
                      detail="Drops this resume’s own setting for this role and uses your record’s."
                      note="Free · Undo with U"
                      onClick={() => {
                        const was = { fold: eff?.fold ?? undefined, hidden: eff?.hidden, showReason: eff?.showReason };
                        a.resetPlacement(roleKey);
                        toast({ message: `Using your record’s for ${name(e)}`, icon: "done", action: { label: "Undo", key: "U", run: () => a.place(roleKey, was) } });
                      }}
                    >
                      Use your record’s
                    </Button>
                  </span>
                </div>
              )}
              {typing?.roleKey === roleKey && (
                <form
                  className="flex items-center gap-2 pb-2 pl-6"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    if (!typing.text.trim()) return;
                    t.title(roleKey, { title: "translated", translated: typing.text.trim(), source: "you" });
                    setTyping(null);
                  }}
                >
                  <Input aria-label={`Title for ${e.employer}`} autoFocus value={typing.text} onChange={(ev) => setTyping({ roleKey, text: ev.target.value })} onKeyDown={(ev) => ev.key === "Escape" && setTyping(null)} />
                  <Button type="submit" size="sm" disabled={!typing.text.trim()} detail="Shows the role under the title you typed." note="Free · Change it from the same menu">
                    Save
                  </Button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </Group>
  );
}

function Projects({ id, doc, settings, layout, every, projects: record }: LayoutInput & { every: boolean }) {
  const setProject = useMutation(api.resume.setProject);
  const setDefault = useMutation(api.resume.setProjectPresentation);
  // The ones written on this version, then any other approved project (it shows once the resume is written again).
  const projects: { projectKey: string; name: string }[] = [...(doc.projects ?? []), ...record.filter((p) => !doc.projects?.some((q) => q.projectKey === p.projectKey))];
  const unwritten = (key: string) => !doc.projects?.some((p) => p.projectKey === key);
  if (!projects.length) return null;
  const merged = every ? settings : mergeLayout(settings, layout);
  const out = new Set((merged.projects ?? []).filter((p) => p.hidden).map((p) => p.projectKey));
  const short = new Set((mergeLayout(settings, layout).projects ?? []).filter((p) => p.condensed).map((p) => p.projectKey));
  const outOnRecord = new Set((settings.projects ?? []).filter((p) => p.hidden).map((p) => p.projectKey));
  const own = !every && (layout?.projects ?? []).some((p) => p.hidden !== undefined && p.hidden !== outOnRecord.has(p.projectKey));
  const set = (projectKey: string, hidden: boolean | null) => void (every ? setDefault({ projectKey, hidden: !!hidden }) : setProject({ id, projectKey, hidden })).catch(failed);
  const shorten = (projectKey: string, condensed: boolean) => void setProject({ id, projectKey, hidden: out.has(projectKey) === outOnRecord.has(projectKey) ? null : out.has(projectKey), condensed }).catch(failed);
  const shown = projects.filter((p) => !out.has(p.projectKey));
  // A checklist that stays open: each project on or off, and on this resume, full or one line.
  return (
    <Group label="Projects">
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body-sm leading-body-sm text-text">{shown.length ? shown.filter((p) => !unwritten(p.projectKey)).map((p) => (short.has(p.projectKey) ? `${p.name} (one line)` : p.name)).join(", ") : "None on this resume"}</span>
          {own && <Inherit own onReset={() => projects.forEach((p) => set(p.projectKey, null))} />}
        </span>
        <Popover title="Choose projects" showTitle align="end" width={320} trigger={<Button variant="outline" size="sm">Choose</Button>}>
          <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.projectKey} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <Checkbox label={p.name} checked={!out.has(p.projectKey)} onChange={(on) => set(p.projectKey, !on)} />
                  {unwritten(p.projectKey) && !out.has(p.projectKey) && <span className="block pl-6 text-label leading-label text-muted">Shows when you write again</span>}
                </span>
                {!every && !out.has(p.projectKey) && !unwritten(p.projectKey) && (
                  <SegmentedControl
                    label={`How ${p.name} shows`}
                    hideLabel
                    value={short.has(p.projectKey) ? "line" : "full"}
                    onChange={(v) => shorten(p.projectKey, v === "line")}
                    options={[
                      { value: "full", label: "Full" },
                      { value: "line", label: "One line" },
                    ]}
                  />
                )}
              </li>
            ))}
          </ul>
          <p className="pt-2 text-label leading-label text-muted">A project left off still adds its skills: choose them under Skills.</p>
        </Popover>
      </div>
    </Group>
  );
}

function Highlights({ id, doc, settings, layout, every }: LayoutInput & { every: boolean }) {
  const setHighlights = useMutation(api.resume.setHighlights);
  const setDefault = useMutation(api.resume.setHighlightsPresentation);
  const recordHidden = !!settings.hideHighlights;
  const hidden = every ? recordHidden : !!(layout?.hideHighlights ?? recordHidden);
  const own = !every && layout?.hideHighlights !== undefined && layout.hideHighlights !== recordHidden;
  const toggle = (show: boolean) => void (every ? setDefault({ hidden: !show }) : setHighlights({ id, hidden: !show })).catch(failed);
  return (
    <Group label="Highlights" aside={own && <Inherit own onReset={() => void setHighlights({ id, hidden: null }).catch(failed)} />}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-body-sm leading-body-sm text-text">Show Highlights under Summary</span>
        <Switch label="Show Highlights" hideLabel checked={!hidden} onChange={toggle} />
      </div>
      {!hidden && !doc.highlights?.length && (
        <span className="text-label leading-label text-muted">Shows on the next version written.</span>
      )}
    </Group>
  );
}

function EducationSection({ id, doc, settings, layout, every, education: record = [] }: LayoutInput & { every: boolean }) {
  const setEducation = useMutation(api.resume.setEducation);
  const setDefault = useMutation(api.resume.setEducationPresentation);
  const entries = [
    ...(doc.education ?? []).map((e) => ({ educationKey: e.educationKey, school: e.school })),
    ...record.filter((e) => !doc.education?.some((x) => x.educationKey === e.educationKey)),
  ];
  if (!entries.length) return null;
  const recordHidden = !!settings.hideEducation;
  const sectionHidden = every ? recordHidden : !!(layout?.hideEducation ?? recordHidden);
  const merged = every ? settings : mergeLayout(settings, layout);
  const out = new Set((merged.education ?? []).filter((e) => e.hidden).map((e) => e.educationKey));
  const outOnRecord = new Set((settings.education ?? []).filter((e) => e.hidden).map((e) => e.educationKey));
  const ownSection = !every && layout?.hideEducation !== undefined && layout.hideEducation !== recordHidden;
  const ownEntry = !every && (layout?.education ?? []).some((e) => e.hidden !== undefined && e.hidden !== outOnRecord.has(e.educationKey));
  const setEntry = (educationKey: string, hidden: boolean | null) =>
    void (every ? setDefault({ educationKey: educationKey as Id<"items">, hidden: !!hidden }) : setEducation({ id, educationKey, hidden })).catch(failed);
  const setSection = (hidden: boolean | null) =>
    void (every ? setDefault({ hidden: !!hidden }) : setEducation({ id, hidden })).catch(failed);
  const shown = sectionHidden ? [] : entries.filter((e) => !out.has(e.educationKey));
  return (
    <Group
      label="Education"
      aside={
        (ownSection || ownEntry) && (
          <Inherit
            own
            onReset={() => {
              if (ownSection) setSection(null);
              entries.forEach((e) => setEntry(e.educationKey, null));
            }}
          />
        )
      }
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-body-sm leading-body-sm text-text">Show Education section</span>
        <Switch label="Show Education section" hideLabel checked={!sectionHidden} onChange={(show) => setSection(!show)} />
      </div>
      {!sectionHidden && entries.length > 1 && (
        <div className="flex items-center gap-2 pt-1">
          <span className="min-w-0 flex-1 text-body-sm leading-body-sm text-muted">
            {shown.length ? shown.map((e) => e.school).join(", ") : "None on this resume"}
          </span>
          <Popover title="Choose education" showTitle align="end" width={320} trigger={<Button variant="outline" size="sm" detail="Choose which education entries appear on this resume." note="Free">Choose</Button>}>
            <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto">
              {entries.map((e) => (
                <li key={e.educationKey}>
                  <Checkbox label={e.school} checked={!out.has(e.educationKey)} onChange={(on) => setEntry(e.educationKey, !on)} />
                </li>
              ))}
            </ul>
          </Popover>
        </div>
      )}
    </Group>
  );
}

function Skills({ id, doc, settings, layout, every, skills: record }: LayoutInput & { every: boolean }) {
  const setSkill = useMutation(api.resume.setSkill);
  const setDefault = useMutation(api.resume.setSkillPresentation);
  const [find, setFind] = useState("");
  const written = new Set(doc.skills.flatMap((g) => g.keys ?? []));
  const outOf = (l: ResumeLayout | null) => new Set((l?.skills ?? []).filter((k) => k.hidden).map((k) => k.key));
  const merged = mergeLayout(settings, layout);
  const out = every ? outOf(settings) : outOf(merged);
  // Added from the record to this resume (not among the ones it was written with).
  const added = new Set((merged.skills ?? []).filter((k) => k.hidden === false && !written.has(k.key)).map((k) => k.key));
  const on = (key: string) => (written.has(key) ? !out.has(key) : added.has(key));
  const own = !every && (layout?.skills ?? []).some((k) => k.hidden !== undefined && (written.has(k.key) ? k.hidden !== outOf(settings).has(k.key) : true));
  const set = (key: string, hidden: boolean | null) => void (every ? setDefault({ key: key as Id<"items">, hidden: !!hidden }) : setSkill({ id, key, hidden })).catch(failed);
  // Every approved one, by its group, those on the resume first; in Default for every resume, only the ones written.
  const list = (every ? record.filter((s) => written.has(s.id)) : record).filter((s) => !find.trim() || s.name.toLowerCase().includes(find.trim().toLowerCase()));
  const groups = [...new Set(list.map((s) => s.group ?? "Skills"))];
  const count = record.filter((s) => on(s.id)).length;
  if (!record.length) return null;
  return (
    <Group label="Skills">
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body-sm leading-body-sm text-text">
            {count} of {record.length} in your record {every ? "on every resume" : "on this resume"}
          </span>
          {own && <Inherit own onReset={() => [...(layout?.skills ?? [])].forEach((k) => set(k.key, null))} />}
        </span>
        <Popover title="Choose skills" showTitle align="end" width={340} trigger={<Button variant="outline" size="sm">Choose skills</Button>}>
          <div className="flex flex-col gap-2">
            <Input aria-label="Find a skill" placeholder="Find a skill" value={find} onChange={(e) => setFind(e.target.value)} />
            <div className="flex max-h-96 flex-col gap-3 overflow-y-auto">
              {groups.map((g) => (
                <div key={g} className="flex flex-col gap-1">
                  <span className="text-label leading-label font-medium text-muted">{g}</span>
                  {list
                    .filter((s) => (s.group ?? "Skills") === g)
                    .sort((a, b) => Number(on(b.id)) - Number(on(a.id)))
                    .map((s) => (
                      <Checkbox key={s.id} label={s.name} checked={on(s.id)} onChange={(yes) => set(s.id, written.has(s.id) ? !yes : yes ? false : null)} />
                    ))}
                </div>
              ))}
            </div>
          </div>
        </Popover>
      </div>
    </Group>
  );
}
