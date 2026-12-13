import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { action, mutation } from "./functions";
import { openrouterHeaders } from "./openrouterApp";
import { allowanceOf, PAYMENT_REQUIRED, planOf } from "./plan";
import { open, seal } from "./secretBox";
import { requireWorkspace } from "./workspaces";

// The only module that handles a workspace's OpenRouter key. The key is never returned to a client.

async function stored(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return ctx.db
    .query("apiKeys")
    .withIndex("by_workspace_service", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter"))
    .unique();
}

// What the settings screen may know: whether a key is set, and its last four characters.
export const status = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const row = await stored(ctx, workspaceId);
    return row ? { set: true as const, last4: row.last4, setAt: row.setAt } : { set: false as const };
  },
});

// Check the key with OpenRouter, then store it encrypted.
export const save = action({
  args: { key: v.string() },
  handler: async (ctx, { key }): Promise<{ ok: true } | { ok: false; message: string }> => {
    // Whose key it is first, so nobody signed out can have CareerBot try keys with OpenRouter.
    await ctx.runQuery(internal.workspaces.callerWorkspace, {});
    const trimmed = key.trim();
    if (!trimmed) return { ok: false, message: "Paste your OpenRouter key." };
    const res = await fetch("https://openrouter.ai/api/v1/key", { headers: openrouterHeaders({ Authorization: `Bearer ${trimmed}` }) });
    if (!res.ok) return { ok: false, message: "OpenRouter didn't accept that key." };
    await ctx.runMutation(internal.openrouterKey.store, { sealed: await seal(trimmed), last4: trimmed.slice(-4) });
    return { ok: true };
  },
});

export const store = internalMutation({
  args: { sealed: v.string(), last4: v.string() },
  handler: async (ctx, { sealed, last4 }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const allowance = await allowanceOf(ctx, workspaceId);
    if (allowance?.needsPayment) throw new ConvexError(PAYMENT_REQUIRED);
    if (allowance && (await planOf(ctx, workspaceId)).plan.ai.ownKey === "off") throw new ConvexError("Your plan doesn’t take your own OpenRouter key.");
    const row = await stored(ctx, workspaceId);
    const fields = { sealed, last4, setAt: Date.now() };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("apiKeys", { workspaceId, service: "openrouter", ...fields });
    // On careerbot.dev their own key takes CareerBot's allowance away (plan.ts): work paused for it picks up on their
    // own budget, and pauses again if that doesn't allow it.
    if (await allowanceOf(ctx, workspaceId)) await ctx.runMutation(internal.jobs.resumePaused, { workspaceId });
  },
});

export const remove = mutation({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const row = await stored(ctx, workspaceId);
    if (row) await ctx.db.delete(row._id);
    // On careerbot.dev, without a key of their own CareerBot's allowance applies again.
    if (row && (await allowanceOf(ctx, workspaceId))) await ctx.runMutation(internal.jobs.resumePaused, { workspaceId });
  },
});

export const sealedFor = internalQuery({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => (await stored(ctx, workspaceId))?.sealed ?? null,
});

// For server-side AI calls only (the metering wrapper). Returns null when the workspace has no key.
export async function openrouterKeyFor(
  ctx: { runQuery: (ref: typeof internal.openrouterKey.sealedFor, args: { workspaceId: Id<"workspaces"> }) => Promise<string | null> },
  workspaceId: Id<"workspaces">,
) {
  const sealed = await ctx.runQuery(internal.openrouterKey.sealedFor, { workspaceId });
  return sealed ? open(sealed) : null;
}
