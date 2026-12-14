"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { BuiltOnPeek } from "@/components/BuiltOn";
import { lineSources } from "../storyQuotes";
import { factsOn } from "../../../convex/factsSwitch";
import { Button } from "@/components/Button";
import { Textarea } from "@/components/Field";
import { Icons } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../costs";
import { TeachTaste } from "../shell/TeachTaste";
import { PausedRequest } from "./PausedRequest";
import { day } from "./dates";
import type { Pursuit } from "./words";

// Ask about this role, in the third pane: the conversation kept with the pursuit. Each answer shows what it's built on
// (the passages of their stories it quotes), with Keep (to the pursuit's answers) and Copy; a message that told
// something new says it was kept as a note in their stories. ⌘↵ sends.
export function Ask({ pursuitId, saved }: { pursuitId: Id<"pursuits">; saved: Pursuit["savedPosting"] }) {
  const data = useQuery(api.ask.conversation, { pursuitId });
  const costs = useQuery(api.estimates.costs, {});
  const ask = useMutation(api.ask.ask);
  const keep = useMutation(api.ask.keep);
  const [text, setText] = useState("");
  if (!data) return null;
  const busy = data.last?.status === "queued" || data.last?.status === "running";
  const pausedId = data.last?.pausedId;
  const send = () => {
    if (busy || pausedId || !text.trim()) return;
    void ask({ pursuitId, text }).then(
      () => setText((draft) => draft === text ? "" : draft),
      (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t send it.", icon: "failed" }),
    );
  };
  return (
    <div className="flex min-h-full flex-col gap-4">
      <div className="flex flex-1 flex-col gap-4">
        {saved && (
          <Text size="sm" className="border-l-2 border-steel pl-3 wrap-anywhere">
            {saved.title} · saved {day(saved.savedAt)}. {saved.description ? "New answers use this copy." : "No saved description. Links aren’t read."}
          </Text>
        )}
        {!data.messages.length && <Text size="sm" muted>Paste a question from the application, or ask anything about the role.</Text>}
        {data.messages.map((m) =>
          m.from === "you" ? (
            <div key={m.id} className="flex flex-col gap-2 self-end md:ml-10">
              <Text className="rounded-sm border bg-surface px-3 py-2 whitespace-pre-line">{m.text}</Text>
              {m.learned && (
                <div className="flex items-center gap-2 rounded-sm bg-surface px-3 py-2 text-body-sm leading-body-sm text-muted">
                  <Icons.review aria-hidden size={14} />
                  <span className="flex-1">{factsOn() ? "Sent to your Record for review" : "Kept as a note in your stories"}</span>
                  <Link href={factsOn() ? "/review" : "/record"} className="font-medium text-text hover:underline">
                    Open
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <div key={m.id} className="flex flex-col gap-2">
              <Text className="whitespace-pre-line">{m.text}</Text>
              <div className="flex flex-wrap items-center gap-1">
                {lineSources(m, data.facts, data.stories).length > 0 && <BuiltOnPeek sources={lineSources(m, data.facts, data.stories)} />}
                <span className="flex-1" />
                <TeachTaste source="pursuit" />
                {m.kept ? (
                  <StatusTag tone="good" icon="approve">
                    Kept
                  </StatusTag>
                ) : m.sources?.some((s) => {
                  const story = data.stories[s.narrativeId];
                  return !story || story.unavailable || (story.version !== undefined && story.version !== s.version);
                }) ? <StatusTag tone="caution">Story changed. Ask again.</StatusTag> : (
                  <Button size="sm" variant="ghost" icon="approve" detail="Saves this answer to the pursuit's Answers." note="Free" onClick={() => void keep({ messageId: m.id }).catch((error: unknown) => toast({ message: error instanceof ConvexError ? String(error.data) : "Couldn’t save this answer.", icon: "failed" }))}>
                    Keep
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon="copy" detail="Copies the answer." note="Free" onClick={() => void navigator.clipboard.writeText(m.text).then(() => toast({ message: "Copied the answer", icon: "copy" }))}>
                  Copy
                </Button>
              </div>
            </div>
          ),
        )}
        {busy && (
          <Text size="sm" muted className="flex items-center gap-2">
            <Spinner className="text-steel" /> Writing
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
          <PausedRequest jobId={pausedId} amount={aboutUsd(costs?.ask)} error={data.last?.error}>
            The last answer is paused. Resume or Cancel it before asking another question.
          </PausedRequest>
        )}
        <Textarea aria-label="Your question" rows={3} value={text} placeholder="Paste an application question, or ask about this role" onChange={(e) => setText(e.target.value)} />
        <div className="flex items-center gap-3">
          <span className="flex-1 text-label leading-label text-muted">Answers you keep go to Answers</span>
          <span className="text-label leading-label text-muted tabular-nums">{aboutUsd(costs?.ask) ?? ""}</span>
          <Button
            size="sm"
            icon="ask"
            keys="⌘↵"
            detail="Answers from your stories, your approved record, the resume and the posting."
            note={aboutUsd(costs?.ask) ?? "Uses your AI budget"}
            reason={pausedId ? "Resume or cancel the last answer first." : busy ? "Writing the last answer." : !text.trim() ? "Write a question first." : undefined}
            onClick={send}
          >
            Ask
          </Button>
        </div>
      </div>
    </div>
  );
}
