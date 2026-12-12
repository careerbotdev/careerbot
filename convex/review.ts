import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { companiesToRate } from "./companySets";
import { duplicatePairs, sameWorkSuggestions } from "./factPairs";
import { industryGoals, shownIndustries } from "./goalIndustries";
import { type ItemKind, type ItemOf, itemsOf, type SkillItem, skillsOf } from "./itemShapes";
import { DEFAULT_LENS } from "./lens";
import { updatesOf } from "./resume";
import { educationDates, educationDegree, resumeTitle } from "./resumeDoc";
import { REVIEW_KINDS, type ReviewKind } from "./reviewKinds";
import { getInWorkspace, requireWorkspace } from "./workspaces";
import { factsOn } from "./factsSwitch";

// Review: everything waiting on a decision, in one place, grouped by what it is. Decisions go through each kind's own
// mutations; this module only gathers what waits. Groups that unlock work come first (reviewKinds.ts).

const LABELS: Record<ReviewKind, string> = {
  directions: "Directions",
  limits: "Limits",
  criteria: "Direction criteria",
  positioning: "Positioning",
  companies: "Companies to rate",
  facts: "Facts",
  rewrites: "Rewrites",
  questions: "Questions",
  insights: "Insights",
  skills: "Skills",
  sameWork: "Same work",
  resume: "Resume updates",
};
const UNLOCKS: ReviewKind[] = ["directions", "limits", "criteria", "positioning"];
// With facts off (factsSwitch) the "facts" group holds what was read from their stories: roles and projects.
const labelOf = (kind: ReviewKind) => (kind === "facts" && !factsOn() ? "From your stories" : LABELS[kind]);

type Fact = ItemOf<"fact">;
type WithId<T extends { _id: Id<"items"> }> = T & { id: Id<"items"> };
const withId = <T extends { _id: Id<"items"> }>(d: T): WithId<T> => ({ ...d, id: d._id });
// Where deciding an item counts toward a fresh look (freshLook.ts): the story it came from, else its project.
const scopeOf = (i: Doc<"items">): { narrativeId: Id<"narratives"> | null; projectKey: string | null } => ({ narrativeId: i.sources.length ? i.sources[0].narrativeId : null, projectKey: i.projectKey ?? null });

