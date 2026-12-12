import { expect, type Page, test } from "@playwright/test";
import { expectNothingPastTheEdge, openStory, PHONE, WIDTHS } from "./helpers";

const recovery = "screens-story--draft-recovery";
const draft = "I planned the last delivery before the plant closed.";
const body = (page: Page) => page.getByRole("textbox", { name: "Story", exact: true });
const backups = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("careerbot.draft:")));

for (const size of [WIDTHS[1], WIDTHS[3]]) {
  const phone = size.width < PHONE;
  test(`${size.width}px: an interrupted save recovers; Save and the palette keep the recovered text`, async ({ page }) => {
    const errors = await openStory(page, "screens-story--interrupted-save", size, "light");
    await body(page).fill(draft);
    await page.keyboard.press("Control+s");
    await expect(page.getByText("Couldn’t save your last changes.")).toBeVisible();
    await openStory(page, recovery, size, "light");
    await expect(page.getByText("Recovered draft")).toBeVisible();
    await expect(body(page)).toHaveValue(draft);
    if (phone) {
      await page.getByRole("button", { name: "Save", exact: true }).click();
    } else {
      await page.keyboard.press("Control+k");
      await page.getByPlaceholder("Search or jump to").fill("Save");
      await page.getByRole("option", { name: /^Save/ }).click();
    }
    await expect(page.getByText(/Version 4 · saved/)).toBeVisible();
    await expect(body(page)).toHaveValue(draft);
    expect(await backups(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`${size.width}px: a concurrent restore blocks shortcut and blur until the person chooses`, async ({ page }) => {
    const errors = await openStory(page, recovery, size, "dark");
    await body(page).fill(draft);
    await page.reload();
    await expect(body(page)).toHaveValue(draft);
    await page.getByRole("button", { name: "Restore elsewhere" }).click();
    await expect(page.getByText(/Version 4 was saved since this draft/)).toBeVisible();
    await expectNothingPastTheEdge(page);
    await body(page).fill(`${draft} My final shift.`);
    await page.keyboard.press("Control+s");
    await body(page).blur();
    if (phone) {
      await page.getByRole("button", { name: "Discard draft" }).click();
      await page.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(page.getByText(/Version 4 · saved/)).toBeVisible();
      await expect(body(page)).toHaveValue(/^I started at Brightwater/);
    } else {
      await page.getByRole("button", { name: "Save as new version" }).click();
      await expect(page.getByText(/Version 5 · saved/)).toBeVisible();
      await expect(body(page)).toHaveValue(`${draft} My final shift.`);
    }
    expect(await backups(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const action of ["Sign out", "Switch workspace"]) {
  test(`${action} clears unsaved story drafts on this browser`, async ({ page }) => {
    const errors = await openStory(page, recovery, WIDTHS[3], "light");
    const title = page.getByRole("textbox", { name: "Title" });
    await title.fill("Confidential project");
    await page.reload();
    await expect(title).toHaveValue("Confidential project");
    await page.getByRole("button", { name: action }).click();
    await expect(title).toHaveCount(0);
    expect(await backups(page)).toEqual([]);
    await page.reload();
    await expect(title).toHaveValue("Brightwater Provisions");
    expect(errors).toEqual([]);
  });
}
