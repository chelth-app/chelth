import type { Metadata, Route } from "next";
import Link from "next/link";

import { REF_CARD_FROSTED, RefChip } from "@/components/reference/locked-reference";
import { DataTableRegion } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { listDisciplines } from "@/features/credentials";
import { listJobs } from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import {
  EMPLOYMENT_TYPE_LABELS,
  JOB_STATUS_LABELS,
  JOB_STATUS_TONES,
  JOB_STATUSES,
  type JobStatus,
} from "@/lib/domain/recruitment";
import { cn } from "@/lib/utils/cn";

import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../_components/recruitment-frame";

export const metadata: Metadata = { title: "Openings" };

export default async function JobsPage({
  params,
  searchParams,
}: PageProps<"/app/organisations/[organisationId]/recruitment/jobs">) {
  const context = await loadRecruitmentPage((await params).organisationId);
  const { organisationId, organisation, can } = context;
  const raw = await searchParams;
  const status = JOB_STATUSES.find((value) => value === raw.status) as JobStatus | undefined;
  const [jobs, disciplines] = await Promise.all([
    listJobs(organisationId, status ? { status } : {}),
    listDisciplines(),
  ]);
  const roleName = new Map(disciplines.map((discipline) => [discipline.key, discipline.name]));
  const base = recruitmentHref(organisationId, "/jobs");
  const canManage = can(CAPABILITIES.RECRUITMENT_JOBS_MANAGE) === "granted";
  const date = new Intl.DateTimeFormat(organisation.locale ?? "en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  });

  return (
    <RecruitmentFrame
      context={context}
      current="jobs"
      title="Openings"
      description={
        <p>Roles you are recruiting for. Each published opening has its own application link.</p>
      }
      primaryAction={
        canManage ? (
          <Link
            href={recruitmentHref(organisationId, "/jobs/new")}
            className="inline-flex h-11 items-center gap-2.5 rounded-[7px] bg-chelth-teal-dark px-5 text-[15px] font-medium text-white shadow-[0_2px_6px_rgba(0,58,64,0.25)] hover:bg-chelth-teal sm:h-[47px]"
          >
            <span aria-hidden="true" className="text-xl leading-none font-light">
              +
            </span>
            New opening
          </Link>
        ) : undefined
      }
    >
      <nav aria-label="Filter by status" className="flex flex-wrap gap-2">
        {[undefined, ...JOB_STATUSES].map((value) => (
          <Link
            key={value ?? "all"}
            href={(value ? `${base}?status=${value}` : base) as Route}
            aria-current={status === value ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-md border px-3 text-[13px] sm:min-h-9",
              status === value
                ? "border-primary bg-chelth-mint-mist font-semibold text-chelth-navy"
                : "border-chelth-border bg-white text-slate-600 hover:bg-surface-muted",
            )}
          >
            {value ? JOB_STATUS_LABELS[value] : "Current"}
          </Link>
        ))}
      </nav>
      {jobs.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title={status ? "No openings with this status." : "No openings yet."}
          description="Applicants can still send a general application from your application page."
        />
      ) : (
        <div className={cn(REF_CARD_FROSTED, "overflow-hidden")}>
          <DataTableRegion
            aria-label="Openings table"
            className="rounded-none border-0 bg-transparent"
          >
            <table className="w-full min-w-[760px] border-separate border-spacing-0 text-left">
              <thead className="text-[12.5px] font-semibold text-chelth-navy [&_th]:h-[47px] [&_th]:border-b [&_th]:border-chelth-border/55 [&_th]:bg-[color-mix(in_srgb,var(--chelth-mint-mist)_45%,#eef4f8)] [&_th]:px-3">
                <tr>
                  <th scope="col" className="pl-4">
                    Opening
                  </th>
                  <th scope="col">Role</th>
                  <th scope="col">Type</th>
                  <th scope="col">Closes</th>
                  <th scope="col">Applications</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody className="text-[13.5px] text-slate-600 [&_td]:h-[56px] [&_td]:border-b [&_td]:border-chelth-border/45 [&_td]:px-3 [&_th]:border-b [&_th]:border-chelth-border/45 [&_tr:last-child>*]:border-b-0">
                {jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-surface-muted/50">
                    <th scope="row" className="pl-4 font-normal">
                      <Link
                        href={recruitmentHref(organisationId, `/jobs/${job.id}`)}
                        className="text-[14px] font-semibold text-chelth-navy hover:text-primary hover:underline"
                      >
                        {job.title}
                      </Link>
                    </th>
                    <td>
                      {(job.discipline_key && roleName.get(job.discipline_key)) ?? "Any role"}
                    </td>
                    <td>
                      {job.employment_types
                        .map((type) => EMPLOYMENT_TYPE_LABELS[type])
                        .join(", ") || "—"}
                    </td>
                    <td>
                      {job.closes_on ? date.format(new Date(`${job.closes_on}T00:00:00Z`)) : "—"}
                    </td>
                    <td>
                      <Link
                        href={recruitmentHref(organisationId, `/applications?job=${job.id}`)}
                        className="tabular-nums hover:text-primary hover:underline"
                      >
                        {job.applicationCount}
                      </Link>
                    </td>
                    <td>
                      <RefChip tone={JOB_STATUS_TONES[job.status]} className="font-normal">
                        {JOB_STATUS_LABELS[job.status]}
                      </RefChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableRegion>
        </div>
      )}
    </RecruitmentFrame>
  );
}
