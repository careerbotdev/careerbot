import { expect, test, type Page } from "@playwright/test";
import { expectInViewport, expectNothingPastTheEdge, expectTabReaches, openStory, PHONE, THEMES, WIDTHS } from "./helpers";

// The critical paths, from the built Storybook, at every width in light and dark: each screen renders without errors,
// no control reaches past the viewport's edge, the key action is reachable with Tab, and the key action works.
// Controls are found by role, label and data-tour, never by the fixtures' words, so fixture data can change freely.
// Each screen is also opened in Storybook's default view (light and dark together), which lays the story out on its
// own, and has to stay inside the viewport there too.

const SCREENS = [
  "screens-today--lines",
  "screens-today--in-the-demo",
  "screens-demo--entry",
  "screens-demo--busy",
  "screens-getting-started--setup-in-progress",
  "screens-getting-started--outreach-path",
  "screens-getting-started--apply-path",
  "screens-getting-started--apply-too",
  "screens-getting-started--outreach-too",
  "screens-getting-started--all-done",
  "screens-review--waiting",
  "screens-companies--target",
  "screens-pursuits--role",
  "screens-pursuits--role-menu",
  "screens-pursuits--not-for-me",
  "screens-pursuits--filters",
  "screens-pursuits--list-menu",
  "screens-pursuits--sort-by",
  "screens-pursuits--sorted-by-posted",
  "screens-pursuits--pursuit",
  "screens-pursuits--choose-path",
  "screens-pursuits--contacted",
  "screens-pursuits--outreach-follow-up",
  "screens-pursuits--next-contact",
  "screens-pursuits--no-open-role",
  "screens-pursuits--pursuit-role",
  "screens-pursuits--no-open-role-role",
  "screens-pursuits--people",
  "screens-pursuits--add-contact",
  "screens-pursuits--answers-and-ask",
  "screens-pursuits--closed",
  "screens-pursuits--by-direction",
  "screens-pursuits--no-directions",
  "screens-taste--empty",
  "screens-taste--populated",
  "screens-resumes--base",
  "screens-reports--outcomes-all-time",
  "screens-website--large",
  "screens-how-it-works--large",
  "screens-open-source--large",
  "screens-questions--large",
  "screens-privacy--privacy",
] as const;

// Getting started at each stage, and the words on the step's main action (a button, or a link that does the step
// elsewhere).
const STAGES = [
  ["screens-getting-started--key-and-budget", "button", "Save and continue"],
  ["screens-getting-started--first-story", "button", /^Done, read it/],
  ["screens-getting-started--setup-in-progress", "button", "Save and continue"],
  ["screens-getting-started--drive", "button", "Connect Google Drive"],
  ["screens-getting-started--pursuit-starting", "link", "Open Pursuits"],
  ["screens-getting-started--choosing-path", "link", "Open the pursuit"],
  ["screens-getting-started--outreach-path", "link", "Open People"],
  ["screens-getting-started--apply-path", "link", "Open the posting"],
  ["screens-getting-started--outreach-sent", "link", "Open the follow-up"],
  ["screens-getting-started--applied", "link", "Open the follow-up"],
  ["screens-getting-started--all-done", "button", "Show Today"],
] as const;

// The website's other pages, each with its own form at the end, and the words on its button.
const PAGES = [
  ["screens-how-it-works--large", "Get notified"],
  ["screens-open-source--large", "Get notified"],
  ["screens-questions--large", "Get notified"],
] as const;

