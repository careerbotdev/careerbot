import JSZip from "jszip";
import { convexTest, type TestConvex, type TestConvexForDataModel } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { STARTED_ELSEWHERE, TOO_LATE } from "./connections";
import { isFrozen, pathOf, planNodes, stepFor, type DocFile } from "./drivePaths";
import type { ResumeDoc } from "./resumeDoc";
import schema from "./schema";
import { open, seal } from "./secretBox";
import { ensureWorkspace } from "./workspaces";
import { planFor } from "./drive";

const modules = import.meta.glob("./**/*.ts");
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

beforeEach(() => {
  process.env.MASTER_KEY_V1 = "99".repeat(32);
  process.env.CONVEX_SITE_URL = "https://calm-fox.convex.site";
  process.env.SITE_URL = "https://dev.example.com";
  process.env.AUTH_GOOGLE_ID = "123456-abc.apps.googleusercontent.com";
  process.env.AUTH_GOOGLE_SECRET = "google-secret";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-29T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const k of ["MASTER_KEY_V1", "CONVEX_SITE_URL", "SITE_URL", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"]) delete process.env[k];
});

const resume = (summary: string): ResumeDoc => ({ summary, experience: [{ roleKey: "acme", employer: "Acme", title: "Head of CS", bullets: [{ text: "Cut churn by 20%.", factIds: [] }] }], skills: [] });

// Google's side: the token endpoint, revoking, and a Drive that keeps what it's given. An uploaded Word document is
// kept as its text (what the Google Doc reads), with its type.
type File = { id: string; name: string; parents: string[]; mimeType: string; text?: string; uploaded?: string; trashed?: boolean };
function fakeGoogle({ account = "a@example.com", scope = `openid email ${DRIVE_SCOPE}` } = {}) {
  const files = new Map<string, File>();
  const calls: { method: string; url: string; auth: string | null; body?: string }[] = [];
  let n = 0;
  let made = 0;
  const idToken = `h.${btoa(JSON.stringify({ email: account })).replace(/=+$/, "")}.s`;
  // The multipart body as parts: each part's type and its bytes.
  const parts = (bytes: Uint8Array) =>
    Array.from(bytes, (b) => String.fromCharCode(b))
      .join("")
      .split(/--careerbot-[0-9a-f-]+/)
      .map((c) => c.replace(/^\r\n/, "").replace(/\r\n$/, ""))
      .filter((c) => c && c !== "--")
      .map((c) => ({ type: c.slice(0, c.indexOf("\r\n\r\n")).replace(/^Content-Type:\s*/i, "").split(";")[0], data: Uint8Array.from(c.slice(c.indexOf("\r\n\r\n") + 4), (ch) => ch.charCodeAt(0)) }));
  const textOf = async (docx: Uint8Array) =>
    (await (await JSZip.loadAsync(docx)).file("word/document.xml")!.async("string"))
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&");
  const move = (f: File, q: URLSearchParams) => {
    if (q.get("addParents")) f.parents = [...f.parents.filter((p) => !(q.get("removeParents") ?? "").split(",").includes(p)), q.get("addParents")!];
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : undefined;
      const bytes = init?.body instanceof Uint8Array ? init.body : undefined;
      calls.push({ method, url: url.origin + url.pathname, auth: new Headers(init?.headers).get("authorization"), body });
      if (url.href === "https://oauth2.googleapis.com/token") {
        const form = new URLSearchParams(body);
        if (form.get("grant_type") === "authorization_code") return Response.json({ access_token: "at-first", refresh_token: "rt-secret", expires_in: 3600, scope, id_token: idToken });
        return Response.json({ access_token: `at-${++n}`, expires_in: 3600 });
      }
      if (url.href.startsWith("https://oauth2.googleapis.com/revoke")) return new Response(null, { status: 200 });
      const [, api, id] = url.pathname.match(/^\/(upload\/)?drive\/v3\/files(?:\/(.+))?$/) ?? [];
      if (url.pathname.includes("/drive/v3/files")) {
        if (!new Headers(init?.headers).get("authorization")?.startsWith("Bearer at-")) return new Response(null, { status: 401 });
        const upload = api && bytes ? parts(bytes) : null;
        const meta = upload ? JSON.parse(new TextDecoder().decode(upload[0].data)) : JSON.parse(body ?? "{}");
        const file = upload?.[1] ? { uploaded: upload[1].type, text: await textOf(upload[1].data) } : null;
        if (method === "GET") {
          const f = files.get(id);
          return f ? Response.json({ parents: f.parents, trashed: !!f.trashed }) : Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 });
        }
        if (method === "POST") {
          const f: File = { id: `drive-file-${++made}`, name: meta.name, parents: meta.parents, mimeType: meta.mimeType, ...(file ?? {}) };
          files.set(f.id, f);
          return Response.json({ id: f.id });
        }
        const f = files.get(id);
        if (!f) return Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 });
        if (meta?.name) f.name = meta.name;
        if (file) Object.assign(f, file);
        move(f, url.searchParams);
        return Response.json({ id: f.id, trashed: !!f.trashed });
      }
      return new Response("not found", { status: 404 });
    }),
  );
  // Where a file sits, by name from the top of their Drive.
  const path = (f: File): string[] => (f.parents[0] === "root" || !files.has(f.parents[0]) ? [f.name] : [...path(files.get(f.parents[0])!), f.name]);
  const byPath = (p: string) => [...files.values()].find((f) => path(f).join("/") === p);
  return { files, calls, path, byPath };
}

