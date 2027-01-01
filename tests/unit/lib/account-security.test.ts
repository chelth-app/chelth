import { describe, expect, it } from "vitest";

import { buildAccountSecurityEmail } from "@/features/identity/emails/security-email";
import {
  hasRecentTotpVerification,
  lastTotpVerification,
  RECENT_MFA_SECONDS,
} from "@/features/identity/mfa-recency";
import {
  authenticatorRemovalSchema,
  authenticatorReplacementSchema,
  totpCodeSchema,
} from "@/features/identity/schemas";

/* P0-SEC2: authenticator management (the database re-checks recency and state). */

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const at = (secondsAgo: number) => Math.floor(NOW / 1000) - secondsAgo;
const FACTOR = "00000000-0000-4000-8000-000000000001";

describe("recent authenticator verification", () => {
  it("uses the latest TOTP entry and ignores other methods", () => {
    expect(
      lastTotpVerification([
        { method: "password", timestamp: at(5) },
        { method: "totp", timestamp: at(900) },
        { method: "totp", timestamp: at(60) },
      ]),
    ).toBe(at(60));
  });

  it("is recent within the window only", () => {
    expect(hasRecentTotpVerification([{ method: "totp", timestamp: at(30) }], NOW)).toBe(true);
    expect(
      hasRecentTotpVerification([{ method: "totp", timestamp: at(RECENT_MFA_SECONDS + 1) }], NOW),
    ).toBe(false);
  });

  it("fails closed: password-only, untimed or far-future entries never count", () => {
    expect(hasRecentTotpVerification([{ method: "password", timestamp: at(1) }], NOW)).toBe(false);
    expect(hasRecentTotpVerification(["totp", "mfa/totp"], NOW)).toBe(false);
    expect(hasRecentTotpVerification([], NOW)).toBe(false);
    expect(hasRecentTotpVerification([{ method: "totp", timestamp: at(-3600) }], NOW)).toBe(false);
    expect(hasRecentTotpVerification([{ method: "totp", timestamp: Number.NaN }], NOW)).toBe(false);
  });
});

describe("authenticator forms", () => {
  it("replacement needs the new factor id and a 6-digit code", () => {
    expect(
      authenticatorReplacementSchema.safeParse({ factorId: FACTOR, code: "123456" }).success,
    ).toBe(true);
    expect(
      authenticatorReplacementSchema.safeParse({ factorId: FACTOR, code: "12345" }).success,
    ).toBe(false);
    expect(
      authenticatorReplacementSchema.safeParse({ factorId: "x", code: "123456" }).success,
    ).toBe(false);
  });

  it("removal accepts a factor id only", () => {
    expect(authenticatorRemovalSchema.safeParse({ factorId: FACTOR }).success).toBe(true);
    expect(authenticatorRemovalSchema.safeParse({ factorId: "../all" }).success).toBe(false);
  });

  it("step-up factor choice is optional and must be a uuid", () => {
    expect(totpCodeSchema.parse({ code: "123456", factorId: "" }).factorId).toBeUndefined();
    expect(totpCodeSchema.parse({ code: "123456", factorId: FACTOR }).factorId).toBe(FACTOR);
    expect(totpCodeSchema.safeParse({ code: "123456", factorId: "nope" }).success).toBe(false);
  });
});

describe("account security email", () => {
  const base = {
    to: "person@example.test",
    displayName: "Ana <b>Lee</b>",
    occurredAt: new Date(NOW),
    baseUrl: "https://app.chelth.com",
    idempotencyKey: "account-security-abc",
  };

  it("says what changed and when, links to Security settings", () => {
    const email = buildAccountSecurityEmail({ ...base, event: "authenticator_replaced" });
    expect(email.subject).toBe("Your CHELTH authenticator app was replaced");
    expect(email.text).toContain("2027-01-01 12:00 UTC");
    expect(email.text).toContain("https://app.chelth.com/app/security");
    expect(email.text).toContain("If you did not make this change");
    expect(email.html).toContain("https://app.chelth.com/email/chelth-email-banner.png");
    expect(email.tags).toEqual({ category: "account_security", event: "authenticator_replaced" });
    expect(email.idempotencyKey).toBe("account-security-abc");
  });

  it("escapes names and carries no secret material", () => {
    const email = buildAccountSecurityEmail({ ...base, event: "authenticator_removed" });
    expect(email.html).toContain("Ana &lt;b&gt;Lee&lt;/b&gt;");
    expect(email.html).not.toContain("<b>Lee</b>");
    for (const body of [email.html, email.text]) {
      expect(body).not.toMatch(/otpauth|secret|setup key|qr code|factor id/i);
    }
  });
});
