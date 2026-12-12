import type { Release, ReleaseItem } from "../../../convex/releases";

// Normalized release items shared across /changelog, Settings > Updates, CHANGELOG.md, GitHub Releases and RSS.
// Uses structured `r.items` when present; falls back cleanly to the legacy plain-string arrays for older entries.
export type DisplayItem = {
  kind: ReleaseItem["kind"];
  area?: string;
  note: string;
  where?: string;
  guide?: string;
};

export function releaseItems(r: Release): DisplayItem[] {
  if (r.items && r.items.length > 0) return r.items;
  return [
    ...r.new.map((note) => ({ kind: "new" as const, note })),
    ...r.better.map((note) => ({ kind: "better" as const, note })),
    ...r.fixed.map((note) => ({ kind: "fixed" as const, note })),
  ];
}

export function itemsByKind(r: Release, kind: ReleaseItem["kind"]): DisplayItem[] {
  return releaseItems(r).filter((i) => i.kind === kind);
}

// "December 2026" from "2026-12-12", the same in every time zone.
export function releaseMonth(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

// Root-relative path resolved against a site origin (used for CHANGELOG.md, GitHub Releases, RSS, and Updates).
export function absoluteUrl(path: string, origin = "https://careerbot.dev") {
  return new URL(path, origin).href;
}
