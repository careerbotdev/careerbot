"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ResumeDoc, StorySource } from "../../../convex/resumeDoc";
import { BuiltOn } from "@/components/BuiltOn";
import { quotesOf, type StoryNames } from "../storyQuotes";
import { Button } from "@/components/Button";
import { StatusTag } from "@/components/StatusTag";
import { toast } from "@/components/Toast";
import { WriteAgain } from "@/components/WriteAgain";

export type WordingTarget = { text?: string; roleKey?: string; projectKey?: string; highlights?: true };
const failed = (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t change the wording.", icon: "failed" });

export function RewriteControl({ id, target, amount, open, onOpenChange }: { id: Id<"resumes">; target: WordingTarget; amount: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const rewrite = useMutation(api.resume.rewritePart);
  const [note, setNote] = useState("");
  const title = target.text === undefined ? "Rewrite summary" : "Rewrite this line";
  const detail = "Writes new wording in the currently selected resume voice, from the visible resume and your stories, without changing your stories. The current wording stays until you Keep the draft; Discard leaves it unchanged.";
  return <WriteAgain title={title} trigger={<Button variant="ghost" size="sm" className="h-6" detail={detail} note={amount} onClick={() => onOpenChange(true)}>Rewrite</Button>} examples={["Make it more concise", "Lead with the result"]} line={detail} amount={amount} note={note} onNote={setNote} open={open} onOpenChange={onOpenChange} onWrite={(guidance) => void rewrite({ id, ...target, ...(guidance ? { note: guidance } : {}) }).then(() => { setNote(""); toast({ message: "Writing a wording draft. Your resume stays usable.", icon: "running" }); }, failed)} />;
}

export function WordingReview({ id, doc, stories, canEdit = true }: { id: Id<"resumes">; doc: ResumeDoc; stories: StoryNames; canEdit?: boolean }) {
  const data = useQuery(api.resume.partReview, { id });
  const decide = useMutation(api.resume.decidePart);
  const restore = useMutation(api.resume.restorePart);
  const [historyOpen, setHistoryOpen] = useState(false);
  const older = usePaginatedQuery(api.resume.earlierEdits, historyOpen && data?.archived ? { id } : "skip", { initialNumItems: 1 });
  if (!data) return null;
  const writing = data.last?.status === "queued" || data.last?.status === "running";
  const draft = data.draft;
  const count = data.history.length + (data.archived ?? 0);
  if (!draft && !writing && !count && data.last?.status !== "failed" && data.last?.status !== "paused") return null;
  const where = (at: { roleKey?: string; projectKey?: string; highlights?: true }) => {
    if (at.highlights) return "Highlights";
    if (at.projectKey) return doc.projects?.find((p) => p.projectKey === at.projectKey)?.name ?? "Project";
    const role = doc.experience.find((e) => e.roleKey === at.roleKey);
    return role ? `${role.title} · ${role.employer}` : "Resume";
  };
  const evidence = (row: { sources?: StorySource[]; stale: boolean; changedClaim?: boolean }) => <>
    {row.stale
      ? <StatusTag tone="problem">{row.sources?.length ? "Story changed or unavailable" : "No passages saved"}</StatusTag>
      : <StatusTag tone={row.changedClaim ? "caution" : "info"}>{row.changedClaim ? "Check for a changed claim" : "Wording change"}</StatusTag>}
    {!!row.sources?.length && <BuiltOn sources={quotesOf(row.sources, stories)} className="min-w-0 break-words" />}
  </>;
  return <section className="flex min-w-0 flex-col gap-3 border-b px-4 py-3" aria-label="Wording drafts">
    {writing && <StatusTag tone="info">Writing wording draft</StatusTag>}
    {data.last?.status === "paused" && <StatusTag tone="info">Waiting for AI budget</StatusTag>}
    {data.last?.status === "failed" && !draft && <p className="text-body-sm text-muted">{data.last.error ?? "Couldn’t write the wording. Try again."}</p>}
    {draft && <>
      <h3 className="text-body-sm font-medium">{draft.summary ? "Summary draft" : "Line draft"}</h3>
      {!draft.summary && <p className="text-label text-muted">{where(draft)}</p>}
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <div className="min-w-0"><p className="text-label text-muted">Current when requested</p><p className="break-words text-body-sm">{draft.original}</p></div>
        <div className="min-w-0"><p className="text-label text-muted">Proposed</p><p className="break-words text-body-sm">{draft.text}</p></div>
      </div>
      {evidence(draft)}
      <p className="text-body-sm text-muted">{draft.stale ? "Discard this draft and rewrite it from your current stories." : "Check who did the work, what changed and which figures were estimates."}</p>
      <div className="flex flex-wrap gap-2">
        {canEdit && !draft.stale && <Button variant="primary" icon="approve" detail="Uses this wording and these passages on this resume only. The previous wording remains in Wording history." note="Free · Restore from Wording history" onClick={() => void decide({ id, keep: true }).catch(failed)}>Keep</Button>}
        <Button icon="reject" detail="Leaves the current wording unchanged and keeps this proposal in Wording history." note="Free" onClick={() => void decide({ id, keep: false }).catch(failed)}>Discard</Button>
      </div>
    </>}
    {count > 0 && <>
      <Button variant="ghost" size="sm" className="w-fit" aria-expanded={historyOpen} detail="Shows every kept or discarded wording proposal and its writing details." note="Free" onClick={() => setHistoryOpen(!historyOpen)}>Wording history · {count}</Button>
      {historyOpen && <div className="flex min-w-0 flex-col gap-3 text-body-sm">
        {[...data.history].reverse().concat(older.results).map((h) => <div key={h.at} className="flex min-w-0 flex-col gap-1 border-l pl-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{h.summary ? "Summary" : "Line"}</span>
            {!h.summary && <span className="text-label text-muted">{where(h)}</span>}
            <StatusTag tone="neutral">{h.state === "kept" ? "Kept" : h.state === "discarded" ? "Discarded" : "Restored"}</StatusTag>
          </div>
          <p className="break-words text-muted">{h.original}</p>
          <p className="break-words">{h.text}</p>
          {evidence(h)}
          {h.note && <p className="break-words text-muted">{h.note}</p>}
          <span className="break-words text-label text-muted">{new Date(h.at).toLocaleString()} · {h.model}</span>
          {canEdit && h.state === "kept" && <Button variant="ghost" size="sm" className="w-fit" icon="undo" detail="Restores just this wording if it and the stories it rests on haven't changed. Other edits, pins, hidden choices and order stay as they are. Sent copies never change." note="Free" onClick={() => void restore({ id, at: h.at }).catch(failed)}>Restore previous wording</Button>}
        </div>)}
        {older.status === "CanLoadMore" && <Button detail="Show the previous version of this part." note="Free" variant="ghost" size="sm" onClick={() => older.loadMore(1)}>Earlier wording</Button>}
      </div>}
    </>}
  </section>;
}
