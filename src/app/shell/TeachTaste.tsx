"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { TASTE_CHARS } from "../../../convex/tasteRules";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Field, Textarea } from "@/components/Field";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";

// This note belongs to the version as first written, not its subsequent edits or today's preferences.
export function EditorialNote({ note }: { note?: string }) {
  if (!note) return null;
  return (
    <div className="flex flex-col gap-1 border-l-2 border-steel pl-3">
      <Text size="label" muted>Editorial note on the original draft</Text>
      <Text size="sm" measure className="wrap-anywhere">{note}</Text>
    </div>
  );
}

type Source = "resume" | "pursuit";

export function TeachTaste({ source }: { source: Source }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" aria-haspopup="dialog" detail="Tell CareerBot what to keep doing or change in future writing. This copy stays as it is." note="Free · Undo after saving" onClick={() => setOpen(true)}>
        Teach
      </Button>
      {open && <TeachDialog source={source} close={() => setOpen(false)} />}
    </>
  );
}

function TeachDialog({ source, close }: { source: Source; close: () => void }) {
  const add = useMutation(api.taste.add);
  const remove = useMutation(api.taste.remove);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const text = value.trim();
  const tooLong = text.length > TASTE_CHARS ? `Keep it to ${TASTE_CHARS} characters or fewer.` : undefined;
  const save = async () => {
    setSaving(true);
    try {
      const id = await add({ text, source });
      close();
      toast({
        message: "Saved to Taste for future writing",
        icon: "done",
        action: {
          label: "Undo",
          key: "U",
          detail: "Removes this preference from Taste.",
          note: "Free",
          run: () => void remove({ id }).catch(() => toast({ message: "Couldn’t undo. Remove the preference in Taste.", icon: "failed" })),
        },
      });
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Couldn’t save that preference. Try again.");
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => { if (!next && !saving) close(); }}
      title="Teach CareerBot"
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            loading={saving}
            loadingLabel="Saving"
            reason={!text ? "Write a preference first." : tooLong}
            detail="Saves your words as a writing preference. You can edit or turn it off in Taste."
            note="Free · Undo after saving"
            onClick={save}
          >
            Save preference
          </Button>
        </>
      }
    >
      <Field label="What should CareerBot keep doing or change next time?" error={tooLong ?? error}>
        {(props) => (
          <Textarea
            {...props}
            rows={4}
            grow={false}
            readOnly={saving}
            value={value}
            count={`${text.length} / ${TASTE_CHARS}`}
            placeholder="Lead with what changed for the customer, not the tools I used."
            onChange={(e) => {
              setValue(e.target.value);
              setError(undefined);
            }}
          />
        )}
      </Field>
      <Text size="sm" muted>
        This guides future writing across resumes, letters, answers and messages. Existing drafts and sent copies stay as they are.{" "}
        <Link href="/goals/taste" className="tap text-text underline decoration-border underline-offset-3 hover:decoration-text">Manage Taste</Link>
      </Text>
    </Dialog>
  );
}
