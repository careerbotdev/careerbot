import { expect, type Page, test } from "@playwright/test";

// An open tab left alone stops loading pages. Next.js prefetches each link in view once (`?_rsc=` requests); when the
// Worker answers a prefetch with something the router can't keep (OpenNext before 1.20.7 answered a segment prefetch
// with the whole page, marked stale), the router asks again at once, forever: every open tab sent ~10 requests a
// second. Each page here settles, then sits idle while its prefetches are counted. The docs are public in every
// build; the demo's build (CAREERBOT_MODE=demo) also opens the demo and sits on a signed-in screen.

const IDLE_MS = 15_000;
// Initial prefetches finish within this; a tab that keeps prefetching never goes quiet, and is counted anyway.
const SETTLE_MS = 20_000;
const QUIET_MS = 5_000;
// A link may prefetch once; a few late ones are fine, a loop sends hundreds.
const MAX_IDLE_PREFETCHES = 4;

function watchPrefetches(page: Page) {
  const seen: { at: number; path: string }[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.searchParams.has("_rsc")) seen.push({ at: Date.now(), path: url.pathname });
  });
  return seen;
}

// Waits until no prefetch has gone out for QUIET_MS (counted from now at the earliest, as the first prefetches can
// start a while after the page shows), for up to SETTLE_MS, then counts the prefetches of IDLE_MS left alone.
async function expectIdleTabQuiet(page: Page, seen: { at: number; path: string }[]) {
  const start = Date.now();
  while (Date.now() < start + SETTLE_MS && Date.now() - Math.max(start, seen.at(-1)?.at ?? 0) < QUIET_MS) await page.waitForTimeout(250);
  const from = Date.now();
  await page.waitForTimeout(IDLE_MS);
  const idle = seen.filter((s) => s.at >= from);
  const byPath = Object.entries(Object.groupBy(idle, (s) => s.path)).map(([path, list]) => `${path} ×${list?.length}`);
  expect(idle.length, `prefetches in ${IDLE_MS / 1000}s idle: ${byPath.join(", ")}`).toBeLessThanOrEqual(MAX_IDLE_PREFETCHES);
}

test("an open docs page stops prefetching", async ({ page }) => {
  const seen = watchPrefetches(page);
  await page.goto("/docs");
  await expect(page.locator("a[href^='/docs/']").first()).toBeVisible();
  await expectIdleTabQuiet(page, seen);
});

test("an open signed-in screen stops prefetching", async ({ page }) => {
  test.skip(process.env.CAREERBOT_MODE !== "demo", "Signs in to the demo: the demo's build only");
  const seen = watchPrefetches(page);
  await page.goto("/demo");
  await page.getByRole("button", { name: "Open the demo" }).click();
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Companies" }).click();
  await expect(page).toHaveURL(/\/companies/);
  await expectIdleTabQuiet(page, seen);
});
