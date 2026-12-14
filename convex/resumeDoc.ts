import { type Infer, v } from "convex/values";

// A resume is structured, not a text blob: a summary block, experience entries and projects with bullets that each carry
// the passages of their stories they rest on, and skill groups. Pages render it; plain text, Markdown, HTML, RTF, PDF and Word are
// generated from it. How it shows is a separate layer the person chooses. Folds, career breaks and which projects show
// are set on the record, for every resume; titles are set on the base resume, for every resume below it. All live in the
// workspace's resume settings, and each resume (base included for folds, breaks and projects) can override them in its
// own `layout`. `present` applies the layers, and the page and every export go through it, so they never disagree. A
// project linked to a role (its roleKey) shows inside that role's entry, as a "Project: Name" line with its bullets.
// Pure module, shared with the browser.

// Where a line comes from in their stories: the story, the version it was written against, and the exact words it
// rests on (recordContext.citedIn checks them). The same shape as an item's `sources`.
export const storySource = v.object({ narrativeId: v.id("narratives"), version: v.number(), quotes: v.array(v.string()) });
export type StorySource = Infer<typeof storySource>;
// A story as a source line names it: "Brightwater Provisions story · version 2", "Note · One more thing about Ironbridge".
export const storyName = (s: { title: string; kind: string }, version?: number) => {
  const name = s.kind === "note" ? `Note · ${s.title}` : `${s.title} story`;
  return version ? `${name} · version ${version}` : name;
};

// A story as a line holds it: the story and the version it read when the line was written or last brought up to date.
// Once a cited story has a newer version, the line is flagged for an update (factChanges.ts), even when every quote is
// still there: the words around them may have changed what they mean.
export const storyMark = v.object({ narrativeId: v.id("narratives"), version: v.number() });
export const storyMarks = v.array(storyMark);
export type StoryMarks = Infer<typeof storyMarks>;
// The versions a line's sources cite, one per story.
export const marksOfSources = (sources: StorySource[] | undefined): StoryMarks => (sources ?? []).map((s) => ({ narrativeId: s.narrativeId, version: s.version }));
// How each of their stories stands now, by id: its version, whether they rejected it, and for a note folded into a
// job's story (storyAdditions.ts) that story's id. A story missing is deleted.
export type StoriesNow = Map<string, { version: number; rejected: boolean; foldedInto?: string }>;
// How a line's cited stories stand now: rejected (or deleted) wins, then edited (a newer version than the one it holds:
// `held`, else the version its sources cite, or a note folded into a job's story: its words are that story's now),
// else ok. A line citing no story is ok.
export function citeStatus(sources: StorySource[] | undefined, now: StoriesNow, held?: StoryMarks): "ok" | "edited" | "rejected" {
  const hold = new Map((held ?? []).map((m) => [String(m.narrativeId), m.version]));
  let edited = false;
  for (const s of sources ?? []) {
    const n = now.get(String(s.narrativeId));
    if (!n || n.rejected) return "rejected";
    if (n.foldedInto || (hold.get(String(s.narrativeId)) ?? s.version) !== n.version) edited = true;
  }
  return edited ? "edited" : "ok";
}
// Whether two lines rest on the same passages: how many quotes they share.
export const sharedQuotes = (a: StorySource[] | undefined, b: StorySource[] | undefined) => {
  const of = (x: StorySource[] | undefined) => new Set((x ?? []).flatMap((s) => s.quotes.map((q) => `${s.narrativeId}\n${q}`)));
  const bs = of(b);
  return [...of(a)].filter((q) => bs.has(q)).length;
};

// sources: the passages of their stories the line rests on (each story at the version it was written from). factIds:
// the approved facts it rested on, on lines written before stories were the record (new lines have none).
// edited: manual words or an accepted rewrite in place of the original, on this resume only.
// added: put on this resume from the record by Add a line, not by a whole run.
export const bullet = v.object({ text: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)), unsourced: v.optional(v.boolean()), edited: v.optional(v.boolean()), original: v.optional(v.string()), added: v.optional(v.boolean()) });
const entry = v.object({
  employer: v.string(),
  title: v.string(),
  location: v.optional(v.string()),
  start: v.optional(v.string()),
  end: v.optional(v.string()),
  roleKey: v.optional(v.string()),
  // A career break from the record: no employer; one line, with their own reason only if they choose to show it.
  break: v.optional(v.boolean()),
  reason: v.optional(v.string()),
  bullets: v.array(bullet),
});
const project = v.object({ projectKey: v.string(), name: v.string(), url: v.optional(v.string()), start: v.optional(v.string()), end: v.optional(v.string()), roleKey: v.optional(v.string()), bullets: v.array(bullet) });
const educationEntry = v.object({
  educationKey: v.string(),
  school: v.string(),
  degree: v.optional(v.string()),
  field: v.optional(v.string()),
  location: v.optional(v.string()),
  start: v.optional(v.string()),
  end: v.optional(v.string()),
  honors: v.optional(v.string()),
});
export const resumeDoc = v.object({
  summary: v.string(),
  summarySources: v.optional(v.array(storySource)),
  // Highlights: 3-4 strongest cross-role lines under Summary, citing their stories and not repeated under Experience or Projects.
  highlights: v.optional(v.array(bullet)),
  experience: v.array(entry),
  // Projects from the record (their repositories): name, link and dates from the approved project, bullets quoting
  // their stories (the project's own story, when it has one), and the role it's linked to (roleKey, set again from the record as it's shown).
  // Resumes from before projects have none.
  projects: v.optional(v.array(project)),
  // Education from the approved record: school, degree, field, dates and honors. Resumes from before education have none.
  education: v.optional(v.array(educationEntry)),
  // Skill groups: names as the approved skill, tool and certification items give them, and their item ids (`keys`, in
  // the same order) so each can be shown or left out. Resumes from before skills were reviewed have names only.
  skills: v.array(v.object({ group: v.string(), items: v.array(v.string()), keys: v.optional(v.array(v.string())) })),
});
// A resume as shown (`present`): its entries carry the projects linked to them. What a pursuit keeps as sent.
export const shownDoc = v.object({ ...resumeDoc.fields, experience: v.array(v.object({ ...entry.fields, projects: v.optional(v.array(project)) })) });

export type Bullet = { text: string; factIds: string[]; sources?: StorySource[]; unsourced?: boolean; edited?: boolean; original?: string; added?: boolean };
export type Entry = {
  employer: string;
  title: string;
  location?: string;
  start?: string;
  end?: string;
  roleKey?: string;
  break?: boolean;
  reason?: string;
  bullets: Bullet[];
  // As shown only (never written): the projects linked to this role, inside it.
  projects?: ProjectEntry[];
};
export type ProjectEntry = { projectKey: string; name: string; url?: string; start?: string; end?: string; roleKey?: string; bullets: Bullet[] };
export type EducationEntry = { educationKey: string; school: string; degree?: string; field?: string; location?: string; start?: string; end?: string; honors?: string };
export type SkillGroup = { group: string; items: string[]; keys?: string[] };
export type ResumeDoc = { summary: string; summarySources?: StorySource[]; highlights?: Bullet[]; experience: Entry[]; projects?: ProjectEntry[]; education?: EducationEntry[]; skills: SkillGroup[] };

