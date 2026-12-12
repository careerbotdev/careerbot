import type { TourDef } from "@/components/Tour";

// Review: the groups of decisions waiting, the card for one decision, its keys, and what was turned down.
export const REVIEW_TOUR: TourDef = {
  id: "review",
  name: "Review",
  steps: [
    { title: "Review", body: "Every decision waiting for you: new roles, questions and updates. You go through them one at a time, or check several and decide them together." },
    { target: "review.groups", side: "right", title: "Groups", body: "Decisions sorted by kind, each with how many wait. Groups that unlock other work come first. Open a group to go through it." },
    { target: "review.mode", side: "bottom", title: "Cards or List", body: "Cards shows one decision at a time. List lets you check several and approve or reject them together. Company cards also have Select companies: choose Target, Maybe or Not for me for the checked companies. Not for me can include goals misfits; positive ratings need Keep anyway first. Undo restores their previous ratings and reasons." },
    { target: "review.card", side: "left", title: "The card", body: "One decision, with what it’s built on and what you can do with it. Reject decides at once, with Undo; Reject with a note in its menu asks why first. Skip moves on and brings it back at the end." },
    { target: "review.keys", side: "top", title: "Keys", body: "The arrow keys decide: → approves, ← rejects, ↑ edits, ↓ rejects with a note. On companies ↑ means Maybe, → Target and ← Not for me; a goals misfit keeps its Keep anyway choice. A, R and E do the usual actions. S skips without watching an unrated company, J and K move, and U undoes." },
    { target: "review.declined", side: "right", title: "Turned down", body: "In List, what you turned down in this group, with its reason. Restore brings one back." },
    { target: "review.more", side: "bottom", title: "More for Review", body: "Suggest questions and Look for conflicts look for new things to decide. They use your AI budget, and what they find waits here." },
  ],
};
