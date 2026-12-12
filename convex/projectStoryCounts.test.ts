import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { backgroundNarratives, sourceCheck } from "./recordContext";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

const modules = import.meta.glob("./**/*.ts");

// A project's story is written from its repository; it is evidence only while they've approved the project.
test("a project's story counts while its project is approved, stops when it's rejected, and comes back on restore", async () => {
  const t = convexTest(schema, modules);
  const { w, project, story, quote } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    const project = await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", data: { name: "Lanecast", repo: "me/lanecast", url: "https://github.com/me/lanecast" }, projectKey: "github:me/lanecast", sources: [], at: 0 });
    const story = await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Lanecast", body: "I built Lanecast to forecast freight lanes.", version: 1, updatedAt: 0, projectKey: "github:me/lanecast" });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Acme", body: "At Acme I ran onboarding.", version: 1, updatedAt: 1 });
    // An insight that quotes only the project's story.
    const quote = await ctx.db.insert("items", { workspaceId: w, kind: "insight", status: "approved", data: { text: "Builds forecasting tools", factIds: [] }, sources: [{ narrativeId: story, version: 1, quotes: ["forecast freight lanes"] }], at: 0 } as never);
    return { w, project, story, quote };
  });
  const state = () =>
    t.run(async (ctx) => {
      const stories = (await backgroundNarratives(ctx, w as Id<"workspaces">)).map((s) => s.title).sort();
      const stands = await sourceCheck(ctx, w as Id<"workspaces">);
      return { stories, insightCounts: stands((await ctx.db.get(quote))!) };
    });
  const setProject = (status: "approved" | "rejected" | "proposed") => t.run((ctx) => ctx.db.patch(project, { status }));

  expect(await state()).toEqual({ stories: ["Acme", "Lanecast"], insightCounts: true });
  await setProject("rejected");
  expect(await state()).toEqual({ stories: ["Acme"], insightCounts: false });
  await setProject("proposed");
  expect(await state()).toEqual({ stories: ["Acme"], insightCounts: false });
  await setProject("approved");
  expect(await state()).toEqual({ stories: ["Acme", "Lanecast"], insightCounts: true });
  // Rejecting the story itself works the same way, whatever its project.
  await t.run((ctx) => ctx.db.patch(story, { rejectedAt: 5 }));
  expect(await state()).toEqual({ stories: ["Acme"], insightCounts: false });
});

test("a connected chat doesn't get the story of a project they rejected, by list or by title", async () => {
  const t = convexTest(schema, modules);
  const { w, project } = await t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "a@example.com" });
    const w = await ensureWorkspace(ctx, u);
    const project = await ctx.db.insert("items", { workspaceId: w, kind: "project", status: "approved", data: { name: "Lanecast", repo: "me/lanecast", url: "https://github.com/me/lanecast" }, projectKey: "github:me/lanecast", sources: [], at: 0 });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Lanecast", body: "I built Lanecast to forecast freight lanes.", version: 1, updatedAt: 0, projectKey: "github:me/lanecast" });
    await ctx.db.insert("narratives", { workspaceId: w, kind: "career", title: "Acme", body: "At Acme I ran onboarding.", version: 1, updatedAt: 1 });
    return { w, project };
  });
  const stories = (title?: string) => t.query(internal.mcp.read, { workspaceId: w, tool: "stories", args: title ? { title } : {} });

  expect((await stories()).text).toContain("Lanecast");
  expect((await stories("Lanecast")).text).toContain("forecast freight lanes");
  await t.run((ctx) => ctx.db.patch(project, { status: "rejected" }));
  const list = await stories();
  expect(list.text).toContain("Acme");
  expect(list.text).not.toContain("Lanecast");
  const direct = await stories("Lanecast");
  expect(direct).toMatchObject({ error: true });
  expect(direct.text).not.toContain("forecast freight lanes");
});