// How one entry shows, chosen by the person. The written resume never changes.
// title: official (default), translated, or both ("Translated (official: Official)"); source: where the translated
// title came from (the direction's, the one suggested for the posting, or their own). fold: the entry is left out and
// the role before it in time ("previous") or after it ("next") widens its dates to cover it, taking its bullets or not;
// null: not folded (an override of a fold set for every resume). hidden: left out, dates and all. showReason: a career
// break shows the person's reason. In an override layer, a field that's set wins; one that isn't comes from below.
export const foldChoice = v.object({ into: v.union(v.literal("previous"), v.literal("next")), bullets: v.union(v.literal("move"), v.literal("drop")) });
export const layoutRole = v.object({
  roleKey: v.string(),
  title: v.optional(v.union(v.literal("official"), v.literal("translated"), v.literal("both"))),
  translated: v.optional(v.string()),
  source: v.optional(v.union(v.literal("direction"), v.literal("tailored"), v.literal("you"))),
  fold: v.optional(v.union(v.null(), foldChoice)),
  hidden: v.optional(v.boolean()),
  showReason: v.optional(v.boolean()),
});
// A project is shown or left out: set on the record for every resume (resumeSettings), overridden per resume (layout).
// condensed: shown as one line (what the project is), without its bullets.
export const layoutProject = v.object({ projectKey: v.string(), hidden: v.optional(v.boolean()), condensed: v.optional(v.boolean()) });
// An education entry is shown or left out the same way.
export const layoutEducation = v.object({ educationKey: v.string(), hidden: v.optional(v.boolean()) });
// A skill (an approved skill, tool or certification, by its item id) is shown or left out the same way.
// A skill added from their record (hidden false, not written on this version) carries its name and group to show.
export const layoutSkill = v.object({ key: v.string(), hidden: v.optional(v.boolean()), name: v.optional(v.string()), group: v.optional(v.string()) });
// A bullet, by its words within its role (roleKey), project (projectKey) or Highlights (highlights: true), pinned
// (always shown, even when its role folds and leaves its bullets out) or hidden (never shown), with the passages it
// rests on (`sources`; `factIds` on choices from before stories were the record), so a new version keeps the choice on
// its line written from the same passages in the same entry (resume.ts, carryOver). One from before entries were kept
// goes by its words anywhere. `kept`: carried over from the version before. Only one resume's choice.
export const layoutBullet = v.object({
  text: v.string(),
  state: v.union(v.literal("pinned"), v.literal("hidden")),
  roleKey: v.optional(v.string()),
  projectKey: v.optional(v.string()),
  highlights: v.optional(v.literal(true)),
  factIds: v.optional(v.array(v.string())),
  sources: v.optional(v.array(storySource)),
  kept: v.optional(v.literal(true)),
});
// The order they set for one entry's lines (a role by roleKey, a project by projectKey, or Highlights): its lines by
// their words, with the passages each rests on, so the order carries into new versions like a pin. Lines not in it follow, as written.
export const layoutOrder = v.object({
  roleKey: v.optional(v.string()),
  projectKey: v.optional(v.string()),
  highlights: v.optional(v.literal(true)),
  lines: v.array(v.object({ text: v.string(), factIds: v.array(v.string()), sources: v.optional(v.array(storySource)) })),
  kept: v.optional(v.literal(true)),
});
// Check against your stories, on a line or summary in their own words (lineCheck.ts): whether it says only what the
// stories it rests on support, and its words that go beyond them, with the story versions it was checked against
// (`stories`). Kept with the words it checked; editing them again clears it. It shows only while those stories all
// still count and have the same version (resume.ts, currentChecks); a check from before (against facts) never shows.
export const lineCheck = v.object({ supported: v.boolean(), beyond: v.array(v.string()), facts: v.optional(v.array(v.object({ id: v.string(), mark: v.string() }))), stories: v.optional(storyMarks), at: v.number() });
export type LineCheck = Infer<typeof lineCheck>;
// A line in their own words: CareerBot's words (`text`, what pins and hides go by) and theirs (`to`), with its check
// once they ask for one, and the story versions it rests on as they read when they wrote the words (`stories`:
// factChanges.ts flags the line once a story has a newer version; `marks`: fact marks, from before). Only ever one
// resume's choice, like the summary in their words.
export const layoutWords = v.object({ text: v.string(), to: v.string(), roleKey: v.optional(v.string()), projectKey: v.optional(v.string()), highlights: v.optional(v.literal(true)), check: v.optional(lineCheck), marks: v.optional(v.array(v.object({ id: v.string(), mark: v.string() }))), stories: v.optional(storyMarks), sources: v.optional(v.array(storySource)) });
export const resumeLayout = v.object({
  roles: v.array(layoutRole),
  projects: v.optional(v.array(layoutProject)),
  education: v.optional(v.array(layoutEducation)),
  hideEducation: v.optional(v.boolean()),
  hideHighlights: v.optional(v.boolean()),
  skills: v.optional(v.array(layoutSkill)),
  bullets: v.optional(v.array(layoutBullet)),
  order: v.optional(v.array(layoutOrder)),
  words: v.optional(v.array(layoutWords)),
  summary: v.optional(v.string()),
  summaryCheck: v.optional(lineCheck),
  summarySources: v.optional(v.array(storySource)),
});
export type LayoutRole = Infer<typeof layoutRole>;
export type LayoutProject = Infer<typeof layoutProject>;
export type LayoutEducation = Infer<typeof layoutEducation>;
export type LayoutSkill = Infer<typeof layoutSkill>;
export type LayoutBullet = Infer<typeof layoutBullet>;
export type LayoutOrder = Infer<typeof layoutOrder>;
export type ResumeLayout = Infer<typeof resumeLayout>;
type Layer = ResumeLayout | null | undefined;

// How long a resume is written: a target the writer gets, set on the record for every resume and per base or direction
// resume (a tailored one follows its direction's). Two pages unless they choose.
export const LENGTHS = { one: "One page", two: "Two pages", full: "Full" } as const;
export type ResumeLength = keyof typeof LENGTHS;
export const resumeLength = v.union(v.literal("one"), v.literal("two"), v.literal("full"));

// How many lines (bullets, projects' included) each length holds: what the writer is asked for (resume.ts) and what a
// resume's lines are counted against. One page fits about 15 lines and two pages about 25; Full has no limit.
export const LENGTH_LINES: Record<ResumeLength, { least: number; most: number } | null> = { one: { least: 12, most: 15 }, two: { least: 20, most: 25 }, full: null };

// The lines a resume shows (after hides, folds and projects left out): Highlights, roles and projects.
export const shownLines = (doc: ResumeDoc) =>
  (doc.highlights ?? []).length +
  doc.experience.reduce((n, e) => n + e.bullets.length + (e.projects ?? []).reduce((m, p) => m + p.bullets.length, 0), 0) +
  (doc.projects ?? []).reduce((n, p) => n + p.bullets.length, 0);

// About how many pages a number of lines fills, up to the next quarter page and at least one: the first page holds
// about 15 lines and each page after it about 10 (so two pages hold about 25, as LENGTH_LINES says).
export function pagesFor(lines: number) {
  const first = LENGTH_LINES.one!.most;
  const pages = lines <= first ? lines / first : 1 + (lines - first) / (LENGTH_LINES.two!.most - first);
  return Math.max(1, Math.ceil(pages * 4 - 1e-9) / 4);
}

const QUARTERS = ["", "¼", "½", "¾"];
const PAST: Record<ResumeLength, string> = { one: "past one page", two: "past two pages", full: "" };
// A resume's length in words: "14 lines · about 1 page", or past its length, "17 lines · about 1¼ pages, past one page".
export function lengthLine(lines: number, length: ResumeLength) {
  const pages = pagesFor(lines);
  const most = LENGTH_LINES[length]?.most;
  const over = most !== undefined && lines > most;
  const about = `about ${Math.floor(pages)}${QUARTERS[Math.round((pages % 1) * 4)]} ${pages === 1 ? "page" : "pages"}`;
  return { text: `${lines} ${lines === 1 ? "line" : "lines"} · ${about}${over ? `, ${PAST[length]}` : ""}`, over };
}

