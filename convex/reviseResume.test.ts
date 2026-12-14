import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const jsonReply = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost: 0.002 } });

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "77".repeat(32);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.MASTER_KEY_V1;
});

const STORY = "At Acme I cut churn by 20% across 150 enterprise accounts. At Globex I led 40 customer launches on time.";

async function setup() {
  const t = convexTest(schema, modules);
  await seedModelPrices(t);
  const sealed = await seal("sk-or-test");
  const [a, b] = await t.run(async (ctx) => {
    const out = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      const u = await ctx.db.insert("users", { email });
      const w = await ensureWorkspace(ctx, u);
      await ctx.db.insert("apiKeys", { workspaceId: w, service: "openrouter", sealed, last4: "test", setAt: 0 });
      await ctx.db.insert("budgets", { workspaceId: w, aiMonthlyUsd: 5, apolloMonthlyCredits: 0, apolloMode: "paused" });
      await ctx.db.insert("aiSettings", { workspaceId: w, task: "resume", model: "test/model" });
      out.push({ u, w });
    }
    return out;
  });
  const asA = t.withIdentity({ subject: `${a.u}|s` });
  const asB = t.withIdentity({ subject: `${b.u}|s` });
  const storyId = await t.run(async (ctx) => {
    await ctx.db.insert("items", { workspaceId: a.w, kind: "role", status: "approved", roleKey: "acme", data: { employer: "Acme", title: "Head of CS", start: "2021-01" }, sources: [], at: 0 });
    await ctx.db.insert("items", { workspaceId: a.w, kind: "role", status: "approved", roleKey: "globex", data: { employer: "Globex", title: "Implementation Lead", start: "2018-01", end: "2020-12" }, sources: [], at: 0 });
    const n = await ctx.db.insert("narratives", { workspaceId: a.w, kind: "career", title: "Career", body: STORY, version: 1, updatedAt: 0 });
    await ctx.db.insert("narrativeVersions", { workspaceId: a.w, narrativeId: n, version: 1, title: "Career", body: STORY, at: 0 });
    return n;
  });
  const cites = (quote: string) => [{ story: storyId, quote }];
  return { t, wA: a.w, asA, asB, storyId, cites };
}

