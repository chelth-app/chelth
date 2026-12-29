import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { InlineActionForm } from "@/components/forms/inline-action-form";
import { RecordMeta } from "@/components/reference/record-page";
import { RefChip, RefPanel } from "@/components/reference/locked-reference";
import { listDisciplines } from "@/features/credentials";
import { getJob, getRecruitmentPage, JobForm, setJobStatusAction } from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import {
  JOB_STATUS_LABELS,
  JOB_STATUS_TONES,
  JOB_TRANSITION_LABELS,
  JOB_TRANSITIONS,
} from "@/lib/domain/recruitment";

import { PublicLink } from "../../_components/public-link";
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
  const [job, page, disciplines] = await Promise.all([
    getJob(organisationId, jobId),
    getRecruitmentPage(organisationId),
    listDisciplines(),
  ]);
  if (!job) notFound();
  const canManage = can(CAPABILITIES.RECRUITMENT_JOBS_MANAGE) === "granted";
  const editable = canManage && job.status !== "archived";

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
          <RefChip tone={JOB_STATUS_TONES[job.status]}>{JOB_STATUS_LABELS[job.status]}</RefChip>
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
          {canManage && JOB_TRANSITIONS[job.status].length > 0 ? (
            <RefPanel title="Status" titleId="job-status">
              <div className="flex flex-wrap gap-2 px-[5px] pt-2 pb-2">
                {JOB_TRANSITIONS[job.status].map((next) => (
                  <InlineActionForm
                    key={next}
                    action={setJobStatusAction}
                    fields={{ organisationId, jobId: job.id, status: next }}
                    label={JOB_TRANSITION_LABELS[next]}
                    variant={
                      next === "published" ? "primary" : next === "archived" ? "ghost" : "outline"
                    }
                  />
                ))}
              </div>
            </RefPanel>
          ) : null}
          {page && job.status === "published" ? (
            <RefPanel title="Application link" titleId="job-link">
              <div className="px-[5px] pt-2 pb-2">
                <PublicLink
                  slug={page.public_slug}
                  jobSlug={job.slug}
                  published={page.is_published}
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
    </RecruitmentFrame>
  );
}
