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
import { useDrivePicker, type SharedDoc } from "../../settings/drivePicker";
import { useGoogleSample } from "./googleSample";
import { useConfirm } from "../../shell/ShellContext";
import { failed, inlineLink, Notice, Section } from "../ui";

type Current = FunctionReturnType<typeof api.taste.get>["sample"];
const maxWords = SAMPLE_MAX_WORDS.toLocaleString("en-US");
const maxSize = `${SAMPLE_MAX_BYTES / 1024} KB`;

type List = { files: SharedDoc[]; nextPageToken?: string };

export function Sample({ sample, hasDraft }: { sample: Current; hasDraft: boolean }) {
  const picker = useQuery(api.drive.samplePicker, {});
  const { pickWritingSample, canSwitch, preparePicker, sharedDocs, readShared } = useDrivePicker(picker?.account ?? undefined);
  const [list, setList] = useState<List | null>(null);
  const [form, setForm] = useState<{ text: string; label: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string>();
  const { preferGoogle, openGoogle } = useGoogleSample(setForm, setPicking, setPickError);
  const redirect = !!picker?.canRedirect && preferGoogle;
  const chooseDoc = async (route: "google" | "embedded" | "shared" | SharedDoc, switchAccount = false) => {
    if (!picker || picking) return;
    setPickError(undefined);
    setPicking(true);
    try {
      if (route === "google") {
        if (hasDraft) throw new Error("Save or clear your new preference before leaving for Google, or use the in-page picker.");
        await openGoogle(switchAccount);
      } else if (route === "shared") {
        const page = await sharedDocs(picker, list?.nextPageToken);
        if (page) setList(list ? { ...page, files: [...list.files, ...page.files] } : page);
      } else {
        const doc = route === "embedded" ? await pickWritingSample(picker, switchAccount) : await readShared(picker, route);
        if (doc) { setList(null); setForm(doc); }
      }
    } catch (e) {
      setPickError(e instanceof ConvexError ? String(e.data) : e instanceof Error ? e.message : "Couldn’t open Google Drive. Try again.");
    } finally {
      setPicking(false);
    }
  };
  const primary = redirect ? "google" : "embedded";
  const docButton = (
    <Button
      icon="google"
      loading={picking}
      loadingLabel="Opening Google Drive"
      reason={picker === undefined ? "Checking Google Drive…" : !picker ? "Google Picker isn’t set up here. Paste text or upload a file instead." : undefined}
      detail="Read a Google Doc once and edit the preview. This doesn’t connect Drive sync or change your resume settings."
      note="Free to preview"
      {...(picker && !redirect && preparePicker)}
      onClick={() => void chooseDoc(primary)}
    >
      Choose a Google Doc
    </Button>
  );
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
        <Button disabled={picking} detail="Paste or choose a file and check the text before spending anything." note="Free to preview" onClick={() => { setPickError(undefined); setForm({ text: "", label: "" }); }}>
          {sample ? "Replace sample" : "Add a sample"}
        </Button>
        {docButton}
        {picker && <Button icon="search" variant="ghost" disabled={picking} {...preparePicker} detail="Search Docs you’ve shared with CareerBot or created here." note="Free to preview" onClick={() => void chooseDoc("shared")}>Shared Docs</Button>}
        {sample && <Button disabled={picking} variant="ghost" detail="Stops analysis and removes this sample’s suggestions. Saved preferences stay." note="Free · Asks first · can’t be undone" onClick={clear}>Remove sample</Button>}
      </div>
      <Text size="sm" muted>
        We read the Doc once. Preferences you accept guide future resumes, letters, answers and messages.
      </Text>
      {picker && !picking && (picker.canRedirect || picker.account || canSwitch) && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-body-sm leading-body-sm text-muted">
          {picker.canRedirect && (
            <button type="button" className={`tap ${inlineLink}`} {...(redirect && preparePicker)} onClick={() => void chooseDoc(redirect ? "embedded" : "google")}>
              {redirect ? "Use the in-page picker" : "Open on Google"}
            </button>
          )}
          {(picker.account || canSwitch) && (
            <button type="button" className={`tap ${inlineLink}`} {...(!redirect && preparePicker)} onClick={() => void chooseDoc(primary, true)}>Use another Google account</button>
          )}
        </div>
      )}
      {!form && !list && pickError && <div role="alert"><ErrorLine>{pickError}</ErrorLine></div>}
      {list && (
        <SharedDocs
          list={list}
          busy={picking}
          error={pickError}
          onPick={(doc) => void chooseDoc(doc)}
          onMore={() => void chooseDoc("shared")}
          onBrowse={() => { setList(null); void chooseDoc(primary); }}
          onClose={() => { setList(null); setPickError(undefined); }}
        />
      )}
      {/* Google's picker lives outside the app. Release the dialog's focus trap and pointer lock while it's open. */}
      {form && !picking && <SampleForm replacing={!!sample} initial={form} docButton={docButton} pickError={pickError} onClose={() => { setForm(null); setPickError(undefined); }} />}
    </Section>
  );
}

