import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { StorySource } from "./resumeDoc";
import { type ItemKind, type ItemOf, isSkill, itemsOf, type SkillItem, skillsOf } from "./itemShapes";
import type { QueryCtx } from "./_generated/server";
import { strictObject, string } from "./replyJson";

// What every AI step that reads across the record gets, split the same way everywhere: their stories, read whole
// (readableStories), are the evidence, their own true account, and what's written from them quotes their exact words
// (citedIn); the approved record (roles, projects, skills, insights) gives names, dates and structure; the goals
// narrative only ever arrives as approved directions. Facts, while switched on (factsSwitch), are part of the record.

// Whether an item still counts as far as its sources go. Every reader of the approved record asks this, so a rejected
// narrative or project stops what came from it counting everywhere at once. An item rests on the narratives it cites
// and, for a project's facts and notes, on that project while it's approved; it counts while any of those does, and
// always when it cites none (added by hand). An insight rests on the facts it cites, or, citing none (one read from
// the stories), on the stories it quotes. A skill, tool or certification rests on where the record shows it: an
// approved role, project or fact that counts, or a story it was found in. A project is itself a source: its own status
// decides.
export async function sourceCheck(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<(i: Doc<"items">) => boolean> {
  const projects = new Set((await itemsOf(ctx, workspaceId, "project", "approved")).map((p) => p.projectKey));
  // A story stops counting when they reject it, and a project's story while its project isn't approved. Both read
  // through an index, so a check doesn't load every story's words.
  const rejected = new Set(
    [
      ...(await ctx.db.query("narratives").withIndex("by_rejected", (q) => q.eq("workspaceId", workspaceId).gt("rejectedAt", undefined)).collect()),
      ...(await ctx.db.query("narratives").withIndex("by_project", (q) => q.eq("workspaceId", workspaceId).gt("projectKey", undefined)).collect()).filter((n) => !projects.has(n.projectKey!)),
    ].map((n) => String(n._id)),
  );
  const roles = new Map((await itemsOf(ctx, workspaceId, "role", "approved")).map((r) => [r.roleKey, r]));
  const facts = new Map(
    (await ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", workspaceId).eq("kind", "fact")).collect()).map((f) => [String(f._id), f]),
  );
  const rests = (i: Doc<"items">) => {
    const each = [...i.sources.map((s) => !rejected.has(String(s.narrativeId))), ...(i.projectKey ? [projects.has(i.projectKey)] : [])];
    return each.length === 0 || each.some(Boolean);
  };
  return (i) => {
    if (i.kind === "project") return true;
    if (isSkill(i)) {
      const { roles: r, projects: p, facts: f } = i.data.from;
      const each = [
        ...r.map((k) => !!roles.get(k) && rests(roles.get(k)!)),
        ...p.map((k) => projects.has(k)),
        ...f.map((id) => facts.get(id)?.status === "approved" && rests(facts.get(id)!)),
        ...i.sources.map((s) => !rejected.has(String(s.narrativeId))),
      ];
      return each.length === 0 || each.some(Boolean);
    }
    if (i.kind !== "insight" || !i.data.factIds.length) return rests(i);
    const cited = i.data.factIds.flatMap((id) => facts.get(id) ?? []);
    return cited.length === 0 || cited.some(rests);
  };
}

// Approved items of one kind that count (sourceCheck). Pass a check already made to read several kinds at once.
export async function counted<K extends ItemKind>(ctx: QueryCtx, workspaceId: Id<"workspaces">, kind: K, check?: (i: Doc<"items">) => boolean): Promise<ItemOf<K>[]> {
  const stands = check ?? (await sourceCheck(ctx, workspaceId));
  return (await itemsOf(ctx, workspaceId, kind, "approved")).filter(stands);
}

// The approved items that count, whole: what approvedRecord is made from, and what a resume's basis marks.
export type CountedRecord = {
  roles: ItemOf<"role">[];
  projects: ItemOf<"project">[];
  education: ItemOf<"education">[];
  facts: ItemOf<"fact">[];
  context: ItemOf<"context">[];
  insights: ItemOf<"insight">[];
  directions: ItemOf<"direction">[];
  skills: SkillItem[];
};
export async function countedRecord(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<CountedRecord> {
  const stands = await sourceCheck(ctx, workspaceId);
  return {
    roles: await counted(ctx, workspaceId, "role", stands),
    projects: await counted(ctx, workspaceId, "project", stands),
    education: await counted(ctx, workspaceId, "education", stands),
    facts: await counted(ctx, workspaceId, "fact", stands),
    context: await counted(ctx, workspaceId, "context", stands),
    insights: await counted(ctx, workspaceId, "insight", stands),
    directions: await counted(ctx, workspaceId, "direction", stands),
    skills: (await skillsOf(ctx, workspaceId, "approved")).filter(stands),
  };
}

// The approved record as AI steps read it.
export function recordOf(items: CountedRecord) {
  const roles = items.roles.map((r) => ({
    roleKey: r.roleKey,
    employer: r.data.employer,
    title: r.data.title,
    alternateTitles: r.data.alternateTitles,
    start: r.data.start,
    end: r.data.end,
    location: r.data.location,
    skills: r.data.skills,
    tools: r.data.tools,
    // A career break the person added: its own reason, in their words.
    break: r.data.break,
    reason: r.data.reason,
  }));
  // Projects (their repositories) they approved, each with the role it's linked to; a project's facts count only while
  // the project itself is approved (sourceCheck).
  const projects = items.projects.map((p) => ({
    projectKey: p.projectKey!,
    name: p.data.name,
    url: p.data.url,
    summary: p.data.summary,
    stack: p.data.stack,
    start: p.data.start,
    end: p.data.end,
    commits: p.data.commits,
    roleKey: p.roleKey,
  }));
  const education = items.education.map((e) => ({
    educationKey: String(e._id),
    school: e.data.school,
    degree: e.data.degree,
    field: e.data.field,
    location: e.data.location,
    start: e.data.start,
    end: e.data.end,
    honors: e.data.honors,
  }));
  const facts = items.facts.map((f) => ({ id: f._id, roleKey: f.roleKey, projectKey: f.projectKey, text: f.data.text }));
  const context = items.context.map((c) => ({ roleKey: c.roleKey, projectKey: c.projectKey, text: c.data.text }));
  const insights = items.insights.map((i) => ({ id: i._id, text: i.data.text }));
  const directions = items.directions.map((d) => ({ name: d.data.name, includes: d.data.includes, summary: d.data.summary }));
  // Skills, tools and certifications they approved: the only ones a resume lists.
  const skills = items.skills.map((k) => ({ id: k._id, kind: k.kind, name: k.data.name, group: k.data.group }));
  return { roles, projects, education, facts, context, insights, directions, skills };
}

export async function approvedRecord(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return recordOf(await countedRecord(ctx, workspaceId));
}

// Their narratives that can be read as evidence: never the goals narrative, one they rejected, a note folded into a
// job's story (its words are in that story now) or an empty one, and a project's story (written from its repository)
// only while that project is approved. Everything that reads their stories, inside CareerBot or out (the chat
// connector), goes through this.
export async function readableStories(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const projects = new Set((await itemsOf(ctx, workspaceId, "project", "approved")).map((p) => p.projectKey));
  return (await ctx.db.query("narratives").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect()).filter(
    (n) => n.kind !== "goals" && n.rejectedAt === undefined && n.foldedInto === undefined && n.body.trim() && (n.projectKey === undefined || projects.has(n.projectKey)),
  );
}
// A story as an AI step reads it: with its id and version, so a line written from it can cite it (citedIn).
type Place = { roleKey?: string; projectKey?: string };
export type ToldStory = Place & { id: Id<"narratives">; version: number; title: string; kind: Doc<"narratives">["kind"]; body: string };
const told = (n: Doc<"narratives">): ToldStory => ({
  id: n._id, version: n.version, title: n.title, kind: n.kind, body: n.body,
  ...(n.roleKey ? { roleKey: n.roleKey } : {}), ...(n.projectKey ? { projectKey: n.projectKey } : {}),
});

// Their stories as evidence, except the goals narrative and any that doesn't count (readableStories).
export async function backgroundNarratives(ctx: QueryCtx, workspaceId: Id<"workspaces">, except?: Id<"narratives">) {
  return (await readableStories(ctx, workspaceId)).filter((n) => n._id !== except).map(told);
}

// Their goals narrative in their own words, as it reads now (null when there's none, or it's empty or rejected): what
// they want next. It frames what's written and ranked; it's never evidence of their work, so nothing quotes it.
export async function goalsInWords(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const g = await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", "goals")).first();
  return g && g.rejectedAt === undefined && g.body.trim() ? g.body : null;
}

// The narratives some facts were read from, as background: for a step that writes from a few facts, not the record.
export async function storiesBehind(ctx: QueryCtx, workspaceId: Id<"workspaces">, facts: (Pick<Doc<"items">, "sources"> | null)[]) {
  const from = new Set(facts.flatMap((f) => (f?.sources ?? []).map((s) => String(s.narrativeId))));
  return from.size ? (await readableStories(ctx, workspaceId)).filter((n) => from.has(String(n._id))).map(told) : [];
}

export { itemsOf };

// For comparing quotes with text: case, spacing, quote marks and punctuation don't matter.
export const squash = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9$%]+/g, " ").trim();
export const quotedIn = (body: string, quotes?: unknown[]) => {
  const b = squash(body);
  return (quotes ?? []).some((q) => typeof q === "string" && squash(q).length > 0 && b.includes(squash(q)));
};

// Text compared the way a quote is checked: case and runs of spacing don't matter, and curly quotes and dashes count as
// their plain kind. Signs, digits, punctuation and every letter stay, so "-30%" never matches "30%". Each character
// remembers where it was in the original, so a match maps back to the exact words.
function comparable(t: string) {
  let text = "";
  const at: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    const plain = /\s/.test(c) ? " " : /[‘’‛′]/.test(c) ? "'" : /[“”„″]/.test(c) ? '"' : /[‐‑‒–—−]/.test(c) ? "-" : c.toLowerCase();
    if (plain === " " && (text === "" || text.endsWith(" "))) continue;
    for (const p of plain) {
      text += p;
      at.push(i);
    }
  }
  return { text, at };
}