const ROOM_WORDS = ["a line", "more than one", "more than two"];
// Before adding lines: how many the length fits and how many the resume has, once it's two lines or fewer from full.
// Null for Full, or with more room.
export function roomNote(lines: number, length: ResumeLength) {
  const most = LENGTH_LINES[length]?.most;
  if (most === undefined || most - lines > 2) return null;
  const fits = length === "one" ? "One page fits" : "Two pages fit";
  const past = length === "one" ? "past a page" : "past two pages";
  return `${fits} about ${most} lines and this resume has ${lines}. ${lines > most ? `It already runs ${past}.` : `Adding ${ROOM_WORDS[most - lines]} runs ${past}.`}`;
}

// What a version kept from the version before it (resume.ts, carryOver): its pins, hidden lines and whether their order
// of lines. Null when it kept nothing.
export function keptOf(layout: ResumeLayout | null | undefined) {
  const kept = (layout?.bullets ?? []).filter((b) => b.kept);
  const pins = kept.filter((b) => b.state === "pinned").length;
  const order = (layout?.order ?? []).some((o) => o.kept);
  return pins || kept.length || order ? { pins, hidden: kept.length - pins, order } : null;
}

export type BulletScope = { roleKey?: string; projectKey?: string; highlights?: true };
export const isScoped = (at: BulletScope) => !!(at.roleKey || at.projectKey || at.highlights);
// An entry's key among a resume's roles, projects and highlights: "role:<roleKey>", "project:<projectKey>" or "highlights".
export const entryKey = (at: BulletScope) => (at.highlights ? "highlights" : at.projectKey ? `project:${at.projectKey}` : `role:${at.roleKey ?? ""}`);
// A line's place: its entry and its words.
export const bulletKey = (at: BulletScope, text: string) => `${entryKey(at)}\n${text}`;
// Resolve wording by its original entry, preferring an explicit scope over an older unscoped edit.
// Callers without an entry can only resolve a sentence that has one wording choice.
export function wordsFor(words: ResumeLayout["words"], text: string, at: BulletScope = {}) {
  let fallback: NonNullable<ResumeLayout["words"]>[number] | undefined;
  const scoped = isScoped(at);
  for (const w of words ?? []) {
    if (w.text !== text) continue;
    if (scoped && isScoped(w) && entryKey(w) === entryKey(at)) return w;
    if (!scoped || !isScoped(w)) {
      if (fallback) return undefined;
      fallback = w;
    }
  }
  return fallback;
}

// Expand older sentence-wide choices before changing one entry, so identical words elsewhere keep theirs.
export function scopedWords(doc: ResumeDoc, words: ResumeLayout["words"]) {
  const entries: { at: BulletScope; bullets: Bullet[] }[] = [
    ...(doc.highlights?.length ? [{ at: { highlights: true as const }, bullets: doc.highlights }] : []),
    ...doc.experience.map((e) => ({ at: { roleKey: e.roleKey }, bullets: e.bullets })),
    ...(doc.projects ?? []).map((p) => ({ at: { projectKey: p.projectKey }, bullets: p.bullets })),
  ];
  const out = new Map<string, NonNullable<ResumeLayout["words"]>[number]>();
  for (const w of words ?? []) {
    if (isScoped(w)) continue;
    for (const e of entries) if (e.bullets.some((b) => b.text === w.text)) out.set(bulletKey(e.at, w.text), { ...w, ...e.at });
  }
  for (const w of words ?? []) if (isScoped(w)) out.set(bulletKey(w, w.text), w);
  return [...out.values()];
}
// Whether a line in an entry is pinned or hidden: its own entry's choice, else one from before entries were kept.
export function bulletStates(bullets: LayoutBullet[] | undefined) {
  const own = new Map<string, LayoutBullet["state"]>();
  const anywhere = new Map<string, LayoutBullet["state"]>();
  for (const b of bullets ?? []) {
    if (isScoped(b)) own.set(bulletKey(b, b.text), b.state);
    else anywhere.set(b.text, b.state);
  }
  return (at: BulletScope, text: string) => own.get(bulletKey(at, text)) ?? anywhere.get(text);
}

// How many of their approved facts (each on a role or project) a resume uses, and the ones it doesn't, by entry
// (entryKey). A fact is used when a line shown on the resume rests on it; a hidden line's facts aren't.
export function factUse(doc: ResumeDoc, layout: ResumeLayout, places: Record<string, { roleKey?: string; projectKey?: string }>) {
  const stateOf = bulletStates(layout.bullets);
  const lines = [
    ...(doc.highlights ?? []).map((b) => ({ b, at: { highlights: true as const } as BulletScope })),
    ...doc.experience.flatMap((e) => e.bullets.map((b) => ({ b, at: { roleKey: e.roleKey } as BulletScope }))),
    ...(doc.projects ?? []).flatMap((p) => p.bullets.map((b) => ({ b, at: { projectKey: p.projectKey } as BulletScope }))),
  ];
  const cited = new Set(lines.filter(({ b, at }) => stateOf(at, b.text) !== "hidden").flatMap(({ b }) => b.factIds));
  const all = Object.keys(places).filter((id) => places[id].roleKey || places[id].projectKey);
  const unused: Record<string, string[]> = {};
  for (const id of all) if (!cited.has(id)) (unused[entryKey(places[id])] ??= []).push(id);
  return { used: all.filter((id) => cited.has(id)).length, of: all.length, unused };
}

// The two parts of a choice: how the role is placed (set on the record) and how its title reads (set on the base
// resume). `part` keeps one part of an entry, with its roleKey.
export const PLACEMENT = ["fold", "hidden", "showReason"] as const;
export const TITLE = ["title", "translated", "source"] as const;
export const part = (r: LayoutRole | undefined, keys: readonly (keyof LayoutRole)[], roleKey = r?.roleKey ?? ""): LayoutRole =>
  Object.fromEntries([["roleKey", roleKey], ...keys.flatMap((k) => (r?.[k] !== undefined ? [[k, r[k]]] : []))]) as LayoutRole;

// The title a role goes on resumes under: its official title, or, until they give one, the first of its other titles
// (what they call it, or what the market calls the work). `official`: whether it's the official one, so the record
// and Review can say when it isn't. Null when the role has no title at all; such a role isn't on resumes.
export function resumeTitle(role: { title?: string | null; alternateTitles?: (string | null)[] | null }): { text: string; official: boolean } | null {
  const official = role.title?.trim();
  if (official) return { text: official, official: true };
  const other = role.alternateTitles?.map((t) => t?.trim()).find((t): t is string => !!t);
  return other ? { text: other, official: false } : null;
}

// The approved record as a resume without bullets, most recent first: what folds on the record page are judged
// against, by the same rules as `present`.
export function recordDoc(roles: { roleKey?: string; employer?: string | null; title?: string | null; alternateTitles?: string[] | null; start?: string | null; end?: string | null; break?: boolean; reason?: string }[]): ResumeDoc {
  const experience: Entry[] = roles
    .filter((r) => r.roleKey && (r.break || resumeTitle(r)))
    .map((r) => ({
      employer: r.break ? "" : (r.employer ?? ""),
      title: r.break ? r.title || "Career break" : resumeTitle(r)!.text,
      roleKey: r.roleKey,
      ...(r.start ? { start: r.start } : {}),
      ...(r.end ? { end: r.end } : {}),
      ...(r.break ? { break: true, ...(r.reason ? { reason: r.reason } : {}) } : {}),
      bullets: [],
    }))
    .sort((a, b) => (b.start ?? "").localeCompare(a.start ?? ""));
  return { summary: "", experience, skills: [] };
}

