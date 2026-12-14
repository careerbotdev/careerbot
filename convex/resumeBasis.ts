import { type Infer, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { LENGTHS, type ResumeLength } from "./resumeDoc";
import type { Placed } from "./resumePlacement";
import { DEFAULT_VOICE, type Voice } from "./writingGuides";

// What a base or direction resume was written from, and what has changed in the approved record since. A resume run
// stores its basis (resume.ts); Resume updates compares it with the record as it is now. Each entry is an approved
// item's id and a mark of the content a resume uses from it, so a fact reworded in place shows even when every count
// stays the same. Pure: no database access.

const entry = v.object({ id: v.id("items"), mark: v.string() });
// A story a resume was written from: its id and its version (as a string mark).
const storyEntry = v.object({ id: v.id("narratives"), mark: v.string() });
export const resumeBasis = v.object({
  roles: v.array(entry),
  facts: v.array(entry),
  projects: v.array(entry),
  education: v.optional(v.array(entry)),
  insights: v.array(entry),
  // Approved skills, tools and certifications (unset on versions written before they were reviewed items).
  skills: v.optional(v.array(entry)),
  // Their stories, each at the version it read (unset on versions written from facts, before stories were the record:
  // those aren't marked changed by a story).
  stories: v.optional(v.array(storyEntry)),
  // A direction resume's direction: its name, what it includes, summary and approved positioning.
  direction: v.optional(entry),
  // The length it was written to (resumeDoc.LENGTHS); unset on versions from before there was one: two pages.
  length: v.optional(v.string()),
  // How its roles were placed (resumePlacement.ts): each role that wasn't its own entry. Unset on versions from before
  // placement was told to the writer; those are never marked changed by it.
  placement: v.optional(v.array(v.object({ roleKey: v.string(), how: v.union(v.literal("out"), v.literal("fold")), into: v.optional(v.string()), lines: v.optional(v.union(v.literal("move"), v.literal("drop"))) }))),
  // The voice it was written in (writingGuides.VOICES); unset on versions from before there was one: confident.
  voice: v.optional(v.string()),
  // The active style reference prompt fingerprint (styleReferenceRules.renderStyleBlock.mark); unset = no style ref.
  style: v.optional(v.string()),
  // Fingerprint only: no active preferences is the same as a version from before Taste.
  taste: v.optional(v.string()),
});

export type Basis = Infer<typeof resumeBasis>;

// The facts a document's lines cite, each with a mark of its words as the lines now reflect them (factChanges.ts),
// once a line update has been applied to it. Before that, what it was written from or the facts' history says.
export const factMarks = v.array(v.object({ id: v.string(), mark: v.string() }));
export type FactMarks = Infer<typeof factMarks>;
type Entry = Basis["facts"][number];
type ItemId = Entry["id"];

// A short, stable fingerprint of some content (cyrb53). Not for security; two different contents sharing one is
// vanishingly unlikely at this scale.
export function markOf(content: unknown): string {
  const s = JSON.stringify(content ?? null);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const tasteMark = (preferences: string[]) => preferences.length ? markOf(preferences) : undefined;

type RoleIn = {
  _id: ItemId;
  data: {
    employer?: string;
    title?: string;
    alternateTitles?: string[];
    start?: string | null;
    end?: string | null;
    location?: string | null;
    skills?: string[];
    tools?: string[];
    break?: boolean;
    reason?: string;
  };
};
type ProjectIn = { _id: ItemId; roleKey?: string; data: { name: string; url: string; summary?: string; stack?: string[]; start?: string | null; end?: string | null } };
type EducationIn = { _id: ItemId; data: { school: string; degree?: string; field?: string; location?: string | null; start?: string | null; end?: string | null; honors?: string } };
type TextIn = { _id: ItemId; data: { text: string } };
type DirectionIn = { _id: ItemId; data: { name: string; includes?: string[]; summary?: string; detail?: unknown } };
type SkillIn = { _id: ItemId; kind: string; data: { name: string; group?: string } };

// The basis of a resume written from these approved items (the ones that count, recordContext.countedRecord) and,
// for a direction resume, its direction. Marks cover what the resume run reads from each: a project's commit count
// is left out, since it moves with every read of the repository.
export function basisOf(
  items: { roles: RoleIn[]; facts: TextIn[]; projects: ProjectIn[]; education?: EducationIn[]; insights: TextIn[]; skills?: SkillIn[] },
  direction?: DirectionIn | null,
  length?: ResumeLength,
  placement?: Placed[],
  voice?: Voice,
  stories?: { id: Id<"narratives">; version: number }[],
  style?: string,
  taste?: string,
): Basis {
  return {
    ...(length ? { length } : {}),
    ...(placement ? { placement } : {}),
    ...(voice ? { voice } : {}),
    ...(style ? { style } : {}),
    ...(taste ? { taste } : {}),
    roles: items.roles.map((r) => {
      const d = r.data;
      return { id: r._id, mark: markOf([d.employer, d.title, d.alternateTitles, d.start, d.end, d.location, d.skills, d.tools, d.break, d.reason]) };
    }),
    facts: items.facts.map((f) => ({ id: f._id, mark: markOf(f.data.text) })),
    projects: items.projects.map((p) => ({ id: p._id, mark: markOf([p.data.name, p.data.url, p.data.summary, p.data.stack, p.data.start, p.data.end, p.roleKey]) })),
    education: (items.education ?? []).map((e) => ({ id: e._id, mark: markOf([e.data.school, e.data.degree, e.data.field, e.data.location, e.data.start, e.data.end, e.data.honors]) })),
    insights: items.insights.map((i) => ({ id: i._id, mark: markOf(i.data.text) })),
    skills: (items.skills ?? []).map((k) => ({ id: k._id, mark: markOf([k.kind, k.data.name, k.data.group]) })),
    ...(stories ? { stories: stories.map((s) => ({ id: s.id, mark: String(s.version) })) } : {}),
    ...(direction ? { direction: { id: direction._id, mark: directionMark(direction.data) } } : {}),
  };
}

// A direction's mark: what a direction resume reads from it. Its detail names facts by id, so a copy of the record with
// new ids (the demo seed, scripts/demo.ts) has a new mark for the same direction.
export function directionMark(d: { name?: unknown; includes?: unknown; summary?: unknown; detail?: unknown }) {
  return markOf([d.name, d.includes, d.summary, d.detail]);
}

// facts: what changed among the approved facts (Add what's new reads it); writers read stories now, so a fact change
// alone doesn't mark a resume changed (hasChanges, describeChanges).
export type Changes = {
  facts: { added: ItemId[]; removed: ItemId[]; reworded: ItemId[] };
  stories: { added: Id<"narratives">[]; removed: Id<"narratives">[]; edited: Id<"narratives">[] };
  projects: { added: ItemId[]; removed: ItemId[]; edited: ItemId[] };
  education: { added: ItemId[]; removed: ItemId[]; edited: ItemId[] };
  roles: { added: ItemId[]; removed: ItemId[]; edited: ItemId[] };
  insights: { added: ItemId[]; removed: ItemId[]; reworded: ItemId[] };
  skills: { added: ItemId[]; removed: ItemId[]; edited: ItemId[] };
  direction: boolean;
  // The length it's set to now, when that isn't the one it was written to.
  length: ResumeLength | null;
  // The roles placed differently now, as they're placed now (own entry: no `how`).
  placement: { roleKey: string; how?: Placed["how"]; into?: string; lines?: Placed["lines"] }[];
  // The voice it's set to now, when that isn't the one it was written in.
  voice: Voice | null;
  // Whether the active style reference (or its enabled traits) changed since this resume was written.
  style: boolean;
  taste: boolean;
};

function compare<I>(before: { id: I; mark: string }[], now: { id: I; mark: string }[]) {
  const was = new Map(before.map((e) => [String(e.id), e.mark]));
  const is = new Set(now.map((e) => String(e.id)));
  return {
    added: now.filter((e) => !was.has(String(e.id))).map((e) => e.id),
    removed: before.filter((e) => !is.has(String(e.id))).map((e) => e.id),
    changed: now.filter((e) => was.has(String(e.id)) && was.get(String(e.id)) !== e.mark).map((e) => e.id),
  };
}

// A basis with the facts and skills merged or combined away since standing for the one each went into (`merged`: id
// to the id it went into, from superseded items' mergedInto), so a merge isn't counted as a removed fact. One already in
// the basis stays as it is; one that wasn't takes the merged-away one's mark, so new content in it shows as reworded.
export function followMerges(basis: Basis, merged: Map<string, string>): Basis {
  const follow = (entries: Entry[]) => {
    const has = new Set(entries.map((e) => String(e.id)));
    const out: Entry[] = [];
    for (const e of entries) {
      let id = String(e.id);
      for (let hops = 0; merged.has(id) && hops < 10; hops++) id = merged.get(id)!;
      if (id === String(e.id)) out.push(e);
      else if (!has.has(id)) {
        has.add(id);
        out.push({ id: id as ItemId, mark: e.mark });
      }
    }
    return out;
  };
  return { ...basis, facts: follow(basis.facts), ...(basis.skills ? { skills: follow(basis.skills) } : {}) };
}

// What changed between the basis a resume was written from and the record now.
export function changesSince(before: Basis, now: Basis): Changes {
  const facts = compare(before.facts, now.facts);
  // A version written before stories were the record has none: no story change marks it.
  const stories = before.stories ? compare(before.stories, now.stories ?? []) : { added: [], removed: [], changed: [] };
  const projects = compare(before.projects, now.projects);
  const education = compare(before.education ?? [], now.education ?? []);
  const roles = compare(before.roles, now.roles);
  const insights = compare(before.insights, now.insights);
  // A version from before skills were reviewed items was written from none: every approved one is new to it.
  const skills = compare(before.skills ?? [], now.skills ?? []);
  return {
    facts: { added: facts.added, removed: facts.removed, reworded: facts.changed },
    stories: { added: stories.added, removed: stories.removed, edited: stories.changed },
    projects: { added: projects.added, removed: projects.removed, edited: projects.changed },
    education: { added: education.added, removed: education.removed, edited: education.changed },
    roles: { added: roles.added, removed: roles.removed, edited: roles.changed },
    insights: { added: insights.added, removed: insights.removed, reworded: insights.changed },
    skills: { added: skills.added, removed: skills.removed, edited: skills.changed },
    direction: (before.direction?.mark ?? null) !== (now.direction?.mark ?? null),
    length: (now.length ?? "two") !== (before.length ?? "two") ? ((now.length ?? "two") as ResumeLength) : null,
    placement: placementChanges(before.placement, now.placement),
    voice: (now.voice ?? DEFAULT_VOICE) !== (before.voice ?? DEFAULT_VOICE) ? ((now.voice ?? DEFAULT_VOICE) as Voice) : null,
    style: (now.style ?? "") !== (before.style ?? ""),
    taste: now.taste !== before.taste,
  };
}

export const hasChanges = (c: Changes) =>
  c.direction || !!c.length || !!c.voice || c.style || c.taste || c.placement.length > 0 || [c.stories, c.projects, c.education, c.roles, c.insights, c.skills].some((group) => Object.values(group).some((ids) => ids.length > 0));

function placementChanges(before: Placed[] | undefined, now: Placed[] | undefined): Changes["placement"] {
  if (!before || !now) return [];
  const key = (p: Placed | undefined) => JSON.stringify(p ? [p.how, p.into, p.lines] : null);
  const was = new Map(before.map((p) => [p.roleKey, p]));
  const is = new Map(now.map((p) => [p.roleKey, p]));
  return [...new Set([...was.keys(), ...is.keys()])].filter((k) => key(was.get(k)) !== key(is.get(k))).map((k) => is.get(k) ?? { roleKey: k });
}

// Names for the items a summary mentions: a project's, role's, skill's or story's name; a role's title by its roleKey
// (`titled`, for how it's placed).
export type Labels = {
  project: (id: ItemId) => string;
  education?: (id: ItemId) => string;
  role: (id: ItemId) => string;
  skill: (id: ItemId) => string;
  story: (id: Id<"narratives">) => string;
  titled: (roleKey: string) => string;
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];

// A plain summary of the changes, such as "1 changed story (Brightwater Provisions), 1 new project (Palletwise)".
export function describeChanges(c: Changes, labels: Labels): string {
  const parts: string[] = [];
  const named = <I>(ids: I[], one: string, label: (id: I) => string) => {
    const known = names(ids.map(label));
    if (ids.length)
      parts.push(
        `${count(ids.length, one, one.endsWith("story") ? one.replace(/story$/, "stories") : one.endsWith("entry") ? one.replace(/entry$/, "entries") : `${one}s`)}${known.length ? ` (${known.join(", ")})` : ""}`,
      );
  };
  named(c.stories.added, "new story", labels.story);
  named(c.stories.edited, "changed story", labels.story);
  named(c.stories.removed, "removed story", labels.story);
  named(c.projects.added, "new project", labels.project);
  named(c.projects.edited, "edited project", labels.project);
  named(c.projects.removed, "removed project", labels.project);
  const eduLabel = labels.education ?? (() => "");
  named(c.education.added, "new education entry", eduLabel);
  named(c.education.edited, "edited education entry", eduLabel);
  named(c.education.removed, "removed education entry", eduLabel);
  named(c.roles.added, "new role", labels.role);
  named(c.roles.edited, "edited role", labels.role);
  named(c.roles.removed, "removed role", labels.role);
  if (c.insights.added.length) parts.push(count(c.insights.added.length, "new insight"));
  if (c.insights.reworded.length) parts.push(count(c.insights.reworded.length, "reworded insight"));
  if (c.insights.removed.length) parts.push(count(c.insights.removed.length, "removed insight"));
  named(c.skills.added, "new skill", labels.skill);
  named(c.skills.edited, "edited skill", labels.skill);
  named(c.skills.removed, "removed skill", labels.skill);
  if (c.direction) parts.push("changed positioning");
  if (c.length) parts.push(`length changed to ${LENGTHS[c.length]}`);
  for (const p of c.placement) {
    const role = labels.titled(p.roleKey) || "A role";
    const into = p.into ? labels.titled(p.into) || "the role beside it" : "";
    parts.push(p.how === "out" ? `${role} is now left out` : p.how === "fold" ? `${role} now folds into ${into}${p.lines === "drop" ? " with its lines left out" : ""}` : `${role} now has its own entry`);
  }
  if (c.voice) parts.push(`voice changed to ${c.voice.charAt(0).toUpperCase()}${c.voice.slice(1)}`);
  if (c.style) parts.push("style reference changed");
  if (c.taste) parts.push("writing preferences changed");
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
