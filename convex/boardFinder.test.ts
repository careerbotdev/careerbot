import { afterEach, expect, test, vi } from "vitest";
import { careerLinks, findBoard } from "./boardFinder";
import { boardsIn } from "./boards";

// A fictional company (kestrel.example): each address's reply, anything else a 404.
function stubWeb(replies: Record<string, string | { redirect: string }>) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = String(input);
    const r = replies[url];
    if (r === undefined) return new Response(null, { status: 404 });
    if (typeof r === "object") return new Response(null, { status: 302, headers: { location: r.redirect } });
    const res = new Response(r);
    Object.defineProperty(res, "url", { value: url });
    return res;
  }));
}
const posting = (title: string) => `<script type="application/ld+json">{"@type":"JobPosting","title":"${title}","datePosted":"2026-10-30"}</script>`;
const company = { name: "Kestrel Freight", domain: "kestrel.example" };

afterEach(() => vi.unstubAllGlobals());

test("careers links come from a page's anchors and a reader's Markdown, not from job sites", () => {
  const page = `<a href="/about">About</a><a href="/company/join">Join us</a><a href="https://www.linkedin.com/company/kestrel/jobs">Jobs</a> [Careers](https://careers.kestrel.example/)`;
  expect(careerLinks(page, "https://kestrel.example")).toEqual(["https://kestrel.example/company/join", "https://careers.kestrel.example/"]);
});

test("a career site the homepage's Careers link points to is read as the company's own board", async () => {
  stubWeb({
    "https://kestrel.example/company/careers": `<a href="https://jobs.kestrel.example/search">See open roles</a>`,
    "https://jobs.kestrel.example/sitemap.xml": `<urlset><url><loc>https://jobs.kestrel.example/job/40001/dispatcher</loc></url></urlset>`,
    "https://jobs.kestrel.example/job/40001/dispatcher": posting("Dispatcher"),
  });
  const { found } = await findBoard(company, `<a href="/company/careers">Careers</a>`, null);
  expect(found?.board).toMatchObject({ provider: "careersite", slug: "jobs.kestrel.example", foundBy: "its own domain" });
  expect(found?.jobs.map((j) => j.title)).toEqual(["Dispatcher"]);
});

test("a Careers link that redirects to a known job board finds that board", async () => {
  stubWeb({
    "https://kestrel.example/careers": { redirect: "https://jobs.lever.co/kestrel" },
    "https://jobs.lever.co/kestrel": "<h1>Kestrel Freight</h1>",
    "https://api.lever.co/v0/postings/kestrel?mode=json": JSON.stringify([{ id: "a", text: "Dispatcher", hostedUrl: "https://jobs.lever.co/kestrel/a" }]),
  });
  const { found } = await findBoard(company, "<h1>Kestrel</h1>", null);
  expect(found?.board).toMatchObject({ provider: "lever", slug: "kestrel", foundBy: "its careers page" });
});

test("a career site they paste is read as theirs", async () => {
  stubWeb({
    "https://hiring.kestrel.example/sitemap.xml": `<urlset><url><loc>https://hiring.kestrel.example/positions/50001/planner</loc></url></urlset>`,
    "https://hiring.kestrel.example/positions/50001/planner": posting("Planner"),
  });
  const { found } = await findBoard({ ...company, boardUrl: "hiring.kestrel.example/positions" }, "", null);
  expect(found?.board).toMatchObject({ provider: "careersite", slug: "hiring.kestrel.example", foundBy: "you" });
});

test("a dead job-board link on the homepage doesn't stop its own career site being found", async () => {
  stubWeb({
    "https://careers.kestrel.example/sitemap.xml": `<urlset><url><loc>https://careers.kestrel.example/job/60001/driver</loc></url></urlset>`,
    "https://careers.kestrel.example/job/60001/driver": posting("Driver"),
  });
  const { found } = await findBoard(company, `<a href="https://jobs.lever.co/kestrel-old">Jobs</a>`, null);
  expect(found?.board).toMatchObject({ provider: "careersite", slug: "careers.kestrel.example" });
});

