import type { ReactNode } from "react";
import { allWords, type Effects, roles } from "./words";

type EffectStats = Pick<Effects["limits"][number], "fails" | "unknown" | "examples"> & {
  setsAside?: number;
  solelySetsAside?: number;
  lowers?: number;
  adds?: number;
  restores?: number;
};

// Use consistent visibility language and real marginal/delta counts whether the rule is proposed, being edited, or saved.
export function LimitEffect({ effects, effect, firm, off, delta, children }: {
  effects: Effects;
  effect: EffectStats;
  firm: boolean;
  off?: boolean;
  delta?: ReactNode;
  children?: ReactNode;
}) {
  const setsAside = effect.setsAside ?? (firm ? effect.fails : 0);
  const lowers = effect.lowers ?? (firm ? 0 : effect.fails);
  const solely = effect.solelySetsAside;
  const primary = firm && (setsAside > 0 || lowers === 0)
    ? `${off ? "Off. If switched on: sets aside " : "Sets aside "}${roles(setsAside)}${
        !off && solely !== undefined && solely !== setsAside ? ` (${solely.toLocaleString("en-US")} only this limit catches)` : ""
      }`
    : `${off ? "Off. If switched on: ranks " : "Ranks "}${roles(lowers)} lower`;
  const hasDelta = effect.adds !== undefined || effect.restores !== undefined;
  const adds = effect.adds ?? 0;
  const restores = effect.restores ?? 0;
  const deltaText = hasDelta
    ? adds > 0 && restores > 0
      ? `This change sets aside ${roles(adds)} more and brings ${roles(restores)} back.`
      : adds > 0
        ? `This change sets aside ${roles(adds)} more.`
        : restores > 0
          ? `This change brings ${roles(restores)} back into your main list.`
          : "No change to which roles are set aside."
    : null;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-body-sm leading-body-sm text-muted tabular-nums wrap-anywhere">
      {deltaText && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-medium text-text">{deltaText}</span>
          {delta}
        </div>
      )}
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={deltaText ? undefined : "font-medium text-text"}>{primary}</span>
        {firm && setsAside > 0 && lowers > 0 && <span>· ranks {roles(lowers)} lower</span>}
        <span>· {effect.unknown.toLocaleString("en-US")} can’t be checked</span>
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
