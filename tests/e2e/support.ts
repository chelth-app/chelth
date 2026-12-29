import { expect, type Locator, type Page, test } from "@playwright/test";

import { uniqueEmail, waitForEmailLink } from "../support/mailpit";
import { recruitmentIntakeGate } from "../support/recruitment-intake-gate";
import { generateTotp } from "../support/totp";

export const PASSWORD = "E2e-Test-Passw0rd-1";

/**
 * Where a successful sign-in lands: the gateway, or — for a worker-only account
 * with one agency (P0-E9-3B) — that agency's My Shifts, or — for a
 * facility-only account with one facility (P0-E9-3K) — that facility's Overview,
 * or — for a platform admin with no memberships (P0-E9-4A) — /platform.
 */
export const SIGNED_IN_LANDING =
  /\/(?:app(?:\/organisations\/[0-9a-f-]{36}(?:\/my-shifts)?)?|platform)$/;

export { uniqueEmail };

/**
 * Follows an auth email link captured by local Mailpit. The email points at
 * the configured site URL; the test re-targets the path at the app under test.
 */
export async function followEmailLink(
  page: Page,
  email: string,
  subject: string,
  after?: Date,
): Promise<void> {
  const link = await waitForEmailLink(email, subject, after ? { after } : {});
  await page.goto(`${link.pathname}${link.search}`);
}

export async function signUp(page: Page, name: string, email: string): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  const success = page.getByRole("heading", { name: "Check your email" });
  await expect(success).toBeVisible();
  // P0-E8-QA-F3: the locked section heading inside the AuthPanel (20 / 600).
  await expect(success).toHaveCSS("font-size", "20px");
  await expect(success).toHaveCSS("font-weight", "600");
  await qaScreenshot(page, "qaf3-sign-up-success");
}

export async function signUpAndConfirm(page: Page, name: string, email: string): Promise<void> {
  await signUp(page, name, email);
  await followEmailLink(page, email, "Confirm your CHELTH account");
  await expect(page).toHaveURL(/\/app$/);
}

/**
 * Sign-up from an invitation link: after confirming the email the invitee is
 * returned to the authenticated invitation review (P0-E9-3A), not the gateway.
 */
export async function signUpAndConfirmInvitee(
  page: Page,
  name: string,
  email: string,
): Promise<void> {
  await signUp(page, name, email);
  await followEmailLink(page, email, "Confirm your CHELTH account");
  await expect(page).toHaveURL(/\/invite$/);
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function createAgency(page: Page, name: string): Promise<void> {
  await page.getByLabel("Agency name").fill(name);
  await page.getByRole("button", { name: "Create agency" }).click();
  // P0-E8-S9A: the agency Overview title is the locked "Operations Overview";
  // the organisation is named in the workspace top bar.
  await expect(page.getByRole("heading", { level: 1, name: "Operations Overview" })).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(name);
}

/** Enrols TOTP through the Security page UI; returns the secret. */
export async function enrolAuthenticator(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Set up authenticator app" }).click();
  const secret = (await page.getByTestId("totp-secret").textContent())?.trim() ?? "";
  expect(secret).not.toBe("");
  await page.getByLabel("Authentication code").fill(generateTotp(secret));
  await page.getByRole("button", { name: "Confirm and enable" }).click();
  return secret;
}

/** Admin with a new agency and an AAL2 session (via the real step-up path). Returns the org path. */
export async function adminWithVerifiedAgency(
  page: Page,
  agencyName: string,
  email = uniqueEmail("e2e-admin"),
): Promise<string> {
  await signUpAndConfirm(page, "Ada Admin", email);
  await createAgency(page, agencyName);
  const organisationPath = new URL(page.url()).pathname;
  await page.getByRole("link", { name: "Verify now" }).click();
  await page.getByRole("link", { name: "Set one up" }).click();
  await enrolAuthenticator(page);
  // Enrolment + AAL2 refresh can be slow when the suite runs fully parallel.
  await expect(page).toHaveURL(new RegExp(`${organisationPath}$`), { timeout: 20_000 });
  return organisationPath;
}

/**
 * Opens a workspace section from the shell's sidebar navigation (P0-E8-S1):
 * the persistent sidebar on desktop, or the overlay from "Open navigation" on
 * narrow viewports.
 */
export async function openWorkspaceSection(page: Page, name: string): Promise<void> {
  const trigger = page.getByRole("button", { name: "Open navigation" });
  if (await trigger.isVisible()) {
    await trigger.click();
    await page
      .getByRole("dialog", { name: "Workspace navigation" })
      .getByRole("link", { name, exact: true })
      .click();
    return;
  }
  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name, exact: true })
    .click();
}

/**
 * Opens a Recruitment section (P0-E9-4A.3-UX1). From `md` up every section is
 * a visible tab; on phones the first two stay in the row and the rest are in
 * the "More" sheet. Clicks the visible link either way.
 */
export async function openRecruitmentSection(page: Page, name: string): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Recruitment" });
  const link = nav.getByRole("link", { name, exact: true });
  if (await link.isVisible()) {
    await link.click();
    return;
  }
  await nav.getByRole("button", { name: /^More|current page/ }).click();
  await page
    .getByRole("dialog", { name: "More in Recruitment" })
    .getByRole("link", { name: new RegExp(`^${name}`) })
    .click();
}

/**
 * Selects an applicant record section (P0-E9-4A.3-UX1). Desktop shows every
 * tab; phones show Overview, Documents and the selected tab, with the rest
 * behind "More sections". Leaves the chosen tab selected and visible.
 */