// The exact passage of a story a quote points at, as the story writes it, or null when the story doesn't say it. The
// match starts and ends on whole words and whole numbers, so "ate" isn't found in "rate", and "30%" isn't found in
// "-30%" or "$1.30%".
export function passageIn(body: string, quote: string): string | null {
  const q = comparable(quote).text.trim();
  if (!q) return null;
  const b = comparable(body);
  // Scripts written without spaces between words (Chinese, Japanese, Thai) have no word edges to keep.
  const word = /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])[\p{L}\p{N}]/u;
  const digit = /\p{N}/u;
  const first = q[0];
  const last = q[q.length - 1];
  for (let from = b.text.indexOf(q); from >= 0; from = b.text.indexOf(q, from + 1)) {
    const end = from + q.length;
    const [before, before2, after, after2] = [b.text[from - 1] ?? "", b.text[from - 2] ?? "", b.text[end] ?? "", b.text[end + 1] ?? ""];
    const cutStart = word.test(first) && (word.test(before) || (digit.test(first) && (/[-+\p{Sc}]/u.test(before) || (/[.,٫٬]/.test(before) && digit.test(before2)) || (before === " " && /[-+\p{Sc}]/u.test(before2)))));
    const cutEnd = word.test(last) && (word.test(after) || (digit.test(last) && (/[%٪％]/.test(after) || (after === " " && /[%٪％]/.test(after2)) || (/[.,٫٬]/.test(after) && digit.test(after2)))));
    if (cutStart || cutEnd) continue;
    return body.slice(b.at[from], b.at[end - 1] + 1);
  }
  return null;
}

