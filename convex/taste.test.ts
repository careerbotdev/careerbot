import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { tasteOf } from "./taste";
import schema from "./schema";
import { TASTE_CHARS, TASTE_LIMIT } from "./tasteRules";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");

async function setup() {
  const t = convexTest(schema, modules);
  const [first, second] = await t.run(async (ctx) => {
    const member = async (name: string) => {
      const user = await ctx.db.insert("users", { name });
      return { user, workspaceId: await ensureWorkspace(ctx, user) };
    };
    return [await member("A"), await member("B")];
  });
  const as = t.withIdentity({ subject: first.user });
  const other = t.withIdentity({ subject: second.user });
  const writing = () => t.run((ctx) => tasteOf(ctx, first.workspaceId));
  return { t, as, other, writing, workspaceId: first.workspaceId };
}

test("Teach is explicit, reversible and private across workspaces; an older editor cannot overwrite a later correction", async () => {
  const { as, other, writing } = await setup();
  const text = "Prefer evidence of judgment over a list of activities.";
  const id = await as.mutation(api.taste.add, { text: ` ${text} `, source: "resume" });
  const second = await as.mutation(api.taste.add, { text: "Keep messages warm.", source: "pursuit" });
  await as.mutation(api.taste.edit, { id: second, on: false });
  await expect(other.mutation(api.taste.edit, { id, text: "Mention my clients." })).rejects.toThrow(/not found/);
  await other.mutation(api.taste.remove, { id });
  expect((await other.query(api.taste.get, {})).preferences).toEqual([]);
  expect(await writing()).toEqual([text]);
  const corrected = "Show when I chose to stay close to customers.";
  await as.mutation(api.taste.edit, { id, text: corrected, previousText: text });
  await expect(as.mutation(api.taste.edit, { id, text: "Old tab", previousText: text })).rejects.toThrow(/changed/);
  await as.mutation(api.taste.edit, { id: second, on: true });
  expect(await writing()).toEqual([corrected, "Keep messages warm."]);
  await as.mutation(api.taste.remove, { id });
  expect(await writing()).toEqual(["Keep messages warm."]);
});

test("a rejected decision doesn't consume its suggestion, or bypass the preference limit", async () => {
  const { t, as, writing, workspaceId } = await setup();
  await t.run(async (ctx) => {
    const jobId = await ctx.db.insert("jobs", { workspaceId, kind: "taste", args: {}, status: "done" });
    await ctx.db.insert("tasteSamples", { workspaceId, jobId, at: Date.now(), keys: ["results"], label: "Letter" });
  });
  const { key, text } = (await as.query(api.taste.get, {})).suggestions[0];
  expect(await writing()).toEqual([]);
  await expect(as.mutation(api.taste.review, { key, text: "  " })).rejects.toThrow(/characters/);
  await expect(as.mutation(api.taste.add, { text: "x".repeat(TASTE_CHARS + 1), source: "you" })).rejects.toThrow(/characters/);
  const full = "x".repeat(TASTE_CHARS);
  const id = await as.mutation(api.taste.add, { text: full, source: "you" });
  await expect(as.mutation(api.taste.review, { key, text: full.toUpperCase() })).rejects.toThrow(/already/);
  for (let i = 1; i < TASTE_LIMIT; i++) await as.mutation(api.taste.add, { text: `Example ${i}`, source: "you" });
  await expect(as.mutation(api.taste.review, { key, text })).rejects.toThrow(/Remove one/);
  await as.mutation(api.taste.remove, { id });
  await as.mutation(api.taste.review, { key, text });
  expect(await writing()).toContain(text);
  await expect(as.mutation(api.taste.review, { key, text: "Stale" })).rejects.toThrow(/no longer available/);
});
