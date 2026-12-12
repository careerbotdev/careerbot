"use client";

import { type FormEvent, type KeyboardEvent, useState } from "react";
import { Button } from "@/components/Button";
import { ErrorLine, Field, Input } from "@/components/Field";
import { useBar } from "../../shell/ShellContext";

// Add or edit an education entry: school (required), degree, field of study, location, start/end dates (YYYY or YYYY-MM),
// and honors. ↵ saves, Esc cancels. On a phone Save and Cancel sit in the bottom bar.

export type EducationValues = {
  school: string;
  degree: string;
  field: string;
  location: string;
  start: string;
  end: string;
  honors: string;
};

const DATE = /^\d{4}(?:-(0[1-9]|1[0-2]))?$/;

export function EducationForm({
  initial,
  small,
  onSave,
  onCancel,
}: {
  initial: Partial<EducationValues>;
  small: boolean;
  onSave: (values: EducationValues) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [school, setSchool] = useState(initial.school ?? "");
  const [degree, setDegree] = useState(initial.degree ?? "");
  const [field, setField] = useState(initial.field ?? "");
  const [location, setLocation] = useState(initial.location ?? "");
  const [start, setStart] = useState(initial.start ?? "");
  const [end, setEnd] = useState(initial.end ?? "");
  const [honors, setHonors] = useState(initial.honors ?? "");
  const [problems, setProblems] = useState<{ school?: string; start?: string; end?: string; save?: string }>({});
  const [saving, setSaving] = useState(false);

  const save = () => {
    const s = start.trim();
    const e = end.trim();
    const wrong = {
      school: school.trim() ? undefined : "Enter the school or institution.",
      start: s && !DATE.test(s) ? "Use YYYY or YYYY-MM." : undefined,
      end: e && !DATE.test(e) ? "Use YYYY or YYYY-MM." : s && e && e < s ? "The end comes before the start." : undefined,
    };
    setProblems(wrong);
    if (wrong.school || wrong.start || wrong.end || saving) return;
    setSaving(true);
    void onSave({
      school: school.trim(),
      degree: degree.trim(),
      field: field.trim(),
      location: location.trim(),
      start: s,
      end: e,
      honors: honors.trim(),
    }).then((problem) => {
      setSaving(false);
      if (problem) setProblems({ save: problem });
    });
  };

  const onSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    save();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || ev.defaultPrevented || (ev.target instanceof Element && ev.target.closest("[role=listbox], [role=dialog]"))) return;
    ev.preventDefault();
    onCancel();
  };

  useBar(
    small
      ? {
          kind: "actions",
          actions: (
            <>
              <Button size="lg" className="flex-1" detail="Closes without saving changes." note="Free" onClick={onCancel}>
                Cancel
              </Button>
              <Button size="lg" variant="primary" className="flex-1" loading={saving} loadingLabel="Saving" detail="Saves this education entry to your record." note="Free" onClick={save}>
                Save
              </Button>
            </>
          ),
        }
      : null,
  );

  return (
    <form noValidate onSubmit={onSubmit} onKeyDown={onKeyDown} className="flex max-w-[560px] flex-col gap-5 px-4 py-5 md:px-8">
      <Field label="School" error={problems.school}>
        {(p) => <Input {...p} autoFocus placeholder="University of Michigan" value={school} onChange={(ev) => setSchool(ev.target.value)} />}
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Degree (optional)">
          {(p) => <Input {...p} placeholder="B.S., M.B.A., Certificate" value={degree} onChange={(ev) => setDegree(ev.target.value)} />}
        </Field>
        <Field label="Field of study (optional)">
          {(p) => <Input {...p} placeholder="Computer Science" value={field} onChange={(ev) => setField(ev.target.value)} />}
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Start (optional)" hint="YYYY or YYYY-MM" error={problems.start}>
          {(p) => <Input {...p} inputMode="numeric" placeholder="2014" value={start} onChange={(ev) => setStart(ev.target.value)} />}
        </Field>
        <Field label="End or graduation (optional)" hint="YYYY or YYYY-MM" error={problems.end}>
          {(p) => <Input {...p} inputMode="numeric" placeholder="2018" value={end} onChange={(ev) => setEnd(ev.target.value)} />}
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Location (optional)">
          {(p) => <Input {...p} placeholder="Ann Arbor, MI" value={location} onChange={(ev) => setLocation(ev.target.value)} />}
        </Field>
        <Field label="Honors (optional)">
          {(p) => <Input {...p} placeholder="Magna Cum Laude" value={honors} onChange={(ev) => setHonors(ev.target.value)} />}
        </Field>
      </div>
      {problems.save && <ErrorLine>{problems.save}</ErrorLine>}
      {!small && (
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" keys="↵" loading={saving} loadingLabel="Saving" detail="Saves this education entry to your record." note="Free">
            Save
          </Button>
          <Button variant="ghost" keys="Esc" detail="Closes without saving changes." note="Free" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}
