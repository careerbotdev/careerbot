import { defineConfig } from "@playwright/test";

// Checks of the Cloudflare build itself (`pnpm cf:build`), served as it runs on Cloudflare by the Worker under
// Wrangler (`opennextjs-cloudflare preview`, which first fills the Worker's cache of built pages). `pnpm check:worker`
// runs them; the deploy runs them on the build it's about to ship.
const PORT = 8799;

export default defineConfig({
  testDir: ".",
  outputDir: "test-results",
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  timeout: 90_000,
  use: { baseURL: `http://127.0.0.1:${PORT}`, browserName: "chromium", viewport: { width: 1440, height: 900 } },
  webServer: {
    command: `pnpm exec opennextjs-cloudflare preview -- --ip 127.0.0.1 --port ${PORT}`,
    cwd: "../..",
    url: `http://127.0.0.1:${PORT}/docs`,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
  },
});
