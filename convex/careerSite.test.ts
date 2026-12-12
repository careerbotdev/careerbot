import { afterEach, expect, test, vi } from "vitest";
import { boardsIn, boundedText, careerSite, jobPages, readDescription, robotsRules } from "./boards";

// A fictional company's career site (careers.kestrel.example): each address's body, anything else a 404.
const SITE = "https://careers.kestrel.example";
function stubSite(bodies: Record<string, string>) {
  const fetched: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = String(input);
    fetched.push(url);
    return url in bodies ? new Response(bodies[url]) : new Response(null, { status: 404 });
  }));
  return fetched;
}
const urlset = (paths: string[]) => `<urlset>${paths.map((p) => `<url><loc>${SITE}${p}</loc><lastmod>2026-11-01</lastmod></url>`).join("")}</urlset>`;
const posting = (title: string, more: object = {}) =>
  `<html><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"JobPosting","title":"${title}","description":"<p>Build freight software.</p>","datePosted":"2026-10-30","employmentType":"FULL_TIME","jobLocation":{"@type":"Place","address":{"addressLocality":"Austin","addressRegion":"TX","addressCountry":"US"}},"baseSalary":{"currency":"USD","value":{"minValue":150000,"maxValue":190000,"unitText":"YEAR"}},${JSON.stringify(more).slice(1, -1) || '"x":1'}}]}</script></html>`;

afterEach(() => vi.unstubAllGlobals());

test("a career site's roles are the job pages that state them in unexpired markup, not every page its sitemap lists", async () => {
  const fetched = stubSite({
    [`${SITE}/robots.txt`]: `User-agent: *\nDisallow: /search\nSitemap: ${SITE}/sitemap_index.xml`,
    [`${SITE}/sitemap_index.xml`]: `<sitemapindex><sitemap><loc>${SITE}/sitemap-de-de.xml</loc></sitemap><sitemap><loc>${SITE}/sitemap-jobs-en-us.xml</loc></sitemap></sitemapindex>`,
    [`${SITE}/sitemap-jobs-en-us.xml`]: urlset(["/en-us/job/10001/software-engineer", "/en-us/job/10002/senior-software-engineer", "/en-us/job/10003/software-engineer-ii", "/en-us/category/engineering-jobs/12345", "/en-us/job/10004/accountant"]),
    [`${SITE}/en-us/job/10001/software-engineer`]: posting("Software Engineer"),
    [`${SITE}/en-us/job/10002/senior-software-engineer`]: posting("Senior Software Engineer", { validThrough: "2026-01-01" }),
    [`${SITE}/en-us/job/10003/software-engineer-ii`]: "<h1>Sorry, this role is no longer available.</h1>",
    [`${SITE}/en-us/job/10004/accountant`]: posting("Accountant"),
  });
  const { read, jobPages: pages } = await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" }, ["Software Engineer"]);
  expect(pages).toBe(4);
  expect(read!.jobs.map((j) => j.title)).toEqual(["Software Engineer", "Accountant"]);
  expect(read!.jobs[0]).toMatchObject({ url: `${SITE}/en-us/job/10001/software-engineer`, externalId: "10001", location: "Austin, TX, US", postedAt: Date.UTC(2026, 9, 30), facts: { pay: { min: 150000, max: 190000, currency: "USD", period: "year" }, employmentType: "full-time" } });
  // Read whole: a complete read, so roles it no longer lists can be closed.
  expect(read!.searched).toBeUndefined();
  expect(read!.total).toBeUndefined();
  // Its US sitemap gave jobs, so the other country's copy isn't read.
  expect(fetched).not.toContain(`${SITE}/sitemap-de-de.xml`);
});

