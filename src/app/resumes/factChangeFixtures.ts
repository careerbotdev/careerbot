import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { answer, type Answers } from "../storyConvex";

// Fixture data for lines resting on a changed story, on the base resume's current version (v-base-3): the Brightwater
// story edited (about $9 million freed is now about $8.6 million, after finance's count: version 4) and a note the
// award line quoted taken out. "stale": the two lines, offered Update lines. "update": the new lines waiting to apply or
// discard, one in their own words. Update lines, Apply, Discard and Use the new line move between them as the real
// ones do.

type ForDocument = NonNullable<FunctionReturnType<typeof api.factChanges.forDocument>>;

const BW = "n-bw" as Id<"narratives">;
const NOTE = "n-award" as Id<"narratives">;
const STORIES = { "n-bw": { title: "Brightwater Provisions", kind: "career" }, "n-award": { title: "Operator of the Year", kind: "note" } };
const INVENTORY = "Took finished-goods inventory from 41 to 29 days of supply without lowering service, freeing about $9 million in working capital for the business.";
const AWARD = "Named Operator of the Year for 2025 after moving production out of a closing plant without missing a retail order.";
const THEIRS = "Cut inventory from 41 to 29 days of supply with no drop in service, which put about $9 million back in the bank.";

const STALE: ForDocument["stale"] = [
  {
    index: 1,
    text: INVENTORY,
    theirs: THEIRS,
    sources: [{ narrativeId: BW, version: 3, quotes: ["we went from 41 days of supply to 29 and service never dipped", "That freed up about $9 million"] }],
    change: "edited",
    stories: [{ id: BW, title: "Brightwater Provisions", kind: "career", cited: 3, now: 4, quotes: ["we went from 41 days of supply to 29 and service never dipped", "That freed up about $9 million"], gone: ["That freed up about $9 million"] }],
  },
  {
    index: 3,
    text: AWARD,
    theirs: null,
    sources: [{ narrativeId: NOTE, version: 1, quotes: ["they named me Operator of the Year"] }],
    change: "rejected",
    stories: [{ id: NOTE, title: "Operator of the Year", kind: "note", cited: 1, now: null, quotes: ["they named me Operator of the Year"], gone: ["they named me Operator of the Year"] }],
  },
];

const UPDATE: NonNullable<ForDocument["update"]> = {
  at: Date.UTC(2026, 8, 29, 15),
  lines: [
    { before: INVENTORY, theirs: THEIRS, change: "edited", text: "Took finished-goods inventory from 41 to 29 days of supply without lowering service, freeing about $8.6 million in working capital for the business.", use: false, sources: [{ narrativeId: BW, version: 4, quotes: ["we went from 41 days of supply to 29 and service never dipped", "That freed up about $8.6 million"] }] },
    { before: AWARD, theirs: null, change: "rejected", text: "", use: true, sources: [] },
  ],
};

export function factChangeAnswers(mode: "stale" | "update"): Answers {
  let state: ForDocument = mode === "stale" ? { stale: STALE, update: null, stories: STORIES, run: null } : { stale: STALE, update: UPDATE, stories: STORIES, run: { status: "done", error: null } };
  const ours = (id: string) => id === "v-base-3";
  return {
    ...answer(api.factChanges.forDocument, ({ target }) => (ours(target.id) ? state : { stale: [], update: null, stories: STORIES, run: null })),
    ...answer(api.factChanges.update, () => {
      state = { ...state, update: UPDATE, run: { status: "done", error: null } };
      return "job-lines" as Id<"jobs">;
    }),
    ...answer(api.factChanges.setUse, ({ index, use }) => {
      if (state.update) state = { ...state, update: { ...state.update, lines: state.update.lines.map((l, i) => (i === index ? { ...l, use } : l)) } };
    }),
    ...answer(api.factChanges.apply, () => {
      state = { ...state, stale: [], update: null };
    }),
    ...answer(api.factChanges.discard, () => {
      state = { ...state, update: null };
    }),
  };
}
