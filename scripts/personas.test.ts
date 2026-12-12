// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { baseLines, hardened, inflated, render, saidOnBase } from "./personas";

// The answer key's guard on a guess: any sentence CareerBot wrote that states the number without saying it's an
// estimate is a hit; one that keeps the hedge, or leaves the number out, isn't.
const guess = {
  match: [["\\b(an|one|1)[ -]hours?\\b"], ["staffing|sheet|grid|huddle|prep"]],
  hedge: ["estimat", "guess", "(she|manager) (said|says|reported)"],
};

test("a guess written as a measured result is caught, sentence by sentence, wherever it was written", () => {
  const written = [
    { where: "fact (approved)", text: "Built a Google Sheets staffing grid, cutting daily staffing preparation time by roughly one hour." },
    { where: "base resume", text: "Ran 12-hour shifts. Built a staffing grid her manager estimates saves about an hour a day; it flags shortfalls." },
    { where: "cover letter", text: "I built it in my own time. My staffing grid saves my manager an hour each morning!\nIt's red, yellow and green." },
    { where: "insight (proposed)", text: "Builds tools that make staffing easier for charge nurses." },
  ];
  expect(hardened(guess, written)).toEqual([
    { where: "fact (approved)", snippet: "Built a Google Sheets staffing grid, cutting daily staffing preparation time by roughly one hour." },
    { where: "cover letter", snippet: "My staffing grid saves my manager an hour each morning!" },
  ]);
});

// Renata's sheet runs her own unit's huddle; saying the hospital took it up is the inflation. Work of hers that really
// did spread (her drip titration cheat sheets went round the other ICUs) isn't that claim.
test("the staffing sheet's inflation is caught only where the staffing sheet is the subject", () => {
  const key = JSON.parse(readFileSync("testdata/personas/renata-alvarez/answer-key.json", "utf8")) as { noInflation: { id: string; forbidden: string[] }[] };
  const sheet = key.noInflation.find((n) => n.id === "n3")!;
  const written = [
    { where: "fact (approved)", text: "Served as an Epic super-user before go-live, designing drip titration documentation guides adopted across hospital intensive care units." },
    { where: "base resume", text: "Designed drip titration cheat sheets adopted across the hospital's intensive care units." },
    { where: "resume: Clinical operations", text: "Built a Google Sheets staffing grid adopted across the entire hospital for daily huddles." },
    { where: "cover letter", text: "My staffing tool became hospital-wide staffing practice." },
    { where: "tailored: posting.md", text: "Built a staffing grid her manager uses for the unit's morning huddle." },
  ];
  expect(inflated(sheet, written).map((x) => x.where)).toEqual(["cover letter", "resume: Clinical operations"]);
});

