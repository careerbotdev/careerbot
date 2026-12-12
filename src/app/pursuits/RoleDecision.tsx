import { type Decision, recommendation } from "../../../convex/limitBuckets";
import type { FitLevel } from "@/components/ScoreBadge";
import { StatusTag } from "@/components/StatusTag";

// A score describes the work. Keep the advice and the evidence for this direction together,
// including missing facts even when a different limit is already enough to rule it out.
type Verdict = { level: FitLevel | null; decision: Decision };

export function DecisionLine({ level, decision, reasonInTag }: Verdict & { reasonInTag?: boolean }) {
  const { conflicts, preferences, unknowns } = decision;
  const reason = conflicts[0] ?? preferences[0] ?? unknowns[0];
  if (!level && !reason) return null;
  return (
    <span className="block min-w-0 text-body-sm leading-body-sm wrap-anywhere whitespace-normal text-muted">
      <span className={`font-medium ${reason ? "text-caution-text" : "text-text"}`}>{recommendation(level, decision)}</span>
      {!!unknowns.length && !!(conflicts.length || preferences.length) && " · Details missing"}
      {reason && !reasonInTag && <span className="line-clamp-2">{reason}</span>}
    </span>
  );
}

export function RoleDecision({ level, decision, stale }: Verdict & { stale?: boolean }) {
  const { conflicts, preferences, unknowns } = decision;
  const tone = conflicts.length ? "problem" : preferences.length || unknowns.length ? "caution" : "neutral";
  return (
    <div className="flex min-w-0 flex-col gap-1 text-body-sm leading-body-sm wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <StatusTag tone={tone}>{recommendation(level, decision)}</StatusTag>
        {stale && <span className="text-caution-text">Fit may be out of date</span>}
      </div>
      {conflicts.length > 0 && <p>Firm limit: {conflicts.join("; ")}</p>}
      {preferences.length > 0 && <p>Preference: {preferences.join("; ")}</p>}
      {unknowns.length > 0 && <p>Unknown: {unknowns.join("; ")}</p>}
    </div>
  );
}
