import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { normName } from "./discovery";
import { itemsOf } from "./itemShapes";
import { addNarrative } from "./narratives";

// Additions to a job's story: something new about a job of theirs (what they approved for their record in What you
// know, an answer to a follow-up question on a role) goes at the end of that job's story as their own words, for them
// to take or leave on the story's page (storyUpdate.accept, an `add` change). Nothing changes without their say-so.
// Only what's explicitly tied to a job goes there: What you know at the company they work at now, or a follow-up that
// belongs to a role. Anything else (what Ask learned, which may be about any job) stays a note of its own, titled by
// what it holds, until they pick a story for it. With no story for the job it's a note linked to the role.

// A note's title: what it holds, from its words (the first sentence, cut at a word to stay short).
const TITLE = 60;
export function titleOf(text: string) {
  const said = text.trim().split(/\n/)[0].split(/(?<=[.!?])\s/)[0].trim().replace(/[.!?:]+$/, "");
  const first = said.charAt(0).toUpperCase() + said.slice(1);
  if (first.length <= TITLE) return first || "Note";
  const cut = first.slice(0, TITLE);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : TITLE).trim()}…`;
}

// A job's story: the career story linked to its role (narratives.link), else the one career story the role was read
// from. Never a rejected or folded one, and never a project's story. Null when the job has none.
export async function jobStory(ctx: QueryCtx, workspaceId: Id<"workspaces">, roleKey: string | undefined): Promise<Doc<"narratives"> | null> {
  if (!roleKey) return null;
  const stories = (await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", "career")).collect()).filter(
    (n) => n.rejectedAt === undefined && n.foldedInto === undefined && n.projectKey === undefined,
  );
  const linked = stories.filter((n) => n.roleKey === roleKey).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (linked) return linked;
  const role = (await itemsOf(ctx, workspaceId, "role", "approved")).find((r) => r.roleKey === roleKey);
  const from = new Set((role?.sources ?? []).map((s) => String(s.narrativeId)));
  const read = stories.filter((n) => from.has(String(n._id)));
  return read.length === 1 ? read[0] : null;
}

// The role they hold now at a company (an approved role there with no end), when there's exactly one.
export async function currentRoleAt(ctx: QueryCtx, workspaceId: Id<"workspaces">, company: string) {
  const at = (await itemsOf(ctx, workspaceId, "role", "approved")).filter((r) => r.roleKey && r.data.employer && !r.data.end && !r.data.break && normName(r.data.employer) === normName(company));
  return at.length === 1 ? at[0].roleKey : undefined;
}

// Proposes `text` as a paragraph at the end of the story, joining what's waiting there to be taken or left. `noteId`:
// the note it comes from, folded into the story once it's taken.
export async function proposeAddition(ctx: MutationCtx, story: Doc<"narratives">, text: string, why: string, noteId?: Id<"narratives">) {
  const change = { find: "", put: text.trim(), why, add: true, ...(noteId ? { noteId } : {}) };
  const update = story.update ?? { at: Date.now(), version: story.version, changes: [] };
  await ctx.db.patch(story._id, { update: { ...update, changes: [...update.changes, change] } });
}

// Something about a job: an addition to its story, or with no story a note linked to its role, titled by what it
// holds. Returns the note's id when it made one.
export async function addAboutJob(ctx: MutationCtx, workspaceId: Id<"workspaces">, roleKey: string | undefined, text: string, why: string) {
  const story = await jobStory(ctx, workspaceId, roleKey);
  if (story) {
    await proposeAddition(ctx, story, text, why);
    return { storyId: story._id };
  }
  const noteId = await addNarrative(ctx, workspaceId, "note", titleOf(text), text, undefined, roleKey);
  return { noteId };
}

// The lead CareerBot put on notes it made about a job ("At Acme, where I work now:", "About Engineer at Acme."):
// not their words, so not carried into the story.
const LEAD = /^(At .+, where I work now:|About .+\.)\s*\n+/;
// The titles CareerBot used to give the notes it made, the same for every note from one place: such a note is renamed
// for what it holds when it's folded, so two of them can be told apart. A title they wrote themselves is kept.
const MADE_TITLE = /^(What you know at .+|Ask about this role: .+|Follow-up: .+)$/;

// The job a note is about: its role, else the one its What you know items or its follow-up question name.
async function jobOfNote(ctx: QueryCtx, n: Doc<"narratives">, pursuits: Doc<"pursuits">[], followups: Doc<"items">[]) {
  if (n.roleKey) return n.roleKey;
  const p = pursuits.find((x) => (x.known ?? []).some((k) => k.noteId === n._id));
  if (p) return currentRoleAt(ctx, n.workspaceId, p.company);
  return followups.find((q) => q.kind === "followup" && q.data.narrativeId === n._id)?.roleKey;
}

// An operator's one-off (npx convex run storyAdditions:foldNotes '{"workspaceId": "..."}'): each note about a job with
// a story becomes an addition to that story, waiting to be taken or left. Taken, the note is folded into the story
// (storyUpdate.accept); left, it stays as it was. Run again, it proposes nothing twice: a note already waiting on a
// story, folded, rejected or about no job with a story is skipped.
export const foldNotes = internalMutation({
  args: { workspaceId: v.id("workspaces") },
  handler: async (ctx, { workspaceId }) => {
    const notes = (await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", "note")).collect()).filter(
      (n) => n.rejectedAt === undefined && n.foldedInto === undefined && n.body.trim(),
    );
    const careers = await ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", workspaceId).eq("kind", "career")).collect();
    const waiting = new Set(careers.flatMap((s) => (s.update?.changes ?? []).flatMap((c) => (c.noteId ? [String(c.noteId)] : []))));
    const pursuits = await ctx.db.query("pursuits").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
    const followups = await ctx.db.query("items").withIndex("by_workspace_kind_status", (q) => q.eq("workspaceId", workspaceId).eq("kind", "followup")).collect();
    let proposed = 0;
    for (const n of notes) {
      if (waiting.has(String(n._id))) continue;
      const roleKey = await jobOfNote(ctx, n, pursuits, followups);
      const story = await jobStory(ctx, workspaceId, roleKey);
      if (!story) continue;
      const body = n.body.replace(LEAD, "");
      const title = MADE_TITLE.test(n.title) ? titleOf(body.replace(/^Q:\s*/, "")) : n.title;
      // The job it's about is kept on the note, so left as a note it still sits under that job's story.
      if (title !== n.title || n.roleKey !== roleKey) await ctx.db.patch(n._id, { title, roleKey });
      // Read the story again: an earlier note in this run may have added to its update.
      await proposeAddition(ctx, (await ctx.db.get(story._id))!, body, `From your note “${title}”`, n._id);
      proposed++;
    }
    return { proposed };
  },
});
