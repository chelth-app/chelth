import type { Metadata, Route } from "next";
import Link from "next/link";

import { WorkspaceNavIcon } from "@/components/layout/workspace-nav-icon";
import {
  InitialsAvatar,
  REF_TABLE,
  REF_TEXT,
  RefChip,
  RefKpiCard,
  RefPanel,
  RefPanelAction,
} from "@/components/reference/locked-reference";
import { buttonSizes, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { DataTableRegion } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { listDisciplines } from "@/features/credentials";
import { StepUpNotice } from "@/features/organisations";
import {
  getLatestForm,
  getOverview,
  getRecruitmentPage,
  listOpeningStates,
  SetupRecruitmentForm,
} from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import {
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUS_TONES,
  APPLICATION_STATUSES,
  openingAvailability,
  READINESS_STEP_LABELS,
  type ReadinessStep,
  recruitmentReadiness,
  TERMINAL_STATUSES,
} from "@/lib/domain/recruitment";
import { todayIsoDate } from "@/lib/domain/shifts";
import { cn } from "@/lib/utils/cn";

import { LINK_UNAVAILABLE_MESSAGE, publicApplyUrl } from "./_components/public-link";
import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "./_components/recruitment-frame";

export const metadata: Metadata = { title: "Recruitment" };

const READINESS_ACTIONS: Record<ReadinessStep, string> = {
  form: "Review application form",
  page_configured: "Add page details and privacy notice",
  page_published: "Publish application page",
  opening_accepting: "Publish an opening",
};

const RANGES = [7, 30, 90] as const;

function shiftDate(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export default async function RecruitmentOverviewPage({
  params,
  searchParams,
}: PageProps<"/app/organisations/[organisationId]/recruitment">) {
  const context = await loadRecruitmentPage((await params).organisationId);
  const { organisationId, organisation, can } = context;
  const raw = await searchParams;
  const range = RANGES.find((value) => String(value) === raw.range) ?? 30;
  const to = todayIsoDate();
  const from = shiftDate(to, -(range - 1));

  const page = await getRecruitmentPage(organisationId);
  const publishState = can(CAPABILITIES.RECRUITMENT_PUBLISH);

  if (!page) {
    return (
      <RecruitmentFrame
        context={context}
        current="overview"
        title="Recruitment"
        description={
          <p>Collect applications for {organisation.name} and move applicants to hire.</p>
        }
      >
        <RefPanel title="Get started" titleId="setup-heading">
          <div className="flex flex-col gap-3 px-[5px] pb-1 text-[14px] text-slate-600">
            <p>
              Setting up creates your recruitment page (unpublished), a standard application form
              and default retention settings. Nothing is visible to the public until you publish.
            </p>
            {publishState === "granted" ? (
              <SetupRecruitmentForm organisationId={organisationId} />
            ) : publishState === "step_up_required" ? (
              <StepUpNotice returnTo={recruitmentHref(organisationId)}>
                Setting up recruitment requires verification with your authenticator app.
              </StepUpNotice>
            ) : (
              <p>Ask an agency administrator to set up recruitment.</p>
            )}
          </div>
        </RefPanel>
      </RecruitmentFrame>
    );
  }

  const [overview, disciplines, form, openings] = await Promise.all([
    getOverview(organisationId, from, to),
    listDisciplines(),
    getLatestForm(organisationId),
    listOpeningStates(organisationId),
  ]);
  // P0-REC-UX2: first-time checklist and availability, from persisted state.
  const readiness = recruitmentReadiness({ formReady: form !== null, page, jobs: openings });
  const showChecklist = !readiness.completedOnce;
  const pausedCount = openings.filter(
    (opening) => openingAvailability(opening, page.is_published) === "paused",
  ).length;
  const acceptingCount = openings.filter(
    (opening) => openingAvailability(opening, page.is_published) === "accepting",
  ).length;
  const roleName = new Map(disciplines.map((discipline) => [discipline.key, discipline.name]));
  const pipelineStatuses = APPLICATION_STATUSES.filter(
    (status) => !TERMINAL_STATUSES.includes(status),
  );
  const inPipeline = pipelineStatuses.reduce(
    (sum, status) => sum + (overview.pipeline[status] ?? 0),
    0,
  );
  const pipelineMax = Math.max(
    1,
    ...pipelineStatuses.map((status) => overview.pipeline[status] ?? 0),
  );
  const seriesMax = Math.max(1, ...overview.series.map((point) => point.count));
  const base = recruitmentHref(organisationId);
  const applications = recruitmentHref(organisationId, "/applications");
  const sharing = recruitmentHref(organisationId, "/sharing");
  const locale = organisation.locale ?? "en-US";
  const dayLabel = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const publicUrl = publicApplyUrl(page.public_slug);
  const readinessHref = (step: ReadinessStep): Route =>
    step === "form"
      ? recruitmentHref(organisationId, "/form")
      : step === "opening_accepting"
        ? recruitmentHref(organisationId, openings.length === 0 ? "/jobs/new" : "/jobs")
        : sharing;
  const toReview = overview.pipeline.new ?? 0;
  // Needs attention: only facts the overview already has (no new analytics).
  const attention: { key: string; text: string; href: Route; action: string }[] = [
    // Before first-time setup is complete the checklist says this instead.
    ...(!page.is_published && !showChecklist
      ? [
          {
            key: "unpublished",
            text:
              pausedCount > 0
                ? `Your recruitment page is not published, so applicants cannot apply. ${pausedCount} published ${pausedCount === 1 ? "opening is" : "openings are"} paused.`
                : "Your recruitment page is not published, so applicants cannot apply yet.",
            href: sharing,
            action: "Go to Page and sharing",
          },
        ]
      : []),
    ...(toReview > 0
      ? [
          {
            key: "review",
            text: `${toReview} new ${toReview === 1 ? "application is" : "applications are"} waiting for review.`,
            href: `${applications}?status=new` as Route,
            action: "Review new applications",
          },
        ]
      : []),
    ...(page.is_published && acceptingCount === 0 && !showChecklist
      ? [
          {
            key: "openings",
            text: "No openings are accepting applications. Applicants can still send a general application.",
            href: recruitmentHref(organisationId, "/jobs"),
            action: "Go to Openings",
          },
        ]
      : []),
  ];

  return (
    <RecruitmentFrame
      context={context}
      current="overview"
      title="Recruitment"
      description={<p>Applications, interviews and hires at {organisation.name}.</p>}
      meta={
        page.is_published ? (
          <RefChip tone="success">Recruitment page live</RefChip>
        ) : (
          <RefChip tone="neutral">Recruitment page not published</RefChip>
        )
      }
    >
      <nav aria-label="Date range" className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-slate-600">Showing the last</span>
        {RANGES.map((value) => (
          <Link
            key={value}
            href={`${base}?range=${value}` as Route}
            aria-current={value === range ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-md border px-3 sm:min-h-9",
              value === range
                ? "border-primary bg-chelth-mint-mist font-semibold text-chelth-navy"
                : "border-chelth-border bg-white text-slate-600 hover:bg-surface-muted",
            )}
          >
            {value} days
          </Link>
        ))}
      </nav>

      {showChecklist ? (
        <RefPanel title="Finish setting up recruitment" titleId="readiness-heading">
          <ol
            aria-label="Recruitment setup"
            className="flex flex-col divide-y divide-[rgba(18,107,103,0.10)] px-[5px] pb-1"
          >
            {readiness.steps.map((step, index) => (
              <li
                key={step.key}
                className="flex flex-col gap-1 py-2.5 text-[14px] text-slate-700 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <span className="flex items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold",
                      step.done
                        ? "border-chelth-teal-dark bg-chelth-teal-dark text-white"
                        : "border-chelth-border bg-white text-slate-600",
                    )}
                  >
                    {step.done ? "✓" : index + 1}
                  </span>
                  <span>{READINESS_STEP_LABELS[step.key]}</span>
                  <span className="sr-only">{step.done ? "(done)" : "(to do)"}</span>
                </span>
                {step.done ? (
                  <RefChip
                    tone="success"
                    className="ml-[34px] self-start font-normal sm:ml-0 sm:self-auto"
                  >
                    Done
                  </RefChip>
                ) : (
                  <Link
                    href={readinessHref(step.key)}
                    className="ml-[34px] inline-flex min-h-11 shrink-0 items-center font-medium text-primary underline underline-offset-4 sm:ml-0 sm:min-h-9"
                  >
                    {READINESS_ACTIONS[step.key]}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </RefPanel>
      ) : null}

      {attention.length > 0 ? (
        <section
          aria-labelledby="attention-heading"
          className="flex flex-col gap-2 rounded-xl border border-[rgba(18,107,103,0.14)] bg-white px-4 py-3"
        >
          <h2
            id="attention-heading"
            className="font-display text-[15px] font-semibold text-chelth-navy"
          >
            Needs attention
          </h2>
          <ul className="flex flex-col divide-y divide-[rgba(18,107,103,0.10)]">
            {attention.map((item) => (
              <li
                key={item.key}
                className="flex flex-col gap-1 py-2 text-[14px] text-slate-700 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <span>{item.text}</span>
                <Link
                  href={item.href}
                  className="inline-flex min-h-11 shrink-0 items-center font-medium text-primary underline underline-offset-4 sm:min-h-9"
                >
                  {item.action}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Recruitment summary" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <RefKpiCard
          size="sm"
          label="Received"
          value={overview.received}
          supporting={`In the last ${range} days`}
          glyph="document"
          icon={<WorkspaceNavIcon name="recruitment" strokeWidth={2.4} duotone />}
          tone="teal"
          href={applications}
        />
        <RefKpiCard
          size="sm"
          label="In Progress"
          value={inPipeline}
          supporting="Not yet decided"
          glyph="people"
          tone="info"
        />
        <RefKpiCard
          size="sm"
          label="Interviews"
          value={overview.interviewsUpcoming}
          supporting="Scheduled ahead"
          glyph="calendar"
          tone="warning"
          href={`${applications}?status=interview` as Route}
        />
        <RefKpiCard
          size="sm"
          label="Hired"
          value={overview.hiredInRange}
          supporting={`In the last ${range} days`}
          glyph="people"
          tone="teal"
          href={`${applications}?status=hired` as Route}
        />
      </section>

      <div className="grid gap-5 xl:grid-cols-2">
        <RefPanel
          title="Pipeline"
          titleId="pipeline-heading"
          action={<RefPanelAction href={applications}>View applications</RefPanelAction>}
        >
          <ul className="flex flex-col gap-2 px-[5px] pt-2 pb-1">
            {pipelineStatuses.map((status) => {
              const count = overview.pipeline[status] ?? 0;
              return (
                <li key={status}>
                  <Link
                    href={`${applications}?status=${status}` as Route}
                    className={cn(
                      REF_TEXT.legend,
                      "grid min-h-11 grid-cols-[150px_1fr_40px] items-center gap-3 rounded-md px-1 hover:bg-surface-muted",
                    )}
                  >
                    <span>{APPLICATION_STATUS_LABELS[status]}</span>
                    <svg
                      viewBox="0 0 100 8"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                      className="h-2 w-full"
                    >
                      <rect width="100" height="8" rx="4" className="fill-[#e8f1ef]" />
                      <rect
                        width={(count / pipelineMax) * 100}
                        height="8"
                        rx="4"
                        className="fill-chelth-teal"
                      />
                    </svg>
                    <span className="text-right font-semibold text-chelth-navy tabular-nums">
                      {count}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </RefPanel>

        <RefPanel title={`Applications received, last ${range} days`} titleId="series-heading">
          <div className="px-[5px] pt-3 pb-1">
            <svg
              viewBox={`0 0 ${overview.series.length * 10} 60`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`${overview.received} applications received in the last ${range} days`}
              className="h-32 w-full"
            >
              {overview.series.map((point, index) => {
                const height = (point.count / seriesMax) * 56;
                return (
                  <rect
                    key={point.day}
                    x={index * 10 + 1.5}
                    y={60 - height}
                    width={7}
                    height={height}
                    rx={1.5}
                    className="fill-chelth-teal/80"
                  >
                    <title>{`${point.day}: ${point.count}`}</title>
                  </rect>
                );
              })}
            </svg>
            <p className="mt-2 flex justify-between text-[12px] text-slate-600">
              <span>{dayLabel(from)}</span>
              <span>{dayLabel(to)}</span>
            </p>
          </div>
        </RefPanel>
      </div>

      <RefPanel
        title="Recent applications"
        titleId="recent-heading"
        action={<RefPanelAction href={applications}>View all</RefPanelAction>}
      >
        {overview.recent.length === 0 ? (
          <div className="px-[5px] pt-2 pb-1">
            <EmptyState
              headingLevel={3}
              title="No applications yet."
              description={
                page.is_published
                  ? "Share your recruitment page link to start receiving applications."
                  : "Publish your recruitment page to start receiving applications."
              }
              action={
                page.is_published && publicUrl ? (
                  <span className="flex flex-wrap items-center justify-center gap-2">
                    <CopyButton value={publicUrl} label="Copy link" copiedLabel="Link copied" />
                    <Link
                      href={sharing}
                      className={cn(
                        "inline-flex items-center rounded-md font-medium",
                        buttonVariants.outline,
                        buttonSizes.sm,
                      )}
                    >
                      Link and QR code
                    </Link>
                  </span>
                ) : page.is_published ? (
                  <span className="text-sm text-slate-600">{LINK_UNAVAILABLE_MESSAGE}</span>
                ) : (
                  <Link
                    href={sharing}
                    className={cn(
                      "inline-flex items-center rounded-md font-medium",
                      buttonVariants.primary,
                      buttonSizes.md,
                    )}
                  >
                    Set up and publish your page
                  </Link>
                )
              }
            />
          </div>
        ) : (
          <DataTableRegion
            aria-label="Recent applications table"
            className="mt-1 rounded-none border-0 bg-transparent"
          >
            <table
              className={cn(
                REF_TABLE,
                "min-w-[640px] text-[13.5px] [&_td]:h-12 [&_th]:text-[12.5px] [&_th]:text-chelth-navy",
              )}
            >
              <thead>
                <tr>
                  <th scope="col">Applicant</th>
                  <th scope="col">Role</th>
                  <th scope="col">Opening</th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody className="text-slate-600">
                {overview.recent.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span className="flex items-center gap-2.5">
                        <InitialsAvatar name={`${row.first_name} ${row.last_name}`} />
                        <Link
                          href={recruitmentHref(organisationId, `/applications/${row.id}`)}
                          className="font-semibold text-chelth-navy hover:text-primary hover:underline"
                        >
                          {row.first_name} {row.last_name}
                        </Link>
                      </span>
                    </td>
                    <td>
                      {(row.discipline_key && roleName.get(row.discipline_key)) ??
                        row.other_role ??
                        "—"}
                    </td>
                    <td>{row.job_title ?? "General application"}</td>
                    <td>
                      {new Intl.DateTimeFormat(locale, {
                        dateStyle: "medium",
                      }).format(new Date(row.submitted_at))}
                    </td>
                    <td>
                      <RefChip tone={APPLICATION_STATUS_TONES[row.status]} className="font-normal">
                        {APPLICATION_STATUS_LABELS[row.status]}
                      </RefChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableRegion>
        )}
      </RefPanel>
    </RecruitmentFrame>
  );
}
