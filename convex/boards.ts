import type { BoardProvider } from "./boardProviders";
import { cleanDetails, type Details, setupOf } from "./roleDetails";

// Reading companies' public job boards: finding a board in a page's links (boardsIn), reading its open roles (readBoard)
// and one role's full description (readDescription). Each provider's reader is checked against real companies' boards
// (scripts/board-canary.ts) and tested on recorded copies of their replies (testdata/boards, boards.test.ts). Every
// reader returns the same shape: a Job per role, with the details the board states in its own fields (Details), so a
// new provider adds a pattern to boardsIn, a branch to readBoard and, when its listing has no descriptions, a case to
// readDescription. Pure: no Convex functions, so scripts can run it.

const TIMEOUT_MS = 8000;

export type Board = { provider: BoardProvider; slug: string; url: string; foundBy?: string };
// One role on a board. externalId is the board's own id for it (its link when the board has none); postedAt when the
// board says. description is plain text, set only by boards whose listing carries it ("" when the listing has none).
// facts: the details the board states in its own fields (pay, setup, employment type...), set only when it states any.
// applyUrl: the board's own application link, when it gives one apart from the role's page (Lever, Ashby, Workable, Recruitee).
export type Job = { title: string; url: string; applyUrl?: string; location?: string; remote: boolean; externalId: string; postedAt?: number; description?: string; facts?: Details };

// Boards still recognised in links (so a company's board isn't guessed wrongly) but never read, because their own
// published rules ask automated readers not to: nothing is fetched from them and no AI reads their roles.
export const NOT_READ: Partial<Record<BoardProvider, { name: string; why: string }>> = {
  // api.smartrecruiters.com/robots.txt: "User-agent: LinkedInBot Allow: /v1/companies/ ... User-agent: * Disallow: /".
  smartrecruiters: { name: "SmartRecruiters", why: "its rules ask automated readers to stay away" },
  // <company>.teamtailor.com/robots.txt: "Content-Signal: search=no, ai-train=no, ai-input=no".
  teamtailor: { name: "Teamtailor", why: "its rules ask that its pages not be given to AI" },
};

// Only plain public hostnames are fetched: no IP literals, localhost or internal names, and every redirect is checked
// the same way before it's followed. (DNS names that resolve to private addresses can't be checked from here.)
export function publicHost(host: string) {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) return false;
  // A numeric last label can also be a shorthand IPv4 address before URL parsing.
  if (/\.(?:\d+|0x[0-9a-f]*)$/.test(h)) return false;
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa|invalid|test)$/.test(h) && !h.endsWith(".arpa");
}

// Parse first: the URL parser expands shorthand IPs such as 127.1. Never forward embedded credentials.
export function publicUrl(url: string, base?: URL): URL | null {
  try {
    const u = new URL(url, base);
    return u.protocol === "https:" && !u.username && !u.password && publicHost(u.hostname) ? u : null;
  } catch {
    return null;
  }
}

export function publicRedirect(res: Response, from: URL): URL | null {
  const to = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get("location");
  return to ? publicUrl(to, from) : null;
}

