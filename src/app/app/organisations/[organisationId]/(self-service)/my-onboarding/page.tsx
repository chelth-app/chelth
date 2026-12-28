import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RefChip } from "@/components/reference/locked-reference";
import { PageHeader } from "@/components/ui/page-header";
import { listCredentialTypes, listJurisdictions } from "@/features/credentials";
import { getRequestTerminology } from "@/features/localization";
import { loadOrganisationPage } from "@/features/organisations";
import {
  ConfirmDetailsForm,
  CopyDocumentForm,
  DraftCredentialForm,
  getWorkerOnboarding,
} from "@/features/recruitment";
import { formatCalendarDate } from "@/lib/domain/credentials";
import { SECTION_LABELS } from "@/lib/domain/recruitment";
import { cn } from "@/lib/utils/cn";

import { FactRows, INK, WORKER_CARD, WorkerSection } from "../my-shifts/_components/worker-cards";

export const metadata: Metadata = { title: "Your application details" };

const CATEGORY_LABEL: Record<string, string> = {
  resume: "Résumé",
  cover_letter: SECTION_LABELS.cover_letter,
  qualification: "Qualification",
  certification: "Certification",
};

/**
 * Onboarding continuity (P0-E9-4A.3-R1). A hired worker reviews what their
 * application to THIS agency can carry into their worker profile, then
 * confirms it. Nothing is copied without an explicit choice: the name only
 * if chosen, declared credentials only as unverified drafts, and documents
 * only as new, re-scanned evidence on the worker's own draft.
 */
