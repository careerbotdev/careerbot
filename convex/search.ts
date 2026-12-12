import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { itemsOf, type ItemKind, type ItemOf, type ItemStatus } from "./itemShapes";
import { factsOn } from "./factsSwitch";
import { postingName } from "./resume";
import { requireWorkspace } from "./workspaces";

// Search (⌘K): everything in the workspace by its words, from anywhere, each with where it opens. Companies by name and
// roles by title (their search indexes), facts and insights by their words and the named record and goals by their
// names (the items' search indexes); the smaller lists (pursuits, people, record roles, limits, stories, tailored
// resumes) are read whole and matched here. Every typed word must appear (the last may be the start of one): the search
// indexes find what has any of them, so their results are matched the same way. Rejected
// record entries are found too, marked; what's been replaced or merged away isn't. Free: no AI, Apollo or web call.

export const MIN_QUERY = 2;
const EACH = 5;
// What's read whole is capped so a large workspace can't make one keystroke slow.
const SCAN = 500;

export type HitKind =
  | "company"
  | "role"
  | "pursuit"
  | "person"
  | "recordRole"
  | "fact"
  | "project"
  | "education"
  | "skill"
  | "tool"
  | "certification"
  | "insight"
  | "story"
  | "direction"
  | "limit"
  | "resume";
export type Hit = {
  kind: HitKind;
  id: string;
  label: string;
  detail?: string;
  href: string;
  score?: { value: number; level: "strong" | "some" | "weak" | "none" };
};

const SHOWN: ItemStatus[] = ["approved", "proposed", "rejected"];
const marked = (status: ItemStatus) => (status === "proposed" ? "Proposed" : status === "rejected" ? "Rejected" : undefined);
const joined = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ") || undefined;
const short = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const q = (href: string, params: Record<string, string>) => `${href}?${new URLSearchParams(params)}`;