// One group's subscription should depend only on its own decisions. Count and summary use all the same rules.
async function waiting(ctx: QueryCtx, workspaceId: Id<"workspaces">, only?: ReviewKind) {
  const wants = (kind: ReviewKind) => !only || only === kind;
  const needFacts = factsOn() && only !== "companies" && only !== "limits" && only !== "criteria" && only !== "resume";
  const [proposedDirections, approvedDirections, limits, roles, projects, education, proposedFacts, approvedFacts, conflicts, followups, insights, approvedInsights, proposedSkills, approvedSkills, companies, versions] = await Promise.all([
    wants("directions") ? itemsOf(ctx, workspaceId, "direction", "proposed") : [],
    wants("criteria") || wants("positioning") || wants("resume") ? itemsOf(ctx, workspaceId, "direction", "approved") : [],
    wants("limits") ? itemsOf(ctx, workspaceId, "limit", "proposed") : [],
    wants("facts") ? itemsOf(ctx, workspaceId, "role", "proposed") : [],
    wants("facts") ? itemsOf(ctx, workspaceId, "project", "proposed") : [],
    wants("facts") ? itemsOf(ctx, workspaceId, "education", "proposed") : [],
    needFacts ? itemsOf(ctx, workspaceId, "fact", "proposed") : [],
    needFacts ? itemsOf(ctx, workspaceId, "fact", "approved") : [],
    wants("questions") ? itemsOf(ctx, workspaceId, "conflict", "proposed") : [],
    wants("questions") ? itemsOf(ctx, workspaceId, "followup", "proposed") : [],
    wants("insights") ? itemsOf(ctx, workspaceId, "insight", "proposed") : [],
    wants("insights") ? itemsOf(ctx, workspaceId, "insight", "approved") : [],
    wants("skills") ? skillsOf(ctx, workspaceId, "proposed") : [],
    wants("skills") ? skillsOf(ctx, workspaceId, "approved") : [],
    wants("companies") ? companiesWaiting(ctx, workspaceId) : [],
    wants("resume") ? ctx.db.query("resumes").withIndex("by_review", (q) => q.eq("workspaceId", workspaceId).eq("toReview", true)).collect() : [],
  ]);
  const byAge = <T extends { _creationTime: number }>(xs: T[]) => xs.sort((a, b) => a._creationTime - b._creationTime);
  // With facts off, no fact waits on a decision: no fact cards, rewrites, combines, duplicates or same work.
  const liveFacts = [...proposedFacts, ...approvedFacts];

  // A rewrite waits on the fact until they use it or keep the current wording; the fact is decided there, once.
  const rewrites = byAge(liveFacts.filter((f) => f.data.suggestion?.text));
  const orphan = (f: Fact) => !!(f.data.noLongerSaid || f.data.sourceDeleted);
  const facts = byAge<Doc<"items">>([...roles, ...projects, ...education, ...liveFacts.filter((f) => !f.data.suggestion?.text && (f.status === "proposed" || orphan(f)))]);

  // Skills: proposed ones, then pairs that look like the same thing (both still in play).
  const liveSkills = [...proposedSkills, ...approvedSkills];
  // A pair shows once, whichever side carries the flag.
  const seen = new Set<string>();
  const once = (a: string, b: string) => {
    const key = [a, b].sort().join(":");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const skillPairs = liveSkills.flatMap((item) => {
    const other = item.data.sameAs && liveSkills.find((o) => o._id === item.data.sameAs);
    return other && once(item._id, other._id) ? [{ item, other }] : [];
  });

  // Same work: facts that tell one story (a combine waiting on its first fact, the others still in play), duplicate
  // facts, then project facts that may tell the same work as a role's.
  const liveById = new Map(liveFacts.map((f) => [String(f._id), f]));
  const pairs = wants("sameWork") ? liveFacts : [];
  const combines = byAge(pairs.filter((f) => f.data.combine)).flatMap((fact) => {
    const others = fact.data.combine!.ids.map((id) => liveById.get(String(id)));
    return others.length && others.every((o) => o) ? [{ fact, others: others as Fact[], text: fact.data.combine!.text }] : [];
  });
  const factsWithId = pairs.map(withId);
  const duplicates = [...duplicatePairs(factsWithId).entries()].flatMap(([id, other]) => {
    const fact = factsWithId.find((f) => f.id === id)!;
    return once(fact.id, other.id) ? [{ fact, other }] : [];
  });
  const linked = pairs.some((f) => f.status === "approved" && f.projectKey && f.data.sameWorkAs);
  const approvedProjects = linked ? await itemsOf(ctx, workspaceId, "project", "approved") : undefined;
  const approvedRoles = linked ? await itemsOf(ctx, workspaceId, "role", "approved") : undefined;
  const sameWork = sameWorkSuggestions(factsWithId, approvedProjects?.map(withId) ?? [], approvedRoles?.map(withId) ?? []);

  // Resume updates: a version waiting to be kept or discarded, for the base resume or a direction with approved
  // positioning (the resumes Resume updates lists).
  const targets = new Map<string, string>([["base", "Base resume"], ...approvedDirections.filter((d) => d.data.detailStatus === "approved").map((d) => [String(d._id), `${d.data.name} resume`] as [string, string])]);
  const resumes = versions
    .sort((a, b) => b.at - a.at || b._creationTime - a._creationTime).flatMap((r) => {
      const name = targets.get(r.directionId ? String(r.directionId) : "base");
      return r.toReview && !r.discarded && r.posting === undefined && name ? [{ resume: r, name }] : [];
    });

  return {
    directions: byAge(proposedDirections),
    limits: byAge(limits),
    criteria: approvedDirections.filter((d) => d.data.criteria && d.data.criteriaStatus === "proposed"),
    positioning: approvedDirections.filter((d) => d.data.detail && d.data.detailStatus === "proposed"),
    companies,
    facts,
    rewrites,
    questions: byAge<ItemOf<"conflict" | "followup">>([...conflicts, ...followups]),
    // Proposed insights, then approved ones whose facts were combined (they may now repeat another insight).
    insights: [...byAge(insights), ...byAge(approvedInsights.filter((i) => i.data.afterCombine))],
    skills: [...proposedSkills.map((item) => ({ item, other: null as SkillItem | null })).sort((a, b) => a.item._creationTime - b.item._creationTime), ...skillPairs],
    sameWork: [...combines.map((c) => ({ ...c, kind: "combine" as const })), ...duplicates.map((d) => ({ ...d, kind: "duplicate" as const })), ...sameWork.map((s) => ({ ...s, kind: "sameWork" as const }))],
    resume: resumes,
    // Reuse the rows behind these decisions for labels, sources and kept-apart pairs.
    approvedDirections, roles, projects, approvedRoles, approvedProjects, liveById, proposedSkills, approvedSkills,
  };
}
type Waiting = Awaited<ReturnType<typeof waiting>>;

// The Companies page's open set they haven't rated, best first, then goals misfits not kept.
async function companiesWaiting(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const discovery = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  const judge = (discovery?.lens ?? DEFAULT_LENS).judge;
  const ratings: ("maybe" | undefined)[] = judge === "hide" ? [undefined, "maybe"] : [undefined];
  const companyRows = (await Promise.all(ratings.map((rating) =>
    ctx.db.query("companies").withIndex("by_rating", (q) => q.eq("workspaceId", workspaceId).eq("rating.value", rating)).collect(),
  ))).flat().sort((a, b) => b.at - a.at || b._creationTime - a._creationTime);
  return companiesToRate(
    companyRows.map((c) => ({ doc: c, screened: c.screened ?? null, rating: c.rating?.value ?? null, goals: c.goals ?? null, named: c.found.some((f) => f.via === "hand"), fit: c.fit ?? [], archived: c.archived ?? null })),
    judge,
  );
}

const list = (names: string[]) => {
  const unique = [...new Set(names.filter(Boolean))];
  return unique.length > 3 ? `${unique.slice(0, 3).join(", ")} and ${unique.length - 3} more` : unique.join(", ");
};
const and = (names: string[]) => {
  const unique = [...new Set(names.filter(Boolean))];
  return unique.length > 2 ? `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}` : unique.join(" and ");
};

// Names for where things are: roles by roleKey ("Supply Planning Manager, Brightwater"; employers alone), projects by projectKey,
// narratives by id, and facts by id. Read once per query.
async function namesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">, w: Waiting, only?: ReviewKind, skipped: ItemOf<"followup">[] = []) {
  const facts = w.liveById;
  const factPlaces = facts.size > 0 || (only === "facts" && factsOn()); // Rejected facts need their place too.
  const skillRoles = only === "skills" && w.skills.some(({ item, other }) => item.data.from.roles.length || other?.data.from.roles.length);
  const skillProjects = only === "skills" && w.skills.some(({ item, other }) => item.data.from.projects.length || other?.data.from.projects.length);
  const roles = new Map<string, ItemOf<"role">>();
  if (factPlaces || skillRoles || w.questions.some((q) => q.roleKey) || skipped.some((q) => q.roleKey)) {
    const rows = await Promise.all([
      itemsOf(ctx, workspaceId, "role", "rejected"),
      !only || only === "facts" ? w.roles : itemsOf(ctx, workspaceId, "role", "proposed"),
      w.approvedRoles ?? itemsOf(ctx, workspaceId, "role", "approved"),
    ]);
    for (const group of rows) for (const r of group) if (r.roleKey) roles.set(r.roleKey, r);
  }
  const projects = new Map<string, ItemOf<"project">>();
  if (factPlaces || skillProjects || (!only && (w.questions.some((q) => q.projectKey) || w.facts.some((i) => i.kind !== "project" && i.projectKey)))) {
    const rows = await Promise.all([
      itemsOf(ctx, workspaceId, "project", "rejected"),
      !only || only === "facts" ? w.projects : itemsOf(ctx, workspaceId, "project", "proposed"),
      w.approvedProjects ?? itemsOf(ctx, workspaceId, "project", "approved"),
    ]);
    for (const group of rows) for (const p of group) if (p.projectKey) projects.set(p.projectKey, p);
  }
  // A card may cite the same source as many other cards. Share in-flight reads within this query only.
  const narratives = new Map<Id<"narratives">, Promise<Doc<"narratives"> | null>>();
  const storyOf = (id: Id<"narratives">) => {
    let story = narratives.get(id);
    if (!story) {
      story = getInWorkspace(ctx, workspaceId, id);
      narratives.set(id, story);
    }
    return story;
  };
  const dates = new Map<string, Promise<number>>();
  const quotedAt = (story: Doc<"narratives">, version: number) => {
    const key = `${story._id}:${version}`;
    let at = dates.get(key);
    if (!at) {
      at = ctx.db.query("narrativeVersions").withIndex("by_narrative", (q) => q.eq("narrativeId", story._id).eq("version", version)).unique()
        .then((row) => row?.at ?? story.updatedAt);
      dates.set(key, at);
    }
    return at;
  };
  const roleName = (key?: string) => {
    const r = key ? roles.get(key) : undefined;
    return r ? (r.data.break ? "Career break" : [r.data.title, r.data.employer].filter(Boolean).join(", ")) : "";
  };
  const employer = (key?: string) => {
    const r = key ? roles.get(key) : undefined;
    return r ? (r.data.break ? "a career break" : (r.data.employer ?? r.data.title ?? "")) : "";
  };
  // Where an item sits: its project's name, else its role.
  const where = (i: { roleKey?: string; projectKey?: string }) => (i.projectKey && projects.get(i.projectKey)?.data.name) || roleName(i.roleKey);
  const place = (i: { roleKey?: string; projectKey?: string }) => (i.projectKey && projects.get(i.projectKey)?.data.name) || employer(i.roleKey);
  const storyName = (n: Doc<"narratives">) => (n.kind === "career" ? `${n.title} story` : n.kind === "goals" ? "Goals" : n.title);
  // The stories an item was read from or quotes, each named once.
  const storiesOf = async (i: Doc<"items">) => {
    const stories = await Promise.all(i.sources.map((s) => storyOf(s.narrativeId)));
    return [...new Set(stories.flatMap((story) => story ? [storyName(story)] : []))];
  };
  return { projects, facts, roleName, where, place, storyName, storyOf, storiesOf, quotedAt };
}
type Names = Awaited<ReturnType<typeof namesOf>>;

