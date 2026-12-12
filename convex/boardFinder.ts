import { type Board, boardAt, boardsIn, boundedJson, boundedText, careerSite, directEmployersAt, get, publicHost, publicRedirect, publicUrl, type Read, readBoard, viaReader } from "./boards";
import type { BoardProvider } from "./boardProviders";

// Finding a company's job board from its website, most certain first:
// 1. the board they gave; 2. a known job board its homepage links; 3. one its careers pages link (the Careers links its
// homepage gives, then /careers and /jobs), following redirects; 4. its own career site (a careers page's host, the
// career sites those pages link, careers.<domain> and jobs.<domain>), read from its sitemap and job pages' markup;
// 5. boards found by search (Brave); 6. the usual board names (greenhouse, ashby, lever).
// Whose board it is: anything its own site links, and a career site on its own domain, is its own. A board found by
// search (shortlisted when the result names the company: namesCompany) or by its usual name is its own only when the
// board's page links to the company's website (boardOwner). A name alone never attaches a board; one that can't be
// confirmed is left off. Pure (no Convex functions), so the coverage measure (coverageOf, scripts/board-coverage.ts)
// is exactly what fill-in does.

const TIMEOUT_MS = 8000;
// Careers pages read from the website, and career sites tried, per company.
const CAREER_PAGES = 4;
const CAREER_SITES = 4;
// Time one company's search may start requests in, and one career site's share of it.
const FIND_MS = 150_000;
const CAREER_SITE_MS = 60_000;

