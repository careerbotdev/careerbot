import GitHub, { type GitHubProfile } from "@auth/core/providers/github";
import Google, { type GoogleProfile } from "@auth/core/providers/google";
import type { User } from "@auth/core/types";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { convexAuth } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { passwords } from "./account";
import { assertAllowed, selfHosted } from "./allowlist";
import { sendOnce, siteUrl } from "./email";
import { welcomeEmail } from "./emailMessages";
import { reach } from "./funnel";
import { admit, applyInvite, applySignup, hasWorkspace } from "./invites";
import { TERMS_VERSION } from "./terms";
import { ensureWorkspace } from "./workspaces";

// Where sign-in may send someone back to: a path on the site (SITE_URL), the site itself, or another origin listed in
// AUTH_REDIRECT_ORIGINS (comma-separated, e.g. http://localhost:3000, so local work can share the dev deployment that
// dev.careerbot.dev uses). Anything else is refused, as Convex Auth's own check does.
function configuredOrigin(value: string) {
  const address = value.trim();
  if (!/^https?:\/\/[^\s\\/?#@]+\/?$/i.test(address)) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

export function redirectBack(redirectTo: string) {
  const site = configuredOrigin(process.env.SITE_URL ?? "");
  if (!site || /[\\\r\n\t]/.test(redirectTo) || redirectTo.startsWith("//")) throw new Error("Invalid redirectTo");
  if (redirectTo.startsWith("?") || redirectTo.startsWith("/")) return `${site}${redirectTo}`;
  if (!/^https?:\/\/[^\s/\\?#@]+(?:[/?#]|$)/i.test(redirectTo)) throw new Error("Invalid redirectTo");
  const target = new URL(redirectTo);
  if (target.origin === site || (process.env.AUTH_REDIRECT_ORIGINS ?? "").split(",").some((o) => configuredOrigin(o) === target.origin)) return target.href;
  throw new Error("Invalid redirectTo");
}

// The ways to sign in. Google and GitHub are each on when their keys are in the Convex deployment's environment
// (AUTH_GITHUB_ID and AUTH_GITHUB_SECRET; AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET), so a copy someone runs themselves
// offers only what they set up. Username and password is on for a self-hosted copy (CAREERBOT_MODE=self-hosted;
// account.ts), and never on careerbot.dev.
export type SignInMethod = "password" | "google" | "github";
const METHOD_KEYS: Record<"google" | "github", string[]> = {
  google: ["AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"],
  github: ["AUTH_GITHUB_ID", "AUTH_GITHUB_SECRET"],
};

// Whether the email someone signs in with is verified, so it's marked (users.emailVerificationTime): CareerBot's AI
// without a card on file needs it (plan.allowanceOf). Google says so for its account's email. GitHub's own profile
// doesn't, so its list of the person's emails is read: the profile's public email when it's there, else the primary
// one, verified when GitHub says that address is.
type GitHubEmail = { email: string; primary: boolean; verified: boolean };
export function githubEmail(publicEmail: string | null, emails: GitHubEmail[]): { email: string | null; verified: boolean } {
  const chosen = emails.find((e) => e.email === publicEmail) ?? emails.find((e) => e.primary);
  return chosen ? { email: chosen.email, verified: chosen.verified } : { email: publicEmail, verified: false };
}

// What Google gives, with whether its email is verified. Built before it's returned, as Convex Auth reads emailVerified
// from what the profile returns and Auth.js's User type doesn't name it.
const google = Google({
  profile: (p: GoogleProfile) => {
    const user = { id: p.sub, name: p.name, email: p.email, image: p.picture, emailVerified: p.email_verified === true };
    return user as User;
  },
});

const github = GitHub({
  userinfo: {
    url: "https://api.github.com/user",
    async request({ tokens }: { tokens: { access_token?: string } }) {
      const headers = { Authorization: `Bearer ${tokens.access_token}`, "User-Agent": "CareerBot" };
      const profile = (await (await fetch("https://api.github.com/user", { headers })).json()) as GitHubProfile;
      const res = await fetch("https://api.github.com/user/emails", { headers }).catch(() => null);
      const emails = res?.ok ? ((await res.json()) as GitHubEmail[]) : [];
      const { email, verified } = githubEmail(profile.email, Array.isArray(emails) ? emails : []);
      return { ...profile, email, email_verified: verified };
    },
  },
  profile: (p: GitHubProfile & { email_verified?: boolean }) => {
    const user = { id: String(p.id), name: p.name ?? p.login, email: p.email, image: p.avatar_url, emailVerified: p.email_verified === true };
    return user as User;
  },
});

// The demo (demo.ts): signs a visitor in at once as the demo's shared, made-up person, with no account and nothing to
// type. It works only where a workspace is marked demo, so production, which has none, refuses it. Not offered on the
// sign-in screen (signInMethods): the demo's own page calls it.
const demo = ConvexCredentials<DataModel>({
  id: "demo",
  authorize: async (_params, ctx) => {
    const found = await ctx.runQuery(internal.demo.signInUser, {});
    if ("kind" in found) throw new ConvexError(found);
    return { userId: found.userId };
  },
});

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [github, google, passwords, demo],
  callbacks: {
    redirect: async ({ redirectTo }) => redirectBack(redirectTo),
    // careerbot.dev: invited people and those who already have a workspace (invites.ts), or anyone while sign-ups are
    // open (a new workspace of someone uninvited starts on a public plan: applySignup); a self-hosted copy: its
    // allowlist and password accounts (allowlist.ts).
    beforeSessionCreation: async (ctx, { userId }) => {
      await (selfHosted() ? assertAllowed(ctx, userId) : admit(ctx, userId));
      const isNew = !(await hasWorkspace(ctx, userId));
      const workspaceId = await ensureWorkspace(ctx, userId);
      if (!selfHosted()) await applyInvite(ctx, userId, workspaceId);
      if (!selfHosted() && isNew) await applySignup(ctx, userId, workspaceId);
      if (isNew) await reach(ctx, workspaceId, "signedUp");
      // A new workspace's person is welcomed once (where email is set up: careerbot.dev, or a copy that set it up).
      const to = isNew ? (await ctx.db.get(userId))?.email : undefined;
      if (to) await sendOnce(ctx, `welcome:${workspaceId}`, { to, kind: "welcome", ...welcomeEmail(siteUrl()) });
      const now = Date.now();
      const workspace = await ctx.db.get(workspaceId);
      const user = await ctx.db.get(userId);
      const recordTerms = !selfHosted() && !workspace?.demo && user?.termsAcceptedVersion !== TERMS_VERSION;
      await ctx.db.patch(userId, {
        lastSignInAt: now,
        ...(recordTerms ? { termsAcceptedVersion: TERMS_VERSION, termsAcceptedAt: now } : {}),
      });
    },
  },
});

// The sign-in screen's ways in: the methods this deployment has set up, read when asked so a changed key counts at once.
export const signInMethods = query({
  args: {},
  handler: async (): Promise<SignInMethod[]> => [
    ...(selfHosted() ? (["password"] as const) : []),
    ...(Object.keys(METHOD_KEYS) as (keyof typeof METHOD_KEYS)[]).filter((m) => METHOD_KEYS[m].every((key) => !!process.env[key]?.trim())),
  ],
});
