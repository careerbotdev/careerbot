import { expect, test } from "@playwright/test";
import { expectNothingPastTheEdge, openStory, WIDTHS } from "./helpers";

// Pursuits sort lives directly in the filter toolbar (always visible, never tucked in ⋯): switching between Best fit
// and Newest posted updates the toolbar button and rows show their posted dates (No posted date last).

for (const size of WIDTHS)
  test(`${size.width}px: Sort lives in the toolbar with Best fit and Newest posted; sorted, rows say when they were posted`, async ({ page }) => {
    const errors = await openStory(page, "screens-pursuits--sorted-by-posted", size, "light");
    const sort = page.getByRole("button", { name: "Sort: Newest posted" });
    await expect(sort).toBeVisible();
    const rows = page.getByRole("list", { name: "Roles" }).locator("[data-row]");
    await expect(rows.first()).toBeVisible();
    const metas = await rows.allInnerTexts();
    expect(metas.length).toBeGreaterThan(1);
    for (const m of metas) expect(m, "a row sorted by posted doesn't say when it was posted").toMatch(/Posted|New today|No posted date/);
    // Roles that don't say when they were posted come last, and say so.
    const undated = metas.findIndex((m) => m.includes("No posted date"));
    expect(undated, "no role without a posted date is listed").toBeGreaterThan(0);
    for (const m of metas.slice(undated)) expect(m).toContain("No posted date");
    await expectNothingPastTheEdge(page);

    await sort.click();
    const newest = page.getByRole("option", { name: "Newest posted" });
    await expect(newest).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("option", { name: "Best fit" })).toHaveAttribute("aria-selected", "false");
    await page.getByRole("option", { name: "Best fit" }).click();
    await expect(page.getByRole("button", { name: "Sort: Best fit" })).toBeVisible();
    expect(errors).toEqual([]);
  });
