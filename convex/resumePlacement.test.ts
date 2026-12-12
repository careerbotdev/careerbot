import { expect, test } from "vitest";
import { type Placed, placementOf, writerRecord } from "./resumePlacement";

const roles = [
  { roleKey: "now", employer: "Foothill Peaks", title: "ICU Staff Nurse", start: "2020-01" },
  { roleKey: "then", employer: "Mission Trail", title: "Med-Surg Staff Nurse", start: "2016-01", end: "2019-12" },
];
const record = {
  roles,
  projects: [{ projectKey: "audit", roleKey: "then" }],
  context: [{ roleKey: "then", text: "Night shift." }, { projectKey: "audit", text: "Monthly." }],
};
const kept = (p: Placed[], hidden: string[] = []) => {
  const r = writerRecord(record, p, hidden);
  return { context: r.context.length, projects: r.projects };
};

test("a role's placement governs only its own context; a linked project keeps its own visibility", () => {
  const out = placementOf(roles, { roles: [{ roleKey: "then", hidden: true }] });
  expect(out).toEqual([{ roleKey: "then", how: "out" }]);
  expect(kept(out)).toEqual({ context: 1, projects: record.projects });
  // Folded with its lines left out, while its linked project stays visible: the project's context and entry stay.
  const drop = placementOf(roles, { roles: [{ roleKey: "then", fold: { into: "next", bullets: "drop" } }] });
  expect(drop).toEqual([{ roleKey: "then", how: "fold", into: "now", lines: "drop" }]);
  expect(kept(drop)).toEqual({ context: 1, projects: record.projects });
  const move = placementOf(roles, { roles: [{ roleKey: "then", fold: { into: "next", bullets: "move" } }] });
  expect(kept(move)).toEqual({ context: 2, projects: record.projects });
  // A project hidden itself gives no context, whatever its role's placement.
  expect(kept(move, ["audit"])).toEqual({ context: 1, projects: [] });
  expect(kept(drop, ["audit"])).toEqual({ context: 0, projects: [] });
});

test("a resume's own placement wins over the record's, and a fold with nothing to fold into stays its own entry", () => {
  const record = { roles: [{ roleKey: "then", fold: { into: "next" as const, bullets: "move" as const } }] };
  expect(placementOf(roles, record, { roles: [{ roleKey: "then", fold: null }] })).toEqual([]);
  expect(placementOf(roles, record, { roles: [{ roleKey: "then", fold: { into: "next", bullets: "drop" } }] })[0].lines).toBe("drop");
  expect(placementOf(roles, { roles: [{ roleKey: "now", fold: { into: "next", bullets: "move" } }] })).toEqual([]);
});
