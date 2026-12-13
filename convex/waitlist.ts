import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, httpAction, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { canSend, sendOnce, siteUrl } from "./email";
import { openingEmail, type Price } from "./emailMessages";
import { action, mutation } from "./functions";
import { requireOperator } from "./operators";
import { platformRow } from "./plan";
import { digest, sameSignature } from "./secretBox";
import { hasAccount } from "./invites";

// The waitlist on the public website (careerbot.dev): anyone, signed out, can leave an email to hear when CareerBot
// opens up. The list is stored for the operator to read (waitlist:list, and Settings, Sign-ups) and to remove someone
// who asks (waitlist:remove), as the privacy page promises. It sends one email, once: when sign-ups are open, the
// operator emails the waitlist from Sign-ups (emailOpening) that the hosted version is open, a page of entries at a time
// (openingPage), once per entry (claimed as waitlist:<entry>, email.sendOnce; emailedAt once it went), leaving out
// anyone already invited or with an account. Each email has a
// link to be taken off the list (/waitlist/unsubscribe, signed with a keyed digest of the entry so it can't be guessed),
// also offered to mail apps as one-click unsubscribe (List-Unsubscribe).

const MAX_EMAIL = 254;
const MAX_SOURCE = 64;
// A flood guard for the whole site: at most this many joins in any ten minutes.
const FLOOD_LIMIT = 200;
const FLOOD_WINDOW_MS = 10 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
// Entries read per page of the opening email.
const PAGE = 100;
export const UNSUBSCRIBE_PATH = "/waitlist/unsubscribe";

export const join = mutation({
  args: { email: v.string(), source: v.optional(v.string()), website: v.optional(v.string()) },
  handler: async (ctx, { email, source, website }) => {
    // A hidden field people never see: a bot fills it in, and is told it worked.
    if (website?.trim()) return { ok: true as const };
    const address = email.trim().toLowerCase();
    if (address.length > MAX_EMAIL || !EMAIL.test(address)) throw new ConvexError("That doesn't look like an email address.");
    const now = Date.now();
    const recent = await ctx.db.query("waitlist").withIndex("by_at", (q) => q.gt("at", now - FLOOD_WINDOW_MS)).take(FLOOD_LIMIT);
    if (recent.length >= FLOOD_LIMIT) throw new ConvexError("Too many sign-ups right now. Try again in a few minutes.");
    // Already on the list: the same answer, so the form never says who has joined.
    if (await ctx.db.query("waitlist").withIndex("by_email", (q) => q.eq("email", address)).first()) return { ok: true as const };
    const from = source?.trim().slice(0, MAX_SOURCE);
    await ctx.db.insert("waitlist", { email: address, at: now, ...(from ? { source: from } : {}) });
    return { ok: true as const };
  },
});

// npx convex run waitlist:list. Pass the returned cursor to continue, until it is null.
export const list = internalQuery({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("waitlist").withIndex("by_at").order("desc").paginate({ cursor: cursor ?? null, numItems: PAGE });
    return { rows: page.page.map((r) => ({ email: r.email, at: r.at, source: r.source ?? null })), cursor: page.isDone ? null : page.continueCursor };
  },
});

// Takes an address off the list, however it was typed. For the operator: npx convex run waitlist:remove.
export const remove = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const row = await ctx.db.query("waitlist").withIndex("by_email", (q) => q.eq("email", email.trim().toLowerCase())).first();
    if (row) await ctx.db.delete(row._id);
    return { removed: !!row };
  },
});

// Operator UI removal (fulfills Privacy Policy removal on request without needing the CLI).
export const removeEntry = mutation({
  args: { id: v.id("waitlist") },
  handler: async (ctx, { id }) => {
    const { userId } = await requireOperator(ctx, "support");
    const row = await ctx.db.get(id);
    if (!row) return { removed: false };
    await ctx.db.delete(id);
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "waitlistRemoved", email: row.email });
    return { removed: true };
  },
});

// Operator note on a waitlist entry.
export const updateNote = mutation({
  args: { id: v.id("waitlist"), note: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, note }) => {
    const { userId } = await requireOperator(ctx, "support");
    const row = await ctx.db.get(id);
    if (!row) throw new ConvexError("That waitlist entry is gone.");
    const trimmed = note?.trim() || undefined;
    await ctx.db.patch(id, { note: trimmed });
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "waitlistNoteUpdated", email: row.email, ...(trimmed ? { detail: trimmed } : {}) });
  },
});

// ─── The opening email ──────────────────────────────────────────────────────────────────────────────────────────────

