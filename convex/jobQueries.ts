import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

// Keep kind and workspace in the index range; callers filter subjects and states before taking a result.
export const jobsOfKind = (ctx: QueryCtx, workspaceId: Id<"workspaces">, kind: Doc<"jobs">["kind"]) =>
  ctx.db.query("jobs").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", kind)).order("desc");

// Paused work resumes on its own, so it still owns its place. Callers narrow this to the request's subject.
export const pendingJobsOfKind = (ctx: QueryCtx, workspaceId: Id<"workspaces">, kind: Doc<"jobs">["kind"]) =>
  jobsOfKind(ctx, workspaceId, kind).filter((q) => q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"), q.eq(q.field("status"), "paused")));

// Convex's descending index order is creation time, then id when timestamps tie.
export const newerJob = (a: Doc<"jobs"> | null, b: Doc<"jobs"> | null) =>
  !a ? b : !b ? a : a._creationTime > b._creationTime || (a._creationTime === b._creationTime && a._id > b._id) ? a : b;
