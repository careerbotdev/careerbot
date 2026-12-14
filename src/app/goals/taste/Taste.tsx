"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { TASTE_CHARS, TASTE_LIMIT } from "../../../../convex/tasteRules";
import { Button } from "@/components/Button";
import { CostAction } from "@/components/CostEstimate";
import { Dialog } from "@/components/Dialog";
import { Field, Textarea } from "@/components/Field";
import { Menu } from "@/components/Menu";
import { PaneHeader } from "@/components/Panes";
import { ReviewActions, ReviewCard, ReviewStatement, useReviewKeys, type ReviewAction } from "@/components/ReviewCard";
import { Switch } from "@/components/Switch";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { useSmall } from "@/components/useSmall";
import { useConfirm } from "../../shell/ShellContext";
import { GoalsSubNav } from "../GoalsSubNav";
import { failed, Notice, Section } from "../ui";
import { Sample } from "./Sample";

type TasteData = FunctionReturnType<typeof api.taste.get>;
type Preference = TasteData["preferences"][number];
type Suggestion = TasteData["suggestions"][number];
const source = { you: "You", sample: "Writing sample", resume: "Resume", pursuit: "Pursuit" };
const fullReason = `Delete a preference to make room for another. You can save up to ${TASTE_LIMIT}.`;

export function Taste() {
  const data = useQuery(api.taste.get, {});
  // Keep the exact version that opened the editor, even if a different draft changes Taste while it’s open.
  const [editing, setEditing] = useState<Preference | Suggestion | null>(null);
  const full = !!data && data.preferences.length >= TASTE_LIMIT;
  const [hasDraft, setHasDraft] = useState(false);
  return (
    <>
      <PaneHeader title="Taste" />
      <GoalsSubNav current="taste" />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6 lg:px-8">
        {!data ? (
          <Text role="status" muted>Loading preferences…</Text>
        ) : (
          <div className="grid max-w-160 gap-7 lg:max-w-none lg:grid-cols-2 lg:gap-8">
            <div className="flex min-w-0 max-w-160 flex-col gap-7">
              <Section label="In your own words">
                <Text>Tell CareerBot how you want to sound and what to lead with in future drafts. Your facts, direction and the role come first.</Text>
                {full && <Notice tone="caution" title={`${TASTE_LIMIT} preferences saved`}>{fullReason}</Notice>}
                <PreferenceForm full={full} primary={!data.suggestions.length} onDraft={setHasDraft} />
              </Section>
              <Sample sample={data.sample} hasDraft={hasDraft} />
            </div>
            <div className="flex min-w-0 max-w-160 flex-col gap-7">
              {data.suggestions.length > 0 && <Suggestions suggestions={data.suggestions} full={full} onEdit={setEditing} />}
              <Section label="Saved preferences" count={data.preferences.length}>
                {data.preferences.length ? (
                  <ul className="divide-y border-y">
                    {data.preferences.map((p) => <Saved key={p.id} preference={p} onEdit={() => setEditing(p)} />)}
                  </ul>
                ) : (
                  <Text size="sm" muted>Save a preference or accept a suggestion to use it in new drafts.</Text>
                )}
              </Section>
            </div>
            {editing && <PreferenceForm target={editing} full={full} onClose={() => setEditing(null)} />}
          </div>
        )}
      </div>
    </>
  );
}

