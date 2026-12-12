import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { FUNNEL_STEPS, type FunnelStep } from "./schema";

// Sign-up to a first pursuit, measured, so an operator sees where people stop (Settings, Sign-ups; adminPeople.funnel):
// when each workspace first reached each step (FUNNEL_STEPS), recorded once, where the step happens: signing up
// (auth.ts), choosing a plan and Stripe's checkout opening (stripe.checkout), its payment or trial in place
// (stripe.applySubscription), a first story with words in it (narratives.ts), a first fact approved (tallies.ts), a first
// resume written (resume.ts) and a first pursuit started (pursuits.ts). Only when, never what.

export async function reach(ctx: MutationCtx, workspaceId: Id<"workspaces">, step: FunnelStep, at = Date.now()) {
  if (await ctx.db.query("funnel").withIndex("by_workspace_step", (q) => q.eq("workspaceId", workspaceId).eq("step", step)).first()) return;
  await ctx.db.insert("funnel", { workspaceId, step, at });
}

export const reached = internalMutation({
  args: { workspaceId: v.id("workspaces"), step: v.union(...FUNNEL_STEPS.map((s) => v.literal(s))) },
  handler: (ctx, { workspaceId, step }) => reach(ctx, workspaceId, step),
});

// Workspaces gone through per run of the backfill.
const PAGE = 50;

// npx convex run funnel:backfill: the steps workspaces from before the funnel was kept had already reached, from what
// they hold (when the workspace was made, its paid subscription, its first story, approved fact, resume and pursuit),
// a page of workspaces at a time. Choosing a plan and the checkout opening weren't kept, so they aren't filled in.
// Safe to run again: a step already recorded stays as it is.
export const backfill = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("workspaces").paginate({ cursor: cursor ?? null, numItems: PAGE });
    for (const w of page.page) {
      if (w.demo) continue;
      await reach(ctx, w._id, "signedUp", w._creationTime);
      const sub = await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", w._id)).unique();
      if (sub?.stripe?.subscriptionId) await reach(ctx, w._id, "paid", sub.at);
      const stories = await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", w._id).eq("kind", "career")).collect();
      const story = stories.filter((n) => n.body.trim()).sort((a, b) => a._creationTime - b._creationTime)[0];
      if (story) await reach(ctx, w._id, "firstStory", story._creationTime);
      const facts = await ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", w._id).eq("kind", "fact").eq("status", "approved")).collect();
      if (facts.length) await reach(ctx, w._id, "firstFact", Math.min(...facts.map((f) => f.at)));
      const resume = await ctx.db.query("resumes").withIndex("by_workspace", (q) => q.eq("workspaceId", w._id)).first();
      if (resume) await reach(ctx, w._id, "firstResume", resume._creationTime);
      const pursuits = await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", w._id)).collect();
      if (pursuits.length) await reach(ctx, w._id, "firstPursuit", Math.min(...pursuits.map((p) => p.at)));
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.funnel.backfill, { cursor: page.continueCursor });
  },
});
