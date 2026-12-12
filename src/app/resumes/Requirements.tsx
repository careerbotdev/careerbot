"use client";

import type { StorySource } from "../../../convex/resumeDoc";
import { BuiltOnPeek } from "@/components/BuiltOn";
import { quotesOf, type StoryNames } from "../storyQuotes";
import { FitWord } from "@/components/StatusTag";

type Requirement = { requirement: string; strength: "strong" | "partial" | "thin"; factIds: string[]; sources?: StorySource[]; note?: string };

// "5 of 11 strong".
export const strongOf = (requirements: { strength: string }[]) => `${requirements.filter((r) => r.strength === "strong").length} of ${requirements.length} strong`;

// A tailored resume's requirements map: each requirement of the posting, how strongly their stories show it (Strong,
// Some, or Weak; None when nothing they told speaks to it), and the passages it rests on (on maps from before, facts).
export function Requirements({ requirements, facts, stories }: { requirements: Requirement[]; facts: Record<string, string>; stories: StoryNames }) {
  return (
    <ul className="flex flex-col gap-1">
      {requirements.map((r, i) => (
        <li key={i} className="flex items-start gap-3 rounded-sm py-1">
          <FitWord level={r.strength === "strong" ? "strong" : r.strength === "partial" ? "some" : r.factIds.length || r.sources?.length ? "weak" : "none"} className="w-12 shrink-0 text-body-sm leading-body-sm" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-body-sm leading-body-sm text-text">{r.requirement}</span>
            {r.note && <span className="text-label leading-label text-muted">{r.note}</span>}
          </span>
          {(r.factIds.length > 0 || !!r.sources?.length) && (
            <BuiltOnPeek align="end" sources={[...quotesOf(r.sources, stories), ...r.factIds.map((id) => ({ kind: "fact" as const, text: facts[id] ?? "No longer in your record", source: "Fact", approved: id in facts }))]} />
          )}
        </li>
      ))}
    </ul>
  );
}
