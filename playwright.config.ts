import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 3100);
const baseURL = `http://localhost:${PORT}`;

/**
 * E2E runs against a production build (`next build` must have run) so the
 * real CSP and security headers are exercised. Set PLAYWRIGHT_USE_DEV=1 to
 * run against the dev server instead.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  // Every flow signs up real users through local Auth + Mailpit; more parallel
  // workers than this overloads the local stack and causes timing flakes.
  workers: process.env.CI ? undefined : 4,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // CI also writes a JSON report: scripts/check-e2e-certification.mjs reads it
  // and fails the job on any recruitment skip or test that did not run.
  reporter: process.env.CI
    ? [
        ["github"],
        ["html", { open: "never" }],
        ["json", { outputFile: "test-results/e2e-certification.json" }],
      ]
    : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: process.env.PLAYWRIGHT_USE_DEV
      ? `npx next dev --port ${PORT}`
      : `npx next start --port ${PORT}`,
    url: `${baseURL}/api/health`,
    // SEC1: invitation and public recruitment links use the TRUSTED
    // APP_BASE_URL, never request headers. The test server is configured
    // explicitly with its own loopback origin (http is accepted only for a
    // loopback origin when NEXT_PUBLIC_APP_ENV is development or test).
    env: { APP_BASE_URL: baseURL },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
