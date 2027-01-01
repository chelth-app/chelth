import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import sharp from "sharp";

import { markApplicantUploadsClean, markUploadsClean } from "../support/scanner";
import { generateTotp } from "../support/totp";
import { createStaffingWorld, ensureStepUp, isoDay, type StaffingWorld } from "./staffing-fixture";
import {
  atViewport,
  expectControlsClearOfBottomNav,
  expectNoPageOverflow,
  openApplicantSection,
  openRecruitmentSection,
  openWorkspaceSection,
  qaScreenshot,
  requireRecruitmentIntake,
  signIn,
  signUpAndConfirmInvitee,
  uniqueEmail,
} from "./support";

/*
 * P0-E9-4A.3-R1 — the recruitment golden path, end to end against the
 * production build with fictional local data:
 *   agency branding (logo) → form safeguards → opening → public page →
 *   email verification → application with a declared credential and a
 *   certificate → scan → review → interview → conditional offer → hire by an
 *   authorised admin (AAL2) → invitation acceptance → onboarding review
 *   (name choice, credential draft, document reuse) → evidence scan → submit
 *   → agency verification → active → eligible shift assignment.
 * And, separately, a rejected application on legal hold (retention preview,
 * then deletion) and a withdrawn one. The hired application is never
 * withdrawn or deleted.
 *
 * Needs the local intake principal in the server env. A local run without it
 * skips; certification (CI, RECRUITMENT_E2E_REQUIRED=1) fails instead, and
 * scripts/check-e2e-certification.mjs rejects any skipped recruitment test.
 */
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag22aa"];
const AFTER_ACTION = { timeout: 20_000 };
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

async function signedIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email);
  await expect(page).not.toHaveURL(/sign-in/);
  return page;
}

/** Steps up through the in-page notice ("Verify now") when it is shown. */
async function stepUpIfAsked(page: Page, world: StaffingWorld) {
  const verify = page.getByRole("link", { name: "Verify now" }).first();
  if (await verify.isVisible()) {
    await verify.click();
    await page.getByLabel("Authentication code").fill(generateTotp(world.admin.totpSecret ?? ""));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("link", { name: "Verify now" })).toHaveCount(0, AFTER_ACTION);
  }
}

