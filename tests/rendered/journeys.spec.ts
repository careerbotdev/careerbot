import { readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import JSZip from "jszip";
import { openStory, PHONE, WIDTHS } from "./helpers";

// Exercise the real screens with Storybook's in-memory workspace. The broad layout matrix, browser
// failure injection and story draft recovery live in critical, controls and storyDrafts respectively.
for (const size of [WIDTHS[1], WIDTHS[3]]) {
  const phone = size.width < PHONE;
  const theme = phone ? "dark" : "light";
  const choose = (control: Locator) => phone ? control.tap() : control.click();

  test.describe(`${size.width}px ${theme}`, () => {
    test.use({ hasTouch: phone });

    test("Review: approve, undo and reject with a reason kept in Turned down", async ({ page }) => {
      const errors = await openStory(page, "screens-review--waiting", size, theme);
      const group = page.getByRole("button", { name: /^From your stories/ });
      const role = page.getByRole("article", { name: /^New role,/ });
      const project = page.getByRole("article", { name: /^New project,/ });
      await choose(group);
      await expect(role).toBeVisible();
      if (phone) await choose(page.getByRole("button", { name: "Approve" }));
      else await role.press("ArrowRight");
      await expect(project).toBeVisible();
      await expect(page.getByText(/^Approved:/)).toBeVisible();
      await choose(page.getByRole("button", { name: /^Undo/ }));
      await expect(role).toBeVisible();

      await choose(page.getByRole("button", { name: "More for this new role" }));
      await choose(page.getByRole(phone ? "button" : "menuitem", { name: /^Reject with a note/ }));
      const reason = "This was the same position, not a promotion.";
      await page.getByRole("textbox", { name: "Reject: why?" }).fill(reason);
      await choose(page.getByRole("button", { name: phone ? "Save reason" : /Save$/ }));
      await expect(project).toBeVisible();
      if (phone) await choose(page.getByRole("button", { name: "Back to From your stories" }));
      await choose(page.getByRole("radio", { name: "List" }));
      if (phone) await choose(group);
      const declined = page.getByRole("list", { name: /^Turned down/ });
      await expect(declined.getByRole("button", { name: /Rejected/ }).filter({ hasText: reason })).toBeVisible();
      expect(errors).toEqual([]);
    });

    test("Limits: softening a firm limit releases roles, and Undo restores the exclusions", async ({ page }) => {
      const errors = await openStory(page, "screens-limits--limit", size, theme);
      const effects = page.getByRole("region", { name: "What it filters" });
      const total = effects.getByText(/^All limits:/);
      await expect(total).toHaveText("All limits: 38 of 50 roles excluded");
      await expect(effects).toContainText("14 roles against this firm limit");
      await choose(page.getByRole("radio", { name: "Preference" }));
      await expect(effects).toContainText("outside this preference");
      // One conflict also fails another firm rule. Only the other thirteen can be released.
      await expect(total).toHaveText("All limits: 25 of 50 roles excluded");
      await choose(page.getByRole("button", { name: /^Undo/ }));
      await expect(page.getByRole("radio", { name: "Firm" })).toBeChecked();
      await expect(total).toHaveText("All limits: 38 of 50 roles excluded");
      expect(errors).toEqual([]);
    });

    test("Budgets: changing the monthly AI cap updates spending and can be undone", async ({ page }) => {
      const errors = await openStory(page, "screens-settings--budgets", size, theme);
      const budget = page.getByRole("spinbutton", { name: "Monthly AI budget" });
      const meter = page.getByRole("region", { name: "AI", exact: true });
      const before = await budget.inputValue();
      await budget.fill("17");
      await budget.press("Enter");
      await expect(meter).toContainText("spent of $17 this month");
      await choose(page.getByRole("button", { name: /^Undo/ }));
      await expect(budget).toHaveValue(before);
      await expect(meter).toContainText(`spent of ${before} this month`);
      expect(errors).toEqual([]);
    });

    test("Tailor again: the current resume stays available for a Word download", async ({ page }) => {
      const errors = await openStory(page, "screens-resumes--tailored", size, theme);
      const title = await page.getByRole("heading", { level: 1 }).innerText();
      const summary = await page.getByRole("button", { name: "Edit the summary" }).innerText();
      await choose(page.getByRole("button", { name: "Tailor again" }));
      const dialog = page.getByRole("dialog", { name: "Tailor again" });
      await dialog.getByRole("textbox", { name: /What should change/ }).fill("Lead with my forecasting work.");
      await choose(dialog.getByRole("button", { name: "Tailor again" }));
      await expect(page.getByText(/Tailoring a new resume/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Tailoring" })).toBeDisabled();
      await choose(page.getByRole("button", { name: "Export", exact: true }));
      const download = page.waitForEvent("download");
      await choose(page.getByRole(phone ? "button" : "menuitem", { name: /^Download Word/ }));
      const file = await download;
      expect(file.suggestedFilename()).toContain(title);
      expect(file.suggestedFilename()).toMatch(/\.docx$/);
      const doc = await JSZip.loadAsync(await readFile(await file.path()));
      const xml = await doc.file("word/document.xml")!.async("string");
      expect(xml).toContain(summary);
      expect(errors).toEqual([]);
    });

    test("Chat consent: Cancel grants nothing; Allow shares only the extras left checked", async ({ page }) => {
      const errors = await openStory(page, "screens-connect--permissions", size, theme);
      const extras = page.getByRole("checkbox");
      const documents = page.getByRole("checkbox", { name: "Current resumes and cover letters" });
      const checked = page.getByRole("checkbox", { checked: true });
      await expect(extras).toHaveCount(4);
      await expect(checked).toHaveCount(0);
      await choose(documents);
      await choose(page.getByRole("button", { name: "Cancel" }));
      await expect(page.getByText("No access granted.")).toBeVisible();
      await choose(page.getByRole("button", { name: "Start again" }));
      await expect(documents).not.toBeChecked();
      await choose(documents);
      await choose(page.getByRole("checkbox", { name: "Pursuit status and notes" }));
      await choose(documents);
      await choose(page.getByRole("button", { name: "Allow" }));
      await expect(page.getByText(/^Read only:/)).toHaveText(/^Read only: [^·]+ · Pursuit status and notes$/);
      expect(errors).toEqual([]);
    });

    test("Chats: cancel and a failed disconnect preserve both connections; retry removes only the chosen one", async ({ page }) => {
      const errors = await openStory(page, "screens-settings--disconnect-failure", size, theme);
      const chats = page.getByRole("region", { name: "Chats" });
      const disconnect = chats.getByRole("button", { name: "Disconnect", exact: true });
      const confirm = page.getByRole(phone ? "alertdialog" : "dialog", { name: "Disconnect ChatGPT?" });
      await choose(disconnect.last());
      await choose(confirm.getByRole("button", { name: "Cancel" }));
      await expect(disconnect).toHaveCount(2);
      await choose(disconnect.last());
      await choose(confirm.getByRole("button", { name: "Disconnect" }));
      await expect(page.getByText(/Couldn’t disconnect ChatGPT/)).toBeVisible();
      await expect(disconnect).toHaveCount(2);
      await choose(disconnect.last());
      await choose(confirm.getByRole("button", { name: "Disconnect" }));
      await expect(disconnect).toHaveCount(1);
      await expect(chats.getByText("Claude", { exact: true })).toBeVisible();
      await expect(chats.getByText("ChatGPT", { exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("Pursuits: review a saved posting, cancel, then attach it without losing interview progress", async ({ page }) => {
      const errors = await openStory(page, "screens-pursuits--attach-posting", size, theme);
      const attach = page.getByRole("button", { name: "Attach a role", exact: true });
      const status = page.getByRole(phone ? "button" : "combobox", { name: "Status", exact: true });
      const saved = page.getByRole("list", { name: "Saved roles" });
      const review = page.getByRole("dialog", { name: "Review role" });
      const role = page.getByRole("tabpanel", { name: "Role" });
      await expect(status).toHaveText("Interviewing");
      // These postings share a title; check the location through preview and confirmation.
      for (const decision of ["Cancel", "Confirm link"]) {
        await choose(attach);
        await choose(saved.getByRole("button").first());
        await expect(review.getByRole("region", { name: "Posting preview" })).toContainText("Pittsburgh, PA");
        await choose(review.getByRole("button", { name: decision }));
        await expect(review).toBeHidden();
        if (decision === "Cancel") {
          await expect(attach).toBeVisible();
          await expect(role).not.toContainText("Saved for interview prep");
        }
      }
      await expect(role).toContainText("Saved for interview prep");
      await expect(role).toContainText("Pittsburgh, PA");
      await expect(role.getByRole("button", { name: "Change linked role" })).toBeVisible();
      await expect(status).toHaveText("Interviewing");
      if (phone) {
        await choose(page.getByRole("tablist", { name: "Pursuit" }).getByRole("button", { name: "More" }));
        await choose(page.getByRole("button", { name: /^Notes/ }));
      } else await choose(page.getByRole("tab", { name: /^Notes/ }));
      await expect(page.getByRole("tabpanel", { name: /^Notes/ })).toContainText("Ask Dmitri about the first warehouse pilot.");
      expect(errors).toEqual([]);
    });

    test("Pursuits: choosing Apply and changing status update the next step and timeline", async ({ page }) => {
      const errors = await openStory(page, "screens-pursuits--choose-path", size, theme);
      const apply = page.getByRole("checkbox", { name: /^Apply / });
      const overview = page.getByRole("tabpanel", { name: "Overview" });
      const status = page.getByRole(phone ? "button" : "combobox", { name: "Status", exact: true });
      await choose(apply);
      await expect(apply).toBeChecked();
      await expect(overview).toContainText("Apply, then mark it Applied");
      await choose(status);
      await choose(page.getByRole("option", { name: "Interviewing" }));
      await expect(status).toHaveText("Interviewing");
      await expect(overview).toContainText("Prepare for the interview");
      await expect(page.getByRole("region", { name: "Timeline" })).toContainText("Interviewing");
      await choose(page.getByRole("button", { name: /^Undo/ }));
      await expect(status).toHaveText("Preparing");
      await expect(apply).toBeChecked();
      await expect(overview).toContainText("Apply, then mark it Applied");
      expect(errors).toEqual([]);
    });
  });
}
