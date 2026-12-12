import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import { clashOf, CONDITION_LABELS, CONDITIONS, LIMIT_BUCKETS, type LimitBucket, RULE_FIELDS, type RuleField, ruleRows } from "../../../../convex/limitBuckets";
import { limitSummary } from "../limitWords";

// Limits in words: the item types, what a limit's rule does to roles, where it applies, and which other limit it
// clashes with.

export type Item = FunctionReturnType<typeof api.goals.items>[number];
export type Limit = Extract<Item, { kind: "limit" }>;
export type Effects = FunctionReturnType<typeof api.goals.effects>;

export const kindName = (kind: string) => LIMIT_BUCKETS[kind as LimitBucket] ?? kind;
export const conditionsOf = (l: Pick<Limit["data"], "when">) => CONDITIONS.filter((c) => l.when?.[c]);
export const scopeWords = (appliesTo: readonly string[] | undefined) => (appliesTo?.length ? appliesTo.join(", ") : "Every direction");
export const whenWords = (l: Pick<Limit["data"], "when">) => conditionsOf(l).map((c) => CONDITION_LABELS[c]).join(", ") || "Always";
export const roles = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "role" : "roles"}`;
// Where and when a limit holds, for the line under its kind: "2 directions · when changing industry" on a row (short),
// "Supply Planning, Logistics Operations · when changing industry" under the head.
const whenLower = (d: Pick<Limit["data"], "when">) => conditionsOf(d).map((c) => CONDITION_LABELS[c].toLowerCase());
export const rowScope = (d: Pick<Limit["data"], "appliesTo" | "when">) => {
  const n = d.appliesTo?.length ?? 0;
  return [n ? `${n} ${n === 1 ? "direction" : "directions"}` : "", ...whenLower(d)].filter(Boolean).join(" · ");
};
export const headScope = (d: Pick<Limit["data"], "appliesTo" | "when">) => [scopeWords(d.appliesTo), ...whenLower(d)].join(" · ");

// Count individual conflicts separately from the roles excluded across all directions.
export const effectShort = (firm: boolean, fails: number) => `${fails.toLocaleString("en-US")} ${firm ? (fails === 1 ? "conflict" : "conflicts") : "lower priority"}`;
export const allWords = (e: Effects) =>
  `${(e.draft?.hidden ?? e.hidden).toLocaleString("en-US")} of ${e.capped ? "the newest " : ""}${roles(e.total)} excluded`;

// A limit's rule as labelled rows, each with the field it comes from (for editing that field).
export function ruleFieldRows(kind: string, rule: Record<string, unknown> | null | undefined): { key: string; label: string; value: string }[] {
  const fields = RULE_FIELDS[kind as LimitBucket] ?? [];
  return ruleRows(kind, rule).map((row) => ({ ...row, key: fields.find((f: RuleField) => f.label.replace(/ \(.*\)$/, "") === row.label)?.key ?? row.label }));
}

// Another limit (approved or proposed, on) a limit or a draft can't hold beside (limitBuckets.clashOf), with the rule
// fields they set differently and the directions both apply to.
export type Clash = { limit: Limit; fields: string[]; shared: string[] };
export function clashWith(limits: readonly Limit[], draft: { id?: string; kind: string; appliesTo: readonly string[]; when: readonly string[]; rule: Record<string, unknown> | null }): Clash | null {
  const mine = { kind: draft.kind, appliesTo: [...draft.appliesTo], when: Object.fromEntries(draft.when.map((c) => [c, true])), rule: draft.rule };
  for (const l of limits) {
    if (l.id === draft.id || (l.status !== "approved" && l.status !== "proposed") || l.data.off) continue;
    const c = clashOf(mine, l.data);
    if (c) return { limit: l, ...c };
  }
  return null;
}

// A limit as its list row sums it up ("Up to 20%"), lowercased after its kind: "Travel, up to 20%".
export const clashName = (l: Limit) => {
  const s = limitSummary(l.data.kind, l.data.rule, l.data.value);
  return s ? `${kindName(l.data.kind)}, ${s[0].toLowerCase()}${s.slice(1)}` : kindName(l.data.kind);
};

// Why two limits clash, in words: where both apply, under which condition, and the fields they set differently.
export function clashWhy(kind: string, c: { fields: string[]; shared: string[] }, when: readonly string[]) {
  const labels = c.fields.map((k) => RULE_FIELDS[kind as LimitBucket]?.find((f) => f.key === k)?.label.replace(/ \(.*\)$/, "") ?? k);
  const fields = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}` : labels[0];
  return { where: `Both apply to ${c.shared.length ? c.shared.join(", ") : "every direction"}, ${when.length ? "under the same condition" : "always"}, and set ${fields} differently`, fields };
}

// Where a limit came from: its goals version, or none when they added it.
export const versionOf = (l: Limit) => (l.sources.length ? Math.max(...l.sources.map((s) => s.version)) : null);

// Add a limit, from the list's + button, its empty state and its ⋯ menu.
export const ADD_LIMIT_WORDS = { detail: "Adds a limit of your own: its kind, your sentence and its rule. It’s approved as you save it.", note: "Free" };
