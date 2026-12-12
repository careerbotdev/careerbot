import { expect, test } from "@playwright/test";
import { openStory, PHONE, WIDTHS } from "./helpers";

for (const size of [WIDTHS[1], WIDTHS[3]]) {
  test(`An interview keeps its notes when a pasted posting replaces a link at ${size.width}px`, async ({ page }) => {
    const errors = await openStory(page, "screens-pursuits--attach-posting", size, size.width < PHONE ? "dark" : "light");
    const role = page.getByRole("tabpanel", { name: "Role" });
    const dialog = page.getByRole("dialog");
    const description = "Coordinate the Austin pilot with regional planners.";
    const requests: string[] = [];
    page.on("request", (req) => { if (req.url().includes("jobs.example.org")) requests.push(req.url()); });
    await role.getByRole("button", { name: "Attach a role" }).click();
    await dialog.getByRole("button", { name: "Paste a posting" }).click();
    await dialog.getByLabel("Job title").fill("Pilot operations manager");
    await dialog.getByLabel("Posting link").fill("https://jobs.example.org/operations");
    await dialog.getByRole("button", { name: "Review", exact: true }).click();
    await dialog.getByRole("button", { name: "Confirm link" }).click();
    await expect(role).toContainText("Pilot operations manager");
    for (const decision of ["Cancel", "Confirm link"]) {
      await role.getByRole("button", { name: "Change linked role" }).click();
      await dialog.getByRole("button", { name: "Add the missing description" }).click();
      await dialog.getByLabel("Job description").fill(description);
      await dialog.getByRole("button", { name: "Review", exact: true }).click();
      await expect(dialog.getByRole("region", { name: "Posting preview" })).toContainText(description);
      await dialog.getByRole("button", { name: decision }).click();
      await expect(dialog).toBeHidden();
      if (decision === "Cancel") await expect(role).toContainText("No description saved");
    }
    await role.getByRole("button", { name: "Saved description" }).click();
    await expect(role).toContainText(description);
    if (size.width < PHONE) {
      await page.getByRole("tablist", { name: "Pursuit" }).getByRole("button", { name: "More" }).click();
      await page.getByRole("button", { name: /^Notes/ }).click();
    } else await page.getByRole("tab", { name: /^Notes/ }).click();
    await expect(page.getByRole("tabpanel", { name: /^Notes/ })).toContainText("Ask Dmitri about the first warehouse pilot.");
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
}