// Only the API we asked gets its extra headers or search body, even on a redirect.
type BoardRequest = { headers?: Record<string, string>; body?: string };
async function request(url: string, accept: string, timeoutMs: number, api?: BoardRequest): Promise<Response | null> {
  let u = publicUrl(url);
  let body = api?.body;
  for (let hop = 0; u && hop < 4; hop++) {
    const headers: Record<string, string> = { accept, "user-agent": "CareerBot/1.0 (+https://careerbot.dev)", ...api?.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(u, { method: body === undefined ? "GET" : "POST", body, headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
    if (!res || res.ok) return res;
    void res.body?.cancel().catch(() => {});
    const next = publicRedirect(res, u);
    if (!next || (api && next.origin !== u.origin)) return null;
    if (res.status !== 307 && res.status !== 308) body = undefined;
    u = next;
  }
  return null;
}

export function get(url: string, accept = "text/html", timeoutMs = TIMEOUT_MS): Promise<Response | null> {
  return request(url, accept, timeoutMs);
}

// Keep page bodies bounded before decoding or parsing, even when a server sends one oversized chunk, and in time: a
// server that sends its headers and then stalls is given up on after BODY_MS (the fetch's own timeout can end at the
// headers). A prefix is useful for discovering links, never for deciding which roles are still open.
export const PAGE_BYTES = 1_000_000;
const BODY_MS = 20_000;
// Listings can carry every role's full description. Limit concurrent large reads as for sitemaps.
const BOARD_BYTES = 8_000_000;
async function readText(response: Response | null, maxBytes = PAGE_BYTES, mode: "whole" | "prefix" = "whole", ms = BODY_MS): Promise<string | null> {
  if (!response) return null;
  if (mode === "whole" && Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  let stalled = false;
  const timer = setTimeout(() => {
    stalled = true;
    void reader.cancel().catch(() => {});
  }, ms);
  try {
    // A whole body exactly at the limit still needs an end-of-stream check.
    while (mode === "whole" || bytes < maxBytes) {
      const next = await reader.read();
      if (stalled) return null;
      if (next.done) break;
      const remaining = maxBytes - bytes;
      if (mode === "whole" && next.value.byteLength > remaining) return null;
      const part = next.value.byteLength > remaining ? next.value.subarray(0, remaining) : next.value;
      parts.push(decoder.decode(part, { stream: true }));
      bytes += part.byteLength;
    }
    parts.push(decoder.decode());
    return parts.join("");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (!stalled) void reader.cancel().catch(() => {});
  }
}

export async function boundedText(response: Response | null, maxBytes = PAGE_BYTES, ms = BODY_MS): Promise<string> {
  return (await readText(response, maxBytes, "prefix", ms)) ?? "";
}

export async function boundedJson<T>(response: Response | null, maxBytes = PAGE_BYTES): Promise<T | null> {
  const text = await readText(response, maxBytes);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

// A page read through Jina Reader (r.jina.ai): its text and links as Markdown, or "" if that fails too.
// Used only when a direct request is turned away. Pages behind hard bot checks still fail.
export async function viaReader(url: string): Promise<string> {
  const u = publicUrl(url);
  if (!u) return "";
  // It loads the page first, so it gets longer than a direct request.
  const target = u.pathname === "/" && !u.search ? u.origin : u.origin + u.pathname + u.search;
  const res = await get(`https://r.jina.ai/${target}`, "text/plain", 25000);
  const md = await boundedText(res);
  // The reader passes on the site's own refusal as a warning instead of failing.
  return /Target URL returned error [45]\d\d/.test(md.slice(0, 600)) ? "" : md;
}

// Visible text and meta description of a page, without scripts, styles or markup.
export function pageText(html: string) {
  const meta = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']+)["']/i)?.[1] ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']description["']/i)?.[1];
  const text = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return { description: meta?.trim(), text: text.slice(0, 2500) };
}

// Job board links on a page, e.g. boards.greenhouse.io/acme, jobs.lever.co/acme, jobs.ashbyhq.com/acme.
export function boardsIn(html: string): Board[] {
  const out: Board[] = [];
  const add = (provider: Board["provider"], slug: string) => {
    const s = provider === "workday" || provider === "smartrecruiters" || provider === "oracle" ? slug : (slug ?? "").toLowerCase();
    if (s && !["embed", "api", "v1", "jobs"].includes(s) && !out.some((b) => b.provider === provider && b.slug === s)) out.push({ provider, slug: s, url: "" });
  };
  for (const m of html.matchAll(/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/gi)) add("greenhouse", m[1]);
  // A Lever board's name can hold dots (jobs.lever.co/mythic-ai.com); a sentence's closing dot isn't part of it.
  for (const m of html.matchAll(/jobs\.lever\.co\/([a-z0-9_.-]+)/gi)) add("lever", m[1].replace(/\.+$/, ""));
  for (const m of html.matchAll(/jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/gi)) add("ashby", m[1]);
  // Workday: tenant, data center and site make the board, e.g. nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite.
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/g))
    if (!["wday", "en-US"].includes(m[3])) add("workday", `${m[1]}|${m[2]}|${m[3]}`);
  for (const m of html.matchAll(/(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9]+)/g)) add("smartrecruiters", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.breezy\.hr/gi)) if (m[1] !== "www" && m[1] !== "app") add("breezy", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/gi)) add("personio", m[1]);
  for (const m of html.matchAll(/ats\.rippling\.com\/([a-z0-9-]+)/gi)) if (m[1] !== "api") add("rippling", m[1]);
  for (const m of html.matchAll(/jobs\.gem\.com\/([a-z0-9_-]+)/gi)) add("gem", m[1]);
  // Workable: apply.workable.com/acme, or the older acme.workable.com.
  for (const m of html.matchAll(/apply\.workable\.com\/([a-z0-9_-]+)/gi)) if (m[1] !== "j") add("workable", m[1]);
  for (const m of html.matchAll(/\/\/([a-z0-9-]+)\.workable\.com/gi)) if (!["www", "apply", "jobs", "help", "resources"].includes(m[1].toLowerCase())) add("workable", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.recruitee\.com/gi)) if (!["www", "app", "api", "support", "blog"].includes(m[1].toLowerCase())) add("recruitee", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.bamboohr\.com\/(?:careers|jobs|js\/embed)/gi)) if (m[1].toLowerCase() !== "www") add("bamboohr", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.pinpointhq\.com/gi)) if (!["www", "app", "api", "developers", "help"].includes(m[1].toLowerCase())) add("pinpoint", m[1]);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.teamtailor\.com/gi)) if (!["www", "app", "api", "cdn", "support", "docs", "status", "partner"].includes(m[1].toLowerCase())) add("teamtailor", m[1]);
  for (const m of html.matchAll(/jobs\.jobvite\.com\/(?:careers\/)?([a-z0-9_-]+)/gi)) add("jobvite", m[1]);
  // iCIMS: the whole subdomain is the board, e.g. careers-gdms.icims.com/jobs.
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.icims\.com\/jobs/gi)) if (m[1].toLowerCase() !== "www") add("icims", m[1]);
  // Oracle Recruiting Cloud: host and career site make the board, e.g. jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001.
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+\.fa(?:\.[a-z0-9-]+)?\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[A-Za-z-]+\/sites\/([A-Za-z0-9_]+)/g)) add("oracle", `${m[1]}|${m[2]}`);
  for (const m of html.matchAll(/(?<![a-z0-9-])([a-z0-9-]+)\.applytojob\.com/gi)) if (!["www", "app", "search"].includes(m[1].toLowerCase())) add("jazzhr", m[1]);
  // Dover: app.dover.com/jobs/acme, or a careers page by its id, app.dover.com/Acme/careers/<id>.
  for (const m of html.matchAll(/app\.dover\.com\/(?:jobs\/([a-z0-9_-]+)|[^/\s"'<>]+\/careers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))/gi)) add("dover", m[1] ?? m[2]);
  // Eightfold: the career site's tenant, and the company domain it's searched by when the link names one
  // (micron.eightfold.ai/careers?domain=micron.com); without one, the reader finds it on the career site.
  // A test copy (hp-sandbox.eightfold.ai, linked from hp.com) isn't the company's board.
  for (const m of html.matchAll(/\/\/([a-z0-9-]+)\.eightfold\.ai\/(?:careers|careerhub)([^"'\s<>]*)/gi))
    if (!["www", "app"].includes(m[1].toLowerCase()) && !/sandbox/i.test(m[1])) {
      const domain = m[2].match(/[?&](?:amp;)?domain=([a-z0-9.-]+\.[a-z]{2,})/i)?.[1];
      add("eightfold", domain ? `${m[1]}|${domain}` : m[1]);
    }
  return out;
}

// The board a link names: a known job board's, else the company's own career site at that address (careerSite).
export function boardAt(link: string): Board | null {
  const known = boardsIn(link)[0];
  if (known) return known;
  try {
    const u = new URL(/^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);
    return publicHost(u.hostname) ? { provider: "careersite", slug: u.hostname.toLowerCase(), url: "" } : null;
  } catch {
    return null;
  }
}

// A DirectEmployers career site (the National Labor Exchange's member sites, built by Recruit Rooster): a company's
// public job site, or its group's with each company as a filter. Its pages name the site ("x-origin") for the search
// its own pages call, and list the filters it offers. The board at a link to one: the site's host and, when the link
// names one of the site's companies (/companies/<name>/jobs/), the filter that keeps that company: host|filter|Company.
// Null when the page isn't one, or it's a group's site and the link names none of its companies (the whole site would
// be every company's roles). The site's robots.txt allows everything but its feeds, which aren't read.
export async function directEmployersAt(link: string): Promise<Board | null> {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);
  } catch {
    return null;
  }
  u.protocol = "https:";
  const html = await readText(await get(u.toString()));
  if (!html) return null;
  const host = html.match(/"x-origin":"([a-z0-9.-]+)"/i)?.[1].toLowerCase();
  if (!host || !publicHost(host) || !/\b(?:nlx|jobsyn)\.org\b/.test(html)) return null;
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const named = new Set(u.pathname.split("/").map(plain).filter(Boolean));
  // Each filter's choices, as the page's settings write them: "Dow Jones":"…" or News24:"…".
  const choice = /(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_$]+)):"(?:[^"\\]|\\.)*",?/y;
  let group = false;
  for (const f of html.matchAll(/key:"[A-Za-z0-9_]+",name:"([A-Za-z0-9_]+)",solr_queries:\{/g)) {
    group ||= /^compan/i.test(f[1]);
    choice.lastIndex = f.index + f[0].length;
    for (let m = choice.exec(html); m; m = choice.exec(html)) {
      const name = m[2] ?? m[1].replace(/\\(.)/g, "$1");
      if (named.has(plain(name)) && !name.includes("|")) return { provider: "directemployers", slug: `${host}|${f[1]}|${name}`, url: "" };
    }
  }
  return group ? null : { provider: "directemployers", slug: host, url: "" };
}

// Its search, 15 roles a page with each description, read whole up to DE_PAGES pages (a larger board's read is partial:
// its total says so). Checked with HarperCollins Publishers (careers.newscorp.com).
const DE_PAGES = 40;
type DirectEmployersReply = { jobs?: { guid?: string; title_exact?: string; location_exact?: string; date_new?: string; description?: string }[]; pagination?: { total?: number; has_more_pages?: boolean } };
async function readDirectEmployers(b: Board, deadline: number): Promise<Read | null> {
  const [host, filter, ...company] = b.slug.split("|");
  if (!publicHost(host)) return null;
  const page = async (n: number) => {
    const u = new URL("https://prod-search-api.jobsyn.org/api/v1/solr/search");
    u.searchParams.set("page", String(n));
    if (filter) u.searchParams.set(filter, company.join("|"));
    return getJson<DirectEmployersReply>(u.href, { headers: { "x-origin": host } });
  };
  let reply = await page(1);
  if (!reply?.pagination || !Array.isArray(reply.jobs)) return null;
  const total = reply.pagination.total;
  const jobs = new Map<string, Job>();
  let partial = false;
  for (let n = 1; reply?.pagination && Array.isArray(reply.jobs); n++) {
    for (const j of reply.jobs)
      if (j.guid && j.title_exact)
        jobs.set(j.guid, { title: j.title_exact, url: `https://${host}/${j.guid}/job/`, location: j.location_exact || undefined, remote: /remote/i.test(j.location_exact ?? ""), externalId: j.guid, postedAt: toTime(j.date_new), description: clip(j.description) });
    partial = !!reply.pagination.has_more_pages;
    if (!partial || n >= DE_PAGES || Date.now() >= deadline) break;
    reply = await page(n + 1);
  }
  const at = filter ? `https://${host}/jobs/?${filter}=${encodeURIComponent(company.join("|"))}` : `https://${host}/jobs/`;
  return { board: { ...b, url: at }, jobs: [...jobs.values()], ...(typeof total === "number" ? { total } : {}), ...(partial ? { searched: true } : {}) };
}

export type Read = { board: Board; jobs: Job[]; total?: number; searched?: boolean };

// A missing job means nothing on a title search or a listing that stopped short of the board's total.
export function completeListing(count: number, total: number | null | undefined, searched?: boolean) {
  return !searched && (total == null || count >= total);
}

// A board may need several requests per title. Take titles in turn from each direction before applying this cap.
const SEARCH_TITLES = 20;
const limitedTitles = (titles: readonly string[]) => titles.length > SEARCH_TITLES ? titles.slice(0, SEARCH_TITLES) : titles;
// Time a board read may keep starting title searches and pages in (a cut read is partial, never closes roles).
const READ_MS = 90_000;
export function interleave(lists: string[][]): string[] {
  const out: string[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length && !out.includes(l[i])) out.push(l[i]);
  return out;
}
// A job matches a target title when it contains the title's core words (seniority words don't count).
const SENIORITY = /\b(senior|sr\.?|junior|jr\.?|principal|staff|lead|head of|director of|director|vp of|vp|vice president of|chief|associate|manager of)\b/g;
const core = (t: string | undefined) => (t ?? "").toLowerCase().replace(SENIORITY, " ").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2);
export function matchesTitle(job: string, target: string) {
  const want = core(target);
  if (!want.length) return false;
  const have = new Set(core(job));
  return want.every((w) => have.has(w) || have.has(w.replace(/s$/, "")));
}
// Workday reports at most 2,000 as its total.
async function readWorkday(b: Board, searchTitles: readonly string[], deadline: number): Promise<Read | null> {
  const [tenant, dc, site] = b.slug.split("|");
  const api = `https://${tenant}.${dc}.myworkdayjobs.com/wday/cxs/${tenant}/${site}/jobs`;
  type Page = { total?: number; jobPostings?: { title: string; externalPath: string; locationsText?: string }[] };
  const post = (searchText: string, offset = 0) => getJson<Page>(api, { body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText }) });
  if (!publicHost(`${tenant}.${dc}.myworkdayjobs.com`)) return null;
  const all = await post("");
  if (!all || typeof all.total !== "number") return null;
  const base = `https://${tenant}.${dc}.myworkdayjobs.com/${site}`;
  const seen = new Map<string, Job>();
  // Each title is searched, up to 3 pages of 20 (60 results per title), so a match isn't lost behind the first page.
  for (const t of limitedTitles(searchTitles))
    for (let offset = 0; offset < 60 && Date.now() < deadline; offset += 20) {
      const page = (await post(t, offset))?.jobPostings ?? [];
      for (const j of page) seen.set(j.externalPath, { title: j.title, url: base + j.externalPath, location: j.locationsText, remote: /remote/i.test(j.locationsText ?? ""), externalId: j.externalPath });
      if (page.length < 20) break;
    }
  return { board: { ...b, url: base }, jobs: [...seen.values()], total: all.total, searched: true };
}