// Layers merged per role, project and skill, later layers winning field by field: the resume settings, then one
// resume's overrides.
export function mergeLayout(...layers: Layer[]): ResumeLayout {
  const by = new Map<string, LayoutRole>();
  const projects = new Map<string, LayoutProject>();
  const education = new Map<string, LayoutEducation>();
  const skills = new Map<string, LayoutSkill>();
  const bullets = new Map<string, LayoutBullet>();
  const words = new Map<string, NonNullable<ResumeLayout["words"]>[number]>();
  let hideEducation: boolean | undefined;
  let hideHighlights: boolean | undefined;
  let summary: string | undefined;
  let summarySources: StorySource[] | undefined;
  let order: LayoutOrder[] | undefined;
  for (const layer of layers) {
    for (const r of layer?.roles ?? []) {
      const set = Object.fromEntries(Object.entries(r).filter(([, x]) => x !== undefined));
      by.set(r.roleKey, { ...by.get(r.roleKey), ...set, roleKey: r.roleKey });
    }
    for (const p of layer?.projects ?? []) {
      const set = Object.fromEntries(Object.entries({ hidden: p.hidden, condensed: p.condensed }).filter(([, x]) => x !== undefined));
      if (Object.keys(set).length) projects.set(p.projectKey, { ...projects.get(p.projectKey), ...set, projectKey: p.projectKey });
    }
    for (const e of layer?.education ?? []) {
      if (e.hidden !== undefined) education.set(e.educationKey, { educationKey: e.educationKey, hidden: e.hidden });
    }
    if (layer?.hideEducation !== undefined) hideEducation = layer.hideEducation;
    if (layer?.hideHighlights !== undefined) hideHighlights = layer.hideHighlights;
    for (const k of layer?.skills ?? []) if (k.hidden !== undefined) skills.set(k.key, { key: k.key, hidden: k.hidden, ...(k.name ? { name: k.name } : {}), ...(k.group ? { group: k.group } : {}) });
    for (const b of layer?.bullets ?? []) bullets.set(isScoped(b) ? bulletKey(b, b.text) : b.text, b);
    for (const w of layer?.words ?? []) words.set(isScoped(w) ? bulletKey(w, w.text) : w.text, w);
    if (layer?.summary !== undefined) {
      summary = layer.summary;
      summarySources = layer.summarySources;
    }
    if (layer?.order) order = layer.order;
  }
  return {
    roles: [...by.values()],
    ...(projects.size ? { projects: [...projects.values()] } : {}),
    ...(education.size ? { education: [...education.values()] } : {}),
    ...(hideEducation !== undefined ? { hideEducation } : {}),
    ...(hideHighlights !== undefined ? { hideHighlights } : {}),
    ...(skills.size ? { skills: [...skills.values()] } : {}),
    ...(bullets.size ? { bullets: [...bullets.values()] } : {}),
    ...(words.size ? { words: [...words.values()] } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(summarySources ? { summarySources } : {}),
    ...(order?.length ? { order } : {}),
  };
}

const sameIds = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && a.every((x) => b.includes(x));
// An entry's lines in the order they set (each by its words, else by resting on the same facts or passages, so a line
// brought up to date still has its place); lines not in it follow, as written.
export function inOrder<B extends Bullet>(bullets: B[], lines: LayoutOrder["lines"] | undefined): B[] {
  if (!lines?.length) return bullets;
  const rest = [...bullets];
  const out: B[] = [];
  for (const l of lines) {
    let i = rest.findIndex((b) => b.text === l.text);
    if (i < 0) i = rest.findIndex((b) => sameIds(b.factIds, l.factIds));
    if (i < 0) i = rest.findIndex((b) => sharedQuotes(b.sources, l.sources) > 0);
    if (i >= 0) out.push(...rest.splice(i, 1));
  }
  return [...out, ...rest];
}
// The order set for a role's lines (by roleKey), a project's (by projectKey), or Highlights.
export const orderFor = (order: LayoutOrder[] | undefined, at: BulletScope) =>
  order?.find((o) =>
    at.highlights ? !!o.highlights : at.projectKey ? !o.highlights && o.projectKey === at.projectKey : !o.highlights && !o.projectKey && !!at.roleKey && o.roleKey === at.roleKey,
  );
function ordered(doc: ResumeDoc, order: LayoutOrder[] | undefined): ResumeDoc {
  if (!order?.length) return doc;
  return {
    ...doc,
    ...(doc.highlights ? { highlights: inOrder(doc.highlights, orderFor(order, { highlights: true })?.lines) } : {}),
    experience: doc.experience.map((e) => ({ ...e, bullets: inOrder(e.bullets, orderFor(order, { roleKey: e.roleKey })?.lines) })),
    ...(doc.projects ? { projects: doc.projects.map((p) => ({ ...p, bullets: inOrder(p.bullets, orderFor(order, { projectKey: p.projectKey })?.lines) })) } : {}),
  };
}

export function shownTitle(official: string, l?: Pick<LayoutRole, "title" | "translated">) {
  const t = l?.translated?.trim();
  if (!t || !l?.title || l.title === "official" || t === official) return official;
  return l.title === "translated" ? t : `${t} (official: ${official})`;
}

// The resume as shown under a layout, plus where each fold went and which folds were refused. Experience is most
// recent first, so a role's previous role is the entry after it and its next role the entry before it. A fold goes to
// the nearest shown role on that side that isn't folded itself (never into a career break); with none there, the fold
// is refused and the entry stays as it is. A project or skill left out is dropped (a skill group left empty with it).
// A hidden bullet is never shown; a pinned one always is, even when its role folds and leaves its bullets out. Lines go
// in the order they set (before folds, so a folded role's lines keep theirs).
// A project linked to a role shown here sits inside that role's entry (and goes where its bullets go when it folds);
// with its role not shown, it stays under Projects. `placed`: each project inside a role (shown or left out), by the
// roleKey of the entry it's in.
export function arrange(written: ResumeDoc, ...layers: Layer[]) {
  const merged = mergeLayout(...layers);
  const doc = ordered(written, merged.order);
  const stateOf = bulletStates(merged.bullets);
  const words = merged.words;
  // Entry-scoped words win; older unscoped edits still read as before.
  const visible = (bullets: Bullet[], at: BulletScope) =>
    bullets.filter((b) => stateOf(at, b.text) !== "hidden").map((b) => {
      const word = wordsFor(words, b.text, at);
      if (!word) return b;
      const basis = word.sources ? { sources: word.sources, factIds: [], unsourced: !word.sources.length } : {};
      return { ...b, ...basis, text: word.to, edited: true, original: b.text };
    });
  const skillsOut = new Set((merged.skills ?? []).filter((k) => k.hidden).map((k) => k.key));
  const skills = doc.skills
    .map((g) => {
      const keep = g.items.map((_, i) => !(g.keys?.[i] && skillsOut.has(g.keys[i])));
      return { ...g, items: g.items.filter((_, i) => keep[i]), ...(g.keys ? { keys: g.keys.filter((_, i) => keep[i]) } : {}) };
    })
    .filter((g) => g.items.length);
  // Skills they added from their record, into their group (or Skills).
  for (const k of merged.skills ?? []) {
    if (k.hidden !== false || !k.name || skills.some((g) => g.keys?.includes(k.key))) continue;
    const group = k.group ?? "Skills";
    const g = skills.find((x) => x.group === group);
    if (g) skills[skills.indexOf(g)] = { ...g, items: [...g.items, k.name], keys: [...(g.keys ?? []), k.key] };
    else skills.push({ group, items: [k.name], keys: [k.key] });
  }
  const by = new Map(merged.roles.map((r) => [r.roleKey, r]));
  const out = new Set((merged.projects ?? []).filter((p) => p.hidden).map((p) => p.projectKey));
  // A project shown as one line: its first shown line, as written and with its own facts.
  const condensed = new Set((merged.projects ?? []).filter((p) => p.condensed).map((p) => p.projectKey));
  const oneLine = (p: ProjectEntry): ProjectEntry => (condensed.has(p.projectKey) ? { ...p, bullets: p.bullets.slice(0, 1) } : p);
  const of = (e: Entry) => (e.roleKey ? by.get(e.roleKey) : undefined);
  const shown = doc.experience.filter((e) => !of(e)?.hidden);
  const list: Entry[] = shown.map(({ reason, ...e }) => {
    const l = of(e);
    return { ...e, title: e.break ? e.title : shownTitle(e.title, l), ...(e.break && reason && l?.showReason ? { reason } : {}), bullets: visible(e.bullets, { roleKey: e.roleKey }) };
  });
  const fold = shown.map((e) => of(e)?.fold);
  const folded = new Set(list.flatMap((_, i) => (fold[i] ? [i] : [])));
  const target = (i: number) => {
    const step = fold[i]!.into === "previous" ? 1 : -1;
    for (let j = i + step; j >= 0 && j < list.length; j += step) if (!folded.has(j) && !list[j].break) return j;
    return -1;
  };
  const refused = [...folded].filter((i) => target(i) < 0);
  for (const i of refused) folded.delete(i);
  const inside = new Map<string, number>();
  for (const p of doc.projects ?? []) {
    const i = p.roleKey ? list.findIndex((e) => !e.break && e.roleKey === p.roleKey) : -1;
    if (i < 0) continue;
    inside.set(p.projectKey, i);
    if (!out.has(p.projectKey)) list[i].projects = [...(list[i].projects ?? []), oneLine({ ...p, bullets: visible(p.bullets, { projectKey: p.projectKey }) })];
  }
  const pinned = (at: { roleKey?: string; projectKey?: string }) => (b: Bullet) => stateOf(at, b.original ?? b.text) === "pinned";
  const folds: { roleKey: string; into: Entry }[] = [];
  for (const i of folded) {
    const f = list[i];
    const t = list[target(i)];
    const start = [t.start, f.start].filter((x): x is string => !!x).sort()[0];
    // A role still running (a start, no end) keeps the widened one running.
    const end = (t.start && !t.end) || (f.start && !f.end) ? undefined : [t.end, f.end].filter((x): x is string => !!x).sort().pop();
    delete t.start;
    delete t.end;
    Object.assign(t, start ? { start } : {}, end ? { end } : {});
    const move = fold[i]!.bullets === "move";
    t.bullets.push(...(move ? f.bullets : f.bullets.filter(pinned({ roleKey: f.roleKey }))));
    const projects = (f.projects ?? []).map((p) => (move ? p : { ...p, bullets: p.bullets.filter(pinned({ projectKey: p.projectKey })) })).filter((p) => move || p.bullets.length);
    if (projects.length) t.projects = [...(t.projects ?? []), ...projects];
    folds.push({ roleKey: f.roleKey!, into: t });
  }
  const placed: Record<string, string> = {};
  for (const [key, i] of inside) placed[key] = list[folded.has(i) ? target(i) : i].roleKey!;
  const experience = list.filter((_, i) => !folded.has(i));
  const projects = doc.projects?.filter((p) => !out.has(p.projectKey) && !inside.has(p.projectKey)).map((p) => oneLine({ ...p, bullets: visible(p.bullets, { projectKey: p.projectKey }) }));
  const highlights = merged.hideHighlights ? undefined : doc.highlights ? visible(doc.highlights, { highlights: true }) : undefined;
  const eduOut = new Set((merged.education ?? []).filter((e) => e.hidden).map((e) => e.educationKey));
  const education = merged.hideEducation ? undefined : doc.education?.filter((e) => !eduOut.has(e.educationKey));
  const rest = { ...doc };
  delete rest.highlights;
  delete rest.projects;
  delete rest.education;
  return {
    doc: {
      ...rest,
      ...(merged.summary !== undefined ? { summary: merged.summary, summarySources: merged.summarySources } : {}),
      ...(highlights?.length ? { highlights } : {}),
      experience,
      ...(projects ? { projects } : {}),
      ...(education?.length ? { education } : {}),
      skills,
    },
    summaryEdited: merged.summary !== undefined,
    folds,
    refused: refused.map((i) => list[i].roleKey!),
    placed,
  };
}

export const present = (doc: ResumeDoc, ...layers: Layer[]): ResumeDoc => arrange(doc, ...layers).doc;

// A translated title to offer for a role; never invented. On a direction resume, the direction's title map when it
// translates the title the resume uses (resumeTitle); otherwise the market title the record already has for the role.
export type TitleSuggestion = { text: string; from: "direction" | "record" };
export function suggestTitle(
  role: { title?: string | null; employer?: string | null; marketTitle?: string | null; alternateTitles?: string[] | null },
  titleMap?: { from: string; to: string }[] | null,
): TitleSuggestion | null {
  const official = resumeTitle(role)?.text;
  if (!official) return null;
  const norm = (a: string) => a.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const same = (a: string, b: string) => norm(a) === norm(b);
  // Maps often read "Title (Employer)"; the note must name this role's employer (a prefix is enough: "Kettle & Crane" for Kettle & Crane Brewing).
  const matches = (from: string) => {
    const m = from.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    if (!m) return same(from, official);
    const emp = norm(role.employer ?? "");
    return same(m[1], official) && (!emp || emp.startsWith(norm(m[2])) || norm(m[2]).startsWith(emp));
  };
  const mapped = titleMap?.find((m) => matches(m.from) && m.to.trim() && !same(m.to, official));
  // "A or B" offers the first; the person can edit it.
  if (mapped) return { text: mapped.to.split(/\s+or\s+/i)[0].trim(), from: "direction" };
  // Older roles kept one market title; alternate titles replaced it.
  const market = [role.marketTitle, ...(role.alternateTitles ?? [])].find((t): t is string => !!t?.trim() && !same(t, official));
  return market ? { text: market.trim(), from: "record" } : null;
}

// Stretches of three or more months between approved roles, newest first. Offered as possible career breaks, never
// assumed. A year alone counts from January as a start and to December as an end; a role with no end runs to now.
export const monthOf = (d: string | null | undefined, edge: "start" | "end") => {
  const m = d?.match(/^(\d{4})(?:-(\d{2}))?/);
  return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : edge === "start" ? 0 : 11) : null;
};
const yearMonth = (n: number) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
export function gaps(roles: { start?: string | null; end?: string | null }[], months = 3) {
  const spans = roles
    .flatMap((r) => {
      const s = monthOf(r.start, "start");
      return s === null ? [] : [[s, r.end ? (monthOf(r.end, "end") ?? s) : Infinity] as const];
    })
    .sort((a, b) => a[0] - b[0]);
  const out: { start: string; end: string }[] = [];
  let covered = -Infinity;
  for (const [s, e] of spans) {
    if (covered > -Infinity && s - covered - 1 >= months) out.push({ start: yearMonth(covered + 1), end: yearMonth(s - 1) });
    covered = Math.max(covered, e);
  }
  return out.reverse();
}

