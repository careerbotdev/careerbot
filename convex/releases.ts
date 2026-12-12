import { type Infer, v } from "convex/values";

// Areas a release note can belong to (matches the app's screens plus self-hosting and the public website).
export const RELEASE_AREAS = [
  "Today",
  "Review",
  "Pursuits",
  "Companies",
  "Resumes",
  "Record",
  "Goals",
  "Reports",
  "Chats",
  "Settings",
  "Self-hosting",
  "Website",
] as const;
export type ReleaseArea = (typeof RELEASE_AREAS)[number];

export const releaseItem = v.object({
  kind: v.union(v.literal("new"), v.literal("better"), v.literal("fixed")),
  area: v.string(),
  note: v.string(),
  where: v.optional(v.string()),
  guide: v.optional(v.string()),
});
export type ReleaseItem = Infer<typeof releaseItem>;

// A release's notes, as src/app/changelog/releases.json keeps them (written by `pnpm release:prepare` from .changes/)
// and careerbot.dev/releases.json serves them: the version (0.7.0, no v), its date (YYYY-MM-DD), an optional headline
// (title), optional quiet flag for maintenance-only releases, a short summary, optional structured items with area and
// typed links (where/guide), the legacy plain-string new/better/fixed arrays (kept so older self-hosted copies always
// parse the feed), what someone who runs their own copy has to do when updating (Markdown), whether that has to be read
// before updating, and docs screenshots of what changed (src/app/docs/shots.json). Shared with the browser: nothing
// here touches the server.
export const release = v.object({
  version: v.string(),
  date: v.string(),
  title: v.optional(v.string()),
  quiet: v.optional(v.boolean()),
  summary: v.string(),
  items: v.optional(v.array(releaseItem)),
  new: v.array(v.string()),
  better: v.array(v.string()),
  fixed: v.array(v.string()),
  selfHost: v.array(v.string()),
  needsAction: v.boolean(),
  shots: v.array(v.object({ id: v.string(), alt: v.string() })),
});
export type Release = Infer<typeof release>;

// 1 when a is newer than b, -1 when older, 0 when the same. Versions are X.Y.Z; a leading v is ignored.
export function compareVersions(a: string, b: string) {
  const parts = (version: string) => version.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1;
  return 0;
}