export type Hit = { url: string; title: string; description: string };
// Both board searches use this one endpoint. Never forward the workspace's key on a redirect.
export async function braveResults(key: string, q: string, count: number): Promise<{ hits: Hit[] } | { status: number | null }> {
  const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${count}`, {
    headers: { accept: "application/json", "X-Subscription-Token": key }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) {
    void res?.body?.cancel().catch(() => {});
    return { status: res?.status ?? null };
  }
  const body = await boundedJson<{ web?: { results?: { url?: unknown; title?: unknown; description?: unknown }[] } }>(res);
  if (!body) return { status: null };
  const results = body.web?.results;
  if (!Array.isArray(results)) return { hits: [] };
  const hits: Hit[] = [];
  for (const r of results) {
    if (typeof r?.url !== "string" || !r.url) continue;
    hits.push({ url: r.url, title: typeof r.title === "string" ? r.title : "", description: typeof r.description === "string" ? r.description : "" });
  }
  return { hits };
}

export async function braveSearch(key: string, q: string): Promise<{ url: string; title?: string; description?: string }[]> {
  const result = await braveResults(key, q, 10);
  return "hits" in result ? result.hits : [];
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const rootOf = (domain: string) => domain.toLowerCase().replace(/^www\./, "").split(".")[0];
// Shortlists a search result's board: the result's title names the company (whole words), or the board's address does
// (its tenant is the company's name or its website's name). Never enough on its own (boardOwner decides).
export function namesCompany(company: { name: string; domain: string }, hit: { url: string; title?: string }): boolean {
  const names = new Set([normalize(company.name), normalize(rootOf(company.domain))].filter((s) => s.length > 1));
  const title = ` ${(hit.title ?? "").replace(/<[^>]*>/g, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const name = company.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return (name.length > 1 && title.includes(` ${name} `)) || boardsIn(hit.url).some((b) => b.slug.split("|").some((part) => names.has(normalize(part))));
}

// Whether a board found by search or by its usual name is the company's: its page (`page`) links to the company's
// website. Never when the company makes that job board itself (Greenhouse, on greenhouse.io): every customer's board
// links back to the vendor ("Powered by"), so a link back proves nothing there, and a name never does.
export function boardOwner(company: { name: string; domain: string }, board: Board, page: string): boolean {
  const domain = company.domain.toLowerCase().replace(/^www\./, "");
  const root = rootOf(domain);
  let host = "";
  try {
    host = new URL(board.url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (root.length >= 4 && (host.split(".").slice(-2)[0] ?? "").includes(root)) return false;
  return new RegExp(`(?:href=["']?|["'(])(?:https?:)?//(?:[a-z0-9-]+\\.)*${domain.replace(/[.-]/g, "\\$&")}(?![a-z0-9.-])`, "i").test(page);
}

const slugGuesses = (c: { name: string; domain?: string }) => {
  const base = c.domain?.split(".")[0] ?? "";
  const squashed = (c.name ?? "").toLowerCase().replace(/\b(inc|llc|corp|corporation|co|ltd|technologies|technology|labs|ai)\b/g, "").replace(/[^a-z0-9]+/g, "");
  return [...new Set([base, squashed, (c.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")].filter((s) => s.length > 1))];
};

// A company's homepage: its HTML, else (sites that turn away server requests) its text and links through a reader
// service, which loads it in a real browser. Only the public company address is sent. "" when neither works.
export async function homePage(domain: string): Promise<{ html: string; source?: string }> {
  if (!publicHost(domain)) return { html: "" };
  const html = await boundedText(await get(`https://${domain}`));
  if (html) return { html, source: `https://${domain}` };
  const md = await viaReader(`https://${domain}`);
  return md ? { html: md, source: `https://${domain} (through a reader)` } : { html: "" };
}

const CAREER_WORDS = /\b(careers?|jobs?|join[ -]?us|join[ -]our[ -]team|work[ -](with|for|at)[ -]us|vacanc(y|ies)|open[ -](roles|positions)|we'?re[ -]hiring)\b/i;
// Sites that list jobs for many employers, never a company's own careers page.
const ELSEWHERE = /(^|\.)(linkedin|glassdoor|indeed|facebook|twitter|instagram|youtube|ziprecruiter|wellfound|builtin|monster)\.com$/i;
// The careers pages a page links, in the page's order: <a href> in HTML, [text](link) in a reader's Markdown. A link
// counts when its words or address say careers or jobs.
export function careerLinks(page: string, base: string): string[] {
  const found: string[] = [];
  const add = (href: string, text: string) => {
    let u: URL;
    try {
      u = new URL(href.replace(/&amp;/g, "&"), base);
    } catch {
      return;
    }
    if (!/^https?:$/.test(u.protocol) || !publicHost(u.hostname) || ELSEWHERE.test(u.hostname)) return;
    if (!CAREER_WORDS.test(`${text} ${u.hostname} ${u.pathname}`)) return;
    u.protocol = "https:";
    u.hash = "";
    if (!found.includes(u.toString())) found.push(u.toString());
  };
  for (const m of page.matchAll(/<a\b[^>]*?\bhref=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) add(m[1], m[2].replace(/<[^>]+>/g, " "));
  for (const m of page.matchAll(/\[([^\]]{1,80})\]\((https?:\/\/[^)\s]+)\)/g)) add(m[2], m[1]);
  return found;
}

// A board to try, and whether it still has to be shown to be the company's (boardOwner).
type Candidate = { board: Board; confirm: boolean };

// A company's board and what's on it, from its homepage (`home`: HTML or a reader's Markdown, "" when unreadable).
// `sources`: the pages and searches the board came from. `sitePages`: job pages on a career site of its own that
// couldn't be read (no JobPosting markup), for the coverage measure.
export async function findBoard(c: { name: string; domain: string; boardUrl?: string }, home: string, braveKey: string | null, searchTitles: readonly string[] = []): Promise<{ found: Read | null; sources: string[]; sitePages: number }> {
  const sources: string[] = [];
  const domain = c.domain.toLowerCase().replace(/^www\./, "");
  const own = (host: string) => host === domain || host.endsWith(`.${domain}`);
  // The board's own address sends visitors on to the company's site (Greenhouse boards to stripe.com/jobs): only the
  // company can set that up, so it's theirs. The hops are followed without reading any page.
  const redirectsToOwn = async (url: string) => {
    let u = publicUrl(url);
    for (let hop = 0; u && hop < 6; hop++) {
      if (own(u.hostname)) return hop > 0;
      const res = await fetch(u, { method: "HEAD", headers: { "user-agent": "CareerBot/1.0 (+https://careerbot.dev)" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
      u = res && publicRedirect(res, u);
    }
    return false;
  };
  const tried = new Set<string>();
  let sitePages = 0;
  // One company's search is bounded: no new board, page or site is tried after FIND_MS (it then has no board).
  const deadline = Date.now() + FIND_MS;
  const late = () => Date.now() >= deadline;
  // Each tier's boards in turn; the first that reads (and, when it must, is shown to be the company's) is the one.
  // A board that can't be read never stops the next tier from being tried.
  const first = async (candidates: Candidate[]): Promise<Read | null> => {
    for (const { board, confirm } of candidates) {
      if (late()) return null;
      const key = `${board.provider}:${board.slug}`;
      if (tried.has(key)) continue;
      tried.add(key);
      let r: Read | null;
      if (board.provider === "careersite") {
        const site = await careerSite(board, searchTitles, [], Math.min(deadline, Date.now() + CAREER_SITE_MS));
        sitePages = Math.max(sitePages, site.jobPages);
        r = site.read;
      } else r = await readBoard(board, searchTitles, deadline);
      if (!r || (!r.jobs.length && !r.total)) continue;
      // A board found by search or by its usual name can belong to a different company.
      if (confirm && !(await redirectsToOwn(r.board.url)) && !boardOwner(c, r.board, await boundedText(await get(r.board.url)))) continue;
      sources.push(r.board.url);
      return { ...r, board: { ...r.board, foundBy: board.foundBy } };
    }
    return null;
  };
  const done = (found: Read | null) => ({ found, sources, sitePages: found ? 0 : sitePages });
  const as = (boards: Board[], foundBy: string, confirm = false): Candidate[] => boards.map((b) => ({ board: { ...b, foundBy }, confirm }));
  // Their own board link wins over anything found. One that isn't a known board's may be a DirectEmployers career
  // site (its page says so); else it's read as the company's own career site.
  const link = c.boardUrl ? boardAt(c.boardUrl) : null;
  const given = link?.provider === "careersite" ? ((await directEmployersAt(c.boardUrl!)) ?? link) : link;
  if (given) return done(await first(as([given], "you")));
  let found = await first(as(boardsIn(home), "its website"));
  if (found) return done(found);
  // Its careers pages: the boards they link or lead to, and the career sites they point to.
  const homeHosts = new Set([domain, `www.${domain}`]);
  const sites: string[] = [];
  const pages = [...new Set([...careerLinks(home, `https://${domain}`), `https://${domain}/careers`, `https://${domain}/jobs`])].slice(0, CAREER_PAGES);
  for (const [i, page] of pages.entries()) {
    if (late()) return done(null);
    const res = await get(page);
    let html = await boundedText(res);
    let from = res?.url || page;
    if (!html && i === 0 && (html = await viaReader(page))) from = `${page} (through a reader)`;
    if (!html) continue;
    const at = new URL(res?.url || page);
    if (!homeHosts.has(at.hostname)) sites.push(at.hostname);
    for (const link of careerLinks(html, at.toString())) if (!homeHosts.has(new URL(link).hostname)) sites.push(new URL(link).hostname);
    if ((found = await first(as(boardsIn(`${res?.url ?? ""} ${html}`), "its careers page")))) {
      sources.splice(sources.length - 1, 0, from);
      return done(found);
    }
  }
  // Its own career site: hosts on its own domain first (linked, then the usual careers. and jobs.), then elsewhere.
  const linked = sites.filter((h) => !boardsIn(`https://${h}/`).length);
  const hosts = [...new Set([...linked.filter(own), `careers.${domain}`, `jobs.${domain}`, ...linked.filter((h) => !own(h))])].slice(0, CAREER_SITES);
  for (const host of hosts) if ((found = await first(as([{ provider: "careersite", slug: host, url: "" }], own(host) ? "its own domain" : "its careers page")))) return done(found);
  // Search, when its own pages give no board.
  if (braveKey && !late()) {
    const hits: Candidate[] = [];
    for (const hit of await braveSearch(braveKey, `"${c.name}" careers jobs ${c.domain}`)) {
      if (namesCompany(c, hit)) hits.push(...as(boardsIn(hit.url), "Brave Search", true));
      let host = "";
      try {
        host = new URL(hit.url).hostname;
      } catch {
        // not an address
      }
      if (own(host) && !homeHosts.has(host) && CAREER_WORDS.test(host)) hits.push(...as([{ provider: "careersite", slug: host, url: "" }], "Brave Search"));
    }
    if ((found = await first(hits))) {
      sources.splice(sources.length - 1, 0, "Brave Search");
      return done(found);
    }
  }
  return done(late() ? null : await first(slugGuesses(c).flatMap((slug) => as((["greenhouse", "ashby", "lever"] as const).map((provider) => ({ provider, slug, url: "" })), "its usual board name", true))));
}

// How far CareerBot gets with one company: whether its website could be read, the board found (which kind, and how),
// how many roles were read from it, and job pages on a career site of its own that couldn't be read.
export type Coverage = { reachable: boolean; provider?: BoardProvider; how?: string; roles: number; sitePages: number };
export async function coverageOf(c: { name: string; domain: string; boardUrl?: string }, braveKey: string | null, searchTitles: readonly string[]): Promise<Coverage> {
  const home = await homePage(c.domain);
  const { found, sitePages } = await findBoard(c, home.html, braveKey, searchTitles);
  return { reachable: !!home.html, ...(found ? { provider: found.board.provider, how: found.board.foundBy } : {}), roles: found?.jobs.length ?? 0, sitePages };
}

// Coverage summed over companies, in buckets that add up across pages and runs; nothing in it names a company.
// `saved`: companies whose fill-in last saved a board, as the baseline (deployment runs only).
export type CoverageTotals = {
  companies: number;
  reachable: number;
  found: number;
  read: number;
  readReachable: number;
  unreadableSites: number;
  noBoardReachable: number;
  kinds: Record<string, number>;
  how: Record<string, number>;
  saved: number;
  savedKinds: Record<string, number>;
};
export const noCoverage = (): CoverageTotals => ({ companies: 0, reachable: 0, found: 0, read: 0, readReachable: 0, unreadableSites: 0, noBoardReachable: 0, kinds: {}, how: {}, saved: 0, savedKinds: {} });
const bump = (counts: Record<string, number>, key: string | null | undefined, n = 1) => {
  if (key) counts[key] = (counts[key] ?? 0) + n;
};
export function addCoverage(t: CoverageTotals, r: Coverage, saved?: string | null) {
  t.companies++;
  if (r.reachable) t.reachable++;
  if (r.provider) t.found++;
  if (r.roles > 0) t.read++;
  if (r.roles > 0 && r.reachable) t.readReachable++;
  if (!r.provider && r.sitePages > 0) t.unreadableSites++;
  if (!r.provider && !r.sitePages && r.reachable) t.noBoardReachable++;
  bump(t.kinds, r.provider);
  bump(t.how, r.how);
  if (saved) t.saved++;
  bump(t.savedKinds, saved);
}
export function mergeCoverage(a: CoverageTotals, b: CoverageTotals): CoverageTotals {
  const out = { ...a, kinds: { ...a.kinds }, how: { ...a.how }, savedKinds: { ...a.savedKinds } };
  for (const k of ["companies", "reachable", "found", "read", "readReachable", "unreadableSites", "noBoardReachable", "saved"] as const) out[k] += b[k];
  for (const k of ["kinds", "how", "savedKinds"] as const) for (const [key, n] of Object.entries(b[k])) bump(out[k], key, n);
  return out;
}
