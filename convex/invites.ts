import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import type { NotAllowed } from "./allowlist";
import { mutation } from "./functions";
import { builtInPlan, platformAiOn, platformRow } from "./plan";
import { suspended } from "./suspensions";

// careerbot.dev's invites and who may join. An operator invites an email (adminPeople.ts) on a plan, maybe with an
// allowance for them alone; the link (/invite/<token>) says what's included and offers Google and GitHub. Who else may
// sign in follows Sign-ups (platform.signups): invite only, a waitlist the operator lets people in from (both refuse
// anyone not invited, and the sign-in screen offers the waitlist), or open to anyone. Someone who already has a workspace
// always may. The first sign-in with an open invite uses it up (accepted) and starts them on its plan (applyInvite).
// Sent again, an invite gets a new link and 14 more days; withdrawn (revoked), it no longer lets anyone in. A
// self-hosted copy doesn't use invites (allowlist.ts).

export const INVITE_DAYS = 14;
const INVITE_MS = INVITE_DAYS * 24 * 60 * 60 * 1000;
const SIGNUP_FLOOD_LIMIT = 100;
const SIGNUP_FLOOD_WINDOW_MS = 10 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export const normalEmail = (email: string) => email.trim().toLowerCase();

export const newInviteToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
const newToken = newInviteToken;

// Where an invite stands now: an open one past its date has expired.
export type InviteState = "open" | "expired" | "accepted" | "revoked";
export const stateOf = (invite: Doc<"invites">, now = Date.now()): InviteState => (invite.status === "open" && invite.expiresAt <= now ? "expired" : invite.status);

export const inviteFor = (ctx: QueryCtx, email: string) => {
  const address = normalEmail(email);
  return address ? ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", address)).unique() : Promise.resolve(null);
};

// Invites an email, or invites it again (a new link and 14 more days) when it was invited before and isn't used yet.
// Refused for an email already used to sign up.
export async function openInvite(
  ctx: MutationCtx,
  email: string,
  invitedBy: Id<"users"> | undefined,
  offer: { planId?: Id<"plans">; allowanceUsd?: number; note?: string } = {},
) {
  const address = normalEmail(email);
  if (!EMAIL.test(address)) throw new ConvexError("That doesn’t look like an email address.");
  const existing = await inviteFor(ctx, address);
  if (existing?.status === "accepted") throw new ConvexError(`${address} already has an account.`);
  if (offer.allowanceUsd !== undefined && !(Number.isFinite(offer.allowanceUsd) && offer.allowanceUsd >= 0)) throw new ConvexError("An allowance is a dollar amount, 0 or more.");
  const note = offer.note?.trim() || undefined;
  const fields = {
    token: newToken(),
    status: "open" as const,
    expiresAt: Date.now() + INVITE_MS,
    ...("planId" in offer ? { planId: offer.planId } : {}),
    ...("allowanceUsd" in offer ? { allowanceUsd: offer.allowanceUsd } : {}),
    ...("note" in offer ? { note } : {}),
  };
  if (existing) {
    await ctx.db.patch(existing._id, fields);
    return { id: existing._id, token: fields.token, again: true };
  }
  const id = await ctx.db.insert("invites", { email: address, invitedBy, ...fields });
  return { id, token: fields.token, again: false };
}

// Single-use shareable link invite (no email required up front; recipient enters the email they'll sign in with
// before OAuth, locking the link once accepted).
export async function openLinkInvite(
  ctx: MutationCtx,
  invitedBy: Id<"users"> | undefined,
  offer: { label?: string; note?: string; planId?: Id<"plans">; allowanceUsd?: number } = {},
) {
  if (offer.allowanceUsd !== undefined && !(Number.isFinite(offer.allowanceUsd) && offer.allowanceUsd >= 0)) throw new ConvexError("An allowance is a dollar amount, 0 or more.");
  const token = newToken();
  const label = offer.label?.trim() || undefined;
  const note = offer.note?.trim() || undefined;
  const id = await ctx.db.insert("invites", {
    claimable: true,
    ...(label ? { label } : {}),
    ...(note ? { note } : {}),
    token,
    status: "open",
    expiresAt: Date.now() + INVITE_MS,
    invitedBy,
    ...(offer.planId ? { planId: offer.planId } : {}),
    ...(offer.allowanceUsd !== undefined ? { allowanceUsd: offer.allowanceUsd } : {}),
  });
  return { id, token };
}