test("a large career site is searched by the titles its addresses spell out, and states no total", async () => {
  const paths = Array.from({ length: 40 }, (_, i) => `/job/${20000 + i}/${i % 10 === 0 ? "data-scientist" : "store-associate"}`);
  const fetched = stubSite({ [`${SITE}/sitemap.xml`]: urlset(paths), ...Object.fromEntries(paths.map((p) => [`${SITE}${p}`, posting(p.includes("data") ? "Data Scientist" : "Store Associate")])) });
  const { read } = await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" }, ["Data Scientist"]);
  expect(read!.jobs).toHaveLength(4);
  expect(read!.searched).toBe(true);
  expect(read!.total).toBeUndefined();
  expect(fetched.filter((u) => u.includes("store-associate"))).toEqual([]);
});

test("a file cap leaves a small subset of a career site's jobs partial", async () => {
  const maps = Array.from({ length: 12 }, (_, i) => `${SITE}/jobs-${i}.xml`);
  stubSite({
    [`${SITE}/robots.txt`]: maps.map((url) => `Sitemap: ${url}`).join("\n"),
    ...Object.fromEntries(maps.map((url, i) => [url, urlset([`/job/${30000 + i}/planner`])])),
    ...Object.fromEntries(maps.map((_, i) => [`${SITE}/job/${30000 + i}/planner`, posting("Planner")])),
  });
  const { read, jobPages } = await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" });
  expect(jobPages).toBeLessThan(maps.length);
  expect(read?.searched).toBe(true);
});