// Years of work in their approved roles, from their dates, to one decimal: months inside at least one role, so
// overlapping roles count once. Career breaks and roles with no start don't count; a role with no end runs to `now`.
export function yearsWorked(roles: { start?: string | null; end?: string | null; break?: boolean }[], now: number) {
  const today = new Date(now);
  const current = today.getUTCFullYear() * 12 + today.getUTCMonth();
  const spans = roles
    .flatMap((r) => {
      const s = r.break ? null : monthOf(r.start, "start");
      return s === null ? [] : [[s, Math.min(current, r.end ? (monthOf(r.end, "end") ?? s) : current)] as const];
    })
    .sort((a, b) => a[0] - b[0]);
  let months = 0;
  let covered = -Infinity;
  for (const [s, e] of spans) {
    months += Math.max(0, e - Math.max(s, covered + 1) + 1);
    covered = Math.max(covered, e);
  }
  return Math.round((months / 12) * 10) / 10;
}

// How a line names what it rests on: passages of their stories, each by the story's id and copied word for word.
export const QUOTES_SHAPE = `"quotes": [{"story": "the id of the story", "quote": "their exact words this rests on"}]`;
export const DOC_SPEC = `Outside the resume, "editorialNote" is for the person reviewing this draft. In one short, plain sentence (at most 240 characters), point to a specific choice this draft makes: what it leads with, gives less space to or leaves out, and how that serves the reader. Describe only a choice visible in the result, never private reasoning, instructions or preferences. No quotes. Return an empty string when there's no useful choice to point out.
Resume shape:
{"summary": "two or three sentences", "summaryQuotes": [{"story": "id", "quote": "exact passage for a claim in the summary"}],
 "highlights": [{"text": "one line", ${QUOTES_SHAPE}}],
 "experience": [{"employer": "...", "title": "...", "location": "...", "start": "YYYY-MM", "end": "YYYY-MM or empty if current", "roleKey": "the record's role key", "bullets": [{"text": "one line", ${QUOTES_SHAPE}}]}],
 "projects": [{"projectKey": "the record's project key", "bullets": [{"text": "one line", ${QUOTES_SHAPE}}]}],
 "skills": [{"group": "e.g. Tools", "items": ["approved skill ids"]}]}
Highlights: 3 to 4 of the strongest cross-role results that earn a place right under Summary, each quoting the exact passages it rests on. Do not repeat a Highlights line under Experience or Projects — move a result into Highlights rather than saying it twice. Leave "highlights" empty if the prompt says Highlights are hidden.
Experience is most recent first; one entry per role (a promotion at the same employer is its own entry). Quote the passages for every claim in the summary, Highlights and every bullet, including who did the work and any uncertainty. A line no story tells has no place.
A career break in the record (a role with "break": true) is an entry of its own, with its roleKey, placed by its dates; its bullets come only from what their stories tell about that time, and it has none when they tell nothing.
Projects in the record (their own repositories) go under "projects", most recent first, one entry per project, with bullets from what their stories tell about that project (its own story, when it has one). Where their stories say so, a project's lead line says where it fits in their career: the problem from their work it answers, or the work it shows they can do next. A project with a roleKey was part of that role and shows inside it on the resume, so its bullets and the role's read together: never tell the same work in both. Leave "projects" empty when the record has none.
Skills come only from the record's approved skills, tools and certifications ("skills" in the record, each with an id, kind, name and group): the strongest 12 to 20 for this resume, by id, strongest and most relevant first, under plain group names (Skills, Tools, Certifications, or the record's own groups when they read better); their names are printed as the record has them.
Applicant tracking systems read it before people do: use the standard wording postings use (spelled-out terms alongside acronyms once) and no symbols, emoji or decorative characters.`;

