import { defineConfig, devices } from "@playwright/test";

/**
 * Runs against the e2e stack (`npm run stack:up && npm run stack:seed`).
 *
 * The tests change data (they cancel orders), so they run in order, in one worker,
 * against a freshly seeded stack. `npm run all` does the whole cycle.
 *
 * Browser: Playwright's own Chromium by default (`npx playwright install chromium`).
 * Set PW_CHANNEL=chrome to use an installed Google Chrome instead.
 */
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://localhost:8443",
    // Caddy serves `localhost` with its own locally-issued certificate.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "api", testMatch: /api\.spec\.ts/ },
    {
      name: "browser",
      testMatch: /chat\.spec\.ts/,
      dependencies: ["api"],
      use: { ...devices["Desktop Chrome"], channel: process.env.PW_CHANNEL || undefined },
    },
  ],
});
