import type { Route } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { SectionTabs } from "@/components/ui/section-tabs";
import {
  loadOrganisationPage,
  type OrganisationPageContext,
  requireCapabilityOrNotFound,
} from "@/features/organisations";
import { CAPABILITIES, type CapabilityKey } from "@/lib/authz";

export type RecruitmentArea = "overview" | "applications" | "jobs" | "form" | "sharing";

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
  children,
}: {
  context: OrganisationPageContext;
  current: RecruitmentArea | null;
  title: ReactNode;
  description?: ReactNode;
  primaryAction?: ReactNode;
  back?: ReactNode;
  meta?: ReactNode;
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
  ] as const;
  return (
    <div className="chelth-locked flex flex-col gap-5">
      <PageHeader
        variant="reference"
        title={title}
        description={description}
        primaryAction={primaryAction}
        back={back}
        meta={meta}
      />
      {current ? (
        <SectionTabs
          label="Recruitment"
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
