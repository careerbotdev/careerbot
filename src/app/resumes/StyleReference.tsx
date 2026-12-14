"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { LENGTHS, type ResumeLength } from "../../../convex/resumeDoc";
import { Button, buttonLook } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { Dialog } from "@/components/Dialog";
import { Field, Input, Textarea } from "@/components/Field";
import { FileDrop, type ChosenFile } from "@/components/FileDrop";
import { Icons } from "@/components/icons";
import { Menu, type MenuEntry } from "@/components/Menu";
import { SegmentedControl } from "@/components/SegmentedControl";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { useSmall } from "@/components/useSmall";
import { aboutUsd } from "../costs";
import { useDrivePicker } from "../settings/drivePicker";
import { parseReferenceFile, REFERENCE_ACCEPT } from "./parseReference";
import { day } from "./words";

type ReferenceForm = { replacing: boolean; cost: string };
const OpenReference = createContext<((form: ReferenceForm) => void) | null>(null);
type InputTab = "paste" | "file" | "drive";
type LinkedDoc = { fileId: string; name: string; url: string; account: string; modifiedTime: string };

const failed = (e: unknown, fallback = "Couldn’t save that choice.") =>
  toast({ message: e instanceof ConvexError ? String(e.data) : e instanceof Error ? e.message : fallback, icon: "failed" });

const SOURCE_LABELS: Record<"paste" | "file" | "drive", string> = {
  paste: "Pasted",
  file: "Uploaded file",
  drive: "Google Doc",
};

const BROKEN_COPY: Record<"account" | "trashed" | "gone" | "noExport", string> = {
  account: "Google Drive is connected to a different account now. Choose the doc again to keep watching it.",
  trashed: "This Google Doc is in the Trash. Restore it in Drive or choose another doc.",
  gone: "CareerBot can no longer reach this Google Doc. Choose it again or stop following it.",
  noExport: "This Google Doc no longer allows exporting. Paste its text or choose another doc.",
};

// Only one modal at a time: Layout's drawer, the reference form, or Google's iframe.
export function StyleReferenceHost({ children }: { children: (editing: boolean) => ReactNode }) {
  const [form, setForm] = useState<ReferenceForm | null>(null);
  return (
    <OpenReference value={setForm}>
      {children(!!form)}
      {form && <StyleReferenceDialog {...form} onOpenChange={(open) => { if (!open) setForm(null); }} />}
    </OpenReference>
  );
}

