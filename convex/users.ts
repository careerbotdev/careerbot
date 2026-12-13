import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import { query } from "./_generated/server";
import { selfHosted } from "./allowlist";
import { mutation } from "./functions";
import { TERMS_VERSION } from "./terms";

// Who's signed in, and how (the provider of their sign-in account: "google", "github" or "password"); on a self-hosted
// copy, their username and whether they're its owner (account.ts). On hosted careerbot.dev, also whether they have
// accepted the current Terms of Service (TERMS_VERSION).
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    const account = await ctx.db
      .query("authAccounts")
      .withIndex("userIdAndProvider", (q) => q.eq("userId", userId))
      .first();
    const membership = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    const workspace = membership ? await ctx.db.get(membership.workspaceId) : null;
    const isDemo = !!workspace?.demo;
    return (
      user && {
        name: user.name ?? null,
        email: user.email ?? null,
        provider: account?.provider ?? null,
        username: user.username ?? null,
        owner: !!user.owner,
        termsAcceptedVersion: user.termsAcceptedVersion ?? null,
        termsAcceptedAt: user.termsAcceptedAt ?? null,
        needsTermsAcceptance: !selfHosted() && !isDemo && user.termsAcceptedVersion !== TERMS_VERSION,
      }
    );
  },
});

// Records the signed-in person's acceptance of the current Terms of Service (cb-3yp.5).
export const acceptTerms = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first.");
    const now = Date.now();
    await ctx.db.patch(userId, { termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: now });
    return { version: TERMS_VERSION, at: now };
  },
});