test("falling back to a large career site uses only this lookup's titles, even when it has none", async () => {
  const base = "https://careers.kestrel.example";
  const pages = Array.from({ length: 30 }, (_, i) => `${base}/job/${60000 + i}/${i === 25 ? "planner" : "driver"}`);
  stubWeb({
    [`${base}/sitemap.xml`]: `<urlset>${pages.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`,
    ...Object.fromEntries(pages.map((url) => [url, posting(url.endsWith("planner") ? "Planner" : "Driver")])),
  });
  const home = `<a href="https://jobs.lever.co/kestrel-old">Jobs</a>`;
  const first = await findBoard(company, home, null, ["Planner"]);
  expect(first.found?.jobs.map((j) => j.title)).toEqual(["Planner"]);
  const next = await findBoard(company, home, null);
  expect(next.found?.searched).toBe(true);
  expect(next.found?.jobs.map((j) => j.title)).toEqual(["Driver", "Driver", "Driver"]);
});

test("a company whose pages never answer in time stops being searched at its time budget, with no board", async () => {
  vi.useFakeTimers();
  let fetched = 0;
  // Each request takes 40 seconds of (fake) time and answers nothing useful.
  vi.stubGlobal("fetch", vi.fn(async () => {
    fetched++;
    vi.advanceTimersByTime(40_000);
    return new Response(null, { status: 404 });
  }));
  const { found } = await findBoard(company, `<a href="/a/careers">Careers</a><a href="/b/jobs">Jobs</a>`, "brave-key");
  vi.useRealTimers();
  expect(found).toBeNull();
  // 150 s at 40 s a request: a handful of requests, not every page, site, sitemap, search and guess.
  expect(fetched).toBeLessThanOrEqual(6);
});

test("a large Workday board searched by many titles stops at the company's time budget, keeping what it read as partial", async () => {
  vi.useFakeTimers();
  let searches = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    vi.advanceTimersByTime(8_000);
    if (String(input).includes("/wday/cxs/")) {
      searches++;
      return Response.json({ total: 2000, jobPostings: Array.from({ length: 20 }, (_, i) => ({ title: `Engineer ${searches}-${i}`, externalPath: `/job/${searches}-${i}` })) });
    }
    return new Response(null, { status: 404 });
  }));
  const titles = Array.from({ length: 20 }, (_, i) => `Title ${i}`);
  const { found } = await findBoard({ ...company, boardUrl: "https://kestrel.wd5.myworkdayjobs.com/External" }, "", null, titles);
  vi.useRealTimers();
  expect(found).toMatchObject({ searched: true, total: 2000 });
  // 1 total + 60 searches would take 8 minutes; the budget stops it near 150 s.
  expect(searches).toBeLessThanOrEqual(20);
});

test("a guessed board that redirects to the company's own site is theirs; one redirecting elsewhere isn't", async () => {
  for (const [to, theirs] of [["https://kestrel.example/jobs", true], ["https://other.example/jobs", false]] as const) {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://boards-api.greenhouse.io/v1/boards/kestrel/jobs?pay_transparency=true") return Response.json({ jobs: [{ id: 1, title: "Dispatcher", absolute_url: "https://boards.greenhouse.io/kestrel/jobs/1" }] });
      if (url === "https://boards.greenhouse.io/kestrel") return init?.method === "HEAD" ? new Response(null, { status: 301, headers: { location: to } }) : new Response("<h1>Jobs</h1>");
      return new Response(null, { status: 404 });
    }));
    const { found } = await findBoard({ name: "Kestrel", domain: "kestrel.example" }, "", null);
    expect(found?.board.slug === "kestrel").toBe(theirs);
  }
});

test("a Lever board whose name holds a dot is found whole", () => {
  expect(boardsIn(`<a href="https://jobs.lever.co/mythic-ai.com/">Jobs</a> see jobs.lever.co/acme.`).map((b) => b.slug)).toEqual(["mythic-ai.com", "acme"]);
});