// Resume-only style reference, right under Voice in Resumes → Layout.
export function StyleReference({
  directionId,
  every,
  currentLength,
}: {
  directionId: Id<"items"> | null;
  every: boolean;
  currentLength?: ResumeLength;
}) {
  const scope = directionId ? { directionId } : {};
  const data = useQuery(api.styleReferences.get, scope);
  const costs = useQuery(api.estimates.costs, {});
  const setRecordDefault = useMutation(api.styleReferences.setRecordDefault);
  const setOverride = useMutation(api.styleReferences.setOverride);
  const setTraitOff = useMutation(api.styleReferences.setTraitOff);
  const previewStyle = useMutation(api.styleReferences.preview);
  const stopFollowing = useMutation(api.styleReferences.stopFollowingDrive);
  const removeRef = useMutation(api.styleReferences.remove);
  const checkUpdate = useAction(api.styleReferences.checkDriveUpdate);
  const refreshDrive = useAction(api.styleReferences.refreshFromDrive);

  const openReference = useContext(OpenReference)!;
  const [learnedOpen, setLearnedOpen] = useState(false);
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [checkingDrive, setCheckingDrive] = useState(false);
  const [refreshingDrive, setRefreshingDrive] = useState(false);
  const small = useSmall();

  if (data === undefined) return null;

  const extractCost = aboutUsd(costs?.styleReference) ?? "About $0.01";
  const previewCost = aboutUsd(costs?.styleExample) ?? "About $0.01";
  const extracting = data.extractJob?.status === "queued" || data.extractJob?.status === "running";
  const previewing = data.exampleJob?.status === "queued" || data.exampleJob?.status === "running";
  const ref = data.reference;
  const openForm = () => openReference({ replacing: !!ref, cost: extractCost });

  const value: "on" | "off" = (every ? data.recordOn : (data.own ?? data.recordOn)) ? "on" : "off";

  const onCheckDrive = () => {
    setCheckingDrive(true);
    void checkUpdate({})
      .then((res) => {
        if (res.status === "updated") toast({ message: "Your linked Google Doc changed. Refresh style to learn the updates.", icon: "activity" });
        else if (res.status === "upToDate") toast({ message: "Linked Google Doc is up to date", icon: "done" });
        else if (res.status === "broken") toast({ message: "Couldn’t reach the linked Google Doc. See details in Layout.", icon: "failed" });
        else if (res.status === "disconnected") toast({ message: "Connect Google Drive in Settings to check for updates.", icon: "link" });
      }, (e: unknown) => failed(e, "Couldn’t check Google Drive."))
      .finally(() => setCheckingDrive(false));
  };

  const onRefreshDrive = () => {
    setRefreshingDrive(true);
    void refreshDrive({})
      .then(() => toast({ message: "Refreshing writing style from your Google Doc", icon: "running" }), (e: unknown) => failed(e, "Couldn’t refresh from Google Drive."))
      .finally(() => setRefreshingDrive(false));
  };

  const onPreview = () =>
    void previewStyle(scope).then(
      (jobId) => toast(jobId ? { message: "Comparing your story with and without your style reference", icon: "running" } : { message: "A comparison is already running.", icon: "failed" }),
      (e: unknown) => failed(e, "Couldn’t start comparison."),
    );

  const onRemove = () =>
    void removeRef({}).then(
      () => toast({ message: "Style reference removed", icon: "done" }),
      (e: unknown) => failed(e, "Couldn’t remove the style reference."),
    );

  const menu: MenuEntry[] = ref
    ? [
        ...(ref.drive
          ? [
              {
                label: "Check for updates",
                icon: "search" as const,
                hint: "Free",
                detail: "Checks if your linked Google Doc changed since CareerBot learned its style. Strictly read-only.",
                note: "Free",
                disabled: checkingDrive || !data.driveConnected,
                reason: !data.driveConnected ? "Google Drive isn’t connected" : "Checking now",
                onSelect: onCheckDrive,
              },
              {
                label: "Refresh style from Doc",
                icon: "tryAgain" as const,
                hint: extractCost,
                detail: "Reads your linked Google Doc again (read-only) and updates what CareerBot learned about its style.",
                note: `${extractCost}. From your AI budget.`,
                disabled: refreshingDrive || extracting || !data.driveConnected,
                reason: !data.driveConnected ? "Google Drive isn’t connected" : "Busy",
                onSelect: onRefreshDrive,
              },
              "separator" as const,
            ]
          : []),
        {
          label: "Replace reference…",
          icon: "edit",
          hint: extractCost,
          detail: "Choose a different resume by pasting, uploading a file, or picking a Google Doc.",
          note: `${extractCost}. From your AI budget.`,
          onSelect: openForm,
        },
        ...(ref.drive
          ? [
              {
                label: "Stop following Doc",
                icon: "link" as const,
                detail: "Keeps the style CareerBot learned, but stops checking your Google Doc for changes.",
                note: "Free · Your Google Doc is untouched",
                onSelect: () => void stopFollowing({}).then(() => toast({ message: "Stopped watching Google Doc; learned style kept", icon: "done" }), failed),
              },
            ]
          : []),
        "separator",
        {
          label: "Remove reference",
          icon: "delete",
          tone: "danger",
          detail: "Removes the learned style reference. Your stories, saved drafts and original Google Doc stay untouched.",
          note: "Free",
          onSelect: onRemove,
        },
      ]
    : [];

  const offCount = ref ? ref.traits.filter((t) => !t.on).length : 0;
  const pageHint =
    ref?.pageEstimate && currentLength
      ? (ref.pageEstimate === 1 && currentLength !== "one") || (ref.pageEstimate >= 2 && currentLength === "one")
        ? `Your reference is about ${ref.pageEstimate} ${ref.pageEstimate === 1 ? "page" : "pages"}; Length is set to ${LENGTHS[currentLength]}.`
        : null
      : null;

  return (
    <section className="flex flex-col gap-1.5 px-4 pb-4">
      <div className="flex min-h-5 items-center gap-2">
        <h3 className="text-label leading-label font-medium text-text">Style reference</h3>
        <span className="flex-1" />
        {!every && ref && data.own !== null && (
          <span className="flex items-center gap-1.5 text-label leading-label">
            <span className="text-muted">Default: {data.recordOn ? "On" : "Off"} ·</span>
            <button type="button" onClick={() => void setOverride({ ...scope, on: null }).catch(failed)} className="rounded-sm font-medium text-text underline decoration-border underline-offset-3 hover:decoration-text">
              Use the default
            </button>
          </span>
        )}
        {ref && <Menu label="More for Style reference" items={menu} />}
      </div>
      <Text size="sm" muted>
        Voice and style reference apply only to resumes. For preferences across all your writing, use{" "}
        <Link href="/goals/taste" className="tap text-text underline decoration-border underline-offset-3 hover:decoration-text">Taste</Link>.
      </Text>

      {!ref ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-body-sm leading-body-sm text-muted">
            Match the cadence and phrasing of a resume you admire. Only writing style is learned — never its claims, employers or numbers.
          </p>
          <Button
            size={small ? "lg" : "sm"}
            icon="add"
            loading={extracting}
            loadingLabel="Learning style"
            detail="Paste text, upload a PDF/Word/text file, or link a read-only Google Doc so CareerBot learns its writing cadence without copying claims."
            note={`${extractCost}. From your AI budget.`}
            onClick={openForm}
          >
            Add a reference resume
          </Button>
          {data.extractJob?.status === "failed" && <p className="text-body-sm leading-body-sm text-red">{data.extractJob.error}</p>}
          {data.extractJob?.status === "paused" && <p className="text-body-sm leading-body-sm text-muted">Style learning paused. {data.extractJob.error}</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 truncate text-body-sm leading-body-sm font-medium text-text">{ref.label}</span>
            <StatusTag tone="neutral">{SOURCE_LABELS[ref.source]}</StatusTag>
            {ref.hasBrief && <span className="text-label leading-label text-muted">Learned {day(ref.at)}</span>}
          </div>

          {extracting && (
            <p className="text-body-sm leading-body-sm text-muted">Learning writing style… Your current setting stays active until it finishes.</p>
          )}
          {data.extractJob?.status === "failed" && <p className="text-body-sm leading-body-sm text-red">Last learning run failed: {data.extractJob.error}</p>}
          {data.extractJob?.status === "paused" && <p className="text-body-sm leading-body-sm text-muted">Style learning paused. {data.extractJob.error}</p>}

          {ref.drive?.updateAvailable && (
            <div role="status" className="flex flex-wrap items-center gap-2 rounded-sm bg-caution-subtle px-3 py-2 text-body-sm leading-body-sm text-caution-text">
              <span className="min-w-0 flex-1">Your linked Google Doc changed.</span>
              <Button
                size="sm"
                icon="tryAgain"
                loading={refreshingDrive || extracting}
                loadingLabel="Refreshing"
                detail="Re-reads your linked Google Doc (read-only) and updates what CareerBot learned."
                note={`${extractCost}. From your AI budget.`}
                onClick={onRefreshDrive}
              >
                Refresh style
              </Button>
            </div>
          )}

          {ref.drive?.broken && (
            <div role="status" className="flex flex-col gap-1.5 rounded-sm border bg-subtle px-3 py-2 text-body-sm leading-body-sm">
              <span className="text-text">{BROKEN_COPY[ref.drive.broken]}</span>
              <span className="text-label leading-label text-muted">Your learned style stays active until you change or remove it.</span>
              <div className="flex flex-wrap gap-2 pt-0.5">
                <Button size="sm" detail="Pick a Google Doc, upload a file, or paste a reference resume." note={`${extractCost}. From your AI budget.`} onClick={openForm}>
                  Choose again
                </Button>
                <Button size="sm" variant="ghost" detail="Keeps the learned style and stops watching Drive." note="Free" onClick={() => void stopFollowing({}).catch(failed)}>
                  Stop following
                </Button>
              </div>
            </div>
          )}

          {ref.drive && !ref.drive.broken && !data.driveConnected && (
            <p className="text-label leading-label text-muted">Google Drive is disconnected — not watching for changes. Learned style still works.</p>
          )}

          {ref.hasBrief && (
            <>
              <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                <SegmentedControl
                  label="Use style reference"
                  hideLabel
                  value={value}
                  onChange={(v: "on" | "off") => void (every ? setRecordDefault({ on: v === "on" }) : setOverride({ ...scope, on: v === "on" })).catch(failed)}
                  options={[
                    { value: "on", label: "On" },
                    { value: "off", label: "Off" },
                  ]}
                />
                {!every && data.own === null && <span className="text-label leading-label text-muted">Same as default</span>}
              </div>
              <span className="text-label leading-label text-muted">For the next version written.</span>
              {pageHint && <span className="text-label leading-label text-muted">{pageHint}</span>}

              {/* Collapsible: What CareerBot learned */}
              <div className="rounded-sm border">
                <button
                  type="button"
                  aria-expanded={learnedOpen}
                  onClick={() => setLearnedOpen((o) => !o)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-label leading-label font-medium text-text hover:bg-subtle"
                >
                  <span>
                    What CareerBot learned{" "}
                    <span className="font-normal text-muted">
                      ({ref.traits.length} traits{offCount ? ` · ${offCount} off` : ""})
                    </span>
                  </span>
                  <Icons.expand size={12} aria-hidden className={learnedOpen ? "rotate-180 transition-transform" : "transition-transform"} />
                </button>
                {learnedOpen && (
                  <div className="flex flex-col gap-2 border-t px-3 py-2.5">
                    {ref.traits.map((t) => (
                      <div key={t.key} className="flex items-start gap-2">
                        <Checkbox
                          label={t.label}
                          description={t.value}
                          checked={t.on}
                          onChange={(checked) => void setTraitOff({ key: t.key, off: !checked }).catch(failed)}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Collapsible: What CareerBot won't copy */}
              <div className="rounded-sm border">
                <button
                  type="button"
                  aria-expanded={ignoredOpen}
                  onClick={() => setIgnoredOpen((o) => !o)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-label leading-label font-medium text-text hover:bg-subtle"
                >
                  <span>
                    What CareerBot won’t copy <span className="font-normal text-muted">({ref.ignored.length})</span>
                  </span>
                  <Icons.expand size={12} aria-hidden className={ignoredOpen ? "rotate-180 transition-transform" : "transition-transform"} />
                </button>
                {ignoredOpen && (
                  <ul className="flex flex-col gap-2 border-t px-3 py-2.5">
                    {ref.ignored.map((ig) => (
                      <li key={ig.rule} className="flex flex-col gap-0.5">
                        <span className="text-label leading-label font-medium text-text">{ig.label}</span>
                        <span className="text-label leading-label text-muted">{ig.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* With vs without comparison on user's own story */}
              <div className="flex min-h-5 items-center gap-2 pt-1">
                <h4 className="text-label leading-label font-medium text-text">Compare on your story</h4>
                <span className="flex-1" />
                {ref.example && <span className="text-label leading-label text-muted">{day(ref.example.at)} ·</span>}
                <Button
                  variant="ghost"
                  size="sm"
                  loading={previewing}
                  loadingLabel="Comparing"
                  reason={!data.active ? "Turn Style reference on to compare" : data.exampleJob?.status === "paused" ? "Comparison paused. See Activity." : undefined}
                  detail="Writes one passage from your stories with and without your style reference so you can judge the difference."
                  note={`${previewCost}. From your AI budget.`}
                  onClick={onPreview}
                >
                  {ref.example ? "Compare again" : "Compare style"}
                </Button>
              </div>
              {data.exampleJob?.status === "failed" && <p className="text-body-sm leading-body-sm text-muted">Comparison failed: {data.exampleJob.error}</p>}
              {ref.example && (
                <div className="flex flex-col overflow-hidden rounded-sm border">
                  <div className="flex flex-col gap-0.5 bg-subtle px-3 py-2">
                    <span className="text-label leading-label text-muted">From your story</span>
                    <span className="text-body-sm leading-body-sm text-text">{ref.example.fact}</span>
                  </div>
                  <div className="flex flex-col gap-0.5 border-t px-3 py-2">
                    <span className="text-label leading-label font-medium text-muted">Default voice ({ref.example.voice})</span>
                    <span className="text-body-sm leading-body-sm text-text">{ref.example.without}</span>
                  </div>
                  <div className="flex flex-col gap-0.5 border-t px-3 py-2 shadow-[inset_2px_0_0_var(--color-steel)]">
                    <span className="text-label leading-label font-medium text-text">With your style reference</span>
                    <span className="text-body-sm leading-body-sm text-text">{ref.example.with}</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function StyleReferenceDialog({ onOpenChange, replacing, cost }: ReferenceForm & {
  onOpenChange: (open: boolean) => void;
}) {
  const [choosingDoc, setChoosingDoc] = useState(false);
  const driveStatus = useQuery(api.drive.status);
  const { pickDoc, preparePicker } = useDrivePicker(driveStatus?.connected?.account);
  const readDriveDoc = useAction(api.drive.readReferenceDoc);
  const addRef = useMutation(api.styleReferences.add);

  const [tab, setTab] = useState<InputTab>("paste");
  const [label, setLabel] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [linkedDoc, setLinkedDoc] = useState<LinkedDoc | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loadingInput, setLoadingInput] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // A file read or Google Picker can finish after a source change.
  const request = useRef(0);
  const reset = () => {
    request.current++;
    setLabel("");
    setText("");
    setFile(null);
    setLinkedDoc(null);
    setWarning(null);
    setParseError(null);
    setLoadingInput(false);
  };

  const handleFile = (chosen: File) => {
    reset();
    const id = request.current;
    setFile({ name: chosen.name, size: chosen.size });
    setLoadingInput(true);
    void parseReferenceFile(chosen)
      .then((res) => {
        if (request.current !== id) return;
        setText(res.text);
        setLabel(chosen.name.replace(/\.[^.]+$/, ""));
        setWarning(res.warning ?? null);
      })
      .catch((e: unknown) => {
        if (request.current !== id) return;
        setFile(null);
        setParseError(e instanceof Error ? e.message : "Couldn’t read that file.");
      })
      .finally(() => {
        if (request.current === id) setLoadingInput(false);
      });
  };

  const handlePickDrive = async () => {
    if (!driveStatus?.picker || !driveStatus.connected) return;
    const id = ++request.current;
    setParseError(null);
    setWarning(null);
    setLoadingInput(true);
    try {
      setChoosingDoc(true);
      const picked = await pickDoc(driveStatus.picker);
      if (!picked || request.current !== id) return;
      const doc = await readDriveDoc({ fileId: picked.id });
      if (request.current !== id) return;
      setLinkedDoc({ fileId: doc.fileId, name: doc.name, url: doc.url, account: doc.account, modifiedTime: doc.modifiedTime });
      setLabel(doc.name);
      setText(doc.text);
      setFile(null);
    } catch (e) {
      if (request.current === id) setParseError(e instanceof ConvexError ? String(e.data) : e instanceof Error ? e.message : "Couldn’t read that Google Doc.");
    } finally {
      setChoosingDoc(false);
      if (request.current === id) setLoadingInput(false);
    }
  };

  const submit = () => {
    setSubmitting(true);
    setParseError(null);
    const resolvedLabel = label.trim() || (linkedDoc ? linkedDoc.name : file ? file.name : "Pasted reference");
    void addRef({
      source: tab,
      label: resolvedLabel,
      text,
      ...(linkedDoc ? { drive: linkedDoc } : {}),
    })
      .then(() => {
        toast({ message: "Learning your writing style", icon: "running" });
        onOpenChange(false);
      })
      .catch((e: unknown) => setParseError(e instanceof ConvexError ? String(e.data) : "Couldn’t start learning style."))
      .finally(() => setSubmitting(false));
  };

  // Unmount the sheet immediately. Its exit animation would treat a quick Picker cancel as an outside tap.
  if (choosingDoc) return null;
  const words = text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;
  const canSubmit = !loadingInput && !submitting && words >= 120;

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={replacing ? "Replace style reference" : "Add a style reference"}
      footer={
        <>
          <Button variant="ghost" detail="Closes without changing your style reference." note="Free" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={submitting}
            loadingLabel="Starting"
            reason={!canSubmit ? (loadingInput ? "Reading file…" : "Add at least 120 words first") : undefined}
            detail="Learns writing style from the preview below and discards the raw text afterward. Never copies facts or claims."
            note={`${cost}. From your AI budget.`}
            onClick={submit}
          >
            Learn style
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="label" muted>
          CareerBot learns cadence, openings and rhythm from this resume, then discards its text. Nothing from this resume is ever added to your career record.
        </Text>
        <SegmentedControl
          label="Source"
          hideLabel
          value={tab}
          onChange={(next: InputTab) => {
            if (next === tab) return;
            reset();
            setTab(next);
          }}
          options={[
            { value: "paste", label: "Paste" },
            { value: "file", label: "Upload file" },
            { value: "drive", label: "Google Doc" },
          ]}
        />

        {tab === "file" && (
          <FileDrop
            action="Choose a resume file"
            hint="PDF, Word (.docx), .txt or .md — parsed in your browser, never uploaded raw"
            accept={REFERENCE_ACCEPT}
            wrongType="Choose a .pdf, .docx, .txt or .md file."
            file={file}
            onFile={handleFile}
            onRemove={reset}
            error={parseError ?? undefined}
          />
        )}

        {tab === "drive" && (
          <div className="flex flex-col gap-2 rounded-sm border bg-subtle p-3">
            {driveStatus?.connected && driveStatus.picker ? (
              <>
                <Text size="sm">
                  Pick a native Google Doc from <strong>{driveStatus.connected.account}</strong>. CareerBot only reads this doc and never edits or syncs it.
                </Text>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    icon="google"
                    loading={loadingInput}
                    loadingLabel="Reading Doc"
                    detail="Choose a Google Doc. CareerBot reads it for style and checks for changes without editing it."
                    note="Free · Read-only"
                    {...preparePicker}
                    onClick={() => void handlePickDrive()}
                  >
                    {linkedDoc ? "Pick a different Google Doc" : "Pick a Google Doc"}
                  </Button>
                  {linkedDoc && <span className="text-label leading-label text-muted">Linked: {linkedDoc.name}</span>}
                </div>
              </>
            ) : (
              <div className="flex flex-col items-start gap-2">
                <Text size="sm" muted>
                  Connect Google Drive in Settings to link a Google Doc (read-only), or use Paste or Upload file here.
                </Text>
                <Link href="/settings?section=connections" className={buttonLook("secondary", "", "sm")}>
                  <Icons.openElsewhere aria-hidden="true" />
                  Open Connections
                </Link>
              </div>
            )}
          </div>
        )}

        {warning && (
          <p role="status" className="rounded-sm bg-caution-subtle px-3 py-2 text-body-sm leading-body-sm text-caution-text">
            {warning}
          </p>
        )}
        {parseError && tab !== "file" && <p className="text-body-sm leading-body-sm text-red">{parseError}</p>}

        {(tab === "paste" || text.length > 0) && (
          <>
            <Field label="Name (optional)">
              {(p) => <Input placeholder="e.g. Handcrafted 2026 resume" value={label} onChange={(e) => setLabel(e.target.value)} {...p} />}
            </Field>
            <Field
              label={tab === "paste" ? "Reference resume text" : "What CareerBot read (editable before learning)"}
              hint={`${words.toLocaleString("en-US")} words · Contact info is scrubbed before analysis`}
            >
              {(p) => (
                <Textarea
                  rows={8}
                  grow={false}
                  placeholder="Paste a resume whose writing style you want CareerBot to match…"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    // Editing text after picking a Drive doc still keeps the linked Doc unless they clear it.
                  }}
                  {...p}
                />
              )}
            </Field>
          </>
        )}
      </div>
    </Dialog>
  );
}