// Eightfold's career site search, 10 roles a page, with the board's total. A board of up to 50 is read whole; a larger
// one is searched for each target title, up to 30 results each. Its robots.txt allows /careers and /api/pcsx. Checked with
// Micron (micron.eightfold.ai, domain micron.com) and Northrop Grumman (ngc.eightfold.ai, domain ngc.com).
const EIGHTFOLD_WHOLE = 50;
type EightfoldPosition = { id: number; name: string; locations?: string[]; postedTs?: number; workLocationOption?: string | null; positionUrl?: string };
async function readEightfold(b: Board, searchTitles: readonly string[], deadline: number): Promise<Read | null> {
  const [tenant, given] = b.slug.split("|");
  const site = `https://${tenant}.eightfold.ai`;
  let domain = given;
  if (!domain) {
    // A link on the page (?domain=micron.com), or the page's own settings ("domain": "lockheedmartin.com", sometimes
    // HTML-escaped). Checked with Lockheed Martin (lockheedmartin.eightfold.ai).
    const page = await readText(await get(`${site}/careers`));
    if (!page) return null;
    const plain = page.replace(/&#34;|&quot;/g, '"');
    domain = (plain.match(/[?&](?:amp;)?domain=([a-z0-9.-]+\.[a-z]{2,})/i) ?? plain.match(/"domain"\s*:\s*"([a-z0-9.-]+\.[a-z]{2,})"/i))?.[1] ?? "";
    if (!domain) return null;
  }
  const search = async (query: string, start: number) =>
    (await getJson<{ data?: { count?: number; positions?: EightfoldPosition[] } }>(`${site}/api/pcsx/search?domain=${encodeURIComponent(domain)}&query=${encodeURIComponent(query)}&location=&start=${start}`))?.data ?? null;
  const first = await search("", 0);
  if (!first?.positions || typeof first.count !== "number") return null;
  const seen = new Map<string, Job>();
  const keep = (list: EightfoldPosition[] = []) => {
    for (const j of list) seen.set(String(j.id), eightfoldJob(site, domain, j));
  };
  keep(first.positions);
  const whole = first.count <= EIGHTFOLD_WHOLE;
  if (whole) for (let start = 10; start < first.count; start += 10) keep((await search("", start))?.positions);
  else
    for (const t of limitedTitles(searchTitles))
      for (let start = 0; start < 30 && Date.now() < deadline; start += 10) {
        const page = (await search(t, start))?.positions ?? [];
        keep(page);
        if (page.length < 10) break;
      }
  return { board: { ...b, slug: `${tenant}|${domain}`, url: `${site}/careers?domain=${domain}` }, jobs: [...seen.values()], total: first.count, ...(whole ? {} : { searched: true }) };
}
const eightfoldJob = (site: string, domain: string, j: EightfoldPosition): Job => ({
  title: j.name,
  url: `${site}/careers/job/${j.id}?domain=${domain}`,
  location: j.locations?.join("; ") || undefined,
  remote: j.workLocationOption === "remote",
  externalId: String(j.id),
  postedAt: j.postedTs ? j.postedTs * 1000 : undefined,
  facts: facts({ setup: setupOf(j.workLocationOption), locations: j.locations }),
});

// Oracle Recruiting Cloud: the total and first 200 once, then up to 60 results for each target title. Checked with JPMorgan Chase
// (jpmc.fa.oraclecloud.com, site CX_1001).
async function readOracle(b: Board, searchTitles: readonly string[], deadline: number): Promise<Read | null> {
  const [host, site] = b.slug.split("|");
  type Req = { Id: string; Title: string; PrimaryLocation?: string; PostedDate?: string };
  const find = async (finder: string) => {
    const body = await getJson<{ items?: { TotalJobsCount?: number; requisitionList?: Req[] }[] }>(`https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList&finder=findReqs;siteNumber=${site},${finder}`);
    return body?.items?.[0] ?? null;
  };
  const all = await find("limit=200,offset=0");
  if (!all || typeof all.TotalJobsCount !== "number") return null;
  const base = `https://${host}/hcmUI/CandidateExperience/en/sites/${site}`;
  const seen = new Map<string, Job>();
  const keep = (list: Req[] = []) => {
    for (const j of list) seen.set(j.Id, { title: j.Title, url: `${base}/job/${j.Id}`, location: j.PrimaryLocation, remote: /remote/i.test(j.PrimaryLocation ?? ""), externalId: j.Id, postedAt: toTime(j.PostedDate) });
  };
  keep(all.requisitionList);
  for (const t of limitedTitles(searchTitles)) if (Date.now() < deadline) keep((await find(`keyword=${encodeURIComponent(t)},limit=60,offset=0`))?.requisitionList);
  return { board: { ...b, url: base }, jobs: [...seen.values()], total: all.TotalJobsCount, searched: true };
}

// iCIMS has no JSON listing, so its search page is read: 20 jobs a page, up to 10 pages. Past that, the total is worked out from
// the page count and the last page. Checked with General Dynamics Mission Systems (careers-gdms.icims.com). A company that
// sends its iCIMS search page on to its own iCIMS career site is read there instead (icimsSite).
async function readIcims(b: Board, searchTitles: readonly string[], deadline: number): Promise<Read | null> {
  const base = `https://${b.slug}.icims.com/jobs`;
  const page = async (n: number) => readText(await get(`${base}/search?ss=1&in_iframe=1&pr=${n}`));
  const cards = (html: string): Job[] =>
    html.split('class="iCIMS_JobCardItem"').slice(1).flatMap((card) => {
      const a = card.match(/href="(https:\/\/[^"?]+\/jobs\/(\d+)\/[^"?]+\/job)[^"]*"[^>]*title="\d+ - ([^"]+)"/);
      if (!a) return [];
      const location = decode(card.match(/Job Locations?<\/span>[\s\S]*?<span[^>]*>\s*([^<]+?)\s*<\/span>/)?.[1] ?? "") || undefined;
      return [{ title: decode(a[3]), url: a[1], location, remote: /remote/i.test(location ?? ""), externalId: a[2] }];
    });
  const first = await page(0);
  if (!first) return null;
  if (!first.includes("iCIMS_JobsTable")) {
    const to = first.match(/window\.top\.location\.href\s*=\s*'(https:[^']+)'/)?.[1]?.replace(/\\\//g, "/");
    const u = to && publicUrl(to);
    return u ? icimsSite(b, u.host, searchTitles, deadline) : null;
  }
  const pages = Number(first.match(/Page 1 of (\d+)/)?.[1] ?? 1);
  const firstJobs = cards(first);
  const rest = await Promise.all(Array.from({ length: Math.min(pages, 10) - 1 }, async (_, i) => {
    const html = await page(i + 1);
    return html?.includes("iCIMS_JobsTable") ? cards(html) : null;
  }));
  const jobs = firstJobs.concat(...rest.map((rows) => rows ?? []));
  const board = { ...b, url: `${base}/search?ss=1` };
  if (pages <= 10) return rest.includes(null) ? { board, jobs, searched: true } : { board, jobs, total: jobs.length };
  const last = await page(pages - 1);
  const total = last?.includes("iCIMS_JobsTable") ? (pages - 1) * firstJobs.length + cards(last).length : undefined;
  return { board, jobs, searched: true, total };
}

// An iCIMS career site (built on Jibe) on the company's own address: its search page loads /api/jobs, 100 roles a page,
// each with its description. A board of up to 300 is read whole; a larger one is searched for each target title (one page
// each). Requests go one at a time, 5 seconds apart, as these sites' robots.txt asks ("Crawl-delay: 5"), and at most 12 per
// read. Checked with GitHub (www.github.careers, from careers-githubinc.icims.com) and AXA (careers.axa.com).
const ICIMS_SITE_WHOLE = 300;
const ICIMS_SITE_REQUESTS = 12;
const ICIMS_SITE_GAP_MS = 5000;
type IcimsSiteJob = {
  slug?: string; req_id?: string; title?: string; description?: string; responsibilities?: string; qualifications?: string; full_location?: string; location_name?: string;
  additional_locations?: { city?: string; state?: string; country?: string }[]; employment_type?: string; posted_date?: string;
};
async function icimsSite(b: Board, host: string, searchTitles: readonly string[], deadline: number): Promise<Read | null> {
  if (!publicHost(host)) return null;
  let requests = 0;
  const list = async (keywords: string, pageNo: number) => {
    if (requests++) {
      const gap = Promise.withResolvers<void>();
      setTimeout(gap.resolve, ICIMS_SITE_GAP_MS);
      await gap.promise;
    }
    return getJson<{ totalCount?: number; jobs?: { data?: IcimsSiteJob }[] }>(`https://${host}/api/jobs?page=${pageNo}&limit=100${keywords ? `&keywords=${encodeURIComponent(keywords)}` : ""}`);
  };
  const first = await list("", 1);
  if (!first?.jobs || typeof first.totalCount !== "number") return null;
  const seen = new Map<string, Job>();
  const keep = (jobs: { data?: IcimsSiteJob }[] = []) => {
    for (const { data: j } of jobs) {
      const id = j?.req_id ?? j?.slug;
      if (j?.title && id) seen.set(id, icimsSiteJob(host, id, j));
    }
  };
  keep(first.jobs);
  const whole = first.totalCount <= ICIMS_SITE_WHOLE;
  if (whole) for (let p = 2; (p - 1) * 100 < first.totalCount && requests < ICIMS_SITE_REQUESTS && Date.now() < deadline; p++) keep((await list("", p))?.jobs);
  else for (const t of limitedTitles(searchTitles)) if (requests < ICIMS_SITE_REQUESTS && Date.now() < deadline) keep((await list(t, 1))?.jobs);
  return { board: { ...b, url: `https://${host}/jobs` }, jobs: [...seen.values()], total: first.totalCount, ...(whole ? {} : { searched: true }) };
}
function icimsSiteJob(host: string, id: string, j: IcimsSiteJob): Job {
  const location = j.full_location || j.location_name || undefined;
  const more = (j.additional_locations ?? []).map((l) => [l.city, l.state, l.country].filter(Boolean).join(", "));
  return {
    title: decode(j.title ?? ""),
    url: `https://${host}/jobs/${encodeURIComponent(id)}`,
    location,
    remote: /remote/i.test(`${location} ${j.location_name}`),
    externalId: id,
    postedAt: toTime(j.posted_date),
    description: sections([[null, j.description], ["Responsibilities", j.responsibilities], ["Qualifications", j.qualifications]]),
    facts: facts({ employmentType: employmentOf(j.employment_type), setup: setupOf(j.location_name), locations: location ? [location, ...more] : more }),
  };
}

// ---- A company's own career site (careers.homedepot.com, jobs.cvshealth.com), read the way search engines read it. ----
// Career sites list their job pages in a sitemap for Google for Jobs, and a job page states its role in schema.org
// JobPosting markup. The site's robots.txt is followed: its rules for CareerBot (else for every reader), its Crawl-delay,
// and a Content-Signal asking that pages not be given to AI (ai-input=no), which means the site isn't read at all. A role
// is kept only when its own page states it in JobPosting markup that hasn't expired: a sitemap lists pages, not open
// roles, and can keep a closed role's page for months. Pages whose address names a target title are read (a site of up
// to CAREER_SITE_PAGES is read whole); a site whose first pages carry no markup can't be read this way (jobs.apple.com
// draws its job pages in the browser). Checked with SAP (jobs.sap.com), Bank of America (careers.bankofamerica.com), The
// Home Depot (careers.homedepot.com), CVS Health (jobs.cvshealth.com, Phenom) and Boeing (jobs.boeing.com, Radancy).
export type Robots = { allows: (path: string) => boolean; sitemaps: string[]; delayMs: number; refuses: boolean };
export function robotsRules(txt: string): Robots {
  type Group = { agents: string[]; rules: { allow: boolean; path: string }[]; delay?: number };
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let group: Group | null = null;
  let agentLine = false;
  let refuses = false;
  for (const line of txt.split(/\r?\n/)) {
    const m = line.replace(/#.*/, "").trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [key, value] = [m[1].toLowerCase(), m[2].trim()];
    if (key === "user-agent") {
      if (!agentLine || !group) groups.push((group = { agents: [], rules: [] }));
      group.agents.push(value.toLowerCase());
    } else if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "content-signal") {
      if (/\bai-input\s*=\s*no\b/i.test(value)) refuses = true;
    } else if (group && (key === "allow" || key === "disallow")) {
      if (value) group.rules.push({ allow: key === "allow", path: value });
    } else if (group && key === "crawl-delay") group.delay = Number(value) || 0;
    agentLine = key === "user-agent";
  }
  const mine = groups.find((g) => g.agents.includes("careerbot")) ?? groups.find((g) => g.agents.includes("*"));
  // The longest matching rule wins, Allow on a tie; "*" matches anything and a final "$" ends the path.
  // Bound rule length and wildcards so untrusted robots.txt rules can't trigger regex backtracking.
  const rules = (mine?.rules ?? []).flatMap((r) => {
    const collapsed = r.path.replace(/\*+/g, "*");
    if (collapsed.length > 256 || (collapsed.match(/\*/g)?.length ?? 0) > 8) return [];
    return [{ ...r, re: new RegExp(`^${collapsed.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}`) }];
  });
  const allows = (path: string) => {
    const hit = rules.filter((r) => r.re.test(path)).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
    return hit ? hit.allow : true;
  };
  return { allows, sitemaps, delayMs: Math.min(mine?.delay ?? 0, 10) * 1000, refuses };
}

// A job page in a sitemap: its address, the job's id there, the title its address spells out, and when it last changed.
export type JobPage = { url: string; id: string; title?: string; lastmod?: number };
// Words a career site puts before a job's id in its addresses, and the parts of a site that list jobs but aren't one.
const JOB_WORDS = new Set(["job", "jobs", "details", "job-detail", "job-details", "jobdetail", "jobdetails", "position", "positions", "posting", "postings", "vacancy", "vacancies", "opening", "openings", "requisition", "requisitions", "req", "role", "roles", "career", "careers", "opportunity", "opportunities", "job-description"]);
const NOT_JOB = new Set(["category", "categories", "search", "search-jobs", "location", "locations", "team", "teams", "benefits", "blog", "blogarticle", "stories", "story", "news", "events", "faq", "students", "culture", "about", "apply", "saved", "login", "department", "departments", "tag", "tags", "employment", "business"]);
const LOCALE = /^[a-z]{2}([-_][a-z]{2})?$/i;
// The job pages among a sitemap's addresses. A job page's address has one of JOB_WORDS and an id of 4 or more digits;
// addresses are grouped by shape (careers.homedepot.com/job/<id>/<title>) and the commonest job-page shape is kept,
// so listing and search pages that happen to carry numbers aren't taken for jobs. One page per id.
export function jobPages(urls: { url: string; lastmod?: number }[]): JobPage[] {
  const byShape = new Map<string, JobPage[]>();
  for (const { url, lastmod } of urls) {
    let path: string;
    try {
      path = new URL(url).pathname;
    } catch {
      continue;
    }
    const parts = path.split("/").filter(Boolean).map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
    if (parts.some((p) => NOT_JOB.has(p.toLowerCase()))) continue;
    const shape = parts.map((p) => (/\d{4}/.test(p) ? "#" : JOB_WORDS.has(p.toLowerCase()) ? p.toLowerCase() : "*"));
    const at = shape.lastIndexOf("#");
    if (at < 0 || !shape.some((s) => JOB_WORDS.has(s))) continue;
    const id = parts[at].match(/^[A-Za-z]*-?\d[A-Za-z\d]*(?:-\d+)*/)?.[0] ?? parts[at];
    // The title is the wordy part of the address nearest the id (what follows it, "123-software-engineer", or its
    // neighbour), the longer on a tie: a place name sits further from the id (/job/<city>/<title>/185/<id>).
    const words = [[parts[at].slice(id.length), 0] as const, ...parts.flatMap((p, i) => (shape[i] === "*" && !LOCALE.test(p) ? [[p, Math.abs(at - i)] as const] : []))]
      .map(([p, far]) => [p.replace(/[-_+]+/g, " ").trim(), far] as const)
      .filter(([p]) => /[a-z]{3}/i.test(p))
      .sort((a, b) => a[1] - b[1] || b[0].length - a[0].length)[0]?.[0];
    const list = byShape.get(shape.join("/")) ?? [];
    list.push({ url, id, ...(words ? { title: words } : {}), ...(lastmod ? { lastmod } : {}) });
    byShape.set(shape.join("/"), list);
  }
  const pages = [...byShape.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  return [...new Map(pages.map((p) => [p.id, p])).values()];
}

// A site's job pages, from the sitemaps its robots.txt names (else /sitemap.xml and /sitemap_index.xml). An index's
// sitemaps are read job-ish and English-language ones first; once a sitemap gives job pages, only sitemaps ranked as high
// are read after it (so a site with a sitemap per country reads its US one, not every copy). Gzipped sitemaps are skipped.
const SITEMAP_BYTES = 12_000_000;
// Large bodies (sitemaps, job pages) held at once in one Convex action, whatever number of companies it reads.
const LARGE_AT_ONCE = 2;
let largeRunning = 0;
const largeWaiting: (() => void)[] = [];
async function large<T>(read: () => Promise<T>): Promise<T> {
  if (largeRunning >= LARGE_AT_ONCE) {
    const turn = Promise.withResolvers<void>();
    largeWaiting.push(turn.resolve);
    await turn.promise;
  } else largeRunning++;
  try {
    return await read();
  } finally {
    const next = largeWaiting.shift();
    if (next) next();
    else largeRunning--;
  }
}
const SITEMAP_FILES = 8;
const sitemapRank = (u: string) =>
  (/job|career|posting|position|vacanc|requisition|opening/i.test(u) ? 4 : 0) +
  (/(^|[/_.-])(en[-_]?us|us[-_]?en|en)([/_.-]|$)/i.test(u) ? 2 : /(^|[/_-])[a-z]{2}[-_][a-z]{2}([/_.-]|$)/i.test(u) ? -2 : 0);
async function sitemapPages(host: string, robots: Robots, deadline: number) {
  const defaults = [`https://${host}/sitemap.xml`, `https://${host}/sitemap_index.xml`];
  const queue = robots.sitemaps.length ? [...robots.sitemaps] : [...defaults];
  let partial = false;
  const seen = new Set<string>();
  let pages: JobPage[] = [];
  let floor = -Infinity;
  for (let files = 0; queue.length && files < SITEMAP_FILES && Date.now() < deadline; ) {
    queue.sort((a, b) => sitemapRank(b) - sitemapRank(a));
    const next = queue.shift()!;
    if (seen.has(next) || sitemapRank(next) < floor) continue;
    if (/\.gz($|\?)/i.test(next)) { partial = true; continue; }
    seen.add(next);
    files++;
    // Sitemaps and job pages can run to megabytes: only LARGE_AT_ONCE are held (fetched and parsed) at a time, across
    // every company being read, and only their job pages are kept.
    const { index, found } = await large(async () => {
      const res = await get(next, "application/xml, text/xml;q=0.9, */*;q=0.8");
      const xml = await readText(res, SITEMAP_BYTES);
      if (!xml) {
        // A missing guessed sitemap is normal; a failed listed file or cut body isn't.
        if (res || robots.sitemaps.length || !defaults.includes(next)) partial = true;
        return { index: [], found: [] };
      }
      if (/<sitemapindex/i.test(xml)) return { index: [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decode(m[1])), found: [] };
      const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].flatMap((m) => {
        const loc = m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/)?.[1];
        return loc ? [{ url: decode(loc), lastmod: toTime(m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/)?.[1]) }] : [];
      });
      return { index: [], found: jobPages(urls) };
    });
    queue.push(...index);
    if (found.length) {
      pages = jobPages([...pages, ...found]);
      floor = Math.max(floor, sitemapRank(next));
    }
  }
  // Hitting the file or time limit can leave a small, apparently complete subset of a large site.
  return { pages, partial: partial || queue.length > 0 };
}

