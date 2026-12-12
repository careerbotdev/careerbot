import { expect, test } from "@playwright/test";
import { expectNothingPastTheEdge, openStory } from "./helpers";

const phone = { width: 320, height: 640 };
const desktop = { width: 1280, height: 800 };

for (const [story, kind] of [["missing-role", "Role"], ["empty-role", "Role"], ["missing-pursuit", "Pursuit"], ["missing-link", "Pursuit"]] as const) {
  test(`${story}: a missing item on a phone has a way back to the list`, async ({ page }) => {
    const errors = await openStory(page, `screens-pursuits--${story}`, phone, "dark");
    await expect(page.getByText(`${kind} not found`, { exact: true })).toBeVisible();
    await expectNothingPastTheEdge(page);
    await page.getByRole("button", { name: "Back to Pursuits" }).click();
    await expect(page.getByRole("button", { name: "More for Pursuits" })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("a failed query offers a retry and a way out without showing the exception", async ({ page }) => {
  const errors = await openStory(page, "screens-pursuits--failed-query", desktop, "light");
  const list = page.getByTestId("list").getByRole("button", { name: "More for Pursuits" });
  await expect(list).toBeVisible();
  await page.getByRole("list", { name: "Roles" }).locator("[data-row]").first().click();
  await expect(page.getByText("Couldn’t load this page")).toBeVisible();
  await expect(page.getByText(/Role lookup failed in the fixture/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
  await expectNothingPastTheEdge(page);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(list).toBeVisible();
  expect(errors).toEqual([]);
});

test("an invalid ?company= URL parameter does not crash Pursuits", async ({ page }) => {
  const errors = await openStory(page, "screens-pursuits--missing-company", desktop, "light");
  await expect(page.getByTestId("list").getByRole("button", { name: "More for Pursuits" })).toBeVisible();
  await expect(page.getByText("Couldn’t load this page")).toHaveCount(0);
  expect(errors).toEqual([]);
});