// The passages a line says it rests on, as the model gave them ([{story: id, quote}]), kept only where the words are
// really in that story as it reads now, stored as the story writes them (never the model's wording), grouped per
// story and stamped with its current version. What can't be found is dropped, so nothing cites words they never wrote.
export function citedIn(stories: Pick<ToldStory, "id" | "version" | "body">[], raw: unknown, requireAll = false): StorySource[] {
  const byId = new Map(stories.map((s) => [String(s.id), s]));
  const out = new Map<string, StorySource>();
  for (const c of Array.isArray(raw) ? raw : []) {
    const { story, quote } = (c ?? {}) as { story?: unknown; quote?: unknown };
    const s = typeof story === "string" ? byId.get(story) : undefined;
    const passage = s && typeof quote === "string" ? passageIn(s.body, quote) : null;
    if (!s || !passage || !/[\p{L}\p{N}]/u.test(passage)) {
      if (requireAll) return [];
      continue;
    }
    const at = out.get(String(s.id)) ?? { narrativeId: s.id, version: s.version, quotes: [] };
    if (!at.quotes.includes(passage)) at.quotes.push(passage);
    out.set(String(s.id), at);
  }
  return [...out.values()];
}

// Explicit links constrain where work can appear. An unlinked career story can cover many jobs.
function belongs(s: Place, at: Place) {
  if (!at.roleKey && !at.projectKey) return true;
  if (s.projectKey) return s.projectKey === at.projectKey;
  return !s.roleKey || s.roleKey === at.roleKey;
}