// Who may sign in on careerbot.dev: someone not suspended who already has a workspace, or whose email has an open
// invite, which this sign-in uses up; anyone else too while sign-ups are open. Anyone else is refused with why
// (NotAllowed; "waitlist" when the waitlist is how people get in).
export async function admit(ctx: MutationCtx, userId: Id<"users">) {
  const user = await ctx.db.get(userId);
  const account = await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", userId)).first();
  const refuse = (reason: NotAllowed["reason"], message: string): never => {
    throw new ConvexError<NotAllowed>({ kind: "notAllowed", reason, message, email: user?.email ?? null, provider: account?.provider ?? null });
  };
  if (await suspended(ctx, userId)) refuse("suspended", "This account is suspended.");
  if (await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).first()) return;
  const invite = user?.email ? await inviteFor(ctx, user.email) : null;
  const state = invite && stateOf(invite);
  const signups = (await platformRow(ctx))?.signups ?? "invite";
  if ((!invite || state !== "open") && signups === "open") {
    const recent = await ctx.db.query("workspaces").order("desc").take(SIGNUP_FLOOD_LIMIT);
    const oldest = recent[SIGNUP_FLOOD_LIMIT - 1];
    if (oldest && oldest._creationTime > Date.now() - SIGNUP_FLOOD_WINDOW_MS)
      throw new ConvexError("Too many sign-ups right now. Try again in a few minutes.");
    return;
  }
  if (!invite || !state) return signups === "waitlist" ? refuse("waitlist", "CareerBot lets people in from its waitlist.") : refuse("notInvited", "This account isn't invited.");
  if (state === "open") {
    await ctx.db.patch(invite._id, { status: "accepted", acceptedUserId: userId, acceptedAt: Date.now() });
    return;
  }
  if (state === "accepted" && invite.acceptedUserId === userId) return;
  if (state === "expired") refuse("expired", "This account's invite has expired.");
  if (state === "revoked") refuse("revoked", "This account's invite was withdrawn.");
  refuse("used", "This account's invite was already used by another account.");
}

// A new workspace's plan from the invite it signed up with: its plan and an allowance set for them alone. Once, before
// the workspace has a plan of its own.
export async function applyInvite(ctx: MutationCtx, userId: Id<"users">, workspaceId: Id<"workspaces">) {
  const invite = await ctx.db.query("invites").withIndex("by_accepted_user", (q) => q.eq("acceptedUserId", userId)).first();
  if (!invite || (invite.planId === undefined && invite.allowanceUsd === undefined)) return;
  if (await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique()) return;
  await ctx.db.insert("subscriptions", {
    workspaceId,
    ...(invite.planId ? { planId: invite.planId } : {}),
    ...(invite.allowanceUsd !== undefined ? { allowanceUsd: invite.allowanceUsd } : {}),
    status: "active",
    at: Date.now(),
  });
}

// Whether someone already has a workspace (signing in, before it's made for a new account).
export const hasWorkspace = async (ctx: QueryCtx, userId: Id<"users">) => !!(await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).first());

// An address may have failed sign-ins as well as an account. Check memberships, not just the first sign-in.
// Keep even a 100-address mail page below 2,000 membership lookups; don't send when eligibility is unknown.
export async function hasAccount(ctx: QueryCtx, email: string) {
  const users = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).take(20);
  for (const user of users) if (await hasWorkspace(ctx, user._id)) return true;
  if (users.length === 20) throw new ConvexError(`Check duplicate sign-in accounts for ${email} first.`);
  return false;
}

// A new workspace of someone who signed up on their own (sign-ups open, no invite): uses platform.defaultPlanId when
// that plan is public and active, otherwise the first public plan on offer (never a private free beta plan), so paid
// plans wait for payment before AI runs. Nothing when no plan is public.
export async function applySignup(ctx: MutationCtx, userId: Id<"users">, workspaceId: Id<"workspaces">) {
  if (await ctx.db.query("invites").withIndex("by_accepted_user", (q) => q.eq("acceptedUserId", userId)).first()) return;
  if (await ctx.db.query("subscriptions").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique()) return;
  const platform = await platformRow(ctx);
  const def = platform?.defaultPlanId ? await ctx.db.get(platform.defaultPlanId) : null;
  const plan = def && def.visibility === "public" && !def.archived
    ? def
    : (await ctx.db.query("plans").withIndex("by_order").collect()).find((p) => p.visibility === "public" && !p.archived);
  if (plan) await ctx.db.insert("subscriptions", { workspaceId, planId: plan._id, status: "active", at: Date.now() });
}