const CAREER_SITE_PAGES = 25;
// Pages read before deciding a site has no JobPosting markup.
const CAREER_SITE_PROBE = 3;
// Job pages can carry their markup after a megabyte of page (careers.homedepot.com's come at about 1.3 MB).
const JOB_PAGE_BYTES = 4_000_000;
// Roles saved from earlier reads of a large site checked again per read.
const CAREER_SITE_RECHECK = 15;
// Time one career site's read may start requests in.
const CAREER_SITE_MS = 60_000;
// A career site's roles. `jobPages`: how many job pages its sitemap lists, also when none could be read (no markup).
// `deadline`: no new request starts after it (a read of one site is bounded however slow the site is).
export async function careerSite(b: Board, searchTitles: readonly string[] = [], known: { externalId: string; url: string }[] = [], deadline = Date.now() + CAREER_SITE_MS): Promise<{ read: Read | null; jobPages: number; gone?: string[] }> {
  const host = b.slug;
  if (!publicHost(host)) return { read: null, jobPages: 0 };
  const rules = await get(`https://${host}/robots.txt`, "text/plain");
  const txt = rules ? await readText(rules) : "";
  if (txt === null) return { read: null, jobPages: 0 };
  const robots = robotsRules(txt);
  if (robots.refuses) return { read: null, jobPages: 0 };
  // Only job pages on this site count: a sitemap can live elsewhere (a vendor's feed), and its pages can't belong to
  // another site, whose robots.txt this one's doesn't speak for.
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
  const sitemap = await sitemapPages(host, robots, deadline);
  const pages = sitemap.pages.filter((p) => {
    const u = new URL(p.url);
    return u.protocol === "https:" && bare(u.hostname) === bare(host) && robots.allows(u.pathname + u.search);
  });
  if (!pages.length) return { read: null, jobPages: 0 };
  const whole = pages.length <= CAREER_SITE_PAGES;
  const titles = limitedTitles(searchTitles);
  const newest = (list: JobPage[]) => [...list].sort((a, b) => (b.lastmod ?? 0) - (a.lastmod ?? 0));
  const wanted = whole ? pages : newest(pages.filter((p) => p.title && titles.some((t) => matchesTitle(p.title!, t))));
  // Roles saved from earlier reads (the caller passes those seen longest ago) are checked again at their own pages,
  // listed in the sitemap or not: a closed role's page can stay listed, and the sitemaps read are only part of the
  // site's. One is gone only when its page answers without stating it (see below).
  const gone: string[] = [];
  const recheck: JobPage[] = known
    .filter((k) => {
      const u = URL.canParse(k.url) ? new URL(k.url) : null;
      return u?.protocol === "https:" && bare(u.hostname) === bare(host) && robots.allows(u.pathname + u.search);
    })
    .slice(0, CAREER_SITE_RECHECK)
    .map((k) => ({ url: k.url, id: k.externalId }));
  // No address names a target title: the newest few are read, to tell whether the site can be read at all.
  const fresh = (wanted.length ? wanted : newest(pages).slice(0, CAREER_SITE_PROBE)).slice(0, CAREER_SITE_PAGES);
  const toRead = [...new Map([...recheck, ...fresh].map((p) => [p.id, p])).values()];
  const jobs: Job[] = [];
  const unstated: string[] = [];
  let tried = 0;
  let partial = sitemap.partial || !whole;
  const step = robots.delayMs ? 1 : 3;
  for (let i = 0; i < toRead.length; i += step) {
    if ((!known.length && tried >= CAREER_SITE_PROBE && !jobs.length) || Date.now() >= deadline) break;
    if (robots.delayMs && i) {
      const gap = Promise.withResolvers<void>();
      setTimeout(gap.resolve, robots.delayMs);
      await gap.promise;
    }
    const batch = toRead.slice(i, i + step);
    tried += batch.length;
    const read = await Promise.all(batch.map((p) => large(async () => {
      const html = await readText(await get(p.url), JOB_PAGE_BYTES);
      if (!html) return { p, answered: false, expired: false, job: null };
      const until = toTime(ldPosting(html)?.validThrough);
      return { p, answered: true, expired: !!until && until < Date.now(), job: careerSiteJob(p, html) };
    })));
    for (const { p, answered, expired, job } of read) {
      if (!answered) partial = true;
      else if (job) jobs.push(job);
      else if (known.some((k) => k.externalId === p.id)) (expired ? gone : unstated).push(p.id);
    }
  }
  // A role whose markup says it closed is gone. One whose page answered with no markup is gone only when other pages on
  // the site still state theirs: no markup anywhere means the site changed, not that every role closed.
  if (jobs.length) gone.push(...unstated);
  if (!jobs.length) return { read: null, jobPages: pages.length, gone };
  // A sitemap's page count isn't an open-role count (closed roles' pages linger), so a partial read states no total.
  const complete = !partial && tried === toRead.length;
  return { read: { board: { ...b, url: `https://${host}` }, jobs, ...(complete ? {} : { searched: true }) }, jobPages: pages.length, gone };
}
// A role from its job page's JobPosting markup, or null when the page has none or it has expired.
function careerSiteJob(page: JobPage, html: string): Job | null {
  const o = ldPosting(html);
  if (!o?.title) return null;
  const until = toTime(o.validThrough);
  if (until && until < Date.now()) return null;
  const places = [o.jobLocation ?? []].flat().map(placeText).filter((p): p is string => !!p);
  const location = places.join("; ") || undefined;
  const d = ldDetails(o, places);
  return { title: decode(o.title), url: page.url, location, remote: o.jobLocationType === "TELECOMMUTE" || /remote/i.test(location ?? ""), externalId: page.id, postedAt: toTime(o.datePosted), description: htmlText(o.description), ...(d ? { facts: d } : {}) };
}