function SharedDocs({ list, busy, error, onPick, onMore, onBrowse, onClose }: {
  list: List;
  busy: boolean;
  error?: string;
  onPick: (doc: SharedDoc) => void;
  onMore: () => void;
  onBrowse: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const matches = search ? list.files.filter((doc) => doc.name.toLowerCase().includes(search)) : list.files;
  return (
    <Dialog
      open
      title="Shared Docs"
      onOpenChange={(open) => { if (!open && !busy) onClose(); }}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button icon="google" disabled={busy} detail="Choose a Doc you haven’t shared with CareerBot yet." note="Free to preview" onClick={onBrowse}>Choose another Doc from Google</Button>
        </>
      }
    >
      <Text size="sm" muted>Only Docs you’ve shared with CareerBot or created here. Choose one to preview its text.</Text>
      {!!list.files.length && <Input data-autofocus icon="search" aria-label="Search shared Docs" placeholder="Search shared Docs" value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery("")} />}
      {matches.length ? (
        <ul aria-label="Shared Docs" className="max-h-72 overflow-y-auto divide-y border-y">
          {matches.map((doc) => (
            <li key={doc.id}>
              <button type="button" className="tap flex min-h-11 w-full items-center justify-between gap-3 px-2 py-2 text-left hover:bg-subtle" disabled={busy} onClick={() => onPick(doc)}>
                <span className="min-w-0 text-body-sm leading-body-sm wrap-anywhere">{doc.name}</span>
                <span className="shrink-0 text-label leading-label text-muted">{new Date(doc.modifiedTime).toLocaleDateString()}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <Text muted>{search ? "No matching Docs in this list." : "No shared Docs yet."}</Text>}
      {list.nextPageToken && <Button disabled={busy} detail="Search older Docs as well as the ones already listed." note="Free" onClick={onMore}>Show more Docs</Button>}
      {busy && <Text role="status" muted>Reading Google Drive…</Text>}
      {error && <div role="alert"><ErrorLine>{error}</ErrorLine></div>}
    </Dialog>
  );
}

function SampleForm({ replacing, initial, docButton, pickError, onClose }: {
  replacing: boolean;
  initial: { text: string; label: string };
  docButton: React.ReactNode;
  pickError?: string;
  onClose: () => void;
}) {
  const costs = useQuery(api.estimates.costs, {});
  const analyze = useMutation(api.tasteSamples.analyze);
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [label, setLabel] = useState(initial.label);
  const [text, setText] = useState(initial.text);
  const [warning, setWarning] = useState<string>();
  const [error, setError] = useState(pickError);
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
      {initial.text ? (
        <Text size="sm">This is a copy of the text. Editing it here won’t change your Google Doc. We don’t link it to a resume or check it for changes.</Text>
      ) : (
        <>
          <Text size="sm">Paste text or choose a PDF, DOCX, TXT or MD file. Only the text you approve here goes for analysis.</Text>
          {reading ? <Text role="status">Reading file…</Text> : (
            <div inert={starting} className="flex flex-col gap-3">
              {!file && !text && !label && docButton}
              <FileDrop action="Choose a file" hint="Or drop a file here, up to 5 MB" accept={REFERENCE_ACCEPT} wrongType="Choose a .pdf, .docx, .txt or .md file." file={file} onFile={readFile} onRemove={reset} />
            </div>
          )}
        </>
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