async function setup() {
  const t = convexTest(schema, modules);
  const [a, b] = await t.run(async (ctx) => {
    const out = [];
    for (const email of ["a@example.com", "b@example.com"]) {
      const u = await ctx.db.insert("users", { email });
      out.push({ u, w: await ensureWorkspace(ctx, u) });
    }
    return out;
  });
  const w = a.w;
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("profiles", { workspaceId: w, name: "Ada Lovelace", email: "ada@example.com", links: [] });
    const directionId = await ctx.db.insert("items", { workspaceId: w, kind: "direction", status: "approved", sources: [], at: 0, data: { name: "Customer Success" } });
    const older = await ctx.db.insert("resumes", { workspaceId: w, doc: resume("First base."), model: "m", at: 1 });
    const base = await ctx.db.insert("resumes", { workspaceId: w, doc: resume("Second base."), model: "m", at: 2 });
    await ctx.db.insert("resumes", { workspaceId: w, directionId, doc: resume("CS direction."), model: "m", at: 3 });
    const companyId = await ctx.db.insert("companies", { workspaceId: w, name: "Beta", found: [], at: 0 });
    const postingId = await ctx.db.insert("postings", { workspaceId: w, companyId, provider: "lever", externalId: "1", url: "u", title: "Onboarding Manager", remote: false, firstSeen: 0, lastSeen: 0 });
    const tailored = await ctx.db.insert("resumes", { workspaceId: w, directionId, posting: "Onboarding Manager at Beta", postingId, doc: resume("Tailored to Beta."), model: "m", at: 4 });
    const pursuitId = await ctx.db.insert("pursuits", {
      workspaceId: w,
      postingId,
      companyId,
      title: "Onboarding Manager",
      company: "Beta",
      status: "preparing",
      answers: [{ question: "Why Beta?", answer: "The product.", factIds: [], at: 5 }],
      timeline: [{ at: 0, event: "started" }],
      changedAt: 0,
      at: 0,
    });
    await ctx.db.insert("letters", { workspaceId: w, pursuitId, paragraphs: [{ text: "Dear Beta, version one.", factIds: [] }], at: 6 });
    return { directionId, older, base, companyId, postingId, tailored, pursuitId };
  });
  return { t, a, b, ...ids, asA: t.withIdentity({ subject: `${a.u}|s` }), asB: t.withIdentity({ subject: `${b.u}|s` }) };
}

// Connect Drive the way a browser would: Settings' link, Google's consent (the cookie remembers the browser), back to
// Settings with the connection to finish, which the app there finishes as whoever is signed in (`finisher`: the one
// who started it unless said; null: nobody). `back` is where Google's return lands, less the connection's token.
async function connect(
  t: TestConvex<typeof schema>,
  as: TestConvexForDataModel<DataModel>,
  { cookie: sendCookie = true, finisher = as as TestConvexForDataModel<DataModel> | null } = {},
) {
  const link = new URL(await as.mutation(api.drive.connect, {}));
  const state = link.searchParams.get("state")!;
  const start = await t.fetch(`/google/drive/connect?state=${state}`);
  const google = new URL(start.headers.get("location")!);
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  const done = await t.fetch(`/google/drive/callback?code=c0de&state=${google.searchParams.get("state")}`, sendCookie ? { headers: { cookie } } : {});
  const back = done.headers.get("location")!;
  const token = new URL(back).searchParams.get("connection");
  const refused = token && finisher ? await finisher.mutation(api.connections.finish, { token }) : undefined;
  return { google, back: back.replace(/&connection=[0-9a-f]+$/, ""), token, refused };
}
const settle = (t: TestConvex<typeof schema>) => t.finishAllScheduledFunctions(vi.runAllTimers);

