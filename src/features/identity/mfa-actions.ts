"use server";

/**
 * P0-SEC2: authenticator management (account-level, not per organisation).
 *
 * Replacement order keeps the account usable at every step:
 *   1. recent verification with the CURRENT authenticator (RECENT_MFA_SECONDS);
 *   2. enrol a new TOTP factor (unverified; it does not count for sign-in);
 *   3. verify a code from the NEW app (the session is now AAL2 with it);
 *   4. only then remove the previous factor(s);
 *   5. sign out other sessions, record the audit event, email the owner.
 * A failure before 3 leaves the old authenticator as the only one. A failure
 * after 3 leaves two working authenticators, which the security page lets the
 * person tidy up. Neither path can lock them out.
 *
 * Setup keys and QR payloads are returned once to the signed-in person and
 * never logged or stored by CHELTH (runAction logs error codes only).
 */
import { createHash, randomBytes } from "node:crypto";

import { redirect } from "next/navigation";

import { type ActionState, runAction } from "@/lib/actions/run-action";
import { requireAuthIdentity } from "@/lib/auth/session";
import { getEmailSender } from "@/lib/email";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logging";
import { trustedAppOrigin } from "@/lib/security/trusted-app-origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formDataToObject, parseInput } from "@/lib/validation";

import { type AccountSecurityEvent, buildAccountSecurityEmail } from "./emails/security-email";
import { hasRecentTotpVerification } from "./mfa-recency";
import { authenticatorRemovalSchema, authenticatorReplacementSchema } from "./schemas";

type ServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type AuthenticatorSetup = { factorId: string; qrCode: string; secret: string };

async function requireRecentVerification(supabase: ServerClient): Promise<void> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  if (
    data.currentLevel !== "aal2" ||
    !hasRecentTotpVerification(data.currentAuthenticationMethods ?? [])
  ) {
    throw new AppError("MFA_RECENT_VERIFICATION_REQUIRED");
  }
}

async function readFactors(supabase: ServerClient) {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  const totp = data.all.filter((factor) => factor.factor_type === "totp");
  return {
    verified: totp.filter((factor) => factor.status === "verified"),
    unverified: totp.filter((factor) => factor.status !== "verified"),
  };
}

/** Records the change (database re-checks AAL2, recency and state) and emails the owner. */
async function recordAndNotify(
  supabase: ServerClient,
  identity: { userId: string; email: string | null },
  event: AccountSecurityEvent,
): Promise<void> {
  const occurredAt = new Date();
  let displayName: string | null = null;
  const { data, error } = await supabase.rpc("record_my_authenticator_change", { p_event: event });
  if (error) {
    // The Auth change already happened and is correct; never undo it here.
    logger.error("Authenticator change not recorded", { event, upstreamCode: error.code });
  } else if (data && typeof data === "object" && "display_name" in data) {
    const name = (data as { display_name: unknown }).display_name;
    displayName = typeof name === "string" ? name : null;
  }

  if (!identity.email) return;
  const minute = occurredAt.toISOString().slice(0, 16);
  const key = createHash("sha256").update(`${identity.userId}:${event}:${minute}`).digest("hex");
  try {
    const result = await getEmailSender().send(
      buildAccountSecurityEmail({
        to: identity.email,
        event,
        displayName,
        occurredAt,
        baseUrl: trustedAppOrigin(),
        idempotencyKey: `account-security-${key.slice(0, 40)}`,
      }),
    );
    if (result.status === "failed") {
      logger.warn("Account security email not delivered", {
        event,
        provider: result.provider,
        errorCode: result.errorCode,
      });
    }
  } catch {
    logger.warn("Account security email not delivered", { event, errorCode: "dispatch_error" });
  }
}

/** Step 2: enrol the new authenticator. Requires a recent verification with the current one. */
export async function startAuthenticatorReplacementAction(): Promise<
  ActionState<AuthenticatorSetup>
