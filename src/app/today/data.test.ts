import { expect, test } from "vitest";
import { navigationCounts } from "./data";

const DAY = 86_400_000;
const now = new Date(2026, 9, 1, 12).getTime();
const rules = { followUp: true, prepare: true, stale: true };

test("navigation counts decisions as one Today line and merges only matching resume slots", () => {
  const reminders = { rules, pursuits: [] };
  expect(navigationCounts(19, 3, ["base", "direction"], ["base", null, null, "other"], reminders, now))
    .toEqual({ today: 9, review: 19, pursuits: 0 });
  expect(navigationCounts(0, 0, [], [], reminders, now)).toEqual({ today: 0, review: 0, pursuits: 0 });
});

test("offers and multiple reminders share a Today line; Pursuits counts only pursuits with reminders", () => {
  const pursuit = {
    status: "applied" as const, appliedAt: now - 22 * DAY, interviewAt: "2026-10-02", changedAt: now - 22 * DAY,
    repliedAt: null, snoozed: null, timeline: [], contacts: [],
  };
  const offer = { ...pursuit, status: "offer" as const, appliedAt: null, interviewAt: null, changedAt: now };
  expect(navigationCounts(4, 0, [], [], { rules, pursuits: [pursuit, offer] }, now))
    .toEqual({ today: 3, review: 4, pursuits: 1 });
  expect(navigationCounts(0, 0, [], [], { rules: { followUp: false, prepare: false, stale: false }, pursuits: [pursuit, offer] }, now))
    .toEqual({ today: 1, review: 0, pursuits: 0 });
});

test("a snoozed reminder returns on its local calendar day using the same held/live clock as Today", () => {
  const pursuit = {
    status: "applied" as const, appliedAt: now - 8 * DAY, interviewAt: null, changedAt: now - 8 * DAY,
    repliedAt: null, snoozed: { rule: "followUp" as const, until: "2026-10-03" }, timeline: [], contacts: [],
  };
  expect(navigationCounts(0, 0, [], [], { rules, pursuits: [pursuit] }, now)).toEqual({ today: 0, review: 0, pursuits: 0 });
  expect(navigationCounts(0, 0, [], [], { rules, pursuits: [pursuit] }, now + 2 * DAY)).toEqual({ today: 1, review: 0, pursuits: 1 });
});
