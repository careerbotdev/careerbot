"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { factsOn } from "../../../convex/factsSwitch";
import { Button } from "@/components/Button";
import { Textarea } from "@/components/Field";
import { Icons } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../costs";
import { PausedRequest } from "../pursuits/PausedRequest";
import { EXPLAIN, FREE_UNDO } from "./words";

// Revise by conversation, in the third pane: discuss whole-resume changes and review each proposed version inline with
// Compare, Keep, and Discard before anything replaces the current resume. ⌘↵ sends.
export function RevisePane({
  directionId,
  onCompare,
  onDecided,
}: {
  directionId: Id<"items"> | null;
  onCompare: (proposedId: Id<"resumes">) => void;
  onDecided: () => void;
}) {
  const scope = directionId ? { directionId } : {};
  const data = useQuery(api.reviseResume.conversation, scope);
  const costs = useQuery(api.estimates.costs, {});
  const sendMsg = useMutation(api.reviseResume.send);
  const keep = useMutation(api.resume.keep);
  const discard = useMutation(api.resume.discard);
  const reopen = useMutation(api.resume.reopen);
  const [text, setText] = useState("");
  if (!data) return null;
  const busy = data.last?.status === "queued" || data.last?.status === "running";
  const pausedId = data.last?.pausedId;
  const estimate = aboutUsd(costs?.resumeRevise ?? (directionId ? costs?.directionResume : costs?.resume));
  const send = () => {
    if (busy || pausedId || !text.trim()) return;
    const draft = text;
    void sendMsg({ ...scope, text: draft }).then(
      () => setText((cur) => (cur === draft ? "" : cur)),
      (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t send that.", icon: "failed" }),
    );
  };
  const decide = (id: Id<"resumes">, kind: "keep" | "discard") =>
    void (kind === "keep" ? keep({ id }) : discard({ id })).then(
      () => {
        onDecided();
        toast({
          message: kind === "keep" ? "Kept the revised version" : "Discarded the revised version",
          icon: kind === "keep" ? "approve" : "reject",
          action: { label: "Undo", key: "U", run: () => void reopen({ id }).catch((e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t undo.", icon: "failed" })) },
        });
      },
      (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t save that.", icon: "failed" }),
    );
  return (
    <div className="flex min-h-full flex-col gap-4">
      <div className="flex flex-1 flex-col gap-4">
        {!data.messages.length && (
          <Text size="sm" muted>
            Say what you’d like to change across this resume — what to lead with, tighten, reframe or cut. Each reply creates a draft to compare, keep or discard.
          </Text>
        )}
        {data.messages.map((m) =>
          m.from === "you" ? (
            <div key={m.id} className="flex flex-col gap-2 self-end md:ml-10">
              <Text className="rounded-sm border bg-surface px-3 py-2 whitespace-pre-line">{m.text}</Text>
              {m.learned && (
                <div className="flex items-center gap-2 rounded-sm bg-surface px-3 py-2 text-body-sm leading-body-sm text-muted">
                  <Icons.review aria-hidden size={14} />
                  <span className="flex-1">{factsOn() ? "Sent to your Record for review" : "Kept as a note in your stories"}</span>
                  <Link href={factsOn() ? "/review" : "/record/story"} className="font-medium text-text hover:underline">
                    Open
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <div key={m.id} className="flex flex-col gap-2">
              <Text className="whitespace-pre-line">{m.text}</Text>
              {m.proposedId && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {m.proposedState === "waiting" ? (
                    <>
                      <Button size="sm" variant="ghost" icon="switch" detail="Shows this revision beside your current resume, with what changed." note="Free" onClick={() => onCompare(m.proposedId!)}>
                        Compare
                      </Button>
                      <Button size="sm" variant="primary" icon="approve" detail={EXPLAIN.keep} note={FREE_UNDO} onClick={() => decide(m.proposedId!, "keep")}>
                        Keep
                      </Button>
                      <Button size="sm" variant="ghost" icon="reject" detail={EXPLAIN.discard} note={FREE_UNDO} onClick={() => decide(m.proposedId!, "discard")}>
                        Discard
                      </Button>
                    </>
                  ) : m.proposedState === "kept" ? (
                    <StatusTag tone="good" icon="approve">
                      Kept
                    </StatusTag>
                  ) : (
                    <StatusTag tone="neutral">Discarded</StatusTag>
                  )}
                </div>
              )}
            </div>
          ),
        )}
        {busy && (
          <Text size="sm" muted className="flex items-center gap-2">
            <Spinner className="text-steel" /> Revising
          </Text>
        )}
        {!busy && data.last?.status === "failed" && <Text size="sm">The last try failed: {data.last.error}</Text>}
      </div>
      <div
        className="sticky bottom-0 flex flex-col gap-1.5 bg-inherit pt-2 pb-1"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            send();
          }
        }}
      >
        {pausedId && (
          <PausedRequest jobId={pausedId} amount={estimate} error={data.last?.error}>
            The last revision is paused. Resume or Cancel it before sending another message.
          </PausedRequest>
        )}
        <Textarea aria-label="What to change on this resume" rows={3} value={text} placeholder="Tighten the summary, lead with enterprise work, cut older details…" onChange={(e) => setText(e.target.value)} />
        <div className="flex items-center gap-3">
          <span className="flex-1 text-label leading-label text-muted">Creates a draft to review before keeping</span>
          <span className="text-label leading-label text-muted tabular-nums">{estimate ?? ""}</span>
          <Button
            size="sm"
            icon="ask"
            keys="⌘↵"
            detail="Writes a full revised draft from your stories and approved record. Your current resume stays untouched until you click Keep."
            note={estimate ?? "Uses your AI budget"}
            reason={pausedId ? "Resume or cancel the last revision first." : busy ? "Writing the last revision." : !text.trim() ? "Say what you’d like to change first." : undefined}
            onClick={send}
          >
            Revise
          </Button>
        </div>
      </div>
    </div>
  );
}
