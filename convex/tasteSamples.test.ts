import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { seedModelPrices } from "./modelPrices.testing";
import schema from "./schema";
import { seal } from "./secretBox";
import { SAMPLE_MAX_BYTES, SAMPLE_MAX_WORDS, SAMPLE_MIN_WORDS } from "./tasteRules";
import { principles, sampleOf } from "./tasteSamples";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");
const sample = {
  label: "Favorite note",
  text: `Dear Alex, our dispatchers at Northwind used to spend an hour finding a driver. Now they make one call.
I saw your team is building a similar service. Would it help to compare notes about how we dealt with the first week of cancellations?
Jamie | jamie@example.com | 555-867-5309 | https://northwind.example`,
};
const reply = (content: string) => Response.json({ choices: [{ message: { content } }], usage: { cost: 0.01 } });

async function setup(aiMonthlyUsd = 5) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
  vi.stubEnv("MASTER_KEY_V1", "44".repeat(32));
  vi.stubGlobal("fetch", vi.fn(async () => reply(JSON.stringify({ keys: ["contrast", "direct", "contrast"], excerpt: "Northwind" }))));
  const t = convexTest(schema, modules);
  await seedModelPrices(t, ["test/writer"]);
  const sealed = await seal("sk-or-test");
  const { user, workspaceId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", { email: "reader@example.com" });
    const workspaceId = await ensureWorkspace(ctx, user);
    await ctx.db.insert("apiKeys", { workspaceId, service: "openrouter", sealed, last4: "test", setAt: 0 });
    await ctx.db.insert("aiSettings", { workspaceId, task: "resume", model: "test/writer" });
    await ctx.db.insert("budgets", { workspaceId, aiMonthlyUsd, apolloMonthlyCredits: 0, apolloMode: "paused" });
    return { user, workspaceId };
  });
  const as = t.withIdentity({ subject: `${user}|s` });
  const row = () => t.run((ctx) => sampleOf(ctx, workspaceId));
  const advance = async (ms = 0) => {
    vi.advanceTimersByTime(ms);
    await t.finishInProgressScheduledFunctions();
  };
  return { t, as, workspaceId, row, advance };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("only scrubbed sample text goes to the writer; suggestions need approval and removing the sample preserves that choice", async () => {
  const { t, as, workspaceId, row, advance } = await setup();
  await t.run((ctx) => ctx.db.insert("narratives", { workspaceId, kind: "career", title: "Private", body: "Record-only project", version: 1, updatedAt: 0 }));
  const jobId = await as.mutation(api.tasteSamples.analyze, sample);
  expect(JSON.stringify(await as.query(api.taste.get, {}))).not.toContain("Northwind");
  await advance();
  const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
  expect(request.messages).toContainEqual({ role: "user", content: expect.stringContaining("Northwind") });
  expect(request.messages[0].content).not.toContain("Northwind");
  expect(JSON.stringify(request)).not.toMatch(/jamie@example|555-867|northwind\.example|Record-only project|Favorite note/);
  expect(await t.run((ctx) => ctx.db.query("usage").unique())).toMatchObject({ workspaceId, jobId, model: "test/writer", costUsd: 0.01, state: "settled" });
  expect((await row())?.text).toBeUndefined();
  expect((await row())?.keys).toEqual(["contrast", "direct"]);
  const view = await as.query(api.taste.get, {});
  expect(view.preferences).toEqual([]);
  expect(view.sample?.status).toBe("done");
  expect(JSON.stringify([view, await row(), await t.run((ctx) => ctx.db.get(jobId))])).not.toContain("Northwind");
  const suggestion = view.suggestions.find((s) => s.text === principles.contrast)!;
  await as.mutation(api.taste.review, { key: suggestion.key, text: suggestion.text });
  await as.mutation(api.tasteSamples.remove, {});
  expect(await as.query(api.taste.get, {})).toMatchObject({ sample: null, suggestions: [], preferences: [{ text: principles.contrast, on: true }] });
  expect((await t.run((ctx) => ctx.db.get(jobId)))?.status).toBe("done");
});

test("size limits reject bad replacements without losing the staged sample", async () => {
  const { as, row } = await setup();
  const minimum = "word ".repeat(SAMPLE_MIN_WORDS);
  const jobId = await as.mutation(api.tasteSamples.analyze, { ...sample, text: minimum });
  for (const text of ["word ".repeat(SAMPLE_MIN_WORDS - 1), "word ".repeat(SAMPLE_MAX_WORDS + 1), minimum + "é".repeat(SAMPLE_MAX_BYTES / 2)]) {
    await expect(as.mutation(api.tasteSamples.analyze, { ...sample, text })).rejects.toThrow();
  }
  expect((await row())?.jobId).toBe(jobId);
});

