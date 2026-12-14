"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { SAMPLE_MAX_BYTES, SAMPLE_MAX_WORDS, SAMPLE_MIN_WORDS } from "../../../../convex/tasteRules";
import { Button } from "@/components/Button";
import { CostEstimate } from "@/components/CostEstimate";
import { Dialog } from "@/components/Dialog";
import { ErrorLine, Field, Input, Textarea } from "@/components/Field";
import { FileDrop, type ChosenFile } from "@/components/FileDrop";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../../costs";
import { wordCount, wordsLabel } from "../../record/story/words";
import { parseReferenceFile, REFERENCE_ACCEPT } from "../../resumes/parseReference";
import { useConfirm } from "../../shell/ShellContext";
import { failed, inlineLink, Notice, Section } from "../ui";

type Current = FunctionReturnType<typeof api.taste.get>["sample"];
const maxWords = SAMPLE_MAX_WORDS.toLocaleString("en-US");
const maxSize = `${SAMPLE_MAX_BYTES / 1024} KB`;

export function Sample({ sample }: { sample: Current }) {
  const [open, setOpen] = useState(false);
  const remove = useMutation(api.tasteSamples.remove);
  const ask = useConfirm();
  const clear = async () => {
    const body = "Stops any analysis and removes this sample’s suggestions. Saved preferences stay. Work already underway may still cost money.";
    if (!await ask({ title: "Remove this sample?", body, confirmLabel: "Remove sample" })) return;
    await remove({}).then(() => toast({ message: "Sample removed", icon: "delete" }), (e: unknown) => failed(e, "Couldn’t remove that sample."));
  };
  return (
    <Section label="Writing sample">
      <Text>Show a resume, letter or message you wrote or wish you’d written. It can suggest preferences, never facts about you.</Text>
      {sample && (
        <div role="status" className="flex flex-col gap-2 wrap-anywhere">
          <Text size="row-title">{sample.label}</Text>
          {sample.status === "failed" ? (
            <Notice tone="problem" title="Couldn’t analyze this sample">
              {sample.error && <p>{sample.error}</p>}Add the sample again to retry.
            </Notice>
          ) : sample.status === "paused" ? (
            <Notice tone="caution" title="Analysis paused">
              {sample.error ?? "Analysis will resume when your AI budget allows."}{" "}
              <Link className={`tap ${inlineLink}`} href="/settings?section=budgets">Check your budget</Link>
            </Notice>
          ) : (
            <Text size="sm" muted>{sample.status === "queued" ? "Waiting to analyze…" : sample.status === "running" ? "Analyzing sample…" : "Analysis complete"}</Text>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-x-2 gap-y-3">
        <Button detail="Paste or choose a file and check the text before spending anything." note="Free to preview" onClick={() => setOpen(true)}>
          {sample ? "Replace sample" : "Add a sample"}
        </Button>
        {sample && <Button variant="ghost" detail="Stops analysis and removes this sample’s suggestions. Saved preferences stay." note="Free · Asks first · can’t be undone" onClick={clear}>Remove sample</Button>}
      </div>
      <Text size="sm" muted>To use a Google Doc as a resume style reference, open <Link href="/resumes" className={`tap ${inlineLink}`}>Resumes</Link>.</Text>
      {open && <SampleForm replacing={!!sample} onClose={() => setOpen(false)} />}
    </Section>
  );
}

function SampleForm({ replacing, onClose }: { replacing: boolean; onClose: () => void }) {
  const costs = useQuery(api.estimates.costs, {});
  const analyze = useMutation(api.tasteSamples.analyze);
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [warning, setWarning] = useState<string>();
  const [error, setError] = useState<string>();
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const readFile = async (chosen: File) => {
    setReading(true);
    setError(undefined);
    try {
      const parsed = await parseReferenceFile(chosen);
      setFile({ name: chosen.name, size: chosen.size });
      setText(parsed.text);
      setLabel(chosen.name.replace(/\.[^.]+$/, "").slice(0, 120));
      setWarning(parsed.warning);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t read that file.");
    } finally {
      setReading(false);
    }
  };
  const reset = () => {
    setFile(null);
    setLabel("");
    setText("");
    setWarning(undefined);
    setError(undefined);
  };
  const amount = aboutUsd(costs?.tasteSample) ?? "Uses your AI budget";
  const value = text.trim();
  const words = useMemo(() => {
    // A file can be much larger than a sample. Don’t split it into words until it fits.
    if (value.length > SAMPLE_MAX_BYTES || (value.length * 3 > SAMPLE_MAX_BYTES && new TextEncoder().encode(value).byteLength > SAMPLE_MAX_BYTES)) return null;
    return wordCount(value);
  }, [value]);
  const problem = words === null ? `Shorten the sample to ${maxSize} or less.` : words > SAMPLE_MAX_WORDS ? `Use no more than ${maxWords} words.` : undefined;
  const reason = reading ? "Reading your file…" : problem ?? (words !== null && words < SAMPLE_MIN_WORDS ? `Add at least ${SAMPLE_MIN_WORDS} words first.` : undefined);
  const submit = async () => {
    setStarting(true);
    setError(undefined);
    try {
      await analyze({ text: value, label: label.trim() || file?.name || "Pasted sample" });
      toast({ message: "Sample submitted for analysis", icon: "running" });
      onClose();
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Couldn’t start the analysis.");
    } finally {
      setStarting(false);
    }
  };
  return (
    <Dialog
      open
      wide
      title={replacing ? "Replace sample" : "Add a sample"}
      onOpenChange={(open) => { if (!open && !starting) onClose(); }}
      footer={
        <>
          <CostEstimate amount={amount} className="self-center max-md:text-center" />
          <Button variant="ghost" disabled={starting} detail="Closes without analyzing the sample." note="Free" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={starting} loadingLabel="Starting" reason={reason} detail="Analyzes only the preview text. You decide which suggestions to save." note={amount} onClick={submit}>Analyze sample</Button>
        </>
      }
    >
      <Text size="sm">Paste text or choose a PDF, DOCX, TXT or MD file. Only the text you approve here goes for analysis.</Text>
      {reading ? <Text role="status">Reading file…</Text> : (
        <div inert={starting}>
          <FileDrop action="Choose a file" hint="Or drop a file here, up to 5 MB" accept={REFERENCE_ACCEPT} wrongType="Choose a .pdf, .docx, .txt or .md file." file={file} onFile={readFile} onRemove={reset} />
        </div>
      )}
      {warning && <Notice tone="caution" title="Check the text">{warning}</Notice>}
      <Field label="Sample text" hint={`${SAMPLE_MIN_WORDS}–${maxWords} words, up to ${maxSize}. Edit the text before you analyze it.`} error={problem}>
        {(props) => <Textarea {...props} data-autofocus disabled={reading || starting} value={text} rows={7} grow={false} count={words === null ? undefined : wordsLabel(words)} placeholder="Paste your sample here…" onChange={(e) => { setText(e.target.value); setError(undefined); }} />}
      </Field>
      <Field label="Sample name (optional)">
        {(props) => <Input {...props} disabled={reading || starting} value={label} maxLength={120} placeholder={file ? file.name : "Pasted sample"} onChange={(e) => setLabel(e.target.value)} />}
      </Field>
      {replacing && <Notice tone="caution" title="This replaces your previous sample">Its pending suggestions will be removed. Saved preferences stay. Work already underway may still cost money.</Notice>}
      {error && <div role="alert"><ErrorLine>{error}</ErrorLine></div>}
    </Dialog>
  );
}