/** Starts and verifies a public application; leaves the applicant on "About you". */
async function startApplication(applicant: Page, path: string, first: string, email: string) {
  await applicant.goto(path);
  await applicant.getByLabel("First name").fill(first);
  await applicant.getByLabel("Last name").fill("Diaz");
  await applicant.getByLabel("Email").fill(email);
  await applicant.waitForTimeout(3_000); // bot friction: a person types
  await applicant.getByRole("button", { name: "Continue" }).click();
  await expect(applicant.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const code =
    (await applicant.getByTestId("dev-verification-code").locator("strong").textContent()) ?? "";
  await applicant.getByLabel("Verification code").fill(code);
  await applicant.getByRole("button", { name: "Verify email" }).click();
  await expect(applicant.getByRole("heading", { level: 2, name: "About you" })).toBeVisible();
}

test.describe.serial("recruitment golden path (P0-E9-4A.3-R1)", () => {
  // Skips locally without the intake principal; fails in certification (C1).
  requireRecruitmentIntake();
  test.setTimeout(420_000);

  let world: StaffingWorld;
  let base: string;
  let slug: string;

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(240_000);
    world = await createStaffingWorld(`e94a3r1-${testInfo.project.name.split("-")[0] ?? "e2e"}`);
    base = `/app/organisations/${world.agencyId}`;
    // A second facility that requires only the agency-wide BLS baseline.
    await ensureStepUp(world.admin);
    const admin = world.admin.client;
    const { data: facilityId, error } = await admin.rpc("create_agency_facility", {
      p_agency_organisation_id: world.agencyId,
      p_name: "Harbor Clinic",
      p_facility_type: "clinic",
      p_timezone: "America/New_York",
    });
    if (error || !facilityId) throw error ?? new Error("no facility");
    const location = await admin.rpc("create_facility_location", {
      p_facility_id: facilityId,
      p_name: "Harbor Main",
    });
    if (location.error) throw location.error;
    const { data: relationshipId, error: relError } = await admin.rpc(
      "create_facility_relationship",
      { p_facility_id: facilityId },
    );
    if (relError || !relationshipId) throw relError ?? new Error("no relationship");
    const status = await admin.rpc("set_facility_relationship_status", {
      p_relationship_id: relationshipId,
      p_status: "active",
    });
    if (status.error) throw status.error;
  });

  test("brand, publish, apply, hire, onboard, verify and assign", async ({ browser }) => {
    const page = await signedIn(browser, world.admin.email);

    // ---- Setup and branding ---------------------------------------------------
    await page.goto(`${base}/recruitment`);
    await stepUpIfAsked(page, world);
    await page.getByRole("button", { name: "Set up recruitment" }).click();
    await openRecruitmentSection(page, "Page and sharing");
    await stepUpIfAsked(page, world);
    await page.getByLabel("Headline").fill("Clinical roles across the harbor");
    await page.getByLabel("Privacy notice").fill(PRIVACY);
    await page.getByRole("button", { name: "Save page" }).click();
    await expect(page.getByText("Page saved.")).toBeVisible(AFTER_ACTION);

    const branding = page.getByRole("region", { name: "Branding", exact: true });
    await expect(branding).toContainText("No logo yet");
    // An SVG named .png is refused by the server (signature check).
    await branding.getByLabel("Logo image file").setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'),
    });
    await branding.getByRole("button", { name: "Upload logo" }).click();
    await expect(branding.getByRole("alert")).toContainText("SVG", AFTER_ACTION);
    const logo = await sharp({
      create: { width: 480, height: 160, channels: 4, background: "#0f4c5c" },
    })
      .jpeg()
      .withExif({ IFD0: { ImageDescription: "Fictional studio" } })
      .toBuffer();
    await branding
      .getByLabel("Logo image file")
      .setInputFiles({ name: "harbor-logo.jpg", mimeType: "image/jpeg", buffer: logo });
    await branding.getByRole("button", { name: "Upload logo" }).click();
    await expect(branding.getByRole("status")).toContainText("Logo uploaded.", AFTER_ACTION);
    await expect(branding.getByRole("button", { name: "Replace logo" })).toBeVisible(AFTER_ACTION);
    const preview = branding.locator("img").first();
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth), AFTER_ACTION)
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "Publish page" }).click();
    await expect(page.getByRole("button", { name: "Unpublish page" })).toBeVisible(AFTER_ACTION);
    slug = await page.getByLabel("Page address").inputValue();
    await expectAccessible(page);
    await qaScreenshot(page, "e94a3r1-branding");

    // Retention lives in Recruitment settings, apart from branding (UX1).
    await openRecruitmentSection(page, "Settings");
    const retention = page.getByRole("region", { name: "Retention preview", exact: true });
    await expect(retention).toContainText("nothing is deleted");

    // ---- Form safeguards ----------------------------------------------------
    await openRecruitmentSection(page, "Application form");
    await page.getByRole("button", { name: "Add question" }).click();
    await page.getByLabel("Question 1").fill("What is your bank account number?");
    await expect(page.getByText(/asks for bank account details/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Save as new version" })).toBeDisabled();
    await page.getByLabel("Question 1").fill("How old are you?");
    await expect(page.getByText("Check this wording before you save:")).toBeVisible();
    await page.getByLabel("Question 1").fill("Can you cover weekend day shifts?");
    await expect(page.getByText("Check this wording before you save:")).toHaveCount(0);
    await page.getByRole("button", { name: "Save as new version" }).click();
    await expect(page.getByText(/Saved as version \d+\./)).toBeVisible(AFTER_ACTION);
    await qaScreenshot(page, "e94a3r1-form-safeguards");

    // ---- Opening ---------------------------------------------------------------
    await openRecruitmentSection(page, "Openings");
    await page.getByRole("link", { name: "New opening" }).click();
    await page.getByLabel("Title").fill("Certified Nursing Assistant Days");
    await page.getByLabel("Role").selectOption({ label: "Certified Nursing Assistant (CNA)" });
    await page.getByLabel("Per diem").check();
    await page.getByLabel("Locations").fill("Harbor");
    await page.getByRole("button", { name: "Create draft opening" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Certified Nursing Assistant Days" }),
    ).toBeVisible(AFTER_ACTION);
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    // P0-REC-UX2: publishing is confirmed explicitly, showing the link.
    await page
      .getByRole("dialog", { name: "Publish this opening?" })
      .getByRole("button", { name: "Publish opening" })
      .click();
    await expect(page.getByText("Accepting applications").first()).toBeVisible(AFTER_ACTION);
    const jobSlug = "certified-nursing-assistant-days";

    // ---- Public page and application -------------------------------------------
    const email = uniqueEmail("e2e-hired-applicant");
    const applicantContext = await browser.newContext();
    const applicant = await applicantContext.newPage();
    await applicant.goto(`/apply/${slug}`);
    const headerLogo = applicant.locator('header img[src*="/logo.png"]');
    await expect(headerLogo).toBeVisible();
    await expect
      .poll(() => headerLogo.evaluate((img: HTMLImageElement) => img.naturalWidth), AFTER_ACTION)
      .toBeGreaterThan(0);
    await expect(applicant.getByText("Powered by")).toBeVisible();
    await expectAccessible(applicant);
    await qaScreenshot(applicant, "e94a3r1-public-page");
    // The logo response is a non-sniffable PNG; its URL carries no private identifiers.
    const logoResponse = await applicant.request.get(
      (await headerLogo.getAttribute("src")) ?? "/missing",
    );
    expect(logoResponse.headers()["content-type"]).toBe("image/png");
    expect(logoResponse.headers()["x-content-type-options"]).toBe("nosniff");
    expect(logoResponse.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    const logoBytes = await logoResponse.body();
    expect(logoBytes.includes(Buffer.from("Fictional studio"))).toBe(false);

    await startApplication(applicant, `/apply/${slug}/${jobSlug}`, "Rosa", email);
    await applicant.getByLabel("Phone number").fill("+1 555 0142");
    await applicant.getByLabel("City or town").fill("Harbor");
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Experience" })).toBeVisible();
    await applicant
      .getByLabel("Professional role")
      .selectOption({ label: "Certified Nursing Assistant (CNA)" });
    await applicant.getByLabel("Years of experience").fill("5");
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Background" })).toBeVisible();
    await applicant.getByRole("button", { name: "Add license or certification" }).click();
    const declared = applicant
      .getByRole("listitem")
      .filter({ hasText: "License or certification 1" });
    await declared.getByLabel("Name").fill("BLS");
    await declared.getByLabel("Issued by").fill("American Heart Association");
    await declared.getByLabel("Expiry date").fill(isoDay(500));
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Availability" })).toBeVisible();
    await applicant.getByLabel("Earliest start date").fill(isoDay(14));
    await applicant.getByLabel("Per diem").check();
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Documents" })).toBeVisible();
    await applicant
      .getByLabel(/^Upload r/)
      .setInputFiles({ name: "rosa-resume.pdf", mimeType: "application/pdf", buffer: PDF });
    await expect(applicant.getByText("rosa-resume.pdf")).toBeVisible({ timeout: 20_000 });
    await applicant
      .getByLabel("Upload certification")
      .setInputFiles({ name: "rosa-bls-card.pdf", mimeType: "application/pdf", buffer: PDF });
    await expect(applicant.getByText("rosa-bls-card.pdf")).toBeVisible({ timeout: 20_000 });
    await applicant.getByRole("button", { name: "Continue" }).click();
    await expect(applicant.getByRole("heading", { level: 2, name: "Questions" })).toBeVisible();
    await applicant.getByLabel(/Can you cover weekend day shifts/).fill("Yes");
    await applicant.getByRole("button", { name: "Save and continue" }).click();
    await expect(
      applicant.getByRole("heading", { level: 2, name: "Review and submit" }),
    ).toBeVisible();
    await applicant.getByRole("checkbox").check();
    await applicant.getByRole("button", { name: "Submit application" }).click();
    await expect(applicant.getByRole("heading", { name: "Application submitted" })).toBeVisible();
    await qaScreenshot(applicant, "e94a3r2-application-submitted");
    await applicantContext.close();
    expect(await markApplicantUploadsClean(email)).toBe(2);

    // The overview shows the new application in the pipeline.
    await page.goto(`${base}/recruitment`);
    await expect(
      page.getByRole("region", { name: "Recent applications", exact: true }),
    ).toContainText("Rosa Diaz");
    await qaScreenshot(page, "e94a3r2-recruitment-overview");

    // ---- Review, interview, offer, hire ---------------------------------------
    await page.goto(`${base}/recruitment/applications`);
    await page.getByRole("link", { name: "Rosa Diaz" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Rosa Diaz" })).toBeVisible();
    const applicationPath = new URL(page.url()).pathname;
    await page.getByLabel("Move to").selectOption("shortlisted");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Shortlisted", { exact: true }).first()).toBeVisible(AFTER_ACTION);
    await openApplicantSection(page, /Notes/);
    await page.getByLabel("Add a note").fill("Fictional note: strong weekend availability.");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByText("Fictional note: strong weekend availability.")).toBeVisible(
      AFTER_ACTION,
    );
    await openApplicantSection(page, /Interviews/);
    await page.getByText("Schedule an interview", { exact: true }).click();
    await page.getByLabel("Date and time").fill(`${isoDay(2)}T10:00`);
    await page.getByLabel("Method").selectOption({ label: "Phone" });
    await page.getByRole("button", { name: "Schedule interview" }).click();
    await expect(page.getByRole("tab", { name: "Interviews (1)" })).toBeVisible(AFTER_ACTION);
    await page.getByLabel("Move to").selectOption("conditional_offer");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Conditional offer", { exact: true }).first()).toBeVisible(
      AFTER_ACTION,
    );
    await openApplicantSection(page, "Offers");
    await page.getByText("Record a conditional offer", { exact: true }).click();
    await page.getByLabel("Expected start").fill(isoDay(10));
    await page.getByLabel("Conditions").fill("Subject to credential verification.");
    await page.getByRole("button", { name: "Record conditional offer" }).click();
    await expect(page.getByText("Subject to credential verification.")).toBeVisible(AFTER_ACTION);
    await page.goto(applicationPath);
    await page.getByRole("button", { name: "Hire and send invitation" }).click();
    const inviteUrl = new URL(
      await page.getByTestId("invite-link").inputValue(AFTER_ACTION),
      "http://local",
    );
    await qaScreenshot(page, "e94a3r1-hired");

    // ---- The applicant accepts and reviews their details -----------------------
    const workerContext = await browser.newContext();
    const worker = await workerContext.newPage();
    await worker.goto(inviteUrl.pathname + inviteUrl.search);
    await signUpAndConfirmInvitee(worker, "R. Diaz", email);
    await worker.getByRole("button", { name: "Accept invitation" }).click();
    await expect(
      worker.getByRole("heading", { level: 1, name: "Your application details" }),
    ).toBeVisible(AFTER_ACTION);
    await expect(worker.getByText(/^Starts \w{3} \d{1,2}, \d{4}$/)).toBeVisible();
    // Nothing internal reaches the worker.
    await expect(worker.getByText("Fictional note")).toHaveCount(0);
    await expect(worker.getByText("Subject to credential verification.")).toHaveCount(0);
    await expectAccessible(worker);
    // Phones: every onboarding control scrolls clear of the fixed worker
    // navigation, and keyboard focus never lands under it (P0-E9-4A.3-UX1A).
    await atViewport(worker, { width: 390, height: 844 }, () =>
      expectControlsClearOfBottomNav(worker, "Worker"),
    );
    await qaScreenshot(worker, "e94a3r1-onboarding");
    await worker.getByLabel(/Use “Rosa Diaz”/).check();
    await worker.getByRole("button", { name: "Confirm my details" }).click();
    await expect(worker.getByText("You confirmed these details.")).toBeVisible(AFTER_ACTION);

    // The free-text declaration becomes a draft once the worker says what it is.
    const bls = worker.getByRole("article", { name: "BLS" });
    await bls
      .getByLabel("Which credential is this?")
      .selectOption({ label: "Basic Life Support (BLS)" });
    await bls.getByLabel("Issue date").fill(isoDay(-60));
    await expect(bls.getByLabel("Expiry date")).toHaveValue(isoDay(500));
    await bls.getByRole("button", { name: "Add as a draft credential" }).click();
    await expect(worker.getByRole("link", { name: "Open in My Credentials" }).first()).toBeVisible(
      AFTER_ACTION,
    );

    // Reuse the certificate from the application as new, re-scanned evidence.
    const reuse = worker.getByRole("region", { name: "Reuse a document from your application" });
    await reuse
      .getByLabel("Document from your application")
      .selectOption({ label: "Certification: rosa-bls-card.pdf" });
    await reuse.getByRole("button", { name: "Attach as evidence" }).click();
    await expect(reuse.getByText(/Evidence attached/)).toBeVisible(AFTER_ACTION);
    expect(await markUploadsClean(email)).toBe(1);
    await worker.getByRole("link", { name: "Open in My Credentials" }).first().click();
    await expect(
      worker.getByRole("heading", { level: 1, name: "Basic Life Support (BLS)" }),
    ).toBeVisible();
    await expect(worker.getByRole("region", { name: "Evidence" })).toContainText("Document ready");
    await worker.getByRole("button", { name: "Submit for review" }).click();
    await expect(worker.getByRole("main").locator("header")).toContainText(
      "Submitted",
      AFTER_ACTION,
    );

    // ---- Agency verification and activation -----------------------------------
    await openWorkspaceSection(page, "Workforce");
    await page.getByRole("link", { name: "Rosa Diaz" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Rosa Diaz" })).toBeVisible();
    const workerPath = new URL(page.url()).pathname;
    await expect(page.getByText("Awaiting verification")).toBeVisible();
    await page.getByRole("link", { name: /Basic Life Support/ }).click();
    await stepUpIfAsked(page, world);
    await page.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByText("Decision recorded.")).toBeVisible(AFTER_ACTION);
    await page.goto(workerPath);
    await page.getByRole("button", { name: "Set active" }).click();
    await expect(page.locator("main header").getByText("Active")).toBeVisible(AFTER_ACTION);

    // ---- Eligible shift assignment ------------------------------------------
    const scheduler = await signedIn(browser, world.scheduler.email);
    await scheduler.goto(base);
    await openWorkspaceSection(scheduler, "Shifts");
    await scheduler.getByRole("link", { name: "Create shift" }).click();
    await scheduler
      .getByRole("combobox", { name: "Facility and location" })
      .selectOption({ label: "Harbor Clinic — Harbor Main (America/New_York)" });
    await scheduler
      .getByRole("combobox", { name: "Discipline" })
      .selectOption({ label: "Certified Nursing Assistant (CNA)" });
    await scheduler.getByLabel("Shift date").fill(isoDay(12));
    await scheduler.getByLabel("Start time").fill("07:00");
    await scheduler.getByLabel("End time").fill("15:00");
    await scheduler.getByRole("spinbutton", { name: "Workers needed" }).fill("1");
    await scheduler.getByRole("button", { name: "Create shift" }).click();
    const eligible = scheduler.getByRole("list", { name: "Eligible workers" });
    await expect(eligible).toContainText("Rosa Diaz", AFTER_ACTION);
    await eligible.getByRole("button", { name: "Assign: Rosa Diaz" }).click();
    await expect(scheduler.getByRole("region", { name: "Assigned workers" })).toContainText(
      "Rosa Diaz",
      AFTER_ACTION,
    );
    await qaScreenshot(scheduler, "e94a3r1-assigned");

    // The hired application stays hired and is never deletable.
    await page.goto(applicationPath);
    await expect(page.getByText("Hired", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete applicant data" })).toHaveCount(0);
    await workerContext.close();
  });

  test("a rejected application on legal hold, then deleted; a withdrawn one", async ({
    browser,
  }) => {
    const page = await signedIn(browser, world.admin.email);
    for (const first of ["Lena", "Wade"]) {
      const context = await browser.newContext();
      const applicant = await context.newPage();
      await startApplication(applicant, `/apply/${slug}`, first, uniqueEmail(`e2e-${first}`));
      await applicant.getByLabel("Phone number").fill("+1 555 0150");
      await applicant.getByLabel("City or town").fill("Harbor");
      await applicant.getByRole("button", { name: "Save and continue" }).click();
      await applicant.getByLabel("Professional role").selectOption({ index: 1 });
      await applicant.getByLabel("Years of experience").fill("2");
      await applicant.getByRole("button", { name: "Save and continue" }).click();
      await applicant.getByRole("button", { name: "Save and continue" }).click();
      await applicant.getByLabel("Earliest start date").fill(isoDay(14));
      await applicant.getByLabel("Per diem").check();
      await applicant.getByRole("button", { name: "Save and continue" }).click();
      await applicant
        .getByLabel(/^Upload r/)
        .setInputFiles({ name: `${first}-resume.pdf`, mimeType: "application/pdf", buffer: PDF });
      await expect(applicant.getByText(`${first}-resume.pdf`)).toBeVisible({ timeout: 20_000 });
      await applicant.getByRole("button", { name: "Continue" }).click();
      await applicant.getByLabel(/Can you cover weekend day shifts/).fill("No");
      await applicant.getByRole("button", { name: "Save and continue" }).click();
      await expect(
        applicant.getByRole("heading", { level: 2, name: "Review and submit" }),
      ).toBeVisible();
      await applicant.getByRole("checkbox").check();
      await applicant.getByRole("button", { name: "Submit application" }).click();
      await expect(applicant.getByRole("heading", { name: "Application submitted" })).toBeVisible();
      await context.close();
    }

    // Withdrawn (the applicant asked to withdraw).
    await page.goto(`${base}/recruitment/applications`);
    await page.getByRole("link", { name: "Wade Diaz" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Wade Diaz" })).toBeVisible();
    await page.getByLabel("Move to").selectOption("withdrawn");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Withdrawn", { exact: true }).first()).toBeVisible(AFTER_ACTION);

    // Rejected, placed on legal hold: cannot be deleted.
    await page.goto(`${base}/recruitment/applications`);
    await page.getByRole("link", { name: "Lena Diaz" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Lena Diaz" })).toBeVisible();
    const lenaPath = new URL(page.url()).pathname;
    await page.getByLabel("Move to").selectOption("rejected");
    await page.getByRole("button", { name: "Update status" }).click();
    await expect(page.getByText("Not progressing", { exact: true }).first()).toBeVisible(
      AFTER_ACTION,
    );
    await stepUpIfAsked(page, world);
    await page.getByRole("button", { name: "Place on legal hold" }).click();
    await expect(
      page.getByText("On legal hold: this application is kept and cannot be deleted."),
    ).toBeVisible(AFTER_ACTION);
    await expect(page.getByRole("button", { name: "Delete applicant data" })).toHaveCount(0);

    // The retention preview counts it under legal hold, deletes nothing.
    await page.goto(`${base}/recruitment/settings`);
    const preview = page.getByRole("list", { name: "Retention preview" });
    await expect(
      preview.getByRole("listitem").filter({ hasText: "Under legal hold" }),
    ).toContainText("1");
    await expect(
      preview.getByRole("listitem").filter({ hasText: "Hired applicants" }),
    ).toContainText("1");
    await qaScreenshot(page, "e94a3r1-retention-preview");

    // Hold released: the admin deletes the applicant's data.
    await page.goto(lenaPath);
    await page.getByRole("button", { name: "Remove legal hold" }).click();
    await expect(page.getByRole("button", { name: "Delete applicant data" })).toBeVisible(
      AFTER_ACTION,
    );
    await page.getByLabel(/I understand this permanently deletes/).check();
    await page.getByRole("button", { name: "Delete applicant data" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Applicant data deleted" }),
    ).toBeVisible(AFTER_ACTION);
    await expect(page.getByText("Lena", { exact: false })).toHaveCount(0);
  });
});
