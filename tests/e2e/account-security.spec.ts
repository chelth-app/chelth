import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { uniqueEmail } from "../support/mailpit";
import { generateTotp } from "../support/totp";
import {
  enrolAuthenticator,
  expectNoPageOverflow,
  qaScreenshot,
  signIn,
  signUpAndConfirm,
  SIGNED_IN_LANDING,
} from "./support";

/*
 * P0-SEC2: personal Security settings and authenticator replacement through
 * the real UI and local Supabase Auth, on desktop and mobile. Replacement
 * requires a fresh code from the current app; the old app's codes stop
 * working once the new one is confirmed. The challenge screen offers help,
 * never a way around the code.
 */
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag22aa"];

test.describe("account security", () => {
  test("Security settings: two-step verification, password, devices, recovery guidance", async ({
    page,
  }) => {
    await signUpAndConfirm(page, "Sam Secure", uniqueEmail("e2e-sec2-settings"));
    await page.goto("/app/security");
    await enrolAuthenticator(page);
    await expect(page.getByRole("status")).toContainText("Your authenticator app is set up");

    const main = page.getByRole("main");
    for (const heading of [
      "Authenticator app",
      "Password",
      "Signed-in devices",
      "If you lose your authenticator",
    ]) {
      await expect(main.getByRole("heading", { name: heading })).toBeVisible();
    }
    await expect(main).toContainText("Two-step verification: On");
    await expect(main.getByRole("link", { name: "Replace authenticator" })).toBeVisible();
    // The only authenticator can be replaced, never removed.
    await expect(main.getByRole("button", { name: "Remove" })).toHaveCount(0);
    await expectNoPageOverflow(page);
    const a11y = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
    expect(a11y.violations).toEqual([]);
    await qaScreenshot(page, "sec2-security-settings");
  });

  test("replace authenticator: wrong new code → correct code → old app stops working", async ({
    page,
  }) => {
    const email = uniqueEmail("e2e-sec2-replace");
    await signUpAndConfirm(page, "Rae Replace", email);
    await page.goto("/app/security");
    const oldSecret = await enrolAuthenticator(page);
    await expect(page.getByRole("status")).toContainText("Your authenticator app is set up");

    await page.getByRole("link", { name: "Replace authenticator" }).click();
    await expect(page).toHaveURL(/\/app\/security\/replace$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Replace authenticator" }),
    ).toBeVisible();
    await expectNoPageOverflow(page);
    await qaScreenshot(page, "sec2-replace-start");

    await page.getByRole("button", { name: "Start replacement" }).click();
    const newSecret = (await page.getByTestId("totp-secret").textContent())?.trim() ?? "";
    expect(newSecret).not.toBe("");
    expect(newSecret).not.toBe(oldSecret);
    await qaScreenshot(page, "sec2-replace-scan");

    // A code from the OLD app does not confirm the new one.
    await page.getByLabel("Code from your new app").fill(generateTotp(oldSecret));
    await page.getByRole("button", { name: "Confirm new authenticator" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("That code is not valid");
    await expect(page).toHaveURL(/\/app\/security\/replace$/);

    await page.getByLabel("Code from your new app").fill(generateTotp(newSecret));
    await page.getByRole("button", { name: "Confirm new authenticator" }).click();
    await expect(page).toHaveURL(/\/app\/security\?notice=authenticator-replaced$/, {
      timeout: 20_000,
    });
    await expect(page.getByRole("status")).toContainText("Your new authenticator app is set up");
    await expect(
      page.getByRole("main").getByRole("listitem").filter({ hasText: "Added " }),
    ).toHaveCount(1);
    await qaScreenshot(page, "sec2-replace-done");

    // Fresh session: old codes fail, new codes verify.
    await page.context().clearCookies();
    await signIn(page, email);
    await expect(page).toHaveURL(SIGNED_IN_LANDING);
    await page.goto("/app/security/verify?next=/app/security");
    await page.getByLabel("Authentication code").fill(generateTotp(oldSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("That code is not valid");
    await page.getByLabel("Authentication code").fill(generateTotp(newSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/app\/security$/, { timeout: 20_000 });
    await expect(page.getByText("Verified with authenticator")).toBeVisible();
  });

  test("replacement from a password-only session requires the current code first", async ({
    page,
  }) => {
    const email = uniqueEmail("e2e-sec2-stepup");
    await signUpAndConfirm(page, "Sid Stepup", email);
    await page.goto("/app/security");
    const secret = await enrolAuthenticator(page);
    await expect(page.getByRole("status")).toContainText("Your authenticator app is set up");

    await page.context().clearCookies();
    await signIn(page, email);
    await expect(page).toHaveURL(SIGNED_IN_LANDING);
    await page.goto("/app/security/replace");
    await expect(page).toHaveURL(/\/app\/security\/verify\?next=%2Fapp%2Fsecurity%2Freplace$/);
    await expect(page.getByRole("button", { name: "Start replacement" })).toHaveCount(0);

    // Password change is also held until the session is verified.
    await page.goto("/app/security");
    await expect(page.getByLabel("New password")).toHaveCount(0);

    await page.goto("/app/security/verify?next=%2Fapp%2Fsecurity%2Freplace");
    await page.getByLabel("Authentication code").fill(generateTotp(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(/\/app\/security\/replace$/, { timeout: 20_000 });

    // Cancel keeps the current authenticator.
    await page.getByRole("button", { name: "Start replacement" }).click();
    await expect(page.getByTestId("totp-secret")).toBeVisible();
    await page.getByRole("button", { name: "Cancel and keep my current authenticator" }).click();
    await expect(page).toHaveURL(/\/app\/security$/);
    await expect(
      page.getByRole("main").getByRole("listitem").filter({ hasText: "Added " }),
    ).toHaveCount(1);
  });

  test("the challenge screen explains recovery and offers no bypass", async ({ page }) => {
    const email = uniqueEmail("e2e-sec2-help");
    await signUpAndConfirm(page, "Hal Help", email);
    await page.goto("/app/security");
    await enrolAuthenticator(page);
    await expect(page.getByRole("status")).toContainText("Your authenticator app is set up");

    await page.context().clearCookies();
    await signIn(page, email);
    await expect(page).toHaveURL(SIGNED_IN_LANDING);
    await page.goto("/app/security/verify?next=/app/security");
    await page.getByText("Can't access your authenticator?").click();
    await expect(
      page.getByText("contact your organization administrator or the CHELTH team"),
    ).toBeVisible();
    // Only one way forward: the authenticator code.
    await expect(page.getByRole("main").getByRole("button")).toHaveText(["Verify"]);
    await expectNoPageOverflow(page);
    const a11y = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
    expect(a11y.violations).toEqual([]);
    await qaScreenshot(page, "sec2-challenge-help");
  });
});
