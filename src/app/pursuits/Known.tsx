"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Button } from "@/components/Button";
import { CostAction } from "@/components/CostEstimate";
import { Input, Textarea } from "@/components/Field";
import { KeyHint } from "@/components/Kbd";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../costs";
import { KNOWN_GROUPS, type Pursuit } from "./words";

// What you know, on an internal move's Overview: a box to say what they know as an insider (Sort it sorts it into
// three kinds), then the sorted items by kind, each saying where it's used, to approve, edit or leave out. Nothing is
// used until it's approved; every decision can be undone. Long names and sentences wrap, and the actions go under the
// words when the pane is narrow.

type Item = Pursuit["known"][number];
type State = Item["state"];
type Before = { at: number; state: State; text: string; name: string | null }[];

const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });

export function WhatYouKnow({ p }: { p: Pursuit }) {
  const say = useMutation(api.known.say);
  const decide = useMutation(api.known.decide);
  const costs = useQuery(api.estimates.costs, {});
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<{ at: number; text: string; name: string | null } | null>(null);
  const status = p.knownLast?.status;
  const busy = sending || status === "queued" || status === "running";
  const cost = aboutUsd(costs?.ask) ?? "Uses your AI budget";
  const waiting = p.known.filter((k) => k.state === null);

  const sort = () => {
    if (busy || !text.trim()) return;
    setSending(true);
    void say({ id: p.id, text })
      .then(
        (job) => {
          if (!job) return toast({ message: "Already sorting what you said.", icon: "failed" });
          setText("");
          toast({ message: "Sorting what you know", icon: "running" });
        },
        (e: unknown) => failed(e, "Couldn’t start."),
      )
      .finally(() => setSending(false));
  };

  // Undo: each item back to the state it had, one call per state; an edit's words go back with it.
  const restore = (before: Before, words: boolean) => {
    const calls = words ? before.map((b) => decide({ id: p.id, at: [b.at], state: b.state, text: b.text, ...(b.name ? { name: b.name } : {}) })) : [...new Set(before.map((b) => b.state))].map((state) => decide({ id: p.id, at: before.filter((b) => b.state === state).map((b) => b.at), state }));
    void Promise.all(calls).catch((e: unknown) => failed(e, "Couldn’t undo that."));
  };
  const set = (at: number[], state: State, message: string) =>
    void decide({ id: p.id, at, state }).then(
      (before) => toast({ message, icon: state === "approved" ? "approve" : "done", action: { label: "Undo", key: "U", run: () => restore(before, false) } }),
      (e: unknown) => failed(e, "Couldn’t save that."),
    );
  const save = () => {
    if (!editing) return;
    const item = p.known[editing.at];
    if (!item || (editing.text.trim() === item.text && (editing.name ?? "").trim() === (item.name ?? ""))) return setEditing(null);
    void decide({ id: p.id, at: [editing.at], state: item.state, text: editing.text, ...(editing.name !== null ? { name: editing.name } : {}) }).then(
      (before) => {
        setEditing(null);
        toast({ message: "Saved", icon: "done", action: { label: "Undo", key: "U", run: () => restore(before, true) } });
      },
      (e: unknown) => failed(e, "Couldn’t save that."),
    );
  };

  return (
    <section aria-label="What you know" className="@container flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Text size="label">What you know</Text>
        <Textarea aria-label="What you know" rows={3} value={text} placeholder="Who suggested it, why the role is open, what your manager said. Type, paste or dictate." onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <CostAction
            size="sm"
            amount={cost}
            budget="From your AI budget"
            detail="Sorts what you said into things for your record, things about this pursuit and people who back you, for you to approve."
            note={`${cost} · Nothing is used until you approve it`}
            loading={busy}
            loadingLabel="Sorting"
            reason={!busy && !text.trim() ? "Say what you know first." : undefined}
            onClick={sort}
          >
            Sort it
          </CostAction>
          <Text size="sm" muted>
            Nothing is used until you approve it
          </Text>
          {status === "paused" && <StatusTag tone="info">Waiting for AI budget</StatusTag>}
        </div>
        {status === "failed" && <Text size="sm" className="break-words">The last try failed: {p.knownLast?.error}</Text>}
      </div>
      {p.known.length > 0 && (
        <>
          <Text size="sm" muted>
            Sorted from what you said, into three kinds. Each is used only where it says, and only once you approve it.
          </Text>
          {KNOWN_GROUPS.map((g) => {
            const items = p.known.filter((k) => k.kind === g.kind);
            if (!items.length) return null;
            return (
              <section key={g.kind} aria-label={g.title} className="flex min-w-0 flex-col gap-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <Text size="label">{g.title}</Text>
                  <Text size="label" muted className="font-normal">
                    {g.use}
                  </Text>
                </div>
                <ul className="flex flex-col border-b">
                  {items.map((k) => (
                    <li key={k.at} className="flex min-w-0 flex-col gap-2 border-t py-2.5 @lg:flex-row @lg:items-start @lg:gap-4">
                      {editing?.at === k.at ? (
                        <Editor value={editing.text} name={editing.name} label={k.name ?? k.text} onChange={(t) => setEditing({ ...editing, text: t })} onName={(n) => setEditing({ ...editing, name: n })} onSave={save} onCancel={() => setEditing(null)} />
                      ) : (
                        <>
                          <Words k={k} company={p.company} />
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            {(k.state === "approved" || k.read) && (
                              <StatusTag tone={k.state === "approved" ? "good" : "neutral"} icon={k.state === "approved" ? "approve" : undefined}>
                                {k.read ? "Sent to Review" : "Approved"}
                              </StatusTag>
                            )}
                            {k.state === null && (
                              <Button size="sm" detail={APPROVE[k.kind]} note="Free · Undo with U" onClick={() => set([k.at], "approved", k.kind === "record" ? "Approved · Goes to Review in a moment" : "Approved")}>
                                Approve
                              </Button>
                            )}
                            {k.state !== "out" && !k.read && (
                              <Button size="sm" detail={k.kind === "advocate" ? "Changes their name or what they said. It keeps its place and whether it’s approved." : "Changes its words. It keeps its place and whether it’s approved."} note="Free · Undo with U" onClick={() => setEditing({ at: k.at, text: k.text, name: k.kind === "advocate" ? (k.name ?? "") : null })}>
                                Edit
                              </Button>
                            )}
                            {k.state === "out" ? (
                              <Button size="sm" detail="Puts it back to wait for your approval." note="Free · Undo with U" onClick={() => set([k.at], null, "Put back")}>
                                Put back
                              </Button>
                            ) : (
                              <Button size="sm" detail={k.read ? "Stops using it here. What was read from it into your record is yours to reject in Review." : "Keeps it out of everything. You can put it back."} note="Free · Undo with U" onClick={() => set([k.at], "out", "Left out")}>
                                Leave out
                              </Button>
                            )}
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {waiting.length >= 2 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Button
                variant="primary"
                detail="Approves everything still waiting: what’s for your record goes to Review, the rest is used by Ask about this role."
                note="Free · Undo with U"
                onClick={() => set(waiting.map((k) => k.at), "approved", `Approved ${waiting.length}`)}
              >
                Approve all {waiting.length}
              </Button>
              <Text size="sm" muted>
                Free · Undo with U
              </Text>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// What approving does, by kind.
const APPROVE: Record<Item["kind"], string> = {
  record: "Sends it to your record as proposed facts to review. Resumes and fit can use them once you approve them there.",
  pursuit: "Lets Ask about this role use it for this pursuit. It never goes on a resume.",
  advocate: "Keeps this person on this pursuit, for Ask about this role to use.",
};

// An item's words: a person's name leads, with what they said and how they can help under it; something about the
// pursuit says what it's about under it. Left out: struck through and muted.
function Words({ k, company }: { k: Item; company: string }) {
  const out = k.state === "out";
  const main = k.kind === "advocate" ? (k.name ?? k.text) : k.text;
  const under = k.kind === "advocate" ? [k.name ? k.text : null, k.about].filter(Boolean).join(" · ") : k.kind === "pursuit" ? k.about : `Fact · ${company}`;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
      <Text size="sm" muted={out} className={out ? "line-through" : ""}>
        {main}
      </Text>
      {under && (
        <Text size="sm" muted className={out ? "line-through" : ""}>
          {under}
        </Text>
      )}
    </div>
  );
}

// Edit, in the item's place: ↵ saves, Esc cancels (and doesn't close the pursuit). A person who backs them has their
// name to put right too (a name said aloud is easily misheard).
function Editor({ value, name, label, onChange, onName, onSave, onCancel }: { value: string; name: string | null; label: string; onChange: (text: string) => void; onName: (name: string) => void; onSave: () => void; onCancel: () => void }) {
  return (
    <div
      className="flex min-w-0 flex-1 flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          onSave();
        }
      }}
    >
      {name !== null && <Input aria-label={`Name: ${label}`} value={name} onChange={(e) => onName(e.target.value)} />}
      <Textarea
        autoFocus
        aria-label={`Edit: ${label}`}
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        footer={
          <span className="flex items-center justify-end gap-3">
            <KeyHint keys="↵" onClick={onSave}>
              Save
            </KeyHint>
            <KeyHint keys="Esc" onClick={onCancel}>
              Cancel
            </KeyHint>
          </span>
        }
      />
    </div>
  );
}