// A short look at what a group holds: names, a limit, where things came from or are about.
async function preview(kind: ReviewKind, w: Waiting, n: Names) {
  switch (kind) {
    case "directions":
      return list(w.directions.map((d) => d.data.name));
    case "limits":
      return list(w.limits.map((l) => l.data.value));
    case "criteria":
      return list(w.criteria.map((d) => d.data.name));
    case "positioning":
      return list(w.positioning.map((d) => d.data.name));
    case "companies":
      return list(w.companies.map((c) => c.company.doc.name));
    case "facts": {
      const from = list(await Promise.all(w.facts.map(async (i) => {
        if (i.kind === "project") return i.data.name;
        if (i.projectKey) return n.projects.get(i.projectKey)?.data.name ?? "";
        const story = i.sources[0] && await n.storyOf(i.sources[0].narrativeId);
        return story ? `your ${n.storyName(story)}` : "";
      })));
      return from ? `From ${from}` : "";
    }
    case "rewrites":
      return `On ${list(w.rewrites.map(n.place))}`;
    case "questions":
      return `About ${list(w.questions.map((q) => n.place(q) || "your record"))}`;
    case "insights": {
      // Where its facts are, or the stories it quotes.
      const places = (await Promise.all(w.insights.map(async (i) =>
        i.data.factIds.length && factsOn()
          ? i.data.factIds.map((id) => n.facts.get(id)).flatMap((f) => (f ? [n.place(f)] : []))
          : (await n.storiesOf(i)).map((name) => `your ${name}`),
      ))).flat();
      return places.length ? `Across ${and(places)}` : "Across your record";
    }
    case "skills":
      return list(w.skills.map((s) => s.item.data.name));
    case "sameWork":
      return list(w.sameWork.map((s) => n.place(s.fact)));
    case "resume":
      return list(w.resume.map((r) => r.name));
  }
}

