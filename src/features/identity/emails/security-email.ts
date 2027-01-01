import { escapeHtml } from "@/lib/email/html";
import type { EmailMessage } from "@/lib/email/types";

export type AccountSecurityEvent = "authenticator_replaced" | "authenticator_removed";

export type AccountSecurityEmailInput = {
  to: string;
  event: AccountSecurityEvent;
  displayName: string | null;
  occurredAt: Date;
  /** trustedAppOrigin(): never derived from the request. */
  baseUrl: string;
  /** Same key ⇒ the provider sends at most one email. */
  idempotencyKey: string;
};

const FONT = "font-family:Arial,Helvetica,sans-serif";

const CONTENT: Record<AccountSecurityEvent, { subject: string; heading: string; lead: string }> = {
  authenticator_replaced: {
    subject: "Your CHELTH authenticator app was replaced",
    heading: "Your authenticator app was replaced",
    lead: "A new authenticator app was set up for your CHELTH account and the previous one was removed. Codes from the previous app no longer work, and your other devices were signed out.",
  },
  authenticator_removed: {
    subject: "An authenticator app was removed from your CHELTH account",
    heading: "An authenticator app was removed",
    lead: "One of the authenticator apps on your CHELTH account was removed. Codes from that app no longer work. Your other authenticator app is unchanged.",
  },
};

/**
 * P0-SEC2: account security notification, in the same branded layout as
 * operational notifications. It states what changed and when. It never
 * contains codes, setup keys, QR payloads, factor ids or device details.
 */
export function buildAccountSecurityEmail(input: AccountSecurityEmailInput): EmailMessage {
  const c = CONTENT[input.event];
  const when = `${input.occurredAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const greeting = input.displayName ? `Hello ${input.displayName},` : "Hello,";
  const paragraphs = [
    c.lead,
    `When: ${when}`,
    "If you made this change, you do not need to do anything.",
    "If you did not make this change, reset your password now from the CHELTH sign-in page and contact CHELTH support.",
  ];
  const url = `${input.baseUrl}/app/security`;
  const footer =
    "This is a required security notification from CHELTH, sent to the email address on your account.";

  const html = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(c.subject)}</title></head>`,
    `<body style="margin:0;padding:0;background:#f1f5f9">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:24px 12px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden">`,
    `<tr><td><img src="${escapeHtml(`${input.baseUrl}/email/chelth-email-banner.png`)}" width="600" alt="CHELTH" style="display:block;width:100%;height:auto;border:0"></td></tr>`,
    `<tr><td style="padding:24px">`,
    `<h1 style="${FONT};font-size:20px;line-height:28px;color:#126B67;margin:0 0 16px">${escapeHtml(c.heading)}</h1>`,
    `<p style="${FONT};font-size:15px;line-height:22px;color:#0f172a;margin:0 0 12px">${escapeHtml(greeting)}</p>`,
    ...paragraphs.map(
      (paragraph) =>
        `<p style="${FONT};font-size:15px;line-height:22px;color:#0f172a;margin:0 0 12px">${escapeHtml(paragraph)}</p>`,
    ),
    `<p style="margin:20px 0"><a href="${escapeHtml(url)}" style="${FONT};display:inline-block;background:#126B67;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 20px;border-radius:6px">Review security settings</a></p>`,
    `<p style="${FONT};font-size:13px;line-height:20px;color:#475569;margin:16px 0 0">${escapeHtml(footer)}</p>`,
    `</td></tr></table></td></tr></table></body></html>`,
  ].join("");

  const text = [
    c.heading,
    "",
    greeting,
    "",
    ...paragraphs.flatMap((paragraph) => [paragraph, ""]),
    `Review security settings: ${url}`,
    "",
    footer,
  ].join("\n");

  return {
    to: input.to,
    subject: c.subject,
    html,
    text,
    idempotencyKey: input.idempotencyKey,
    tags: { category: "account_security", event: input.event },
  };
}
