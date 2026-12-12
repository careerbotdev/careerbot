import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

// Identity is independent of a board's id, so a repost or a different board can still resolve to the same role.
export const roleKeyOf = (title: string, location?: string) => [title, location ?? ""].map((s) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()).join("|");

export const crawlOf = (ctx: QueryCtx, postingId: Id<"postings">) =>
  ctx.db.query("postingCrawls").withIndex("by_posting", (q) => q.eq("postingId", postingId)).unique();

// Only this small row changes when an otherwise unchanged posting is seen again. Role-list subscriptions don't read it.
export async function rememberPosting(ctx: MutationCtx, posting: Doc<"postings">, seenAt?: number) {
  const had = await crawlOf(ctx, posting._id);
  const next = {
    workspaceId: posting.workspaceId,
    companyId: posting.companyId,
    postingId: posting._id,
    roleKey: roleKeyOf(posting.title, posting.location),
    lastSeen: Math.max(had?.lastSeen ?? posting.lastSeen ?? posting.firstSeen, seenAt ?? 0),
    closedAt: posting.closedAt,
  };
  if (!had) await ctx.db.insert("postingCrawls", next);
  else if (had.roleKey !== next.roleKey || had.lastSeen !== next.lastSeen || had.closedAt !== next.closedAt)
    await ctx.db.patch(had._id, next);
}
