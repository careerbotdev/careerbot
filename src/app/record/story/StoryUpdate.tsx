"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { CostAction } from "@/components/CostEstimate";
import { Icons } from "@/components/icons";
import { toast } from "@/components/Toast";
import { aboutUsd } from "../../costs";

// Update my story: what they corrected in the facts read from a story lives only in the facts, so the story still says
// the old thing. A line says how many corrections the story doesn't hold, with Update story; what comes back is a
// short list of passages to change, each as it reads now and as it will read, which they take (all, or all but the
// ones they untick) or leave. Additions wait here the same way: something new about this job in their own words
// (What you know, a follow-up answer, a note folded in), shown as the paragraph it adds at the end.

const failed = (e: unknown, fallback: string) => toast({ message: e instanceof ConvexError ? String(e.data) : fallback, icon: "failed" });

// `reason`: why it can't start right now (unsaved changes, still talking).
export function StoryUpdate({ id, reason }: { id: Id<"narratives">; reason?: string }) {
  const update = useQuery(api.storyUpdate.forStory, { id });
  const costs = useQuery(api.estimates.costs, {});
  const start = useMutation(api.storyUpdate.start);
  const accept = useMutation(api.storyUpdate.accept);
  const discard = useMutation(api.storyUpdate.discard);
  // The places of the changes they left out.
  const [without, setWithout] = useState<number[]>([]);
  const [busy, setBusy] = useState<"accept" | "discard" | null>(null);
  if (!update) return null;

  if (update.changes) {
    const changes = update.changes;
    const taken = changes.filter((c, i) => c.fits && !without.includes(i)).length;
    const done = () => {
      setBusy(null);
      setWithout([]);
    };
    return (
      <section aria-label="Changes to your story" className="flex max-w-[600px] min-w-0 flex-col gap-3">
        <h2 className="text-label leading-label font-medium text-text">Changes to your story</h2>
        <ul className="flex flex-col gap-4">
          {changes.map((c, i) => (
            <li key={i} className="flex min-w-0 items-start gap-3">
              <span className="flex pt-1.5">
                <Checkbox
                  hideLabel
                  label={`Make change ${i + 1}`}
                  checked={c.fits && !without.includes(i)}
                  disabled={!c.fits || busy !== null}
                  onChange={(on) => setWithout(on ? without.filter((w) => w !== i) : [...without, i])}
                />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                {!c.add && (
                  <div className={`rounded-sm px-2 py-1 ${c.fits ? "bg-red/6 shadow-[inset_2px_0_0_var(--color-red)]" : ""}`}>
                    <span className="sr-only">Now: </span>
                    <p className="text-body-md leading-body-md break-words whitespace-pre-line text-muted line-through">{c.find}</p>
                  </div>
                )}
                <div className={`rounded-sm px-2 py-1 ${c.fits ? "bg-good-subtle shadow-[inset_2px_0_0_var(--color-good)]" : ""}`}>
                  <span className="sr-only">{c.add ? "Adds at the end: " : "Will read: "}</span>
                  <p className={`text-body-md leading-body-md break-words whitespace-pre-line ${c.fits ? "text-text" : "text-muted"}`}>{c.put}</p>
                </div>
                {(c.why || !c.fits || c.add) && (
                  <p className="px-2 text-body-sm leading-body-sm break-words text-muted">{[c.add ? "Adds at the end" : "", c.why, c.fits ? "" : "This passage changed since"].filter(Boolean).join(" · ")}</p>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            loading={busy === "accept"}
            loadingLabel="Updating"
            disabled={busy === "discard"}
            reason={busy !== null ? undefined : (reason ?? (taken ? undefined : "Tick a change first"))}
            detail="Saves the story with these changes as a new version. Your earlier version stays in History."
            note="Free"
            onClick={() => {
              setBusy("accept");
              void accept({ id, without })
                .then(
                  (version) => toast({ message: `Story updated · version ${version}`, icon: "done" }),
                  (e: unknown) => failed(e, "Couldn’t update the story."),
                )
                .finally(done);
            }}
          >
            Update story
          </Button>
          <Button
            disabled={busy !== null}
            detail="Keeps the story as it is. These corrections aren’t offered for it again, and a note offered here stays a note."
            note="Free"
            onClick={() => {
              setBusy("discard");
              void discard({ id })
                .then(
                  () => toast({ message: "Left as it is" }),
                  (e: unknown) => failed(e, "Couldn’t leave it."),
                )
                .finally(done);
            }}
          >
            Leave it as it is
          </Button>
        </div>
      </section>
    );
  }

  if (!update.corrections) return null;
  const status = update.last?.status;
  const updating = status === "queued" || status === "running";
  const cost = aboutUsd(costs?.storyUpdate);
  const button = {
    loading: updating,
    loadingLabel: "Updating",
    reason: updating ? undefined : reason,
    detail: "Writes what you corrected in this story’s facts into the story, as changes for you to take or leave.",
    onClick: () =>
      void start({ id }).then(
        (job) => job === null && toast({ message: "Already updating this story.", icon: "failed" }),
        (e: unknown) => failed(e, "Couldn’t start updating."),
      ),
    children: "Update story",
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 text-body-sm leading-body-sm text-muted">
          Your record has {update.corrections} {update.corrections === 1 ? "correction" : "corrections"} this story doesn’t say yet.
        </p>
        {status === "paused" ? (
          <span className="text-body-sm leading-body-sm text-caution-text">Waiting for budget</span>
        ) : cost ? (
          <CostAction amount={cost} {...button} />
        ) : (
          <Button note="Uses your AI budget" {...button} />
        )}
      </div>
      {status === "failed" && (
        <p className="flex items-start gap-1.5 text-body-sm leading-body-sm break-words text-text">
          <Icons.failed aria-hidden className="mt-0.5 shrink-0 text-red" />
          The last try failed: {update.last?.error ?? "try again."}
        </p>
      )}
    </div>
  );
}
