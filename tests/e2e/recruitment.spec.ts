import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { markApplicantUploadsClean } from "../support/scanner";
import {
  adminWithVerifiedAgency,
  atViewport,
  expectNoPageOverflow,
  openApplicantSection,
  openRecruitmentSection,
  openWorkspaceSection,
  qaScreenshot,
  requireRecruitmentIntake,
  uniqueEmail,
} from "./support";

/*
 * P0-E9-4A.3 — recruitment end to end against the production build:
 * recruiter setup → publish → public application (email code, every step, a
 * real signed upload) → recruiter pipeline → AAL2 document open → hire,
 * which issues the EXISTING worker invitation.
 *
 * Needs the local intake principal in the server env
 * (npm run dev:recruitment-intake). A local run without it skips;
 * certification (CI, RECRUITMENT_E2E_REQUIRED=1) fails instead.
 */
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag22aa"];
const PRIVACY =
  "We use your application details only to assess you for roles with us. We keep unsuccessful applications for one year, then delete them.";
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n",
);

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
  await expectNoPageOverflow(page);
}

test.describe("recruitment", () => {
  // Skips locally without the intake principal; fails in certification (C1).
  requireRecruitmentIntake();
  test.setTimeout(240_000);

  test("an agency publishes an opening, an applicant applies, the recruiter hires", async ({
    page,
    browser,
  }) => {
    const organisationPath = await adminWithVerifiedAgency(page, "Recruiting Agency");

    // ---- Setup ---------------------------------------------------------------
    await openWorkspaceSection(page, "Recruitment");
    await expect(page.getByRole("heading", { level: 1, name: "Recruitment" })).toBeVisible();
    await page.getByRole("button", { name: "Set up recruitment" }).click();
    await expect(page.getByText("Recruitment page not published")).toBeVisible();
    await expectAccessible(page);

    // ---- Page: privacy notice is required to publish --------------------------
    await openRecruitmentSection(page, "Page and sharing");
    await page.getByRole("button", { name: "Publish page" }).click();
    await expect(page.locator("p[role=alert]")).toContainText(/privacy notice/i);
    await page.getByLabel("Headline").fill("Nursing roles across the metro");
    await page.getByLabel("Privacy notice").fill(PRIVACY);
    await page.getByRole("button", { name: "Save page" }).click();
    await expect(page.getByText("Page saved.")).toBeVisible();
    await page.getByRole("button", { name: "Publish page" }).click();
    await expect(page.getByRole("button", { name: "Unpublish page" })).toBeVisible();
    const slug = await page.getByLabel("Page address").inputValue();
    expect(slug).toMatch(/^[a-z0-9-]+$/);
    await expectAccessible(page);
    await qaScreenshot(page, "e94a3-page-and-sharing");

    // ---- Opening ---------------------------------------------------------------
    await openRecruitmentSection(page, "Openings");
    await page.getByRole("link", { name: "New opening" }).click();
    await page.getByLabel("Title").fill("Registered Nurse Nights");
    await expect(page.getByLabel("Link name")).toHaveValue("registered-nurse-nights");
    await page.getByLabel("Full time").check();
    await page.getByLabel("Locations").fill("Riverside, Eastgate");
    await page.getByRole("button", { name: "Create draft opening" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Registered Nurse Nights" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    // P0-REC-UX2: publishing is confirmed explicitly, showing the link.
    await page
      .getByRole("dialog", { name: "Publish this opening?" })
      .getByRole("button", { name: "Publish opening" })
      .click();
    await expect(page.getByText("Accepting applications").first()).toBeVisible();
    await expectAccessible(page);

    // The Openings list follows the width it actually has, not the viewport
    // (P0-E9-4A.3-UX1A): cards beside the sidebar at 1024 px, the table at 1440 px.
    // (The opening's own page has no section row: go to the list directly.)
    await page.goto(`${organisationPath}/recruitment/jobs`);
    const openingsCards = page.getByRole("list", { name: "Openings" });
    const openingsTable = page.getByRole("region", { name: "Openings table" });
    await atViewport(page, { width: 1024, height: 768 }, async () => {
      await expect(openingsCards).toBeVisible();
      await expect(openingsTable).toBeHidden();
      await expect(
        openingsCards.getByRole("link", { name: "Registered Nurse Nights" }),
      ).toBeVisible();
      await expectNoPageOverflow(page);
    });
    await atViewport(page, { width: 1440, height: 900 }, async () => {
      await expect(openingsTable).toBeVisible();
      await expect(openingsCards).toBeHidden();
    });

    // ---- Applicant (separate, signed-out browser) ------------------------------
    const applicantEmail = uniqueEmail("e2e-applicant");
    const context = await browser.newContext();
    const applicant = await context.newPage();
    await applicant.goto(`/apply/${slug}/registered-nurse-nights`);
    await expect(
      applicant.getByRole("heading", { level: 1, name: "Registered Nurse Nights" }),
    ).toBeVisible();
    await expect(applicant.getByText("Powered by")).toBeVisible();
    await expectAccessible(applicant);

    await applicant.getByLabel("First name").fill("Riley");
    await applicant.getByLabel("Last name").fill("Chen");
    await applicant.getByLabel("Email").fill(applicantEmail);
    // The form must be open for a few seconds (bot friction): a person types.
    await applicant.waitForTimeout(3_000);
    await applicant.getByRole("button", { name: "Continue" }).click();
    await expect(applicant.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // Email delivery is disabled locally: the development build shows the code.
    const code =
      (await applicant.getByTestId("dev-verification-code").locator("strong").textContent()) ?? "";
    expect(code).toMatch(/^\d{6}$/);
    await applicant.getByLabel("Verification code").fill("000000");
    await applicant.getByRole("button", { name: "Verify email" }).click();
    await expect(applicant.locator("p[role=alert]")).toBeVisible();
    await applicant.getByLabel("Verification code").fill(code);
    await applicant.getByRole("button", { name: "Verify email" }).click();

    await expect(applicant.getByRole("heading", { level: 2, name: "About you" })).toBeVisible();
    await expect(applicant.getByLabel("First name")).toHaveValue("Riley");
    await applicant.getByLabel("Phone number").fill("+1 555 0100");
    await applicant.getByLabel("City or town").fill("Riverside");
    await applicant.getByRole("button", { name: "Save and continue" }).click();

    await expect(applicant.getByRole("heading", { level: 2, name: "Experience" })).toBeVisible();
    await applicant.getByLabel("Professional role").selectOption({ index: 1 });
    await applicant.getByLabel("Years of experience").fill("6");
    // Draft protection: leaving a step with unsaved edits asks first, and
    // staying keeps what was typed.
    await applicant.getByRole("button", { name: "← Back to About you" }).click();
    await expect(applicant.getByRole("alert").filter({ hasText: "not saved yet" })).toBeVisible();
    await applicant.getByRole("button", { name: "Stay on this step" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Experience" })).toBeVisible();
    await expect(applicant.getByLabel("Years of experience")).toHaveValue("6");
    await applicant.getByRole("button", { name: "Save and continue" }).click();

    await expect(applicant.getByRole("heading", { level: 2, name: "Background" })).toBeVisible();
    await applicant.getByRole("button", { name: "Save and continue" }).click();

    await expect(applicant.getByRole("heading", { level: 2, name: "Availability" })).toBeVisible();
    await applicant.getByLabel("Earliest start date").fill("2031-02-01");
    // Required when availability is required: refused until chosen.
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(applicant.getByText("Choose at least one type of work.")).toBeVisible();
    await applicant.getByLabel("Full time").check();
    await applicant.getByRole("button", { name: "Save and continue" }).click();

    await expect(applicant.getByRole("heading", { level: 2, name: "Documents" })).toBeVisible();
    await applicant.getByLabel(/^Upload r/).setInputFiles({
      name: "riley-chen-resume.pdf",
      mimeType: "application/pdf",
      buffer: PDF,
    });
    await expect(applicant.getByText("riley-chen-resume.pdf")).toBeVisible({ timeout: 20_000 });
    await expectAccessible(applicant);
    await applicant.getByRole("button", { name: "Continue" }).click();

    await expect(
      applicant.getByRole("heading", { level: 2, name: "Review and submit" }),
    ).toBeVisible();
    await expect(applicant.getByText("Riverside, US")).toBeVisible();
    const submit = applicant.getByRole("button", { name: "Submit application" });
    await expect(submit).toBeDisabled();
    await applicant.getByRole("checkbox").check();
    await submit.click();
    await expect(applicant.getByRole("heading", { name: "Application submitted" })).toBeVisible();
    const reference =
      (await applicant
        .locator("strong")
        .filter({ hasText: /^[A-Z0-9-]{6,}$/ })
        .first()
        .textContent()) ?? "";
    expect(reference.length).toBeGreaterThan(5);
    await expectAccessible(applicant);
    // Nothing applicant-entered is kept in the browser's storage.
    const stored = await applicant.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    expect(stored).not.toContain(applicantEmail);
    expect(stored).not.toContain("Riverside");
    await context.close();

    // ---- Recruiter pipeline ----------------------------------------------------
    await page.goto(`${organisationPath}/recruitment/applications`);
    // Desktop shows a table row; phones and tablets show one card per applicant.
    const row = page
      .getByRole("row")
      .or(page.getByRole("list", { name: "Applications" }).getByRole("listitem"))
      .filter({ hasText: "Riley Chen" });
    await expect(row).toContainText("New");
    await expect(row).toContainText("Registered Nurse Nights");
    await expectAccessible(page);
    // Applications follow the list's own width too (P0-E9-4A.3-UX1A): at
    // 1024 px each applicant is a card with name, reference, role, opening,
    // date, recruiter and status; at 1440 px the table.
    const applicationCards = page.getByRole("list", { name: "Applications" });
    const applicationsTable = page.getByRole("region", { name: "Applications table" });
    await atViewport(page, { width: 1024, height: 768 }, async () => {
      await expect(applicationsTable).toBeHidden();
      const card = applicationCards.getByRole("listitem").filter({ hasText: "Riley Chen" });
      await expect(card.getByText(reference)).toBeVisible();
      await expect(card.getByText("Registered Nurse Nights")).toBeVisible();
      await expect(card.getByText(/^Submitted /)).toBeVisible();
      await expect(card.getByText("No recruiter")).toBeVisible();
      // The status chip moves to its own column at this width (one copy is hidden).
      await expect(card.getByText("New", { exact: true }).filter({ visible: true })).toHaveCount(1);
      await expectNoPageOverflow(page);
    });
    await atViewport(page, { width: 1440, height: 900 }, async () => {
      await expect(applicationsTable).toBeVisible();
      await expect(applicationCards).toBeHidden();
    });
    await page.getByLabel("Search").fill("nobody-matches");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByText("No applications match these filters.")).toBeVisible();
    await page.getByRole("link", { name: "Clear filters" }).click();
    await page.getByRole("link", { name: "Riley Chen" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Riley Chen" })).toBeVisible();
    await expect(page.getByText(reference)).toBeVisible();
    await expectAccessible(page);

    // Shortlist, then add an internal note.
    await page.getByLabel("Move to").selectOption("shortlisted");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Shortlisted", { exact: true }).first()).toBeVisible();
    // The stage sets the primary action (P0-E9-4A.3-UX1A): it opens the
    // Interviews section. Final hiring stays available, in its own panel.
    await page.getByRole("link", { name: "Schedule interview" }).click();
    await expect(page.getByRole("tab", { name: /^Interviews/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("tab", { name: /^Interviews/ })).toBeFocused();
    await expect(
      page.getByRole("region", { name: /^Final hiring decision/ }).getByRole("button", {
        name: "Hire and send invitation",
      }),
    ).toBeVisible();
    await openApplicantSection(page, /Notes/);
    await page.getByLabel("Add a note").fill("Strong night-shift experience.");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByText("Strong night-shift experience.")).toBeVisible();

    // The file opens only once the scanner has cleared it.
    await openApplicantSection(page, /Documents/);
    await expect(page.getByText("Checking file")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Open riley-chen/ })).toHaveCount(0);
    expect(await markApplicantUploadsClean(applicantEmail)).toBe(1);
    await page.reload();
    await openApplicantSection(page, /Documents/);
    // The audited gate mints a 60-second signed URL; the browser fetches the file from it.
    const applicationPath = new URL(page.url()).pathname;
    const [signedResponse] = await Promise.all([
      page.waitForResponse(/\/storage\/v1\/object\/sign\/recruitment-documents\//),
      page.getByRole("button", { name: "Open riley-chen-resume.pdf" }).click(),
    ]);
    expect(signedResponse.status()).toBe(200);
    // Headless Chromium handles the PDF as a download; continue from a fresh page.
    await page.goto(applicationPath);

    // Hire: the existing worker invitation, never a duplicate account.
    await page.getByRole("button", { name: "Hire and send invitation" }).click();
    await expect(page.getByText("Email delivery is not configured yet")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Hired", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Worker invitation pending/)).toBeVisible();
    await openApplicantSection(page, "Activity");
    await expect(page.getByText("Hired: worker invitation sent")).toBeVisible();
    // Selecting the right-most tab scrolls only the tab row: the panel's
    // text starts inside the Applicant panel, never clipped at its left
    // edge (P0-E9-4A.3-R2).
    const applicantPanel = await page
      .getByRole("region", { name: "Applicant", exact: true })
      .boundingBox();
    const activityEntry = await page.getByText("Hired: worker invitation sent").boundingBox();
    if (!applicantPanel || !activityEntry) throw new Error("Applicant layout boxes missing");
    expect(activityEntry.x).toBeGreaterThanOrEqual(applicantPanel.x);
    await expectAccessible(page);
    await qaScreenshot(page, "e94a3-applicant-record");

    // Overview reflects the pipeline.
    await page.goto(`${organisationPath}/recruitment`);
    await expect(page.getByRole("link", { name: /Hired/ }).first()).toContainText("1");
    await expectAccessible(page);
  });

  test("an unpublished or unknown page reveals nothing", async ({ page }) => {
    await page.goto("/apply/no-such-agency-page");
    await expect(
      page.getByRole("heading", { name: "This application page is not available" }),
    ).toBeVisible();
    await expectAccessible(page);
  });
});