export async function openApplicantSection(page: Page, name: string | RegExp): Promise<void> {
  const tab = page.getByRole("tab", { name });
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  await page.getByRole("button", { name: "More sections" }).click();
  await page
    .getByRole("dialog", { name: "Applicant sections" })
    .getByRole("button", { name })
    .click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/**
 * Runs `body` at a given viewport size, then restores the page's original
 * size (P0-E9-4A.3-UX1A). Lets one test check a layout at an exact width in
 * both the desktop and the mobile project.
 */
export async function atViewport(
  page: Page,
  size: { width: number; height: number },
  body: () => Promise<void>,
): Promise<void> {
  const original = page.viewportSize();
  await page.setViewportSize(size);
  try {
    await body();
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

/**
 * Every visible control in <main> can be scrolled clear of a fixed bottom
 * navigation bar, and keyboard focus never lands entirely underneath it
 * (WCAG 2.2 SC 2.4.11). Measured in the page: a control is reachable when,
 * with the page scrolled as far as it goes, its bottom edge sits at or
 * above the bar's top edge.
 */
export async function expectControlsClearOfBottomNav(page: Page, navLabel: string): Promise<void> {
  const nav = page.getByRole("navigation", { name: navLabel });
  await expect(nav).toBeVisible();
  const blocked = await page.evaluate((label) => {
    const bar = document.querySelector(`nav[aria-label="${label}"]`);
    if (!bar) return ["navigation not found"];
    const barHeight = bar.getBoundingClientRect().height;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const lowestVisibleTop = maxScroll + window.innerHeight - barHeight;
    const controls = document.querySelectorAll<HTMLElement>(
      "main a[href], main button, main input:not([type=hidden]), main select, main textarea",
    );
    const out: string[] = [];
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      const bottom = box.bottom + window.scrollY;
      if (bottom > lowestVisibleTop + 1) {
        out.push(`${control.tagName} "${control.textContent?.trim().slice(0, 40) ?? ""}"`);
      }
    }
    return out;
  }, navLabel);
  expect(blocked, "controls that can never scroll above the bottom navigation").toEqual([]);

  // Keyboard: walk the tab order from the top; no focused control in <main>
  // may sit entirely under the bar.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator("body").focus();
  const hidden: string[] = [];
  for (let step = 0; step < 80; step += 1) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate((label) => {
      const active = document.activeElement as HTMLElement | null;
      const bar = document.querySelector(`nav[aria-label="${label}"]`);
      if (!active || !bar || !active.closest("main")) return { inMain: false, hidden: false };
      const box = active.getBoundingClientRect();
      const top = bar.getBoundingClientRect().top;
      return {
        inMain: true,
        hidden: box.top >= top,
        name: `${active.tagName} "${(active.getAttribute("aria-label") ?? active.textContent ?? "").trim().slice(0, 40)}"`,
      };
    }, navLabel);
    if (state.inMain && state.hidden) hidden.push(state.name ?? "");
  }
  expect(hidden, "focused controls hidden under the bottom navigation").toEqual([]);
}

/** The page itself never scrolls horizontally: wide tables scroll inside their region. */
export async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `page-level horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(0);
}

/**
 * Call first inside a recruitment describe block (P0-E9-4A.3-C1). Runs the
 * block when the intake principal is configured. Without it, a local run
 * skips as before, but certification (CI, or RECRUITMENT_E2E_REQUIRED=1)
 * FAILS: the hook is registered before any other hook in the block, so no
 * setup runs and every test in the block is reported as failed or not run.
 */
export function requireRecruitmentIntake(): void {
  const gate = recruitmentIntakeGate(process.env);
  if (gate.mode === "skip") test.skip(true, gate.reason);
  if (gate.mode === "fail") {
    test.beforeAll(() => {
      throw new Error(gate.reason);
    });
  }
}

/** Visual QA capture, only when QA_SCREENSHOTS_DIR is set (never in CI by default). */
export async function qaScreenshot(page: Page, name: string): Promise<void> {
  const dir = process.env.QA_SCREENSHOTS_DIR;
  if (!dir) return;
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: `${dir}/${width}px-${name}.png` });
}

/**
 * Chelth finance prepares, approves and exports; it never pays, sends,
 * collects or posts. No payment-execution vocabulary or controls may appear.
 */
export async function expectNoPaymentVocabulary(page: Page): Promise<void> {
  const main = page.getByRole("main");
  await expect(main).not.toContainText(
    /\bPaid\b|\bOverdue\b|\bACH\b|\bOutstanding\b|Payment received|Payment sent|Process payroll|Collected|Collect payment|Mark paid|\bSent\b|Stripe|Direct deposit|Funds transferred|Bank processed/,
  );
  await expect(
    main.getByRole("button", {
      name: /pay now|send invoice|process payment|mark (as )?paid|collect/i,
    }),
  ).toHaveCount(0);
  await expect(
    main.getByRole("link", {
      name: /pay now|send invoice|process payment|mark (as )?paid|collect/i,
    }),
  ).toHaveCount(0);
}

/**
 * P0-E9-3D: attendance lives on the worker's Shift Details screen. Opens the
 * worker's shift at `facility` from My Shifts (Today / Next Shift) and returns
 * its attendance region.
 */
export async function openShiftAttendance(
  page: Page,
  agencyId: string,
  facility = "Mercy Rehab",
): Promise<Locator> {
  const link = page.getByRole("link", { name: new RegExp(`^Shift details: ${facility}`) }).first();
  for (const view of ["", "?view=upcoming", "?view=past"]) {
    await page.goto(`/app/organisations/${agencyId}/my-shifts${view}`);
    if (await link.count()) break;
  }
  await link.click();
  await expect(page).toHaveURL(/\/my-shifts\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  return page.getByRole("region", { name: /^Attendance: / });
}
