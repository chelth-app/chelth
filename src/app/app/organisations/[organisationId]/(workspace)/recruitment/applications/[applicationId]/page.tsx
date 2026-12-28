import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { DetailsTabs } from "@/components/reference/details-tabs";
import {
  RECORD_ROW,
  RECORD_ROW_META,
  RECORD_ROW_TITLE,
  RecordList,
  RecordMeta,
  RecordNote,
  RecordStatusBlock,
} from "@/components/reference/record-page";
import { InitialsAvatar, RefChip, RefPanel } from "@/components/reference/locked-reference";
import { ActivityTimeline } from "@/components/ui/activity-timeline";
import type { StatusTone } from "@/components/ui/status-chip";
import { Button, buttonSizes, buttonVariants } from "@/components/ui/button";
import { InlineActionForm } from "@/components/forms/inline-action-form";
import { KeyValueList } from "@/components/ui/key-value-list";
import { listDisciplines } from "@/features/credentials";
import { getMyProfile } from "@/features/identity";
import { StepUpNotice } from "@/features/organisations";
import {
  AnonymiseForm,
  AssignForm,
  getApplication,
  HireForm,
  InterviewForm,
  InterviewUpdateForm,
  listTeam,
  NoteForm,
  OfferForm,
  openApplicantDocumentAction,
  ResendInviteForm,
  setLegalHoldAction,
  setOfferStatusAction,
  TransitionForm,
} from "@/features/recruitment";
import { CAPABILITIES, type CapabilityKey } from "@/lib/authz";
import {
  APPLICATION_EVENT_LABELS,
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUS_TONES,
  type ApplicationStatus,
  CARE_SETTING_LABELS,
  documentCategoryLabel,
  EMPLOYMENT_TYPE_LABELS,
  HIREABLE_STATUSES,
  INTERVIEW_METHOD_LABELS,
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_STATUS_LABELS,
  INTERVIEW_STATUS_TONES,
  type InterviewOutcome,
  OFFER_STATUS_LABELS,
  OFFER_STATUS_TONES,
  recruitmentTerms,
  SHIFT_PREFERENCE_LABELS,
  WEEKDAY_LABELS,
} from "@/lib/domain/recruitment";
import { isSupportedLocale } from "@/lib/i18n/terminology";
import { cn } from "@/lib/utils/cn";

import {
  loadRecruitmentPage,
  RecruitmentFrame,
  recruitmentHref,
} from "../../_components/recruitment-frame";

export const metadata: Metadata = { title: "Applicant" };

const DOCUMENT_STATUS: Record<
  string,
  { label: string; tone: "success" | "info" | "danger" | "neutral" }
> = {
  clean: { label: "Ready", tone: "success" },
  scanning: { label: "Checking file", tone: "info" },
  upload_pending: { label: "Not uploaded", tone: "neutral" },
  quarantined: { label: "Blocked: failed the file check", tone: "danger" },
  rejected: { label: "Rejected", tone: "danger" },
};

type Entry = Record<string, unknown>;
const asEntries = (value: unknown): Entry[] =>
  Array.isArray(value)
    ? value.filter((item): item is Entry => typeof item === "object" && item !== null)
    : [];
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim()
    ? value
    : typeof value === "number"
      ? String(value)
      : null;
const list = (value: unknown, labels?: Record<string, string>): string =>
  Array.isArray(value) && value.length > 0
    ? value
        .map((item) => (labels && typeof item === "string" ? (labels[item] ?? item) : String(item)))
        .join(", ")
    : "—";

function EntryList({
  entries,
  title,
  meta,
  empty,
}: {
  entries: Entry[];
  title: (entry: Entry) => string;
  meta: (entry: Entry) => (string | null)[];
  empty: string;
}) {
  if (entries.length === 0) return <RecordNote>{empty}</RecordNote>;
  return (
    <RecordList>
      {entries.map((entry, index) => (
        <li key={index} className={`${RECORD_ROW} flex-col items-start gap-1`}>
          <span className={RECORD_ROW_TITLE}>{title(entry)}</span>
          <span className={RECORD_ROW_META}>{meta(entry).filter(Boolean).join(" · ") || "—"}</span>
        </li>
      ))}
    </RecordList>
  );
}