// The claim of an entry's opening email (email.sendOnce): pending while it's being sent, then sent or failed.
const claimKey = (id: Id<"waitlist">) => `waitlist:${id}`;
const claimOf = (ctx: QueryCtx, id: Id<"waitlist">) => ctx.db.query("emailOnce").withIndex("by_key", (q) => q.eq("key", claimKey(id))).unique();

// Recheck this when claiming the email, not just when counting the list.
async function eligible(ctx: QueryCtx, email: string) {
  if (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).first()) return false;
  try {
    return !(await hasAccount(ctx, email));
  } catch {
    // Ambiguous duplicate-account email: treat as ineligible rather than halting the rest of the waitlist.
    return false;
  }
}

type Counts = { waiting: number; emailed: number; sending: number; failed: number; lastEmailedAt: number | null };
const empty: Counts = { waiting: 0, emailed: 0, sending: 0, failed: 0, lastEmailedAt: null };
export const openingCounts = internalQuery({
  args: { cursor: v.union(v.null(), v.string()), through: v.number() },
  handler: async (ctx, { cursor, through }) => {
    await requireOperator(ctx);
    const page = await ctx.db.query("waitlist").withIndex("by_at", (q) => q.lte("at", through)).paginate({ cursor, numItems: PAGE });
    const counts = { ...empty };
    for (const row of page.page) {
      if (row.emailedAt !== undefined) {
        counts.emailed++;
        counts.lastEmailedAt = Math.max(counts.lastEmailedAt ?? 0, row.emailedAt);
        continue;
      }
      const claim = await claimOf(ctx, row._id);
      if (claim?.status === "pending") counts.sending++;
      else if (claim?.status === "failed") counts.failed++;
      else if (!claim && await eligible(ctx, row.email)) counts.waiting++;
    }
    return { counts, cursor: page.isDone ? null : page.continueCursor };
  },
});

// Do not subscribe to every recipient and rerun a whole page on each delivery. Only an operator asking
// for an opening preview or confirming it reads the counts, one transaction per page.
async function openingAt(ctx: ActionCtx, through: number): Promise<Counts> {
  const totals = { ...empty };
  let cursor: string | null = null;
  do {
    const page: { counts: Counts; cursor: string | null } = await ctx.runQuery(internal.waitlist.openingCounts, { cursor, through });
    for (const key of ["waiting", "emailed", "sending", "failed"] as const) totals[key] += page.counts[key];
    if (page.counts.lastEmailedAt !== null) totals.lastEmailedAt = Math.max(totals.lastEmailedAt ?? 0, page.counts.lastEmailedAt);
    cursor = page.cursor;
  } while (cursor);
  return totals;
}

export const opening = action({
  args: {},
  handler: async (ctx) => {
    const through = Date.now();
    return { ...await openingAt(ctx, through), through };
  },
});

// Find the price once per mailing, not for every page of recipients.
const monthly = (p: Price) => p.interval === "year" ? p.cents / 12 : p.cents;
export const pricePage = internalQuery({
  args: { cursor: v.union(v.null(), v.string()) },
  handler: async (ctx, { cursor }) => {
    await checkOpen(ctx);
    const page = await ctx.db.query("plans").paginate({ cursor, numItems: PAGE, maximumBytesRead: 2 * 1024 * 1024 });
    let price: Price | null = null;
    for (const p of page.page) {
      if (p.visibility === "public" && !p.archived && p.price && (!price || monthly(p.price) < monthly(price))) {
        price = { cents: p.price.cents, interval: p.price.interval };
      }
    }
    return { price, cursor: page.isDone ? null : page.continueCursor };
  },
});

async function checkOpen(ctx: QueryCtx) {
  const { userId } = await requireOperator(ctx);
  if ((await platformRow(ctx))?.signups !== "open") throw new ConvexError("Open sign-ups first, so the people you email can sign up.");
  if (!canSend()) throw new ConvexError("Email isn’t set up on this deployment.");
  return userId;
}

export const emailOpening = action({
  args: { through: v.number() },
  handler: async (ctx, args): Promise<{ waiting: number }> => {
    const through = Math.min(args.through, Date.now());
    let cursor: string | null = null;
    let fromPrice: Price | null = null;
    do {
      const page: { price: Price | null; cursor: string | null } = await ctx.runQuery(internal.waitlist.pricePage, { cursor });
      if (page.price && (!fromPrice || monthly(page.price) < monthly(fromPrice))) fromPrice = page.price;
      cursor = page.cursor;
    } while (cursor);
    const { waiting } = await openingAt(ctx, through);
    if (!waiting) throw new ConvexError("No one on the waitlist is still to be emailed.");
    await ctx.runMutation(internal.waitlist.beginOpening, { through, fromPrice, waiting });
    return { waiting };
  },
});