test("conversational revision produces grounded toReview drafts, supersedes unkept drafts, saves learned notes, and respects Keep/Discard", async () => {
  const { t, wA, asA, asB, cites } = await setup();

  // Cannot revise before a resume exists.
  await expect(asA.mutation(api.reviseResume.send, { text: "Shorten summary" })).rejects.toThrow("Write this resume first");
  await expect(asA.mutation(api.reviseResume.send, { text: "   " })).rejects.toThrow("Say what");

  // Write initial base resume.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonReply({
        summary: "Customer success leader who cut churn by 20%.",
        summaryQuotes: cites("cut churn by 20%"),
        highlights: [],
        experience: [
          { roleKey: "acme", bullets: [{ text: "Cut churn by 20% across 150 accounts.", quotes: cites("cut churn by 20% across 150 enterprise accounts") }] },
          { roleKey: "globex", bullets: [{ text: "Led 40 customer launches.", quotes: cites("led 40 customer launches") }] },
        ],
        projects: [],
        skills: [],
      }),
    ),
  );
  await asA.mutation(api.resume.start, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const initialId = (await asA.query(api.resume.list, {})).versions[0].id;

  // Turn 1: revise with an invented bullet (must be dropped) + learned item.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonReply({
        reply: "Added a Highlights section and tightened the summary. Saved your new retention award as a note in your stories.",
        resume: {
          summary: "Enterprise CS leader with 20% churn reduction.",
          summaryQuotes: cites("cut churn by 20%"),
          highlights: [
            { text: "Cut enterprise churn by 20% across 150 accounts.", quotes: cites("cut churn by 20% across 150 enterprise accounts") },
            { text: "Won retention award in 2024.", quotes: cites("not in story at all") },
          ],
          experience: [
            { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] },
            { roleKey: "globex", bullets: [{ text: "Led 40 on-time launches.", quotes: cites("led 40 customer launches on time") }] },
          ],
          projects: [],
          skills: [],
        },
        learned: ["won a retention award in 2024"],
        editorialNote: "Moving churn to Highlights puts the retention result first.",
      }),
    ),
  );
  await asA.mutation(api.reviseResume.send, { text: "Add Highlights and mention I won a retention award in 2024" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  // Current version is untouched!
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(initialId);

  let convo = await asA.query(api.reviseResume.conversation, {});
  expect(convo.messages).toHaveLength(2);
  expect(convo.messages[0]).toMatchObject({ from: "you", learned: true });
  expect(convo.messages[1]).toMatchObject({ from: "careerbot", proposedState: "waiting" });
  const firstDraftId = convo.messages[1].proposedId as Id<"resumes">;

  // Uncited bullet was dropped; learned note was saved in narratives.
  const firstDraft = await asA.query(api.resume.version, { id: firstDraftId });
  expect(firstDraft.editorialNote).toBe("Moving churn to Highlights puts the retention result first.");
  expect(firstDraft.text).not.toContain("Moving churn");
  expect(firstDraft.doc?.highlights?.map((b) => b.text)).toEqual(["Cut enterprise churn by 20% across 150 accounts."]);
  const notes = await t.run((ctx) => ctx.db.query("narratives").withIndex("by_workspace_kind", (q) => q.eq("workspaceId", wA).eq("kind", "note")).collect());
  expect(notes).toHaveLength(1);

  // Workspace B sees none of A's conversation.
  expect((await asB.query(api.reviseResume.conversation, {})).messages).toEqual([]);

  // Turn 2 before Keep: supersedes draft 1 and keeps current untouched.
  const preference = "Keep one result per sentence.";
  await asA.mutation(api.taste.add, { text: preference, source: "resume" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonReply({
        reply: "Tightened the summary further.",
        editorialNote: `Your request: ${preference}`,
        resume: {
          summary: "Cut enterprise churn by 20% across 150 accounts.",
          summaryQuotes: cites("cut churn by 20% across 150 enterprise accounts"),
          highlights: [{ text: "Led 40 on-time customer launches at Globex.", quotes: cites("led 40 customer launches on time") }],
          experience: [
            { roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] },
          ],
          projects: [],
          skills: [],
        },
        learned: [],
      }),
    ),
  );
  await asA.mutation(api.reviseResume.send, { text: "Make the summary even shorter" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  convo = await asA.query(api.reviseResume.conversation, {});
  expect(convo.messages).toHaveLength(4);
  expect(convo.messages[1].proposedState).toBe("discarded");
  expect(convo.messages[3].proposedState).toBe("waiting");
  const secondDraftId = convo.messages[3].proposedId as Id<"resumes">;
  expect((await asA.query(api.resume.version, { id: secondDraftId })).editorialNote).toBeUndefined();

  // Keeping draft 2 promotes it to current.
  await asA.mutation(api.resume.keep, { id: secondDraftId });
  expect((await asA.query(api.resume.list, {})).versions[0].id).toBe(secondDraftId);
  convo = await asA.query(api.reviseResume.conversation, {});
  expect(convo.messages[3].proposedState).toBe("kept");
});

test("paused conversational revision is idempotent for identical retries and blocks changed requests until resumed or cancelled", async () => {
  const { t, wA, asA, cites } = await setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonReply({
        summary: "CS leader.",
        summaryQuotes: cites("cut churn by 20%"),
        highlights: [],
        experience: [{ roleKey: "acme", bullets: [{ text: "Cut churn by 20%.", quotes: cites("cut churn by 20%") }] }],
        projects: [],
        skills: [],
      }),
    ),
  );
  await asA.mutation(api.resume.start, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  // Set AI budget to $0 so the next revision pauses.
  await t.run(async (ctx) => {
    const b = await ctx.db.query("budgets").withIndex("by_workspace", (q) => q.eq("workspaceId", wA)).unique();
    await ctx.db.patch(b!._id, { aiMonthlyUsd: 0 });
  });

  const jobId = await asA.mutation(api.reviseResume.send, { text: "Focus on enterprise scale" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  const convo = await asA.query(api.reviseResume.conversation, {});
  expect(convo.last?.status).toBe("paused");
  expect(convo.last?.pausedId).toBe(jobId);

  // Identical retry reuses the paused job.
  expect(await asA.mutation(api.reviseResume.send, { text: "Focus on enterprise scale" })).toBe(jobId);
  // Different request is refused cleanly with Resume/Cancel instructions.
  await expect(asA.mutation(api.reviseResume.send, { text: "Focus on SMB instead" })).rejects.toThrow("Resume or Cancel");
});