test("a site whose job pages carry no markup can't be read; its job pages are counted and only a few are tried", async () => {
  const paths = Array.from({ length: 40 }, (_, i) => `/details/${30000 + i}/engineer`);
  const fetched = stubSite({ [`${SITE}/sitemap.xml`]: urlset(paths), ...Object.fromEntries(paths.map((p) => [`${SITE}${p}`, "<div id=app></div>"])) });
  expect(await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" }, ["Engineer"])).toMatchObject({ read: null, jobPages: 40 });
  expect(fetched.filter((u) => u.includes("/details/")).length).toBeLessThanOrEqual(4);
});

test("a site asking that its pages not be given to AI isn't read at all; disallowed job pages aren't fetched", async () => {
  const fetched = stubSite({ [`${SITE}/robots.txt`]: "User-agent: *\nContent-Signal: search=yes, ai-input=no\nAllow: /", [`${SITE}/sitemap.xml`]: urlset(["/job/10001/engineer"]) });
  expect(await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" })).toEqual({ read: null, jobPages: 0 });
  expect(fetched).toEqual([`${SITE}/robots.txt`]);
  stubSite({ [`${SITE}/robots.txt`]: "User-agent: *\nDisallow: /job/", [`${SITE}/sitemap.xml`]: urlset(["/job/10001/engineer"]), [`${SITE}/job/10001/engineer`]: posting("Engineer") });
  expect((await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" })).read).toBeNull();
});

test("robots.txt: CareerBot's own group over everyone's, the longest rule wins, Allow on a tie, a capped Crawl-delay", () => {
  const r = robotsRules("User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nUser-agent: CareerBot\nDisallow: /jobs/\nAllow: /jobs/view/\nAllow: /x\nDisallow: /x\nCrawl-delay: 60\nSitemap: https://a.example/s.xml");
  expect([r.allows("/about"), r.allows("/jobs/list"), r.allows("/jobs/view/1"), r.allows("/x")]).toEqual([true, false, true, true]);
  expect(r.delayMs).toBe(10000);
  expect(r.sitemaps).toEqual(["https://a.example/s.xml"]);
  expect(robotsRules("User-agent: *\nDisallow: /*.pdf$").allows("/a.pdf")).toBe(false);
});

test("job pages: the commonest job-address shape, with its id and the title the address spells out", () => {
  const pages = jobPages(["/job/el-segundo/systems-engineer/185/102602691392", "/job/seal-beach/test-pilot/185/102602691393", "/employment/seattle-jobs/185/8698144/4", "/jobs/results/88815398314484422-open-roles", "/blog/2024/hiring"].map((p) => ({ url: `${SITE}${p}` })));
  expect(pages.map((p) => [p.id, p.title])).toEqual([["102602691392", "systems engineer"], ["102602691393", "test pilot"]]);
});

test("a career site role's description is its page's markup; a page that no longer has markup has none", async () => {
  stubSite({ [`${SITE}/job/1`]: posting("Engineer"), [`${SITE}/job/2`]: "<h1>Closed</h1>" });
  const board = { provider: "careersite" as const, slug: "careers.kestrel.example", url: "" };
  expect(await readDescription(board, { externalId: "1", url: `${SITE}/job/1` })).toMatchObject({ text: "Build freight software.", postedAt: Date.UTC(2026, 9, 30) });
  expect(await readDescription(board, { externalId: "2", url: `${SITE}/job/2` })).toEqual({ text: "" });
});

test("a sitemap kept elsewhere is read, but only its job pages on the career site itself count", async () => {
  stubSite({
    [`${SITE}/robots.txt`]: "Sitemap: https://feeds.vendor.example/1814.xml",
    "https://feeds.vendor.example/1814.xml": `<urlset><url><loc>${SITE}/job/10001/dispatcher</loc></url><url><loc>https://jobs.other.example/job/90001/dispatcher</loc></url></urlset>`,
    [`${SITE}/job/10001/dispatcher`]: posting("Dispatcher"),
    "https://jobs.other.example/job/90001/dispatcher": posting("Someone else's Dispatcher"),
  });
  const { read, jobPages: pages } = await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" });
  expect(pages).toBe(1);
  expect(read!.jobs.map((j) => j.url)).toEqual([`${SITE}/job/10001/dispatcher`]);
});

test("roles saved before are checked at their own pages: gone when closed there, kept when the page doesn't answer or the whole site lost its markup", async () => {
  const paths = Array.from({ length: 30 }, (_, i) => `/job/${70000 + i}/planner`);
  const known = [
    { externalId: "1", url: `${SITE}/job/1/expired-role` },
    { externalId: "2", url: `${SITE}/job/2/unlisted-closed` },
    { externalId: "3", url: `${SITE}/job/3/not-answering` },
    { externalId: "4", url: `https://elsewhere.example/job/4/x` },
  ];
  stubSite({
    [`${SITE}/sitemap.xml`]: urlset(paths),
    ...Object.fromEntries(paths.map((p) => [`${SITE}${p}`, posting("Planner")])),
    [`${SITE}/job/1/expired-role`]: posting("Old", { validThrough: "2026-01-01" }),
    [`${SITE}/job/2/unlisted-closed`]: "<h1>This role has been filled.</h1>",
  });
  expect((await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" }, ["Planner"], known)).gone).toEqual(["1", "2"]);
  // No page states its role anywhere on the site: only the expired one is gone.
  stubSite({
    [`${SITE}/sitemap.xml`]: urlset(paths),
    ...Object.fromEntries(paths.map((p) => [`${SITE}${p}`, "<div id=app></div>"])),
    [`${SITE}/job/1/expired-role`]: posting("Old", { validThrough: "2026-01-01" }),
    [`${SITE}/job/2/unlisted-closed`]: "<div id=app></div>",
  });
  expect((await careerSite({ provider: "careersite", slug: "careers.kestrel.example", url: "" }, ["Planner"], known)).gone).toEqual(["1"]);
});

test("a body that stalls after its headers is given up on, and its stream cancelled", async () => {
  const cancel = vi.fn();
  const stalled = new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("<html>")), cancel }));
  expect(await boundedText(stalled, 1000, 50)).toBe("");
  expect(cancel).toHaveBeenCalledTimes(1);
});

test("a page with one long unbroken token (an inlined blob) is scanned for boards quickly, still finding the board", () => {
  const page = `<script>${"a1-".repeat(200_000)}</script><a href="https://acme.breezy.hr">Jobs</a>`;
  const started = Date.now();
  expect(boardsIn(page).map((b) => `${b.provider}:${b.slug}`)).toEqual(["breezy:acme"]);
  expect(Date.now() - started).toBeLessThan(2000);
});
