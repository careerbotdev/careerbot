import { afterEach, expect, test, vi } from "vitest";
import { braveSearch, homePage } from "./boardFinder";
import { type Board, boundedJson, careerSite, get, PAGE_BYTES, readBoard, readDescription, viaReader } from "./boards";
import { brave, siteName, siteOf } from "./webDiscovery";

const site: Board = { provider: "careersite", slug: "jobs.kestrel.example", url: "https://jobs.kestrel.example" };
const workday: Board = { provider: "workday", slug: "kestrel|wd5|External", url: "" };
const direct: Board = { provider: "directemployers", slug: site.slug, url: "" };
const redirect = (location: string) => new Response(null, { status: 307, headers: { location } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// A valid-looking prefix with no trustworthy Content-Length. The rest must be cancelled, not drained.
function oversized(prefix: string) {
  const cancel = vi.fn();
  const chunk = new Uint8Array(PAGE_BYTES).fill(32);
  let n = 0;
  const response = new Response(new ReadableStream<Uint8Array>({
    pull(c) {
      if (n++ === 0) c.enqueue(new TextEncoder().encode(prefix));
      else if (n <= 16) c.enqueue(chunk);
      else c.close();
    },
    cancel,
  }, { highWaterMark: 0 }), { headers: { "content-length": "10" } });
  return { response, cancel };
}

test("the reader never receives an IP alias, internal host, credentials or non-HTTPS destination", async () => {
  const fetch = vi.fn(async () => new Response("unexpected"));
  vi.stubGlobal("fetch", fetch);
  for (const url of ["https://127.1", "https://0x7f000001", "https://[::1]", "https://db.internal/", "https://user@kestrel.example", "http://kestrel.example", "not a URL"]) {
    expect(await viaReader(url)).toBe("");
  }
  expect(await homePage("127.1")).toEqual({ html: "" });
  expect(fetch).not.toHaveBeenCalled();
});

test.each([workday, direct])("$provider follows a same-origin redirect but never sends a second hop to an unsafe address", async (board) => {
  const fetch = vi.fn().mockResolvedValueOnce(redirect("/moved")).mockResolvedValueOnce(redirect("https://127.1/"));
  vi.stubGlobal("fetch", fetch);
  expect(await readBoard(board)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  const [[first, init], [second, moved]] = fetch.mock.calls;
  expect(String(second)).toBe(new URL("/moved", first).href);
  expect(init.redirect).toBe("manual");
  expect(moved.redirect).toBe("manual");
  if (board.provider === "workday") {
    expect(moved.method).toBe("POST");
    expect(JSON.parse(moved.body)).toMatchObject({ searchText: "", offset: 0 });
  } else expect(moved.headers["x-origin"]).toBe(site.slug);
});

test("plain pages can move between public sites but a board search body cannot", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(redirect(site.url)).mockResolvedValueOnce(new Response("Jobs")).mockResolvedValueOnce(redirect(site.url));
  vi.stubGlobal("fetch", fetch);
  expect(await (await get("https://kestrel.example"))?.text()).toBe("Jobs");
  expect(await readBoard(workday)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("a whole JSON response at the exact byte limit is accepted, but not a valid prefix of a longer one", async () => {
  const text = '"€"';
  expect(await boundedJson(new Response(text), 5)).toBe("€");
  const response = new Response(new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode(text));
    c.enqueue(new TextEncoder().encode(" "));
    c.close();
  } }));
  expect(await boundedJson(response, 5)).toBeNull();
});

test.each([
  { board: { provider: "greenhouse", slug: "kestrel", url: "" }, prefix: '{"jobs":[]}' },
  { board: { provider: "personio", slug: "kestrel", url: "" }, prefix: '<workzag-jobs></workzag-jobs>' },
  { board: { provider: "jobvite", slug: "kestrel", url: "" }, prefix: '<div class="jv-job-list"></div>' },
  { board: workday, prefix: '{"total":0}' },
] as const)("a huge $board.provider listing isn't an empty board", async ({ board, prefix }) => {
  const { response, cancel } = oversized(prefix);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  expect(await readBoard(board)).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
});

test("a page that stalls after valid JSON is not a complete read", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"jobs":[]}')), cancel }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const result = readBoard({ provider: "greenhouse", slug: "kestrel", url: "" });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await result).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
});

test.each([
  { board: direct, first: JSON.stringify({ jobs: [{ guid: "1", title_exact: "Planner" }], pagination: { has_more_pages: true } }), next: '{"jobs":[],"pagination":{}}' },
  { board: { provider: "rippling", slug: "kestrel", url: "" }, first: JSON.stringify({ totalPages: 2, items: [{ id: "1", name: "Planner", url: `${site.url}/job/1` }] }), next: '{"items":[]}' },
  { board: { provider: "icims", slug: "kestrel", url: "" }, first: `iCIMS_JobsTable Page 1 of 2 <div class="iCIMS_JobCardItem"><a href="${site.url}/jobs/1/planner/job" title="1 - Planner">`, next: 'iCIMS_JobsTable' },
] as const)("$board.provider keeps earlier roles but a cut page can't close unseen roles, even without a total", async ({ board, first, next }) => {
  const { response, cancel } = oversized(next);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(first)).mockResolvedValueOnce(response));
  expect(await readBoard(board)).toMatchObject({ searched: true, jobs: [{ title: "Planner" }] });
  expect(cancel).toHaveBeenCalledOnce();
});

