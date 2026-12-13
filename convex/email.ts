import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import type { RenderedEmail } from "./emailLayout";
import { requireOperator } from "./operators";
import { platformRow } from "./plan";
import { type EmailKind, emailKind } from "./schema";

// Email from careerbot.dev (invites, a test, the waitlist's one email, notices, and the emails about someone's own
// account and plan), sent through Cloudflare's Email Service (its REST API; careerbot.dev is onboarded for sending, its
// SPF, DKIM and DMARC records added by Cloudflare). From the address and name an operator set in Settings, Platform
// (else CareerBot <hello@careerbot.dev>), with replies to theirs. Every email is made in one layout (emailLayout.ts)
// from its words (emailMessages.ts), and every send is logged (emails), sent or failed with why.
//
// CLOUDFLARE_EMAIL_API_TOKEN (an API token that may send email) and CLOUDFLARE_ACCOUNT_ID come from the deployment's
// environment (Sigillo, scripts/sync-convex-env.sh): infrastructure, not something an operator changes. Without them,
// nothing is sent: an operator's send says email isn't set up, and the emails CareerBot sends on its own aren't tried.

const DEFAULT_FROM = { fromAddress: "hello@careerbot.dev", fromName: "CareerBot" };

export const canSend = () => !!(process.env.CLOUDFLARE_EMAIL_API_TOKEN?.trim() && process.env.CLOUDFLARE_ACCOUNT_ID?.trim());

// Where the emails' links and logo point: the deployment's site.
export const siteUrl = () => (process.env.SITE_URL || "https://careerbot.dev").replace(/\/$/, "");

// The email of a workspace's person, for the emails about their own account and plan.
export async function workspaceEmail(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const member = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).first();
  return (member && (await ctx.db.get(member.userId))?.email) || null;
}

export const sender = internalQuery({
  args: {},
  handler: async (ctx) => ({ ...DEFAULT_FROM, ...((await platformRow(ctx))?.email ?? {}) }),
});

export const log = internalMutation({
  args: { to: v.string(), kind: emailKind, subject: v.string(), error: v.optional(v.string()), by: v.optional(v.id("users")) },
  handler: async (ctx, { error, ...row }) => {
    await ctx.db.insert("emails", { ...row, status: error ? "failed" : "sent", ...(error ? { error } : {}), at: Date.now() });
  },
});

// headers: extra headers Cloudflare passes on (List-Unsubscribe and List-Unsubscribe-Post, for the waitlist's email).
export type Email = RenderedEmail & { to: string; kind: EmailKind; by?: Id<"users">; headers?: Record<string, string> };

// One try at sending, not logged: why it wasn't sent (null when it was), and whether trying again later could work
// (Cloudflare unreachable, rate-limited or failing on its side: 429 or 5xx). A bounce or another 4xx won't change.
async function trySend(ctx: ActionCtx, email: Email): Promise<{ error: string | null; transient: boolean }> {
  const token = process.env.CLOUDFLARE_EMAIL_API_TOKEN?.trim();
  const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !account) return { error: "Email isn’t set up on this deployment.", transient: false };
  const from = await ctx.runQuery(internal.email.sender, {});
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: `${from.fromName} <${from.fromAddress}>`,
      to: [email.to],
      ...(from.replyTo ? { reply_to: from.replyTo } : {}),
      subject: email.subject,
      text: email.text,
      html: email.html,
      ...(email.headers ? { headers: email.headers } : {}),
    }),
  }).catch((e: unknown) => ({ ok: false, status: 0, json: async () => ({ errors: [{ message: String(e) }] }) }) as unknown as Response);
  const body = (await res.json().catch(() => ({}))) as { success?: boolean; errors?: { message?: string }[]; result?: { permanent_bounces?: string[] } };
  if (!res.ok || !body.success) return { error: body.errors?.[0]?.message ?? `Cloudflare returned ${res.status}.`, transient: res.status === 0 || res.status === 429 || res.status >= 500 };
  if (body.result?.permanent_bounces?.length) return { error: "The address bounced.", transient: false };
  return { error: null, transient: false };
}

const logged = (email: Email, error: string | null) => ({ to: email.to, kind: email.kind, subject: email.subject, ...(error ? { error } : {}), ...(email.by ? { by: email.by } : {}) });

// Sends one email an operator asked for (an invite, a test) and logs it: one try, so they see at once why it failed.
// Returns why it wasn't sent, or null when it was.
export async function sendEmail(ctx: ActionCtx, email: Email): Promise<string | null> {
  const { error } = await trySend(ctx, email);
  await ctx.runMutation(internal.email.log, logged(email, error));
  return error;
}