const fromPriceArg = v.union(v.null(), v.object({ cents: v.number(), interval: v.union(v.literal("month"), v.literal("year")) }));
export const beginOpening = internalMutation({
  args: { through: v.number(), fromPrice: fromPriceArg, waiting: v.number() },
  handler: async (ctx, { through, fromPrice, waiting }) => {
    const userId = await checkOpen(ctx);
    await ctx.scheduler.runAfter(0, internal.waitlist.openingPage, { through, fromPrice });
    await ctx.db.insert("adminLog", { at: Date.now(), by: userId, action: "waitlistEmailed", email: "", detail: `${waiting} eligible when requested` });
  },
});

// The signed unsubscribe link of an entry: its id and a keyed digest of it (secretBox.digest), so no one can make one.
const tokenFor = (id: string) => digest("waitlist unsubscribe", id);
export const unsubscribeUrl = async (id: Id<"waitlist">) =>
  `${(process.env.CONVEX_SITE_URL ?? "").replace(/\/$/, "")}${UNSUBSCRIBE_PATH}?id=${encodeURIComponent(id)}&token=${await tokenFor(id)}`;

// One page of the waitlist: each entry still to be emailed is claimed and its email sent (emailedAt is set once it
// went, email.settle); then the next page.
export const openingPage = internalMutation({
  args: { cursor: v.optional(v.string()), through: v.optional(v.number()), fromPrice: v.optional(fromPriceArg) },
  handler: async (ctx, { cursor, through = Date.now(), fromPrice = null }) => {
    if ((await platformRow(ctx))?.signups !== "open" || !canSend()) return;
    const page = await ctx.db.query("waitlist").withIndex("by_at", (q) => q.lte("at", through)).paginate({ cursor: cursor ?? null, numItems: PAGE });
    const site = siteUrl();
    for (const row of page.page) {
      if (row.emailedAt !== undefined || !(await eligible(ctx, row.email))) continue;
      const url = await unsubscribeUrl(row._id);
      const email = {
        to: row.email,
        kind: "waitlist" as const,
        ...openingEmail(site, { fromPrice, unsubscribeUrl: url }),
        headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      };
      await sendOnce(ctx, claimKey(row._id), email, { waitlist: row._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.waitlist.openingPage, { cursor: page.continueCursor, through, fromPrice });
  },
});

// ─── Unsubscribe ────────────────────────────────────────────────────────────────────────────────────────────────────

export const unsubscribe = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const entry = ctx.db.normalizeId("waitlist", id);
    if (entry && (await ctx.db.get(entry))) await ctx.db.delete(entry);
  },
});

const answerPage = (title: string, line: string, status: number, action?: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>${title}</title><style>body{margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;background:#F4F5F5;color:#15171A}main{max-width:560px;margin:64px auto;padding:0 16px}h1{font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.01em;margin:0 0 12px}p{font-size:15px;line-height:22px;margin:0}button{margin-top:20px;font:inherit;font-size:15px;line-height:20px;font-weight:600;background:#FFBA08;color:#15171A;border:0;border-radius:2px;padding:12px 18px;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#15171A;color:#FFFFFF}}</style></head><body><main><h1>${title}</h1><p>${line}</p>${action ? `<form method="post" action="${action}"><button type="submit">Remove me</button></form>` : ""}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

// The link in the opening email (GET) only asks, so a mail scanner opening it changes nothing: a page with Remove me,
// which posts back. Removing takes a POST: that button, or mail apps' one-click unsubscribe. With a valid token the
// entry leaves the waitlist; asked again, it says the same.
export const unsubscribeRoute = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const token = url.searchParams.get("token") ?? "";
  const valid = !!id && token.length === 64 && url.searchParams.getAll("id").length === 1 && url.searchParams.getAll("token").length === 1 && sameSignature(await tokenFor(id), token);
  if (!valid) return answerPage("This link doesn’t work", "Write to team@careerbot.dev and we’ll take you off the waitlist.", 400);
  if (request.method !== "POST") return answerPage("Leave the waitlist?", "You won’t get CareerBot’s email about the hosted version opening.", 200, `${url.pathname}?id=${encodeURIComponent(id)}&amp;token=${encodeURIComponent(token)}`);
  await ctx.runMutation(internal.waitlist.unsubscribe, { id });
  const fromMailApp = (await request.text().catch(() => "")).includes("List-Unsubscribe=One-Click");
  return fromMailApp ? new Response("ok") : answerPage("You’re off the waitlist", "We won’t email you about CareerBot again.", 200);
});
