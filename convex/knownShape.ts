import { v } from "convex/values";

// What they know about a pursuit as an insider, sorted from what they said (known.ts) into three kinds, each used only
// where it says and only once they approve it (state):
// - record: something they did, for their record. Approved, it's read into the record as a note (proposals to review),
//   where resumes and fit can use it. Never used from here.
// - pursuit: about this pursuit alone (why the role is open, its terms, what they want from it; `about` names which).
//   Ask about this role reads it. Never a resume, a letter or their record.
// - advocate: someone who backs them (`name`), what they said and how they can help (`about`). Ask about this role
//   reads it; kept on this pursuit only.
export const KNOWN_KINDS = ["record", "pursuit", "advocate"] as const;
export type KnownKind = (typeof KNOWN_KINDS)[number];
export const known = v.object({
  kind: v.union(...KNOWN_KINDS.map((k) => v.literal(k))),
  text: v.string(),
  about: v.optional(v.string()),
  name: v.optional(v.string()),
  state: v.optional(v.union(v.literal("approved"), v.literal("out"))),
  // The run that sorted it (a retried run adds nothing twice), and for a record item approved, the note it became.
  runId: v.optional(v.id("jobs")),
  noteId: v.optional(v.id("narratives")),
});
