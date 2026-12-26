import type { Metadata } from "next";
import { headers } from "next/headers";

import { InlineActionForm } from "@/components/forms/inline-action-form";
import { RecordNote } from "@/components/reference/record-page";
import { RefChip, RefPanel } from "@/components/reference/locked-reference";
import { EmptyState } from "@/components/ui/empty-state";
import { StepUpNotice } from "@/features/organisations";
import {
  BrandingLogoForm,
  getRecruitmentLogo,
  getRecruitmentPage,
  getRetentionPreview,
  PageSettingsForm,
  RetentionForm,
  setPublishedAction,
} from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import { accentColorIsAccessible } from "@/lib/domain/recruitment";
import { NONCE_HEADER } from "@/lib/security/nonce";

import { PublicLink } from "../_components/public-link";
import { RetentionPreviewPanel } from "../_components/retention-preview";
import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../_components/recruitment-frame";

export const metadata: Metadata = { title: "Page and sharing" };

export default async function SharingPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/recruitment/sharing">) {
  const context = await loadRecruitmentPage((await params).organisationId);
  const { organisationId, can } = context;
  const page = await getRecruitmentPage(organisationId);
  const publishState = can(CAPABILITIES.RECRUITMENT_PUBLISH);
  const retentionState = can(CAPABILITIES.RECRUITMENT_RETENTION_MANAGE);
  const here = recruitmentHref(organisationId, "/sharing");
  const [logo, preview, nonce] = await Promise.all([
    page ? getRecruitmentLogo(organisationId) : null,
    page && retentionState === "granted" ? getRetentionPreview(organisationId) : null,
    headers().then((list) => list.get(NONCE_HEADER) ?? undefined),
  ]);
  const agencyName = context.organisation.name;
  const locale = context.organisation.locale ?? "en-US";
  const accent =
    page?.accent_color && accentColorIsAccessible(page.accent_color)
      ? page.accent_color
      : "#00666c";

  return (
    <RecruitmentFrame
      context={context}
      current="sharing"
      title="Page and sharing"
      description={
        <p>
          Your branded application page, its link and QR code, and how long applicant data is kept.
        </p>
      }
      meta={
        page ? (
          page.is_published ? (
            <RefChip tone="success">Published</RefChip>
          ) : (
            <RefChip tone="neutral">Not published</RefChip>
          )
        ) : undefined
      }
    >
      {!page ? (
        <EmptyState
          title="Recruitment is not set up yet."
          description="Set it up from the Recruitment overview."
        />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-5">
            <RefPanel title="Application page" titleId="page-settings">
              <div className="px-[5px] pt-2 pb-2">
                {publishState === "granted" ? (
                  <PageSettingsForm
                    organisationId={organisationId}
                    page={{
                      publicSlug: page.public_slug,
                      headline: page.headline,
                      introduction: page.introduction,
                      accentColor: page.accent_color,
                      contactEmail: page.contact_email,
                      contactPhone: page.contact_phone,
                      showContact: page.show_contact,
                      privacyNotice: page.privacy_notice,
                      isPublished: page.is_published,
                    }}
                  />
                ) : publishState === "step_up_required" ? (
                  <StepUpNotice returnTo={here}>
                    Editing the application page requires verification with your authenticator app.
                  </StepUpNotice>
                ) : (
                  <RecordNote>
                    Only recruitment administrators can edit the application page.
                  </RecordNote>
                )}
              </div>
            </RefPanel>
            <RefPanel title="Branding" titleId="page-branding">
              <div className="flex flex-col gap-5 px-[5px] pt-2 pb-2">
                {/* Preview of the public header: agency first, Chelth only in the footer. */}
                <style nonce={nonce}>{`.branding-preview{--agency-accent:${accent};}`}</style>
                <section
                  aria-label="Branding preview"
                  className="branding-preview flex flex-col gap-2 rounded-lg border border-[rgba(18,107,103,0.14)] bg-[#f7f9f8] p-4"
                >
                  <div className="flex items-center gap-3">
                    {logo ? (
                      // eslint-disable-next-line @next/next/no-img-element -- authorised same-origin preview
                      <img
                        src={`${recruitmentHref(organisationId, "/sharing/logo")}?v=${logo.version}`}
                        alt=""
                        width={logo.width}
                        height={logo.height}
                        className="h-10 w-auto max-w-[180px] object-contain"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="h-8 w-1.5 rounded-full bg-[var(--agency-accent)]"
                      />
                    )}
                    <span className="font-display text-lg font-semibold text-chelth-navy">
                      {agencyName}
                    </span>
                  </div>
                  <p className="font-display text-xl font-semibold text-chelth-navy">
                    {page.headline ?? `Work with ${agencyName}`}
                  </p>
                  <span
                    aria-hidden="true"
                    className="h-1 w-16 rounded-full bg-[var(--agency-accent)]"
                  />
                </section>
                {publishState === "granted" ? (
                  <BrandingLogoForm
                    organisationId={organisationId}
                    logo={logo}
                    agencyName={agencyName}
                  />
                ) : publishState === "step_up_required" ? (
                  <StepUpNotice returnTo={here}>
                    Changing the logo requires verification with your authenticator app.
                  </StepUpNotice>
                ) : (
                  <RecordNote>Only recruitment administrators can change the logo.</RecordNote>
                )}
              </div>
            </RefPanel>
          </div>
          <div className="flex flex-col gap-5">
            <RefPanel title="Link and QR code" titleId="page-link">
              <div className="flex flex-col gap-4 px-[5px] pt-2 pb-2">
                <PublicLink
                  slug={page.public_slug}
                  published={page.is_published}
                  label="your application page"
                  downloadHref={recruitmentHref(organisationId, "/sharing/qr")}
                />
                {publishState === "granted" ? (
                  <InlineActionForm
                    action={setPublishedAction}
                    fields={{ organisationId, published: page.is_published ? "false" : "true" }}
                    label={page.is_published ? "Unpublish page" : "Publish page"}
                    variant={page.is_published ? "outline" : "primary"}
                  />
                ) : null}
                <RecordNote>
                  Privacy notice version {page.privacy_notice_version}. Publishing needs a privacy
                  notice.
                </RecordNote>
              </div>
            </RefPanel>
            <RefPanel title="Data retention" titleId="retention-settings">
              <div className="flex flex-col gap-3 px-[5px] pt-2 pb-2">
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
                ) : (
                  <RecordNote>
                    Unsuccessful applications are kept {page.retention_unsuccessful_days} days;
                    unfinished drafts {page.retention_draft_days} days.
                  </RecordNote>
                )}
                <RecordNote>
                  The retention period is recorded but not yet applied automatically: delete an
                  unsuccessful applicant&apos;s data from their record. Unfinished drafts are
                  cleared by the cleanup job once it is scheduled. Applications on legal hold are
                  never deleted.
                </RecordNote>
              </div>
            </RefPanel>
            {retentionState !== "not_held" ? (
              <RefPanel title="Retention preview" titleId="retention-preview">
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
            ) : null}
          </div>
        </div>
      )}
    </RecruitmentFrame>
  );
}
