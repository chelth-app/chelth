import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { InlineActionForm } from "@/components/forms/inline-action-form";
import { RecordNote } from "@/components/reference/record-page";
import { RefChip, RefPanel } from "@/components/reference/locked-reference";
import { EmptyState } from "@/components/ui/empty-state";
import { CollapsiblePanel } from "@/components/ui/mobile-disclosure";
import { StepUpNotice } from "@/features/organisations";
import {
  BrandingLogoForm,
  getRecruitmentLogo,
  getRecruitmentPage,
  listOpeningStates,
  PageSettingsForm,
  setPublishedAction,
  UnpublishPageControl,
} from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import { accentColorIsAccessible, openingAvailability } from "@/lib/domain/recruitment";
import { NONCE_HEADER } from "@/lib/security/nonce";

import { PublicLink } from "../_components/public-link";
import { loadReturnOpening, ReturnToOpening } from "../_components/return-to-opening";
import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../_components/recruitment-frame";

export const metadata: Metadata = { title: "Page and sharing" };

/**
 * Page and sharing (UX1): publication status and the shareable link first,
 * then the page's content and branding. Retention and legal controls live
 * in Recruitment › Settings, so changing a logo never involves them.
 */
export default async function SharingPage({
  params,
  searchParams,
}: PageProps<"/app/organisations/[organisationId]/recruitment/sharing">) {
  const context = await loadRecruitmentPage((await params).organisationId);
  const { organisationId, can } = context;
  const [page, openings, returnOpening] = await Promise.all([
    getRecruitmentPage(organisationId),
    listOpeningStates(organisationId),
    loadReturnOpening(organisationId, (await searchParams).opening),
  ]);
  // Openings that accept applications now and would pause on unpublishing.
  const acceptingCount = openings.filter(
    (opening) => openingAvailability(opening, true) === "accepting",
  ).length;
  const publishState = can(CAPABILITIES.RECRUITMENT_PUBLISH);
  const retentionHeld = can(CAPABILITIES.RECRUITMENT_RETENTION_MANAGE) !== "not_held";
  const here = recruitmentHref(organisationId, "/sharing");
  const [logo, nonce] = await Promise.all([
    page ? getRecruitmentLogo(organisationId) : null,
    headers().then((list) => list.get(NONCE_HEADER) ?? undefined),
  ]);
  const agencyName = context.organisation.name;
  const colourWord = context.organisation.locale === "en-GB" ? "colour" : "color";
  const accentUsable = page?.accent_color ? accentColorIsAccessible(page.accent_color) : true;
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
        <p>Your agency&apos;s recruitment page, its link and QR code, and its branding.</p>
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
        <div className="flex flex-col gap-5">
          {returnOpening ? (
            <ReturnToOpening
              organisationId={organisationId}
              opening={returnOpening}
              message={
                page.is_published
                  ? `Your application page is published. You can now publish “${returnOpening.title}”.`
                  : `You came here to publish “${returnOpening.title}”. Publish this page first, then return to the opening.`
              }
            />
          ) : null}
          <RefPanel title="Link and QR code" titleId="page-link">
            <div className="flex flex-col gap-4 px-[5px] pt-2 pb-2">
              <p className="text-[14px] text-slate-700">
                {page.is_published
                  ? "Your recruitment page is live. Share the link or QR code on social media, in messages, by email or on printed flyers."
                  : "Your recruitment page is not published, so applicants cannot see it yet. Add a privacy notice, then publish when you are ready."}
              </p>
              <PublicLink
                slug={page.public_slug}
                available={page.is_published}
                unavailable={
                  <p>
                    {page.privacy_notice
                      ? "Your page is not published. Publish it below when you are ready."
                      : "Add an applicant privacy notice in Page details, save, then publish the page."}
                  </p>
                }
                label="your recruitment page"
                downloadHref={recruitmentHref(organisationId, "/sharing/qr")}
              />
              <div className="flex flex-col gap-2 border-t border-[rgba(18,107,103,0.10)] pt-4">
                {publishState === "granted" ? (
                  page.is_published ? (
                    <UnpublishPageControl
                      organisationId={organisationId}
                      affected={acceptingCount}
                    />
                  ) : (
                    <InlineActionForm
                      action={setPublishedAction}
                      fields={{ organisationId, published: "true" }}
                      label="Publish page"
                      variant="primary"
                      buttonClassName="self-start"
                    />
                  )
                ) : null}
                <RecordNote>
                  Privacy notice version {page.privacy_notice_version}. Publishing needs a privacy
                  notice.
                </RecordNote>
              </div>
            </div>
          </RefPanel>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
            <RefPanel title="Page details" titleId="page-settings">
              <div className="px-[5px] pt-2 pb-2">
                {publishState === "granted" ? (
                  <PageSettingsForm
                    organisationId={organisationId}
                    colourWord={colourWord}
                    privacyVersion={page.privacy_notice_version}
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
                    Editing the recruitment page requires verification with your authenticator app.
                  </StepUpNotice>
                ) : (
                  <RecordNote>
                    Only recruitment administrators can edit the recruitment page.
                  </RecordNote>
                )}
              </div>
            </RefPanel>
            <CollapsiblePanel
              title="Branding"
              titleId="page-branding"
              className="self-start"
              defaultOpen={!logo}
              summary={
                logo
                  ? `Logo uploaded${page.accent_color ? ` · accent ${colourWord} ${page.accent_color}` : ""}.`
                  : `No logo yet. Your agency name is shown instead.`
              }
            >
              <div className="flex flex-col gap-5 px-[5px] pt-2 pb-2">
                {/* Preview of the public header: agency first, Chelth only in the footer. */}
                <style nonce={nonce}>{`.branding-preview{--agency-accent:${accent};}`}</style>
                <section
                  aria-label="Branding preview"
                  className="branding-preview flex flex-col gap-3 overflow-hidden rounded-lg border border-[rgba(18,107,103,0.14)] bg-white"
                >
                  <span aria-hidden="true" className="h-1 w-full bg-[var(--agency-accent)]" />
                  <div className="flex min-w-0 items-center gap-3 px-4">
                    {logo ? (
                      // eslint-disable-next-line @next/next/no-img-element -- authorised same-origin preview
                      <img
                        src={`${recruitmentHref(organisationId, "/sharing/logo")}?v=${logo.version}`}
                        alt=""
                        width={logo.width}
                        height={logo.height}
                        className="h-10 w-auto max-w-[160px] shrink-0 object-contain"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="inline-flex size-10 shrink-0 items-center justify-center rounded-md bg-[var(--agency-accent)] font-display text-base font-bold text-white"
                      >
                        {agencyName.trim().charAt(0).toUpperCase() || "A"}
                      </span>
                    )}
                    {/* As on the public page: with a logo the name is not printed twice. */}
                    <span
                      className={
                        logo
                          ? "sr-only"
                          : "min-w-0 font-display text-[15px] leading-5 font-semibold break-words text-chelth-navy"
                      }
                    >
                      {agencyName}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1 px-4 pb-4">
                    <span className="text-[11.5px] font-semibold tracking-[0.08em] text-slate-600 uppercase">
                      Careers
                    </span>
                    <p className="font-display text-lg leading-6 font-semibold break-words text-chelth-navy">
                      {page.headline ?? `Work with ${agencyName}`}
                    </p>
                  </div>
                </section>
                {!accentUsable ? (
                  <RecordNote>
                    Your saved accent {colourWord} would make white text hard to read, so the public
                    page uses Chelth teal for buttons. Your saved {colourWord} is unchanged.
                  </RecordNote>
                ) : null}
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
            </CollapsiblePanel>
          </div>
          {retentionHeld ? (
            <p className="text-[13px] text-slate-600">
              How long applicant data is kept is managed in{" "}
              <Link
                href={recruitmentHref(organisationId, "/settings") as Route}
                className="font-medium text-primary underline underline-offset-4"
              >
                Recruitment settings
              </Link>
              .
            </p>
          ) : (
            <p className="text-[13px] text-slate-600">
              Unsuccessful applications are kept {page.retention_unsuccessful_days} days; unfinished
              drafts {page.retention_draft_days} days.
            </p>
          )}
        </div>
      )}
    </RecruitmentFrame>
  );
}
