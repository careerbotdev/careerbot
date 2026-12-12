import { expect, test } from "@playwright/test";
import { openStory, WIDTHS } from "./helpers";

const desktop = WIDTHS[3];

test("both story save shortcuts claim the browser key and save without a blur", async ({ page }) => {
  const errors = await openStory(page, "screens-story--narrative", desktop, "light");
  const story = page.getByRole("textbox", { name: "Story", exact: true });
  for (const modifier of ["ctrlKey", "metaKey"]) {
    await story.fill(`A new draft saved with ${modifier}.`);
    await expect(page.getByText(/Unsaved changes/)).toBeVisible();
    const prevented = await story.evaluate((el, key) => {
      const event = new KeyboardEvent("keydown", { key: "s", [key]: true, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    }, modifier);
    expect(prevented).toBe(true);
    await expect(page.getByText(/Version \d+ · saved/)).toBeVisible();
    await expect(story).toBeFocused();
    await expect(story).toHaveValue(`A new draft saved with ${modifier}.`);
  }
  expect(errors).toEqual([]);
});

test("Chats: a denied clipboard write stays single and a failed disconnect can be retried", async ({ page }) => {
  const errors = await openStory(page, "screens-settings--disconnect-failure", desktop, "light");
  const chats = page.getByRole("region", { name: "Chats" });
  const denied = Promise.withResolvers<void>();
  let attempts = 0;
  await page.exposeFunction("copyAddress", async () => {
    attempts++;
    await denied.promise;
    throw new Error("Clipboard access denied");
  });
  await page.evaluate(() => {
    const { copyAddress } = window as Window & { copyAddress?: () => Promise<void> };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: copyAddress } });
  });
  await chats.getByRole("button", { name: "Copy address" }).dblclick();
  await expect(chats.getByRole("button", { name: "Copying" })).toBeDisabled();
  denied.resolve();
  await expect(page.getByText(/Couldn’t copy the address/)).toBeVisible();
  expect(attempts).toBe(1);
  await expect(chats.getByRole("button", { name: "Copy address" })).toBeEnabled();
  const disconnect = chats.getByRole("button", { name: "Disconnect", exact: true });
  const confirm = page.getByRole("dialog", { name: "Disconnect Claude?" }).getByRole("button", { name: "Disconnect" });
  await disconnect.first().click();
  await confirm.click();
  await expect(page.getByText(/Couldn’t disconnect Claude/)).toBeVisible();
  await expect(disconnect).toHaveCount(2);
  await disconnect.first().click();
  await confirm.click();
  await expect(page.getByText("Claude is disconnected.")).toBeVisible();
  await expect(disconnect).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("Resumes: a failed Word download reports the error and releases the export menu", async ({ page }) => {
  const errors = await openStory(page, "screens-resumes--base", desktop, "light");
  const menu = page.getByRole("button", { name: "Export", exact: true });
  const word = page.getByRole("menuitem", { name: /^Download Word/ });
  await menu.click();
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = create;
      throw new Error("File unavailable");
    };
  });
  await word.click();
  await expect(page.getByText(/Couldn’t make the Word file/)).toBeVisible();
  await menu.click();
  const download = page.waitForEvent("download");
  await word.click();
  expect((await download).suggestedFilename()).toMatch(/\.docx$/);
  expect(errors).toEqual([]);
});

test("Resumes: pending clipboard work blocks repeat submissions from the other export menu", async ({ page }) => {
  const errors = await openStory(page, "screens-resumes--base", desktop, "light");
  await page.evaluate(() => {
    const writeText = () => {
      const { promise, reject } = Promise.withResolvers<void>();
      window.addEventListener("deny-copy", () => reject(new Error("Denied")), { once: true });
      return promise;
    };
    Object.defineProperty(navigator, "clipboard", { value: { writeText } });
  });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const copy = page.getByRole("menuitem", { name: /^Copy plain text/ });
  await copy.click();
  await page.getByRole("button", { name: "More for Base resume" }).last().click();
  await page.getByRole("menuitem", { name: /^Export/ }).hover();
  await expect(copy).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("deny-copy")));
  await expect(page.getByText("Couldn’t copy.", { exact: true })).toBeVisible();
  await expect(copy).toBeEnabled();
  expect(errors).toEqual([]);
});

test("Getting started: a failed Skip stays on the same step; retry advances once", async ({ page }) => {
  const errors = await openStory(page, "screens-getting-started--skip-failure", desktop, "light");
  const skip = page.getByRole("button", { name: "Skip", exact: true });
  await skip.dblclick();
  await expect(page.getByText(/Couldn’t skip this step/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Name companies you like" })).toBeVisible();
  await skip.click();
  await expect(page.getByRole("heading", { name: "Find and rate companies" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Pursuits: a partial failure to undo ratings says which count failed and spends Undo once", async ({ page }) => {
  const errors = await openStory(page, "screens-pursuits--undo-failure", desktop, "light");
  const roles = page.getByRole("list", { name: "Roles", exact: true });
  const failed = roles.getByRole("button", { name: /Solutions Consultant, Demand Planning/ });
  const restored = roles.getByRole("button", { name: /Senior Solutions Consultant, Enterprise/ });
  await failed.click({ modifiers: ["Control"] });
  await restored.click();
  await page.getByRole("group", { name: "Selected rows" }).getByRole("button", { name: /^Interested/ }).click();
  await expect(page.getByText("Interested: 2 roles")).toBeVisible();
  await page.keyboard.press("u");
  await page.keyboard.press("u");
  await expect(page.getByText("Couldn’t undo the rating for 1 role.")).toBeVisible();
  await expect(failed).toContainText("Interested");
  await expect(restored).not.toContainText("Interested");
  expect(errors).toEqual([]);
});
