import { escapeHtml } from "@/lib/email/html";
import type { EmailMessage } from "@/lib/email/types";

export type VerificationEmailInput = {
  to: string;
  agencyName: string;
  code: string;
  /** Unique per issued code: the provider sends at most one email per key. */
  idempotencyKey: string;
};

/**
 * Applicant email-ownership code (P0-E9-4A.3). Sent post-commit by the server
 * with the code held only in memory: the database stores a hash, the outbox
 * never sees it, and it is never logged.
 */
export function buildVerificationEmail(input: VerificationEmailInput): EmailMessage {
  const agency = escapeHtml(input.agencyName);
  const code = escapeHtml(input.code);
  return {
    to: input.to,
    subject: `${input.code} is your code to apply to ${input.agencyName}`,
    idempotencyKey: input.idempotencyKey,
    tags: { category: "recruitment_verification" },
    text: [
      `Your verification code is ${input.code}.`,
      "",
      `Enter it on the ${input.agencyName} application page to continue. It expires in 15 minutes.`,
      "If you did not start an application, you can ignore this email.",
    ].join("\n"),
    html: [
      `<h2 style="font-family:sans-serif;color:#126B67">Confirm your email</h2>`,
      `<p style="font-family:sans-serif">Enter this code on the <strong>${agency}</strong> application page to continue:</p>`,
      `<p style="font-family:monospace;font-size:28px;letter-spacing:6px;color:#0c1e46;margin:16px 0"><strong>${code}</strong></p>`,
      `<p style="font-family:sans-serif;color:#475569">The code expires in 15 minutes.</p>`,
      `<p style="font-family:sans-serif;color:#475569">If you did not start an application, you can ignore this email.</p>`,
    ].join("\n"),
  };
}
