import { expect, test } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import { findEvidence } from "./mcpEvidence";
import type { ToldStory } from "./recordContext";

const story: ToldStory = {
  id: "a" as Id<"narratives">, version: 3, kind: "career", title: "Acme",
  body: "I got Legal and Procurement into one room.\n\nWe cut churn  by roughly 5%.",
};
const insight: Doc<"items"> = {
  _id: "i" as Id<"items">, _creationTime: 1, at: 1, workspaceId: "w" as Id<"workspaces">, status: "approved",
  kind: "insight", data: { text: "Improved retention during onboarding", factIds: [] },
  sources: [{ narrativeId: story.id, version: 3, quotes: ["we cut churn by roughly 5%"] }],
};

test("a concept can reach the person's exact words through approved framing, not just a literal match", () => {
  const skill: Doc<"items"> = {
    ...insight, _id: "s" as Id<"items">, kind: "skill",
    data: { name: "Stakeholder Alignment", group: "Enterprise Sales", from: { roles: [], projects: [], facts: [] } },
    sources: [{ narrativeId: story.id, version: 3, quotes: ["I got Legal and Procurement into one room."] }],
  };
  const items = [insight, skill];
  expect(findEvidence([story], items, "retention", [], 5)).toMatchObject([{
    storyId: story.id, version: 3, title: "Acme", quote: "We cut churn  by roughly 5%", basis: expect.stringContaining("insight"), itemId: insight._id,
  }]);
  for (const query of ["stakeholder alignment", "leading complex enterprise sales cycles"]) {
    expect(findEvidence([story], items, query, [], 5)).toMatchObject([{
      quote: "I got Legal and Procurement into one room.", basis: expect.stringContaining("skill"), itemId: skill._id,
    }]);
  }
  expect(findEvidence([story], items, "negotiation", ["stakeholder alignment"], 5)[0].basis).toContain("related");
});

test("a skill group can reach a tool through its approved role, not unrelated passages from that role", () => {
  const crm = { ...story, body: "I joined Acme.\n\nI configured HubSpot for the whole team." };
  const tool: Doc<"items"> = {
    ...insight, kind: "tool", data: { name: "HubSpot", group: "CRM", from: { roles: ["acme"], projects: [], facts: [] } }, sources: [],
  };
  const role: Doc<"items"> = {
    ...insight, _id: "r" as Id<"items">, kind: "role", roleKey: "acme", data: { employer: "Acme" },
    sources: [{ narrativeId: crm.id, version: 3, quotes: crm.body.split("\n\n") }],
  };
  expect(findEvidence([crm], [tool, role], "CRM", [], 5)).toMatchObject([{
    quote: "I configured HubSpot for the whole team.", basis: expect.stringContaining("HubSpot"),
  }]);
  expect(findEvidence([crm], [tool, { ...role, roleKey: "other" }], "CRM", [], 5)).toEqual([]);
});

test("an item that still stands can't cite absent stories, older versions, missing text or altered figures", () => {
  const mixed: Doc<"items"> = {
    ...insight, sources: [
      { narrativeId: "rejected" as Id<"narratives">, version: 3, quotes: [story.body] },
      { narrativeId: story.id, version: 2, quotes: [story.body] },
      { narrativeId: story.id, version: 3, quotes: ["I doubled sales", "We cut churn by roughly 5"] },
    ],
  };
  expect(findEvidence([story], [mixed], "retention", [], 5)).toEqual([]);
  expect(findEvidence([story], [insight], "account expansion", ["new customers"], 5)).toEqual([]);
});

test("short skill names are whole tokens, including their signs", () => {
  const tech = { ...story, body: "I trained the team in C#.\n\nWe wrote C++.\n\nI paid for AI.\n\nR for reports.\n\nR&D." };
  for (const [query, quote] of [["AI", "I paid for AI."], ["c++", "We wrote C++."], ["C#", "I trained the team in C#."], ["r", "R for reports."]]) {
    expect(findEvidence([tech], [], query, [], 5).map((h) => h.quote)).toEqual([quote]);
  }
  expect(findEvidence([tech], [], "C", [], 5)).toEqual([]);
});

test("rank phrases ahead of scattered keywords and related terms, keeping each passage once within the limit", () => {
  const text = { ...story, body: "Sales worked with enterprise accounts.\n\nI led procurement.\n\nEnterprise   sales grew." };
  const hits = findEvidence([text], [], "enterprise sales", ["procurement", "sales grew"], 2);
  expect(hits.map((h) => h.quote)).toEqual(["Enterprise   sales grew.", "I led procurement."]);
  expect(hits[1].basis).toContain("procurement");
  expect(findEvidence([story], [insight], "retention", ["cut churn"], 5).map((h) => h.quote)).toEqual(["We cut churn  by roughly 5%"]);
});

test("a late match in a long paragraph keeps its surrounding words and original punctuation", () => {
  const body = "Earlier. ".repeat(200) + "We used AI — cautiously. " + "Later. ".repeat(200);
  const [hit] = findEvidence([{ ...story, body }], [], "ai", [], 1);
  expect(hit.quote).toContain("We used AI — cautiously.");
  expect(body).toContain(hit.quote);
  expect(hit.quote.length).toBeLessThanOrEqual(600);
});
