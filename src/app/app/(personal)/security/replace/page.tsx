import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import {
  AuthenticatorReplacement,
  hasRecentMfaVerification,
  listMfaFactors,
} from "@/features/identity";

export const metadata: Metadata = { title: "Replace authenticator" };

/**
 * P0-SEC2: replace the authenticator app. Requires a code from the CURRENT
 * app within the last 10 minutes; otherwise step-up first and come back.
 */
export default async function ReplaceAuthenticatorPage() {
  const [factors, recent] = await Promise.all([listMfaFactors(), hasRecentMfaVerification()]);
  if (factors.length === 0) redirect("/app/security");
  if (!recent) redirect(`/app/security/verify?next=${encodeURIComponent("/app/security/replace")}`);

  return (
    <div className="chelth-locked flex w-full max-w-[760px] flex-col gap-6">
      <PageHeader
        variant="reference"
        title="Replace authenticator"
        description={<p>Move two-step verification to a new phone or authenticator app.</p>}
      />
      <Panel titleId="replace-heading" title={<>New authenticator app</>}>
        <AuthenticatorReplacement />
      </Panel>
    </div>
  );
}