// The navigation badge needs decisions, never previews or the narrative bodies used to name them.
export const count = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const w = await waiting(ctx, workspaceId);
    return REVIEW_KINDS.reduce((total, kind) => total + w[kind].length, 0);
  },
});

// How many decisions wait, and each group with something waiting, in review order. The total is what the sidebar and
// Today show.
export const summary = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const w = await waiting(ctx, workspaceId);
    const n = await namesOf(ctx, workspaceId, w);
    const groups = await Promise.all(REVIEW_KINDS.filter((kind) => w[kind].length > 0).map(async (kind) => ({ kind, label: labelOf(kind), count: w[kind].length, preview: await preview(kind, w, n), unlocks: UNLOCKS.includes(kind) })));
    return { total: groups.reduce((sum, g) => sum + g.count, 0), groups };
  },
});

// ---- Cards ----

// What a card rests on: a fact (its text and where it is) or a quote (its words, the source's name and when it was
// written). The screen turns these into BuiltOn sources.
type Source = { kind: "fact" | "quote"; text: string; from: string; at?: number; approved?: boolean };

async function quotesOf(n: Names, i: Doc<"items">, omitGoals = false): Promise<Source[]> {
  const out: Source[] = [];
  for (const s of i.sources) {
    if (!s.quotes.length) continue;
    const story = await n.storyOf(s.narrativeId);
    if (!story || (omitGoals && story.kind === "goals")) continue;
    const at = await n.quotedAt(story, s.version);
    for (const text of s.quotes) out.push({ kind: "quote", text, from: n.storyName(story), at });
  }
  return out;
}

const factSources = (n: Names, ids: string[]): Source[] =>
  ids.flatMap((id) => {
    const f = n.facts.get(id);
    return f ? [{ kind: "fact" as const, text: f.data.text, from: `Fact · ${n.place(f)}`, approved: f.status === "approved" }] : [];
  });

// What a card rests on: the facts it cites while facts are on, else (and for anything citing no facts) the words of
// their stories it quotes.
const builtOn = async (n: Names, i: Doc<"items">, factIds: string[]) => (factsOn() && factIds.length ? factSources(n, factIds) : await quotesOf(n, i));

const orNull = <T>(x: T | undefined) => x ?? null;

type Declined = {
  key: string;
  title: string;
  line: string;
  decision: string;
  reason: string | null;
  restore:
    | { via: "review"; id: Id<"items"> }
    | { via: "rate"; id: Id<"companies"> }
    | { via: "followup"; id: Id<"items"> }
    | { via: "duplicate"; id: Id<"items">; other: Id<"items"> }
    | { via: "sameWork"; id: Id<"items">; other: Id<"items"> }
    | { via: "combine"; id: Id<"items"> }
    | { via: "skillPair"; id: Id<"items">; other: Id<"items"> }
    | { via: "resume"; id: Id<"resumes"> };
};

// Decisions against, newest first, so the pattern shows and each can be restored.
const DECLINED_SHOWN = 30;