// A literal figure, including sign, currency, decimal, percentage and scale suffix (K/M/B/T/x).
// Do not treat identifiers such as B2B or hyphenated ranges/codes (2021-2024, SOC-2) as signed figures.
const figures = (text: string) =>
  text
    .replace(/−/g, "-")
    .match(/(?:(?<![A-Za-z\p{N}])[-+]|(?<![\p{L}\p{N}]))\p{Sc}?\p{N}+(?:[.,٫٬]\p{N}+)*(?:[%٪％]|[kKmMbBtTxX](?!\p{L}))?/gu)
    ?.map((n) => n.toLowerCase());

export function workPassages(stories: ToldStory[], quotes: unknown, at: Place = {}, text?: string) {
  const sources = citedIn(at.roleKey || at.projectKey ? stories.filter((s) => belongs(s, at)) : stories, quotes, true);
  const numbers = text && figures(text);
  if (numbers && sources.length) {
    const cited = new Set(sources.flatMap((s) => s.quotes.flatMap((q) => figures(q) ?? [])));
    if (numbers.some((n) => !cited.has(n))) return [];
  }
  return sources;
}

// Work requires a complete set of quotations. Only explicitly non-work prose may omit them.
// This checks the references, not whether the wording follows from the passages.
export function claimSources(stories: ToldStory[], quotes: unknown, claim: { text?: string; framing?: boolean; at?: Place } = {}) {
  if (claim.framing && Array.isArray(quotes) && !quotes.length) return [];
  // Resume copy is about the applicant. An application message can also contain
  // meeting times, dates, job requirements or a request for a 15-minute call.
  const sources = workPassages(stories, quotes, claim.at, claim.text);
  if (!sources.length) throw new ConvexError("A claim is missing a matching passage from your stories. Try again or edit it yourself.");
  return sources;
}

// Stored references never acquire a later version just because the same words are still there.
export function evidenceOf(stories: ToldStory[]) {
  const byId = new Map(stories.map((s) => [s.id, s]));
  return (source: StorySource, at: Place = {}) => {
    const s = byId.get(source.narrativeId);
    return !!s && s.version === source.version && belongs(s, at) && !!source.quotes.length &&
      source.quotes.every((q) => !!q.trim() && passageIn(s.body, q) === q);
  };
}

export async function requireCurrent(ctx: QueryCtx, workspaceId: Id<"workspaces">, sources: StorySource[], at: Place = {}) {
  const current = evidenceOf(await backgroundNarratives(ctx, workspaceId));
  if (!sources.length || !sources.every((s) => current(s, at))) throw new ConvexError("Its story changed or a passage is missing. Ask again from your current stories.");
}
// What a fact-only action says while facts are off (factsSwitch.factsOn), so a stale screen or an old link gets a
// plain answer.
export const FACTS_OFF = "Facts are switched off: your stories are your record. Change the story itself instead.";

// While facts are off, the steps that read across the record take the stories as evidence and cite them, the way the
// writers do: the prompt line, and the reply field it asks for (checked with citedIn).
export const CITE_STORIES = `Their stories (each with its "id") are their own account of their work, in their own words: take them as true; they are the evidence, together with the approved roles and projects. For each claim, give "quotes": the words of their stories it rests on, as [{"story": the story's id, "quote": a phrase or sentence copied exactly from that story}]. Copy the words exactly; don't paraphrase or join passages.`;
export const STORY_QUOTES = { type: "array", items: strictObject({ story: string, quote: string }) };

// Two lists of story sources as one: the same story at the same version keeps each passage once.
export function withSources(a: StorySource[], b: StorySource[]): StorySource[] {
  const out = new Map<string, StorySource>();
  for (const s of [...a, ...b]) {
    const key = `${s.narrativeId}:${s.version}`;
    const at = out.get(key);
    out.set(key, at ? { ...at, quotes: [...new Set([...at.quotes, ...s.quotes])] } : { ...s, quotes: [...s.quotes] });
  }
  return [...out.values()];
}
