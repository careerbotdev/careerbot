import type { Bullet, BulletScope, EducationEntry, Entry, ProjectEntry, ResumeDoc, StorySource } from "./resumeDoc";
import { educationDegree, entryKey, isScoped, sharedQuotes, wordsFor } from "./resumeDoc";
import { markOf } from "./resumeBasis";
import type { Doc } from "./_generated/dataModel";

export const entriesOf = (doc: ResumeDoc) => [
  ...(doc.highlights?.length ? [{ at: { highlights: true as const } as BulletScope, bullets: doc.highlights }] : []),
  ...doc.experience.flatMap((e) => (e.roleKey ? [{ at: { roleKey: e.roleKey } as BulletScope, bullets: e.bullets }] : [])),
  ...(doc.projects ?? []).map((p) => ({ at: { projectKey: p.projectKey } as BulletScope, bullets: p.bullets })),
];
export const entryWith = (doc: ResumeDoc, text: string, at: BulletScope) =>
  entriesOf(doc).find((e) => e.bullets.some((b) => b.text === text) && (!isScoped(at) || entryKey(e.at) === entryKey(at)));

export const partRevision = (r: Pick<Doc<"resumes">, "doc" | "layout" | "cites">) => markOf([r.doc, r.layout, r.cites]);

export function wordingRevision(r: Pick<Doc<"resumes">, "doc" | "layout">, summary: boolean, text: string | undefined, at: BulletScope) {
  const refs = (sources?: StorySource[]) => sources ? [sources.map((s) => [s.narrativeId, s.version, ...s.quotes])] : [];
  if (summary) return markOf(["summary", r.doc?.summary ?? null, r.layout?.summary ?? null, ...refs(r.layout?.summarySources)]);
  const word = wordsFor(r.layout?.words, text ?? "", at);
  const source = r.doc && text !== undefined ? entryWith(r.doc, text, at)?.bullets.find((b) => b.text === text) : undefined;
  // Tuples survive Convex's object-key sorting. Checks are not wording changes.
  return markOf(["line", at.roleKey ?? null, at.projectKey ?? null, at.highlights ?? null, text ?? null,
    word ? [word.text, word.to, word.roleKey ?? null, word.projectKey ?? null, word.highlights ?? null, (word.marks ?? []).map((m) => [m.id, m.mark]).sort(), ...(word.stories ? [word.stories.map((m) => [m.narrativeId, m.version]).sort()] : [])] : null,
    source ? [source.text, [...source.factIds].sort(), ...refs(source.sources)] : null,
    ...refs(word?.sources),
  ]);
}

// What changed between two versions of one resume, in substance rather than wording, and which lines of a version rest
// on a story rejected or changed since it was written. Pure: no database access; resume.ts says how each line's
// stories stand now.

export type FactStatus = "ok" | "edited" | "rejected";
// How the stories (or, on lines from before, the facts) a line rests on stand now.
export type LineStatus = (b: Bullet) => FactStatus;
export type Change = { kind: "added" | "dropped" | "changed"; text: string; where: string | null; factIds: string[]; sources?: StorySource[]; note: string | null };

// An entry's key: its role, or for entries from before roles had keys, its employer and title.
const roleKeyOf = (e: Entry) => e.roleKey ?? `${e.employer}|${e.title}`;
// An entry as one line: "Title at Employer", or a career break's title alone.
const entryLine = (e: Entry) => (e.employer ? `${e.title} at ${e.employer}` : e.title);
const factsOf = (bullets: Bullet[]) => [...new Set(bullets.flatMap((b) => b.factIds))];

// Why lines' sources no longer stand, the strongest reason first; null when they all do.
function noteOf(bullets: Bullet[], status: LineStatus) {
  const each = bullets.map(status);
  return each.includes("rejected") ? "story rejected" : each.includes("edited") ? "story changed since" : null;
}

// Every bullet of a doc with where it sits (employer, or a career break's title, or project name), in entries both
// versions share.
type Placed = { bullet: Bullet; where: string };
function bulletsIn(doc: ResumeDoc, roles: Set<string>, projects: Set<string>): Placed[] {
  return [
    ...(doc.highlights ?? []).map((bullet) => ({ bullet, where: "Highlights" })),
    ...doc.experience.filter((e) => roles.has(roleKeyOf(e))).flatMap((e) => e.bullets.map((bullet) => ({ bullet, where: e.employer || e.title }))),
    ...(doc.projects ?? []).filter((p) => projects.has(p.projectKey)).flatMap((p) => p.bullets.map((bullet) => ({ bullet, where: p.name }))),
  ];
}

// Whether a bullet says something the other version doesn't: no line there rests on any of its passages (or, on lines
// from before, its facts), or, resting on neither, no line there has its exact words.
function newTo(b: Bullet, other: ResumeDoc) {
  const all = [...(other.highlights ?? []), ...other.experience.flatMap((e) => e.bullets), ...(other.projects ?? []).flatMap((p) => p.bullets)];
  if (b.sources?.length) return !all.some((x) => sharedQuotes(b.sources, x.sources) > 0);
  if (!b.factIds.length) return !all.some((x) => !x.factIds.length && !x.sources?.length && x.text === b.text);
  const cited = new Set(all.flatMap((x) => x.factIds));
  return !b.factIds.some((id) => cited.has(id));
}

// The passages lines rest on, for their row (none on lines from before).
const sourcesOf = (bullets: Bullet[]) => {
  const all = bullets.flatMap((b) => b.sources ?? []);
  return all.length ? { sources: all } : {};
};

