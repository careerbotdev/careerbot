import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { normName } from "./discovery";
import { itemsOf } from "./itemShapes";

// An internal move: going after a role at the company they work at now. Their past-employers limit doesn't count
// against that company or its roles (enrich.ts, roles.ts), and a pursuit there is an internal one: it keeps what they
// know as an insider (known.ts) and is advised as a colleague's, not an outside applicant's.

// Where they work now: the employers of their approved roles with no end date (a career break isn't one), by name
// (discovery.normName). One they made a Target or Maybe is an internal move: a limit or goal that rules out employers
// by name (their past employers, which lists it) doesn't count against it or its roles.
export async function currentEmployers(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return new Set((await itemsOf(ctx, workspaceId, "role", "approved")).flatMap((r) => (r.data.employer && !r.data.end && !r.data.break ? [normName(r.data.employer)] : [])));
}

// Whether a pursuit is an internal move: their own answer when they gave one (I work here now, or I don't), else
// whether its company is where their record says they work now. A name match misses a brand of the company their
// record names (or its parent), which is what their own answer is for.
export async function internalOf(ctx: QueryCtx, p: Pick<Doc<"pursuits">, "workspaceId" | "company" | "internal">) {
  return p.internal ?? (await currentEmployers(ctx, p.workspaceId)).has(normName(p.company));
}

// Whether going after a posting is an internal move, and the roles they hold now at its company (by role key): their
// own answer on their pursuit of it when they gave one, else the record's (approved roles with no end at that
// company). Null when it isn't one. Their own "I work here now" for a company the record names differently (a brand, a
// parent) is an internal move with no role matched: another job they hold elsewhere isn't taken for it.
export async function internalAt(ctx: QueryCtx, workspaceId: Id<"workspaces">, postingId: Id<"postings">) {
  const posting = await ctx.db.get(postingId);
  const company = posting?.workspaceId === workspaceId ? (await ctx.db.get(posting.companyId))?.name : undefined;
  if (!company) return null;
  const pursuit = await ctx.db.query("pursuits").withIndex("by_posting", (q) => q.eq("workspaceId", workspaceId).eq("postingId", postingId)).first();
  if (pursuit?.internal === false) return null;
  const roleKeys = (await itemsOf(ctx, workspaceId, "role", "approved")).flatMap((r) => (r.roleKey && r.data.employer && !r.data.end && !r.data.break && normName(r.data.employer) === normName(company) ? [r.roleKey] : []));
  return roleKeys.length || pursuit?.internal ? { roleKeys } : null;
}
