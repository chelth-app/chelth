import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import {
  adminWithVerifiedAgency,
  expectNoPageOverflow,
  openWorkspaceSection,
  qaScreenshot,
  requireRecruitmentIntake,
} from "./support";

/*
 * P0-REC-UX2 — recruitment publishing readiness, end to end against the
 * production build, in the desktop and the mobile project:
 * checklist → opening refused before the page is published (details kept,
 * unsaved edits flagged) → setup and return → confirmed publication →
 * public application → unpublish warning with the affected count (and a
 * stale count refused) → paused availability → republish restores it, a
 * closed opening stays closed.
 */
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag22aa"];
const AFTER_ACTION = { timeout: 20_000 };
const PRIVACY =
  "We use your application details only to assess you for roles with us. We keep unsuccessful applications for one year, then delete them.";
const NOT_AVAILABLE = "This application page is not available";

async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations).toEqual([]);
  await expectNoPageOverflow(page);
}

// An opening's own page has no section row: go to recruitment pages directly.
async function createDraftOpening(page: Page, recruitment: string, title: string) {
  await page.goto(`${recruitment}/jobs/new`);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Per diem").check();
  await page.getByLabel("Locations").fill("Riverside");
  await page.getByRole("button", { name: "Create draft opening" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible(AFTER_ACTION);
  return page.url();
}

async function confirmPublish(page: Page) {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish this opening?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Publish opening" }).click();
  await expect(dialog).toBeHidden(AFTER_ACTION);
  await expect(page.getByText("Accepting applications", { exact: true }).first()).toBeVisible(
    AFTER_ACTION,
  );
}

test.describe("recruitment publishing readiness", () => {
  requireRecruitmentIntake();
  test.setTimeout(300_000);

  test("openings cannot be shared before the application page is live", async ({
    page,
    browser,
  }) => {
    const recruitment = `${await adminWithVerifiedAgency(page, "Readiness Nursing Agency")}/recruitment`;
    await openWorkspaceSection(page, "Recruitment");
    await page.getByRole("button", { name: "Set up recruitment" }).click();

    // ---- C. First-time checklist from persisted state ---------------------------
    const checklist = page.getByRole("list", { name: "Recruitment setup" });
    await expect(checklist).toBeVisible(AFTER_ACTION);
    await expect(checklist.getByRole("listitem")).toHaveCount(4);
    await expect(checklist.getByRole("listitem").first()).toContainText("(done)");
    await expect(checklist.getByRole("link", { name: "Publish application page" })).toBeVisible();
    await expect(checklist.getByRole("link", { name: "Publish an opening" })).toBeVisible();
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-checklist");

    // ---- B. Publishing before the page: readiness dialog, draft kept ------------
    const nurseUrl = await createDraftOpening(page, recruitment, "Registered Nurse Days");
    await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();
    // An unsaved edit is flagged rather than silently lost.
    await page.getByLabel("Locations").fill("Riverside, Eastgate");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const blocked = page.getByRole("dialog", { name: "Finish setup before publishing" });
    await expect(blocked).toBeVisible();
    await expect(blocked).toContainText("needs an applicant privacy notice");
    await expect(blocked).toContainText("not saved");
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-publish-blocked");
    await blocked.getByRole("button", { name: "Keep as draft" }).click();
    await expect(blocked).toBeHidden();
    await expect(page.getByLabel("Locations")).toHaveValue("Riverside, Eastgate");
    // Wait for the save (a Server Action POST that redirects to this page),
    // then reload: the entered details are persisted, the opening a draft.
    await Promise.all([
      page.waitForResponse(
        (response) => response.request().method() === "POST" && response.url() === nurseUrl,
        AFTER_ACTION,
      ),
      page.getByRole("button", { name: "Save opening" }).click(),
    ]);
    await page.reload();
    await expect(page.getByLabel("Locations")).toHaveValue("Riverside, Eastgate");
    await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();

    // The setup link carries the way back to this opening.
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(blocked).toBeVisible();
    await expect(blocked).not.toContainText("not saved");
    await blocked.getByRole("link", { name: "Go to application page setup" }).click();
    await expect(page).toHaveURL(/\/recruitment\/sharing\?opening=/, AFTER_ACTION);
    const back = page.getByRole("region", { name: "Return to opening" });
    await expect(back).toContainText("Publish this page first");
    // D. An unavailable link offers nothing to share.
    await expect(page.getByText("Link not accepting applications")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Download QR code/ })).toHaveCount(0);
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-setup-with-return");

    // ---- Setup, then return and publish with confirmation -----------------------
    await page.getByLabel("Privacy notice").fill(PRIVACY);
    await page.getByRole("button", { name: "Save page" }).click();
    await expect(page.getByText("Page saved.")).toBeVisible(AFTER_ACTION);
    await page.getByRole("button", { name: "Publish page" }).click();
    await expect(page.getByRole("button", { name: "Unpublish page" })).toBeVisible(AFTER_ACTION);
    const slug = await page.getByLabel("Page address").inputValue();
    await expect(back).toContainText("Your application page is published");
    await back.getByRole("link", { name: /Return to “Registered Nurse Days”/ }).click();
    await expect(page).toHaveURL(nurseUrl, AFTER_ACTION);
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Publish this opening?" });
    await expect(confirm).toContainText(`/apply/${slug}/registered-nurse-days`);
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-publish-confirm");
    await confirm.getByRole("button", { name: "Publish opening" }).click();
    await expect(page.getByText("Accepting applications", { exact: true }).first()).toBeVisible(
      AFTER_ACTION,
    );
    const link = page.getByRole("region", { name: "Application link" });
    await expect(link.getByRole("button", { name: "Copy link" })).toBeVisible();
    await qaScreenshot(page, "rec-ux2-accepting");

    const applicantContext = await browser.newContext();
    const applicant = await applicantContext.newPage();
    await applicant.goto(`/apply/${slug}/registered-nurse-days`);
    await expect(
      applicant.getByRole("heading", { level: 1, name: "Registered Nurse Days" }),
    ).toBeVisible();

    // A second opening, published then closed.
    await createDraftOpening(page, recruitment, "Nursing Assistant Nights");
    await confirmPublish(page);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByText("Closed", { exact: true }).first()).toBeVisible(AFTER_ACTION);

    // Setup complete: the checklist is gone.
    await page.goto(recruitment);
    await expect(page.getByRole("list", { name: "Recruitment setup" })).toHaveCount(0);

    // ---- E. Unpublishing: affected count, stale count refused -------------------
    await page.goto(`${recruitment}/sharing`);
    await page.getByRole("button", { name: "Unpublish page" }).click();
    const unpublish = page.getByRole("dialog", { name: "Unpublish your application page?" });
    await expect(unpublish).toContainText(
      "1 opening that is accepting applications will be paused",
    );
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-unpublish-warning");

    // Meanwhile, in another tab, the closed opening is reopened.
    const otherTab = await page.context().newPage();
    await otherTab.goto(`${recruitment}/jobs`);
    await otherTab.getByRole("link", { name: "Nursing Assistant Nights" }).first().click();
    await otherTab.getByRole("button", { name: "Reopen" }).click();
    await otherTab
      .getByRole("dialog", { name: "Publish this opening?" })
      .getByRole("button", { name: "Publish opening" })
      .click();
    await expect(otherTab.getByText("Accepting applications", { exact: true }).first()).toBeVisible(
      AFTER_ACTION,
    );
    await otherTab.close();

    await unpublish.getByRole("button", { name: "Unpublish and pause 1 opening" }).click();
    await expect(unpublish.getByRole("alert")).toContainText("pauses 2 openings", AFTER_ACTION);
    await expect(
      unpublish.getByRole("button", { name: "Unpublish and pause 2 openings" }),
    ).toBeVisible(AFTER_ACTION);
    await unpublish.getByRole("button", { name: "Unpublish and pause 2 openings" }).click();
    await expect(page.getByRole("button", { name: "Publish page" })).toBeVisible(AFTER_ACTION);

    // Paused: flagged everywhere, nothing to share, public link unavailable.
    await page.goto(nurseUrl);
    await expect(page.getByText("Applications paused", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Link not accepting applications")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await expectAccessible(page);
    await qaScreenshot(page, "rec-ux2-paused");
    await applicant.reload();
    await expect(applicant.getByText(NOT_AVAILABLE)).toBeVisible();
    await page.goto(recruitment);
    await expect(page.getByRole("region", { name: "Needs attention" })).toContainText(
      "2 published openings are paused",
    );
    await page.goto(`${recruitment}/jobs`);
    await expect(
      page.getByText("2 published openings are not accepting applications"),
    ).toBeVisible();
    await qaScreenshot(page, "rec-ux2-openings-paused");

    // ---- Republish: eligible openings accept again; a closed one stays closed ---
    await page.getByRole("link", { name: "Nursing Assistant Nights" }).first().click();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByText("Closed", { exact: true }).first()).toBeVisible(AFTER_ACTION);
    await page.goto(`${recruitment}/sharing`);
    await page.getByRole("button", { name: "Publish page" }).click();
    await expect(page.getByRole("button", { name: "Unpublish page" })).toBeVisible(AFTER_ACTION);
    await applicant.reload();
    await expect(
      applicant.getByRole("heading", { level: 1, name: "Registered Nurse Days" }),
    ).toBeVisible();
    await applicant.goto(`/apply/${slug}/nursing-assistant-nights`);
    await expect(applicant.getByText(NOT_AVAILABLE)).toBeVisible();
    await page.goto(nurseUrl);
    await expect(page.getByText("Accepting applications", { exact: true }).first()).toBeVisible();
    await applicantContext.close();
  });
});