const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
// The most skills the writer lists: its strongest, aiming for 12 to 20. They can add any other approved one (layout).
export const SKILL_CAP = 20;
// A skill's name as a key, so a resume and gathering (skills.ts) match names alike: case, spacing and punctuation other
// than + # . don't matter ("salesforce crm" and "Salesforce  CRM").
export const skillKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").replace(/\.$/, "").trim();

// A reply reduced to the resume shape. Each bullet keeps only the quotes found in their stories (`cite`, which checks a
// line's quotes against the stories as they read now: recordContext.citedIn); a bullet with none left is dropped, since
// a line nothing they told backs is never theirs.
// Roles come from the approved record: an entry's employer, title and dates are taken from its role, never from the
// reply; its title is the one resumes use (resumeTitle), so a role whose official title they never gave still shows.
// Every approved role has its entry, bullets or not, so a role told in a line still shows, and a fold always has the
// role it folds (arrange): whether and how a role shows is the person's choice on the resume, not the model's.
// A career break needs no employer or bullets, and every approved break is kept: whether it shows is the person's
// choice on the resume (its layout), not the model's. Projects likewise: name, link, dates and the role it's linked
// to from the approved project; a role with a linked project written is kept for it, bullets or not. Skills are only
// approved skills, tools and certifications (skills: item id to name), each once, printed with the record's name, and
// only the strongest SKILL_CAP (the reply lists them strongest first); one named instead of cited is matched by its
// name, and anything else is dropped.
export type ApprovedRole = { roleKey?: string; employer?: string; title?: string; alternateTitles?: string[]; start?: string | null; end?: string | null; location?: string | null; break?: boolean; reason?: string };
export type ApprovedProject = { projectKey: string; name: string; url?: string; start?: string | null; end?: string | null; roleKey?: string };
export type ApprovedEducation = { educationKey: string; school: string; degree?: string; field?: string; location?: string | null; start?: string | null; end?: string | null; honors?: string };
export function educationEntries(items: ApprovedEducation[]): EducationEntry[] {
  return items
    .filter((e) => e.school.trim())
    .map((e): EducationEntry => {
      const opt = (k: "degree" | "field" | "location" | "start" | "end" | "honors", v: string | null | undefined) => (v?.trim() ? { [k]: v.trim() } : {});
      return { educationKey: e.educationKey, school: e.school.trim(), ...opt("degree", e.degree), ...opt("field", e.field), ...opt("location", e.location), ...opt("start", e.start), ...opt("end", e.end), ...opt("honors", e.honors) };
    })
    .sort((a, b) => (b.end ?? b.start ?? "").localeCompare(a.end ?? a.start ?? ""));
}
export function cleanDoc(
  raw: unknown,
  cite: (quotes: unknown, at: BulletScope, text: string) => StorySource[],
  roles: ApprovedRole[],
  projects: ApprovedProject[] = [],
  approvedSkills = new Map<string, string>(),
  approvedEducation: ApprovedEducation[] = [],
): ResumeDoc | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const entry = (role: ApprovedRole, bullets: Entry["bullets"]): Entry | null => {
    const opt = (k: "location" | "start" | "end" | "reason", x: string | null | undefined) => (x ? { [k]: x } : {});
    if (role.break) return { employer: "", title: role.title || "Career break", roleKey: role.roleKey, ...opt("start", role.start), ...opt("end", role.end), break: true, ...opt("reason", role.reason), bullets };
    const title = resumeTitle(role)?.text;
    if (!role.employer || !title) return null;
    return { employer: role.employer, title, roleKey: role.roleKey, ...opt("location", role.location), ...opt("start", role.start), ...opt("end", role.end), bullets };
  };
  const bulletsOf = (x: Record<string, unknown>, at: BulletScope): Bullet[] =>
    (Array.isArray(x?.bullets) ? x.bullets : []).flatMap((b: Record<string, unknown>) => {
      const text = str(b?.text);
      const sources = cite(b?.quotes, at, text);
      return text && sources.length ? [{ text, factIds: [], sources }] : [];
    });
  const highlights = bulletsOf({ bullets: r.highlights }, { highlights: true });
  const shownProjects = (Array.isArray(r.projects) ? r.projects : []).flatMap((x: Record<string, unknown>, i: number, all: Record<string, unknown>[]): ProjectEntry[] => {
    const p = projects.find((q) => q.projectKey === str(x?.projectKey));
    if (!p || all.findIndex((y) => str(y?.projectKey) === p.projectKey) !== i) return [];
    const bullets = bulletsOf(x, { projectKey: p.projectKey });
    const opt = (k: "url" | "start" | "end" | "roleKey", v: string | null | undefined) => (v ? { [k]: v } : {});
    return bullets.length ? [{ projectKey: p.projectKey, name: p.name, ...opt("url", p.url), ...opt("start", p.start), ...opt("end", p.end), ...opt("roleKey", p.roleKey), bullets }] : [];
  });
  const linked = new Set(shownProjects.flatMap((p) => (p.roleKey ? [p.roleKey] : [])));
  const experience = (Array.isArray(r.experience) ? r.experience : [])
    .map((e: Record<string, unknown>) => {
      const role = roles.find((r) => r.roleKey && r.roleKey === str(e?.roleKey));
      return role ? entry(role, bulletsOf(e, { roleKey: role.roleKey })) : null;
    })
    .filter((e): e is Entry => !!e && (e.bullets.length > 0 || !!e.break || linked.has(e.roleKey ?? "")));
  const byName = new Map([...approvedSkills].map(([id, name]) => [skillKey(name), id]));
  const used = new Set<string>();
  const skills = (Array.isArray(r.skills) ? r.skills : [])
    .map((g: Record<string, unknown>) => {
      const keys = (Array.isArray(g?.items) ? g.items : []).flatMap((x: unknown) => {
        const id = approvedSkills.has(str(x)) ? str(x) : byName.get(skillKey(str(x)));
        if (!id || used.has(id) || used.size >= SKILL_CAP) return [];
        used.add(id);
        return [id];
      });
      return { group: str(g?.group), items: keys.map((k) => approvedSkills.get(k)!), keys };
    })
    .filter((g) => g.group && g.items.length);
  const summary = str(r.summary);
  if (!summary && !experience.length) return null;
  // Every approved role and break has its entry, placed by its dates.
  for (const b of roles.filter((x) => x.roleKey && !experience.some((e) => e.roleKey === x.roleKey))) {
    const e = entry(b, []);
    if (!e) continue;
    const at = experience.findIndex((x) => (x.start ?? "") < (b.start ?? ""));
    experience.splice(at < 0 ? experience.length : at, 0, e);
  }
  const education = educationEntries(approvedEducation);
  return {
    summary,
    ...(highlights.length ? { highlights } : {}),
    experience,
    ...(shownProjects.length ? { projects: shownProjects } : {}),
    ...(education.length ? { education } : {}),
    skills,
  };
}

