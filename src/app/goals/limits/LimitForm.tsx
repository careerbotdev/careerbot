"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { CONDITION_LABELS, CONDITIONS, LIMIT_BUCKETS, type LimitBucket, RULE_FIELDS, type RuleField, cap, cleanRule, countryName, countryNameList } from "../../../../convex/limitBuckets";
import { Button } from "@/components/Button";
import { ErrorLine, Field, Input, Textarea } from "@/components/Field";
import { MultiSelect } from "@/components/MultiSelect";
import { NumberField } from "@/components/NumberField";
import { Popover } from "@/components/Popover";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Select } from "@/components/Select";
import { toast } from "@/components/Toast";
import { useBar } from "../../shell/ShellContext";
import { inlineLink, Notice } from "../ui";
import { KEEP_BOTH_WORDS } from "./Clash";
import { LimitEffect } from "./LimitEffect";
import { type Clash, clashName, clashWhy, clashWith, conditionsOf, type Effects, firmnessWords, type Limit, ruleFieldRows, scopeWords } from "./words";

// One form for a limit, to change it (Save and approve) or to add one (its kind first): the sentence, how firm, the
// directions it applies to, its rule's fields, when it holds, and what it would do with these values, counted as you
// go. ⌘↵ saves, Esc cancels. `focus` puts the cursor in one rule field (a value clicked in the Rule section).

type Firmness = "firm" | "preference";
const FIRMNESS = [
  { value: "firm" as const, label: "Firm" },
  { value: "preference" as const, label: "Preference" },
];
const KINDS = Object.entries(LIMIT_BUCKETS).map(([value, label]) => ({ value: value as LimitBucket, label }));
// Every country once, by its English name.
const COUNTRIES = [...new Map(countryNameList().map(([, code]) => [code, { value: code, label: countryName(code) }])).values()].sort((a, b) => a.label.localeCompare(b.label));

type FormProps = {
  target: { limit: Limit } | { kind: LimitBucket };
  limits: Limit[];
  directions: string[];
  effects: Effects | undefined;
  focus: string | null;
  small: boolean;
  onSaved: (id: Id<"items">) => void;
  onCancel: () => void;
};

