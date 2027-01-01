import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import {
  AuthenticatorList,
  listMfaFactors,
  MfaEnrollment,
  ResetPasswordForm,
  SignOutOtherSessions,
} from "@/features/identity";
import { getAssurance } from "@/lib/auth/session";
import { getSafeRedirectPath } from "@/lib/security/safe-redirect";

export const metadata: Metadata = { title: "Security" };

const NOTICES: Record<string, string> = {
  "mfa-enabled": "Your authenticator app is set up and this session is verified.",
  "authenticator-replaced":
    "Your new authenticator app is set up. The previous one no longer works and your other devices were signed out.",
  "authenticator-removed": "The authenticator app was removed.",
  "password-updated": "Your password was updated.",
  "other-sessions-signed-out": "Your other devices were signed out.",
};

const LINK_BUTTON =
  "inline-flex min-h-11 w-fit items-center rounded-[8px] border border-[rgba(0,90,96,0.35)] bg-white px-4 text-sm font-semibold text-chelth-navy shadow-[0_1px_2px_rgba(13,47,66,0.05)] hover:border-chelth-teal-dark hover:bg-[#f4fbf9]";

function addedOn(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
}

/**
 * P0-SEC2: account security. Authenticators belong to the account, so the
 * same settings apply in every organisation the person belongs to.
 */
export default async function SecurityPage({ searchParams }: PageProps<"/app/security">) {
  const [factors, assurance, { next, notice }] = await Promise.all([
    listMfaFactors(),
    getAssurance(),
    searchParams,
  ]);
  const safeNext = typeof next === "string" ? getSafeRedirectPath(next, "/app") : undefined;
  const noticeText = typeof notice === "string" ? NOTICES[notice] : undefined;
  const verified = assurance.current === "aal2";
  const hasAuthenticator = factors.length > 0;
  const verifyHref = (returnTo: string) =>
    `/app/security/verify?next=${encodeURIComponent(returnTo)}` as const;

  return (
    // Purposeful width (P0-E8-A1.3): left-aligned 760 px column, locked panel.
    <div className="chelth-locked flex w-full max-w-[760px] flex-col gap-6">
      <PageHeader
        variant="reference"
        title="Security"
        description={
          <p>
            Your sign-in and authenticator app apply to your whole CHELTH account, in every
            organization you belong to.
          </p>
        }
      />

      {noticeText ? (
        <p
          role="status"
          className="rounded-[12px] border border-[rgba(18,107,103,0.12)] bg-[linear-gradient(180deg,#f6fbfa,#eef7f4)] px-4 py-3 text-sm font-medium text-chelth-navy"
        >
          {noticeText}
        </p>
      ) : null}

      <Panel titleId="mfa-heading" title={<>Authenticator app</>}>
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          Two-step verification:{" "}
          {hasAuthenticator ? (
            <StatusChip tone="success">On</StatusChip>
          ) : (
            <StatusChip tone="warning">Not set up</StatusChip>
          )}
          <span className="text-slate-400" aria-hidden="true">
            ·
          </span>
          This session:{" "}
          {verified ? (
            <StatusChip tone="success">Verified with authenticator</StatusChip>
          ) : (
            <StatusChip tone="neutral">Password only</StatusChip>
          )}
        </p>
        {hasAuthenticator ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-slate-600">
              Administration in CHELTH requires a code from your authenticator app.
            </p>
            {factors.length > 1 ? (
              <p className="rounded-[10px] bg-[#fff8eb] px-3 py-2.5 text-sm text-slate-700">
                Your account has more than one authenticator app. If you replaced your device,
                remove the one you no longer use.
              </p>
            ) : null}
            <AuthenticatorList
              factors={factors.map((factor, index) => ({
                id: factor.id,
                label: factors.length > 1 ? `Authenticator app ${index + 1}` : "Authenticator app",
                addedOn: addedOn(factor.createdAt),
              }))}
            />
            <div className="flex flex-wrap gap-3">
              <Link href="/app/security/replace" className={LINK_BUTTON}>
                Replace authenticator
              </Link>
              {!verified ? (
                <Link href={verifyHref(safeNext ?? "/app/security")} className={LINK_BUTTON}>
                  Verify this session
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <MfaEnrollment next={safeNext} />
        )}
      </Panel>

      <Panel titleId="password-heading" title={<>Password</>}>
        {hasAuthenticator && !verified ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-slate-600">
              Verify this session with your authenticator app before changing your password.
            </p>
            <Link href={verifyHref("/app/security")} className={LINK_BUTTON}>
              Verify this session
            </Link>
          </div>
        ) : (
          <div className="max-w-sm">
            <ResetPasswordForm mode="change" />
          </div>
        )}
      </Panel>

      <Panel titleId="sessions-heading" title={<>Signed-in devices</>}>
        <p className="text-sm text-slate-600">
          Sign out everywhere except this device, for example after using a shared computer or
          losing a phone.
        </p>
        <SignOutOtherSessions />
      </Panel>

      <Panel titleId="recovery-heading" title={<>If you lose your authenticator</>}>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-slate-700">
          <li>
            Getting a new phone? Replace your authenticator while you still have the old one: choose{" "}
            <span className="font-semibold">Replace authenticator</span> above.
          </li>
          <li>
            If you can no longer get codes, you can still sign in with your password and use CHELTH
            for everyday work. Administration stays locked until your authenticator is reset.
          </li>
          <li>
            To have it reset, contact your organization administrator or the CHELTH team. They will
            confirm your identity before anything changes, and you will set up a new authenticator
            afterwards.
          </li>
        </ul>
      </Panel>
    </div>
  );
}
