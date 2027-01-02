import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { InlineActionForm } from "@/components/forms/inline-action-form";
import { RecordMeta } from "@/components/reference/record-page";
import { RefChip, RefPanel } from "@/components/reference/locked-reference";
import { listDisciplines } from "@/features/credentials";
import {
  getJob,
  getLatestForm,
  getRecruitmentPage,
  JobForm,
  OpeningEditorProvider,
  PublishOpeningControl,
  setJobStatusAction,
} from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import {
  JOB_STATUS_LABELS,
  JOB_TRANSITION_LABELS,
  JOB_TRANSITIONS,
  OPENING_AVAILABILITY_LABELS,
  OPENING_AVAILABILITY_TONES,
  openingAvailability,
  openingPublishBlockers,
} from "@/lib/domain/recruitment";
import { todayIsoDate } from "@/lib/domain/shifts";

import { PublicLink, publicApplyUrl } from "../../_components/public-link";
import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../../_components/recruitment-frame";

export const metadata: Metadata = { title: "Opening" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function JobPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/recruitment/jobs/[jobId]">) {
  const { organisationId: rawOrganisationId, jobId } = await params;
  if (!UUID.test(jobId)) notFound();
  const context = await loadRecruitmentPage(rawOrganisationId);
  const { organisationId, organisation, can } = context;
  const [job, page, form, disciplines] = await Promise.all([
    getJob(organisationId, jobId),
    getRecruitmentPage(organisationId),
    getLatestForm(organisationId),
    listDisciplines(),
  ]);
  if (!job) notFound();
  const canManage = can(CAPABILITIES.RECRUITMENT_JOBS_MANAGE) === "granted";
  const editable = canManage && job.status !== "archived";
  // P0-REC-UX2: what applicants experience, apart from the lifecycle status.
  const availability = openingAvailability(job, page?.is_published ?? false);
  const blockers = openingPublishBlockers({
    page,
    formReady: form !== null,
    closesOn: job.closes_on,
    today: todayIsoDate(),
  });
  const canManagePage = can(CAPABILITIES.RECRUITMENT_PUBLISH) !== "not_held";
  const pageSetupHref = `${recruitmentHref(organisationId, "/sharing")}?opening=${job.id}` as Route;
  const formHref = `${recruitmentHref(organisationId, "/form")}?opening=${job.id}` as Route;

  return (
    <RecruitmentFrame
      context={context}
      current={null}
      title={job.title}
      back={
        <Link
          href={recruitmentHref(organisationId, "/jobs")}
          className="text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Openings
        </Link>
      }
      meta={
        <span className="flex flex-wrap items-center gap-3">
          <RefChip tone={OPENING_AVAILABILITY_TONES[availability]}>
            {OPENING_AVAILABILITY_LABELS[availability]}
          </RefChip>
          <RecordMeta>
            <Link
              href={recruitmentHref(organisationId, `/applications?job=${job.id}`)}
              className="underline underline-offset-4"
            >
              View applications
            </Link>
          </RecordMeta>
        </span>
      }
    >
      <OpeningEditorProvider>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <RefPanel title="Opening details" titleId="job-details">
            <div className="px-[5px] pt-2 pb-2">
              {editable ? (
                <JobForm
                  organisationId={organisationId}
                  disciplines={disciplines}
                  defaultCurrency={organisation.locale === "en-GB" ? "GBP" : "USD"}
                  job={{
                    id: job.id,
                    slug: job.slug,
                    title: job.title,
                    disciplineKey: job.discipline_key,
                    employmentTypes: job.employment_types,
                    description: job.description,
                    requiredExperience: job.required_experience,
                    qualifications: job.qualifications,
                    locations: job.locations,
                    shiftPreferences: job.shift_preferences,
                    compensationMin: job.compensation_min,
                    compensationMax: job.compensation_max,
                    compensationCurrency: job.compensation_currency,
                    compensationPeriod: job.compensation_period,
                    closesOn: job.closes_on,
                    status: job.status,
                  }}
                />
              ) : (
                <p className="text-sm whitespace-pre-line text-slate-700">
                  {job.description ?? "No description."}
                </p>
              )}
            </div>
          </RefPanel>
          <div className="flex flex-col gap-5">
            <RefPanel title="Status" titleId="job-status">
              <div className="flex flex-col gap-3 px-[5px] pt-2 pb-2">
                <p className="text-[13.5px] text-slate-600">
                  Opening status:{" "}
                  <span className="font-semibold text-chelth-navy">
                    {JOB_STATUS_LABELS[job.status]}
                  </span>
                </p>
                {canManage && JOB_TRANSITIONS[job.status].length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {JOB_TRANSITIONS[job.status].map((next) =>
                      next === "published" ? (
                        <PublishOpeningControl
                          key={next}
                          organisationId={organisationId}
                          jobId={job.id}
                          jobTitle={job.title}
                          label={job.status === "closed" ? "Reopen" : JOB_TRANSITION_LABELS[next]}
                          publicUrl={page ? publicApplyUrl(page.public_slug, job.slug) : null}
                          blockers={blockers}
                          canManagePage={canManagePage}
                          pageSetupHref={pageSetupHref}
                          formHref={formHref}
                        />
                      ) : (
                        <InlineActionForm
                          key={next}
                          action={setJobStatusAction}
                          fields={{ organisationId, jobId: job.id, status: next }}
                          label={JOB_TRANSITION_LABELS[next]}
                          variant={next === "archived" ? "ghost" : "outline"}
                        />
                      ),
                    )}
                  </div>
                ) : null}
              </div>
            </RefPanel>
            {page && job.status === "published" ? (
              <RefPanel title="Application link" titleId="job-link">
                <div className="px-[5px] pt-2 pb-2">
                  <PublicLink
                    slug={page.public_slug}
                    jobSlug={job.slug}
                    available={availability === "accepting"}
                    unavailable={
                      availability === "paused" ? (
                        <p>
                          Applications are paused because your application page is not published.{" "}
                          {canManagePage ? (
                            <Link
                              href={pageSetupHref}
                              className="font-medium underline underline-offset-4"
                            >
                              Go to application page setup
                            </Link>
                          ) : (
                            "Ask an agency administrator to publish it."
                          )}
                        </p>
                      ) : (
                        <p>
                          The closing date has passed, so this opening no longer accepts
                          applications.
                        </p>
                      )
                    }
                    label={job.title}
                    downloadHref={
                      recruitmentHref(organisationId, `/sharing/qr?job=${job.slug}`) as Route
                    }
                  />
                </div>
              </RefPanel>
            ) : null}
          </div>
        </div>
      </OpeningEditorProvider>
    </RecruitmentFrame>
  );
}
