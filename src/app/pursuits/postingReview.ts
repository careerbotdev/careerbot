import type { FunctionArgs } from "convex/server";
import type { api } from "../../../convex/_generated/api";

export type ManualPosting = FunctionArgs<typeof api.pursuits.addPosting>["manual"];

type Existing = {
  postingId: string;
  pursuitId: string | null;
  manual: boolean;
  title: string;
  location: string | null;
  url: string | null;
  hasDescription: boolean;
};

// A duplicate may be a different site, another pursuit (even a closed one),
// or our own link-only bookmark. Never silently replace it with the pasted text.
export function manualReview(input: ManualPosting, existing: Existing, pursuit?: { id: string; postingId: string | null }) {
  if (pursuit && !existing.pursuitId) return "reviewExisting";
  if (pursuit && pursuit.id === existing.pursuitId && pursuit.postingId === existing.postingId && existing.manual && !existing.hasDescription &&
      input.description && input.title === existing.title && (input.location ?? null) === existing.location && input.url && new URL(input.url).href === existing.url) {
    return "complete";
  }
  return "openExisting";
}