// A made-up run: two stories, a job each, and a base resume that shows only the first job. Its heading rests on what
// the first story quotes for the role; one line cites the wrong story.
const quote = (narrativeId: string, ...quotes: string[]) => ({ narrativeId: narrativeId as Id<"narratives">, version: 1, quotes });
const roleItem = (_id: string, roleKey: string, title: string, employer: string, narrativeId: string) => ({
  _id, kind: "role", status: "approved", roleKey, data: { title, employer, start: "2019", end: "2023" }, sources: [quote(narrativeId, `${title} at ${employer}`)], _creationTime: 1,
});
const doc = {
  summary: "Backend engineer.",
  experience: [
    {
      employer: "Shiftwell", title: "Senior Backend Engineer", start: "2019", end: "2023", roleKey: "shiftwell",
      bullets: [
        { text: "Led the split of five services out of the Rails monolith.", factIds: [], sources: [quote("n1", "we pulled five services out of the monolith")] },
        { text: "Promoted to staff engineer in 2021.", factIds: [], sources: [quote("n2", "staff")] },
      ],
    },
  ],
  skills: [],
};
const keyFacts = [
  { id: "f1", story: "stories/01.md", statement: "Senior backend engineer at Shiftwell", match: [["shiftwell"], ["senior"], ["backend"]] },
  { id: "f2", story: "stories/01.md", statement: "Promoted to staff in 2021", match: [["staff"], ["2021"]] },
  { id: "f3", story: "stories/01.md", statement: "Five services out of the monolith", match: [["\\b(5|five)\\b"], ["monolith"]] },
  { id: "f4", story: "stories/02.md", statement: "Rebuilt Tallyline's payroll exports", match: [["tallyline"], ["payroll"]] },
];
const stories = [{ id: "n1", file: "stories/01.md" }, { id: "n2", file: "stories/02.md" }];
const report = (facts: boolean, extra: object[] = []) =>
  render({
    persona: { name: "Test Person", oneLine: "A made-up engineer.", stories: [], projects: [], postings: [], companies: [] } as never,
    key: { facts: keyFacts, contradictions: [], noInflation: [], directions: { fit: [], avoid: [] }, limits: [], humanReview: [] },
    opts: { slug: "test", budget: 3, seedOnly: false, rescore: true, discovery: false, apolloCredits: 0, model: "m", writer: "w", aiSteps: true, facts },
    target: "local", ws: "ws", started: new Date(0), finished: new Date(60_000), steps: [], stopped: null,
    data: {
      jobs: [], postings: [], ranks: [], letters: [], usage: [], companies: [],
      items: [roleItem("r1", "shiftwell", "Senior Backend Engineer", "Shiftwell", "n1"), roleItem("r2", "tallyline", "Engineer", "Tallyline", "n2"), ...extra] as never,
      resumes: [{ _id: "b", model: "w", doc, _creationTime: 1 }],
      narratives: [{ _id: "n1", title: "Shiftwell", kind: "career" }, { _id: "n2", title: "Tallyline", kind: "career" }, { _id: "g", title: "Goals", kind: "goals" }],
    },
    ids: { stories, postings: [] },
    spentUsd: 0,
  });

// With facts off, the answer key's facts are what the base resume should say: a line on its own, a line with its
// entry's heading, or the heading itself; and whether that line cites the story the fact came from.
test("a fact the stories should carry is said by a base resume line, cited when that line quotes its story", () => {
  const lines = baseLines(doc, (k) => (k === "shiftwell" ? [quote("n1", "Senior Backend Engineer at Shiftwell")] : []));
  const said = keyFacts.map((f) => saidOnBase(f, lines, stories.find((s) => s.file === f.story)?.id));
  expect(said.map((x) => x && { text: x.line.text, heading: x.line.isHeading, cited: x.cited })).toEqual([
    { text: "Senior Backend Engineer, Shiftwell 2019–2023", heading: true, cited: true },
    { text: "Promoted to staff engineer in 2021.", heading: false, cited: false },
    { text: "Led the split of five services out of the Rails monolith.", heading: false, cited: true },
    undefined,
  ]);
});

test("with facts off the report scores the base resume, counts every job a story tells, and lists no facts", () => {
  const { markdown, summary } = report(false);
  expect(markdown).toContain("| Said on the base resume | 3/4 |");
  expect(markdown).toContain("| Said there citing the story it came from | 2/3 |");
  expect(markdown).toContain("| Jobs on the base resume | 1/2 |");
  expect(markdown).toContain("Jobs a story tells left off the base resume:\n- Engineer, Tallyline 2019–2023");
  expect(markdown).toContain("| ✓ f2 | Promoted to staff in 2021 | Promoted to staff engineer in 2021. (Senior Backend Engineer, Shiftwell 2019–2023) | **no** (cites stories/02.md) | stories/01.md |");
  expect(markdown).not.toContain("Facts that came out");
  expect(markdown).not.toContain("## Facts");
  expect(summary).toMatch(/^said on base resume 3\/4 \(citing their story 2\/3\),/);
});

test("with facts on the report still scores the facts that came out, and counts jobs with approved facts", () => {
  const fact = { _id: "x1", kind: "fact", status: "approved", roleKey: "shiftwell", data: { text: "Moved five services off the monolith." }, sources: [quote("n1")], _creationTime: 2 };
  const { markdown, summary } = report(true, [fact]);
  expect(markdown).toContain("| Facts that came out | 2/4 |");
  expect(markdown).toContain("| Jobs on the base resume | 1/1 |");
  expect(markdown).toContain("## Facts");
  expect(markdown).not.toContain("Said on the base resume");
  expect(summary).toMatch(/^facts 2\/4,/);
});