async function simulatePicker(page: Page, closeFirstSignIn: boolean) {
  const auth: string[] = [];
  await page.exposeFunction("accountPrompt", (prompt: string) => auth.push(prompt));
  await page.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `let grants = 0;
    window.google = { accounts: { oauth2: { initTokenClient: opts => ({
      requestAccessToken: async ({prompt}) => {
        await window.accountPrompt(prompt);
        if (++grants === 1 && ${closeFirstSignIn}) return opts.error_callback({type:'popup_closed'});
        opts.callback({access_token: 'test-picker-grant-' + grants, expires_in: grants === 2 ? 120 : 3600});
      }
    }) } } };`,
  }));
  await page.route("https://apis.google.com/js/api.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `window.gapi = { load(_, ready) {
      window.google.picker = {
        Action: {PICKED: 'picked', CANCEL: 'cancel'}, ViewId: {DOCS: 'docs'},
        DocsViewMode: {LIST: 'list'}, Feature: {NAV_HIDDEN: 'navhidden'},
        DocsView: class { setIncludeFolders() {} setMimeTypes() {} setMode() {} },
        PickerBuilder: class {
          addView() { return this } setOAuthToken() { return this } setDeveloperKey() { return this }
          setAppId() { return this } setTitle() { return this } setCallback(cb) { this.cb = cb; return this }
          enableFeature() { return this } setSize() { return this }
          build() {
            const cancel = document.createElement('button');
            cancel.textContent = 'Cancel Google selection';
            cancel.style.cssText = 'position:fixed;inset:10px auto auto 10px;z-index:100';
            cancel.onclick = () => this.cb({action:'cancel'});
            return {
              setVisible: () => {
                if (!window.openedOnce) {
                  window.openedOnce = true;
                  document.body.append(cancel);
                } else this.cb({action: 'picked', docs: [{id: 'sample-doc', name: 'My resume'}]});
              },
              dispose: () => cancel.remove()
            };
          }
        }
      }; ready();
    } };`,
  }));
  return auth;
}

test("Resumes: the Layout sheet releases the Google picker and returns to the form on cancel", async ({ page }) => {
  const errors = await openStory(page, "screens-resumes--layout-voice", { width: 390, height: 844 }, "light");
  await simulatePicker(page, false);
  await page.getByRole("button", { name: "Add a reference resume" }).click();
  await page.getByRole("dialog").last().getByText("Google Doc", { exact: true }).click();
  const pick = page.getByRole("button", { name: "Pick a Google Doc" });
  await pick.click();
  await page.getByRole("button", { name: "Cancel Google selection" }).click();
  await expect(pick).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Add a reference resume" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Taste: search Docs shared with CareerBot, then preview just the selected Doc without opening Picker", async ({ page }) => {
  const errors = await openStory(page, "screens-taste--empty", { width: 390, height: 844 }, "light");
  await simulatePicker(page, false);
  const exports: string[] = [];
  await page.route("https://www.googleapis.com/drive/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/files")) {
      const more = url.searchParams.has("pageToken");
      return route.fulfill({ json: {
        files: [{ id: more ? "second-doc" : "first-doc", name: more ? "My resume" : "My letter", modifiedTime: "2026-01-12T00:00:00Z" }],
        nextPageToken: more ? undefined : "next",
      } });
    }
    exports.push(url.pathname);
    return route.fulfill({ body: "My own writing." });
  });
  await page.getByRole("button", { name: "Shared Docs" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Search shared Docs" }).fill("RESUME");
  await expect(dialog.getByText("My letter")).toHaveCount(0);
  await dialog.getByText("Show more Docs").click();
  await dialog.getByText("My resume").click();
  await expect(dialog.getByRole("textbox", { name: "Sample text" })).toHaveValue("My own writing.");
  expect(exports).toEqual(["/drive/v3/files/second-doc/export"]);
  expect(errors).toEqual([]);
});

test("Taste: Brave goes through Google in the same tab; a Google return opens only an editable preview", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "brave", { value: { isBrave: async () => true } }));
  const errors = await openStory(page, "screens-taste--empty", { width: 1280, height: 820 }, "light");
  const start = page.url().split("#")[0];
  await page.route("https://accounts.google.com/o/oauth2/**", (route) => route.fulfill({
    contentType: "text/html", body: `<a href="${start}#drive-sample=selected">Choose Doc</a>`,
  }));
  await page.route("https://www.googleapis.com/drive/**", (route) => {
    if (route.request().headers().authorization !== "Bearer test-online-grant") return route.fulfill({ status: 401 });
    return route.request().url().includes("/export?")
      ? route.fulfill({ body: "My sample text." })
      : route.fulfill({ json: { name: "My resume", mimeType: "application/vnd.google-apps.document" } });
  });
  const draft = page.getByRole("textbox", { name: "New preference" });
  await draft.fill("Keep this draft.");
  const choose = page.getByRole("button", { name: "Choose a Google Doc" });
  await choose.click();
  await expect(page.getByRole("alert")).toContainText("Save or clear");
  await expect(draft).toHaveValue("Keep this draft.");
  await draft.clear();
  await choose.click();
  await page.getByText("Choose Doc").click();
  await expect(page.getByRole("textbox", { name: "Sample text" })).toHaveValue("My sample text.");
  await expect(page.getByRole("textbox", { name: "Sample name (optional)" })).toHaveValue("My resume");
  await expect(page.getByRole("switch")).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");
  expect(errors).toEqual([]);
});

// Only Google is simulated. Drive sync and resume-style APIs aren't connected in the Taste fixture.
test("Taste: a Google Doc is an editable one-time sample, not an automatic preference", async ({ page }) => {
  const errors = await openStory(page, "screens-taste--empty", { width: 390, height: 844 }, "light");
  const doc = "I worked with customers to simplify how they ordered their parts. ".repeat(5).trim();
  const requests: string[] = [];
  const auth = await simulatePicker(page, true);
  const start = new Date("2026-01-01T12:00:00Z");
  await page.clock.setFixedTime(start);
  await page.route("https://www.googleapis.com/drive/**", (route) => {
    const req = route.request();
    requests.push(`${req.method()} ${new URL(req.url()).pathname}`);
    const status = requests.length === 1 ? 403 : requests.length === 4 ? 401 : 200;
    return route.fulfill({ status, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: doc });
  });
  const choose = page.getByRole("button", { name: "Choose a Google Doc" });
  await choose.click();
  await expect(choose).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await choose.click();
  const cancel = page.getByRole("button", { name: "Cancel Google selection" });
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  expect(requests).toEqual([]);
  await choose.click();
  await expect(page.getByRole("alert")).toContainText("Google blocked this export");
  await page.getByRole("button", { name: "Add a sample" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Choose a Google Doc" }).click();
  const preview = page.getByRole("dialog");
  await expect(preview.getByRole("textbox", { name: "Sample text" })).toHaveValue(doc);
  const name = preview.getByRole("textbox", { name: "Sample name (optional)" });
  await expect(name).toHaveValue("My resume");
  await name.fill("How I write");
  await preview.getByRole("button", { name: "Cancel" }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add a sample", exact: true })).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
  expect(auth).toEqual(["", ""]); // Closed sign-in, then one grant across cancel, denial and retry.
  await page.clock.setFixedTime(new Date(start.getTime() + 121_000));
  await choose.click();
  await expect(name).toHaveValue("My resume");
  expect(auth).toEqual(["", "", ""]);
  await preview.getByRole("button", { name: "Cancel" }).click();
  await choose.click();
  await expect(page.getByRole("alert")).toContainText("Google access expired");
  await choose.click();
  await expect(name).toHaveValue("My resume");
  expect(auth).toEqual(["", "", "", ""]);
  await preview.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Use another Google account" }).click();
  await expect(name).toHaveValue("My resume");
  expect(auth.at(-1)).toBe("select_account");
  await name.fill("Customer work");
  await preview.getByRole("button", { name: "Analyze sample" }).click();
  await expect(page.getByText("From Customer work")).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("switch")).toBeChecked();
  expect(requests).toEqual(Array(6).fill("GET /drive/v3/files/sample-doc/export"));
  expect(errors).toEqual([]);
});

for (const size of WIDTHS) {
  const phone = size.width < PHONE;
  test.describe(`${size.width}px, both`, () => {
    for (const id of SCREENS)
      test(`${id}: nothing past the edge`, async ({ page }) => {
        const errors = await openStory(page, id, size, "both");
        await expectNothingPastTheEdge(page);
        expect(errors).toEqual([]);
      });
  });
  for (const theme of THEMES) {
    test.describe(`${size.width}px, ${theme}`, () => {
      test("Today: a line opens beside or in place of the list", async ({ page }) => {
        const errors = await openStory(page, "screens-today--lines", size, theme);
        const list = page.getByRole("list", { name: "Today" });
        await expect(list).toBeVisible();
        await expectNothingPastTheEdge(page);
        // The Review line's action: Review.
        await expectTabReaches(page, list.getByRole("button", { name: "Review", exact: true }));
        // Focus shows the button's tooltip, which can cover the next line; moving on hides it.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.locator("[data-tour='today.pursuits'] [data-row]").first().click();
        await expect(page.locator("[data-tour='today.item']")).toBeVisible();
        await expectNothingPastTheEdge(page);
        expect(errors).toEqual([]);
      });

      for (const [id, role, name] of STAGES)
        test(`${id}: the step to do opens, and its main action can be reached with Tab`, async ({ page }) => {
          const errors = await openStory(page, id, size, theme);
          await expectNothingPastTheEdge(page);
          const list = page.getByRole("list", { name: "Getting started" });
          await expect(list).toBeVisible();
          // On a phone the list shows alone, the step to do marked; Enter on it opens it in place of the list.
          const current = list.locator("[data-row][aria-current='true']");
          if (phone && (await current.count())) {
            await expectTabReaches(page, current);
            await page.keyboard.press("Enter");
            await expect(page.getByRole("button", { name: /^Back to / })).toBeVisible();
            await expectNothingPastTheEdge(page);
          }
          const action = page.getByRole(role, { name }).last();
          await expectTabReaches(page, action);
          await expectInViewport(page, action);
          expect(errors).toEqual([]);
        });

      test("Getting started: Setup folds to one row once it's done, and opens again", async ({ page }) => {
        const errors = await openStory(page, "screens-getting-started--pursuit-starting", size, theme);
        const list = page.getByRole("list", { name: "Getting started" });
        const rows = list.locator("[data-row]");
        await expect(rows.first()).toBeVisible();
        const folded = await rows.count();
        // The list's rows take focus one at a time (Tab reaches the list; arrows move between rows): from the step to
        // do, up to Setup, then Enter opens it.
        await expectTabReaches(page, list.locator("[data-row][aria-current='true']"));
        await page.keyboard.press("Home");
        await expect(rows.first()).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(rows).toHaveCount(folded + 11);
        await expectNothingPastTheEdge(page);
        await page.keyboard.press("Enter");
        await expect(rows).toHaveCount(folded);
        expect(errors).toEqual([]);
      });

      test("Getting started: a model chosen from all of OpenRouter's (an alias too) shows as its own row and saves with the key step", async ({ page }) => {
        const errors = await openStory(page, `screens-getting-started--key-and-budget${phone ? "-phone" : ""}`, size, theme);
        await page.getByLabel("OpenRouter key").fill("sk-or-v1-test");
        await page.getByRole("button", { name: "Choose another model" }).click();
        await page.getByPlaceholder("Search models…").fill("haiku");
        const listed = page.getByRole("option", { name: /Claude Haiku Latest.*\$1\.00 in · \$5\.00 out per million tokens · reasoning/ });
        await expect(listed).toBeVisible();
        // Its whole price line shows, reasoning and all, not cut off (the narrowest phone has no room for it).
        const priceLine = listed.getByText("$1.00 in · $5.00 out per million tokens · reasoning");
        if (size.width >= 390) expect(await priceLine.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
        await expectNothingPastTheEdge(page);
        await page.getByRole("option", { name: /Claude Haiku Latest/ }).click();
        const chosen = page.getByRole("radio", { name: /Claude Haiku Latest/ });
        await expect(chosen).toBeChecked();
        await expect(page.getByText("Chosen from all OpenRouter models.")).toBeVisible();
        await expect(page.getByText("$1 / $5 per M")).toBeVisible();
        await expectNothingPastTheEdge(page);
        await page.getByRole("button", { name: "Save and continue" }).last().click();
        await expect(page.getByRole("heading", { name: "Write your first story" })).toBeVisible();
        expect(errors).toEqual([]);
      });

      test("Review, cards: a group opens its first card", async ({ page }) => {
        const errors = await openStory(page, "screens-review--waiting", size, theme);
        await page.locator("[data-tour='review.groups'] [data-row]").first().click();
        const card = page.locator("[data-tour='review.card']");
        await expect(card).toBeVisible();
        await expectNothingPastTheEdge(page);
        // The decision: on a phone in the bottom bar, beside the list on the card.
        await expectTabReaches(page, (phone ? page : card).getByRole("button", { name: /^Approve/ }).first());
        expect(errors).toEqual([]);
      });

      test("Review, list: opening a row shows that item", async ({ page }) => {
        const errors = await openStory(page, "screens-review--waiting", size, theme);
        await page.getByRole("radio", { name: "List" }).click();
        await page.locator("[data-tour='review.groups'] [data-row]").first().click();
        const rows = page.locator("[data-row]:not([data-tour='review.groups'] [data-row])");
        await expectTabReaches(page, rows.first());
        await expectNothingPastTheEdge(page);
        await rows.first().click();
        await expect(page.locator("[data-tour='review.card']")).toBeVisible();
        await expectNothingPastTheEdge(page);
        expect(errors).toEqual([]);
      });

      test("Companies: every rating of the open company can be reached", async ({ page }) => {
        const errors = await openStory(page, "screens-companies--target", size, theme);
        await expectNothingPastTheEdge(page);
        if (phone) {
          // The phone's bottom bar: More, Not for me and Target on it, whole and inside the viewport; Maybe on it too, or
          // (narrower than 390) in More, which holds every rating.
          const more = page.getByRole("button", { name: /^More for / }).last();
          const target = page.getByRole("button", { name: /^Target/ }).last();
          await expectInViewport(page, more);
          await expectInViewport(page, page.getByRole("button", { name: /^Not for me/ }).last());
          await expectInViewport(page, target);
          await expectTabReaches(page, target);
          const maybe = page.getByRole("button", { name: /^Maybe/ }).last();
          if (await maybe.isVisible()) await expectInViewport(page, maybe);
          else {
            await more.click();
            await expect(page.getByRole("menuitemcheckbox", { name: /^Maybe/ })).toBeVisible();
            await page.keyboard.press("Escape");
          }
        } else {
          const ratings = page.getByRole("group", { name: /^Your rating of / });
          await expect(ratings.getByRole("button")).toHaveCount(3);
          for (const button of await ratings.getByRole("button").all()) await expectInViewport(page, button);
          await expectTabReaches(page, ratings.getByRole("button").first());
        }
        expect(errors).toEqual([]);
      });

      test("Resumes: a line opens for editing in place", async ({ page }) => {
        const errors = await openStory(page, "screens-resumes--base", size, theme);
        await expectNothingPastTheEdge(page);
        const line = page.getByRole("button", { name: /^Edit: / }).first();
        await expectTabReaches(page, line);
        await page.keyboard.press("Enter");
        const editor = page.getByRole("textbox", { name: "This line" });
        await expect(editor).toBeVisible();
        await expectInViewport(page, editor);
        await expectNothingPastTheEdge(page);
        expect(errors).toEqual([]);
      });

      // From medium up a line's Built on opens a panel under its chip, which shows only on hover or focus. Moving the
      // pointer off the line into the panel, and Tab inside it, keep the chip there and the panel under it (a hidden
      // chip once left the panel in the top-left corner). On a phone it opens as a sheet.
      if (!phone)
        test("Resumes: a line's Built on stays under its chip while the pointer moves into it", async ({ page }) => {
          const errors = await openStory(page, "screens-resumes--base", size, theme);
          // The chip is hidden at rest, so the line is found by it before it's in the accessibility tree.
          const line = page.locator("li:has(button[aria-label^='Built on'])").first();
          await line.scrollIntoViewIfNeeded();
          await line.hover({ position: { x: 4, y: 4 } });
          const chip = line.getByRole("button", { name: /^Built on \d+: show sources$/ });
          await chip.click();
          const panel = page.getByRole("dialog", { name: /^Built on \d+$/ });
          await expect(panel).toBeVisible();
          const opened = (await panel.boundingBox())!;
          const at = (await chip.boundingBox())!;
          expect(opened.y, "the panel opens under its chip").toBeGreaterThanOrEqual(at.y + at.height);
          await page.mouse.move(opened.x + opened.width / 2, opened.y + opened.height / 2, { steps: 12 });
          await page.keyboard.press("Tab");
          await expect(chip).toBeVisible();
          expect(await panel.boundingBox(), "the panel stays where it opened").toEqual(opened);
          expect(errors).toEqual([]);
        });

      test("Website: every waitlist form can be reached with Tab", async ({ page }) => {
        const errors = await openStory(page, "screens-website--large", size, theme);
        await expectNothingPastTheEdge(page);
        // The hero's and the closing's forms, and the band's form from medium up (on a phone the band's button leads
        // to the hero's form instead).
        const fields = page.getByRole("textbox", { name: "Email" });
        const buttons = page.getByRole("button", { name: "Get notified", exact: true });
        await expect(fields).toHaveCount(phone ? 2 : 3);
        for (let i = 0; i < (await fields.count()); i++) await expectTabReaches(page, fields.nth(i));
        for (let i = 0; i < (await buttons.count()); i++) await expectTabReaches(page, buttons.nth(i));
        expect(errors).toEqual([]);
      });

      test("Demo: Open the demo can be reached with Tab", async ({ page }) => {
        const errors = await openStory(page, "screens-demo--entry", size, theme);
        await expectNothingPastTheEdge(page);
        const open = page.getByRole("button", { name: "Open the demo", exact: true });
        await expectTabReaches(page, open);
        await expectInViewport(page, open);
        expect(errors).toEqual([]);
      });

      for (const [id, cta] of PAGES)
        test(`${id}: its form can be reached with Tab`, async ({ page }) => {
          const errors = await openStory(page, id, size, theme);
          await expectNothingPastTheEdge(page);
          const field = page.getByRole("textbox", { name: "Email" });
          await expect(field).toHaveCount(1);
          await expectTabReaches(page, field, 400);
          await expectTabReaches(page, page.locator("form").getByRole("button", { name: cta, exact: true }), 400);
          expect(errors).toEqual([]);
        });
    });
  }
}