// The person's name and contact line from their profile, at the top of every format.
export type Contact = { name: string; email?: string; phone?: string; location?: string; links: string[] };
export const contactLine = (c: Contact) => [c.location, c.email, c.phone, ...c.links].filter(Boolean).join("  ·  ");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dateLabel = (d?: string) => {
  const m = d?.match(/^(\d{4})-(\d{2})/);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : (d ?? "");
};
export const dates = (e: { start?: string; end?: string }) => [dateLabel(e.start), e.end ? dateLabel(e.end) : e.start ? "Present" : ""].filter(Boolean).join(" – ");
// A career break is one line: "Career break · dates", and their reason when they chose to show it.
export const breakLine = (e: Entry) => [e.title, dates(e), e.reason].filter(Boolean).join(" · ");
// A project's link as printed: without the scheme.
export const shortUrl = (url?: string) => url?.replace(/^https?:\/\//, "").replace(/\/$/, "") ?? "";
// A project inside its role reads "Project: Name · link", then its bullets.
export const projectLine = (p: ProjectEntry) => [`Project: ${p.name}`, shortUrl(p.url)].filter(Boolean).join(" · ");
const projectsOf = (doc: ResumeDoc) => doc.projects ?? [];
const highlightsOf = (doc: ResumeDoc) => doc.highlights ?? [];
const educationOf = (doc: ResumeDoc) => doc.education ?? [];
export const educationDegree = (e: Pick<EducationEntry, "degree" | "field" | "honors">) => {
  const main = e.degree && e.field ? `${e.degree} in ${e.field}` : (e.degree ?? e.field ?? "");
  return [main, e.honors].filter(Boolean).join(" · ");
};
export const educationDates = (e: { start?: string; end?: string }) =>
  e.start && e.end && e.start === e.end ? dateLabel(e.end) : dates(e);

export function toPlain(doc: ResumeDoc, contact?: Contact | null) {
  const out = [...(contact ? [contact.name, contactLine(contact), ""].filter((x, i) => x || i === 2) : []), "SUMMARY", doc.summary];
  if (highlightsOf(doc).length) out.push("", "HIGHLIGHTS", ...highlightsOf(doc).map((b) => `- ${b.text}`));
  out.push("", "EXPERIENCE");
  for (const e of doc.experience) {
    out.push("", ...(e.break ? [breakLine(e)] : [`${e.title}, ${e.employer}${e.location ? ` · ${e.location}` : ""}`, dates(e)]), ...e.bullets.map((b) => `- ${b.text}`));
    for (const p of e.projects ?? []) out.push(projectLine(p), ...p.bullets.map((b) => `- ${b.text}`));
  }
  if (projectsOf(doc).length) out.push("", "PROJECTS");
  for (const p of projectsOf(doc)) out.push("", [p.name, shortUrl(p.url)].filter(Boolean).join(" · "), dates(p), ...p.bullets.map((b) => `- ${b.text}`));
  if (educationOf(doc).length) out.push("", "EDUCATION");
  for (const ed of educationOf(doc)) {
    const deg = educationDegree(ed);
    const when = educationDates(ed);
    out.push("", [ed.school, ed.location].filter(Boolean).join(" · "), ...([deg, when].filter(Boolean).length ? [[deg, when].filter(Boolean).join(" · ")] : []));
  }
  if (doc.skills.length) out.push("", "SKILLS", ...doc.skills.map((g) => `${g.group}: ${g.items.join(", ")}`));
  return out.join("\n");
}

export function toMarkdown(doc: ResumeDoc, contact?: Contact | null) {
  const out = [...(contact ? [`# ${contact.name}`, "", ...(contactLine(contact) ? [contactLine(contact), ""] : [])] : []), "## Summary", "", doc.summary];
  if (highlightsOf(doc).length) out.push("", "## Highlights", "", ...highlightsOf(doc).map((b) => `- ${b.text}`));
  out.push("", "## Experience");
  for (const e of doc.experience) {
    if (e.break) out.push("", `### ${breakLine(e)}`, ...(e.bullets.length ? ["", ...e.bullets.map((b) => `- ${b.text}`)] : []));
    else out.push("", `### ${e.title}, ${e.employer}`, `*${[dates(e), e.location].filter(Boolean).join(" · ")}*`, "", ...e.bullets.map((b) => `- ${b.text}`));
    for (const p of e.projects ?? [])
      out.push("", [`**Project: ${p.name}**`, p.url ? `[${shortUrl(p.url)}](${p.url})` : ""].filter(Boolean).join(" · "), "", ...p.bullets.map((b) => `- ${b.text}`));
  }
  if (projectsOf(doc).length) out.push("", "## Projects");
  for (const p of projectsOf(doc)) out.push("", `### ${p.name}`, `*${[dates(p), p.url ? `[${shortUrl(p.url)}](${p.url})` : ""].filter(Boolean).join(" · ")}*`, "", ...p.bullets.map((b) => `- ${b.text}`));
  if (educationOf(doc).length) out.push("", "## Education");
  for (const ed of educationOf(doc)) {
    const deg = educationDegree(ed);
    const meta = [educationDates(ed), ed.location].filter(Boolean).join(" · ");
    out.push("", `### ${ed.school}`, ...(deg ? [deg] : []), ...(meta ? [`*${meta}*`] : []));
  }
  if (doc.skills.length) out.push("", "## Skills", "", ...doc.skills.map((g) => `- **${g.group}:** ${g.items.join(", ")}`));
  return out.join("\n");
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// HTML and RTF follow the PDF's layout and sizes (exportFiles.ts, docxFiles.ts): name 21pt bold, contact line muted,
// section names in capitals over a rule, employer 10.5pt bold, title bold with its dates at the right, 9.75pt text.
// Pasted into Google Docs or Word, HTML can't hold a right tab stop, so its dates follow the title there.
const INK = "#15171A";
const MUTED = "#5E6164";
const S = {
  body: `font-family:Arial,Helvetica,sans-serif;font-size:9.75pt;line-height:1.45;color:${INK}`,
  name: "margin:0 0 4.5pt;font-size:21pt;font-weight:700;line-height:1.2",
  contact: `margin:0;font-size:9pt;color:${MUTED}`,
  heading: "margin:16.5pt 0 7.5pt;padding-bottom:3pt;border-bottom:0.5pt solid #8C8E90;font-size:9pt;font-weight:700;letter-spacing:0.02em",
  employer: "margin:12pt 0 1.5pt;font-size:10.5pt;font-weight:700",
  title: "margin:0 0 4.5pt;font-weight:700",
  dates: "float:right;font-weight:400",
  p: "margin:0",
  ul: "margin:0 0 0 10.5pt;padding:0",
  li: "margin:0 0 2.25pt",
  link: `font-size:9pt;color:${MUTED}`,
};
export function toHtml(doc: ResumeDoc, contact?: Contact | null) {
  const titled = (title: string, when: string, style = S.title) => `<p style="${style}">${esc(title)}${when ? `<span style="${S.dates}">&ensp;${esc(when)}</span>` : ""}</p>`;
  const ul = (bullets: Bullet[]) => (bullets.length ? [`<ul style="${S.ul}">${bullets.map((b) => `<li style="${S.li}">${esc(b.text)}</li>`).join("")}</ul>`] : []);
  const heading = (t: string) => `<h2 style="${S.heading}">${esc(t.toUpperCase())}</h2>`;
  const out = [
    `<div style="${S.body}">`,
    ...(contact ? [`<h1 style="${S.name}">${esc(contact.name)}</h1>`, ...(contactLine(contact) ? [`<p style="${S.contact}">${esc(contactLine(contact))}</p>`] : [])] : []),
    ...(doc.summary ? [heading("Summary"), `<p style="${S.p}">${esc(doc.summary)}</p>`] : []),
    ...(highlightsOf(doc).length ? [heading("Highlights"), ...ul(highlightsOf(doc))] : []),
    heading("Experience"),
  ];
  let prev = "";
  doc.experience.forEach((e, i) => {
    const employer = !e.break && e.employer !== prev;
    if (employer) out.push(`<p style="${i === 0 ? S.employer.replace("12pt", "0") : S.employer}">${esc(e.employer)}</p>`);
    prev = e.break ? "" : e.employer;
    out.push(titled(e.break ? [e.title, e.reason].filter(Boolean).join(" · ") : e.title, dates(e), employer || i === 0 ? S.title : `margin:${e.break ? 12 : 7.5}pt 0 4.5pt;font-weight:700`), ...ul(e.bullets));
    for (const p of e.projects ?? [])
      out.push(`<p style="margin:4.5pt 0 2.25pt;font-weight:700">Project: ${esc(p.name)}${p.url ? ` · <a href="${esc(p.url)}" style="color:inherit">${esc(shortUrl(p.url))}</a>` : ""}</p>`, ...ul(p.bullets));
  });
  if (projectsOf(doc).length) out.push(heading("Projects"));
  projectsOf(doc).forEach((p, i) =>
    out.push(
      titled(p.name, dates(p), i > 0 ? `margin:12pt 0 ${p.url ? 0 : 4.5}pt;font-weight:700` : `margin:0 0 ${p.url ? 0 : 4.5}pt;font-weight:700`),
      ...(p.url ? [`<p style="margin:0 0 4.5pt"><a href="${esc(p.url)}" style="${S.link}">${esc(shortUrl(p.url))}</a></p>`] : []),
      ...ul(p.bullets),
    ),
  );
  if (educationOf(doc).length) out.push(heading("Education"));
  educationOf(doc).forEach((ed, i) => {
    const deg = educationDegree(ed);
    out.push(
      titled(ed.school, educationDates(ed), i > 0 ? `margin:9pt 0 ${deg ? 1.5 : 4.5}pt;font-weight:700` : `margin:0 0 ${deg ? 1.5 : 4.5}pt;font-weight:700`),
      ...(deg ? [`<p style="margin:0 0 4.5pt">${esc(deg)}${ed.location ? ` · <span style="${S.link}">${esc(ed.location)}</span>` : ""}</p>`] : ed.location ? [`<p style="${S.contact}">${esc(ed.location)}</p>`] : []),
    );
  });
  if (doc.skills.length) out.push(heading("Skills"), ...doc.skills.map((g) => `<p style="${S.li}"><b>${esc(g.group)}:</b> ${esc(g.items.join(", "))}</p>`));
  out.push("</div>");
  return out.join("\n");
}

// RTF: plain ASCII with \uN escapes for anything else. Arial; dates on a right tab stop at the margin (7in).
const rtfEsc = (t: string) =>
  t.replace(/[\\{}]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0) > 32767 ? c.charCodeAt(0) - 65536 : c.charCodeAt(0)}?`);
export function toRtf(doc: ResumeDoc, contact?: Contact | null) {
  // Sizes in half-points; spacing in twips (the PDF's px × 15).
  const p = (t: string, o: { b?: boolean; fs?: number; cf?: number; sb?: number; sa?: number } = {}) =>
    `{\\pard\\sb${o.sb ?? 0}\\sa${o.sa ?? 0}${o.cf ? `\\cf${o.cf}` : ""}\\fs${o.fs ?? 20}${o.b ? "\\b" : ""} ${rtfEsc(t)}\\par}`;
  const titled = (t: string, when: string, sb: number, sa = 90) => `{\\pard\\sb${sb}\\sa${sa}\\tqr\\tx10080\\fs20{\\b ${rtfEsc(t)}}\\tab ${rtfEsc(when)}\\par}`;
  const bullet = (t: string) => `{\\pard\\fi-210\\li210\\sa45\\fs20 \\u8226?\\tab ${rtfEsc(t)}\\par}`;
  const heading = (t: string) => `{\\pard\\sb330\\sa150\\brdrb\\brdrs\\brdrw10\\brsp60\\brdrcf2\\fs18\\b ${rtfEsc(t.toUpperCase())}\\par}`;
  const out = ["{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red94\\green97\\blue100;\\red140\\green142\\blue144;}\\paperw12240\\paperh15840\\margl1080\\margr1080\\margt1080\\margb1080\\f0\\fs20"];
  if (contact) out.push(p(contact.name, { b: true, fs: 42, sa: 90 }), ...(contactLine(contact) ? [p(contactLine(contact), { fs: 18, cf: 1 })] : []));
  if (doc.summary) out.push(heading("Summary"), p(doc.summary));
  if (highlightsOf(doc).length) out.push(heading("Highlights"), ...highlightsOf(doc).map((b) => bullet(b.text)));
  out.push(heading("Experience"));
  let prev = "";
  doc.experience.forEach((e, i) => {
    const employer = !e.break && e.employer !== prev;
    if (employer) out.push(p(e.employer, { b: true, fs: 21, sb: i > 0 ? 240 : 0, sa: 30 }));
    prev = e.break ? "" : e.employer;
    out.push(titled(e.break ? [e.title, e.reason].filter(Boolean).join(" · ") : e.title, dates(e), employer || i === 0 ? 0 : e.break ? 240 : 150), ...e.bullets.map((b) => bullet(b.text)));
    for (const x of e.projects ?? []) out.push(p(projectLine(x), { b: true, sb: 90, sa: 45 }), ...x.bullets.map((b) => bullet(b.text)));
  });
  if (projectsOf(doc).length) out.push(heading("Projects"));
  projectsOf(doc).forEach((x, i) => {
    out.push(titled(x.name, dates(x), i > 0 ? 240 : 0, x.url ? 0 : 90));
    if (x.url) out.push(p(shortUrl(x.url), { fs: 18, cf: 1, sa: 90 }));
    out.push(...x.bullets.map((b) => bullet(b.text)));
  });
  if (educationOf(doc).length) out.push(heading("Education"));
  educationOf(doc).forEach((ed, i) => {
    const deg = educationDegree(ed);
    out.push(titled(ed.school, educationDates(ed), i > 0 ? 180 : 0, deg || ed.location ? 30 : 90));
    const sub = [deg, ed.location].filter(Boolean).join(" · ");
    if (sub) out.push(p(sub, { sa: 90 }));
  });
  if (doc.skills.length) out.push(heading("Skills"), ...doc.skills.map((g) => `{\\pard\\sa45\\fs20{\\b ${rtfEsc(`${g.group}:`)}} ${rtfEsc(g.items.join(", "))}\\par}`));
  out.push("}");
  return out.join("\n");
}
