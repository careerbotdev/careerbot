import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { selfHosted } from "./allowlist";
import { mutation } from "./functions";

// careerbot.dev's operators: the people who run it, with the admin screen (/settings?section=people) and its
// functions (admin*.ts). Only on careerbot.dev: a self-hosted copy has its owner (account.ts) instead.
// Roles: owner (full access + operator management + platform keys + delete), admin (plans, sign-ups, people),
// support (read, notes, invites, waitlist, email verification, force sign-out, bounded comp credit).

export type OperatorRole = "owner" | "admin" | "support";
const ROLE_RANK: Record<OperatorRole, number> = { support: 1, admin: 2, owner: 3 };
export const NOT_OPERATOR = "Only CareerBot’s operators can do that.";
export const NEED_HIGHER_ROLE = "That action requires a higher operator role.";

export async function operatorRow(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("operators").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
}

// The signed-in operator, or a refusal. Every admin function starts with it.
export async function requireOperator(ctx: QueryCtx, minRole: OperatorRole = "support"): Promise<{ userId: Id<"users">; role: OperatorRole }> {
  const userId = await getAuthUserId(ctx);
  const row = !selfHosted() && userId ? await operatorRow(ctx, userId) : null;
  if (!userId || !row) throw new ConvexError(NOT_OPERATOR);
  if (ROLE_RANK[row.role] < ROLE_RANK[minRole]) throw new ConvexError(NEED_HIGHER_ROLE);
  return { userId, role: row.role };
}

export const requireOwner = (ctx: QueryCtx) => requireOperator(ctx, "owner");

// Whether the signed-in person is an operator, so the app can offer Admin.
export const isOperator = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    return !selfHosted() && !!userId && !!(await operatorRow(ctx, userId));
  },
});

// Signed-in operator identity and role for role-aware UI controls.
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const row = !selfHosted() && userId ? await operatorRow(ctx, userId) : null;
    return { isOperator: !!row, role: (row?.role ?? null) as OperatorRole | null, userId: row ? userId : null };
  },
});

async function ownerCount(ctx: QueryCtx) {
  return (await ctx.db.query("operators").collect()).filter((o) => o.role === "owner").length;
}

// Owner-only in-app role management: grant, change, or revoke an operator role with last-owner & self guards.
export const setRole = mutation({
  args: {
    userId: v.id("users"),
    role: v.union(v.literal("owner"), v.literal("admin"), v.literal("support"), v.null()),
  },
  handler: async (ctx, { userId: targetId, role }) => {
    const { userId: actorId } = await requireOwner(ctx);
    if (targetId === actorId && role !== "owner") throw new ConvexError("You can’t demote or revoke your own owner access.");
    const target = await ctx.db.get(targetId);
    if (!target) throw new ConvexError("No such person.");
    const existing = await operatorRow(ctx, targetId);
    if (existing?.role === "owner" && role !== "owner" && (await ownerCount(ctx)) <= 1) {
      throw new ConvexError("Keep at least one owner.");
    }
    const before = existing?.role ?? "none";
    const after = role ?? "none";
    if (before === after) return;
    if (role === null) {
      if (existing) await ctx.db.delete(existing._id);
    } else if (existing) {
      await ctx.db.patch(existing._id, { role });
    } else {
      await ctx.db.insert("operators", { userId: targetId, role });
    }
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      by: actorId,
      action: "operatorRoleChanged",
      email: target.email ?? target.name ?? "",
      userId: targetId,
      detail: `${before} → ${after}`,
    });
  },
});

async function userByEmail(ctx: MutationCtx, email: string) {
  const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email.trim().toLowerCase())).first();
  if (!user) throw new Error(`No one has signed in as ${email}.`);
  return user;
}

// npx convex run operators:grant '{"email":"…","role":"owner"}': makes someone who has signed in an operator.
export const grant = internalMutation({
  args: { email: v.string(), role: v.optional(v.union(v.literal("owner"), v.literal("admin"), v.literal("support"))) },
  handler: async (ctx, { email, role = "owner" }) => {
    const user = await userByEmail(ctx, email);
    const existing = await operatorRow(ctx, user._id);
    const before = existing?.role ?? "none";
    if (existing) await ctx.db.patch(existing._id, { role });
    else await ctx.db.insert("operators", { userId: user._id, role });
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      action: "operatorRoleChanged",
      email: user.email ?? email.trim().toLowerCase(),
      userId: user._id,
      detail: `${before} → ${role} (CLI)`,
    });
  },
});

// npx convex run operators:revoke '{"email":"…"}': takes it away (refuses removing the last owner).
export const revoke = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const user = await userByEmail(ctx, email);
    const row = await operatorRow(ctx, user._id);
    if (!row) return;
    if (row.role === "owner" && (await ownerCount(ctx)) <= 1) throw new Error("Cannot revoke the last owner.");
    await ctx.db.delete(row._id);
    await ctx.db.insert("adminLog", {
      at: Date.now(),
      action: "operatorRoleChanged",
      email: user.email ?? email.trim().toLowerCase(),
      userId: user._id,
      detail: `${row.role} → none (CLI)`,
    });
  },
});