export default async function MyOnboardingPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/my-onboarding">) {
  const { organisationId, organisation } = await loadOrganisationPage(
    (await params).organisationId,
  );
  const onboarding = await getWorkerOnboarding(organisationId).catch(() => null);
  if (!onboarding) notFound();

  const [terms, jurisdictions, credentialTypes] = await Promise.all([
    getRequestTerminology(),
    listJurisdictions(),
    listCredentialTypes(organisationId),
  ]);
  // Person credentials only (facility-scoped types are not the worker's to add).
  const draftTypes = credentialTypes
    .filter((type) => type.scope === "person" && type.isActive)
    .map((type) => ({
      key: type.key,
      name: type.name,
      jurisdictionRule: type.jurisdictionRule,
      requiresNumber: type.requiresCredentialNumber,
      requiresIssueDate: type.requiresIssueDate,
      requiresExpiryDate: type.requiresExpiryDate,
    }));
  const credentialsHref = `/app/organisations/${organisationId}/my-credentials` as Route;
  const documents = onboarding.documents.map((document) => ({
    id: document.id,
    label: `${CATEGORY_LABEL[document.category] ?? "Document"}: ${document.file_name}`,
  }));

  return (
    <div className="chelth-locked flex flex-col gap-6">
      <PageHeader
        variant="reference"
        title="Your application details"
        description={
          <p>
            Welcome to {organisation.name}. Review what you shared when you applied, so you do not
            have to enter it again.
          </p>
        }
        meta={
          <span className="text-[13px] text-slate-600">
            Application reference{" "}
            <span className="font-semibold text-chelth-navy">{onboarding.reference}</span>
          </span>
        }
      />

      {/* Next steps from the real onboarding state: no completion score. */}
      <section aria-labelledby="onboarding-steps" className={WORKER_CARD}>
        <h2
          id="onboarding-steps"
          className={cn("font-display text-[16px] leading-5 font-semibold", INK)}
        >
          Your next steps
        </h2>
        <ol className="flex flex-col gap-2.5 text-sm text-slate-700">
          <li className="flex items-start gap-2.5">
            <StepMark done={onboarding.confirmed_at !== null} />
            <span>
              Confirm your details and the name on your profile.
              <span className="sr-only">
                {onboarding.confirmed_at !== null ? " Done." : " To do."}
              </span>
            </span>
          </li>
          {onboarding.declared_credentials.length > 0 ? (
            <li className="flex items-start gap-2.5">
              <StepMark
                done={onboarding.declared_credentials.every((item) => item.credential_id)}
              />
              <span>
                Add the credentials from your application as drafts (
                {onboarding.declared_credentials.filter((item) => item.credential_id).length} of{" "}
                {onboarding.declared_credentials.length} added).
              </span>
            </li>
          ) : null}
          <li className="flex items-start gap-2.5">
            <StepMark done={false} />
            <span>
              Upload evidence and submit each credential. {organisation.name} reviews and verifies
              it before it counts.
            </span>
          </li>
        </ol>
        <p className="text-[13px] text-slate-600">
          Finishing these steps does not by itself make you available for shifts: your agency checks
          your credentials first.
        </p>
      </section>

      <WorkerSection
        id="onboarding-details"
        title="Your details"
        note="Your start date and role are set by your agency."
      >
        <div className={WORKER_CARD}>
          <FactRows
            rows={[
              {
                icon: "workforce",
                label: "Name",
                value: onboarding.display_name ?? onboarding.application_name,
              },
              ...(onboarding.role
                ? [{ icon: "recruitment" as const, label: "Role", value: onboarding.role }]
                : []),
              ...(onboarding.start_date
                ? [
                    {
                      icon: "shifts" as const,
                      label: "Start date",
                      value: `Starts ${formatCalendarDate(onboarding.start_date)}`,
                    },
                  ]
                : []),
            ]}
          />
          {onboarding.confirmed_at ? (
            <p role="status" className="flex items-center gap-2 text-sm text-slate-700">
              <RefChip tone="success">Confirmed</RefChip>
              You confirmed these details.
            </p>
          ) : (
            <ConfirmDetailsForm
              organisationId={organisationId}
              applicationId={onboarding.application_id}
              currentName={onboarding.display_name ?? null}
              applicationName={onboarding.application_name}
            />
          )}
        </div>
      </WorkerSection>

      {onboarding.declared_credentials.length > 0 ? (
        <WorkerSection
          id="onboarding-credentials"
          title="Credentials from your application"
          note="Each one starts as an unverified draft. Upload evidence and submit it; your agency verifies it as usual."
        >
          {onboarding.declared_credentials.map((declared) => {
            const title = declared.credential_type_name ?? declared.name ?? "Credential";
            return (
              <article
                key={declared.index}
                aria-labelledby={`declared-${declared.index}`}
                className={WORKER_CARD}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    id={`declared-${declared.index}`}
                    className={cn("text-[15px] leading-5 font-semibold", INK)}
                  >
                    {title}
                  </h3>
                  {declared.credential_id ? (
                    <RefChip tone="neutral">Draft added</RefChip>
                  ) : (
                    <RefChip tone="neutral">Declared · not verified</RefChip>
                  )}
                </div>
                <p className="text-sm text-slate-700">
                  {[
                    declared.name && declared.name !== title
                      ? `You wrote “${declared.name}”`
                      : null,
                    declared.issuing_authority ? `Issued by ${declared.issuing_authority}` : null,
                    declared.expiry_date
                      ? `Expires ${formatCalendarDate(declared.expiry_date)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Declared on your application."}
                </p>
                {declared.credential_id ? (
                  <Link
                    href={`${credentialsHref}/${declared.credential_id}` as Route}
                    className="text-sm text-primary underline underline-offset-4"
                  >
                    Open in My Credentials
                  </Link>
                ) : (
                  <DraftCredentialForm
                    organisationId={organisationId}
                    applicationId={onboarding.application_id}
                    declaredIndex={declared.index}
                    agencyName={organisation.name}
                    fixedTypeKey={declared.credential_type_key ?? null}
                    types={
                      declared.credential_type_key
                        ? draftTypes.filter((type) => type.key === declared.credential_type_key)
                        : draftTypes
                    }
                    jurisdictions={jurisdictions}
                    declaredExpiry={declared.expiry_date ?? null}
                    numberLabel={terms.licenseNumber}
                  />
                )}
              </article>
            );
          })}
        </WorkerSection>
      ) : null}

      {onboarding.draft_credentials.length > 0 && documents.length > 0 ? (
        <WorkerSection
          id="onboarding-documents"
          title="Reuse a document from your application"
          note="We make a separate copy for your credential and check it again. Your application file is not changed."
        >
          {onboarding.draft_credentials.map((draft) => (
            <article
              key={draft.version_id}
              aria-labelledby={`draft-${draft.version_id}`}
              className={WORKER_CARD}
            >
              <h3
                id={`draft-${draft.version_id}`}
                className={cn("text-[15px] leading-5 font-semibold", INK)}
              >
                {draft.credential_type_name}
              </h3>
              {draft.copied_document_ids.filter(Boolean).length > 0 ? (
                <p className="text-sm text-slate-700">
                  Evidence attached. Submit it for review from{" "}
                  <Link
                    href={`${credentialsHref}/${draft.credential_id}` as Route}
                    className="text-primary underline underline-offset-4"
                  >
                    the credential
                  </Link>
                  .
                </p>
              ) : (
                <CopyDocumentForm
                  organisationId={organisationId}
                  applicationId={onboarding.application_id}
                  versionId={draft.version_id}
                  documents={documents}
                />
              )}
            </article>
          ))}
        </WorkerSection>
      ) : null}

      <p className="text-sm text-slate-600">
        Notes from your interviews and hiring decisions are not shown here and are not copied into
        your profile.{" "}
        <Link href={credentialsHref} className="text-primary underline underline-offset-4">
          Go to My Credentials
        </Link>
      </p>
    </div>
  );
}

/** Done / to-do marker for a next step (decorative: the text says which). */
function StepMark({ done }: { done: boolean }) {
  return done ? (
    <span
      aria-hidden="true"
      className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-indicator"
    >
      <svg
        viewBox="0 0 16 16"
        className="size-3"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m3.5 8.5 3 3 6-6.5" />
      </svg>
    </span>
  ) : (
    <span
      aria-hidden="true"
      className="mt-0.5 inline-flex size-5 shrink-0 rounded-full border-2 border-[rgba(13,47,66,0.22)]"
    />
  );
}