// A tag's text in an XML feed, without any CDATA wrapper and with escaped characters undone.
const xmlTag = (x: string, t: string) => {
  const v = x.match(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\/${t}>`))?.[1];
  return v === undefined ? undefined : decode(v);
};
const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();

// Named characters job descriptions use; numbered ones are read as numbers.
const ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", bull: "\u2022", middot: "\u00b7", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", euro: "\u20ac", pound: "\u00a3",
};
const entities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });

// Descriptions are kept as plain text, up to this many characters.
const DESCRIPTION_CAP = 8000;
// Plain text as a board gives it, with tidy spacing and capped.
const clip = (s: string | undefined | null) =>
  (s ?? "").replace(/\u00a0/g, " ").split("\n").map((l) => l.replace(/[ \t\r\f\v]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, DESCRIPTION_CAP);
// A description's HTML as plain text: paragraphs and list items on their own lines, markup and comments gone.
export function htmlText(html: string | undefined | null) {
  let s = html ?? "";
  // Some boards (Greenhouse) send the HTML itself escaped.
  if (!/<[a-z][^>]*>/i.test(s) && /&lt;\/?[a-z]/i.test(s)) s = entities(s);
  s = s
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|li|ul|ol|tr|table|section|article|header|blockquote)>/gi, "\n")
    // Inline markup can split a word ("<span>N</span>utanix"); anything else separates words.
    .replace(/<\/?(span|strong|b|em|i|u|a|font|sup|sub|small|mark)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ");
  return clip(entities(s));
}
// A board's date as a time. "2026-09-18 13:27:28 UTC" is read as UTC; a number is taken as milliseconds. Unreadable dates are dropped.
function toTime(s: unknown): number | undefined {
  if (typeof s === "number") return s > 1e11 ? s : undefined;
  if (typeof s !== "string" || !s.trim()) return undefined;
  const t = Date.parse(s.trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?) ?UTC$/, "$1T$2Z"));
  return Number.isNaN(t) ? undefined : t;
}
function getJson<T>(url: string, api?: BoardRequest): Promise<T | null> {
  return large(async () => boundedJson<T>(await request(url, "application/json", TIMEOUT_MS, api), BOARD_BYTES));
}
function getLargeText(url: string, accept: "text/html" | "application/xml" = "text/html") {
  return large(async () => readText(await get(url, accept), accept === "application/xml" ? BOARD_BYTES : JOB_PAGE_BYTES));
}
// Titled parts of a description, each as plain text; parts with no text are left out.
function sections(parts: [string | undefined | null, string | undefined | null][]) {
  return clip(
    parts
      .map(([title, html]) => [title?.trim(), htmlText(html)] as const)
      .filter(([, body]) => body)
      .map(([title, body]) => (title ? `${title}\n${body}` : body))
      .join("\n\n"),
  );
}

// ---- A role's details as the board states them in its own fields. Descriptions are never read for them (the AI does that). ----

// Details with valid values only; undefined when the board states none.
function facts(x: Record<string, unknown>): Details | undefined {
  const d = cleanDetails(x);
  return Object.keys(d).length ? d : undefined;
}
// A pay period from a board's word for it: "per-hour-wage", "YEAR", "month".
const periodOf = (s?: string | null) => s?.toLowerCase().match(/year|month|week|day|hour/)?.[0];
// An employment type from a board's word for it: "Full-time", "FullTime", "full_time", "FULL_TIME", "Intern", "Contractor", "Fixed-Term".
function employmentOf(s?: string | null) {
  const t = (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (/fixedterm|^temp/.test(t)) return "temporary";
  if (/^intern|^trainee/.test(t)) return "internship";
  if (/^contract|^freelance/.test(t)) return "contract";
  if (t.startsWith("fulltime")) return "full-time";
  if (t.startsWith("parttime")) return "part-time";
  return undefined;
}

// Pay a board gives only as words ("$140,000 - $180,000", "USD 25-30 per hour"), kept only when it's certain: one amount
// or a range; its currency named (a code, € or £) or a dollar sign on a role in the United States; its period said, or
// plain from the amounts (yearly from 1,000 up, hourly under 200). Anything else is left to the AI's reading.
const PERIOD_WORDS: Record<string, string> = { yr: "year", annum: "year", annual: "year", annually: "year", yearly: "year", mo: "month", monthly: "month", wk: "week", weekly: "week", daily: "day", hr: "hour", hourly: "hour" };
export function payFromText(s: string | null | undefined, country?: string | null) {
  const t = (s ?? "").toLowerCase();
  const amounts = [...t.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/g)].map((m) => Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1)).filter((n) => n > 0);
  if (!amounts.length || amounts.length > 2) return undefined;
  const code = t.match(/\b(usd|cad|eur|gbp|aud|nzd|chf|sek|nok|dkk|pln|inr|sgd)\b/)?.[1]?.toUpperCase();
  const currency = code ?? (t.includes("€") ? "EUR" : t.includes("£") ? "GBP" : t.includes("$") && /^(united states|usa|us)$/i.test(country?.trim() ?? "") ? "USD" : undefined);
  const word = t.match(/(?:\bper|\ban?|\/)\s*(year|yr|annum|month|mo|week|wk|day|hour|hr)\b|\b(annually|annual|yearly|monthly|weekly|daily|hourly)\b/);
  const said = word ? (PERIOD_WORDS[word[1] ?? word[2]] ?? word[1]) : undefined;
  const top = Math.max(...amounts);
  const period = said ?? (top >= 1000 ? "year" : top < 200 ? "hour" : undefined);
  if (!currency || !period) return undefined;
  const starting = amounts.length === 1 && (/\b(start(?:s|ing)?|from|minimum)\b/.test(t) || /\d[k]?\s*\+/.test(t));
  const ceiling = amounts.length === 1 && /\b(up to|maximum)\b/.test(t);
  return { ...(ceiling ? {} : { min: Math.min(...amounts) }), ...(starting ? {} : { max: top }), currency, period };
}

type GreenhouseJob = { id: number; title: string; absolute_url: string; location?: { name?: string }; first_published?: string; content?: string; metadata?: { name?: string; value?: unknown }[] | null; pay_input_ranges?: { min_cents?: number | null; max_cents?: number | null; currency_type?: string; title?: string }[] };
// Greenhouse gives pay in cents, as ranges (one per place). Several: the lowest and highest of those in the first's currency
// and period. Hourly when titled so ("US Hourly Range") or under 1,000 (some boards list 30-45 USD as "US Salary Range").
// Employment type is a custom field, named by each company.
function greenhouseFacts(j: GreenhouseJob) {
  const ranges = (j.pay_input_ranges ?? [])
    .filter((r) => typeof r.min_cents === "number" || typeof r.max_cents === "number")
    .map((r) => ({
      min: typeof r.min_cents === "number" ? r.min_cents / 100 : undefined,
      max: typeof r.max_cents === "number" ? r.max_cents / 100 : undefined,
      currency: r.currency_type,
      period: /hour/i.test(r.title ?? "") || Math.max(r.min_cents ?? 0, r.max_cents ?? 0) < 100000 ? "hour" : "year",
    }));
  const same = ranges.filter((r) => r.currency === ranges[0].currency && r.period === ranges[0].period);
  const lows = same.flatMap((r) => r.min ?? []);
  const highs = same.flatMap((r) => r.max ?? []);
  const pay = same.length ? { min: lows.length ? Math.min(...lows) : undefined, max: highs.length ? Math.max(...highs) : undefined, currency: same[0].currency, period: same[0].period } : undefined;
  const type = j.metadata?.find((m) => /employment type|job type|time type/i.test(m.name ?? "") && typeof m.value === "string")?.value as string | undefined;
  return facts({ pay, setup: setupOf(j.location?.name), employmentType: employmentOf(type) });
}

type LeverPosting = {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  categories?: { location?: string; commitment?: string; allLocations?: string[] };
  workplaceType?: string;
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string };
  descriptionPlain?: string;
  lists?: { text?: string; content?: string }[];
  additionalPlain?: string;
};
// Lever splits a description into an opening, titled lists and a closing.
const leverText = (j: LeverPosting) => sections([[null, j.descriptionPlain], ...(j.lists ?? []).map((l) => [l.text, l.content] as [string | undefined, string | undefined]), [null, j.additionalPlain]]);
// Pay interval "per-year-salary", "per-hour-wage"... ("one-time" isn't a rate); workplace "unspecified" says nothing.
// Checked against public Lever boards (one with pay, one with workplace and commitment).
const leverFacts = (j: LeverPosting) =>
  facts({ pay: j.salaryRange && { ...j.salaryRange, period: periodOf(j.salaryRange.interval) }, setup: j.workplaceType, employmentType: employmentOf(j.categories?.commitment), locations: j.categories?.allLocations });

// `deadline`: boards read a page or a title at a time start no request after it (the read is then partial).
export async function readBoard(b: Board, searchTitles: readonly string[] = [], deadline = Date.now() + READ_MS): Promise<Read | null> {
  if (NOT_READ[b.provider]) return null;
  if (b.provider === "directemployers") return readDirectEmployers(b, deadline);
  // Pay ranges ride along only on request (content=true would bring every description: a large board's is 41 MB).
  if (b.provider === "greenhouse") {
    const body = await getJson<{ jobs?: GreenhouseJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${b.slug}/jobs?pay_transparency=true`);
    if (!body?.jobs) return null;
    return { board: { ...b, url: `https://boards.greenhouse.io/${b.slug}` }, jobs: body.jobs.map((j) => ({ title: j.title, url: j.absolute_url, location: j.location?.name, remote: /remote/i.test(j.location?.name ?? ""), externalId: j.id !== undefined ? String(j.id) : j.absolute_url, postedAt: toTime(j.first_published), facts: greenhouseFacts(j) })) };
  }
  // Lever's listing carries each full description. Checked against a public board (jobs.lever.co/<slug>).
  if (b.provider === "lever") {
    const body = await getJson<LeverPosting[]>(`https://api.lever.co/v0/postings/${b.slug}?mode=json`);
    if (!Array.isArray(body)) return null;
    return { board: { ...b, url: `https://jobs.lever.co/${b.slug}` }, jobs: body.map((j) => ({ title: j.text, url: j.hostedUrl, applyUrl: j.applyUrl, location: j.categories?.location, remote: j.workplaceType === "remote" || /remote/i.test(j.categories?.location ?? ""), externalId: j.id ?? j.hostedUrl, postedAt: toTime(j.createdAt), description: leverText(j), facts: leverFacts(j) })) };
  }
  if (b.provider === "workday") return readWorkday(b, searchTitles, deadline);
  // The verbose listing carries each description. Checked with Breezy's own trial board (breezy.breezy.hr).
  if (b.provider === "breezy") {
    const body = await getJson<{ id: string; name: string; url: string; published_date?: string; description?: string; location?: { name?: string; is_remote?: boolean } }[]>(`https://${b.slug}.breezy.hr/json?verbose=true`);
    if (!Array.isArray(body)) return null;
    return { board: { ...b, url: `https://${b.slug}.breezy.hr` }, jobs: body.map((j) => ({ title: j.name, url: j.url, location: j.location?.name, remote: !!j.location?.is_remote, externalId: j.id ?? j.url, postedAt: toTime(j.published_date), description: htmlText(j.description) })) };
  }
  // The XML feed carries each description in titled parts. Checked with Personio itself (personio.jobs.personio.de).
  if (b.provider === "personio") {
    const xml = await getLargeText(`https://${b.slug}.jobs.personio.de/xml`, "application/xml");
    if (!xml?.includes("<workzag-jobs")) return null;
    const positions = [...xml.matchAll(/<position>([\s\S]*?)<\/position>/g)].map((m) => m[1]);
    return {
      board: { ...b, url: `https://${b.slug}.jobs.personio.de` },
      jobs: positions
        .map((x) => {
          const id = xmlTag(x, "id") ?? "";
          const parts = [...x.matchAll(/<jobDescription>([\s\S]*?)<\/jobDescription>/g)].map((m) => [xmlTag(m[1], "name"), xmlTag(m[1], "value")] as [string | undefined, string | undefined]);
          return { title: xmlTag(x, "name") ?? "", url: `https://${b.slug}.jobs.personio.de/job/${id}`, location: xmlTag(x, "office"), remote: /remote/i.test(xmlTag(x, "office") ?? ""), externalId: id, postedAt: toTime(xmlTag(x, "createdAt")), description: sections(parts) };
        })
        .filter((j) => j.title),
    };
  }
  // 100 a page, up to 10 pages. A role open in several places is listed once per place, so the places are joined into
  // one role. Checked with Rippling itself (ats.rippling.com/rippling/jobs).
  if (b.provider === "rippling") {
    type Page = { totalItems?: number; totalPages?: number; items?: { id: string; name: string; url: string; locations?: { name?: string; workplaceType?: string }[] }[] };
    const first = await getJson<Page>(`https://ats.rippling.com/api/v2/board/${b.slug}/jobs?pageSize=100`);
    if (!first?.items) return null;
    const items = [...first.items];
    const pages = first.totalPages ?? 1;
    let partial = pages > 10;
    for (let page = 1; page < Math.min(pages, 10); page++) {
      const next = await getJson<Page>(`https://ats.rippling.com/api/v2/board/${b.slug}/jobs?pageSize=100&page=${page}`);
      if (next?.items) items.push(...next.items);
      else partial = true;
    }
    const jobs = new Map<string, Job>();
    for (const j of items) {
      const id = j.id ?? j.url;
      const had = jobs.get(id);
      const places = [...new Set([...(had?.facts?.locations ?? []), ...(j.locations ?? []).flatMap((l) => l.name ?? [])])];
      // Each place says how it's worked (ON_SITE, HYBRID, REMOTE); the role has a setup only when all places agree.
      const setups = new Set([...(had ? [had.facts?.setup] : []), ...(j.locations ?? []).map((l) => setupOf(l.workplaceType))]);
      jobs.set(id, { title: j.name.trim(), url: j.url, location: places.join("; ") || undefined, remote: !!had?.remote || !!j.locations?.some((l) => l.workplaceType === "REMOTE"), externalId: id, facts: facts({ setup: setups.size === 1 ? [...setups][0] : undefined, locations: places }) });
    }
    // Past the pages read, the board's own count (one per place) says more are there.
    return { board: { ...b, url: `https://ats.rippling.com/${b.slug}/jobs` }, jobs: [...jobs.values()], ...(partial ? { searched: true, total: first.totalItems } : {}) };
  }
  if (b.provider === "oracle") return readOracle(b, searchTitles, deadline);
  if (b.provider === "eightfold") return readEightfold(b, searchTitles, deadline);
  if (b.provider === "icims") return readIcims(b, searchTitles, deadline);
  if (b.provider === "careersite") return (await careerSite(b, searchTitles, [], deadline)).read;
  // The listing carries each description. Checked with The Boring Company (jobs.gem.com/the-boring-company).
  if (b.provider === "gem") {
    const body = await getJson<{ id: string; title: string; absolute_url: string; first_published_at?: string; content_plain?: string; location?: { name?: string }; location_type?: string; employment_type?: string }[]>(`https://api.gem.com/job_board/v0/${b.slug}/job_posts`);
    if (!Array.isArray(body)) return null;
    return { board: { ...b, url: `https://jobs.gem.com/${b.slug}` }, jobs: body.map((j) => ({ title: j.title, url: j.absolute_url, location: j.location?.name, remote: j.location_type === "remote" || /remote/i.test(j.location?.name ?? ""), externalId: j.id ?? j.absolute_url, postedAt: toTime(j.first_published_at), description: clip(j.content_plain), facts: facts({ employmentType: employmentOf(j.employment_type), setup: setupOf(j.location_type) }) })) };
  }
  // The widget listing gives each job's places; how it's worked and the description come per job (readDescription).
  // Checked with Usercentrics (apply.workable.com/usercentrics) and CloudFactory (apply.workable.com/cloudfactory).
  if (b.provider === "workable") {
    type Place = { city?: string; region?: string; country?: string; hidden?: boolean };
    const body = await getJson<{ jobs?: { shortcode: string; title: string; url: string; application_url?: string; city?: string; state?: string; country?: string; locations?: Place[]; telecommuting?: boolean; published_on?: string; employment_type?: string }[] }>(`https://apply.workable.com/api/v1/widget/accounts/${b.slug}`);
    if (!body?.jobs) return null;
    // A job open in several places may be listed once per place, so the places are joined into one job.
    const jobs = new Map<string, Job>();
    for (const j of body.jobs) {
      const had = jobs.get(j.shortcode);
      const place = (...parts: (string | undefined)[]) => [...new Set(parts.filter(Boolean))].join(", ");
      const listed = (j.locations ?? []).filter((l) => !l.hidden).map((l) => place(l.city, l.region, l.country));
      const places = [...new Set([...(had?.facts?.locations ?? []), ...(listed.length ? listed : [place(j.city, j.state, j.country)])].filter(Boolean))];
      const remote = !!had?.remote || !!j.telecommuting;
      jobs.set(j.shortcode, { title: j.title, url: j.url, applyUrl: j.application_url, location: places.join("; ") || undefined, remote, externalId: j.shortcode, postedAt: toTime(j.published_on), facts: facts({ employmentType: employmentOf(j.employment_type), setup: remote ? "remote" : undefined, locations: places }) });
    }
    return { board: { ...b, url: `https://apply.workable.com/${b.slug}` }, jobs: [...jobs.values()] };
  }
  // The listing carries each description and requirements. Pay amounts come as strings. Checked with Channable (channable.recruitee.com).
  if (b.provider === "recruitee") {
    type Offer = { id: number; title: string; careers_url: string; careers_apply_url?: string; location?: string; remote?: boolean; hybrid?: boolean; on_site?: boolean; published_at?: string; description?: string; requirements?: string; employment_type_code?: string; salary?: { min?: string | null; max?: string | null; period?: string | null; currency?: string | null } };
    const body = await getJson<{ offers?: Offer[] }>(`https://${b.slug}.recruitee.com/api/offers/`);
    if (!body?.offers) return null;
    return {
      board: { ...b, url: `https://${b.slug}.recruitee.com` },
      jobs: body.offers.map((j) => ({
        title: j.title,
        url: j.careers_url,
        applyUrl: j.careers_apply_url,
        location: j.location || undefined,
        remote: !!j.remote,
        externalId: j.id !== undefined ? String(j.id) : j.careers_url,
        postedAt: toTime(j.published_at),
        description: sections([[null, j.description], [null, j.requirements]]),
        facts: facts({ pay: j.salary, employmentType: employmentOf(j.employment_type_code), setup: j.remote ? "remote" : j.hybrid ? "hybrid" : j.on_site ? "onsite" : undefined }),
      })),
    };
  }
  // Checked with Scribd (scribd.bamboohr.com). Location type "0" is on-site, "1" remote, "2" hybrid; the employment status
  // label may carry more ("Full-Time Netherlands").
  if (b.provider === "bamboohr") {
    const body = await getJson<{
      meta?: { totalCount?: number };
      result?: { id: string; jobOpeningName: string; location?: { city?: string | null; state?: string | null }; atsLocation?: { country?: string | null }; isRemote?: boolean | null; locationType?: string | null; employmentStatusLabel?: string | null }[];
    }>(`https://${b.slug}.bamboohr.com/careers/list`);
    if (!body?.result) return null;
    return {
      board: { ...b, url: `https://${b.slug}.bamboohr.com/careers` },
      total: body.meta?.totalCount,
      jobs: body.result.map((j) => ({
        title: j.jobOpeningName,
        url: `https://${b.slug}.bamboohr.com/careers/${j.id}`,
        location: [j.location?.city, j.location?.state, j.atsLocation?.country].filter(Boolean).join(", ") || undefined,
        remote: !!j.isRemote || j.locationType === "1",
        externalId: String(j.id),
        facts: facts({ employmentType: employmentOf(j.employmentStatusLabel), setup: j.isRemote ? "remote" : ({ "0": "onsite", "1": "remote", "2": "hybrid" } as Record<string, string>)[j.locationType ?? ""] }),
      })),
    };
  }
  // The listing carries each description in titled parts, and pay where the company shows it. Checked with Pinpoint's own
  // board (workwithus.pinpointhq.com).
  if (b.provider === "pinpoint") {
    const body = await getJson<{
      data?: {
        id: string;
        title: string;
        url: string;
        location?: { name?: string; city?: string; province?: string };
        workplace_type?: string;
        employment_type?: string;
        compensation_visible?: boolean;
        compensation_minimum?: number | null;
        compensation_maximum?: number | null;
        compensation_currency?: string | null;
        compensation_frequency?: string | null;
        description?: string;
        key_responsibilities_header?: string;
        key_responsibilities?: string;
        skills_knowledge_expertise_header?: string;
        skills_knowledge_expertise?: string;
        benefits_header?: string;
        benefits?: string;
      }[];
    }>(`https://${b.slug}.pinpointhq.com/postings.json`);
    if (!body?.data) return null;
    return {
      board: { ...b, url: `https://${b.slug}.pinpointhq.com` },
      jobs: body.data.map((j) => ({
        title: j.title,
        url: j.url,
        location: [...new Set([j.location?.city, j.location?.province, j.location?.name].filter(Boolean))].join(", ") || undefined,
        remote: j.workplace_type === "remote",
        externalId: j.id !== undefined ? String(j.id) : j.url,
        description: sections([[null, j.description], [j.key_responsibilities_header, j.key_responsibilities], [j.skills_knowledge_expertise_header, j.skills_knowledge_expertise], [j.benefits_header, j.benefits]]),
        facts: facts({
          pay: j.compensation_visible ? { min: j.compensation_minimum, max: j.compensation_maximum, currency: j.compensation_currency, period: j.compensation_frequency } : undefined,
          employmentType: employmentOf(j.employment_type),
          setup: setupOf(j.workplace_type),
        }),
      })),
    };
  }
  // Jobvite has no JSON listing, so its jobs page is read. Checked against a public board (jobs.jobvite.com/<slug>).
  if (b.provider === "jobvite") {
    const html = await readText(await get(`https://jobs.jobvite.com/${b.slug}/jobs`));
    if (!html?.includes("jv-job-list")) return null;
    const jobs = html.split('class="jv-job-list-name"').slice(1).flatMap((row) => {
      const a = row.match(/href="(\/[^"]+\/job\/([A-Za-z0-9]+))"[^>]*>([^<]+)<\/a>/);
      if (!a) return [];
      const where = decode((row.match(/class="jv-job-list-location">([\s\S]*?)<\/td>/)?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
      // A job in many places shows "21 Locations" instead of a place.
      return [{ title: decode(a[3]), url: `https://jobs.jobvite.com${a[1]}`, location: /^\d+ Locations$/i.test(where) ? undefined : where || undefined, remote: /remote/i.test(where), externalId: a[2] }];
    });
    return { board: { ...b, url: `https://jobs.jobvite.com/${b.slug}/jobs` }, jobs };
  }
  // JazzHR's job feed carries each description; JazzHR makes it once a day for sites to copy, which a daily read of a
  // company's board fits. It has no date: a job's id starts with the day it was opened (job_20261013143650_...), the
  // date its page gives as posted. Checked with the National Reconnaissance Office (nro.applytojob.com) and Miso Robotics
  // (misorobotics.applytojob.com).
  if (b.provider === "jazzhr") {
    const xml = await getLargeText(`https://app.jazz.co/feeds/export/jobs/${b.slug}`, "application/xml");
    if (!xml?.includes("<publisher>JazzHR")) return null;
    const jobs = [...xml.matchAll(/<job>([\s\S]*?)<\/job>/g)].map((m) => {
      const location = [xmlTag(m[1], "city"), xmlTag(m[1], "state"), xmlTag(m[1], "country")].filter(Boolean).join(", ") || undefined;
      const url = xmlTag(m[1], "url") ?? "";
      const id = xmlTag(m[1], "id") ?? "";
      const day = id.match(/^job_(\d{4})(\d\d)(\d\d)/);
      return { title: xmlTag(m[1], "title") ?? "", url, location, remote: /remote/i.test(location ?? ""), externalId: id || url, postedAt: day ? Date.UTC(+day[1], +day[2] - 1, +day[3]) : undefined, description: htmlText(xmlTag(m[1], "description")), facts: facts({ employmentType: employmentOf(xmlTag(m[1], "type")), setup: setupOf(location) }) };
    });
    return { board: { ...b, url: `https://${b.slug}.applytojob.com/apply` }, jobs: jobs.filter((j) => j.title) };
  }
  // Dover: the careers page is found by its name or id, then its jobs. Checked with Uplimit (app.dover.com/jobs/uplimit).
  if (b.provider === "dover") {
    const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(b.slug);
    const page = await getJson<{ id?: string; name?: string; slug?: string }>(`https://app.dover.com/api/v1/${byId ? "careers-page" : "careers-page-slug"}/${b.slug}`);
    if (!page?.id) return null;
    const groups = await getJson<{ jobs?: { id: string; title: string; is_published?: boolean; is_sample?: boolean; locations?: { name?: string; location_type?: string }[] }[] }[]>(`https://app.dover.com/api/v1/job-groups/${page.id}/job-groups`);
    if (!Array.isArray(groups)) return null;
    const name = encodeURIComponent(page.name ?? "");
    const jobs = new Map<string, Job>();
    for (const j of groups.flatMap((g) => g.jobs ?? []))
      if (j.is_published !== false && !j.is_sample)
        jobs.set(j.id, { title: j.title, url: `https://app.dover.com/apply/${name}/${j.id}`, location: j.locations?.map((l) => l.name).filter(Boolean).join("; ") || undefined, remote: !!j.locations?.some((l) => l.location_type === "REMOTE"), externalId: j.id });
    return { board: { ...b, url: page.slug ? `https://app.dover.com/jobs/${page.slug}` : `https://app.dover.com/${name}/careers/${page.id}` }, jobs: [...jobs.values()] };
  }
  // Ashby's listing carries each description, and pay where the company shows it: the summary's "Salary" part, paid per
  // "1 YEAR", "1 HOUR"... Checked with a large public board.
  type AshbyJob = {
    id: string;
    title: string;
    jobUrl: string;
    applyUrl?: string;
    location?: string;
    secondaryLocations?: { location?: string }[];
    isRemote?: boolean;
    isListed?: boolean;
    publishedAt?: string;
    descriptionPlain?: string;
    employmentType?: string;
    workplaceType?: string | null;
    compensation?: { summaryComponents?: { compensationType?: string; interval?: string; currencyCode?: string; minValue?: number | null; maxValue?: number | null }[] };
  };
  const body = await getJson<{ jobs?: AshbyJob[] }>(`https://api.ashbyhq.com/posting-api/job-board/${b.slug}?includeCompensation=true`);
  if (!body?.jobs) return null;
  return {
    board: { ...b, url: `https://jobs.ashbyhq.com/${b.slug}` },
    jobs: body.jobs
      .filter((j) => j.isListed !== false)
      .map((j) => {
        const salary = j.compensation?.summaryComponents?.find((c) => c.compensationType === "Salary");
        const pay = salary && { min: salary.minValue, max: salary.maxValue, currency: salary.currencyCode, period: salary.interval?.match(/^1 (\w+)$/)?.[1].toLowerCase() };
        const locations = [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)];
        return { title: j.title, url: j.jobUrl, applyUrl: j.applyUrl, location: j.location, remote: !!j.isRemote, externalId: j.id ?? j.jobUrl, postedAt: toTime(j.publishedAt), description: clip(j.descriptionPlain), facts: facts({ pay, employmentType: employmentOf(j.employmentType), setup: setupOf(j.workplaceType), locations }) };
      }),
  };
}

