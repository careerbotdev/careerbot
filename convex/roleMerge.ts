import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { normName } from "./discovery";
import { type ItemOf, itemsOf } from "./itemShapes";
import { titleCaseSkill } from "./skillNames";

// One approved role per job. A later story or note about a job already in the record is still theirs to review: it
// comes to Review as a proposal for that job (under the job's own key, even when a reader made up another), and only
// when it adds something. Approved, it joins the job's one role and never makes a second entry: its skills, tools,
// projects, other titles and team join the role's lists, a field the role left empty is filled, and the story becomes
// one of the role's sources. What the role already says (employer, title, dates) is never changed from here: a
// disagreement is the conflict check's to raise.

type Role = ItemOf<"role">;
type RoleData = Role["data"];
const LISTS = ["skills", "tools", "projects", "alternateTitles", "team"] as const;

// A value that says something: a field a model filled with punctuation alone (".", ",", "-") says nothing.
export const says = (x: unknown): x is string => typeof x === "string" && /[\p{L}\p{N}]/u.test(x);

// `kept` with what `other` adds. Lists join without repeats (whatever the case), in the order first seen; skills read
// in Title Case, as a role read from a story has them.
export function joinRole(kept: RoleData, other: RoleData): RoleData {
  const data: RoleData = { ...kept };
  for (const k of LISTS) {
    const seen = new Set<string>();
    const all = [...(kept[k] ?? []), ...(other[k] ?? [])]
      .filter(says)
      .map((x) => (k === "skills" ? titleCaseSkill(x) : x.trim()))
      .filter((x) => !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase()));
    if (all.length || kept[k]) data[k] = all;
  }
  // A field the role left empty (or holding punctuation alone) takes what the other says, else stays empty.
  for (const k of ["employer", "title"] as const) if (!says(data[k])) data[k] = says(other[k]) ? other[k] : undefined;
  for (const k of ["location", "start", "end", "change"] as const) if (!says(data[k])) data[k] = says(other[k]) ? other[k] : data[k] === undefined ? undefined : null;
  return data;
}

// The approved role a newly read role is the same job as: the one with its key, else (when a reader made up a new key
// for a job already there) the one at the same employer from the same start whose titles hold its title. One that
// gives no title is that employer's job from that start only when there is just one.
export function sameJob(approved: Role[], r: { key?: string; employer?: unknown; title?: unknown; start?: unknown; break?: unknown }) {
  const byKey = approved.find((a) => a.roleKey === r.key);
  if (byKey || r.break === true || !says(r.employer) || !says(r.start)) return byKey;
  const title = says(r.title) ? r.title.trim().toLowerCase() : null;
  const there = approved.filter((a) => !a.data.break && says(a.data.employer) && normName(a.data.employer) === normName(r.employer as string) && a.data.start === (r.start as string).trim());
  const jobs = new Set(there.map((a) => a.roleKey));
  if (!title) return jobs.size === 1 ? there[0] : undefined;
  return there.find((a) => [a.data.title, ...(a.data.alternateTitles ?? [])].some((t) => t?.trim().toLowerCase() === title));
}

// `other` joins `kept`: its lists, its sources, and it stops being a role of its own.
export async function mergeRole(ctx: MutationCtx, kept: Role, other: Role) {
  const sources = [...kept.sources, ...other.sources.filter((s) => !kept.sources.some((k) => k.narrativeId === s.narrativeId && k.version === s.version))];
  await ctx.db.patch(kept._id, { data: joinRole(kept.data, other.data), sources });
  await ctx.db.patch(other._id, { status: "superseded" });
  return { ...kept, data: joinRole(kept.data, other.data), sources } as Role;
}

// Whether a role read for a job adds anything to the role the record has for it.
export const addsTo = (kept: RoleData, other: RoleData) => JSON.stringify(joinRole(kept, other)) !== JSON.stringify(joinRole(kept, {}));

// What approving a role does when its job is already in the record, and a repair for records from before it did:
// every job keeps its oldest approved role, the other approved ones join it, and fields holding punctuation alone are
// emptied. `proposed` (an operator's repair, on the person's say-so): roles still waiting for review that are for a
// job in the record join it too.
export async function oneRolePerJob(ctx: MutationCtx, workspaceId: Id<"workspaces">, opts: { proposed?: boolean } = {}) {
  const approved = (await itemsOf(ctx, workspaceId, "role", "approved")).sort((a, b) => a._creationTime - b._creationTime);
  const kept = new Map<string, Role>();
  let merged = 0;
  for (const r of approved) {
    const first = r.roleKey ? kept.get(r.roleKey) : undefined;
    if (first) {
      kept.set(r.roleKey!, await mergeRole(ctx, first, r));
      merged++;
    } else {
      const data = joinRole(r.data, {});
      if (JSON.stringify(data) !== JSON.stringify(r.data)) await ctx.db.patch(r._id, { data });
      if (r.roleKey) kept.set(r.roleKey, { ...r, data });
    }
  }
  if (!opts.proposed) return merged;
  for (const r of await itemsOf(ctx, workspaceId, "role", "proposed")) {
    const first = sameJob([...kept.values()], { key: r.roleKey, ...r.data });
    if (!first) continue;
    kept.set(first.roleKey!, await mergeRole(ctx, first, r));
    merged++;
    // What was filed under a key made up for the same job goes to the job.
    if (r.roleKey && r.roleKey !== first.roleKey) for (const i of await filedUnder(ctx, workspaceId, r.roleKey)) await ctx.db.patch(i._id, { roleKey: first.roleKey });
  }
  return merged;
}

async function filedUnder(ctx: MutationCtx, workspaceId: Id<"workspaces">, roleKey: string) {
  const rows: Doc<"items">[] = [];
  for (const kind of ["fact", "context"] as const) rows.push(...(await ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", workspaceId).eq("kind", kind)).collect()).filter((i) => i.roleKey === roleKey));
  return rows;
}
