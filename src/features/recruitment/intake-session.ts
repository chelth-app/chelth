import "server-only";

/**
 * Applicant session plumbing for the public intake (P0-E9-4A.3).
 *
 * - The session token lives ONLY in an HttpOnly cookie scoped to /apply,
 *   bound to the agency (and opening) it was started for; applicant data is
 *   never stored in the browser (no localStorage drafts).
 * - Rate limiting keys on a keyed hash of the client address: the raw IP is
 *   never sent to the database or logged.
 * - The form carries a server-signed render time (simple bot heuristic, next
 *   to the honeypot); the database rate limits are the real protection.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { cookies, headers } from "next/headers";

import { publicEnv } from "@/config/env.public";
import { isDevelopmentBuild } from "@/config/runtime";
import { serverEnv } from "@/config/env.server";
import { getEmailSender } from "@/lib/email";
import { logger } from "@/lib/logging";

import { buildVerificationEmail } from "./emails/verification-email";

const COOKIE = "chelth_apply";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A form submitted faster than this after rendering is treated as automated. */
const MIN_FILL_MS = 2500;
const MAX_FORM_AGE_MS = 6 * 60 * 60 * 1000;

function secret(purpose: string): Buffer {
  // Derived from the intake principal's secret (server-only); separate key per purpose.
  const base = serverEnv.RECRUITMENT_INTAKE_PASSWORD ?? "";
  return createHash("sha256").update(`chelth-recruitment:${purpose}:${base}`).digest();
}

function binding(slug: string, jobSlug: string | undefined): string {
  return `${slug}.${jobSlug ?? "-"}`;
}

export async function readIntakeToken(
  slug: string,
  jobSlug: string | undefined,
): Promise<string | null> {
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value) return null;
  const [token, ...rest] = value.split(".");
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  return rest.join(".") === binding(slug, jobSlug) ? token : null;
}

export async function writeIntakeToken(
  token: string,
  slug: string,
  jobSlug: string | undefined,
): Promise<void> {
  if (!SLUG_PATTERN.test(slug) || (jobSlug && !SLUG_PATTERN.test(jobSlug))) return;
  (await cookies()).set(COOKIE, `${token}.${binding(slug, jobSlug)}`, {
    httpOnly: true,
    secure: !isDevelopmentBuild,
    sameSite: "lax",
    path: "/apply",
    maxAge: 24 * 60 * 60,
  });
}

export async function clearIntakeToken(): Promise<void> {
  (await cookies()).set(COOKIE, "", { path: "/apply", maxAge: 0 });
}

/** Keyed hash of the client address (never the raw IP). */
export async function clientKey(): Promise<string> {
  const list = await headers();
  const address =
    list.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    list.get("x-real-ip")?.trim() ||
    "unknown";
  return createHmac("sha256", secret("client")).update(address).digest("hex");
}

export function signFormTime(now: number = Date.now()): string {
  const mac = createHmac("sha256", secret("form")).update(String(now)).digest("hex");
  return `${now}.${mac}`;
}

/** "ok" | "too_fast" | "invalid" for a signed render time. */
export function checkFormTime(
  value: string,
  now: number = Date.now(),
): "ok" | "too_fast" | "invalid" {
  const [time, mac] = value.split(".");
  if (!time || !mac) return "invalid";
  const expected = createHmac("sha256", secret("form")).update(time).digest();
  const given = Buffer.from(mac, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";
  const elapsed = now - Number(time);
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > MAX_FORM_AGE_MS) return "invalid";
  return elapsed < MIN_FILL_MS ? "too_fast" : "ok";
}

/**
 * Sends the email-ownership code post-commit. Never throws and never logs the
 * address or code: a failed send is recoverable with "Send a new code".
 *
 * Development and test environments without email delivery get the code back
 * for on-screen display (`devCode`) so the flow can be exercised locally; this
 * is never possible in preview or production builds.
 */
export async function sendVerificationCode(input: {
  to: string;
  agencyName: string;
  code: string;
  token: string;
}): Promise<{ devCode?: string }> {
  const keySeed = createHash("sha256").update(`${input.token}:${input.code}`).digest("hex");
  try {
    const result = await getEmailSender().send(
      buildVerificationEmail({
        to: input.to,
        agencyName: input.agencyName,
        code: input.code,
        idempotencyKey: `recruitment-code-${keySeed.slice(0, 40)}`,
      }),
    );
    if (result.status === "failed") {
      logger.warn("Applicant verification email not delivered", {
        provider: result.provider,
        errorCode: result.errorCode,
      });
    }
    const localOnly =
      publicEnv.NEXT_PUBLIC_APP_ENV === "development" || publicEnv.NEXT_PUBLIC_APP_ENV === "test";
    if (result.status === "skipped" && localOnly) return { devCode: input.code };
  } catch {
    logger.warn("Applicant verification email not delivered", { errorCode: "dispatch_error" });
  }
  return {};
}
