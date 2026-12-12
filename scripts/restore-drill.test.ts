// @vitest-environment node
import { expect, test } from "vitest";
import { compare, localBackend } from "./restore-drill";

test("the drill imports only into a backend on this machine, never a cloud deployment", () => {
  for (const ok of ["http://127.0.0.1:3210", "http://localhost:3210/", "http://[::1]:3210"]) expect(localBackend(ok)).toHaveProperty("url");
  for (const refused of ["https://happy-otter-123.convex.cloud", "prod", "happy-otter-123", "https://convex.careerbot.dev", "ftp://127.0.0.1"]) expect(localBackend(refused)).toHaveProperty("refused");
});

test("a table or stored file that didn't come back fails the drill", () => {
  const snapshot = { tables: { users: 2, workspaces: 2, _storage: 1 }, files: 1 };
  expect(compare(snapshot, { tables: { users: 2, workspaces: 2, _storage: 1 }, files: 1 }).ok).toBe(true);
  expect(compare(snapshot, { tables: { users: 2, _storage: 1 }, files: 1 }).ok).toBe(false);
  expect(compare(snapshot, { tables: { users: 2, workspaces: 2, _storage: 1 }, files: 0 }).ok).toBe(false);
});