test("the folder's layout: the base resume on top, each direction and each tailored role in its own folder", () => {
  const doc = resume("S");
  const input = {
    contact: { name: "Ada", links: [] },
    base: { id: "r1", doc },
    directions: [{ id: "d1", name: "  Customer   Success ", resume: { id: "r2", doc } }],
    tailored: [
      { roleKey: "p1", role: "Onboarding Manager", companyKey: "c1", company: "Beta", frozen: false, resume: { id: "r3", doc }, letter: { id: "l1", text: "Hi.\n\nBye." }, answers: { id: "q1", items: [{ question: "Why?", answer: "Because." }] } },
      { roleKey: "p2", role: "Onboarding Manager", companyKey: "c1", company: "Beta", frozen: true, resume: { id: "r4", doc } },
      { roleKey: "p3", role: "", companyKey: "c2", company: null, frozen: false, letter: { id: "l2", text: "Hello." } },
      { roleKey: "p4", role: "Nothing yet", companyKey: "c3", company: "Gamma", frozen: false },
    ],
  };
  const nodes = planNodes(input);
  const paths = nodes.filter((n) => !n.folder).map((n) => pathOf(nodes, n.key).join("/"));
  expect(paths).toEqual([
    "CareerBot/Base resume",
    "CareerBot/Directions/Customer Success/Resume",
    "CareerBot/Tailored/Beta/Onboarding Manager/Resume",
    "CareerBot/Tailored/Beta/Onboarding Manager/Cover letter",
    "CareerBot/Tailored/Beta/Onboarding Manager/Answers",
    "CareerBot/Tailored/Beta/Onboarding Manager (2)/Resume",
    "CareerBot/Tailored/Other companies/Role/Cover letter",
  ]);
  // A role with nothing to keep gets no folder; every folder comes before what's in it.
  expect(nodes.some((n) => n.name === "Gamma" || n.name === "Nothing yet")).toBe(false);
  const at = new Map(nodes.map((n, i) => [n.key, i]));
  for (const n of nodes) if (n.parent !== "root") expect(at.get(n.parent)!).toBeLessThan(at.get(n.key)!);
  // Renaming a direction keeps its place (same key): its folder is renamed, its Doc left alone.
  const renamed = planNodes({ ...input, directions: [{ ...input.directions[0], name: "Support" }] });
  const folder = renamed.find((n) => n.key === "folder:direction:d1")!;
  const written = { fileId: "f", name: "Customer Success", parentKey: "folder:directions" };
  expect(stepFor(folder, written)).toBe("move");
  const d = renamed.find((n) => n.key === "direction:d1") as DocFile;
  expect(stepFor(d, { fileId: "g", name: d.name, parentKey: d.parent, hash: d.hash })).toBe("skip");
  expect(stepFor(d, { fileId: "g", name: d.name, parentKey: d.parent, hash: "older" })).toBe("update");
  expect(stepFor(d, null)).toBe("create");
});

test("the freeze rule: a tailored file is written as sent once its pursuit reaches Applied or later, then never again", () => {
  expect([null, undefined, "preparing", "contacted", "inConversation", "applied", "interviewing", "offer", "closed"].map(isFrozen)).toEqual([false, false, false, false, false, true, true, true, true]);
  const doc = resume("S");
  const node = (frozen: boolean, summary = "S") =>
    planNodes({ contact: null, base: null, directions: [], tailored: [{ roleKey: "p", role: "R", companyKey: "c", company: "C", frozen, resume: { id: "r", doc: { ...doc, summary } } }] }).find((n) => !n.folder) as DocFile;
  const row = (n: DocFile, frozen?: boolean) => ({ fileId: "f", name: n.name, parentKey: n.parent, hash: n.hash, frozen });
  // Left Preparing with the Doc already reading as sent: only marked frozen. Different: written once.
  expect(stepFor(node(true), row(node(false)))).toBe("mark");
  expect(stepFor(node(true, "As sent"), row(node(false)))).toBe("update");
  // Once frozen, nothing changes it.
  expect(stepFor(node(true, "Changed later"), row(node(true), true))).toBe("skip");
  // Back in Preparing, it's kept in step again.
  expect(stepFor(node(false, "Changed later"), row(node(true), true))).toBe("update");
  expect(stepFor(node(false), row(node(false), true))).toBe("mark");
});

test("Drive links expire at 30 minutes; cleanup drains abandoned links but leaves new links and active Drive alone", async () => {
  const { t, a, asA } = await setup();
  const google = fakeGoogle();
  const old = new URL(await asA.mutation(api.drive.connect, {}));
  const cookie = (await t.fetch(old.pathname + old.search)).headers.get("set-cookie")!.split(";")[0];
  await t.run(async (ctx) => {
    for (let i = 0; i < 100; i++) await ctx.db.insert("driveLinks", { workspaceId: a.w, token: `old${i}`, expiresAt: Date.now() });
  });
  vi.setSystemTime(Date.now() + 30 * 60_000);
  const callback = `/google/drive/callback?code=good&state=${old.searchParams.get("state")}`;
  expect((await t.fetch(callback, { headers: { cookie } })).headers.get("location")).toContain("drive=failed");
  expect(google.calls).toEqual([]);
  await connect(t, asA);
  const fresh = new URL(await asA.mutation(api.drive.connect, { from: "today" }));
  await t.mutation(internal.connections.expireLinks, {});
  await settle(t);
  expect((await t.run((ctx) => ctx.db.query("driveLinks").unique()))?.token).toBe(fresh.searchParams.get("state"));
  expect((await asA.query(api.drive.status, {})).connected?.account).toBe("a@example.com");
  expect(google.calls.some((c) => c.url.endsWith("/revoke"))).toBe(false);
});