export type Description = { text: string; postedAt?: number; facts?: Details };
type LdPlace = { address?: string | { addressLocality?: string; addressRegion?: string; addressCountry?: string | { name?: string } } };
type LdPosting = {
  "@type"?: string | string[];
  title?: string;
  description?: string;
  datePosted?: string;
  validThrough?: string;
  employmentType?: string | string[];
  jobLocationType?: string;
  jobLocation?: LdPlace | LdPlace[];
  baseSalary?: { currency?: string; value?: number | { minValue?: number; maxValue?: number; value?: number; unitText?: string } };
};
// A page's JobPosting in its structured data (schema.org JSON-LD): a block of its own, in a list, or in an @graph.
function ldPosting(html: string): LdPosting | null {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const items = [JSON.parse(m[1]) as LdPosting & { "@graph"?: LdPosting[] }].flat().flatMap((o) => o?.["@graph"] ?? [o]);
      const o = items.find((x) => [x?.["@type"]].flat().includes("JobPosting"));
      if (o) return o;
    } catch {
      // not readable; try the next block
    }
  }
  return null;
}
// A JobPosting place as "City, Region, Country".
function placeText(p: LdPlace) {
  const a = p?.address;
  if (!a || typeof a === "string") return a ? decode(a) : undefined;
  const country = typeof a.addressCountry === "object" ? a.addressCountry?.name : a.addressCountry;
  return [...new Set([a.addressLocality, a.addressRegion, country].filter((x): x is string => typeof x === "string" && !!x.trim()).map(decode))].join(", ") || undefined;
}
// The details a JobPosting states: employment type (FULL_TIME...; one only), base pay per unitText (HOUR, YEAR...),
// TELECOMMUTE for remote, and its places.
function ldDetails(o: LdPosting, locations?: string[]) {
  // The salary's value is a range (QuantitativeValue) or a bare amount.
  const v = o.baseSalary?.value;
  const q: { minValue?: number; maxValue?: number; value?: number; unitText?: string } = v && typeof v === "object" ? v : { value: v };
  const types = [o.employmentType ?? []].flat();
  const pay = o.baseSalary && { min: q.minValue ?? q.value, max: q.maxValue ?? q.value, currency: o.baseSalary.currency, period: periodOf(q.unitText), basis: "base" };
  return facts({ pay, employmentType: types.length === 1 ? employmentOf(types[0]) : undefined, setup: o.jobLocationType === "TELECOMMUTE" ? "remote" : undefined, ...(locations?.length ? { locations } : {}) });
}
// A JobPosting's description and date from a page's structured data, with the details it states.
function jsonLdPosting(html: string): Description | null {
  const o = ldPosting(html);
  return o && { text: htmlText(o.description), postedAt: toTime(o.datePosted), facts: ldDetails(o) };
}
// A job page's HTML from the element that opens with `start` up to the next `end` marker, or "" when there's no such element.
function between(html: string, start: RegExp, end: string) {
  const i = html.search(start);
  if (i < 0) return "";
  const j = html.indexOf(end, i);
  return html.slice(html.indexOf(">", i) + 1, j > i ? j : i + 60000).replace(/<[^>]*$/, "");
}