// One group's cards, in review order, with everything a card needs, and what was turned down in that group.
export const items = query({
  args: { kind: v.union(...REVIEW_KINDS.map((k) => v.literal(k))) },
  handler: async (ctx, { kind }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const w = await waiting(ctx, workspaceId, kind);
    const recent = <K extends ItemKind>(k: K, status: "rejected" | "skipped" = "rejected") =>
      ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", workspaceId).eq("kind", k).eq("status", status))
        .order("desc").take(DECLINED_SHOWN) as Promise<ItemOf<K>[]>;
    const skipped = kind === "questions" ? await recent("followup", "skipped") : [];
    const n = await namesOf(ctx, workspaceId, w, kind, skipped);
    const rejectedRow = (i: Doc<"items">, title: string, line: string, reason: string | null | undefined): Declined => ({ key: i._id, title, line, decision: "Rejected", reason: reason ?? null, restore: { via: "review", id: i._id } });
    const base = { kind, label: labelOf(kind) };

    switch (kind) {
      case "directions": {
        const approved = w.directions.some((d) => d.data.addsTo) ? await itemsOf(ctx, workspaceId, "direction", "approved") : [];
        const byId = new Map([...approved, ...w.directions].map((d) => [String(d._id), d]));
        const cards = await Promise.all(
          w.directions.map(async (d) => {
            const into = d.data.addsTo ? byId.get(String(d.data.addsTo)) : undefined;
            return {
              type: "direction" as const,
              key: String(d._id),
              id: d._id,
              title: into ? `${d.data.name} under ${into.data.name}` : d.data.name,
              line: d.data.summary ?? (d.data.includes ?? []).join(", "),
              context: into ? `Adds to ${into.data.name}` : d.data.suggested ? "Suggested" : "From your goals",
              name: d.data.name,
              summary: orNull(d.data.summary),
              includes: d.data.includes ?? [],
              path: orNull(d.data.path),
              into: into ? { id: into._id, name: into.data.name } : null,
              // Approving it starts filling it in (paid): nothing is filled in yet.
              fillsIn: !into && !d.data.detail,
              sources: d.data.suggested ? await builtOn(n, d, d.data.evidence ?? []) : await quotesOf(n, d),
            };
          }),
        );
        return { ...base, cards, declined: (await recent("direction")).map((d) => rejectedRow(d, d.data.name, d.data.summary ?? "", d.data.rejectedBecause)) };
      }
      case "limits": {
        const cards = await Promise.all(
          w.limits.map(async (l) => ({
            type: "limit" as const,
            key: String(l._id),
            id: l._id,
            title: l.data.value,
            line: l.data.label + (l.data.firm === true ? "" : " · preference"),
            context: l.data.label,
            value: l.data.value,
            firm: l.data.firm === true,
            note: orNull(l.data.note ?? undefined),
            // The limit it can't hold beside; the card shows the same notice as the Limits page.
            clashWith: l.data.clashWith ?? null,
            sources: await quotesOf(n, l),
          })),
        );
        return { ...base, cards, declined: (await recent("limit")).map((l) => rejectedRow(l, l.data.value, l.data.label, l.data.rejectedBecause)) };
      }
      case "criteria": {
        const goals = w.criteria.length ? await industryGoals(ctx, workspaceId) : null;
        const cards = await Promise.all(
          w.criteria.map(async (d) => {
            const c = d.data.criteria!;
            return {
              type: "criteria" as const,
              key: String(d._id),
              id: d._id,
              title: `Where ${d.data.name} looks`,
              line: [c.industries.slice(0, 3).join(", "), c.sizes.join(", ")].filter(Boolean).join(" · "),
              context: d.data.name,
              name: d.data.name,
              criteria: { seeds: c.seeds ?? [], industries: c.industries, sizes: c.sizes, stages: c.stages, titles: c.titles, keywords: c.keywords, ...shownIndustries(goals!, d.data.name, c.industries) },
              sources: await quotesOf(n, d),
            };
          }),
        );
        return { ...base, cards, declined: [] as Declined[] };
      }
      case "positioning": {
        // With facts off, what its positioning quotes from their stories (not the goals it was read from).
        const cards = await Promise.all(w.positioning.map(async (d) => {
          const t = d.data.detail!;
          return {
            type: "positioning" as const,
            key: String(d._id),
            id: d._id,
            title: `How to present you for ${d.data.name}`,
            line: t.targetTitles.slice(0, 3).join(", "),
            context: d.data.name,
            name: d.data.name,
            positioning: t.positioning,
            targetTitles: t.targetTitles,
            vocabulary: t.vocabulary,
            sources: factsOn() ? factSources(n, [...new Set([...t.carriesOver, ...t.reframe].flatMap((s) => s.factIds))]) : await quotesOf(n, d, true),
          };
        }));
        return { ...base, cards, declined: [] as Declined[] };
      }
      case "companies": {
        const named = w.companies.some(({ company: { doc: c } }) => c.found.some((f) => f.directionId) || c.fit?.length);
        const directions = new Map(named ? (await itemsOf(ctx, workspaceId, "direction", "approved")).map((d) => [String(d._id), d.data.name] as const) : []);
        const cards = w.companies.map(({ company: { doc: c }, misfit }) => {
          const found = [...new Set(c.found.map((f) => (f.via === "hand" ? "your list" : f.directionId ? (directions.get(String(f.directionId)) ?? "") : "")).filter(Boolean))];
          const best = [...(c.fit ?? [])].sort((a, b) => ["strong", "some", "weak", "none"].indexOf(a.level) - ["strong", "some", "weak", "none"].indexOf(b.level))[0];
          const g = c.goals;
          const fit =
            g && g.level !== "unknown"
              ? { tone: g.level === "fits" ? ("good" as const) : ("caution" as const), title: g.level === "fits" ? "Fits your goals" : g.level === "partly" ? "Partly fits your goals" : "Doesn’t fit your goals", text: g.reason }
              : best
                ? { tone: best.level === "strong" || best.level === "some" ? ("good" as const) : ("caution" as const), title: `${best.level === "strong" ? "Strong" : best.level === "some" ? "Some" : best.level === "weak" ? "Weak" : "No"} fit for ${directions.get(String(best.directionId)) ?? "a direction"}`, text: best.reason }
                : null;
          return {
            type: "company" as const,
            key: String(c._id),
            id: c._id,
            title: c.name,
            line: c.details?.summary ?? c.domain ?? "",
            context: found.length ? (found[0] === "your list" ? "From your list" : `Found for ${and(found)}`) : "Found",
            name: c.name,
            about: orNull(c.details?.summary ?? c.details?.siteDescription),
            website: orNull(c.websiteUrl ?? (c.domain ? `https://${c.domain}` : undefined)),
            openRoles: c.details?.jobs ? c.details.jobs.open : null,
            jobsAt: c.roles?.at ?? (c.details?.jobs ? c.details.at : null),
            jobsFailedAt: c.roles?.failedAt ?? null,
            jobsPartial: !!c.roles?.searched || (c.roles?.total !== undefined && c.roles.read < c.roles.total),
            matchingRoles: c.details?.jobs ? [...new Map(c.details.jobs.matching.map((j) => [j.url, j])).values()] : null,
            fit,
            misfit,
            rating: c.rating?.value ?? null,
            ratingReason: c.rating?.reason ?? null,
            sources: [] as Source[],
          };
        });
        const passed = (await ctx.db.query("companies").withIndex("by_rating", (q) => q.eq("workspaceId", workspaceId).eq("rating.value", "no")).collect())
          .sort((a, b) => (b.rating?.at ?? 0) - (a.rating?.at ?? 0) || a.at - b.at)
          .slice(0, DECLINED_SHOWN);
        return {
          ...base,
          cards,
          declined: passed.map((c): Declined => ({ key: c._id, title: c.name, line: c.details?.summary ?? c.domain ?? "", decision: "Not for me", reason: c.rating?.reason ?? null, restore: { via: "rate", id: c._id } })),
        };
      }
      case "facts": {
        const cards = await Promise.all(
          w.facts.map(async (i) => {
            const sources = await quotesOf(n, i);
            if (i.kind === "role")
              return {
                type: "role" as const,
                key: String(i._id),
                id: i._id,
                status: i.status,
                title: [resumeTitle(i.data)?.text, i.data.employer].filter(Boolean).join(", ") || "A role",
                line: [i.data.start && `${i.data.start} to ${i.data.end ?? "now"}`, i.data.location, i.data.break && i.data.reason].filter(Boolean).join(" · "),
                // Where it was read from (the card's own type already says it's a new role).
                context: and(await n.storiesOf(i)) || (i.data.break ? "Career break" : "Your record"),
                employer: orNull(i.data.employer),
                roleTitle: orNull(i.data.title),
                alternateTitles: i.data.alternateTitles ?? [],
                break: !!i.data.break,
                start: orNull(i.data.start ?? undefined),
                end: orNull(i.data.end ?? undefined),
                location: orNull(i.data.location ?? undefined),
                sources,
                scope: scopeOf(i),
              };
            if (i.kind === "project")
              return {
                type: "project" as const,
                key: String(i._id),
                id: i._id,
                status: i.status,
                title: i.data.name,
                line: i.data.summary ?? i.data.description ?? "",
                context: and(await n.storiesOf(i)) || (i.data.repo ? `GitHub · ${i.data.repo}` : "Your record"),
                summary: orNull(i.data.summary ?? i.data.description),
                stack: i.data.stack ?? [],
                url: i.data.url,
                sources,
                scope: { narrativeId: null, projectKey: i.projectKey ?? null },
              };
            if (i.kind === "education") {
              const deg = educationDegree({ degree: i.data.degree, field: i.data.field, honors: i.data.honors });
              const when = educationDates({ start: i.data.start ?? undefined, end: i.data.end ?? undefined });
              return {
                type: "education" as const,
                key: String(i._id),
                id: i._id,
                status: i.status,
                title: i.data.school,
                line: [deg, when, i.data.location].filter(Boolean).join(" · "),
                context: and(await n.storiesOf(i)) || "Your record",
                school: i.data.school,
                degree: orNull(i.data.degree),
                field: orNull(i.data.field),
                location: orNull(i.data.location ?? undefined),
                start: orNull(i.data.start ?? undefined),
                end: orNull(i.data.end ?? undefined),
                honors: orNull(i.data.honors),
                sources,
                scope: scopeOf(i),
              };
            }
            const f = i as Fact;
            const orphan = f.data.noLongerSaid || f.data.sourceDeleted ? { noLongerSaid: f.data.noLongerSaid ?? null, sourceDeleted: f.data.sourceDeleted ?? null } : null;
            const files: Source[] = f.data.files?.length ? [{ kind: "quote", text: f.data.files.join(", "), from: `${n.projects.get(f.projectKey ?? "")?.data.name ?? "Project"} files` }] : [];
            return {
              type: "fact" as const,
              key: String(f._id),
              id: f._id,
              status: f.status,
              title: f.data.text,
              line: n.where(f),
              context: orphan ? (orphan.sourceDeleted ? "Its story was deleted" : "No longer in your story") : n.where(f),
              text: f.data.text,
              orphan,
              sources: [...sources, ...files],
              // Where deciding it counts toward a fresh look (freshLook.ts).
              scope: scopeOf(f),
            };
          }),
        );
        const turnedDown = [...(await recent("role")), ...(factsOn() ? await recent("fact") : []), ...(await recent("project")), ...(await recent("education"))].sort((a, b) => b._creationTime - a._creationTime).slice(0, DECLINED_SHOWN);
        return {
          ...base,
          cards,
          declined: turnedDown.map((i) =>
            i.kind === "role"
              ? rejectedRow(i, [i.data.title, i.data.employer].filter(Boolean).join(", "), "Role", i.data.rejectedBecause)
              : i.kind === "project"
                ? rejectedRow(i, i.data.name, "Project", i.data.rejectedBecause)
                : i.kind === "education"
                  ? rejectedRow(i, i.data.school, educationDegree({ degree: i.data.degree, field: i.data.field, honors: i.data.honors }) || "Education", i.data.rejectedBecause)
                  : rejectedRow(i, (i as Fact).data.text, n.where(i), (i as Fact).data.rejectedBecause),
          ),
        };
      }
      case "rewrites": {
        const cards = await Promise.all(
          w.rewrites.map(async (f) => ({
            type: "rewrite" as const,
            key: String(f._id),
            id: f._id,
            status: f.status,
            title: f.data.suggestion!.text!,
            line: n.where(f),
            context: n.where(f),
            now: f.data.text,
            proposed: f.data.suggestion!.text!,
            asked: orNull(f.data.suggestion!.note),
            sources: await quotesOf(n, f),
            // Using the rewrite approves it: where that counts toward a fresh look (freshLook.ts).
            scope: scopeOf(f),
          })),
        );
        return { ...base, cards, declined: [] as Declined[] };
      }
      case "questions": {
        const cards = await Promise.all(
          w.questions.map(async (q) =>
            q.kind === "conflict"
              ? {
                  type: "conflict" as const,
                  key: String(q._id),
                  id: q._id,
                  title: q.data.question,
                  line: q.data.overlap ? `${q.data.overlap.ends.employer} and ${q.data.overlap.starts.employer}` : n.roleName(q.roleKey),
                  context: q.data.overlap ? `${q.data.overlap.ends.employer} and ${q.data.overlap.starts.employer}` : n.roleName(q.roleKey) || "Your record",
                  question: q.data.question,
                  recordSays: q.data.recordSays,
                  narrativeSays: q.data.narrativeSays,
                  narrativeValue: orNull(q.data.narrativeValue ?? undefined),
                  field: q.data.field,
                  overlap: q.data.overlap ?? null,
                  sources: await quotesOf(n, q),
                }
              : {
                  type: "followup" as const,
                  key: String(q._id),
                  id: q._id,
                  title: q.data.question,
                  line: q.data.why,
                  context: n.roleName(q.roleKey) || "Your record",
                  question: q.data.question,
                  why: q.data.why,
                  sources: await builtOn(n, q, q.data.factId ? [q.data.factId] : []),
                },
          ),
        );
        return {
          ...base,
          cards,
          declined: skipped.map((q): Declined => ({ key: q._id, title: q.data.question, line: n.roleName(q.roleKey), decision: "Not now", reason: q.data.skippedBecause ?? null, restore: { via: "followup", id: q._id } })),
        };
      }
      case "insights": {
        const cards = await Promise.all(
          w.insights.map(async (i) => {
            const onFacts = factsOn() && i.data.factIds.length > 0;
            const stories = onFacts ? [] : await n.storiesOf(i);
            return {
              type: "insight" as const,
              key: String(i._id),
              id: i._id,
              status: i.status,
              title: i.data.text,
              line: i.data.afterCombine
                ? "Facts it rests on were combined"
                : onFacts
                  ? `Across ${i.data.factIds.length} ${i.data.factIds.length === 1 ? "fact" : "facts"}`
                  : `From ${stories.length} ${stories.length === 1 ? "story" : "stories"}`,
              context: (onFacts ? and(i.data.factIds.flatMap((id) => (n.facts.get(id) ? [n.place(n.facts.get(id)!)] : []))) : and(stories)) || "Your record",
              text: i.data.text,
              sources: await builtOn(n, i, i.data.factIds),
              // Approved, on facts since combined into this fact: keep it as it is or take it out.
              afterCombine: i.data.afterCombine ?? null,
            };
          }),
        );
        return { ...base, cards, declined: (await recent("insight")).map((i) => rejectedRow(i, i.data.text, "Insight", i.data.rejectedBecause)) };
      }
      case "skills": {
        const skillLabel = { skill: "Skill", tool: "Tool", certification: "Certification" } as const;
        // Where it shows: its roles and projects, then the facts (while facts are on) or the words of their stories.
        const quoted = new Map(
          await Promise.all(w.skills.flatMap(({ item, other }) => (other ? [item, other] : [item])).map(async (s) => [String(s._id), await quotesOf(n, s)] as const)),
        );
        const shows = (s: SkillItem): Source[] => [
          ...s.data.from.roles.map((k) => ({ kind: "fact" as const, text: n.roleName(k) || k, from: "Role" })),
          ...s.data.from.projects.map((k) => ({ kind: "fact" as const, text: n.projects.get(k)?.data.name ?? k, from: "Project" })),
          ...(factsOn() ? factSources(n, s.data.from.facts) : []),
          ...(quoted.get(String(s._id)) ?? []),
        ];
        const cards = w.skills.map(({ item: s, other }) =>
          other
            ? {
                type: "skillPair" as const,
                key: `${s._id}:${other._id}`,
                id: s._id,
                other: other._id,
                title: `${s.data.name} and ${other.data.name}`,
                line: "Look like the same thing",
                context: skillLabel[s.kind],
                name: s.data.name,
                otherName: other.data.name,
                sources: [...shows(s), ...shows(other)],
              }
            : {
                type: "skill" as const,
                key: String(s._id),
                id: s._id,
                status: s.status,
                title: s.data.name,
                line: [s.data.group, [...s.data.from.roles.map((k) => n.roleName(k)), ...s.data.from.projects.map((k) => n.projects.get(k)?.data.name ?? "")].filter(Boolean).join(", ")].filter(Boolean).join(" · "),
                context: skillLabel[s.kind],
                name: s.data.name,
                group: orNull(s.data.group),
                lowValue: orNull(s.data.lowValue),
                sources: shows(s),
              },
        );
        const turnedDown = (await Promise.all((["skill", "tool", "certification"] as const).map((k) => recent(k)))).flat().sort((a, b) => b._creationTime - a._creationTime).slice(0, DECLINED_SHOWN);
        const live = [...w.approvedSkills, ...w.proposedSkills];
        const apart = live.flatMap((s) => (s.data.apartBecause ?? []).map((a) => ({ s, a })));
        const names = new Map(live.map((s) => [String(s._id), s.data.name]));
        return {
          ...base,
          cards,
          declined: [
            ...turnedDown.map((s) => rejectedRow(s, s.data.name, skillLabel[s.kind], s.data.rejectedBecause)),
            ...apart.flatMap(({ s, a }): Declined[] =>
              names.has(a.id) ? [{ key: `${s._id}:${a.id}`, title: `${s.data.name} and ${names.get(a.id)}`, line: "Kept both", decision: "Kept both", reason: a.reason, restore: { via: "skillPair", id: s._id, other: a.id as Id<"items"> } }] : [],
            ),
          ],
        };
      }
      case "sameWork": {
        const cards = await Promise.all(
          w.sameWork.map(async (s) =>
            s.kind === "combine"
              ? {
                  type: "combine" as const,
                  key: `combine:${s.fact._id}`,
                  id: s.fact._id,
                  title: s.text,
                  line: `Combines ${s.others.length + 1} facts`,
                  context: n.where(s.fact),
                  text: s.text,
                  facts: [s.fact, ...s.others].map((f) => ({ id: f._id, text: f.data.text })),
                  sources: (await Promise.all([s.fact, ...s.others].map((f) => quotesOf(n, f)))).flat(),
                }
              : s.kind === "duplicate"
              ? {
                  type: "duplicate" as const,
                  key: `${s.fact._id}:${s.other._id}`,
                  id: s.fact._id,
                  other: s.other._id,
                  title: s.fact.data.text,
                  line: `Same as “${s.other.data.text}”`,
                  context: n.where(s.fact),
                  text: s.fact.data.text,
                  otherText: s.other.data.text,
                  sources: [...(await quotesOf(n, s.fact)), ...(await quotesOf(n, s.other))],
                }
              : {
                  type: "sameWork" as const,
                  key: `${s.fact._id}:${s.other._id}`,
                  id: s.fact._id,
                  other: s.other._id,
                  lead: s.fact.data.sameWorkAs!.lead,
                  title: s.fact.data.text,
                  line: `Maybe the same as “${s.other.data.text}”`,
                  context: `${s.project.data.name} and ${n.roleName(s.role.roleKey)}`,
                  text: s.fact.data.text,
                  otherText: s.other.data.text,
                  project: s.project.data.name,
                  role: n.roleName(s.role.roleKey),
                  sources: [...(await quotesOf(n, s.fact)), ...(await quotesOf(n, s.other))],
                },
          ),
        );
        // Combines kept separate, once each on the first fact; the pairs they kept apart aren't listed again as Kept both.
        const combineApart = new Set<string>();
        const keptSeparate = [...n.facts.values()].flatMap((f): Declined[] => {
          const d = f.data.combineDeclined;
          if (!d) return [];
          const group = [String(f._id), ...d.ids.map(String)];
          for (const a of group) for (const b of group) if (a !== b) combineApart.add(`${a}:${b}`);
          return [{ key: `combine:${f._id}`, title: d.text, line: `Kept as ${d.ids.length + 1} separate facts`, decision: "Kept separate", reason: null, restore: { via: "combine", id: f._id } }];
        });
        const declined = [...n.facts.values()].flatMap((f): Declined[] => {
          const pairs = [...(f.data.keptApart ?? []).filter((o) => !combineApart.has(`${f._id}:${o}`)).map((o) => ({ o, how: "Kept both" as const })), ...(f.projectKey ? (f.data.keptSeparate ?? []).map((o) => ({ o, how: "Kept separate" as const })) : [])];
          return pairs.flatMap(({ o, how }) => {
            const other = n.facts.get(o);
            // Keep both is remembered on both facts; list it once, from the side that has the reason or the lower id.
            if (!other || (how === "Kept both" && !f.data.apartBecause?.some((a) => a.id === o) && (other.data.apartBecause?.some((a) => a.id === f._id) || String(f._id) > o))) return [];
            return [
              {
                key: `${f._id}:${o}`,
                title: f.data.text,
                line: `${how === "Kept both" ? "Kept apart from" : "Separate from"} “${other.data.text}”`,
                decision: how,
                reason: f.data.apartBecause?.find((a) => a.id === o)?.reason ?? null,
                restore: how === "Kept both" ? { via: "duplicate", id: f._id, other: other._id } : { via: "sameWork", id: f._id, other: other._id },
              },
            ];
          });
        });
        return { ...base, cards, declined: [...keptSeparate, ...declined].slice(0, DECLINED_SHOWN) };
      }
      case "resume": {
        const updates = w.resume.length ? await updatesOf(ctx, workspaceId) : [];
        const cards = w.resume.map(({ resume: r, name }) => {
          const u = updates.find((x) => x.versionId === r._id);
          return {
            type: "resume" as const,
            key: String(r._id),
            id: r._id,
            title: name,
            line: u?.summary ?? "A new version to keep or discard",
            context: name,
            name,
            href: u?.target.href ?? `/resumes?resume=${r.directionId ?? "base"}`,
            summary: orNull(u?.summary ?? undefined),
            preview: u?.preview ?? r.text ?? "",
            sources: [] as Source[],
          };
        });
        const discarded = await ctx.db.query("resumes").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).order("desc")
          .filter((q) => q.and(q.neq(q.field("discarded"), undefined), q.neq(q.field("discarded.trashed"), true))).take(DECLINED_SHOWN);
        const directionNames = new Map(w.approvedDirections.map((d) => [String(d._id), d.data.name]));
        return {
          ...base,
          cards,
          declined: discarded.map((r): Declined => ({
            key: r._id,
            title: r.directionId ? `${directionNames.get(String(r.directionId)) ?? "Direction"} resume` : "Base resume",
            line: "Version written from Resume updates",
            decision: "Discarded",
            reason: r.discarded?.reason ?? null,
            restore: { via: "resume", id: r._id },
          })),
        };
      }
    }
  },
});
