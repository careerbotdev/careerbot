"use client";

import { useRef, useState } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { type Contact, type ResumeDoc, toHtml, toMarkdown, toPlain, toRtf } from "../../../convex/resumeDoc";
import { Button, type ButtonSize } from "@/components/Button";
import { Menu, type MenuEntry } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { useDriveEntries } from "./Drive";

// Export: the resume as shown (`present` in resumeDoc.ts) as a PDF or Word file, formatted for pasting into Google Docs
// or Word, or as plain text, Markdown, HTML or RTF to copy or download. Every format is made from the same structure,
// with the contact block at the top. Files need a name at the top first. With `resumeId`, its Google Doc in the
// CareerBot folder too (Drive.tsx).

const TEXTS = [
  { key: "md", label: "Markdown", mime: "text/markdown", make: toMarkdown },
  { key: "html", label: "HTML", mime: "text/html", make: toHtml },
  { key: "rtf", label: "RTF", mime: "application/rtf", make: toRtf },
] as const;

function save(blob: Blob, file: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file;
  a.click();
  // Defer revocation so Safari finishes starting the blob download before the URL is freed.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

class ExportLoadError extends Error {}

// Static imports ship the PDF, font and Word libraries even to people just reading or copying a resume.
async function loadExportFiles() {
  try {
    return await import("./exportFiles");
  } catch {
    throw new ExportLoadError("Couldn’t load the download tools. Check your connection and try again.");
  }
}

// Save a resume as a PDF named `stem`; a failure says why in a toast.
export async function downloadPdf(doc: ResumeDoc, contact: Contact, stem: string) {
  try {
    const { toPdf } = await loadExportFiles();
    save(new Blob([new Uint8Array(await toPdf(doc, contact))], { type: "application/pdf" }), `${stem}.pdf`);
  } catch (e) {
    toast({ message: e instanceof Error ? e.message : "Couldn’t make the PDF.", icon: "failed" });
  }
}

// The export entries, for the Export button and ⌘K. `name` is the file name's stem ("Supply Chain Product resume").
export function useExport({ doc, contact, name, resumeId }: { doc: ResumeDoc | null; contact: Contact | null; name: string; resumeId?: Id<"resumes"> }) {
  const drive = useDriveEntries(resumeId);
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  if (!doc) return [];
  const stem = `${contact?.name ? `${contact.name} - ` : ""}${name}`;
  const noName = contact?.name ? undefined : "Add your name at the top of the resume first.";
  // Export and the pane's other menu share these entries. A selection can outlive its menu.
  const action = (work: () => Promise<void>, failure: string, copied?: string) => ({
    disabled: pending,
    reason: pending ? "Wait for the current export to finish." : undefined,
    onSelect: async () => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      try {
        await work();
        if (copied) toast({ message: `Copied ${copied}`, icon: "copy" });
      } catch (e) {
        toast({ message: e instanceof ExportLoadError ? e.message : failure, icon: "failed" });
      } finally {
        running.current = false;
        setPending(false);
      }
    },
  });
  const formatted = () => navigator.clipboard.write([
    new ClipboardItem({ "text/html": new Blob([toHtml(doc, contact)], { type: "text/html" }), "text/plain": new Blob([toPlain(doc, contact)], { type: "text/plain" }) }),
  ]);
  const text = (make: (d: ResumeDoc, c?: Contact | null) => string, what: string) =>
    action(() => navigator.clipboard.writeText(make(doc, contact)), "Couldn’t copy.", what);
  const entries: MenuEntry[] = [
    { label: "Download PDF", icon: "export", hint: "US Letter", detail: "Saves this resume as shown, as a PDF.", note: "Free", ...action(() => downloadPdf(doc, contact!, stem), "Couldn’t make the PDF."), ...(noName ? { disabled: true, reason: noName } : {}) },
    {
      label: "Download Word", icon: "export", hint: ".docx", detail: "Saves this resume as shown, as a Word file.", note: "Free",
      ...action(async () => {
        const { toDocx } = await loadExportFiles();
        save(await toDocx(doc, contact!), `${stem}.docx`);
      }, "Couldn’t make the Word file. Try again."),
      ...(noName ? { disabled: true, reason: noName } : {}),
    },
    "separator",
    { label: "Copy for Google Docs", icon: "copy", hint: "Or Word", detail: "Copies the resume with its headings and bullets, to paste into Google Docs or Word.", note: "Free", ...action(formatted, "Couldn’t copy.", "with headings and bullets") },
    { label: "Copy plain text", icon: "copy", detail: "Copies the resume as plain text.", note: "Free", ...text(toPlain, "as plain text") },
    {
      label: "Markdown, HTML or RTF",
      icon: "copy",
      items: [
        ...TEXTS.map((t) => ({ label: `Copy ${t.label}`, detail: `Copies the resume as ${t.label}.`, note: "Free", ...text(t.make, `as ${t.label}`) })),
        "separator" as const,
        ...TEXTS.map((t) => ({ label: `Download ${t.label}`, detail: `Saves the resume to a file, as ${t.label}.`, note: "Free", onSelect: () => save(new Blob([t.make(doc, contact)], { type: t.mime }), `${stem}.${t.key}`) })),
        { label: "Download plain text", detail: "Saves the resume to a file, as plain text.", note: "Free", onSelect: () => save(new Blob([toPlain(doc, contact)], { type: "text/plain" }), `${stem}.txt`) },
      ],
    },
    ...(drive.length ? ["separator" as const, ...drive] : []),
  ];
  return entries;
}

// A stand-alone menu in Pursuits. Resumes shares the pane’s entries with its other menu.
export function ExportMenu(props: Parameters<typeof useExport>[0]) {
  const items = useExport(props);
  return <ExportButton items={items} />;
}

export function ExportButton({ items, primary = false, size = "md", className = "" }: { items: MenuEntry[]; primary?: boolean; size?: ButtonSize; className?: string }) {
  return (
    <Menu
      label="Export"
      align="start"
      items={items}
      trigger={
        <Button variant={primary ? "primary" : "secondary"} size={size} icon="export" iconEnd="expand" disabled={!items.length} className={className}>
          Export
        </Button>
      }
    />
  );
}
