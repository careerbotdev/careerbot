import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { tasteOf } from "./taste";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";
import { seedModelPrices } from "./modelPrices.testing";
import { buildShingles, hashNormalizedText, normalizeReferenceText, renderStyleBlock } from "./styleReferenceRules";
import { resumeStyle } from "./writingGuides";
import { basisOf, changesSince, describeChanges, hasChanges } from "./resumeBasis";
import { carried } from "./workspaceCopy";
import { seal } from "./secretBox";

const modules = import.meta.glob("./**/*.ts");

const SAMPLE_RESUME = `
Alex Rivera
alex@example.com | (512) 555-0199 | https://alexrivera.dev

SUMMARY
Staff product engineer who turns flaky data pipelines into dependable customer tools.

EXPERIENCE
Northwind Logistics — Principal Engineer (2022–Present)
• Cut warehouse dispatch latency 42% by replacing overnight batch syncs with streaming Kafka workers across 18 hubs.
• Rebuilt partner API onboarding from 11 days to 2 days for 65 enterprise shippers, cutting support escalations 38%.
• Led migration of 4 legacy billing services onto a single Postgres ledger processing $14M monthly volume.
• Mentored 6 engineers through architecture reviews, incident drills, and quarterly reliability targets.

Contoso Freight — Senior Software Engineer (2019–2022)
• Built automated carrier rate auditing that flagged $820K in overcharges during its first two quarters.
• Shipped real-time shipment alerts used daily by 1,200 dispatchers across North America.
• Partnered with customer success to streamline EDI integrations, raising first-week activation from 54% to 81%.
`;

const VALID_EXTRACT_JSON = JSON.stringify({
  kind: "resume",
  confidence: "high",
  judged: {
    opening: "outcome",
    tenseCurrentRole: "past",
    metricPlace: "lead",
    scopeDetail: "inline",
    register: "technical",
    summaryForm: "paragraph",
    leadIn: false,
  },
  examples: [
    {
      source: "forecast",
      line: "Cut sales forecast error from 30% to 8% by rebuilding the quarterly Excel model for a 12-person sales team, adopted by Finance for the board deck.",
    },
    {
      source: "migration",
      line: "Moved 2 million accounts to the new payments ledger in six months as one of four engineers picked for the migration.",
    },
    {
      source: "summary",
      line: "Operations manager who turns slow manual processes into systems teams run on. Cut order processing from 9 days to 2 across three warehouses and rebuilt returns for a 40-person team.",
    },
  ],
});

