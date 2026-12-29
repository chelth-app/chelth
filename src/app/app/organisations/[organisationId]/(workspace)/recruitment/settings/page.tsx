import type { Metadata } from "next";

import { RecordNote } from "@/components/reference/record-page";
import { RefPanel } from "@/components/reference/locked-reference";
import { EmptyState } from "@/components/ui/empty-state";
import { StepUpNotice } from "@/features/organisations";
import { getRecruitmentPage, getRetentionPreview, RetentionForm } from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";

import { RetentionPreviewPanel } from "../_components/retention-preview";
import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../_components/recruitment-frame";

export const metadata: Metadata = { title: "Recruitment settings" };

/**
 * Recruitment settings (UX1): the retention controls and preview, moved out
 * of Page and sharing. Same capability (recruitment.retention.manage), same
 * AAL2 step-up, same server action and database checks as before: only the
 * page they appear on changed. Members without the capability get a 404,
 * like every other gated recruitment area.
 */
export default async function RecruitmentSettingsPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/recruitment/settings">) {
  const context = await loadRecruitmentPage(
    (await params).organisationId,
    CAPABILITIES.RECRUITMENT_RETENTION_MANAGE,
  );
  const { organisationId, can } = context;
  const page = await getRecruitmentPage(organisationId);
  const retentionState = can(CAPABILITIES.RECRUITMENT_RETENTION_MANAGE);
  const here = recruitmentHref(organisationId, "/settings");
  const preview =
    page && retentionState === "granted" ? await getRetentionPreview(organisationId) : null;
  const locale = context.organisation.locale ?? "en-US";

  return (
    <RecruitmentFrame
      context={context}
      current="settings"
      title="Recruitment settings"
      description={
        <p>How long applicant data is kept. Changes here are restricted and recorded.</p>
      }
    >
      {!page ? (
        <EmptyState
          title="Recruitment is not set up yet."
          description="Set it up from the Recruitment overview."
        />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
          <RefPanel title="Data retention" titleId="retention-settings" className="self-start">
            <div className="flex flex-col gap-4 px-[5px] pt-2 pb-2">
              {retentionState === "granted" ? (
                <RetentionForm
                  organisationId={organisationId}
                  unsuccessfulDays={page.retention_unsuccessful_days}
                  draftDays={page.retention_draft_days}
                />
              ) : retentionState === "step_up_required" ? (
                <StepUpNotice returnTo={here}>
                  Changing retention requires verification with your authenticator app.
                </StepUpNotice>
              ) : null}
              <RecordNote>
                The retention period is recorded but not yet applied automatically: delete an
                unsuccessful applicant&apos;s data from their record. Unfinished drafts are cleared
                by the cleanup job once it is scheduled. Applications on legal hold are never
                deleted.
              </RecordNote>
            </div>
          </RefPanel>
          <RefPanel title="Retention preview" titleId="retention-preview" className="self-start">
            <div className="flex flex-col gap-3 px-[5px] pt-2 pb-2">
              {preview ? (
                <RetentionPreviewPanel preview={preview} locale={locale} />
              ) : retentionState === "step_up_required" ? (
                <StepUpNotice returnTo={here}>
                  The retention preview requires verification with your authenticator app.
                </StepUpNotice>
              ) : (
                <RecordNote>The retention preview is not available right now.</RecordNote>
              )}
            </div>
          </RefPanel>
        </div>
      )}
    </RecruitmentFrame>
  );
}