test("a self-hosted Drive return to Today works once in the original browser", async () => {
  vi.stubEnv("CAREERBOT_MODE", "self-hosted");
  const { t, asA } = await setup();
  process.env.SITE_URL = "http://localhost:3000/";
  process.env.CONVEX_SITE_URL = "http://localhost:3211/";
  const google = fakeGoogle();
  const link = new URL(await asA.mutation(api.drive.connect, { from: "today" }));
  const start = await t.fetch(link.pathname + link.search);
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  expect(new URL(start.headers.get("location")!).searchParams.get("redirect_uri")).toBe("http://localhost:3211/google/drive/callback");
  const callback = `/google/drive/callback?code=good&state=${link.searchParams.get("state")}`;
  const done = await t.fetch(callback, { headers: { cookie } });
  expect(done.headers.get("location")).toMatch(/^http:\/\/localhost:3000\/\?step=drive&drive=connected&connection=/);
  expect((await t.fetch(callback, { headers: { cookie } })).headers.get("location")).toContain("drive=failed");
  expect(google.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(1);
});

// RFC 7636, Appendix B. An actual S256 pair independent of the server implementation.
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const sampleArgs = { switchAccount: false, challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" };

test("Taste: a Google return only unlocks one online grant in the starting workspace and tab", async () => {
  const { t, asA, asB } = await setup();
  const { calls } = fakeGoogle({ scope: DRIVE_SCOPE });
  const google = new URL(await asA.mutation(api.drive.startSample, sampleArgs));
  expect(Object.fromEntries(google.searchParams)).toMatchObject({
    scope: DRIVE_SCOPE, trigger_onepick: "true", access_type: "online", prompt: "consent",
    mimetypes: "application/vnd.google-apps.document", code_challenge: sampleArgs.challenge, code_challenge_method: "S256",
  });
  expect(google.href).not.toContain(verifier);
  const state = google.searchParams.get("state");
  expect((await t.fetch(`/google/drive/connect?state=${state}`)).headers.get("location")).toContain("drive=failed");
  const callback = `/google/drive/callback?code=single-use&picked_file_ids=sample-doc&state=${state}`;
  const back = new URL((await t.fetch(callback)).headers.get("location")!);
  expect(back.pathname).toBe("/goals/taste");
  expect(back.search).toBe("");
  expect(back.href).not.toMatch(/sample-doc|single-use/);
  expect((await t.fetch(callback)).headers.get("location")).toContain("#drive-sample=failed");
  const ticket = back.hash.slice("#drive-sample=".length);
  expect(ticket).not.toBe(state);
  await expect(asB.action(api.drive.finishSample, { ticket, verifier })).rejects.toThrow("expired");
  await expect(asA.action(api.drive.finishSample, { ticket, verifier: "wrong-tab" })).rejects.toThrow("expired");
  expect(calls).toHaveLength(0);
  expect(await asA.action(api.drive.finishSample, { ticket, verifier })).toEqual({ token: "at-first", fileId: "sample-doc" });
  expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toMatchObject({ code_verifier: verifier, code: "single-use" });
  await expect(asA.action(api.drive.finishSample, { ticket, verifier })).rejects.toThrow("expired");
  expect(calls).toHaveLength(1);
  expect((await asA.query(api.drive.status, {})).connected).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("driveLinks").collect())).toEqual([]);
});

test("Taste: no consent, missing, repeated or multiple Docs and expired tickets never connect or exchange codes", async () => {
  const { t, asA } = await setup();
  const { calls } = fakeGoogle({ scope: DRIVE_SCOPE });
  const returnWith = async (params: string) => {
    const url = new URL(await asA.mutation(api.drive.startSample, sampleArgs));
    const result = await t.fetch(`/google/drive/callback?state=${url.searchParams.get("state")}&${params}`);
    return new URL(result.headers.get("location")!).hash.slice("#drive-sample=".length);
  };
  expect(await returnWith("error=access_denied")).toBe("cancel");
  for (const params of ["code=ok", "picked_file_ids=first-doc", "code=ok&picked_file_ids=first-doc,second-doc", "code=ok&picked_file_ids=first-doc&picked_file_ids=second-doc"]) {
    expect(await returnWith(params)).toBe("failed");
  }
  const ticket = await returnWith("code=ok&picked_file_ids=first-doc");
  vi.advanceTimersByTime(301_000);
  await expect(asA.action(api.drive.finishSample, { ticket, verifier })).rejects.toThrow("expired");
  expect(calls).toHaveLength(0);
  expect((await asA.query(api.drive.status, {})).connected).toBeNull();
});

test("Taste can open Google's picker without connecting Drive or enabling resume sync", async () => {
  const { t, asA } = await setup();
  vi.stubEnv("GOOGLE_PICKER_KEY", "browser-key");
  await expect(t.query(api.drive.samplePicker, {})).rejects.toThrow("Sign in");
  expect(await asA.query(api.drive.samplePicker, {})).toEqual({
    clientId: "123456-abc.apps.googleusercontent.com", appId: "123456", apiKey: "browser-key", account: null, canRedirect: true,
  });
  expect((await asA.query(api.drive.status, {})).connected).toBeNull();
  vi.stubEnv("GOOGLE_PICKER_KEY", "");
  expect(await asA.query(api.drive.samplePicker, {})).toBeNull();
});