// How long to wait before each try again after a failure that may pass; then it's given up as failed.
export const RETRY_MS = [60_000, 10 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

// What a delivered email counts towards: the waitlist entry it went to (emailedAt), or the notice it was part of (sent).
const counts = v.optional(v.union(v.object({ waitlist: v.id("waitlist") }), v.object({ notice: v.id("notices") })));
type Counts = { waitlist: Id<"waitlist"> } | { notice: Id<"notices"> };

const emailArgs = {
  to: v.string(),
  kind: emailKind,
  subject: v.string(),
  html: v.string(),
  text: v.string(),
  by: v.optional(v.id("users")),
  headers: v.optional(v.record(v.string(), v.string())),
};

const claimOf = (ctx: QueryCtx, key: string) => ctx.db.query("emailOnce").withIndex("by_key", (q) => q.eq("key", key)).unique();

// Whether a claimed email still goes: its claim is pending, and a waitlist entry it's for is still on the list.
export const stillDue = internalQuery({
  args: { key: v.string(), counts },
  handler: async (ctx, { key, counts: c }) => {
    if ((await claimOf(ctx, key))?.status !== "pending") return false;
    return !(c && "waitlist" in c) || !!(await ctx.db.get(c.waitlist));
  },
});

// The end of a claimed email: sent (and counted where it counts) or failed with why, after its tries.
export const settle = internalMutation({
  args: { key: v.string(), sent: v.boolean(), error: v.optional(v.string()), attempts: v.number(), counts },
  handler: async (ctx, { key, sent, error, attempts, counts: c }) => {
    const claim = await claimOf(ctx, key);
    if (claim?.status !== "pending") return;
    await ctx.db.patch(claim._id, { status: sent ? "sent" : "failed", attempts, ...(error ? { error } : {}) });
    if (!sent || !c) return;
    if ("waitlist" in c) {
      if (await ctx.db.get(c.waitlist)) await ctx.db.patch(c.waitlist, { emailedAt: Date.now() });
    } else {
      const notice = await ctx.db.get(c.notice);
      if (notice) await ctx.db.patch(notice._id, { sent: notice.sent + 1 });
    }
  },
});

// One email made in a mutation, sent after it (sendLater, sendOnce). A failure that may pass is tried again after each
// of RETRY_MS, then given up; one that won't change isn't tried again. Logged once, sent or failed with why. A claimed
// email (key) goes only while its claim is pending, and settles it.
export const deliver = internalAction({
  args: { ...emailArgs, key: v.optional(v.string()), counts, attempt: v.optional(v.number()) },
  handler: async (ctx, { key, counts: c, attempt = 0, ...email }) => {
    if (key && !(await ctx.runQuery(internal.email.stillDue, { key, counts: c }))) {
      // Settled already (nothing changes), or the waitlist entry left the list before it went.
      await ctx.runMutation(internal.email.settle, { key, sent: false, error: "Taken off the waitlist before it went.", attempts: attempt });
      return;
    }
    const { error, transient } = await trySend(ctx, email);
    if (error && transient && attempt < RETRY_MS.length) {
      await ctx.scheduler.runAfter(RETRY_MS[attempt], internal.email.deliver, { ...email, ...(key ? { key } : {}), ...(c ? { counts: c } : {}), attempt: attempt + 1 });
      return;
    }
    await ctx.runMutation(internal.email.log, logged(email, error));
    if (key) await ctx.runMutation(internal.email.settle, { key, sent: !error, ...(error ? { error } : {}), attempts: attempt + 1, counts: c });
  },
});

// From a mutation: sends an email once that mutation is done, when email is set up here (else nothing is tried).
export async function sendLater(ctx: MutationCtx, email: Email) {
  if (!canSend()) return false;
  await ctx.scheduler.runAfter(0, internal.email.deliver, email);
  return true;
}

// An email that goes once per event (emailOnce): claims the key (pending) in the caller's transaction and sends it;
// the send marks it sent or failed (settle), and counts it where it counts only once it went. False when the key was
// claimed before, whatever came of it (a failed one isn't sent again on its own), or email isn't set up here (then
// nothing is claimed).
export async function sendOnce(ctx: MutationCtx, key: string, email: Email, c?: Counts) {
  if (!canSend()) return false;
  if (await claimOf(ctx, key)) return false;
  await ctx.db.insert("emailOnce", { key, status: "pending", attempts: 0, at: Date.now() });
  await ctx.scheduler.runAfter(0, internal.email.deliver, { ...email, key, ...(c ? { counts: c } : {}) });
  return true;
}

// The latest emails sent, for Settings, Platform (and per-user filter via by_to index).
export const recent = query({
  args: {
    search: v.optional(v.string()),
    status: v.optional(v.union(v.literal("all"), v.literal("sent"), v.literal("failed"))),
    to: v.optional(v.string()),
  },
  handler: async (ctx, { search, status = "all", to }) => {
    await requireOperator(ctx);
    const targetTo = to?.trim().toLowerCase();
    const raw = targetTo
      ? await ctx.db.query("emails").withIndex("by_to", (q) => q.eq("to", targetTo)).order("desc").take(100)
      : await ctx.db.query("emails").withIndex("by_at").order("desc").take(200);
    const q = search?.trim().toLowerCase() ?? "";
    const filtered = raw.filter((r) => {
      if (status !== "all" && r.status !== status) return false;
      if (q && ![r.to, r.subject, r.kind, r.error].some((s) => s?.toLowerCase().includes(q))) return false;
      return true;
    });
    return filtered.slice(0, 50).map((r) => ({ id: r._id, at: r.at, to: r.to, kind: r.kind, subject: r.subject, status: r.status, error: r.error ?? null }));
  },
});