// A posting's full description as plain text (up to 8,000 characters), with its posted date when the board gives it there.
// "" when the board has no description for it; null when it couldn't be read. Each was checked against the company named.
export async function readDescription(b: Board, job: { externalId: string; url: string }): Promise<Description | null> {
  const id = encodeURIComponent(job.externalId);
  if (NOT_READ[b.provider]) return null;
  switch (b.provider) {
    // Anthropic (boards.greenhouse.io/anthropic). The description comes as escaped HTML.
    case "greenhouse": {
      const r = await getJson<GreenhouseJob>(`https://boards-api.greenhouse.io/v1/boards/${b.slug}/jobs/${id}?pay_transparency=true`);
      return r && { text: htmlText(r.content), postedAt: toTime(r.first_published), facts: greenhouseFacts(r) };
    }
    // A public Lever board (jobs.lever.co/<slug>).
    case "lever": {
      const r = await getJson<LeverPosting>(`https://api.lever.co/v0/postings/${b.slug}/${id}`);
      return r && { text: leverText(r), postedAt: toTime(r.createdAt), facts: leverFacts(r) };
    }
    // NVIDIA (nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite). The id is the job's path on the board. Time type
    // "Full time"; remote type, where the company sets one, is its own words ("Remote Home-Based" at Salesforce).
    case "workday": {
      const [tenant, dc, site] = b.slug.split("|");
      if (!job.externalId.startsWith("/job/")) return null;
      const r = await getJson<{ jobPostingInfo?: { jobDescription?: string; startDate?: string; timeType?: string; remoteType?: string } }>(`https://${tenant}.${dc}.myworkdayjobs.com/wday/cxs/${tenant}/${site}${job.externalId}`);
      const x = r?.jobPostingInfo;
      return x ? { text: htmlText(x.jobDescription), postedAt: toTime(x.startDate), facts: facts({ employmentType: employmentOf(x.timeType), setup: setupOf(x.remoteType) }) } : null;
    }
    // Rippling (ats.rippling.com/rippling/jobs): pay ranges (one per place; those in the first's currency and period are
    // spanned), employment type ("Salaried, full-time") and places.
    case "rippling": {
      type Range = { currency?: string; frequency?: string; rangeStart?: number | null; rangeEnd?: number | null };
      const r = await getJson<{ createdOn?: string; description?: { role?: string; company?: string }; workLocations?: string[]; employmentType?: { id?: string }; payRangeDetails?: Range[] }>(`https://ats.rippling.com/api/v2/board/${b.slug}/jobs/${id}`);
      if (!r) return null;
      const ranges = (r.payRangeDetails ?? []).filter((p) => p.currency === r.payRangeDetails?.[0].currency && p.frequency === r.payRangeDetails?.[0].frequency);
      const lows = ranges.flatMap((p) => p.rangeStart ?? []);
      const highs = ranges.flatMap((p) => p.rangeEnd ?? []);
      const pay = ranges.length ? { min: lows.length ? Math.min(...lows) : undefined, max: highs.length ? Math.max(...highs) : undefined, currency: ranges[0].currency, period: periodOf(ranges[0].frequency) } : undefined;
      return { text: sections([[null, r.description?.role], [null, r.description?.company]]), postedAt: toTime(r.createdOn), facts: facts({ pay, employmentType: employmentOf(r.employmentType?.id?.replace(/^(salaried|hourly),?\s*/i, "")), locations: r.workLocations }) };
    }
    // Micron (micron.eightfold.ai, domain micron.com).
    case "eightfold": {
      const [tenant, domain] = b.slug.split("|");
      if (!domain) return null;
      const r = await getJson<{ data?: EightfoldPosition & { jobDescription?: string } }>(`https://${tenant}.eightfold.ai/api/pcsx/position_details?position_id=${id}&domain=${encodeURIComponent(domain)}`);
      const x = r?.data;
      return x ? { text: htmlText(x.jobDescription), postedAt: x.postedTs ? x.postedTs * 1000 : undefined, facts: eightfoldJob(`https://${tenant}.eightfold.ai`, domain, x).facts } : null;
    }
    // JPMorgan Chase (jpmc.fa.oraclecloud.com, site CX_1001).
    case "oracle": {
      const [host, site] = b.slug.split("|");
      const r = await getJson<{ items?: { ExternalDescriptionStr?: string; ExternalResponsibilitiesStr?: string; ExternalQualificationsStr?: string; ExternalPostedStartDate?: string }[] }>(
        `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`,
      );
      const x = r?.items?.[0];
      return x ? { text: sections([[null, x.ExternalDescriptionStr], ["Responsibilities", x.ExternalResponsibilitiesStr], ["Qualifications", x.ExternalQualificationsStr]]), postedAt: toTime(x.ExternalPostedStartDate) } : null;
    }
    // General Dynamics Mission Systems (careers-gdms.icims.com): the job page's structured data.
    case "icims": {
      const html = await getLargeText(`${job.url}${job.url.includes("?") ? "&" : "?"}in_iframe=1`);
      return html ? (jsonLdPosting(html) ?? { text: "" }) : null;
    }
    // A public Jobvite board (jobs.jobvite.com/<slug>): the description block on the job page.
    case "jobvite": {
      const html = await getLargeText(job.url);
      return html ? { text: htmlText(between(html, /<div[^>]*class="jv-job-detail-description"/, "jv-job-detail-bottom-actions")) } : null;
    }
    // Breezy's own trial board (breezy.breezy.hr): the description block on the job page.
    case "breezy": {
      const html = await getLargeText(job.url);
      return html ? { text: htmlText(between(html, /<div[^>]*class="description"/, 'class="apply-container"')) } : null;
    }
    // Usercentrics (apply.workable.com/usercentrics): how it's worked ("on_site", "hybrid", "remote") and its type ("full",
    // "part", "contract"...).
    case "workable": {
      const r = await getJson<{ published?: string; description?: string; requirements?: string; benefits?: string; workplace?: string; type?: string }>(`https://apply.workable.com/api/v2/accounts/${b.slug}/jobs/${id}`);
      return r && { text: sections([[null, r.description], ["Requirements", r.requirements], ["Benefits", r.benefits]]), postedAt: toTime(r.published), facts: facts({ setup: setupOf(r.workplace), employmentType: employmentOf(r.type === "full" || r.type === "part" ? `${r.type}-time` : r.type) }) };
    }
    // Scribd (scribd.bamboohr.com) and d1g1t (d1g1t.bamboohr.com). Pay is the company's own words ("$140,000 - $180,000").
    case "bamboohr": {
      const r = await getJson<{ result?: { jobOpening?: { description?: string; datePosted?: string; compensation?: string | null; location?: { addressCountry?: string | null } } } }>(`https://${b.slug}.bamboohr.com/careers/${id}/detail`);
      const x = r?.result?.jobOpening;
      return x ? { text: htmlText(x.description), postedAt: toTime(x.datePosted), facts: facts({ pay: payFromText(x.compensation, x.location?.addressCountry) }) } : null;
    }
    // Uplimit (app.dover.com/jobs/uplimit).
    case "dover": {
      const r = await getJson<{ user_provided_description?: string; created?: string }>(`https://app.dover.com/api/v1/inbound/application-portal-job/${id}`);
      return r && { text: htmlText(r.user_provided_description), postedAt: toTime(r.created) };
    }
    // The Boring Company (jobs.gem.com/the-boring-company).
    case "gem": {
      const r = await getJson<{ content_plain?: string; first_published_at?: string }>(`https://api.gem.com/job_board/v0/${b.slug}/job_posts/${id}`);
      return r && { text: clip(r.content_plain), postedAt: toTime(r.first_published_at) };
    }
    // A company's own career site: the job page's markup, while it still states the role (no markup: it's closed).
    case "careersite": {
      const html = await getLargeText(job.url);
      if (!html) return null;
      const o = ldPosting(html);
      const until = toTime(o?.validThrough);
      return o && !(until && until < Date.now()) ? { text: htmlText(o.description), postedAt: toTime(o.datePosted), facts: ldDetails(o) } : { text: "" };
    }
    // Apollo's postings carry no description.
    case "apollo":
      return { text: "" };
    // Ashby, Personio, Recruitee, Pinpoint and JazzHR have no public data per job, but their listing carries every
    // description, so the listing is read again.
    default: {
      const r = await readBoard(b, []);
      if (!r) return null;
      const j = r.jobs.find((x) => x.externalId === job.externalId);
      if (!j && !completeListing(r.jobs.length, r.total, r.searched)) return null;
      return { text: j?.description ?? "", postedAt: j?.postedAt, facts: j?.facts };
    }
  }
}
