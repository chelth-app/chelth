import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";

import {
  adminWithVerifiedAgency,
  atViewport,
  expectNoPageOverflow,
  openWorkspaceSection,
  requireRecruitmentIntake,
} from "./support";

/*
 * P0-E9-4A.3-UX1A — focused usability regression for the recruitment
 * workspace and public page: phone "More" navigation (keyboard, Escape,
 * current section), the phone-only collapsible Page and sharing sections
 * (values kept, errors revealed, desktop unchanged) and the agency's name on
 * the public careers page with and without a logo.
 *
 * Every check sets its own viewport, so the test means the same thing in
 * the desktop and the mobile project. A recruitment spec: certification
 * requires it to run (never skip) in both projects.
 */
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag22aa"];
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const AGENCY = "Harbourside Community Nursing and Home Care Services";
const PRIVACY =
  "We use your application details only to assess you for roles with us. We keep unsuccessful applications for one year, then delete them.";

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
  await expectNoPageOverflow(page);
}

test.describe("recruitment usability", () => {
  requireRecruitmentIntake();
  test.setTimeout(180_000);

  test("phone navigation, collapsible page settings and the agency's public identity", async ({
    page,
    browser,
  }) => {
    const organisationPath = await adminWithVerifiedAgency(page, AGENCY);
    await openWorkspaceSection(page, "Recruitment");
    await page.getByRole("button", { name: "Set up recruitment" }).click();
    await expect(page.getByText("Recruitment page not published")).toBeVisible();

    // ---- Phone "More" navigation ------------------------------------------------
    await atViewport(page, PHONE, async () => {
      const nav = page.getByRole("navigation", { name: "Recruitment" });
      await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(nav.getByRole("link", { name: "Applications" })).toBeVisible();
      const more = nav.getByRole("button", { name: "More" });
      await expect(more).toHaveAttribute("aria-expanded", "false");

      // Keyboard: Enter opens the sheet, Escape closes it and returns focus.
      await more.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "More in Recruitment" });
      await expect(sheet).toBeVisible();
      for (const name of ["Openings", "Application form", "Page and sharing", "Settings"]) {
        await expect(sheet.getByRole("link", { name })).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(more).toBeFocused();

      // Choosing a destination navigates, closes the sheet and shows the
      // current secondary section on the trigger.
      await more.click();
      await sheet.getByRole("link", { name: "Page and sharing" }).click();
      await expect(page).toHaveURL(new RegExp(`${organisationPath}/recruitment/sharing$`));
      await expect(page.getByRole("dialog", { name: "More in Recruitment" })).toBeHidden();
      await expect(
        nav.getByRole("button", { name: /^Page and sharing, current page/ }),
      ).toBeVisible();

      // ---- Collapsible sections: open while nothing is saved yet -------------
      const content = page.getByRole("button", { name: "Headline, address and contact" });
      const privacy = page.getByRole("button", { name: "Privacy notice", exact: true });
      await expect(content).toHaveAttribute("aria-expanded", "true");
      await expect(privacy).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("button", { name: "Hide Branding" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await page.getByLabel("Headline").fill("Community nursing roles near you");
      await page.getByLabel("Privacy notice").fill(PRIVACY);
      await page.getByRole("button", { name: "Save page" }).click();
      await expect(page.getByText("Page saved.")).toBeVisible();

      // Saved sections start collapsed, with a one-line summary; the link,
      // QR code and publication control stay first and visible.
      await page.reload();
      await expect(content).toHaveAttribute("aria-expanded", "false");
      await expect(privacy).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByLabel("Headline")).toBeHidden();
      await expect(
        page
          .getByRole("region", { name: "Page details", exact: true })
          .getByText("Community nursing roles near you"),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Publish page" })).toBeVisible();
      await expectAccessible(page);

      // Collapsing keeps unsaved values: they are hidden, never unmounted.
      await content.click();
      await expect(content).toHaveAttribute("aria-expanded", "true");
      await page.getByLabel("Contact phone").fill("+1 555 0199");
      await content.click();
      await expect(page.getByLabel("Contact phone")).toBeHidden();
      await content.click();
      await expect(page.getByLabel("Contact phone")).toHaveValue("+1 555 0199");

      // A validation error inside a collapsed section opens it.
      await page.getByLabel(/^Accent colou?r$/).fill("#zzzzzz");
      await content.click();
      await expect(content).toHaveAttribute("aria-expanded", "false");
      await page.getByRole("button", { name: "Save page" }).click();
      await expect(content).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByLabel(/^Accent colou?r$/)).toBeVisible();
      await expect(page.getByLabel(/^Accent colou?r$/)).toHaveAttribute("aria-invalid", "true");
      await expect(page.getByText(/^Use a hex colou?r such as #0f4c5c\.$/)).toBeVisible();
      // A refused save keeps every unsaved value (nothing is reset).
      await expect(page.getByLabel("Contact phone")).toHaveValue("+1 555 0199");
      await expect(page.getByLabel(/^Accent colou?r$/)).toHaveValue("#zzzzzz");

      // Branding collapses with its own control; the logo form stays mounted.
      await page.getByRole("button", { name: "Hide Branding" }).click();
      await expect(page.getByRole("button", { name: "Show Branding" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(page.getByText("No logo yet. Your agency name is shown instead.")).toBeVisible();
    });

    // ---- Desktop: no disclosure controls, every section shown ---------------------
    await atViewport(page, DESKTOP, async () => {
      await page.reload();
      await expect(
        page.getByRole("button", { name: "Headline, address and contact" }),
      ).toBeHidden();
      await expect(page.getByRole("button", { name: /^(Show|Hide) Branding$/ })).toBeHidden();
      await expect(page.getByLabel("Headline")).toBeVisible();
      await expect(page.getByLabel("Privacy notice")).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Branding", exact: true }).getByRole("button", {
          name: "Upload logo",
        }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Publish page" }).click();
      await expect(page.getByRole("button", { name: "Unpublish page" })).toBeVisible();
    });
    const slug = await page.getByLabel("Page address").inputValue();

    // ---- Public page: the agency is named near the top -----------------------------
    const publicContext = await browser.newContext();
    const visitor = await publicContext.newPage();
    const careers = visitor.getByRole("heading", { level: 1 });
    await atViewport(visitor, { width: 320, height: 700 }, async () => {
      // No logo: the header prints the name beside a monogram.
      await visitor.goto(`/apply/${slug}`);
      await expect(careers).toHaveText("Community nursing roles near you");
      await expect(visitor.getByRole("banner").getByText(AGENCY)).toBeVisible();
      await expect(visitor.getByText("Careers", { exact: true })).toBeVisible();
      await expectAccessible(visitor);
    });

    // Upload a symbol-only (square) logo.
    await atViewport(page, DESKTOP, async () => {
      const branding = page.getByRole("region", { name: "Branding", exact: true });
      const symbol = await sharp({
        create: { width: 240, height: 240, channels: 4, background: "#1e4e79" },
      })
        .png()
        .toBuffer();
      await branding
        .getByLabel("Logo image file")
        .setInputFiles({ name: "symbol.png", mimeType: "image/png", buffer: symbol });
      await branding.getByRole("button", { name: "Upload logo" }).click();
      await expect(branding.getByRole("status")).toContainText("Logo uploaded.");
    });

    for (const size of [{ width: 320, height: 700 }, PHONE, DESKTOP]) {
      await atViewport(visitor, size, async () => {
        await visitor.goto(`/apply/${slug}`);
        // The logo carries no name of its own, so the eyebrow names the
        // agency visibly; the header does not print it a second time.
        await expect(visitor.getByRole("banner").locator("img")).toBeVisible();
        await expect(visitor.getByText(`Careers at ${AGENCY}`)).toBeVisible();
        // Kept for assistive technology only (sr-only: a 1 px box).
        const printed = await visitor
          .getByRole("banner")
          .getByText(AGENCY, { exact: true })
          .evaluate((node) => node.getBoundingClientRect().width);
        expect(printed).toBeLessThanOrEqual(1);
        await expectNoPageOverflow(visitor);
      });
    }
    await expectAccessible(visitor);
    await publicContext.close();
  });
});
