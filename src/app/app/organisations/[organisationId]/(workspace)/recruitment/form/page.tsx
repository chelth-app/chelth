import type { Metadata } from "next";

import { RefPanel } from "@/components/reference/locked-reference";
import { EmptyState } from "@/components/ui/empty-state";
import { FormBuilder, getLatestForm, listFormVersions } from "@/features/recruitment";
import { CAPABILITIES } from "@/lib/authz";
import { recruitmentTerms } from "@/lib/domain/recruitment";
import { isSupportedLocale } from "@/lib/i18n/terminology";

import { loadRecruitmentPage, RecruitmentFrame } from "../_components/recruitment-frame";
import { loadReturnOpening, ReturnToOpening } from "../_components/return-to-opening";

export const metadata: Metadata = { title: "Application form" };

export default async function FormPage({
  params,
  searchParams,
}: PageProps<"/app/organisations/[organisationId]/recruitment/form">) {
  const context = await loadRecruitmentPage(
    (await params).organisationId,
    CAPABILITIES.RECRUITMENT_FORMS_MANAGE,
  );
  const { organisationId, organisation, can } = context;
  const [latest, versions, returnOpening] = await Promise.all([
    getLatestForm(organisationId),
    listFormVersions(organisationId),
    loadReturnOpening(organisationId, (await searchParams).opening),
  ]);
  const locale =
    organisation.locale && isSupportedLocale(organisation.locale) ? organisation.locale : "en-US";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <RecruitmentFrame
      context={context}
      current="form"
      title="Application form"
      description={<p>Choose what applicants are asked. Every change is saved as a new version.</p>}
    >
      {returnOpening ? (
        <ReturnToOpening
          organisationId={organisationId}
          opening={returnOpening}
          message={
            latest
              ? `Your application form is ready. You can return to “${returnOpening.title}” to publish it.`
              : `You came here to publish “${returnOpening.title}”. Save the application form first.`
          }
        />
      ) : null}
      {!latest ? (
        <EmptyState
          title="Recruitment is not set up yet."
          description="Set it up from the Recruitment overview."
        />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_280px] xl:items-start">
          <RefPanel title={`Form version ${latest.version}`} titleId="form-heading">
            <div className="px-[5px] pt-2 pb-2">
              {can(CAPABILITIES.RECRUITMENT_FORMS_MANAGE) === "granted" ? (
                <FormBuilder
                  organisationId={organisationId}
                  definition={latest.definition}
                  version={latest.version}
                  terms={recruitmentTerms(locale)}
                />
              ) : null}
            </div>
          </RefPanel>
          <RefPanel title="Versions" titleId="versions-heading">
            <ul className="flex flex-col gap-1 px-[5px] pt-2 pb-2 text-[13px] text-slate-600">
              {versions.map((version) => (
                <li
                  key={version.version}
                  className="flex justify-between gap-3 border-b border-[rgba(18,107,103,0.10)] py-2 last:border-b-0"
                >
                  <span className="flex flex-col">
                    <span className="font-semibold text-chelth-navy">
                      Version {version.version}
                      <span className="font-normal text-slate-600">
                        {" "}
                        · {version.questions} {version.questions === 1 ? "question" : "questions"}
                      </span>
                    </span>
                    {version.version === latest.version ? (
                      <span className="text-[12px] text-chelth-teal-dark">
                        Used for new applications
                      </span>
                    ) : null}
                  </span>
                  <span className="text-right">{date.format(new Date(version.createdAt))}</span>
                </li>
              ))}
            </ul>
          </RefPanel>
        </div>
      )}
    </RecruitmentFrame>
  );
}