// What `newer` says that `older` didn't (added), what it says differently (changed: the summary, a role's title), and
// what it no longer says (dropped, with why when a story behind it was rejected or changed since). A role or project
// that came or went is one row, not one per bullet. `status` is how each of the older version's lines stands now.
export function versionChanges(older: ResumeDoc, newer: ResumeDoc, status: LineStatus): Change[] {
  const added: Change[] = [];
  const changed: Change[] = [];
  const dropped: Change[] = [];
  const oldRoles = new Map(older.experience.map((e) => [roleKeyOf(e), e]));
  const newRoles = new Map(newer.experience.map((e) => [roleKeyOf(e), e]));
  const oldProjects = new Map((older.projects ?? []).map((p) => [p.projectKey, p]));
  const newProjects = new Map((newer.projects ?? []).map((p) => [p.projectKey, p]));
  const oldEdu = new Map((older.education ?? []).map((e) => [e.educationKey, e]));
  const newEdu = new Map((newer.education ?? []).map((e) => [e.educationKey, e]));
  const eduLabel = (e: EducationEntry) => [e.school, educationDegree(e)].filter(Boolean).join(" · ");
  const shared = <T>(a: Map<string, T>, b: Map<string, T>) => new Set([...a.keys()].filter((k) => b.has(k)));
  const roles = shared(oldRoles, newRoles);
  const projects = shared(oldProjects, newProjects);

  if (older.summary !== newer.summary) changed.push({ kind: "changed", text: "Summary", where: null, factIds: [], ...(newer.summarySources ? { sources: newer.summarySources } : {}), note: null });
  const entryRow = (kind: "added" | "dropped", x: Entry | ProjectEntry, text: string): Change => ({ kind, text, where: null, factIds: factsOf(x.bullets), ...sourcesOf(x.bullets), note: kind === "dropped" ? noteOf(x.bullets, status) : null });
  for (const [key, e] of newRoles) {
    if (!oldRoles.has(key)) added.push(entryRow("added", e, entryLine(e)));
    else if (oldRoles.get(key)!.title !== e.title) changed.push({ kind: "changed", text: `${e.employer || oldRoles.get(key)!.title} title to ${e.title}`, where: e.employer || null, factIds: [], note: null });
  }
  for (const [key, p] of newProjects) if (!oldProjects.has(key)) added.push(entryRow("added", p, p.name));
  for (const [key, ed] of newEdu) {
    if (!oldEdu.has(key)) added.push({ kind: "added", text: eduLabel(ed), where: "Education", factIds: [], note: null });
    else if (eduLabel(oldEdu.get(key)!) !== eduLabel(ed)) changed.push({ kind: "changed", text: eduLabel(ed), where: "Education", factIds: [], note: null });
  }
  for (const [key, e] of oldRoles) if (!newRoles.has(key)) dropped.push(entryRow("dropped", e, entryLine(e)));
  for (const [key, p] of oldProjects) if (!newProjects.has(key)) dropped.push(entryRow("dropped", p, p.name));
  for (const [key, ed] of oldEdu) if (!newEdu.has(key)) dropped.push({ kind: "dropped", text: eduLabel(ed), where: "Education", factIds: [], note: null });

  for (const { bullet, where } of bulletsIn(newer, roles, projects)) {
    if (newTo(bullet, older)) added.push({ kind: "added", text: bullet.text, where, factIds: bullet.factIds, ...sourcesOf([bullet]), note: null });
  }
  for (const { bullet, where } of bulletsIn(older, roles, projects)) {
    if (newTo(bullet, newer)) dropped.push({ kind: "dropped", text: bullet.text, where, factIds: bullet.factIds, ...sourcesOf([bullet]), note: noteOf([bullet], status) });
  }
  // A line in their own words on either side that the other doesn't read the same way: CareerBot rewording a line
  // over the same facts isn't news, their own rewording is.
  const words = (doc: ResumeDoc) => new Set([...(doc.highlights ?? []), ...doc.experience.flatMap((e) => e.bullets), ...(doc.projects ?? []).flatMap((p) => p.bullets)].map((b) => b.text));
  const [oldWords, newWords] = [words(older), words(newer)];
  const reworded = new Set<string>();
  for (const [side, other] of [[newer, oldWords], [older, newWords]] as const)
    for (const { bullet, where } of bulletsIn(side, roles, projects)) {
      const at = bullet.original ?? bullet.text;
      if (!bullet.edited || other.has(bullet.text) || reworded.has(at)) continue;
      reworded.add(at);
      changed.push({ kind: "changed", text: side === newer ? `Reworded: ${bullet.text}` : `No longer in your words: ${bullet.text}`, where, factIds: bullet.factIds, ...sourcesOf([bullet]), note: null });
    }
  return [...added, ...changed, ...dropped];
}

// The lines of a doc (by their words) resting on a story that's now rejected or has changed since; rejected wins.
export function lineFlags(doc: ResumeDoc, status: LineStatus): Record<string, "edited" | "rejected"> {
  const flags: Record<string, "edited" | "rejected"> = {};
  for (const b of [...(doc.highlights ?? []), ...doc.experience.flatMap((e) => e.bullets), ...(doc.projects ?? []).flatMap((p) => p.bullets)]) {
    const flag = status(b);
    if (flag === "ok") continue;
    if (flags[b.text] !== "rejected") flags[b.text] = flag;
  }
  return flags;
}