export function LimitForm({ target, limits, directions, effects, focus, small, onSaved, onCancel }: FormProps) {
  const limit = "limit" in target ? target.limit : null;
  const kind = "limit" in target ? target.limit.data.kind : target.kind;
  const updateLimit = useMutation(api.goals.updateLimit);
  const addLimit = useMutation(api.goals.addLimit);
  const rule = useRuleDraft(kind, (limit?.data.rule ?? {}) as Record<string, unknown>);
  const [value, setValue] = useState(limit?.data.value ?? "");
  // New limits default to Preference so adding one never silently hides roles until the user opts into Firm.
  const [firm, setFirm] = useState<Firmness>(limit ? (limit.data.firm === true ? "firm" : "preference") : "preference");
  const [scope, setScope] = useState<string[]>(limit?.data.appliesTo ?? []);
  const [when, setWhen] = useState<string[]>(limit ? conditionsOf(limit.data) : []);
  const [scopeOpen, setScopeOpen] = useState(() => !!(limit?.data.appliesTo?.length || (limit && conditionsOf(limit.data).length)));
  const [error, setError] = useState<{ on: "value" | "form"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // What these values would do, asked again a moment after they stop changing.
  const built = rule.build();
  const draft = { ...(limit ? { id: limit.id } : {}), kind, firm: firm === "firm", rule: cleanRule(kind, built), appliesTo: scope, when };
  const key = JSON.stringify(draft);
  const [asked, setAsked] = useState(key);
  useEffect(() => {
    const t = window.setTimeout(() => setAsked(key), 400);
    return () => window.clearTimeout(t);
  }, [key]);
  const probe = useQuery(api.goals.effects, !limit && !draft.rule ? "skip" : { draft: JSON.parse(asked) as typeof draft });
  const now = limit ? effects?.limits.find((l) => l.id === limit.id)?.fails : undefined;
  const clash = clashWith(limits, { id: limit?.id, kind, appliesTo: scope, when, rule: draft.rule });
  const showScope = scopeOpen || !!clash || scope.length > 0 || when.length > 0;
  const scopeSummary = `${scopeWords(scope)} · ${when.length ? when.map((c) => CONDITION_LABELS[c as (typeof CONDITIONS)[number]]).join(", ") : "Always"}`;
  // Keep both, chosen here: saved with the limit, so the pair isn't marked as clashing (goals.keepBoth).
  const [keepWith, setKeepWith] = useState<Id<"items"> | null>(null);
  const keepBoth = useMutation(api.goals.keepBoth);

  const save = () => {
    if (saving) return;
    const given = Object.keys(built).length > 0;
    if (!value.trim() && (limit || !given)) {
      setError({ on: "value", text: "Say what the limit is." });
      return;
    }
    setError(null);
    setSaving(true);
    const done = limit
      ? updateLimit({ id: limit.id, value, firm: firm === "firm", rule: built, appliesTo: scope, when }).then(() => limit.id)
      : addLimit({ kind, value, firm: firm === "firm", ...(given ? { rule: built } : {}), appliesTo: scope, when });
    void done.then(async (id) => {
      if (clash && keepWith === clash.limit.id) await keepBoth({ id, with: clash.limit.id, kept: true });
      toast({ message: limit ? "Saved and approved" : "Added and approved", icon: "approve" });
      onSaved(id);
    }, (e: unknown) => {
      setSaving(false);
      setError({ on: "form", text: e instanceof ConvexError ? String(e.data) : "Couldn’t save that. Check the rule’s values." });
    });
  };

  // ⌘↵ saves from anywhere in the form, caught before a list inside it would take Enter as a pick. Esc cancels unless a
  // list or menu inside the form took it first to close itself.
  const latest = useRef({ save, onCancel });
  useEffect(() => {
    latest.current = { save, onCancel };
  });
  useEffect(() => {
    const onSave = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current.save();
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target instanceof Element && e.target.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]"))) return;
      e.preventDefault();
      latest.current.onCancel();
    };
    window.addEventListener("keydown", onSave, true);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("keydown", onSave, true);
      window.removeEventListener("keydown", onEsc);
    };
  }, []);

  useEffect(() => {
    const box = root.current;
    const at = focus ? box?.querySelector(`[data-field="${focus}"]`) : null;
    const target = (at ?? box)?.querySelector<HTMLElement>("textarea, input, button");
    target?.focus();
    at?.scrollIntoView({ block: "center" });
    // Only as the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const label = limit ? "Save and approve" : "Add and approve";
  const detail = limit ? "Saves your changes and approves the limit as it reads now." : "Adds the limit, approved, and filters roles by it from now on.";
  const ruleUnchanged = !!limit && JSON.stringify(draft.rule ?? null) === JSON.stringify(limit.data.rule ?? null);
  const sentenceEdited = !!limit && ruleUnchanged && value.trim() !== limit.data.value;
  const parsesFromWords = !limit && Object.keys(built).length === 0;
  const note = limit
    ? sentenceEdited
      ? "Under $0.01 from your AI budget if auto-update is on"
      : "Free"
    : parsesFromWords
      ? "Under $0.01 from your AI budget to read the rule · Undo by deleting it"
      : "Free · Undo by deleting it";
  useBar(
    small
      ? {
          kind: "actions",
          actions: (
            <>
              <Button size="lg" onClick={onCancel}>
                Cancel
              </Button>
              <Button size="lg" variant="primary" className="flex-1" loading={saving} loadingLabel="Saving" detail={detail} note={note} onClick={save}>
                {label}
              </Button>
            </>
          ),
        }
      : null,
  );

  return (
    <div ref={root} className="flex flex-col gap-5">
      <Field label="Limit" error={error?.on === "value" ? error.text : undefined} hint={limit ? undefined : "In your words. Leave it empty to word it from the rule’s values."}>
        {(p) => <Textarea rows={2} value={value} onChange={(e) => setValue(e.target.value)} {...p} />}
      </Field>
      <div className="flex flex-col gap-1.5">
        <SegmentedControl label="How firm" value={firm} onChange={setFirm} options={FIRMNESS} />
        <p className="text-body-sm leading-body-sm text-muted">{firmnessWords(kind, firm === "firm", draft.rule, when)}</p>
      </div>
      {clash && (
        <Notice
          tone="caution"
          title={`Clashes with ${clashName(clash.limit)}`}
          actions={
            <Button size="sm" {...KEEP_BOTH_WORDS} note="Free" aria-pressed={keepWith === clash.limit.id} onClick={() => setKeepWith(keepWith === clash.limit.id ? null : clash.limit.id)}>
              {keepWith === clash.limit.id ? "Keeping both" : "Keep both"}
            </Button>
          }
        >
          {clashFormWords(kind, clash, when, built)}
        </Notice>
      )}
      <RuleInputs r={rule} />
      <div className="flex flex-col gap-3 border-t pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2 text-body-sm leading-body-sm">
            <span className="font-medium text-text">Where this applies</span>
            <span className="text-muted">{scopeSummary}</span>
          </div>
          {!showScope && (
            <Button
              size="sm"
              variant="ghost"
              detail="Limit this rule to specific directions or only when changing industry or kind of work."
              note="Free"
              onClick={() => setScopeOpen(true)}
            >
              Change
            </Button>
          )}
        </div>
        {showScope && (
          <div className="flex flex-col gap-3">
            <MultiSelect label="Applies to" value={scope} onChange={setScope} options={[...new Set([...directions, ...scope])].map((d) => ({ value: d, label: d }))} empty="Every direction" />
            <p className="text-label leading-label text-muted">A direction-specific limit replaces your general limit of this kind for those directions.</p>
            <div className="max-w-sm">
              <MultiSelect label="Only when" value={when} onChange={setWhen} options={CONDITIONS.map((c) => ({ value: c, label: CONDITION_LABELS[c] }))} empty="Always" />
            </div>
          </div>
        )}
      </div>
      <div aria-live="polite" className="flex flex-col gap-2 border-t pt-4 text-body-sm leading-body-sm">
        <p className="font-medium text-text">With these values</p>
        {!limit && !draft.rule ? (
          <p className="text-muted">Set a rule to preview it, or save your sentence to have the rule read from it.</p>
        ) : asked === key && probe?.draft ? (
          <LimitEffect
            effects={probe}
            effect={probe.draft}
            firm={draft.firm}
            off={limit?.data.off}
            delta={
              <>
                {probe.draft.adds > 0 && <SeeDelta draft={JSON.parse(asked) as typeof draft} mode="adds" count={probe.draft.adds} label="See newly set aside" />}
                {probe.draft.restores > 0 && <SeeDelta draft={JSON.parse(asked) as typeof draft} mode="restores" count={probe.draft.restores} label="See brought back" />}
              </>
            }
          >
            {now !== undefined && `Now: ${now.toLocaleString("en-US")}`}
          </LimitEffect>
        ) : "Counting…"}
      </div>
      {error?.on === "form" && <ErrorLine>{error.text}</ErrorLine>}
      {!small && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" keys="⌘↵" loading={saving} loadingLabel="Saving" detail={detail} note={note} onClick={save}>
            {label}
          </Button>
          <Button keys="Esc" detail="Leaves the limit as it was." onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

// Preview the exact roles newly set aside or brought back by a draft change.
function SeeDelta({
  draft,
  mode,
  count,
  label,
}: {
  draft: { id?: Id<"items">; kind: string; firm: boolean; rule: Record<string, unknown> | null; appliesTo: string[]; when: string[] };
  mode: "adds" | "restores";
  count: number;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const list = useQuery(api.goals.hiddenBy, open ? { id: draft.id, draft, mode } : "skip");
  const title = mode === "adds" ? "Newly set aside by this change" : "Brought back by this change";
  return (
    <Popover
      title={title}
      showTitle
      open={open}
      onOpenChange={setOpen}
      align="end"
      width={360}
      trigger={
        <button type="button" className={`tap text-body-sm leading-body-sm text-text ${inlineLink}`}>
          {label}
        </button>
      }
    >
      {!list ? (
        <p className="text-body-sm leading-body-sm text-muted">Finding them…</p>
      ) : (
        <ul className="-mx-1 flex max-h-80 flex-col overflow-y-auto">
          {list.map((r) => (
            <li key={`${r.postingId}:${r.directionId ?? ""}`}>
              <Link
                href={`/pursuits?status=all&role=${r.postingId}${r.directionId ? `&direction=${r.directionId}` : ""}`}
                className="flex min-h-11 flex-col justify-center rounded-sm px-1 py-1.5 transition-colors duration-100 hover:bg-subtle md:min-h-9"
              >
                <span className="truncate text-body-sm leading-body-sm font-medium text-text">{r.title}</span>
                <span className="truncate text-body-sm leading-body-sm text-muted">{r.company}</span>
                <span className="text-body-sm leading-body-sm wrap-anywhere text-caution-text">{r.reason}</span>
              </Link>
            </li>
          ))}
          {list.length < count && <li className="px-1 pt-1.5 text-body-sm leading-body-sm text-muted">Showing the first {list.length} of {count}.</li>}
        </ul>
      )}
    </Popover>
  );
}

// Add a limit: its kind first, then the same form as Edit.
export function AddLimit(props: Omit<FormProps, "target" | "focus">) {
  const [kind, setKind] = useState<LimitBucket | undefined>();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex max-w-sm flex-col gap-1.5">
        <span className="text-label leading-label font-medium text-text">Kind</span>
        <Select label="Kind" placeholder="Choose a kind…" value={kind} onChange={setKind} options={KINDS} />
      </div>
      {kind ? <LimitForm key={kind} {...props} target={{ kind }} focus={null} /> : <KindOnly small={props.small} onCancel={props.onCancel} />}
    </div>
  );
}

// Before a kind is chosen: only the way out.
function KindOnly({ small, onCancel }: { small: boolean; onCancel: () => void }) {
  useBar(small ? { kind: "actions", actions: <Button size="lg" className="flex-1" onClick={onCancel}>Cancel</Button> } : null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  if (small) return null;
  return (
    <Button className="self-start" keys="Esc" onClick={onCancel}>
      Cancel
    </Button>
  );
}

// A rule's fields as they're edited, one typed value per field, starting from the rule saved; build() gives the rule
// (fields left empty are left out; a place keeps the coordinates it had).
type Draft = Record<string, string | number | null | string[]>;

type RuleDraft = { kind: string; fields: RuleField[]; draft: Draft; set: (key: string, x: Draft[string]) => void; build: () => Record<string, unknown> };

function useRuleDraft(kind: string, start: Record<string, unknown>): RuleDraft {
  const fields = useMemo(() => RULE_FIELDS[kind as LimitBucket] ?? [], [kind]);
  const [draft, setDraft] = useState<Draft>(() =>
    Object.fromEntries(
      fields.map((f) => {
        const x = start[f.key];
        if (f.type === "set" || f.type === "names" || f.type === "countries") return [f.key, Array.isArray(x) ? (x as string[]) : []];
        if (f.type === "number") return [f.key, typeof x === "number" ? x : null];
        if (f.type === "bool") return [f.key, typeof x === "boolean" ? String(x) : ""];
        if (f.type === "places") return [f.key, Array.isArray(x) ? (x as { place: string; miles?: number }[]).map((p) => (p.miles ? `${p.place} @ ${p.miles}` : p.place)).join("; ") : ""];
        return [f.key, typeof x === "string" ? x : ""];
      }),
    ),
  );
  const set = (k: string, x: Draft[string]) => setDraft((d) => ({ ...d, [k]: x }));
  const build = (): Record<string, unknown> =>
    Object.fromEntries(
      fields.flatMap((f): [string, unknown][] => {
        const x = draft[f.key];
        if (Array.isArray(x)) return x.length ? [[f.key, x]] : [];
        if (x === null || x === "") return [];
        if (f.type === "bool") return [[f.key, x === "true"]];
        if (f.type === "places") {
          const old: { place: string }[] = Array.isArray(start.places) ? start.places : [];
          const places = String(x)
            .split(";")
            .map((p) => {
              const [place, miles] = p.split("@").map((i) => i.trim());
              return { ...old.find((q) => q.place === place), place, ...(miles ? { miles: Number(miles) } : {}) };
            })
            .filter((p) => p.place);
          return places.length ? [[f.key, places]] : [];
        }
        return [[f.key, x]];
      }),
    );
  return { kind, fields, draft, set, build };
}

function RuleInputs({ r: { kind, fields, draft, set } }: { r: RuleDraft }) {
  const opt = (xs: readonly string[]) => xs.map((x) => ({ value: x, label: x === "individual" ? "Individual contributor" : cap(x) }));
  const input = (f: RuleField) => {
    const x = draft[f.key];
    switch (f.type) {
      case "set":
        return <MultiSelect label={f.label} value={x as string[]} onChange={(v) => set(f.key, v)} options={opt(f.options)} empty="Any" />;
      case "names":
        return <MultiSelect custom label={f.label} value={x as string[]} onChange={(v) => set(f.key, v)} options={(x as string[]).map((n) => ({ value: n, label: n }))} empty="None" />;
      case "countries":
        return <MultiSelect custom label={f.label} value={x as string[]} onChange={(v) => set(f.key, v)} options={COUNTRIES} empty="Any" />;
      case "enum":
        return (
          <div className="flex flex-col gap-1.5">
            <span className="text-label leading-label font-medium text-text">{f.label}</span>
            <Select label={f.label} value={(x as string) || "unset"} onChange={(v) => set(f.key, v === "unset" ? "" : v)} options={[{ value: "unset", label: "Not set" }, ...opt(f.options)]} />
          </div>
        );
      case "bool":
        return <SegmentedControl label={f.label} value={(x as string) || "unset"} onChange={(v) => set(f.key, v === "unset" ? "" : v)} options={[{ value: "unset", label: "Not set" }, { value: "true", label: "Yes" }, { value: "false", label: "No" }]} />;
      case "number": {
        const money = kind === "pay" && (f.key === "min" || f.key === "max");
        return <NumberField label={f.label} value={x as number | null} onChange={(v) => set(f.key, v)} min={f.min} max={f.max} step={money ? 5000 : 1} currency={money} unit={f.key.toLowerCase().includes("percent") ? "%" : undefined} hint={f.hint} />;
      }
      case "places":
        return (
          <Field label={f.label} hint={f.hint ? `Austin, TX @ 25; … (${f.hint})` : "Austin, TX @ 25; …"}>
            {(p) => <Input value={x as string} onChange={(e) => set(f.key, e.target.value)} {...p} />}
          </Field>
        );
    }
  };
  return (
    <>
      {fields.map((f) => (
        <div key={f.key} data-field={f.key} className={f.type === "set" || f.type === "names" || f.type === "countries" ? "" : "max-w-sm"}>
          {input(f)}
        </div>
      ))}
    </>
  );
}

// The edit form's clash words: where and why, the two values when one field differs ("50% there, 20% here"), and
// what to change.
function clashFormWords(kind: string, clash: Clash, when: readonly string[], mine: Record<string, unknown>) {
  const why = clashWhy(kind, clash, when);
  const value = (rule: Record<string, unknown> | null | undefined, key: string) => ruleFieldRows(kind, rule).find((r) => r.key === key)?.value;
  const [only] = clash.fields;
  const values = clash.fields.length === 1 && value(clash.limit.data.rule, only) && value(mine, only) ? `: ${value(clash.limit.data.rule, only)} there, ${value(mine, only)} here` : "";
  return `${why.where}${values}. Change ${why.fields}, set Applies to or Only when, or keep both.`;
}
