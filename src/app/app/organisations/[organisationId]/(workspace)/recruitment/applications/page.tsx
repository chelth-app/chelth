import type { Metadata, Route } from "next";
import Link from "next/link";

import { REF_CARD_FROSTED, RefChip } from "@/components/reference/locked-reference";
import { DataTablePagination, DataTableRegion } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar, FilterField, FilterSelect } from "@/components/ui/filter-bar";
import { Input } from "@/components/ui/input";
import { listDisciplines } from "@/features/credentials";
import {
  applicationFiltersSchema,
  countApplicationsByStatus,
  listApplications,
  listJobs,
  listTeam,
} from "@/features/recruitment";
import {
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUS_TONES,
  APPLICATION_STATUSES,
} from "@/lib/domain/recruitment";
import { cn } from "@/lib/utils/cn";

import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../_components/recruitment-frame";

export const metadata: Metadata = { title: "Applications" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value || undefined;
}

export default async function ApplicationsPage({
  params,
  searchParams,
}: PageProps<"/app/organisations/[organisationId]/recruitment/applications">) {
  const context = await loadRecruitmentPage((await params).organisationId);
  const { organisationId, organisation } = context;
  const raw = await searchParams;
  const filters = applicationFiltersSchema.parse({
    status: first(raw.status),
    job: first(raw.job),
    role: first(raw.role),
    assigned: first(raw.assigned),
    q: first(raw.q),
    after: first(raw.after),
  });

  const [page, counts, jobs, disciplines, team] = await Promise.all([
    listApplications(organisationId, filters),
    countApplicationsByStatus(organisationId),
    listJobs(organisationId, { includeArchived: true }),
    listDisciplines(),
    listTeam(organisationId),
  ]);
  const roleName = new Map(disciplines.map((discipline) => [discipline.key, discipline.name]));
  const memberName = new Map(team.map((member) => [member.profileId, member.displayName]));
  const statuses = APPLICATION_STATUSES;
  const total = statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);

  const base = recruitmentHref(organisationId, "/applications");
  const query = (overrides: Record<string, string | undefined>) => {
    const values = new URLSearchParams();
    const merged = {
      status: filters.status,
      job: filters.job,
      role: filters.role,
      assigned: filters.assigned,
      q: filters.q,
      ...overrides,
    };
    for (const [key, value] of Object.entries(merged)) if (value) values.set(key, value);
    const text = values.toString();
    return (text ? `${base}?${text}` : base) as Route;
  };
  const hasFilters = Boolean(
    filters.status || filters.job || filters.role || filters.assigned || filters.q,
  );
  const dateFormat = new Intl.DateTimeFormat(organisation.locale ?? "en-US", {
    dateStyle: "medium",
  });

  return (
    <RecruitmentFrame
      context={context}
      current="applications"
      title="Applications"
      description={<p>Review applicants, move them through the pipeline and hire.</p>}
    >
      <nav aria-label="Filter by status" className="flex flex-wrap gap-2">
        <Link
          href={query({ status: undefined, after: undefined })}
          aria-current={!filters.status ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-[13px] sm:min-h-9",
            !filters.status
              ? "border-primary bg-chelth-mint-mist font-semibold text-chelth-navy"
              : "border-chelth-border bg-white text-slate-600",
          )}
        >
          All <span className="tabular-nums">{total}</span>
        </Link>
        {statuses.map((status) => (
          <Link
            key={status}
            href={query({ status, after: undefined })}
            aria-current={filters.status === status ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-[13px] sm:min-h-9",
              filters.status === status
                ? "border-primary bg-chelth-mint-mist font-semibold text-chelth-navy"
                : "border-chelth-border bg-white text-slate-600 hover:bg-surface-muted",
            )}
          >
            {APPLICATION_STATUS_LABELS[status]}{" "}
            <span className="tabular-nums">{counts[status] ?? 0}</span>
          </Link>
        ))}
      </nav>

      <FilterBar
        key={JSON.stringify(filters)}
        label="Filter applications"
        resetHref={hasFilters ? base : undefined}
      >
        {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
        <FilterField label="Search" htmlFor="applications-q">
          <Input
            id="applications-q"
            name="q"
            type="search"
            defaultValue={filters.q ?? ""}
            placeholder="Name, email or reference"
            maxLength={80}
          />
        </FilterField>
        <FilterSelect
          id="applications-job"
          name="job"
          label="Opening"
          defaultValue={filters.job ?? ""}
        >
          <option value="">All openings</option>
          <option value="general">General applications</option>
          {jobs.map((job) => (
            <option key={job.id} value={job.id}>
              {job.title}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="applications-role"
          name="role"
          label="Role"
          defaultValue={filters.role ?? ""}
        >
          <option value="">All roles</option>
          {disciplines.map((discipline) => (
            <option key={discipline.key} value={discipline.key}>
              {discipline.name}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          id="applications-assigned"
          name="assigned"
          label="Recruiter"
          defaultValue={filters.assigned ?? ""}
        >
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          <option value="none">Unassigned</option>
          {team.map((member) => (
            <option key={member.profileId} value={member.profileId}>
              {member.displayName ?? "Unnamed member"}
            </option>
          ))}
        </FilterSelect>
      </FilterBar>

      <section aria-labelledby="applications-heading" className="flex flex-col gap-3">
        <h2 id="applications-heading" className="sr-only">
          Applications
        </h2>
        {page.items.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title={
              hasFilters || filters.after
                ? "No applications match these filters."
                : "No applications yet."
            }
            description={
              hasFilters
                ? undefined
                : "Applications appear here when applicants submit them from your application page."
            }
            action={
              hasFilters ? (
                <Link
                  href={base}
                  className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4"
                >
                  Show all applications
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className={cn(REF_CARD_FROSTED, "overflow-hidden")}>
            <DataTableRegion
              aria-label="Applications table"
              className="rounded-none border-0 bg-transparent"
            >
              <table className="w-full min-w-[920px] border-separate border-spacing-0 text-left">
                <thead className="text-[12.5px] leading-4 font-semibold text-chelth-navy [&_th]:h-[47px] [&_th]:border-b [&_th]:border-chelth-border/55 [&_th]:bg-[color-mix(in_srgb,var(--chelth-mint-mist)_45%,#eef4f8)] [&_th]:px-3 [&_th]:font-semibold">
                  <tr>
                    <th scope="col" className="pl-4">
                      Applicant
                    </th>
                    <th scope="col">Role</th>
                    <th scope="col">Opening</th>
                    <th scope="col">Experience</th>
                    <th scope="col">Location</th>
                    <th scope="col">Submitted</th>
                    <th scope="col">Recruiter</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody className="text-[13.5px] leading-[18px] text-slate-600 [&_td]:h-[60px] [&_td]:border-b [&_td]:border-chelth-border/45 [&_td]:px-3 [&_th]:border-b [&_th]:border-chelth-border/45 [&_tr:last-child>*]:border-b-0">
                  {page.items.map((item) => {
                    const name = item.anonymised
                      ? "Data deleted"
                      : `${item.preferredName ?? item.firstName} ${item.lastName}`;
                    return (
                      <tr key={item.id} className="transition-colors hover:bg-surface-muted/50">
                        <th scope="row" className="pl-4 font-normal">
                          <span className="flex flex-col">
                            <Link
                              href={recruitmentHref(organisationId, `/applications/${item.id}`)}
                              className="text-[14px] font-semibold text-chelth-navy hover:text-primary hover:underline hover:underline-offset-4"
                            >
                              {name}
                            </Link>
                            <span className="text-[12px] text-muted-foreground">
                              {item.reference}
                            </span>
                          </span>
                        </th>
                        <td>
                          {(item.disciplineKey && roleName.get(item.disciplineKey)) ??
                            item.otherRole ??
                            "—"}
                        </td>
                        <td>{item.jobTitle ?? "General"}</td>
                        <td>
                          {item.yearsExperience === null ? "—" : `${item.yearsExperience} yrs`}
                        </td>
                        <td>{[item.city, item.region].filter(Boolean).join(", ") || "—"}</td>
                        <td>{dateFormat.format(new Date(item.submittedAt))}</td>
                        <td>
                          {item.assignedRecruiterProfileId
                            ? (memberName.get(item.assignedRecruiterProfileId) ?? "Former member")
                            : "—"}
                        </td>
                        <td>
                          <RefChip
                            tone={APPLICATION_STATUS_TONES[item.status]}
                            className="font-normal"
                          >
                            {APPLICATION_STATUS_LABELS[item.status]}
                          </RefChip>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableRegion>
          </div>
        )}
        <DataTablePagination
          label="Applications pages"
          summary={
            page.items.length > 0
              ? `Showing ${page.items.length} of ${page.total} matching application${page.total === 1 ? "" : "s"}`
              : undefined
          }
          previousHref={filters.after ? query({}) : undefined}
          previousLabel="Back to newest"
          nextHref={page.nextCursor ? query({ after: page.nextCursor }) : undefined}
          nextLabel="Older applications"
        />
      </section>
    </RecruitmentFrame>
  );
}