> {
  return runAction("identity.startAuthenticatorReplacement", async () => {
    await requireAuthIdentity();
    const supabase = await createSupabaseServerClient();
    await requireRecentVerification(supabase);

    const { verified, unverified } = await readFactors(supabase);
    if (verified.length === 0) {
      throw new AppError("MFA_REQUIRED", { internalMessage: "No authenticator to replace" });
    }
    // Abandoned or duplicate starts leave unverified factors: discard them.
    for (const factor of unverified) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
      if (error) throw error;
    }

    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      // Friendly names must be unique per account.
      friendlyName: `Authenticator (${stamp} ${randomBytes(2).toString("hex")})`,
      issuer: `CHELTH ${new URL(trustedAppOrigin()).host}`,
    });
    if (error) throw error;
    return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  });
}

/** Steps 3–5: verify the new authenticator, then retire the previous one(s). */
export async function completeAuthenticatorReplacementAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const result = await runAction("identity.completeAuthenticatorReplacement", async () => {
    const input = parseInput(authenticatorReplacementSchema, formDataToObject(formData));
    const identity = await requireAuthIdentity();
    const supabase = await createSupabaseServerClient();

    const before = await readFactors(supabase);
    const target =
      before.unverified.find((factor) => factor.id === input.factorId) ??
      before.verified.find((factor) => factor.id === input.factorId);
    if (!target) {
      // Cancelled, expired or someone else's factor id: start again.
      throw new AppError("AUTH_LINK_INVALID", { internalMessage: "Replacement factor not found" });
    }

    if (target.status === "verified") {
      // Duplicate submit after a successful verification: finish the cleanup,
      // but only within the same recent verification.
      await requireRecentVerification(supabase);
    } else {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: target.id,
        code: input.code,
      });
      if (error) throw error;
    }

    // The session is now AAL2 with the NEW factor: retire every other one.
    const after = await readFactors(supabase);
    for (const factor of after.verified) {
      if (factor.id === target.id) continue;
      const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
      if (error) throw error;
    }

    const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
    if (signOutError) {
      logger.warn("Other sessions not revoked after authenticator replacement", {
        upstreamCode: signOutError.code,
      });
    }

    await recordAndNotify(supabase, identity, "authenticator_replaced");
    return null;
  });
  if (result.ok) redirect("/app/security?notice=authenticator-replaced");
  return result;
}

/** Cancel: discard the unverified new factor. The current authenticator is untouched. */
export async function cancelAuthenticatorReplacementAction(): Promise<void> {
  await runAction("identity.cancelAuthenticatorReplacement", async () => {
    await requireAuthIdentity();
    const supabase = await createSupabaseServerClient();
    const { unverified } = await readFactors(supabase);
    for (const factor of unverified) {
      await supabase.auth.mfa.unenroll({ factorId: factor.id });
    }
    return null;
  });
  redirect("/app/security");
}

/**
 * Removes ONE of several verified authenticators (for example after an
 * interrupted replacement). The last authenticator can never be removed here.
 */
export async function removeAuthenticatorAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const result = await runAction("identity.removeAuthenticator", async () => {
    const input = parseInput(authenticatorRemovalSchema, formDataToObject(formData));
    const identity = await requireAuthIdentity();
    const supabase = await createSupabaseServerClient();
    await requireRecentVerification(supabase);

    const { verified } = await readFactors(supabase);
    if (!verified.some((factor) => factor.id === input.factorId)) {
      throw new AppError("NOT_FOUND", { internalMessage: "Authenticator not found" });
    }
    if (verified.length < 2) throw new AppError("MFA_LAST_AUTHENTICATOR");

    const { error } = await supabase.auth.mfa.unenroll({ factorId: input.factorId });
    if (error) throw error;

    await recordAndNotify(supabase, identity, "authenticator_removed");
    return null;
  });
  if (result.ok) redirect("/app/security?notice=authenticator-removed");
  return result;
}

/** Signs out every other session of this account; this device stays signed in. */
export async function signOutOtherSessionsAction(
  _state: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  const result = await runAction("identity.signOutOtherSessions", async () => {
    await requireAuthIdentity();
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) throw error;
    return null;
  });
  if (result.ok) redirect("/app/security?notice=other-sessions-signed-out");
  return result;
}