function PreferenceForm({ target, full, primary, onClose, onDraft }: { target?: Preference | Suggestion; full: boolean; primary?: boolean; onClose?: () => void; onDraft?: (present: boolean) => void }) {
  const add = useMutation(api.taste.add);
  const edit = useMutation(api.taste.edit);
  const review = useMutation(api.taste.review);
  const [text, setText] = useState(target?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const saved = target && "id" in target;
  const suggestion = target && "key" in target;
  const value = text.trim();
  const tooLong = value.length > TASTE_CHARS ? `Keep this preference to ${TASTE_CHARS} characters or fewer.` : undefined;
  const reason = full && !saved ? fullReason : tooLong ?? (!value ? "Write a preference first." : undefined);
  const save = async () => {
    if (saving || reason) return;
    setSaving(true);
    setError(undefined);
    try {
      if (saved) await edit({ id: target.id, text: value, previousText: target.text });
      else if (suggestion) await review({ key: target.key, text: value });
      else await add({ text: value, source: "you" });
      toast({ message: "Preference saved", icon: "done" });
      if (target) onClose?.();
      else { setText(""); onDraft?.(false); }
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Couldn’t save that preference.");
    } finally {
      setSaving(false);
    }
  };
  const field = (
    <Field label={target ? "Preference" : "New preference"} hideLabel={!target} error={tooLong ?? error}>
      {(props) => (
        <Textarea
          {...props}
          value={text}
          rows={3}
          disabled={saving}
          count={`${value.length} / ${TASTE_CHARS}`}
          placeholder="Lead with what changed, then tell me how. Use short sentences and plain verbs."
          onChange={(e) => { setText(e.target.value); onDraft?.(!!e.target.value.trim()); setError(undefined); }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
        />
      )}
    </Field>
  );
  const action = { loading: saving, loadingLabel: "Saving", reason, onClick: save };
  if (!target) return (
    <>
      {field}
      <CostAction {...action} variant={primary ? "primary" : "secondary"} amount="Free" detail="Uses your words in future drafts. You can edit, turn off or delete this preference.">Save preference</CostAction>
    </>
  );
  return (
    <Dialog
      open
      title={suggestion ? "Edit suggestion" : "Edit preference"}
      onOpenChange={(open) => { if (!open && !saving) onClose?.(); }}
      footer={
        <>
          <Button variant="ghost" disabled={saving} detail="Closes without saving your changes." note="Free" onClick={onClose}>Cancel</Button>
          <Button {...action} variant="primary" detail={suggestion ? "Saves your version as a preference for future drafts." : "Changes the wording without changing whether it’s on."} note="Free">
            {suggestion ? "Accept changes" : "Save changes"}
          </Button>
        </>
      }
    >
      {suggestion && <Text size="sm" muted className="wrap-anywhere">From {target.from}</Text>}
      {field}
    </Dialog>
  );
}

function Saved({ preference: p, onEdit }: { preference: Preference; onEdit: () => void }) {
  const edit = useMutation(api.taste.edit);
  const remove = useMutation(api.taste.remove);
  const ask = useConfirm();
  const toggle = (on: boolean) => void edit({ id: p.id, on }).then(
    () => toast({ message: on ? "Preference on" : "Preference off", icon: on ? "approve" : "undo", action: { label: "Undo", key: "U", run: () => void edit({ id: p.id, on: !on }).catch((e: unknown) => failed(e)) } }),
    (e: unknown) => failed(e),
  );
  const deletePreference = async () => {
    if (!await ask({ title: "Delete this preference?", body: "This removes it from future writing. Existing drafts won’t change.", confirmLabel: "Delete preference" })) return;
    await remove({ id: p.id }).then(() => toast({ message: "Preference deleted", icon: "delete" }), (e: unknown) => failed(e, "Couldn’t delete that preference."));
  };
  return (
    <li className="flex items-start gap-4 py-4">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <Switch label={p.text} checked={p.on} onChange={toggle} description={`${p.on ? "On" : "Off"} · ${source[p.source]}`} />
      </div>
      <Menu
        label={`More for ${p.text}`}
        title="Preference"
        items={[
          { label: "Edit", icon: "edit", detail: "Change the wording for future drafts.", note: "Free", onSelect: onEdit },
          { label: "Delete", icon: "delete", tone: "danger", detail: "Removes this preference without changing existing drafts.", note: "Free · Asks first · can’t be undone", onSelect: deletePreference },
        ]}
      />
    </li>
  );
}

function Suggestions({ suggestions, full, onEdit }: { suggestions: Suggestion[]; full: boolean; onEdit: (s: Suggestion) => void }) {
  const review = useMutation(api.taste.review);
  const small = useSmall();
  const [selected, setSelected] = useState<string>();
  const [focused, setFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  const index = Math.max(0, suggestions.findIndex((s) => s.key === selected));
  const current = suggestions[index];
  const previous = () => setSelected(suggestions[index - 1]?.key ?? current.key);
  const next = () => setSelected(suggestions[index + 1]?.key ?? current.key);
  const decide = async (accept: boolean) => {
    if (saving || (accept && full)) return;
    setSaving(true);
    try {
      await review(accept ? { key: current.key, text: current.text } : { key: current.key });
      toast({ message: accept ? "Preference saved" : "Suggestion dismissed", icon: accept ? "approve" : "reject" });
    } catch (e) {
      failed(e, "Couldn’t save your decision.");
    } finally {
      setSaving(false);
    }
  };
  const accept = () => void decide(true);
  const dismiss = () => void decide(false);
  const edit = () => onEdit(current);
  const busy = saving ? "Saving your decision…" : undefined;
  const reason = full ? fullReason : busy;
  const actions: ReviewAction[] = [
    { label: "Accept", keys: "A", intent: "approve", reason, detail: "Adds this to your preferences for future drafts. You can change or remove it later.", note: "Free", onSelect: accept },
    { label: "Edit", keys: "E", reason, detail: "Change the suggestion before accepting it.", note: "Free", onSelect: edit },
    { label: "Dismiss", keys: "R", intent: "reject", reason: busy, detail: "Removes this suggestion without changing your preferences.", note: "Free · Can’t be undone", onSelect: dismiss },
  ];
  // Only a focused card owns review keys. The rest of this page is for writing and managing preferences.
  useReviewKeys({ approve: accept, edit: full ? undefined : edit, reject: dismiss, next, previous, skip: next }, focused && !saving);
  return (
    <div onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
      <Section label="Suggestions" count={suggestions.length}>
        <Text size="sm" muted>Only suggestions you accept become preferences.</Text>
        <ReviewCard
          kind="Suggestion"
          position={{ index: index + 1, total: suggestions.length }}
          onPrevious={previous}
          onNext={next}
          actions={actions}
          className="wrap-anywhere"
        >
          <div aria-live="polite" className="flex flex-col gap-2">
            <ReviewStatement>{current.text}</ReviewStatement>
            <Text size="sm" muted>From {current.from}</Text>
          </div>
        </ReviewCard>
        {small && (
          <>
            <div className="flex flex-wrap gap-2"><ReviewActions actions={actions} /></div>
            {suggestions.length > 1 && (
              <div className="flex justify-between">
                <Button variant="ghost" disabled={!index} detail="Shows the previous suggestion without deciding." note="Free" onClick={previous}>Previous</Button>
                <Button variant="ghost" disabled={index === suggestions.length - 1} detail="Shows the next suggestion without deciding." note="Free" onClick={next}>Next</Button>
              </div>
            )}
          </>
        )}
      </Section>
    </div>
  );
}
