import { expect, test } from "@playwright/test";

import { adminWithVerifiedAgency, openWorkspaceSection, uniqueEmail } from "./support";

/*
 * P0-E9-4A.3-SEC1: invitation links come from the TRUSTED APP_BASE_URL (the
 * test server is configured with its own origin in playwright.config.ts),
 * never from request headers.
 *
 * A browser cannot forge Origin or Host, so this real-stack check covers the
 * forwarded headers a proxy might pass through:
 * 1. X-Forwarded-Host for a hostile host: Next's existing Server Action check
 *    (forwarded host against Origin) aborts the request. That protection is
 *    preserved: nothing is issued and no link is shown.
 * 2. X-Forwarded-Proto (and a matching X-Forwarded-Host): the action runs and
 *    the link keeps the configured scheme and host.
 * Hostile Origin and Host values together are covered by
 * tests/unit/lib/invitation-links-actions.test.ts.
 */

const HOSTILE = "evil.example";

test.describe("invitation links (SEC1)", () => {
  test.setTimeout(150_000);

  test("worker invitation links ignore forged forwarded headers", async ({ page, baseURL }) => {
    const app = new URL(baseURL ?? "");
    await adminWithVerifiedAgency(page, "SEC1 Link Agency", uniqueEmail("e2e-sec1-admin"));
    await openWorkspaceSection(page, "Workforce");
    await page.getByRole("link", { name: "Add Professional" }).click();
    await expect(page.getByRole("heading", { name: "Invite a healthcare worker" })).toBeVisible();

    let forged: Record<string, string> = {};
    let forgedPosts = 0;
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      forgedPosts += 1;
      await route.continue({ headers: { ...request.headers(), ...forged } });
    });

    // 1. A hostile forwarded host: the existing framework check refuses the action.
    forged = { "x-forwarded-host": HOSTILE, "x-forwarded-proto": "https" };
    const refusedEmail = uniqueEmail("e2e-sec1-refused");
    await page.getByLabel("Worker email address").fill(refusedEmail);
    await page.getByRole("button", { name: "Invite worker" }).click();
    await expect(
      page.getByText("Something went wrong on our side. Please try again."),
    ).toBeVisible();
    expect(forgedPosts).toBeGreaterThan(0);
    await expect(page.getByTestId("invite-link")).toHaveCount(0);

    // 2. A forged scheme (with the real host, so the action is accepted).
    forged = { "x-forwarded-host": app.host, "x-forwarded-proto": "https" };
    forgedPosts = 0;
    await page.reload();
    await page.getByLabel("Worker email address").fill(uniqueEmail("e2e-sec1-worker"));
    await page.getByRole("button", { name: "Invite worker" }).click();
    // Email delivery is disabled in tests: the link is shown once instead.
    await expect(page.getByText("Email delivery is not configured yet")).toBeVisible();
    expect(forgedPosts).toBeGreaterThan(0);
    const link = new URL(await page.getByTestId("invite-link").inputValue());
    expect(link.origin).toBe(app.origin);
    expect(link.protocol).toBe(app.protocol);
    expect(link.pathname).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(link.search).toBe("");
    expect(link.hash).toBe("");
    await page.unroute("**/*");

    // The refused request issued nothing.
    await page.reload();
    await expect(page.getByText(refusedEmail)).toHaveCount(0);
  });
});
