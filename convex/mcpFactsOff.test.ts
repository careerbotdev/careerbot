// @vitest-environment node
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

// With facts switched off, a connected chat reads no facts: the record leaves them out and search looks through the
// stories' words instead.
vi.mock("./factsSwitch", () => ({ factsOn: () => false }));

const modules = import.meta.glob("./**/*.ts");

test("with facts off the connector's record has no facts and search finds story passages", async () => {
  const t = convexTest(schema, modules);
  const workspaceId = await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { name: "W" });
    await ctx.db.insert("items", { workspaceId, kind: "role", status: "approved", roleKey: "r1", data: { employer: "Acme", title: "Lead", start: "2020-01" }, sources: [], at: 0 });
    await ctx.db.insert("items", { workspaceId, kind: "fact", status: "approved", roleKey: "r1", data: { text: "Shipped the billing rebuild" }, sources: [], at: 0 });
    await ctx.db.insert("narratives", { workspaceId, kind: "career", title: "Acme years", body: "I joined Acme.\n\nThen I rebuilt billing for the whole company.", version: 1, updatedAt: 0 });
    return workspaceId;
  });
  const read = (tool: string, args: Record<string, unknown> = {}) => t.query(internal.mcp.read, { workspaceId, tool, args });
  const record = (await read("record")).text;
  expect(record).toContain("Acme");
  expect(record).not.toContain("Shipped the billing rebuild");
  const found = (await read("search", { words: "billing" })).text;
  expect(found).toContain("(story: Acme years) Then I rebuilt billing for the whole company.");
  expect(found).not.toContain("Shipped");
});
