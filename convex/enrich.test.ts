import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { PAGE_BYTES } from "./boards";
import { countryCode, countryName } from "./limitBuckets";
import { apolloRead, inWorkArea, readCompany } from "./enrich";
import { matchesTitle } from "./boards";
import { boardOwner, namesCompany } from "./boardFinder";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { ensureWorkspace } from "./workspaces";

test("a job matches a target title by its core words, ignoring seniority", () => {
  expect(matchesTitle("Senior Enterprise Account Executive, Defense", "Enterprise Account Executive")).toBe(true);
  expect(matchesTitle("Director of Solutions Consulting", "Solutions Consultant")).toBe(false);
  expect(matchesTitle("Solutions Consultant II", "Principal Solutions Consultant")).toBe(true);
  expect(matchesTitle("Account Manager", "Enterprise Account Executive")).toBe(false);
});

test("a role counts only where they said they'd work: named countries, remote only if remote is fine", () => {
  const area = (countries: string[], remoteOk = true) => ({
    countries, remoteOk, limits: [{ kind: "location", firm: true, rule: { countries, modes: remoteOk ? undefined : ["onsite", "hybrid"] } }],
  });
  const us = area(["US"]);
  const role = (location: string | undefined, remote = false) => ({ location, remote });
  for (const l of ["US, CA, Santa Clara", "Austin, TX", "Remote - US", "New York, NY", "United States"]) expect(inWorkArea(role(l), us)).toBe(true);
  for (const l of ["Remote - Bengaluru, India", "Bengaluru", "Jakarta, Indonesia", "London, UK", "Paris, France", "Toronto, Canada"]) expect(inWorkArea(role(l, true), us)).toBe(false);
  expect(inWorkArea(role("Remote", true), us)).toBe(true);
  expect(inWorkArea(role("Remote", true), area(["US"], false))).toBe(false);
  expect(inWorkArea(role(undefined), us)).toBe(true);
  expect(inWorkArea(role("Toronto, Canada"), area(["US", "CA"]))).toBe(true);
  const scoped = { ...us, limits: [...us.limits, { kind: "location", firm: false, appliesTo: ["Sales"], rule: { countries: ["US"] } }] };
  expect(inWorkArea(role("Toronto, Canada"), scoped, "Sales")).toBe(true);
  expect(inWorkArea(role("Toronto, Canada"), scoped, "Design")).toBe(false);
  expect(inWorkArea(role("Atlanta, Georgia"), us)).toBe(true);
  expect(inWorkArea(role("Bengaluru, India"), null)).toBe(true);
  // Apollo postings can carry only a country.
  expect(inWorkArea(role("India", true), us)).toBe(false);
  expect(inWorkArea(role("Germany"), us)).toBe(false);
  // Apollo gives ISO codes; they're turned into names first, so "IN" is India, not Indiana.
  for (const code of ["IN", "DE"]) expect(inWorkArea(role(countryName(countryCode(code)!), true), us)).toBe(false);
});

test("a posting with no title never matches and never crashes the pass", () => {
  expect(matchesTitle(undefined as unknown as string, "Account Executive")).toBe(false);
});

afterEach(() => vi.unstubAllGlobals());

for (const branch of ["homepage", "careers", "jobs", "reader homepage", "reader careers"] as const) {
  for (const oversized of [false, true]) {
    test(`company ${branch} keeps useful text and board links${oversized ? " while bounding and cancelling an oversized body" : ""}`, async () => {
      const site = "https://acme.com";
      const homeText = "<meta name=\"description\" content=\"Build rockets.\"><h1>Useful company text</h1>";
      const boardLink = "<a href=\"https://boards.greenhouse.io/acme\">Careers</a>";
      const cancel = vi.fn();
      const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
        controller.enqueue(new TextEncoder().encode((homeText + boardLink).padEnd(PAGE_BYTES + 100, " ")));
      });
      const selected = oversized
        ? new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }))
        : new Response(homeText + boardLink);
      const text = vi.spyOn(selected, "text");
      const selectedUrl = branch === "homepage" ? site
        : branch === "careers" ? `${site}/careers`
          : branch === "jobs" ? `${site}/jobs`
            : branch === "reader homepage" ? `https://r.jina.ai/${site}`
              : `https://r.jina.ai/${site}/careers`;
      Object.defineProperty(selected, "url", { value: selectedUrl });
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
        const url = String(input).replace(/\/$/, "");
        calls.push(url);
        if (url === selectedUrl) return selected;
        if (url === "https://boards-api.greenhouse.io/v1/boards/acme/jobs?pay_transparency=true") {
          return Response.json({ jobs: [{ id: 1, title: "Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/1", content: "<p>Build rockets.</p>" }] });
        }
        if (url === site && branch !== "reader homepage") return new Response(homeText);
        return new Response(null, { status: 404 });
      }));
      const result = await readCompany({ name: "Acme", domain: "acme.com" }, [], null, null, null);
      expect(result.text).toContain("Useful company text");
      expect(result.details.siteDescription).toBe("Build rockets.");
      expect(result.details.board?.provider).toBe("greenhouse");
      expect(result.details.jobs?.open).toBe(1);
      expect(calls).toContain(selectedUrl);
      expect(result.details.sources).toContain(branch.startsWith("reader")
        ? `${site}${branch === "reader careers" ? "/careers" : ""} (through a reader)`
        : selectedUrl);
      expect(text).not.toHaveBeenCalled();
      if (oversized) {
        expect(pull).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledTimes(1);
      }
    });
  }
}