test("connecting keeps the tokens sealed, for the workspace and browser that started it, and only with Drive access", async () => {
  const s = await setup();
  expect(await s.asA.query(api.drive.status, {})).toEqual({ ready: true, picker: null, connected: null });
  const g = fakeGoogle();
  const { google, back } = await connect(s.t, s.asA);
  expect(google.origin + google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(google.searchParams)).toMatchObject({
    client_id: "123456-abc.apps.googleusercontent.com",
    redirect_uri: "https://calm-fox.convex.site/google/drive/callback",
    scope: `openid email ${DRIVE_SCOPE}`,
    access_type: "offline",
  });
  expect(back).toBe("https://dev.example.com/settings?section=connections&drive=connected");
  const conn = (await s.t.run((ctx) => ctx.db.query("driveConnections").collect()))[0];
  expect(conn).toMatchObject({ workspaceId: s.a.w, account: "a@example.com" });
  expect(conn.sealedRefresh).not.toContain("rt-secret");
  expect(await open(conn.sealedRefresh)).toBe("rt-secret");
  expect(await open(conn.sealedAccess!)).toBe("at-first");
  // Nothing a client reads carries a token.
  const status = await s.asA.query(api.drive.status, {});
  expect(status.connected).toMatchObject({ account: "a@example.com", place: "My Drive" });
  expect(JSON.stringify(status)).not.toMatch(/at-first|rt-secret|sealed/);
  expect(await s.asB.query(api.drive.status, {})).toMatchObject({ connected: null });
  vi.stubEnv("GOOGLE_PICKER_KEY", "browser-key");
  const picker = await s.asA.query(api.drive.samplePicker, {});
  expect(picker?.account).toBe("a@example.com");
  expect(JSON.stringify(picker)).not.toMatch(/at-first|rt-secret|sealed/);
  expect((await s.asB.query(api.drive.samplePicker, {}))?.account).toBeNull();
  // A link used, made up, or finished in another browser does nothing.
  expect((await s.t.fetch("/google/drive/callback?code=c0de&state=guess")).headers.get("location")).toBe("https://dev.example.com/settings?section=connections&drive=failed");
  expect((await connect(s.t, s.asB, { cookie: false })).back).toBe("https://dev.example.com/settings?section=connections&drive=failed");
  expect(await s.asB.query(api.drive.status, {})).toMatchObject({ connected: null });
  // Drive access unticked on Google's screen: nothing kept, and what Google gave is revoked.
  const denied = fakeGoogle({ scope: "openid email" });
  expect((await connect(s.t, s.asB)).back).toBe("https://dev.example.com/settings?section=connections&drive=denied");
  expect(await s.asB.query(api.drive.status, {})).toMatchObject({ connected: null });
  expect(denied.calls.some((c) => c.url === "https://oauth2.googleapis.com/revoke")).toBe(true);
  expect(g.calls.some((c) => c.url === "https://oauth2.googleapis.com/revoke")).toBe(false);
});

// Someone starts connecting in their own workspace and gets you to finish it on Google's screen: your Drive would go to
// their workspace. Back in your session it's refused, dropped and revoked; so is one finished by anyone but the person
// who started it, one left too long, and one already used.
test("a Drive connection is kept only for the person who started it, once, in time; anything else is refused and revoked", async () => {
  const s = await setup();
  const g = fakeGoogle();
  const revokes = () => g.calls.filter((c) => c.url === "https://oauth2.googleapis.com/revoke").length;
  const held = () => s.t.run((ctx) => ctx.db.query("pendingConnections").collect());

  const csrf = await connect(s.t, s.asB, { finisher: s.asA });
  expect(csrf.back).toBe("https://dev.example.com/settings?section=connections&drive=connected");
  expect(csrf.refused).toBe(STARTED_ELSEWHERE);
  for (const as of [s.asA, s.asB]) expect((await as.query(api.drive.status, {})).connected).toBeNull();
  expect(await held()).toEqual([]);
  await settle(s.t);
  expect(revokes()).toBe(1);
  // Dropped: the one who started it can't finish it afterwards either.
  expect(await s.asB.mutation(api.connections.finish, { token: csrf.token! })).toBe(TOO_LATE);
  expect((await s.asB.query(api.drive.status, {})).connected).toBeNull();

  // Someone else in the same workspace: refused too.
  const c = await s.t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: "c@example.com" });
    await ctx.db.insert("memberships", { workspaceId: s.a.w, userId });
    return userId;
  });
  expect((await connect(s.t, s.asA, { finisher: s.t.withIdentity({ subject: `${c}|s` }) })).refused).toBe(STARTED_ELSEWHERE);
  expect((await s.asA.query(api.drive.status, {})).connected).toBeNull();

  // Never finished: dropped and revoked once its time is up, and refused after.
  const left = await connect(s.t, s.asB, { finisher: null });
  expect(await held()).toHaveLength(1);
  await settle(s.t);
  expect(await held()).toEqual([]);
  expect(revokes()).toBe(3);
  expect(await s.asB.mutation(api.connections.finish, { token: left.token! })).toBe(TOO_LATE);

  // Their own, finished in time: kept, and the same token again does nothing.
  const own = await connect(s.t, s.asA);
  expect(own.refused).toBeNull();
  expect((await s.asA.query(api.drive.status, {})).connected).toMatchObject({ account: "a@example.com" });
  expect(await s.asA.mutation(api.connections.finish, { token: own.token! })).toBe(TOO_LATE);
  expect(revokes()).toBe(3);
});