// What an invite offers, as its page says it: the plan's name, the AI it includes each month (null without CareerBot's
// AI here), and its price (null: free).
export async function offerOf(ctx: QueryCtx, invite: { planId?: Id<"plans">; allowanceUsd?: number } | null) {
  const platform = await platformRow(ctx);
  const planId = invite?.planId ?? platform?.defaultPlanId;
  const plan = (planId ? await ctx.db.get(planId) : null) ?? builtInPlan();
  const on = !!(await platformAiOn(ctx));
  return { planName: plan.name, allowanceUsd: on && plan.ai.ownKey !== "required" ? (invite?.allowanceUsd ?? plan.ai.monthlyUsd) : null, price: plan.price };
}

// The invite page (/invite/<token>): where its invite stands, the email it's for and what it offers. A token that's no
// invite's, or was replaced by a newer link, reads as unknown.
export const lookup = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const invite = token ? await ctx.db.query("invites").withIndex("by_token", (q) => q.eq("token", token)).unique() : null;
    const offer = await offerOf(ctx, invite);
    const allowanceUsd = offer.allowanceUsd;
    if (!invite) return { state: "unknown" as const, email: null, claimable: false, expiresAt: null, allowanceUsd, offer };
    // The email only while the invite is open, for the page's greeting: a link that leaks later shows no address.
    const state = stateOf(invite);
    return { state, email: state === "open" ? (invite.email ?? null) : null, claimable: !!invite.claimable, expiresAt: invite.expiresAt, allowanceUsd, offer };
  },
});

// Claims an open shareable link invite for the email the recipient is about to sign in with, right before OAuth starts.
// Once OAuth finishes, admit() marks the invite accepted so the link cannot be claimed or reused again.
export const claim = mutation({
  args: { token: v.string(), email: v.string() },
  handler: async (ctx, { token, email }) => {
    const address = normalEmail(email);
    if (!EMAIL.test(address)) throw new ConvexError("That doesn’t look like an email address.");
    const invite = token ? await ctx.db.query("invites").withIndex("by_token", (q) => q.eq("token", token)).unique() : null;
    if (!invite || stateOf(invite) !== "open") throw new ConvexError("This invite link is no longer open.");
    if (!invite.claimable) {
      if (invite.email && normalEmail(invite.email) !== address) throw new ConvexError("This invite is for a different email address.");
      return { email: invite.email ?? address };
    }
    if (await hasAccount(ctx, address)) throw new ConvexError("That email already has an account. Sign in directly instead.");
    const clash = await inviteFor(ctx, address);
    if (clash && clash._id !== invite._id) {
      const clashState = stateOf(clash);
      if (clashState === "accepted") throw new ConvexError("That email already has an account. Sign in directly instead.");
      if (clashState === "open") throw new ConvexError("That email already has an open invite. Sign in with Google or GitHub directly.");
      // Expired or withdrawn invite for the same address: remove it so the unique email index stays clean.
      await ctx.db.delete(clash._id);
    }
    await ctx.db.patch(invite._id, { email: address });
    return { email: address };
  },
});

// npx convex run invites:fromAllowlist: carries SIGNUP_ALLOWLIST over to invites, once, when careerbot.dev moves to
// invites. An email someone already signed in with becomes a used invite of theirs; any other, an open invite (its link
// printed, to send). Emails already invited are left as they are. Each is logged (adminLog).
export const fromAllowlist = internalMutation({
  args: {},
  handler: async (ctx) => {
    const emails = [...new Set((process.env.SIGNUP_ALLOWLIST ?? "").split(",").map(normalEmail).filter(Boolean))];
    const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
    const carried: { email: string; state: "accepted" | "open" | "already invited"; link?: string }[] = [];
    for (const email of emails) {
      if (await inviteFor(ctx, email)) {
        carried.push({ email, state: "already invited" });
        continue;
      }
      const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).first();
      const now = Date.now();
      if (user) {
        await ctx.db.insert("invites", { email, token: newToken(), status: "accepted", expiresAt: now, acceptedUserId: user._id, acceptedAt: now });
        carried.push({ email, state: "accepted" });
      } else {
        const { token } = await openInvite(ctx, email, undefined);
        carried.push({ email, state: "open", link: `${site}/invite/${token}` });
      }
      await ctx.db.insert("adminLog", { at: now, action: "allowlistCarried", email, ...(user ? { userId: user._id } : {}) });
    }
    return carried;
  },
});
