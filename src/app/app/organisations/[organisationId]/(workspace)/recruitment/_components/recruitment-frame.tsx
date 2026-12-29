import type { Route } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { ResponsiveSectionTabs } from "@/components/ui/responsive-section-tabs";
import {
  loadOrganisationPage,
  type OrganisationPageContext,
  requireCapabilityOrNotFound,
} from "@/features/organisations";
import { CAPABILITIES, type CapabilityKey } from "@/lib/authz";

export type RecruitmentArea =
  "overview" | "applications" | "jobs" | "form" | "sharing" | "settings";

/**
 * Recruitment is an AGENCY workspace area gated by recruitment.view (a UI
 * hint: every query is filtered by RLS and every action re-checks the
 * capability in the database). Facilities get a 404.
 */
export async function loadRecruitmentPage(
  organisationId: string,
  capability: CapabilityKey = CAPABILITIES.RECRUITMENT_VIEW,
): Promise<OrganisationPageContext> {
  const context = await loadOrganisationPage(organisationId);
  if (context.organisation.type !== "agency") notFound();
  requireCapabilityOrNotFound(context, CAPABILITIES.RECRUITMENT_VIEW);
  if (capability !== CAPABILITIES.RECRUITMENT_VIEW)
    requireCapabilityOrNotFound(context, capability);
  return context;
}

export function recruitmentHref(organisationId: string, rest = ""): Route {
  return `/app/organisations/${organisationId}/recruitment${rest}` as Route;
}

export function RecruitmentFrame({
  context,
  current,
  title,
  description,
  primaryAction,
  back,
  meta,
  leading,
  children,
}: {
  context: OrganisationPageContext;
  current: RecruitmentArea | null;
  title: ReactNode;
  description?: ReactNode;
  primaryAction?: ReactNode;
  back?: ReactNode;
  meta?: ReactNode;
  /** Optional identity visual beside the title (e.g. an applicant's initials). */
  leading?: ReactNode;
  children: ReactNode;
}) {
  const { organisationId, can } = context;
  const held = (capability: CapabilityKey) => can(capability) !== "not_held";
  const tabs = [
    { key: "overview", label: "Overview", path: "", show: true },
    { key: "applications", label: "Applications", path: "/applications", show: true },
    { key: "jobs", label: "Openings", path: "/jobs", show: true },
    {
      key: "form",
      label: "Application form",
      path: "/form",
      show: held(CAPABILITIES.RECRUITMENT_FORMS_MANAGE),
    },
    {
      key: "sharing",
      label: "Page and sharing",
      path: "/sharing",
      show: true,
    },
    {
      // Retention and legal settings live apart from branding (UX1): changing
      // a logo never involves the retention controls.
      key: "settings",
      label: "Settings",
      path: "/settings",
      show: held(CAPABILITIES.RECRUITMENT_RETENTION_MANAGE),
    },
  ] as const;
  return (
    <div className="chelth-locked flex flex-col gap-5">
      {leading ? (
        <div className="flex flex-col gap-3">
          {back ? <div className="text-sm">{back}</div> : null}
          <div className="flex items-start gap-4">
            <div className="hidden pt-1 sm:block">{leading}</div>
            <PageHeader
              variant="reference"
              title={title}
              description={description}
              primaryAction={primaryAction}
              meta={meta}
              className="min-w-0 flex-1"
            />
          </div>
        </div>
      ) : (
        <PageHeader
          variant="reference"
          title={title}
          description={description}
          primaryAction={primaryAction}
          back={back}
          meta={meta}
        />
      )}
      {current ? (
        <ResponsiveSectionTabs
          label="Recruitment"
          primaryCount={2}
          tabs={tabs
            .filter((tab) => tab.show)
            .map((tab) => ({
              label: tab.label,
              href: recruitmentHref(organisationId, tab.path),
              current: tab.key === current,
            }))}
        />
      ) : null}
      {children}
    </div>
  );
}