test("syncing makes the folder and its Docs, and a kept version updates the same Doc in place", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await connect(s.t, s.asA);
  await settle(s.t);
  const docs = [...g.files.values()].filter((f) => f.mimeType === "application/vnd.google-apps.document").map((f) => g.path(f).join("/"));
  expect(docs.sort()).toEqual([
    "CareerBot/Base resume",
    "CareerBot/Directions/Customer Success/Resume",
    "CareerBot/Tailored/Beta/Onboarding Manager/Answers",
    "CareerBot/Tailored/Beta/Onboarding Manager/Cover letter",
    "CareerBot/Tailored/Beta/Onboarding Manager/Resume",
  ]);
  const base = g.byPath("CareerBot/Base resume")!;
  // Written as the Word document Download Word saves, so the Google Doc reads like the PDF.
  expect(base.uploaded).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  expect(base.text).toContain("Second base.");
  expect(base.text).toContain("Ada Lovelace");
  expect(base.text).toContain("EXPERIENCE");
  expect(g.byPath("CareerBot")!.parents).toEqual(["root"]);
  expect(await s.asA.query(api.drive.fileFor, { id: s.base })).toMatchObject({ url: `https://docs.google.com/document/d/${base.id}/edit`, holdsThis: true, error: null });
  // Nothing changed: a look finds nothing to do and Drive isn't called.
  const before = g.calls.length;
  await s.t.mutation(internal.drive.check, { workspaceId: s.a.w });
  await settle(s.t);
  expect(g.calls.length).toBe(before);

  // Restore the first version: the same Doc takes it, in place.
  const restored = await s.asA.mutation(api.resume.restore, { id: s.older });
  await settle(s.t);
  expect(g.byPath("CareerBot/Base resume")!.id).toBe(base.id);
  expect(g.files.get(base.id)!.text).toContain("First base.");
  expect(g.calls.filter((c) => c.method === "PATCH" && c.url.endsWith(`/upload/drive/v3/files/${base.id}`))).toHaveLength(1);
  const row = await s.t.run((ctx) => ctx.db.query("driveFiles").withIndex("by_workspace_key", (q) => q.eq("workspaceId", s.a.w).eq("key", "base")).unique());
  expect(row).toMatchObject({ fileId: base.id, sourceId: restored });
  // Only what changed was written.
  expect(g.calls.slice(before).filter((c) => c.url.includes("/drive/v3/")).map((c) => c.method)).toEqual(["PATCH"]);

  // A renamed direction renames its folder; the Doc stays where it is.
  await s.t.run((ctx) => ctx.db.patch(s.directionId, { data: { name: "Support" } }));
  await s.t.mutation(internal.drive.check, { workspaceId: s.a.w });
  await settle(s.t);
  expect(g.byPath("CareerBot/Directions/Support/Resume")).toBeDefined();

  // A Doc deleted in Drive is made again; the kept token is refreshed once it runs out.
  g.files.delete(base.id);
  vi.setSystemTime(new Date("2026-09-29T14:00:00Z"));
  await s.asA.mutation(api.drive.syncNow, {});
  await settle(s.t);
  expect(g.byPath("CareerBot/Base resume")!.id).not.toBe(base.id);
  expect(g.calls.filter((c) => c.url === "https://oauth2.googleapis.com/token")).toHaveLength(2);
});

test("a tailored resume, letter and answers stop changing once the pursuit is applied, and follow again back in Preparing", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await connect(s.t, s.asA);
  await settle(s.t);
  const letter = g.byPath("CareerBot/Tailored/Beta/Onboarding Manager/Cover letter")!;
  await s.asA.mutation(api.pursuits.setStatus, { id: s.pursuitId, status: "applied" });
  await settle(s.t);
  expect(await s.asA.query(api.drive.fileFor, { id: s.tailored })).toMatchObject({ frozen: true, holdsThis: true });
  // Changed after it was sent: Drive keeps it as sent.
  await s.t.run(async (ctx) => {
    await ctx.db.insert("letters", { workspaceId: s.a.w, pursuitId: s.pursuitId, paragraphs: [{ text: "Dear Beta, version two.", factIds: [] }], at: 7 });
    await ctx.db.patch(s.tailored, { doc: resume("Tailored again.") });
  });
  const before = g.calls.length;
  await s.t.mutation(internal.drive.check, { workspaceId: s.a.w });
  await s.asA.mutation(api.drive.syncNow, {});
  await settle(s.t);
  // Try again looks at every file, and changes none of these.
  expect(g.calls.slice(before).filter((c) => c.url.includes("/drive/v3/") && c.method !== "GET")).toEqual([]);
  expect(g.files.get(letter.id)!.text).toContain("version one");
  // Back to Preparing: kept in step again, in the same Docs.
  await s.asA.mutation(api.pursuits.setStatus, { id: s.pursuitId, status: "preparing" });
  await settle(s.t);
  expect(g.files.get(letter.id)!.text).toContain("version two");
  expect(g.byPath("CareerBot/Tailored/Beta/Onboarding Manager/Resume")!.text).toContain("Tailored again.");
});

