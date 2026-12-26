import type { Metadata } from "next";
import Link from "next/link";

import { RefPanel } from "@/components/reference/locked-reference";
import { listDisciplines } from "@/features/credentials";
import { JobForm } from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";

import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../../_components/recruitment-frame";

export const metadata: Metadata = { title: "New opening" };

export default async function NewJobPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/recruitment/jobs/new">) {
  const context = await loadRecruitmentPage(
    (await params).organisationId,
    CAPABILITIES.RECRUITMENT_JOBS_MANAGE,
  );
  const { organisationId, organisation } = context;
  const disciplines = await listDisciplines();
  return (
    <RecruitmentFrame
      context={context}
      current={null}
      title="New opening"
      description={<p>Openings start as drafts. Publish when the details are ready.</p>}
      back={
        <Link
          href={recruitmentHref(organisationId, "/jobs")}
          className="text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Openings
        </Link>
      }
    >
      <RefPanel title="Opening details" titleId="job-details">
        <div className="px-[5px] pt-2 pb-2">
          <JobForm
            organisationId={organisationId}
            job={null}
            disciplines={disciplines}
            defaultCurrency={organisation.locale === "en-GB" ? "GBP" : "USD"}
          />
        </div>
      </RefPanel>
    </RecruitmentFrame>
  );
}
