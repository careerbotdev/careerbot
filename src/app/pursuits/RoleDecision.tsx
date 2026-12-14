"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { type Decision, recommendation } from "../../../convex/limitBuckets";
import { Button } from "@/components/Button";
import type { FitLevel } from "@/components/ScoreBadge";
import { StatusTag } from "@/components/StatusTag";
import { toast } from "@/components/Toast";

export type ConflictLimit = { id: Id<"items">; label: string; kind: string; reason: string };

// A score describes the work. Keep the advice and the evidence for this direction together,
// including missing facts even when a different limit is already enough to set it aside.
type Verdict = { level: FitLevel | null; decision: Decision };

export function DecisionLine({ level, decision, reasonInTag }: Verdict & { reasonInTag?: boolean }) {
  const { conflicts, preferences, unknowns } = decision;
  const reason = conflicts[0] ?? unknowns[0] ?? preferences[0];
  if (!level && !reason) return null;
  return (
    <span className="block min-w-0 text-body-sm leading-body-sm wrap-anywhere whitespace-normal text-muted">
      <span className={`font-medium ${reason ? "text-caution-text" : "text-text"}`}>{recommendation(level, decision)}</span>
      {!!unknowns.length && !!conflicts.length && " · Check first"}
      {!!preferences.length && !!unknowns.length && !conflicts.length && " · Ranked lower"}
      {reason && !reasonInTag && <span className="line-clamp-2">{reason}</span>}
    </span>
  );
}

export function RoleDecision({ level, decision, stale, conflictLimits }: Verdict & { stale?: boolean; conflictLimits?: ConflictLimit[] }) {
  const setFirm = useMutation(api.goals.setLimitFirm);
  const { conflicts, preferences, unknowns, preferenceUnknowns } = decision;
  const tone = conflicts.length ? "problem" : unknowns.length || preferences.length ? "caution" : "neutral";
  const relax = (l: ConflictLimit) =>
    void setFirm({ id: l.id, firm: false }).then(
      () =>
        toast({
          message: `${l.label} is now a preference`,
          icon: "approve",
          action: { label: "Undo", key: "U", run: () => void setFirm({ id: l.id, firm: true }) },
        }),
      (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t update that limit.", icon: "failed" }),
    );
  return (
    <div className="flex min-w-0 flex-col gap-1 text-body-sm leading-body-sm wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <StatusTag tone={tone}>{recommendation(level, decision)}</StatusTag>
        {stale && <span className="text-caution-text">Fit may be out of date</span>}
      </div>
      {conflicts.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p>Set aside by: {conflicts.join("; ")}</p>
          {conflictLimits?.map((l) => (
            <Button
              key={l.id}
              size="sm"
              variant="ghost"
              detail={`Changes ${l.label} from Firm to Preference so matching roles stay in your main list, ranked lower.`}
              note="Free · Undo with U"
              onClick={() => relax(l)}
            >
              Make {l.label.toLowerCase()} a preference
            </Button>
          ))}
        </div>
      )}
      {unknowns.length > 0 && <p>Check first: {unknowns.join("; ")}</p>}
      {preferences.length > 0 && <p>Ranked lower: {preferences.join("; ")}</p>}
      {preferenceUnknowns && preferenceUnknowns.length > 0 && (
        <p className="text-muted">Not listed: {preferenceUnknowns.join("; ")}</p>
      )}
    </div>
  );
}