test("answers changed after Apply, before Drive ever synced, reach Drive as they were sent", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await s.asA.mutation(api.pursuits.setStatus, { id: s.pursuitId, status: "applied" });
  await s.asA.mutation(api.pursuits.saveAnswer, { id: s.pursuitId, question: "Why Beta?", answer: "Changed after it was sent.", at: 5 });
  await connect(s.t, s.asA);
  await settle(s.t);
  const answers = g.byPath("CareerBot/Tailored/Beta/Onboarding Manager/Answers")!;
  expect(answers.text).toContain("The product.");
  expect(answers.text).not.toContain("Changed after it was sent.");
});

test("the CareerBot folder moves to the folder they choose and back on Undo, never into itself", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await connect(s.t, s.asA);
  await settle(s.t);
  const root = g.byPath("CareerBot")!;
  // Their own CareerBot folder, or one inside it, can't hold it.
  for (const inside of [root, g.byPath("CareerBot/Tailored")!])
    await expect(s.asA.mutation(api.drive.setFolder, { parentId: inside.id, parentName: inside.name })).rejects.toThrow("Choose a folder outside it");
  expect(root.parents).toEqual(["root"]);
  const before = await s.asA.mutation(api.drive.setFolder, { parentId: "their-job-search", parentName: "Job search" });
  await settle(s.t);
  expect(root.parents).toEqual(["their-job-search"]);
  expect((await s.asA.query(api.drive.status, {})).connected).toMatchObject({ place: "Job search" });
  await s.asA.mutation(api.drive.unsetFolder, before);
  await settle(s.t);
  expect(root.parents).toEqual(["root"]);
  expect((await s.asA.query(api.drive.status, {})).connected).toMatchObject({ place: "My Drive" });
});

test("each workspace syncs only its own; disconnecting revokes, stops syncing and leaves the files", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await connect(s.t, s.asA);
  await connect(s.t, s.asB);
  await settle(s.t);
  const rows = await s.t.run((ctx) => ctx.db.query("driveFiles").collect());
  // B has nothing yet but its own CareerBot folder.
  expect(rows.filter((r) => r.workspaceId === s.b.w).map((r) => r.key)).toEqual(["root"]);
  expect(rows.filter((r) => r.workspaceId === s.a.w).length).toBeGreaterThan(5);
  expect([...g.files.values()].filter((f) => f.name === "CareerBot")).toHaveLength(2);
  // B can't see A's resume in Drive, or anything about it.
  expect(await s.asB.query(api.drive.fileFor, { id: s.base })).toBeNull();
  expect((await s.asB.query(api.drive.status, {})).connected).toMatchObject({ files: 0 });

  const count = g.files.size;
  await s.asA.action(api.drive.disconnect, {});
  const revoke = g.calls.find((c) => c.url === "https://oauth2.googleapis.com/revoke")!;
  expect(new URLSearchParams(revoke.body).get("token")).toBe("rt-secret");
  expect((await s.asA.query(api.drive.status, {})).connected).toBeNull();
  expect(await s.asA.query(api.drive.fileFor, { id: s.base })).toBeNull();
  await s.asA.mutation(api.resume.restore, { id: s.older });
  await settle(s.t);
  expect(g.files.size).toBe(count);
  await expect(s.asA.mutation(api.drive.syncNow, {})).rejects.toThrow("Connect Google Drive first");
  expect((await s.asB.query(api.drive.status, {})).connected).not.toBeNull();
});

test("the daily safety net reaches every connected workspace however many there are, a page at a time, not a broken one", async () => {
  const t = convexTest(schema, modules);
  const g = fakeGoogle();
  const sealedRefresh = await seal("rt-secret");
  await t.run(async (ctx) => {
    // More connections than a page holds, and one Google stopped accepting.
    for (let i = 0; i <= 250; i++) {
      const workspaceId = await ctx.db.insert("workspaces", { name: `W${i}` });
      await ctx.db.insert("driveConnections", { workspaceId, account: "a@example.com", sealedRefresh, at: 0, ...(i === 0 ? { broken: "Connect again." } : {}) });
    }
  });
  await t.mutation(internal.drive.checkAll, {});
  const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(scheduled.filter((f) => f.scheduledTime <= Date.now()).length).toBeLessThanOrEqual(20);
  expect(scheduled.some((f) => f.scheduledTime >= Date.now() + 1000)).toBe(true);
  await settle(t);
  expect([...g.files.values()].filter((f) => f.name === "CareerBot")).toHaveLength(250);
}, 30_000);