function mockOpenRouter(replies: string[]) {
  let i = 0;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("openrouter.ai/api/v1/models")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "test/model",
              pricing: { prompt: "0.000001", completion: "0.000002", request: "0" },
              context_length: 128000,
              top_provider: { max_completion_tokens: 8192 },
              supported_parameters: ["structured_outputs", "response_format"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("openrouter.ai")) {
      const content = replies[Math.min(i++, replies.length - 1)];
      return new Response(
        JSON.stringify({
          id: `gen-${i}`,
          model: "test/model",
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 400, completion_tokens: 180, cost: 0.004 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "99".repeat(32);
  process.env.AUTH_GOOGLE_ID = "123-client.apps.googleusercontent.com";
  process.env.AUTH_GOOGLE_SECRET = "secret";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of ["MASTER_KEY_V1", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"]) delete process.env[k];
});

async function setup() {
  const t = convexTest(schema, modules);
  const { a, b } = await t.run(async (ctx) => {
    const aId = await ctx.db.insert("users", { email: "a@example.com", name: "Alex" });
    const bId = await ctx.db.insert("users", { email: "b@example.com", name: "Blake" });
    const aW = await ensureWorkspace(ctx, aId);
    const bW = await ensureWorkspace(ctx, bId);
    await ctx.db.insert("apiKeys", { workspaceId: aW, service: "openrouter", sealed: await seal("sk-or-test"), last4: "test", setAt: 1 });
    await ctx.db.insert("budgets", { workspaceId: aW, aiMonthlyUsd: 25, apolloMonthlyCredits: 0, apolloMode: "paused" });
    await ctx.db.insert("aiDefaults", { workspaceId: aW, model: "test/model" });
    return { a: { id: aId, w: aW }, b: { id: bId, w: bW } };
  });
  await seedModelPrices(t, ["test/model"]);
  return { t, a, b, asA: t.withIdentity({ subject: a.id }), asB: t.withIdentity({ subject: b.id }) };
}

describe("styleReferences backend", () => {
  test("extracts claim-free brief, deletes raw pending text, isolates workspaces, and tracks staleness", async () => {
    const s = await setup();
    mockOpenRouter([VALID_EXTRACT_JSON]);

    const jobId = await s.asA.mutation(api.styleReferences.add, { source: "paste", label: "My favorite resume", text: SAMPLE_RESUME });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    const job = await s.t.run((ctx) => ctx.db.get(jobId));
    expect(job?.status).toBe("done");

    // Raw text must be wiped from DB after commit; shingles remain.
    const rawRow = await s.t.run((ctx) => ctx.db.query("styleReferences").withIndex("by_workspace", (q) => q.eq("workspaceId", s.a.w)).unique());
    expect(rawRow?.pending).toBeUndefined();
    expect(rawRow?.brief?.judged.opening).toBe("outcome");
    expect(rawRow?.shingles.length).toBeGreaterThan(20);

    // Public query projects state without leaking salt/shingles.
    const view = await s.asA.query(api.styleReferences.get, {});
    expect(view.active).toBe(true);
    expect(view.reference?.label).toBe("My favorite resume");
    expect(view.reference?.traits).toHaveLength(9);
    expect("shingles" in (view.reference ?? {})).toBe(false);

    // Another workspace cannot see A's reference.
    const other = await s.asB.query(api.styleReferences.get, {});
    expect(other.reference).toBeNull();

    // Toggling a trait off updates style prompt mark and marks resumeBasis stale.
    const blockBefore = renderStyleBlock(rawRow!.brief!, [])!;
    const emptyItems = { roles: [], facts: [], projects: [], insights: [] };
    const basisBefore = basisOf(emptyItems, null, "two", [], "confident", [], blockBefore.mark);
    await s.asA.mutation(api.styleReferences.setTraitOff, { key: "opening", off: true });
    const updatedRow = await s.t.run((ctx) => ctx.db.query("styleReferences").withIndex("by_workspace", (q) => q.eq("workspaceId", s.a.w)).unique());
    const blockAfter = renderStyleBlock(updatedRow!.brief!, updatedRow!.off ?? [])!;
    const basisAfter = basisOf(emptyItems, null, "two", [], "confident", [], blockAfter.mark);
    const diff = changesSince(basisBefore, basisAfter);
    expect(hasChanges(diff)).toBe(true);
    expect(diff.style).toBe(true);
    expect(describeChanges(diff, { project: () => "", role: () => "", skill: () => "", story: () => "", titled: () => "" })).toContain("Style reference changed");

    // Prompt composition uses restyled invented examples and omits competing opening rule when active.
    const prompt = resumeStyle("confident", blockBefore);
    expect(prompt).toContain("Examples in this style");
    expect(prompt).not.toContain("Lead with the outcome and its scale, then how they got it where the story says how.");
    expect(prompt).not.toContain("Northwind");

    // Export strips drive, pending, and example cleanly.
    const exported = carried("styleReferences", [{ ...rawRow!, drive: { fileId: "f1" }, pending: { text: "secret" }, example: { fact: "x" } } as never]);
    expect(exported[0].drive).toBeUndefined();
    expect(exported[0].pending).toBeUndefined();
    expect(exported[0].example).toBeUndefined();
    expect(exported[0].brief).toBeDefined();

    // Remove clears both styleReferences and resumeSettings selectors.
    await s.asA.mutation(api.styleReferences.setRecordDefault, { on: false });
    await s.asA.mutation(api.styleReferences.remove, {});
    expect((await s.asA.query(api.styleReferences.get, {})).reference).toBeNull();
  });

  test("retries once when extractor leaks a number from the reference, then succeeds cleanly", async () => {
    const s = await setup();
    const leaky = JSON.stringify({
      ...JSON.parse(VALID_EXTRACT_JSON),
      examples: [
        { source: "forecast", line: "Cut sales forecast error 42% at Northwind for a 12-person team." },
        ...JSON.parse(VALID_EXTRACT_JSON).examples.slice(1),
      ],
    });
    const spy = mockOpenRouter([leaky, VALID_EXTRACT_JSON]);

    const jobId = await s.asA.mutation(api.styleReferences.add, { source: "paste", label: "Retry test", text: SAMPLE_RESUME });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    const job = await s.t.run((ctx) => ctx.db.get(jobId));
    expect(job?.status).toBe("done");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("rejects non-resume document cleanly and wipes pending text", async () => {
    const s = await setup();
    mockOpenRouter([JSON.stringify({ ...JSON.parse(VALID_EXTRACT_JSON), kind: "other" })]);

    const jobId = await s.asA.mutation(api.styleReferences.add, { source: "paste", label: "Not a resume", text: SAMPLE_RESUME });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);

    const job = await s.t.run((ctx) => ctx.db.get(jobId));
    expect(job?.status).toBe("failed");
    expect(job?.error).toContain("doesn’t look like a resume");
    const row = await s.t.run((ctx) => ctx.db.query("styleReferences").withIndex("by_workspace", (q) => q.eq("workspaceId", s.a.w)).unique());
    expect(row).toBeNull();
  });

  test("a resume reference can suggest emphasis, never silently set it or take an approved correction away", async () => {
    const s = await setup();
    mockOpenRouter([VALID_EXTRACT_JSON]);
    await s.asA.mutation(api.styleReferences.add, { source: "paste", label: "Aspirational", text: SAMPLE_RESUME });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    const profile = await s.asA.query(api.taste.get, {});
    expect(profile.preferences).toEqual([]);
    expect(JSON.stringify(profile)).not.toMatch(/Northwind|Kafka|quarterly Excel/);
    const first = profile.suggestions.find((p) => p.key.endsWith(":results"))!;
    const other = profile.suggestions.find((p) => p.key.endsWith(":scope"))!;
    expect(first.from).toBe("Aspirational");
    await expect(s.asB.mutation(api.taste.review, { key: first.key, text: first.text })).rejects.toThrow(/no longer available/);
    await s.asA.mutation(api.taste.review, { key: other.key });
    await expect(s.asA.mutation(api.taste.review, { key: other.key, text: other.text })).rejects.toThrow(/no longer available/);
    const text = "Show the customer impact before discussing how we built it.";
    await s.asA.mutation(api.taste.review, { key: first.key, text });
    await s.asA.mutation(api.styleReferences.remove, {});
    expect(await s.asA.query(api.taste.get, {})).toMatchObject({ preferences: [{ source: "sample", text, on: true }], suggestions: [] });
    expect(await s.t.run((ctx) => tasteOf(ctx, s.a.w))).toEqual([text]);
    expect(await s.t.run((ctx) => tasteOf(ctx, s.b.w))).toEqual([]);
  });

  test("cancelling a replacement drops its text and keeps the learned style, even with identical input", async () => {
    const s = await setup();
    mockOpenRouter([VALID_EXTRACT_JSON]);
    const sample = { source: "paste" as const, label: "Original", text: SAMPLE_RESUME };
    await s.asA.mutation(api.styleReferences.add, sample);
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    const replacement = await s.asA.mutation(api.styleReferences.add, { ...sample, label: "Replacement" });
    await s.asA.mutation(api.jobs.cancel, { jobId: replacement });
    const ref = await s.t.run((ctx) => ctx.db.query("styleReferences").unique());
    expect(ref?.pending).toBeUndefined();
    expect(ref?.label).toBe("Original");
    expect(ref?.brief?.judged.opening).toBe("outcome");
  });

  test("an unreadable reply leaves neither staged text nor a copy in Activity", async () => {
    const s = await setup();
    mockOpenRouter([SAMPLE_RESUME]);
    const jobId = await s.asA.mutation(api.styleReferences.add, { source: "file", label: "Sample", text: SAMPLE_RESUME });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    const job = await s.t.run((ctx) => ctx.db.get(jobId));
    expect(job?.status).toBe("failed");
    expect(job?.result).toBeUndefined();
    expect(await s.t.run((ctx) => ctx.db.query("styleReferences").unique())).toBeNull();
  });

  test("expired samples cannot restart on a budget reset, and newer samples stay queued", async () => {
    const s = await setup();
    const sample = { source: "paste" as const, label: "Sample", text: SAMPLE_RESUME };
    const jobId = await s.asA.mutation(api.styleReferences.add, sample);
    await s.t.mutation(internal.jobs.setState, { jobId, status: "paused", pausedFor: "openrouter" });
    vi.setSystemTime(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const fresh = await s.asB.mutation(api.styleReferences.add, sample);
    expect(await s.t.mutation(internal.styleReferences.cleanupPending, {})).toBe(1);
    expect((await s.t.run((ctx) => ctx.db.get(jobId)))?.status).toBe("cancelled");
    expect(await s.t.run((ctx) => ctx.db.query("styleReferences").unique())).toMatchObject({ pending: { jobId: fresh } });
  });

  test("Google Doc read-only reader & passive update check use GET-only Drive requests, zero AI spend, and isolate per-file errors", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("driveConnections", {
        workspaceId: s.a.w,
        account: "alex@example.com",
        sealedRefresh: await seal("refresh-tok"),
        sealedAccess: await seal("access-tok"),
        accessExpiresAt: Date.now() + 3600_000,
        at: 1,
      });
    });

    const methods: { method: string; url: string }[] = [];
    let currentMeta = {
      id: "doc12345678",
      name: "North Star Resume",
      mimeType: "application/vnd.google-apps.document",
      trashed: false,
      modifiedTime: "2026-12-01T10:00:00.000Z",
      webViewLink: "https://docs.google.com/document/d/doc12345678/edit",
      capabilities: { canDownload: true },
    };
    let currentMarkdown = SAMPLE_RESUME;
    let metaStatus = 200;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      methods.push({ method, url });
      if (url.includes("/export?")) {
        return new Response(currentMarkdown, { status: 200, headers: { "Content-Type": "text/markdown" } });
      }
      if (url.includes("googleapis.com/drive/v3/files/")) {
        if (metaStatus !== 200) return new Response(JSON.stringify({ error: { message: "not found" } }), { status: metaStatus });
        return new Response(JSON.stringify(currentMeta), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    // 1. Read Doc via backend stored token
    const read = await s.asA.action(api.drive.readReferenceDoc, { fileId: "doc12345678" });
    expect(read.name).toBe("North Star Resume");
    expect(read.text).toContain("Cut warehouse dispatch latency");

    // Seed an approved reference linked to that Drive doc
    const norm = normalizeReferenceText(SAMPLE_RESUME);
    const hash = hashNormalizedText(norm);
    await s.t.run(async (ctx) => {
      await ctx.db.insert("styleReferences", {
        workspaceId: s.a.w,
        source: "drive",
        label: read.name,
        drive: {
          fileId: read.fileId,
          name: read.name,
          url: read.url,
          account: read.account,
          modifiedTime: read.modifiedTime,
          checkedAt: 1,
        },
        contentHash: hash,
        salt: "s1",
        shingles: buildShingles(norm, "s1"),
        extractor: 1,
        at: 1,
      });
    });

    // 2. Unchanged modifiedTime: metadata GET only (no export!)
    const beforeCount = methods.length;
    const r1 = await s.asA.action(api.styleReferences.checkDriveUpdate, {});
    expect(r1.status).toBe("upToDate");
    expect(methods.slice(beforeCount).some((m) => m.url.includes("/export"))).toBe(false);

    // 3. modifiedTime changed, same text: exports & hashes, still upToDate
    currentMeta = { ...currentMeta, modifiedTime: "2026-12-02T10:00:00.000Z" };
    const r2 = await s.asA.action(api.styleReferences.checkDriveUpdate, {});
    expect(r2.status).toBe("upToDate");

    // 4. modifiedTime changed AND text changed: flags updateAvailable (zero AI spend!)
    currentMeta = { ...currentMeta, modifiedTime: "2026-12-03T10:00:00.000Z" };
    currentMarkdown = `${SAMPLE_RESUME}\n• Shipped a new billing engine cutting settlement time 50%.`;
    const r3 = await s.asA.action(api.styleReferences.checkDriveUpdate, {});
    expect(r3.status).toBe("updated");
    const viewAfterUpdate = await s.asA.query(api.styleReferences.get, {});
    expect(viewAfterUpdate.reference?.drive?.updateAvailable).toBe(true);

    metaStatus = 503;
    await expect(s.asA.action(api.styleReferences.checkDriveUpdate, {})).rejects.toThrow("Couldn’t check");
    expect((await s.asA.query(api.styleReferences.get, {})).reference?.drive?.updateAvailable).toBe(true);

    // 5. Per-file 404 marks reference broken ("gone") WITHOUT breaking main driveConnections!
    metaStatus = 404;
    const r4 = await s.asA.action(api.styleReferences.checkDriveUpdate, {});
    expect(r4.status).toBe("broken");
    expect(r4.broken).toBe("gone");
    const conn = await s.t.run((ctx) => ctx.db.query("driveConnections").withIndex("by_workspace", (q) => q.eq("workspaceId", s.a.w)).unique());
    expect(conn?.broken).toBeUndefined();

    metaStatus = 200;
    const refresh = await s.asA.action(api.styleReferences.refreshFromDrive, {});
    await s.asA.mutation(api.styleReferences.stopFollowingDrive, {});
    expect((await s.t.run((ctx) => ctx.db.get(refresh)))?.status).toBe("cancelled");
    expect((await s.t.run((ctx) => ctx.db.query("styleReferences").unique()))?.pending).toBeUndefined();
    const { text, ...drive } = read;
    await expect(s.t.mutation(internal.styleReferences.queueDriveRefresh, { workspaceId: s.a.w, text, drive })).rejects.toThrow("reference changed");
    expect((await s.asA.query(api.styleReferences.get, {})).reference?.drive).toBeNull();

    // Every single Drive API request was strictly GET!
    const driveCalls = methods.filter((m) => m.url.includes("googleapis.com/drive/"));
    expect(driveCalls.length).toBeGreaterThan(0);
    for (const c of driveCalls) expect(c.method).toBe("GET");
  });
});