// A Brave result for a Greenhouse board, its listing with one Engineer role, and its board page (`page`).
function stubSearchBoard(company: string, tenant: string, title: string, page: string) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.startsWith("https://api.search.brave.com/")) return Response.json({ web: { results: [{ url: `https://boards.greenhouse.io/${tenant}`, title }] } });
    if (url === `https://boards-api.greenhouse.io/v1/boards/${tenant}/jobs?pay_transparency=true`) return Response.json({ jobs: [{ id: 1, title: "Engineer", absolute_url: `https://boards.greenhouse.io/${tenant}/jobs/1` }] });
    if (url === `https://boards.greenhouse.io/${tenant}`) return new Response(page);
    if (url === `https://${company}`) return new Response("<h1>Company products</h1>");
    return new Response(null, { status: 404 });
  }));
}
const fill = (name: string, domain: string) => readCompany({ name, domain }, [{ direction: "Engineering", titles: ["Engineer"] }], "fixture-key", null, null);

test("interleaved reads of the same Workday board search only the current workspace's titles", async () => {
  const company = { name: "Kestrel", domain: "kestrel.example", boardUrl: "https://kestrel.wd5.myworkdayjobs.com/External" };
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const searches: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    if (url.hostname === company.domain) return new Response("<h1>Kestrel</h1>");
    const { searchText } = JSON.parse(String(init.body));
    searches.push(searchText);
    if (searches.length === 1) {
      started.resolve();
      await resume.promise;
    }
    return Response.json({ total: 100, jobPostings: searchText ? [{ title: searchText, externalPath: `/job/${searchText}` }] : [] });
  }));
  const first = readCompany(company, [{ direction: "Operations", titles: ["Planner"] }], null, null, null);
  await started.promise;
  const second = await readCompany(company, [{ direction: "Transport", titles: ["Driver"] }], null, null, null);
  resume.resolve();
  expect((await first).details.jobs?.matching.map((j) => j.title)).toEqual(["Planner"]);
  expect(second.details.jobs?.matching.map((j) => j.title)).toEqual(["Driver"]);
  await readCompany(company, [], null, null, null);
  expect(searches).toEqual(["", "", "Driver", "Planner", ""]);
});

test("a board found by search is attached only when its page links to the company's website, whatever its name", async () => {
  // Its tenant isn't the company's name, but its page links to the company's site.
  stubSearchBoard("ft.com", "financialtimes33", "Jobs at Financial Times", `<a href="https://www.ft.com/">FT.com</a>`);
  const linked = await fill("Financial Times", "ft.com");
  expect(linked.details.board).toMatchObject({ provider: "greenhouse", slug: "financialtimes33", foundBy: "Brave Search" });
  expect(linked.details.jobs?.matching[0].title).toBe("Engineer");
  // The name matches everywhere, but nothing on its page points to the company's site.
  stubSearchBoard("acme.com", "acme", "Jobs at Acme", "<h1>Acme</h1> Visit acme.com for more.");
  const named = await fill("Acme", "acme.com");
  expect(named.details.board).toBeUndefined();
  expect(named.details.jobs).toBeUndefined();
});

test("the job board vendor's own name never attaches a customer's board, nor its own", async () => {
  for (const tenant of ["skillable", "greenhouse"]) {
    stubSearchBoard("greenhouse.com", tenant, `${tenant} careers - Greenhouse`, `<a href="https://www.greenhouse.com">Powered by Greenhouse</a>`);
    expect((await fill("Greenhouse", "greenhouse.com")).details.board).toBeUndefined();
  }
});