test("contact and layout edits coalesce into one check, update live Docs, and leave the sent package frozen", async () => {
  const s = await setup();
  const g = fakeGoogle();
  await connect(s.t, s.asA);
  await settle(s.t);
  await s.asA.mutation(api.pursuits.setStatus, { id: s.pursuitId, status: "applied" });
  await settle(s.t);
  const base = g.byPath("CareerBot/Base resume")!;
  const sent = g.byPath("CareerBot/Tailored/Beta/Onboarding Manager/Resume")!;
  const frozenText = sent.text;
  const before = g.calls.length;
  await s.asA.mutation(api.profile.save, { name: "Ada Byron", email: "ada@new.example", phone: "", location: "London", links: [] });
  await s.asA.mutation(api.resume.setRole, { id: s.base, role: { roleKey: "acme", title: "translated", translated: "Customer Success Lead" } });
  await s.asA.mutation(api.resume.setBullet, { id: s.base, text: "Cut churn by 20%.", roleKey: "acme", state: "hidden" });
  const scheduled = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const pending = scheduled.filter((f) => f.state.kind === "pending");
  expect(pending).toHaveLength(1);
  await s.t.mutation(internal.drive.checkAll, {});
  const afterSweep = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(afterSweep.filter((f) => f.state.kind === "pending")).toEqual(pending);
  expect(g.calls.length).toBe(before);
  await settle(s.t);
  expect(base.text).toContain("Ada Byron");
  expect(base.text).toContain("ada@new.example");
  expect(base.text).toContain("Customer Success Lead");
  expect(base.text).not.toContain("Cut churn");
  expect(sent.text).toBe(frozenText);
  expect(g.calls.slice(before).filter((c) => c.method === "PATCH" && c.url.endsWith(`/upload/drive/v3/files/${base.id}`))).toHaveLength(1);
  const after = g.calls.length;
  await s.t.mutation(internal.drive.checkAll, {});
  await settle(s.t);
  expect(g.calls.length).toBe(after);
});

test("source rejection and restoration change the live plan without touching a sent package", async () => {
  const s = await setup();
  const g = fakeGoogle();
  const { narrativeId, factId } = await s.t.run(async (ctx) => {
    const narrativeId = await ctx.db.insert("narratives", { workspaceId: s.a.w, kind: "career", title: "Acme", body: "Cut churn.", version: 1, updatedAt: 0 });
    const factId = await ctx.db.insert("items", { workspaceId: s.a.w, kind: "fact", status: "approved", roleKey: "acme", data: { text: "Cut churn by 20%." }, sources: [{ narrativeId, version: 1, quotes: ["Cut churn."] }], at: 0 });
    for (const id of [s.base, s.tailored]) await ctx.db.patch(id, { doc: { ...resume("S"), experience: [{ ...resume("S").experience[0], bullets: [{ text: "Cut churn by 20%.", factIds: [factId] }] }] } });
    return { narrativeId, factId };
  });
  await s.asA.mutation(api.pursuits.setStatus, { id: s.pursuitId, status: "applied" });
  await connect(s.t, s.asA);
  await settle(s.t);
  const plan = () => s.t.query(internal.drive.syncInputs, { workspaceId: s.a.w });
  const cites = async (key: string) => {
    const node = (await plan())!.nodes.find((n) => n.key === key) as DocFile;
    return node.content.kind === "resume" ? node.content.doc.experience[0].bullets[0].factIds : [];
  };
  expect(await cites("base")).toEqual([factId]);
  await s.asA.mutation(api.sources.reject, { source: { narrativeId } });
  await settle(s.t);
  expect(await cites("base")).toEqual([]);
  expect(await cites(`resume:${s.postingId}`)).toEqual([factId]);
  await s.asA.mutation(api.sources.restore, { source: { narrativeId } });
  await settle(s.t);
  expect(await cites("base")).toEqual([factId]);
  expect(g.byPath("CareerBot/Base resume")).toBeDefined();
});

test("tailored plans seek current versions across repeated text, role identities and pasted histories", async () => {
  const s = await setup();
  const { secondPosting, latest, pasted } = await s.t.run(async (ctx) => {
    const secondPosting = await ctx.db.insert("postings", { workspaceId: s.a.w, companyId: s.companyId, provider: "lever", externalId: "2", url: "u2", title: "Second role", remote: false, firstSeen: 0, lastSeen: 0 });
    const posting = "Identical imported posting text";
    for (let at = 10; at < 210; at++) await ctx.db.insert("resumes", { workspaceId: s.a.w, directionId: s.directionId, postingId: s.postingId, posting, doc: resume(`Old ${at}`), model: "m", at });
    const latest = await ctx.db.insert("resumes", { workspaceId: s.a.w, directionId: s.directionId, postingId: s.postingId, posting, doc: resume("Newest for first role"), model: "m", at: 300 });
    await ctx.db.insert("resumes", { workspaceId: s.a.w, directionId: s.directionId, postingId: secondPosting, posting, doc: resume("Separate role, same text"), model: "m", at: 400 });
    await ctx.db.insert("resumes", { workspaceId: s.a.w, directionId: s.directionId, posting, doc: resume("Older pasted"), model: "m", at: 450 });
    const pasted = await ctx.db.insert("resumes", { workspaceId: s.a.w, directionId: s.directionId, posting, doc: resume("Newest pasted"), model: "m", at: 500 });
    return { secondPosting, latest, pasted };
  });
  const nodes = await s.t.run((ctx) => planFor(ctx, s.a.w, undefined));
  const docs = nodes.filter((n): n is DocFile => !n.folder && n.content.kind === "resume");
  expect(docs.find((n) => n.key === `resume:${s.postingId}`)?.sourceId).toBe(latest);
  expect(docs.find((n) => n.key === `resume:${secondPosting}`)?.content).toMatchObject({ doc: { summary: "Separate role, same text" } });
  expect(docs.find((n) => n.sourceId === pasted)?.content).toMatchObject({ doc: { summary: "Newest pasted" } });
  expect(docs).toHaveLength(5); // Base, direction, two open roles, and one pasted role.
});