test.each(["unreadable", "unknown key", "provider error"])("%s cannot leave sample text or model output in history", async (failure) => {
  const { t, as, row, advance } = await setup();
  vi.mocked(fetch).mockImplementation(async () => {
    if (failure === "provider error") return Response.json({ error: { message: "Northwind" } }, { status: 400 });
    return reply(failure === "unreadable" ? "Northwind" : JSON.stringify({ keys: ["constructor", "direct"] }));
  });
  const jobId = await as.mutation(api.tasteSamples.analyze, sample);
  await advance();
  const job = await t.run((ctx) => ctx.db.get(jobId));
  expect(job?.status).toBe("failed");
  expect(job?.result).toBeUndefined();
  expect((await row())?.text).toBeUndefined();
  const view = await as.query(api.taste.get, {});
  expect(view).toMatchObject({ sample: { status: "failed" }, suggestions: [] });
  expect(JSON.stringify([job, view, await row()])).not.toContain("Northwind");
});

test("a late reply and the old expiry cannot reach an identical replacement; a budget pause expires after seven days", async () => {
  const { t, as, row, advance, workspaceId } = await setup(0);
  const first = await as.mutation(api.tasteSamples.analyze, sample);
  await t.mutation(internal.jobs.markStarted, { jobId: first });
  await advance(1000);
  const second = await as.mutation(api.tasteSamples.analyze, sample);
  await t.mutation(internal.jobs.setState, { jobId: first, status: "done", result: ["direct"] });
  expect(await t.query(internal.tasteSamples.input, { workspaceId, jobId: first })).toBeNull();
  expect((await t.run((ctx) => ctx.db.get(first)))?.status).toBe("cancelled");
  await advance();
  expect((await t.run((ctx) => ctx.db.get(second)))?.status).toBe("paused");
  await advance(7 * 86400000 - 1000);
  expect(await row()).toMatchObject({ jobId: second, text: expect.stringContaining("Northwind") });
  await advance(1000);
  expect(await row()).toBeNull();
  await t.mutation(internal.jobs.resumePaused, { workspaceId });
  expect((await t.run((ctx) => ctx.db.get(second)))?.status).toBe("cancelled");
  expect(fetch).not.toHaveBeenCalled();
});

test("an interruption discards the sample instead of sending it again, even if a reply arrives later", async () => {
  const { t, as, row } = await setup();
  const jobId = await as.mutation(api.tasteSamples.analyze, sample);
  await t.mutation(internal.jobs.markStarted, { jobId });
  vi.setSystemTime(Date.now() + 20 * 60000);
  await t.mutation(internal.jobs.recoverStuck, {});
  await t.mutation(internal.jobs.setState, { jobId, status: "done", result: ["direct"] });
  expect((await t.run((ctx) => ctx.db.get(jobId)))?.status).toBe("failed");
  expect((await row())?.text).toBeUndefined();
  expect((await row())?.keys).toBeUndefined();
});

test("only the owner can remove or cancel the pending sample; neither leaves anything to send or retry", async () => {
  const { t, as, row, advance } = await setup();
  const other = t.withIdentity({ subject: await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", { email: "other@example.com" });
    await ensureWorkspace(ctx, user);
    return `${user}|s`;
  }) });
  const jobId = await as.mutation(api.tasteSamples.analyze, sample);
  expect((await other.query(api.taste.get, {})).sample).toBeNull();
  await other.mutation(api.tasteSamples.remove, {});
  await expect(other.mutation(api.jobs.cancel, { jobId })).rejects.toThrow("Not found");
  expect((await row())?.jobId).toBe(jobId);
  await as.mutation(api.jobs.cancel, { jobId });
  expect(await row()).toBeNull();
  await as.mutation(api.tasteSamples.analyze, sample);
  await as.mutation(api.tasteSamples.remove, {});
  await advance();
  expect(await row()).toBeNull();
  expect((await as.query(api.activity.list, {})).map((j) => [j.state, j.retry])).toEqual([["cancelled", null], ["cancelled", null]]);
  expect(fetch).not.toHaveBeenCalled();
});