// Every typed word is in the text (the last may be the start of a word), ignoring case.
export function matches(words: string[], ...texts: (string | null | undefined)[]) {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

async function companies(ctx: QueryCtx, workspaceId: Id<"workspaces">, text: string, words: string[]): Promise<Hit[]> {
  const rows = (
    await ctx.db
      .query("companies")
      .withSearchIndex("search_name", (s) => s.search("name", text).eq("workspaceId", workspaceId))
      .take(EACH * 3)
  )
    .filter((c) => matches(words, c.name))
    .slice(0, EACH);
  return rows.map((c) => ({
    kind: "company",
    id: c._id,
    label: c.name,
    detail: joined(
      c.domain,
      c.archived
        ? "Archived"
        : c.rating?.value === "no"
          ? "Not for me"
          : c.screened && !c.screened.employer
            ? "Not a place to work"
            : c.rating?.value === "excited"
              ? "Target"
              : c.rating?.value === "maybe" && "Maybe",
    ),
    href: q("/companies", { company: c._id }),
  }));
}

async function roles(ctx: QueryCtx, workspaceId: Id<"workspaces">, text: string, words: string[]): Promise<Hit[]> {
  const rows = await ctx.db
    .query("postings")
    .withSearchIndex("search_title", (s) => s.search("title", text).eq("workspaceId", workspaceId))
    .take(EACH * 4);
  // Every word in its title or its company's name ("ops harbor"); open roles first, a closed one still found, marked.
  const names = new Map<string, string>();
  for (const p of rows) if (!names.has(p.companyId)) names.set(p.companyId, (await ctx.db.get(p.companyId))?.name ?? "");
  const found = rows.filter((p) => matches(words, p.title, names.get(p.companyId)));
  const sorted = [...found.filter((p) => p.closedAt === undefined), ...found.filter((p) => p.closedAt !== undefined)].slice(0, EACH);
  return Promise.all(
    sorted.map(async (p): Promise<Hit> => {
      // Its standing across every direction (the all-directions row), when it's been ranked.
      const rank = (await ctx.db.query("roleRanks").withIndex("by_posting", (r) => r.eq("postingId", p._id)).collect()).find((r) => !r.directionId);
      return {
        kind: "role",
        id: p._id,
        label: p.title,
        detail: joined(names.get(p.companyId), p.closedAt !== undefined && "Closed"),
        href: q("/pursuits", { role: p._id }),
        ...(rank?.score !== undefined && rank.level ? { score: { value: rank.score, level: rank.level } } : {}),
      };
    }),
  );
}

async function pursuitsAndPeople(ctx: QueryCtx, workspaceId: Id<"workspaces">, words: string[]) {
  const pursuits = await ctx.db
    .query("pursuits")
    .withIndex("by_workspace", (r) => r.eq("workspaceId", workspaceId))
    .order("desc")
    .take(SCAN);
  const hrefOf = (p: Doc<"pursuits">) => (p.postingId ? q("/pursuits", { role: p.postingId }) : q("/pursuits", { pursuit: p._id }));
  const found: Hit[] = pursuits
    .filter((p) => matches(words, p.title, p.company))
    .slice(0, EACH)
    .map((p) => ({ kind: "pursuit", id: p._id, label: p.title, detail: p.company, href: hrefOf(p) }));
  const byId = new Map(pursuits.map((p) => [String(p._id), p]));
  const contacts = await ctx.db
    .query("contacts")
    .withIndex("by_apollo", (r) => r.eq("workspaceId", workspaceId))
    .take(SCAN * 4);
  const people: Hit[] = [];
  for (const c of contacts) {
    if (people.length === EACH) break;
    const p = byId.get(String(c.pursuitId)) ?? (await ctx.db.get(c.pursuitId));
    if (!p || p.workspaceId !== workspaceId || !matches(words, c.name, c.title, p.company)) continue;
    people.push({ kind: "person", id: c._id, label: c.name, detail: joined(c.title, p.company), href: hrefOf(p) });
  }
  return { pursuits: found, people };
}

async function kindsOf<K extends ItemKind>(ctx: QueryCtx, workspaceId: Id<"workspaces">, kind: K) {
  return (await Promise.all(SHOWN.map((s) => itemsOf(ctx, workspaceId, kind, s)))).flat();
}

const NAMED = { project: "/record/projects", skill: "/record/skills", tool: "/record/tools", certification: "/record/certifications", direction: "/goals/directions" } as const;
const NAMED_PARAM = { project: "project", skill: "item", tool: "item", certification: "item", direction: "direction" } as const;

async function record(ctx: QueryCtx, workspaceId: Id<"workspaces">, text: string, words: string[]) {
  const roleRows = await kindsOf(ctx, workspaceId, "role");
  const byKey = new Map(roleRows.flatMap((r) => (r.data.key ? [[r.data.key, r] as const] : [])));
  const roleHref = (r: ItemOf<"role">, fact?: string) =>
    r.data.break ? q("/record/breaks", { break: r.data.key ?? r._id, ...(fact ? { fact } : {}) }) : q("/record/roles", { role: r.data.key ?? r._id, ...(fact ? { fact } : {}) });
  const recordRoles: Hit[] = roleRows
    .filter((r) => matches(words, r.data.title, r.data.employer, ...(r.data.alternateTitles ?? []), r.data.marketTitle))
    .slice(0, EACH)
    .map((r) => ({
      kind: "recordRole",
      id: r._id,
      label: r.data.break ? (r.data.title ?? "Career break") : (r.data.title ?? r.data.employer ?? "Role"),
      detail: joined(r.data.break ? "Career break" : r.data.employer, marked(r.status)),
      href: roleHref(r),
    }));

  const byText = async (kind: "fact" | "insight") =>
    (
      await ctx.db
        .query("items")
        .withSearchIndex("search_text", (s) => s.search("data.text", text).eq("workspaceId", workspaceId).eq("kind", kind))
        .take(EACH * 4)
    ).filter((i) => SHOWN.includes(i.status) && "text" in i.data && matches(words, i.data.text));
  // No fact hits while facts are switched off (recordContext.factsOn).
  const facts: Hit[] = (factsOn() ? await byText("fact") : []).slice(0, EACH).flatMap((f): Hit[] => {
    if (f.kind !== "fact") return [];
    const role = f.roleKey ? byKey.get(f.roleKey) : undefined;
    const href = role ? roleHref(role, f._id) : f.projectKey ? q("/record/projects", { fact: f._id }) : f.roleKey ? q("/record/roles", { role: f.roleKey, fact: f._id }) : null;
    return href ? [{ kind: "fact", id: f._id, label: short(f.data.text), detail: joined(role?.data.employer, marked(f.status)), href }] : [];
  });
  const insights: Hit[] = (await byText("insight")).slice(0, EACH).flatMap((i): Hit[] =>
    i.kind === "insight" ? [{ kind: "insight", id: i._id, label: short(i.data.text), detail: marked(i.status), href: q("/record/insights", { insight: i._id }) }] : [],
  );

  const named = async (kind: keyof typeof NAMED): Promise<Hit[]> =>
    (
      await ctx.db
        .query("items")
        .withSearchIndex("search_name", (s) => s.search("data.name", text).eq("workspaceId", workspaceId).eq("kind", kind))
        .take(EACH * 4)
    )
      .filter((i) => SHOWN.includes(i.status) && "name" in i.data && matches(words, i.data.name))
      .slice(0, EACH)
      .map((i) => ({
        kind,
        id: i._id,
        label: "name" in i.data ? i.data.name : "",
        detail: marked(i.status),
        href: q(NAMED[kind], { [NAMED_PARAM[kind]]: i._id }),
      }));
  const [projects, skills, tools, certifications, directions] = await Promise.all((["project", "skill", "tool", "certification", "direction"] as const).map(named));

  const education: Hit[] = (await kindsOf(ctx, workspaceId, "education"))
    .filter((e) => matches(words, e.data.school, e.data.degree, e.data.field, e.data.location, e.data.honors))
    .slice(0, EACH)
    .map((e) => ({
      kind: "education",
      id: e._id,
      label: e.data.school,
      detail: joined([e.data.degree, e.data.field].filter(Boolean).join(" in "), marked(e.status)),
      href: q("/record/education", { education: e._id }),
    }));

  const limits: Hit[] = (await kindsOf(ctx, workspaceId, "limit"))
    .filter((l) => matches(words, l.data.label, l.data.value))
    .slice(0, EACH)
    .map((l) => ({ kind: "limit", id: l._id, label: l.data.label, detail: joined(l.data.value, marked(l.status)), href: q("/goals/limits", { limit: l._id }) }));

  const stories: Hit[] = (await ctx.db.query("narratives").withIndex("by_workspace", (r) => r.eq("workspaceId", workspaceId)).order("desc").take(SCAN))
    .filter((n) => matches(words, n.title, n.body))
    .slice(0, EACH)
    .map((n) => ({ kind: "story", id: n._id, label: n.title, detail: n.rejectedAt ? "Rejected" : undefined, href: q("/record/story", { story: n._id }) }));

  return { recordRoles, facts, projects, education, skills, tools, certifications, insights, stories, directions, limits };
}

// The base resume, each approved direction's, and each tailored one (its newest version per posting).
async function resumes(ctx: QueryCtx, workspaceId: Id<"workspaces">, words: string[]): Promise<Hit[]> {
  const out: Hit[] = [];
  if (matches(words, "Base resume")) out.push({ kind: "resume", id: "base", label: "Base resume", href: q("/resumes", { resume: "base" }) });
  for (const d of await itemsOf(ctx, workspaceId, "direction", "approved"))
    if (matches(words, `${d.data.name} resume`)) out.push({ kind: "resume", id: d._id, label: `${d.data.name} resume`, href: q("/resumes", { resume: d._id }) });
  const rows = (await ctx.db.query("resumes").withIndex("by_workspace", (r) => r.eq("workspaceId", workspaceId)).order("desc").take(SCAN)).filter((r) => r.posting !== undefined);
  const seen = new Set<string>();
  for (const r of rows) {
    if (out.length >= EACH) break;
    const key = r.postingId ?? r._id;
    if (seen.has(key)) continue;
    seen.add(key);
    const { title, company } = await postingName(ctx, workspaceId, r);
    if (matches(words, title, company, "resume", "tailored")) out.push({ kind: "resume", id: r._id, label: title, detail: joined(company, "Tailored resume"), href: q("/resumes", { resume: r._id }) });
  }
  return out.slice(0, EACH);
}

// Everything matching what's typed, by kind (each up to five, best first), in the order ⌘K lists them. Fewer than two
// characters: nothing.
export const everything = query({
  args: { q: v.string() },
  handler: async (ctx, args) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const text = args.q.trim().replace(/\s+/g, " ").slice(0, 100);
    if (text.length < MIN_QUERY) return [];
    const words = text.toLowerCase().split(" ");
    const [c, r, pp, rec, res] = await Promise.all([
      companies(ctx, workspaceId, text, words),
      roles(ctx, workspaceId, text, words),
      pursuitsAndPeople(ctx, workspaceId, words),
      record(ctx, workspaceId, text, words),
      resumes(ctx, workspaceId, words),
    ]);
    const hits: Hit[] = [
      ...c,
      ...r,
      ...pp.pursuits,
      ...pp.people,
      ...rec.directions,
      ...res,
      ...rec.recordRoles,
      ...rec.facts,
      ...rec.projects,
      ...rec.education,
      ...rec.skills,
      ...rec.tools,
      ...rec.certifications,
      ...rec.insights,
      ...rec.stories,
      ...rec.limits,
    ];
    return hits;
  },
});