test("whose board: a link to the company's website in the board's page, not its name or the vendor's link", () => {
  const board = (url: string, slug: string) => ({ provider: "greenhouse" as const, slug, url });
  const ge = { name: "GE", domain: "ge.com" };
  expect(boardOwner(ge, board("https://boards.greenhouse.io/ge", "ge"), "<p>GE careers at ge.com</p>")).toBe(false);
  expect(boardOwner(ge, board("https://boards.greenhouse.io/ge", "ge"), `<a href='https://careers.ge.com/x'>`)).toBe(true);
  expect(boardOwner(ge, board("https://boards.greenhouse.io/ge", "ge"), `<a href="https://ge.com.evil.example">`)).toBe(false);
  expect(boardOwner(ge, board("https://boards.greenhouse.io/ge", "ge"), `{"website":"https://www.ge.com"}`)).toBe(true);
  const rippling = { name: "Rippling", domain: "rippling.com" };
  expect(boardOwner(rippling, { provider: "rippling", slug: "rippling", url: "https://ats.rippling.com/rippling/jobs" }, `<a href="https://www.rippling.com">`)).toBe(false);
  expect(namesCompany({ name: "GE", domain: "ge.com" }, { url: "https://boards.greenhouse.io/bridge", title: "Bridge careers" })).toBe(false);
  expect(namesCompany({ name: "Acme", domain: "acme.com" }, { url: "https://acme.wd5.myworkdayjobs.com/External", title: "Openings" })).toBe(true);
});

test("a discovered board cannot overwrite details changed while discovery ran", async () => {
  const t = convexTest(schema, import.meta.glob("./**/*.ts"));
  const old = { sources: ["https://acme.com"], summary: "Original summary", at: 1 };
  const { workspaceId, id } = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", { email: "board-save@example.com" });
    const workspaceId = await ensureWorkspace(ctx, user);
    const id = await ctx.db.insert("companies", { workspaceId, name: "Acme", found: [{ via: "hand", at: 0 }], at: 0, details: old });
    return { workspaceId, id };
  });
  const latest = { ...old, summary: "Revised while discovery ran" };
  await t.run((ctx) => ctx.db.patch(id, { details: latest, archived: { at: 123 } }));
  const board = { provider: "lever", slug: "acme", url: "https://jobs.lever.co/acme" };
  expect(await t.mutation(internal.enrich.save, { workspaceId, id, expectedDetails: old, details: { ...old, board } })).toBe(false);
  expect((await t.run((ctx) => ctx.db.get(id)))?.details).toEqual(latest);
  expect(await t.mutation(internal.enrich.save, { workspaceId, id, expectedDetails: latest, details: { ...latest, board } })).toBe(true);
  const company = await t.run((ctx) => ctx.db.get(id));
  expect(company?.details?.summary).toBe(latest.summary);
  expect(company?.details?.board).toEqual(board);
  expect(company?.archived).toEqual({ at: 123 });
});

for (const status of ["queued", "running", "paused"] as const) {
  test(`an older ${status} enrichment pass is not hidden by more than 100 newer jobs`, async () => {
    const t = convexTest(schema, import.meta.glob("./**/*.ts"));
    const { user, workspaceId } = await t.run(async (ctx) => {
      const user = await ctx.db.insert("users", { email: "enrich@example.com" });
      const workspaceId = await ensureWorkspace(ctx, user);
      await ctx.db.insert("companies", { workspaceId, name: "Acme", found: [{ via: "hand", at: 0 }], at: 0, details: { sources: [], at: 0 }, fitAt: 0, fitStale: 1 });
      await ctx.db.insert("jobs", { workspaceId, kind: "enrich", args: {}, status });
      for (let i = 0; i < 125; i++) await ctx.db.insert("jobs", { workspaceId, kind: i % 2 ? "enrich" : "resume", args: {}, status: "done" });
      return { user, workspaceId };
    });
    expect(await t.mutation(internal.enrich.refreshFit, { workspaceId })).toBeNull();
    if (status !== "paused") {
      expect(await t.withIdentity({ subject: `${user}|s` }).mutation(api.enrich.start, {})).toBeNull();
    }
    expect(await t.run(async (ctx) => (await ctx.db.query("jobs").collect()).length)).toBe(126);
  });
}

test("Apollo's postings: a full page of 100 is a partial read with Apollo's total, so roles past it aren't closed; fewer is complete", () => {
  const postings = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Role ${i}`, url: `https://jobs.example/${i}` }));
  expect(apolloRead("org", { organization_job_postings: postings(100), pagination: { total_entries: 2780 } })).toMatchObject({ searched: true, total: 2780 });
  expect(apolloRead("org", { organization_job_postings: postings(100) })).toMatchObject({ searched: true });
  const whole = apolloRead("org", { organization_job_postings: postings(12), pagination: { total_entries: 12 } })!;
  expect(whole.jobs).toHaveLength(12);
  expect(whole.searched).toBeUndefined();
  expect(whole.total).toBeUndefined();
});