test("a description lookup that falls back to the listing distinguishes an incomplete read from a missing role", async () => {
  const job = { externalId: "2", url: `${site.url}/2/job/` };
  const page = (more: boolean) => Response.json({ jobs: [{ guid: "1", title_exact: "Planner" }], pagination: { has_more_pages: more } });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(page(true)).mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(page(false)));
  expect(await readDescription(direct, job)).toBeNull();
  expect(await readDescription(direct, job)).toMatchObject({ text: "" });
});

test("a cut career page is neither an answered recheck nor evidence that a known role closed", async () => {
  const known = { externalId: "10001", url: `${site.url}/job/10001/planner` };
  const open = `${site.url}/job/10002/engineer`;
  const { response, cancel } = oversized("<h1>Roles</h1>");
  vi.stubGlobal("fetch", vi.fn(async (input: URL) => {
    if (input.pathname === "/robots.txt") return new Response(`Sitemap: ${site.url}/jobs.xml`);
    if (input.pathname === "/jobs.xml") return new Response(`<urlset><url><loc>${known.url}</loc></url><url><loc>${open}</loc></url></urlset>`);
    if (input.href === known.url) return response;
    if (input.href === open) return new Response('<script type="application/ld+json">{"@type":"JobPosting","title":"Engineer"}</script>');
    return new Response(null, { status: 404 });
  }));
  expect(await careerSite(site, [], [known])).toMatchObject({ gone: [], read: { searched: true, jobs: [{ title: "Engineer" }] } });
  expect(cancel).toHaveBeenCalledOnce();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(oversized("<h1>Roles</h1>").response));
  expect(await readDescription(site, known)).toBeNull();
});

test("oversized robots rules stop the read before any jobs are fetched", async () => {
  const cancel = vi.fn();
  const pull = vi.fn();
  const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
  const fetch = vi.fn().mockResolvedValueOnce(new Response(body, { headers: { "content-length": "90000000" } }));
  vi.stubGlobal("fetch", fetch);
  expect(await careerSite(site)).toEqual({ read: null, jobPages: 0 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(pull).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledOnce();
});

test("a cut sitemap cannot supply a complete-looking subset of job pages", async () => {
  const { response, cancel } = oversized(`<urlset><url><loc>${site.url}/job/10001/planner</loc></url></urlset>`);
  const fetch = vi.fn().mockResolvedValueOnce(new Response(`Sitemap: ${site.url}/jobs.xml`)).mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetch);
  expect(await careerSite(site)).toEqual({ read: null, jobPages: 0 });
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("Brave never forwards its key and rejects huge results in both discovery paths", async () => {
  const hit = { url: site.url, title: "Kestrel", description: "Jobs" };
  const body = JSON.stringify({ web: { results: [hit] } });
  const big = oversized(body);
  const fetch = vi.fn().mockResolvedValueOnce(redirect(site.url)).mockResolvedValueOnce(big.response).mockResolvedValueOnce(oversized(body).response).mockResolvedValueOnce(new Response(body));
  vi.stubGlobal("fetch", fetch);
  expect(await braveSearch("fixture", "Kestrel")).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].redirect).toBe("error");
  expect(await braveSearch("fixture", "Kestrel")).toEqual([]);
  expect(big.cancel).toHaveBeenCalledOnce();
  expect(await brave("fixture", "Kestrel")).toHaveProperty("refused");
  expect(await brave("fixture", "Kestrel")).toEqual({ hits: [hit] });
});

test("site lookup still uses a useful title or company link at the start of an oversized page", async () => {
  const name = oversized("<title>Kestrel</title>");
  const link = oversized('<a href="https://kestrel.example">Kestrel</a>');
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(name.response).mockResolvedValueOnce(link.response));
  expect(await siteName("kestrel.example")).toBe("Kestrel");
  expect(await siteOf({ provider: "lever", slug: "kestrel", url: "" }, site.url, "Kestrel")).toBe("kestrel.example");
  expect(name.cancel).toHaveBeenCalledOnce();
  expect(link.cancel).toHaveBeenCalledOnce();
});

test("robotsRules drops pathological wildcard rules and careerSite marks skipped .gz sitemaps partial", async () => {
  const { robotsRules, careerSite } = await import("./boards");
  const evil = `User-agent: *\nDisallow: /${"a*".repeat(25)}b\nDisallow: /private/\n`;
  const parsed = robotsRules(evil);
  expect(parsed.allows("/private/job")).toBe(false);
  expect(parsed.allows("/" + "a".repeat(60) + "c")).toBe(true);
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
    const s = String(url);
    if (s.endsWith("/robots.txt")) return new Response("User-agent: *\nSitemap: https://kestrel.example/sitemap-jobs.xml\nSitemap: https://kestrel.example/sitemap-jobs.xml.gz\n", { status: 200 });
    if (s.endsWith("/sitemap-jobs.xml")) return new Response('<urlset><url><loc>https://kestrel.example/jobs/12345/principal-engineer</loc></url></urlset>', { status: 200 });
    return new Response('<script type="application/ld+json">{"@type":"JobPosting","title":"Principal Engineer","description":"Build things."}</script>', { status: 200 });
  }));
  const res = await careerSite({ provider: "careersite", slug: "kestrel.example", url: "https://kestrel.example" });
  expect(res.read?.jobs).toHaveLength(1);
  expect(res.read?.searched).toBe(true);
});
