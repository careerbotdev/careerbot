import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { TASTE_CHARS, TASTE_LIMIT } from "./tasteRules";
import { principles, sampleOf } from "./tasteSamples";
import { getInWorkspace, requireWorkspace } from "./workspaces";

type Preference = Doc<"tastePreferences">;

function preferencesOf(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  return ctx.db.query("tastePreferences").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).take(TASTE_LIMIT);
}

// The only projection for writers. Neither a sample, its label, nor an unconfirmed suggestion is writing input.
export async function tasteOf(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<string[]> {
  return (await preferencesOf(ctx, workspaceId)).filter((p) => p.on).map((p) => p.text);
}

// Translate only portable, enabled traits. No bullet lengths, tense rules, example text or layout outside Resumes.
function referenceKeys(ref: Doc<"styleReferences"> | null) {
  if (!ref?.brief) return [];
  const { judged, measured } = ref.brief;
  const keys: string[] = [];
  if (!ref.off?.includes("opening")) {
    if (judged.opening === "outcome") keys.push("results");
    if (judged.opening === "verb") keys.push("verbs");
    if (judged.opening === "number") keys.push("numbers");
  }
  if (judged.scopeDetail === "inline" && !ref.off?.includes("scopeDetail")) keys.push("scope");
  if (judged.register !== "executive" && !ref.off?.includes("register")) keys.push(judged.register === "technical" ? "technical" : "direct");
  if (measured.wordsTypical <= 18 && !ref.off?.includes("bulletLength")) keys.push("concise");
  return keys.filter((k) => !ref.reviewedTaste?.includes(k));
}

const comparable = (s: string) => s.trim().toLowerCase();

async function reviewData(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const [preferences, sample, ref] = await Promise.all([
    preferencesOf(ctx, workspaceId),
    sampleOf(ctx, workspaceId),
    ctx.db.query("styleReferences").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique(),
  ]);
  const seen = new Set(preferences.map((p) => comparable(p.text)));
  const suggestions: { key: string; text: string; from: string; rule: string }[] = [];
  function offer(keys: string[], revision: string, from: string) {
    for (const rule of keys) {
      const text = principles[rule];
      if (typeof text !== "string" || seen.has(comparable(text))) continue;
      seen.add(comparable(text));
      suggestions.push({ key: `${revision}:${rule}`, text, from, rule });
    }
  }
  if (sample?.keys) offer(sample.keys, sample.jobId, sample.label);
  const fromReference = referenceKeys(ref);
  if (ref) offer(fromReference, `${ref._id}:${ref.at}`, ref.label);
  return { preferences, sample, ref, suggestions, fromReference };
}

async function sampleStatus(ctx: QueryCtx, sample: Doc<"tasteSamples">) {
  const { label } = sample;
  if (sample.keys) return { label, status: "done" as const, error: null };
  const job = await ctx.db.get(sample.jobId);
  if (!job || job.status === "cancelled") return null;
  return { label, status: job.status, error: job.error ?? null };
}

export const get = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const { preferences, suggestions, sample } = await reviewData(ctx, workspaceId);
    return {
      preferences: preferences.map(({ _id: id, text, source, on }) => ({ id, text, source, on })),
      suggestions: suggestions.map(({ key, text, from }) => ({ key, text, from })),
      sample: sample ? await sampleStatus(ctx, sample) : null,
    };
  },
});

function checked(text: string, saved: Preference[], except?: Id<"tastePreferences">) {
  const clean = text.trim();
  if (!clean || clean.length > TASTE_CHARS) throw new ConvexError(`Write a preference in 1 to ${TASTE_CHARS} characters.`);
  if (saved.some((p) => p._id !== except && comparable(p.text) === comparable(clean))) {
    throw new ConvexError("That preference is already in Taste.");
  }
  return clean;
}

function save(ctx: MutationCtx, workspaceId: Id<"workspaces">, saved: Preference[], source: Preference["source"], text: string) {
  if (saved.length >= TASTE_LIMIT) throw new ConvexError(`You can keep ${TASTE_LIMIT} preferences. Remove one in Taste to add another.`);
  return ctx.db.insert("tastePreferences", { workspaceId, text: checked(text, saved), source, on: true });
}

export const add = mutation({
  args: { text: v.string(), source: v.union(v.literal("you"), v.literal("resume"), v.literal("pursuit")) },
  handler: async (ctx, { text, source }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    return save(ctx, workspaceId, await preferencesOf(ctx, workspaceId), source, text);
  },
});

export const edit = mutation({
  args: { id: v.id("tastePreferences"), text: v.optional(v.string()), previousText: v.optional(v.string()), on: v.optional(v.boolean()) },
  handler: async (ctx, { id, text, previousText, on }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const pref = await getInWorkspace(ctx, workspaceId, id);
    if (!pref) throw new ConvexError("Preference not found.");
    if (previousText !== undefined && previousText !== pref.text) throw new ConvexError("This preference changed. Open it again to edit the latest version.");
    await ctx.db.patch(id, {
      ...(text === undefined ? {} : { text: checked(text, await preferencesOf(ctx, workspaceId), id) }),
      ...(on === undefined ? {} : { on }),
    });
  },
});

export const remove = mutation({
  args: { id: v.id("tastePreferences") },
  handler: async (ctx, { id }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    if (await getInWorkspace(ctx, workspaceId, id)) await ctx.db.delete(id);
  },
});

// Re-read the proposed rule and revision in the same transaction as the decision. A stale tab cannot accept a
// suggestion after a replacement, or make a dismissed rule come back from a second copy of the same example.
export const review = mutation({
  args: { key: v.string(), text: v.optional(v.string()) },
  handler: async (ctx, { key, text }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const { preferences, sample, ref, suggestions, fromReference } = await reviewData(ctx, workspaceId);
    const suggestion = suggestions.find((s) => s.key === key);
    if (!suggestion) throw new ConvexError("That suggestion is no longer available.");
    const { rule } = suggestion;
    if (sample?.keys?.includes(rule)) await ctx.db.patch(sample._id, { keys: sample.keys.filter((k) => k !== rule) });
    if (ref && fromReference.includes(rule)) await ctx.db.patch(ref._id, { reviewedTaste: [...(ref.reviewedTaste ?? []), rule] });
    if (text !== undefined) await save(ctx, workspaceId, preferences, "sample", text);
  },
});
