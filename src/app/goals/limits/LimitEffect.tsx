import type { ReactNode } from "react";
import { allWords, type Effects, roles } from "./words";

// Use the same counts and examples whether the rule is proposed, being edited, or already saved.
export function LimitEffect({ effects, effect, firm, off, children }: {
  effects: Effects;
  effect: Pick<Effects["limits"][number], "fails" | "unknown" | "examples">;
  firm: boolean;
  off?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 text-body-sm leading-body-sm text-muted tabular-nums wrap-anywhere">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium text-text">
          {off && "Off. If switched on: "}{roles(effect.fails)} {firm ? "against this firm limit" : "outside this preference"}
        </span>
        <span>{effect.unknown.toLocaleString("en-US")} unknown</span>
        {children}
      </div>
      {effect.examples.length > 0 && <p>Examples: {effect.examples.join("; ")}</p>}
      <p className="border-t pt-2">All limits: {allWords(effects)}</p>
      <p className={effects.capped ? "text-caution-text" : undefined}>
        {effects.capped ? `Only the newest ${roles(effects.total)} are counted. ` : ""}
        Each ranked role counts once, for its best available direction. Counts change as postings and directions change.
      </p>
    </div>
  );
}
