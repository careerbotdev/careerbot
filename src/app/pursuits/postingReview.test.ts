import { expect, it } from "vitest";
import { manualReview } from "./postingReview";

const pursuit = { id: "outreach", postingId: "planner" };
const posting = {
  title: "Demand planner", location: "Pittsburgh", url: "https://jobs.example.com/",
  postingId: "planner", pursuitId: pursuit.id, manual: true, hasDescription: false,
};
const paste = { title: posting.title, location: posting.location, url: "https://jobs.example.com", description: "Own the warehouse forecast." };

it("can complete the current bookmark with a description, but never a changed link or location", () => {
  expect(manualReview(paste, posting, pursuit)).toBe("complete");
  expect(manualReview({ ...paste, url: "https://jobs.example.com/another" }, posting, pursuit)).toBe("openExisting");
  expect(manualReview({ ...paste, location: "Columbus" }, posting, pursuit)).toBe("openExisting");
  expect(manualReview(paste, { ...posting, hasDescription: true }, pursuit)).toBe("openExisting");
});

it("requires a separate review before linking a duplicate, and cannot move one from another pursuit", () => {
  const unlinked = { ...posting, pursuitId: null };
  expect(manualReview(paste, unlinked, { id: "new", postingId: null })).toBe("reviewExisting");
  expect(manualReview(paste, unlinked)).toBe("openExisting");
  expect(manualReview(paste, posting, { id: "new", postingId: null })).toBe("openExisting");
});
