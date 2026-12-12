import { expect, test } from "vitest";
import type { Id } from "./_generated/dataModel";
import { citedIn, passageIn, workPassages } from "./recordContext";

const acme = { id: "n1" as Id<"narratives">, version: 3, body: "At Acme I rebuilt onboarding from scratch.  Churn fell from 9% to 4% in two quarters, and costs moved by -30%." };
const kestrel = { id: "n2" as Id<"narratives">, version: 1, body: "Kestrel hired me to run implementation for the freight network." };

test("a line keeps only quotes that are really in the story it names, grouped per story at its current version", () => {
  const got = citedIn([acme, kestrel], [
    { story: "n1", quote: "rebuilt onboarding from scratch" },
    { story: "n1", quote: "Acme" },
    { story: "n1", quote: "doubled revenue in a year" }, // not in the story
    { story: "n2", quote: "rebuilt onboarding from scratch" }, // in a story, but not the one named
    { story: "n2", quote: "run implementation for the freight network" },
    { story: "n9", quote: "a story that doesn't exist" },
  ]);
  expect(got).toEqual([
    { narrativeId: "n1", version: 3, quotes: ["rebuilt onboarding from scratch", "Acme"] },
    { narrativeId: "n2", version: 1, quotes: ["run implementation for the freight network"] },
  ]);
});

test("what's stored is the story's own words: case and spacing may differ, the wording may not", () => {
  expect(citedIn([acme], [{ story: "n1", quote: "  CHURN fell from 9% to 4%   in two quarters " }])).toEqual([
    { narrativeId: "n1", version: 3, quotes: ["Churn fell from 9% to 4% in two quarters"] },
  ]);
  expect(passageIn(acme.body, "scratch. Churn fell")).toBe("scratch.  Churn fell");
  expect(passageIn(acme.body, "churn fell from 9% to 4%, in two quarters")).toBeNull(); // a comma the story doesn't have
});

test("a sign, a decimal or a percent next to a number can't be dropped or added", () => {
  expect(passageIn(acme.body, "costs moved by 30%")).toBeNull();
  expect(passageIn(acme.body, "30%")).toBeNull();
  expect(passageIn("Cost: − 30 %", "30 %")).toBeNull();
  expect(passageIn("هامش ١٢٫٣٠٪", "٣٠٪")).toBeNull();
  expect(passageIn("Revenue ₹30", "30")).toBeNull();
  expect(passageIn(acme.body, "costs moved by -30%")).toBe("costs moved by -30%");
  expect(passageIn("Revenue grew 4.5x", "5x")).toBeNull();
  expect(passageIn("Margin went from 9% to 4%", "from 9 to 4")).toBeNull();
  expect(passageIn("Margin went from 9% to 4%", "to 4")).toBeNull();
});

test("quotes match whole words, in any script, with curly quotes and dashes counted as plain ones", () => {
  expect(passageIn("We separated the freight lanes", "rate")).toBeNull();
  expect(passageIn("Moved the Zürich team to München", "Zürich team to München")).toBe("Zürich team to München");
  expect(passageIn("Moved the Zürich team", "Zurich team")).toBeNull();
  expect(passageIn("负责华东区域的销售团队", "华东区域")).toBe("华东区域");
  expect(passageIn("They called it “the long pull” — a two-year rebuild", '"the long pull" - a two-year rebuild')).toBe("“the long pull” — a two-year rebuild");
});

test("a reply that isn't a list of quotes cites nothing", () => {
  expect(citedIn([acme], undefined)).toEqual([]);
  expect(citedIn([acme], "rebuilt onboarding from scratch")).toEqual([]);
  expect(citedIn([acme], [null, { story: 1, quote: 2 }, { story: "n1", quote: "   " }])).toEqual([]);
});

test("workPassages handles hyphenated ranges and identifiers without false negatives and rejects scale-suffix inflation", () => {
  const story = { id: "n3" as Id<"narratives">, version: 1, title: "Acme", kind: "career" as const, body: "From 2021 to 2024 I led SOC 2 compliance and grew pipeline by $5K across 10 accounts." };
  expect(workPassages([story], [{ story: "n3", quote: "From 2021 to 2024 I led SOC 2 compliance" }], {}, "Led SOC-2 compliance from 2021-2024.")).toHaveLength(1);
  expect(workPassages([story], [{ story: "n3", quote: "grew pipeline by $5K across 10 accounts" }], {}, "Grew pipeline by $5M across 10 accounts.")).toEqual([]);
  expect(workPassages([story], [{ story: "n3", quote: "grew pipeline by $5K across 10 accounts" }], {}, "Grew pipeline by $5k across 10x accounts.")).toEqual([]);
  expect(workPassages([story], [{ story: "n3", quote: "grew pipeline by $5K across 10 accounts" }], {}, "Grew pipeline by $5k across 10 accounts.")).toHaveLength(1);
});