function Gate({
  state,
  returnTo,
  verb,
  children,
}: {
  state: ReturnType<Parameters<typeof RecruitmentFrame>[0]["context"]["can"]>;
  returnTo: string;
  verb: string;
  children: ReactNode;
}) {
  if (state === "granted") return <>{children}</>;
  if (state === "step_up_required") {
    return (
      <StepUpNotice
        returnTo={returnTo}
      >{`${verb} requires verification with your authenticator app.`}</StepUpNotice>
    );
  }
  return null;
}

export default async function ApplicationPage({
  params,
}: PageProps<"/app/organisations/[organisationId]/recruitment/applications/[applicationId]">) {
  const { organisationId: rawOrganisationId, applicationId } = await params;
  const context = await loadRecruitmentPage(rawOrganisationId);
  const { organisationId, organisation, can } = context;
  const granted = (capability: CapabilityKey) => can(capability) === "granted";
  const canManage = granted(CAPABILITIES.RECRUITMENT_APPLICATIONS_MANAGE);

  const [detail, disciplines, team, profile] = await Promise.all([
    getApplication(organisationId, applicationId, { includeNotes: canManage }),
    listDisciplines(),
    listTeam(organisationId),
    getMyProfile(),
  ]);
  if (!detail || detail.application.status === "draft") notFound();
  const status: ApplicationStatus = detail.application.status;
  const {
    application: a,
    job,
    form,
    documents,
    interviews,
    offers,
    notes,
    events,
    invite,
  } = detail;

  const locale =
    organisation.locale && isSupportedLocale(organisation.locale) ? organisation.locale : "en-US";
  const terms = recruitmentTerms(locale);
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const dateOnly = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateOnlyLocal = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const formatDay = (iso: string | null) =>
    iso ? dateOnly.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : "—";
  const roleName = new Map(disciplines.map((discipline) => [discipline.key, discipline.name]));
  const memberName = (id: string | null) =>
    id
      ? (team.find((member) => member.profileId === id)?.displayName ?? "Former member")
      : "Applicant";
  const anonymised = a.anonymised_at !== null;
  const name = anonymised
    ? "Applicant data deleted"
    : `${a.preferred_name ?? a.first_name} ${a.last_name}`;
  const role =
    (a.discipline_key && roleName.get(a.discipline_key)) ?? a.other_role ?? "Role not given";
  const here = recruitmentHref(organisationId, `/applications/${a.id}`);
  const ids = { organisationId, applicationId: a.id };
  const converted = a.converted_at !== null;
  const defaultTimezone =
    profile.timezone ?? (locale === "en-GB" ? "Europe/London" : "America/New_York");

  // ---- Tabs ------------------------------------------------------------------
  const sectionTitle = "font-display text-[15px] font-semibold text-chelth-navy";
  const overviewTab = (
    <div className="flex flex-col gap-6 pt-4">
      <section aria-labelledby="applicant-contact" className="flex flex-col gap-1.5">
        <h3 id="applicant-contact" className={sectionTitle}>
          Contact
        </h3>
        <KeyValueList
          items={[
            { label: "Email", value: anonymised ? "—" : a.email },
            { label: "Phone", value: a.phone ?? "—" },
            {
              label: "Location",
              value: [a.city, a.region, a.postal_code, a.country].filter(Boolean).join(", ") || "—",
            },
          ]}
        />
      </section>
      <section aria-labelledby="applicant-professional" className="flex flex-col gap-1.5">
        <h3 id="applicant-professional" className={sectionTitle}>
          Professional
        </h3>
        <KeyValueList
          items={[
            { label: "Role", value: role },
            {
              label: "Experience",
              value: a.years_experience === null ? "—" : `${a.years_experience} years`,
            },
            { label: "Specialties", value: list(a.specialties) },
            { label: "Care settings", value: list(a.care_settings, CARE_SETTING_LABELS) },
          ]}
        />
        {a.professional_summary ? (
          <div className="flex flex-col gap-1 pt-2">
            <h4 className="text-[13px] font-semibold text-slate-700">Professional summary</h4>
            <p className="text-sm whitespace-pre-line text-slate-700">{a.professional_summary}</p>
          </div>
        ) : null}
      </section>
      <section aria-labelledby="applicant-availability" className="flex flex-col gap-1.5">
        <h3 id="applicant-availability" className={sectionTitle}>
          Availability
        </h3>
        <KeyValueList
          items={[
            { label: "Type of work", value: list(a.employment_types, EMPLOYMENT_TYPE_LABELS) },
            { label: "Days", value: list(a.preferred_days, WEEKDAY_LABELS) },
            { label: "Shifts", value: list(a.shift_times, SHIFT_PREFERENCE_LABELS) },
            {
              label: "Weekends",
              value:
                a.weekend_availability === null
                  ? "—"
                  : a.weekend_availability
                    ? "Available"
                    : "Not available",
            },
            { label: "Earliest start", value: formatDay(a.earliest_start_date) },
            { label: "Locations", value: a.preferred_locations ?? "—" },
            {
              label: "Travel",
              value:
                a.travel_radius === null
                  ? "—"
                  : `${a.travel_radius} ${a.travel_radius_unit ?? terms.distanceUnit}`,
            },
          ]}
        />
      </section>
      <section aria-labelledby="applicant-application" className="flex flex-col gap-1.5">
        <h3 id="applicant-application" className={sectionTitle}>
          Application
        </h3>
        <KeyValueList
          items={[
            { label: "Opening", value: job ? job.title : "General application" },
            {
              label: "Submitted",
              value: a.submitted_at ? dateTime.format(new Date(a.submitted_at)) : "—",
            },
            {
              label: "Privacy notice",
              value: `Version ${a.privacy_notice_version ?? "—"}, consent version ${a.consent_version ?? "—"}`,
            },
            { label: "Form", value: detail.formVersion ? `Version ${detail.formVersion}` : "—" },
          ]}
        />
      </section>
    </div>
  );

  const answers = (a.answers ?? {}) as Record<string, unknown>;
  const answersTab = (
    <div className="pt-4">
      {!form || form.questions.length === 0 ? (
        <RecordNote>This application form had no extra questions.</RecordNote>
      ) : (
        <KeyValueList
          items={form.questions.map((question) => {
            const value = answers[question.key];
            return {
              label: question.label,
              value:
                value === undefined || value === null
                  ? "Not answered"
                  : typeof value === "boolean"
                    ? value
                      ? "Yes"
                      : "No"
                    : Array.isArray(value)
                      ? value.join(", ")
                      : String(value),
            };
          })}
        />
      )}
    </div>
  );

  const experienceTab = (
    <div className="flex flex-col gap-5 pt-4">
      <section className="flex flex-col gap-2">
        <h3 className="font-display text-[15px] font-semibold text-chelth-navy">
          Employment history
        </h3>
        <EntryList
          entries={asEntries(a.employment_history)}
          empty="No employment history given."
          title={(e) => `${text(e.position) ?? "Position"} · ${text(e.employer) ?? "Employer"}`}
          meta={(e) => [
            `${text(e.start_month) ?? "?"} – ${e.current === true ? "present" : (text(e.end_month) ?? "?")}`,
            text(e.responsibilities),
          ]}
        />
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="font-display text-[15px] font-semibold text-chelth-navy">Education</h3>
        <EntryList
          entries={asEntries(a.education)}
          empty="No education given."
          title={(e) =>
            `${text(e.qualification) ?? "Qualification"} · ${text(e.institution) ?? "Institution"}`
          }
          meta={(e) => [text(e.field), text(e.completion_year)]}
        />
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="font-display text-[15px] font-semibold text-chelth-navy">
          {terms.licenses} and certifications
        </h3>
        <p className="text-[13px] text-slate-600">
          Declared by the applicant. Not verified: credentials are verified through Compliance after
          hiring.
        </p>
        <EntryList
          entries={asEntries(a.declared_credentials)}
          empty="None declared."
          title={(e) => text(e.name) ?? "Credential"}
          meta={(e) => [
            text(e.issuing_authority),
            text(e.jurisdiction),
            text(e.expiry_date) ? `Expires ${text(e.expiry_date)}` : null,
            "Unverified",
          ]}
        />
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="font-display text-[15px] font-semibold text-chelth-navy">References</h3>
        <EntryList
          entries={asEntries(a.professional_references)}
          empty="No references given."
          title={(e) => text(e.name) ?? "Reference"}
          meta={(e) => [text(e.relationship), text(e.organisation), text(e.contact)]}
        />
      </section>
    </div>
  );

  const docState = can(CAPABILITIES.RECRUITMENT_DOCUMENTS_VIEW);
  const documentsTab = (
    <div className="flex flex-col gap-3 pt-4">
      {docState === "step_up_required" ? (
        <StepUpNotice returnTo={here}>
          Opening applicant documents requires verification with your authenticator app.
        </StepUpNotice>
      ) : null}
      {documents.filter((document) => !document.deleted_at).length === 0 ? (
        <RecordNote>No documents.</RecordNote>
      ) : (
        <RecordList label="Documents">
          {documents
            .filter((document) => !document.deleted_at)
            .map((document) => {
              const status = DOCUMENT_STATUS[document.status] ?? {
                label: document.status,
                tone: "neutral" as const,
              };
              return (
                <li key={document.id} className={RECORD_ROW}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={RECORD_ROW_TITLE}>{document.display_name}</span>
                    <span className={RECORD_ROW_META}>
                      {documentCategoryLabel(document.category, terms)} ·{" "}
                      {Math.max(1, Math.round(document.declared_size_bytes / 1024))} KB
                    </span>
                  </span>
                  <RefChip tone={status.tone} className="font-normal">
                    {status.label}
                  </RefChip>
                  {document.status === "clean" && docState === "granted" ? (
                    <form action={openApplicantDocumentAction}>
                      <input type="hidden" name="organisationId" value={organisationId} />
                      <input type="hidden" name="applicationId" value={a.id} />
                      <input type="hidden" name="documentId" value={document.id} />
                      <Button
                        type="submit"
                        variant="outline"
                        size="sm"
                        aria-label={`Open ${document.display_name}`}
                      >
                        Open
                      </Button>
                    </form>
                  ) : null}
                </li>
              );
            })}
        </RecordList>
      )}
      <RecordNote>
        Files open through a link that expires after 60 seconds. Every opening is recorded.
      </RecordNote>
    </div>
  );

  const interviewState = can(CAPABILITIES.RECRUITMENT_INTERVIEWS_MANAGE);
  const canSchedule =
    ["shortlisted", "interview", "conditional_offer"].includes(a.status) && !anonymised;
  const interviewsTab = (
    <div className="flex flex-col gap-4 pt-4">
      {interviews.length === 0 ? (
        <RecordNote>No interviews yet.</RecordNote>
      ) : (
        <RecordList label="Interviews">
          {interviews.map((interview) => (
            <li key={interview.id} className={`${RECORD_ROW} flex-col items-stretch`}>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={RECORD_ROW_TITLE}>
                    {new Intl.DateTimeFormat(locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: interview.timezone,
                    }).format(new Date(interview.starts_at))}{" "}
                    <span className="font-normal text-slate-600">({interview.timezone})</span>
                  </span>
                  <span className={RECORD_ROW_META}>
                    {INTERVIEW_METHOD_LABELS[interview.method]} · {interview.duration_minutes} min
                    {interview.interviewer_profile_id
                      ? ` · ${memberName(interview.interviewer_profile_id)}`
                      : ""}
                    {interview.location ? ` · ${interview.location}` : ""}
                    {interview.outcome
                      ? ` · ${INTERVIEW_OUTCOME_LABELS[interview.outcome as InterviewOutcome]}`
                      : ""}
                  </span>
                </span>
                <RefChip tone={INTERVIEW_STATUS_TONES[interview.status]} className="font-normal">
                  {INTERVIEW_STATUS_LABELS[interview.status]}
                </RefChip>
              </div>
              {interview.internal_notes || interview.outcome_notes ? (
                <p className="text-[13px] whitespace-pre-line text-slate-600">
                  {[interview.internal_notes, interview.outcome_notes].filter(Boolean).join("\n")}
                </p>
              ) : null}
              {interview.status === "scheduled" && interviewState === "granted" ? (
                <details className="rounded-md border border-[rgba(18,107,103,0.12)] p-3">
                  <summary className="min-h-9 cursor-pointer content-center text-sm font-medium text-primary">
                    Update interview
                  </summary>
                  <div className="pt-3">
                    <InterviewUpdateForm
                      {...ids}
                      interviewId={interview.id}
                      timezone={interview.timezone}
                    />
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </RecordList>
      )}
      {canSchedule ? (
        <Gate state={interviewState} returnTo={here} verb="Scheduling interviews">
          <details className="rounded-md border border-[rgba(18,107,103,0.12)] p-3">
            <summary className="min-h-9 cursor-pointer content-center text-sm font-medium text-primary">
              Schedule an interview
            </summary>
            <div className="pt-3">
              <InterviewForm {...ids} team={team} defaultTimezone={defaultTimezone} />
            </div>
          </details>
        </Gate>
      ) : null}
    </div>
  );

  const offersTab = (
    <div className="flex flex-col gap-4 pt-4">
      {offers.length === 0 ? (
        <RecordNote>No conditional offers.</RecordNote>
      ) : (
        <RecordList label="Conditional offers">
          {offers.map((offer) => (
            <li key={offer.id} className={`${RECORD_ROW} flex-col items-stretch`}>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={RECORD_ROW_TITLE}>
                    {(offer.discipline_key && roleName.get(offer.discipline_key)) ?? "Role not set"}
                    {offer.employment_type
                      ? ` · ${EMPLOYMENT_TYPE_LABELS[offer.employment_type]}`
                      : ""}
                  </span>
                  <span className={RECORD_ROW_META}>
                    Expected start {formatDay(offer.expected_start_date)} · recorded{" "}
                    {dateTime.format(new Date(offer.created_at))}
                  </span>
                </span>
                <RefChip tone={OFFER_STATUS_TONES[offer.status]} className="font-normal">
                  {OFFER_STATUS_LABELS[offer.status]}
                </RefChip>
              </div>
              {offer.conditions ? (
                <p className="text-[13px] whitespace-pre-line text-slate-600">{offer.conditions}</p>
              ) : null}
              {offer.status === "proposed" && canManage ? (
                <div className="flex flex-wrap gap-2">
                  <InlineActionForm
                    action={setOfferStatusAction}
                    fields={{ ...ids, offerId: offer.id, status: "accepted" }}
                    label="Applicant accepted"
                  />
                  <InlineActionForm
                    action={setOfferStatusAction}
                    fields={{ ...ids, offerId: offer.id, status: "declined" }}
                    label="Applicant declined"
                  />
                  <InlineActionForm
                    action={setOfferStatusAction}
                    fields={{ ...ids, offerId: offer.id, status: "withdrawn" }}
                    label="Withdraw offer"
                    variant="ghost"
                  />
                </div>
              ) : null}
            </li>
          ))}
        </RecordList>
      )}
      {canManage &&
      a.status === "conditional_offer" &&
      !offers.some((offer) => offer.status === "proposed") ? (
        <details className="rounded-md border border-[rgba(18,107,103,0.12)] p-3">
          <summary className="min-h-9 cursor-pointer content-center text-sm font-medium text-primary">
            Record a conditional offer
          </summary>
          <div className="pt-3">
            <OfferForm {...ids} disciplines={disciplines} defaultDiscipline={a.discipline_key} />
          </div>
        </details>
      ) : null}
      <RecordNote>
        A conditional offer is a record for your team. Chelth does not send or sign contracts.
      </RecordNote>
    </div>
  );

  const notesTab = (
    <div className="flex flex-col gap-4 pt-4">
      {notes && notes.length > 0 ? (
        <RecordList label="Notes">
          {notes.map((note) => (
            <li key={note.id} className={`${RECORD_ROW} flex-col items-start gap-1`}>
              <span className={RECORD_ROW_META}>
                {memberName(note.authorProfileId)} · {dateTime.format(new Date(note.createdAt))}
              </span>
              <span className="text-sm whitespace-pre-line text-slate-800">{note.body}</span>
            </li>
          ))}
        </RecordList>
      ) : (
        <RecordNote>No notes yet.</RecordNote>
      )}
      {!anonymised ? <NoteForm {...ids} /> : null}
    </div>
  );

  const eventTone = (event: (typeof events)[number]): StatusTone =>
    event.event === "hired" || event.event === "worker_record_linked"
      ? "success"
      : event.event === "anonymised" || event.toStatus === "rejected"
        ? "danger"
        : event.event === "legal_hold_changed"
          ? "warning"
          : event.event === "submitted"
            ? "info"
            : "neutral";
  const activityTab = (
    <div className="pt-4">
      {/* Recorded events only, newest first: nothing is inferred or filled in. */}
      <ActivityTimeline
        label="Activity"
        items={events.map((event) => ({
          id: event.id,
          tone: eventTone(event),
          title: `${APPLICATION_EVENT_LABELS[event.event] ?? event.event}${
            event.toStatus
              ? `: ${event.fromStatus ? `${APPLICATION_STATUS_LABELS[event.fromStatus]} → ` : ""}${APPLICATION_STATUS_LABELS[event.toStatus]}`
              : ""
          }`,
          meta: `${event.actorProfileId ? memberName(event.actorProfileId) : "Applicant or system"} · ${dateTime.format(new Date(event.occurredAt))}${event.reason ? ` · ${event.reason}` : ""}`,
        }))}
      />
    </div>
  );

  const tabs = [
    { id: "overview", label: "Overview", content: overviewTab },
    { id: "answers", label: "Answers", content: answersTab },
    { id: "experience", label: "Experience", content: experienceTab },
    {
      id: "documents",
      label: `Documents (${documents.filter((d) => !d.deleted_at).length})`,
      content: documentsTab,
    },
    { id: "interviews", label: `Interviews (${interviews.length})`, content: interviewsTab },
    { id: "offers", label: "Offers", content: offersTab },
    ...(notes ? [{ id: "notes", label: `Notes (${notes.length})`, content: notesTab }] : []),
    { id: "activity", label: "Activity", content: activityTab },
  ];

  const hireState = can(CAPABILITIES.RECRUITMENT_HIRE);
  const retentionState = can(CAPABILITIES.RECRUITMENT_RETENTION_MANAGE);

  // ---- Stage-led actions (P0-E9-4A.3-UX1A) ---------------------------------
  // The current stage picks the one primary action, and every action it
  // points to already exists on this page. Nothing here is a required
  // transition: the stage list below still offers every move the database
  // allows, and direct hiring stays available where it is authorised.
  const scheduledInterviews = interviews.filter((interview) => interview.status === "scheduled");
  const acceptedOffer = offers.some((offer) => offer.status === "accepted");
  const canSeeHire = hireState !== "not_held";
  const review = { href: "#section-overview", label: "Review application" };
  const stage: { text: string; action?: { href: string; label: string } } = (() => {
    switch (status) {
      case "new":
        return {
          text: "New application. Review the details, answers and documents, then choose the next stage.",
          action: review,
        };
      case "under_review":
        return {
          text: "Under review. Check the answers, experience and documents before shortlisting.",
          action: { href: "#section-answers", label: "Review application" },
        };
      case "shortlisted":
        return interviewState !== "not_held"
          ? {
              text: "Shortlisted. Schedule an interview, or move the application to another stage.",
              action: { href: "#section-interviews", label: "Schedule interview" },
            }
          : { text: "Shortlisted.", action: review };
      case "interview":
        return {
          text:
            scheduledInterviews.length === 0
              ? "Interview stage. No interview is scheduled."
              : `Interview stage. ${scheduledInterviews.length === 1 ? "1 interview is" : `${scheduledInterviews.length} interviews are`} scheduled.`,
          action:
            interviewState !== "not_held"
              ? { href: "#section-interviews", label: "Manage interview" }
              : undefined,
        };
      case "conditional_offer":
        return acceptedOffer && canSeeHire
          ? {
              text: "The applicant accepted the conditional offer. Hiring is the final step.",
              action: { href: "#hire-heading", label: "Go to hiring" },
            }
          : {
              text: "Conditional offer stage. Record the offer and the applicant's response.",
              action: canManage ? { href: "#section-offers", label: "Manage offer" } : undefined,
            };
      default:
        return {
          text: "This application is closed. You can reopen it for review.",
        };
    }
  })();
  const primaryLink =
    "inline-flex w-fit items-center justify-center gap-2 rounded-md font-medium transition-colors";

  const nextStepPanel =
    !converted && !anonymised && (canManage || stage.action) ? (
      <RefPanel title="Next step" titleId="status-heading">
        <div className="flex flex-col gap-4 px-[5px] pb-2">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-slate-700">{stage.text}</p>
            {stage.action ? (
              <a
                href={stage.action.href}
                className={cn(primaryLink, buttonVariants.primary, buttonSizes.sm)}
              >
                {stage.action.label}
              </a>
            ) : null}
          </div>
          {canManage ? (
            <section
              aria-labelledby="change-stage-heading"
              className="flex flex-col gap-4 border-t border-[rgba(18,107,103,0.12)] pt-4"
            >
              <h3 id="change-stage-heading" className="text-[13px] font-semibold text-slate-700">
                Change stage or recruiter
              </h3>
              <TransitionForm {...ids} status={status} />
              <AssignForm {...ids} team={team} current={a.assigned_recruiter_profile_id} />
            </section>
          ) : null}
        </div>
      </RefPanel>
    ) : null;

  const finalStepChip = (
    <span className="rounded-md bg-neutral-soft px-2 py-0.5 font-sans text-[11.5px] font-medium tracking-normal text-neutral-soft-foreground">
      Final step
    </span>
  );
  const hirePanels = (
    <>
      {/* One stable slot for hire and its outcome: the client form keeps
              the one-time invitation link on screen after the page re-renders
              as hired. Only titles and classes change around it, never its
              position in the tree. */}
      {converted || (!anonymised && HIREABLE_STATUSES.includes(status) && canSeeHire) ? (
        <RefPanel
          title={
            converted ? (
              a.converted_worker_id ? (
                "Worker record"
              ) : (
                "Worker invitation"
              )
            ) : (
              <span className="flex items-center gap-2">
                Final hiring decision
                {finalStepChip}
              </span>
            )
          }
          titleId="hire-heading"
          className="scroll-mt-24"
        >
          <div className="flex flex-col gap-3 px-[5px] pb-2">
            {!converted ? (
              <RecordNote>
                Hiring closes this application&apos;s recruitment stages. You can hire directly from
                Shortlisted, Interview or Conditional offer.
              </RecordNote>
            ) : null}
            {hireState === "granted" ? (
              <HireForm
                {...ids}
                converted={converted}
                emphasis={status === "conditional_offer" && acceptedOffer ? "primary" : "outline"}
              />
            ) : !converted && hireState === "step_up_required" ? (
              <StepUpNotice returnTo={here}>
                Hiring requires verification with your authenticator app.
              </StepUpNotice>
            ) : null}
            {converted ? (
              <RecordStatusBlock>
                <span className="text-sm text-slate-700">
                  {a.converted_worker_id
                    ? "Hired and linked to a worker record. Credentials are verified through Compliance."
                    : invite
                      ? `Hired. Worker invitation ${invite.status}${invite.status === "pending" ? `, expires ${dateTime.format(new Date(invite.expiresAt))}` : ""}.`
                      : "Hired."}
                </span>
              </RecordStatusBlock>
            ) : null}
            {converted && a.converted_worker_id ? (
              <Link
                href={
                  `/app/organisations/${organisationId}/workforce/${a.converted_worker_id}` as Route
                }
                className="text-sm font-medium text-primary underline underline-offset-4"
              >
                Open worker record
              </Link>
            ) : converted && invite && invite.status !== "accepted" ? (
              <Gate state={hireState} returnTo={here} verb="Resending the invitation">
                <ResendInviteForm {...ids} />
              </Gate>
            ) : null}
          </div>
        </RefPanel>
      ) : null}

      {!converted && !anonymised && HIREABLE_STATUSES.includes(status) && !canSeeHire ? (
        <RefPanel
          title={
            <span className="flex items-center gap-2">
              Final hiring decision
              {finalStepChip}
            </span>
          }
          titleId="hire-heading"
        >
          <div className="px-[5px] pb-2">
            <RecordNote>
              Final hiring is decided by an Agency Admin, an Operations Manager or a team member
              with Hiring Authority. You can keep reviewing, interviewing and recording offers.
            </RecordNote>
          </div>
        </RefPanel>
      ) : null}
    </>
  );
  const retentionPanel = (
    <>
      {retentionState !== "not_held" && !anonymised ? (
        <RefPanel
          title={
            <span className="flex items-center gap-2">
              Data retention
              <span className="rounded-md bg-neutral-soft px-2 py-0.5 font-sans text-[11.5px] font-medium tracking-normal text-neutral-soft-foreground">
                Restricted
              </span>
            </span>
          }
          titleId="retention-heading"
        >
          <div className="flex flex-col gap-4 px-[5px] pb-2">
            <Gate state={retentionState} returnTo={here} verb="Managing applicant data">
              <RecordNote>
                {a.legal_hold
                  ? "On legal hold: this application is kept and cannot be deleted."
                  : "You can delete this applicant's data once the application is not progressing or withdrawn."}
              </RecordNote>
              <InlineActionForm
                action={setLegalHoldAction}
                fields={{ ...ids, hold: a.legal_hold ? "false" : "true" }}
                label={a.legal_hold ? "Remove legal hold" : "Place on legal hold"}
              />
              {(a.status === "rejected" || a.status === "withdrawn") && !a.legal_hold ? (
                <AnonymiseForm {...ids} />
              ) : null}
            </Gate>
          </div>
        </RefPanel>
      ) : null}
    </>
  );

  return (
    <RecruitmentFrame
      context={context}
      current={null}
      title={name}
      leading={<InitialsAvatar name={anonymised ? null : name} size={52} muted={anonymised} />}
      primaryAction={
        !anonymised ? (
          <span className="flex flex-wrap gap-2">
            <a
              href={`mailto:${a.email}`}
              className="inline-flex h-11 items-center rounded-md border border-[rgba(0,90,96,0.35)] bg-surface px-3 text-sm font-semibold text-chelth-navy hover:bg-surface-muted sm:h-9"
            >
              Email<span className="sr-only"> applicant</span>
            </a>
            {a.phone ? (
              <a
                href={`tel:${a.phone.replace(/[^\d+]/g, "")}`}
                className="inline-flex h-11 items-center rounded-md border border-[rgba(0,90,96,0.35)] bg-surface px-3 text-sm font-semibold text-chelth-navy hover:bg-surface-muted sm:h-9"
              >
                Call<span className="sr-only"> applicant</span>
              </a>
            ) : null}
          </span>
        ) : undefined
      }
      back={
        <Link
          href={recruitmentHref(organisationId, "/applications") as Route}
          className="text-sm font-medium text-primary underline underline-offset-4"
        >
          ← Applications
        </Link>
      }
      meta={
        <span className="flex flex-wrap items-center gap-3">
          <RefChip tone={APPLICATION_STATUS_TONES[status]}>
            {APPLICATION_STATUS_LABELS[status]}
          </RefChip>
          <RecordMeta>{a.reference}</RecordMeta>
          <RecordMeta>
            {role}
            {job ? ` · ${job.title}` : " · General application"}
          </RecordMeta>
          {a.submitted_at ? (
            <RecordMeta>Submitted {dateOnlyLocal.format(new Date(a.submitted_at))}</RecordMeta>
          ) : null}
          <RecordMeta>
            {a.assigned_recruiter_profile_id
              ? `Recruiter: ${memberName(a.assigned_recruiter_profile_id)}`
              : "No recruiter assigned"}
          </RecordMeta>
          {a.legal_hold ? <RefChip tone="warning">Legal hold</RefChip> : null}
        </span>
      }
    >
      {/* Phones: the stage's next step, then the record, then the final
          hiring decision and the restricted retention controls (a hired
          applicant's invitation moves to the top). Desktop: record left,
          actions right. */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:grid-rows-[auto_auto_1fr] xl:items-start">
        <div className="flex flex-col gap-5 empty:hidden xl:col-start-2 xl:row-start-1">
          {nextStepPanel}
        </div>
        <RefPanel
          title="Applicant"
          titleId="applicant-heading"
          className="xl:col-start-1 xl:row-span-3 xl:row-start-1"
        >
          {/* Eight sections: only the tab ROW scrolls inside the panel (it
              would otherwise run under the action column on narrower
              desktops). If the whole tabs block scrolled, selecting a
              right-hand tab would shift the panel content off-screen too
              (P0-E9-4A.3-R2). */}
          <div className="min-w-0 px-[5px] pb-2 [&_[role=tablist]]:[scrollbar-width:thin] [&_[role=tablist]]:overflow-x-auto [&_[role=tablist]]:overflow-y-hidden">
            <DetailsTabs
              label="Applicant sections"
              tabs={tabs}
              mobilePrimary={["overview", "documents"]}
              hashPrefix="section-"
            />
          </div>
        </RefPanel>
        <div
          className={cn(
            "flex flex-col gap-5 empty:hidden xl:col-start-2 xl:row-start-2",
            converted && "max-xl:order-first",
          )}
        >
          {hirePanels}
        </div>
        <div className="flex flex-col gap-5 empty:hidden xl:col-start-2 xl:row-start-3">
          {retentionPanel}
        </div>
      </div>
    </RecruitmentFrame>
  );
}
