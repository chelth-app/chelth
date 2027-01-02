"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";

import { FormAlert, fieldErrorsFor } from "@/components/forms/form-alert";
import { SubmitButton } from "@/components/forms/submit-button";
import { IssuedInviteLink } from "@/components/shared/issued-invite-link";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { MobileDisclosure } from "@/components/ui/mobile-disclosure";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  APPLICATION_STATUS_LABELS,
  type ApplicationStatus,
  COMPENSATION_PERIOD_LABELS,
  COMPENSATION_PERIODS,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  INTERVIEW_METHOD_LABELS,
  INTERVIEW_METHODS,
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_OUTCOMES,
  type InterviewMethod,
  isReopen,
  nextStatuses,
  SHIFT_PREFERENCE_LABELS,
  SHIFT_PREFERENCES,
  slugify,
  TRANSITION_ACTION_LABELS,
} from "@/lib/domain/recruitment";

import {
  addNoteAction,
  anonymiseApplicationAction,
  assignRecruiterAction,
  ensureSetupAction,
  hireApplicantAction,
  recordOfferAction,
  resendHireInvitationAction,
  saveJobAction,
  savePageAction,
  saveRetentionAction,
  scheduleInterviewAction,
  transitionApplicationAction,
  updateInterviewAction,
} from "../../actions";
import { useOpeningEditor } from "./publishing";

type Ids = { organisationId: string; applicationId: string };

function Hidden({ values }: { values: Record<string, string> }) {
  return (
    <>
      {Object.entries(values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

function Check({
  name,
  label,
  defaultChecked,
}: {
  name: string;
  label: string;
  defaultChecked?: boolean;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2.5 text-sm text-foreground sm:min-h-9">
      <input type="checkbox" name={name} defaultChecked={defaultChecked} className="size-4" />
      {label}
    </label>
  );
}

function CheckGroup({
  legend,
  name,
  options,
  defaults,
}: {
  legend: string;
  name: string;
  options: readonly { value: string; label: string }[];
  defaults: readonly string[];
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-sm font-medium text-foreground">{legend}</legend>
      <div className="flex flex-wrap gap-x-5">
        {options.map((option) => (
          <label key={option.value} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
            <input
              type="checkbox"
              name={name}
              value={option.value}
              defaultChecked={defaults.includes(option.value)}
              className="size-4"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// -----------------------------------------------------------------------------
// Setup and page settings
// -----------------------------------------------------------------------------
export function SetupRecruitmentForm({ organisationId }: { organisationId: string }) {
  const [state, action] = useActionState(ensureSetupAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <Hidden values={{ organisationId }} />
      <SubmitButton className="w-fit">Set up recruitment</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export type PageSettingsValues = {
  publicSlug: string;
  headline: string | null;
  introduction: string | null;
  accentColor: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  showContact: boolean;
  privacyNotice: string | null;
  isPublished: boolean;
};

export function PageSettingsForm({
  organisationId,
  page,
  colourWord = "colour",
  privacyVersion,
}: {
  organisationId: string;
  page: PageSettingsValues;
  /** "colour" (en-GB) or "color" (en-US), from the organisation's locale. */
  colourWord?: "colour" | "color";
  /** The saved privacy notice version, for the collapsed phone summary. */
  privacyVersion?: number;
}) {
  const [state, action] = useActionState(savePageAction, null);
  const legend = "font-display text-[15px] font-semibold text-chelth-navy";
  // Phones (UX1A): two collapsible groups inside the one form, so the save
  // boundary is unchanged. A group starts open while it has nothing saved.
  return (
    <form
      action={action}
      // Submitted inside a transition (UX1A) so a refused save keeps what was
      // typed: React resets a form after its action runs, which threw away
      // unsaved edits whenever validation failed. The action attribute stays
      // for submission without JavaScript; pending state still reaches the
      // submit button through useFormStatus.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
      className="flex flex-col gap-6"
      noValidate
    >
      <Hidden values={{ organisationId }} />
      <MobileDisclosure
        label="Headline, address and contact"
        defaultOpen={!page.headline && !page.introduction}
        summary={page.headline ?? "No headline yet."}
      >
        <div className="flex flex-col gap-6">
          <fieldset className="grid gap-4">
            <legend className={`${legend} mb-3`}>What applicants see first</legend>
            <FormField
              id="page-headline"
              label="Headline"
              description="One short line, for example: Nursing and care roles across the region."
              errors={fieldErrorsFor(state, "headline")}
            >
              <Input name="headline" defaultValue={page.headline ?? ""} maxLength={120} />
            </FormField>
            <FormField
              id="page-intro"
              label="Introduction"
              description="A few sentences about working with your agency. Shown under the headline."
              errors={fieldErrorsFor(state, "introduction")}
            >
              <Textarea
                name="introduction"
                rows={4}
                defaultValue={page.introduction ?? ""}
                maxLength={2000}
              />
            </FormField>
          </fieldset>
          <fieldset className="grid gap-4 md:grid-cols-2">
            <legend className={`${legend} mb-3`}>Address and {colourWord}</legend>
            <FormField
              id="page-slug"
              label="Page address"
              required
              description={
                page.isPublished
                  ? "Unpublish the page before changing its address, so shared links keep working."
                  : "Lowercase letters, numbers and hyphens. Used in /apply/…"
              }
              errors={fieldErrorsFor(state, "publicSlug")}
            >
              <Input
                name="publicSlug"
                defaultValue={page.publicSlug}
                maxLength={63}
                readOnly={page.isPublished}
              />
            </FormField>
            <FormField
              id="page-accent"
              label={`Accent ${colourWord}`}
              description={`A dark hex ${colourWord} such as #0f4c5c. If white text would be hard to read on it, the page uses Chelth teal instead; your saved ${colourWord} is kept.`}
              errors={fieldErrorsFor(state, "accentColor")}
            >
              <Input
                name="accentColor"
                defaultValue={page.accentColor ?? ""}
                maxLength={7}
                placeholder="#00666c"
              />
            </FormField>
          </fieldset>
          <fieldset className="grid gap-4 md:grid-cols-2">
            <legend className={`${legend} mb-3`}>Contact details</legend>
            <FormField
              id="page-email"
              label="Contact email"
              errors={fieldErrorsFor(state, "contactEmail")}
            >
              <Input
                name="contactEmail"
                type="email"
                autoComplete="email"
                defaultValue={page.contactEmail ?? ""}
                maxLength={320}
              />
            </FormField>
            <FormField
              id="page-phone"
              label="Contact phone"
              errors={fieldErrorsFor(state, "contactPhone")}
            >
              <Input
                name="contactPhone"
                type="tel"
                autoComplete="tel"
                defaultValue={page.contactPhone ?? ""}
                maxLength={40}
              />
            </FormField>
            <div className="md:col-span-2">
              <Check
                name="showContact"
                label="Show the contact details on the public page"
                defaultChecked={page.showContact}
              />
            </div>
          </fieldset>
        </div>
      </MobileDisclosure>
      <MobileDisclosure
        label="Privacy notice"
        defaultOpen={!page.privacyNotice}
        summary={
          page.privacyNotice
            ? `Saved${privacyVersion ? ` (version ${privacyVersion})` : ""}. Shown to applicants before they start and when they submit.`
            : undefined
        }
      >
        <fieldset className="grid gap-4">
          <legend className={`${legend} mb-3 max-md:sr-only`}>Privacy</legend>
          <FormField
            id="page-privacy"
            label="Privacy notice"
            required
            description="Shown to applicants before they start and when they submit. Required to publish. Changing it creates a new notice version."
            errors={fieldErrorsFor(state, "privacyNotice")}
          >
            <Textarea
              name="privacyNotice"
              rows={8}
              defaultValue={page.privacyNotice ?? ""}
              maxLength={8000}
            />
          </FormField>
        </fieldset>
      </MobileDisclosure>
      <div className="flex flex-col gap-2">
        <SubmitButton className="w-fit">Save page</SubmitButton>
        <FormAlert state={state} successMessage="Page saved." />
      </div>
    </form>
  );
}

export function RetentionForm({
  organisationId,
  unsuccessfulDays,
  draftDays,
}: {
  organisationId: string;
  unsuccessfulDays: number;
  draftDays: number;
}) {
  const [state, action] = useActionState(saveRetentionAction, null);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2" noValidate>
      <Hidden values={{ organisationId }} />
      <FormField
        id="retention-unsuccessful"
        label="Keep unsuccessful applications (days)"
        required
        errors={fieldErrorsFor(state, "unsuccessfulDays")}
      >
        <Input
          name="unsuccessfulDays"
          type="number"
          min={30}
          max={2555}
          defaultValue={unsuccessfulDays}
        />
      </FormField>
      <FormField
        id="retention-drafts"
        label="Keep unfinished drafts (days)"
        required
        errors={fieldErrorsFor(state, "draftDays")}
      >
        <Input name="draftDays" type="number" min={1} max={90} defaultValue={draftDays} />
      </FormField>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <SubmitButton variant="outline" className="w-fit">
          Save retention
        </SubmitButton>
        <FormAlert state={state} successMessage="Retention saved." />
      </div>
    </form>
  );
}

// -----------------------------------------------------------------------------
// Job openings
// -----------------------------------------------------------------------------
export type JobFormValues = {
  id: string;
  slug: string;
  title: string;
  disciplineKey: string | null;
  employmentTypes: string[];
  description: string | null;
  requiredExperience: string | null;
  qualifications: string | null;
  locations: string | null;
  shiftPreferences: string[];
  compensationMin: number | null;
  compensationMax: number | null;
  compensationCurrency: string | null;
  compensationPeriod: string | null;
  closesOn: string | null;
  status: string;
};

export function JobForm({
  organisationId,
  job,
  disciplines,
  defaultCurrency,
}: {
  organisationId: string;
  job: JobFormValues | null;
  disciplines: { key: string; name: string }[];
  defaultCurrency: string;
}) {
  const [state, action] = useActionState(saveJobAction, null);
  const [slug, setSlug] = useState(job?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(job));
  const slugLocked = job?.status === "published";
  // Unsaved edits block publishing from the Status panel (P0-REC-UX2).
  const editor = useOpeningEditor();
  const setDirty = editor?.setDirty;
  useEffect(() => {
    if (state && !state.ok) setDirty?.(true);
  }, [state, setDirty]);
  return (
    <form
      action={action}
      className="grid gap-4 md:grid-cols-2"
      noValidate
      onChange={() => setDirty?.(true)}
      onSubmit={() => setDirty?.(false)}
    >
      <Hidden values={{ organisationId, ...(job ? { jobId: job.id } : {}) }} />
      <FormField id="job-title" label="Title" required errors={fieldErrorsFor(state, "title")}>
        <Input
          name="title"
          defaultValue={job?.title ?? ""}
          maxLength={120}
          onChange={(event) => {
            if (!slugTouched) setSlug(slugify(event.target.value));
          }}
        />
      </FormField>
      <FormField
        id="job-slug"
        label="Link name"
        required
        description={
          slugLocked
            ? "Close the opening to change its link."
            : "Used in the opening's public link."
        }
        errors={fieldErrorsFor(state, "slug")}
      >
        <Input
          name="slug"
          value={slug}
          maxLength={63}
          readOnly={slugLocked}
          onChange={(event) => {
            setSlugTouched(true);
            setSlug(event.target.value);
          }}
        />
      </FormField>
      <FormField id="job-discipline" label="Role" errors={fieldErrorsFor(state, "disciplineKey")}>
        <Select name="disciplineKey" defaultValue={job?.disciplineKey ?? ""}>
          <option value="">Any role</option>
          {disciplines.map((discipline) => (
            <option key={discipline.key} value={discipline.key}>
              {discipline.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="job-locations" label="Locations" errors={fieldErrorsFor(state, "locations")}>
        <Input name="locations" defaultValue={job?.locations ?? ""} maxLength={300} />
      </FormField>
      <div className="md:col-span-2">
        <CheckGroup
          legend="Type of work"
          name="employmentTypes"
          options={EMPLOYMENT_TYPES.map((value) => ({
            value,
            label: EMPLOYMENT_TYPE_LABELS[value],
          }))}
          defaults={job?.employmentTypes ?? []}
        />
      </div>
      <div className="md:col-span-2">
        <CheckGroup
          legend="Shifts"
          name="shiftPreferences"
          options={SHIFT_PREFERENCES.map((value) => ({
            value,
            label: SHIFT_PREFERENCE_LABELS[value],
          }))}
          defaults={job?.shiftPreferences ?? []}
        />
      </div>
      <FormField
        id="job-description"
        label="Description"
        className="md:col-span-2"
        errors={fieldErrorsFor(state, "description")}
      >
        <Textarea
          name="description"
          rows={6}
          defaultValue={job?.description ?? ""}
          maxLength={5000}
        />
      </FormField>
      <FormField
        id="job-experience"
        label="Experience"
        errors={fieldErrorsFor(state, "requiredExperience")}
      >
        <Textarea
          name="requiredExperience"
          rows={3}
          defaultValue={job?.requiredExperience ?? ""}
          maxLength={1000}
        />
      </FormField>
      <FormField
        id="job-qualifications"
        label="Qualifications"
        errors={fieldErrorsFor(state, "qualifications")}
      >
        <Textarea
          name="qualifications"
          rows={3}
          defaultValue={job?.qualifications ?? ""}
          maxLength={2000}
        />
      </FormField>
      <fieldset className="grid gap-4 sm:grid-cols-4 md:col-span-2">
        <legend className="mb-1.5 text-sm font-medium text-foreground">Pay range (optional)</legend>
        <FormField id="job-pay-min" label="From" errors={fieldErrorsFor(state, "compensationMin")}>
          <Input
            name="compensationMin"
            type="number"
            min={0}
            step="0.01"
            defaultValue={job?.compensationMin ?? ""}
          />
        </FormField>
        <FormField id="job-pay-max" label="To" errors={fieldErrorsFor(state, "compensationMax")}>
          <Input
            name="compensationMax"
            type="number"
            min={0}
            step="0.01"
            defaultValue={job?.compensationMax ?? ""}
          />
        </FormField>
        <FormField
          id="job-pay-currency"
          label="Currency"
          errors={fieldErrorsFor(state, "compensationCurrency")}
        >
          <Select
            name="compensationCurrency"
            defaultValue={job?.compensationCurrency ?? defaultCurrency}
          >
            {["USD", "GBP", "EUR", "CAD", "AUD"].map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          id="job-pay-period"
          label="Per"
          errors={fieldErrorsFor(state, "compensationPeriod")}
        >
          <Select name="compensationPeriod" defaultValue={job?.compensationPeriod ?? ""}>
            <option value="">Choose</option>
            {COMPENSATION_PERIODS.map((period) => (
              <option key={period} value={period}>
                {COMPENSATION_PERIOD_LABELS[period]}
              </option>
            ))}
          </Select>
        </FormField>
      </fieldset>
      <FormField
        id="job-closes"
        label="Applications close"
        errors={fieldErrorsFor(state, "closesOn")}
      >
        <Input name="closesOn" type="date" defaultValue={job?.closesOn ?? ""} />
      </FormField>
      <div className="flex flex-col gap-2 md:col-span-2">
        <SubmitButton className="w-fit">
          {job ? "Save opening" : "Create draft opening"}
        </SubmitButton>
        <FormAlert state={state} />
      </div>
    </form>
  );
}

// -----------------------------------------------------------------------------
// Pipeline
// -----------------------------------------------------------------------------
export function TransitionForm({
  organisationId,
  applicationId,
  status,
}: Ids & { status: ApplicationStatus }) {
  const [state, action] = useActionState(transitionApplicationAction, null);
  const options = nextStatuses(status).filter((next) => next !== "hired");
  const [toStatus, setToStatus] = useState<ApplicationStatus | "">(options[0] ?? "");
  if (options.length === 0) return null;
  const reopening = toStatus !== "" && isReopen(status, toStatus);
  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <FormField id="transition-to" label="Move to" errors={fieldErrorsFor(state, "toStatus")}>
        <Select
          name="toStatus"
          value={toStatus}
          onChange={(event) => setToStatus(event.target.value as ApplicationStatus)}
        >
          {options.map((next) => (
            <option key={next} value={next}>
              {TRANSITION_ACTION_LABELS[next]} ({APPLICATION_STATUS_LABELS[next]})
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        id="transition-reason"
        label={reopening ? "Reason for reopening" : "Reason (optional)"}
        required={reopening}
        description="Internal: never shown to the applicant."
        errors={fieldErrorsFor(state, "reason")}
      >
        <Textarea name="reason" rows={2} maxLength={500} />
      </FormField>
      {toStatus === "rejected" ? (
        <Check
          name="notifyApplicant"
          label="Email the applicant that their application is not progressing"
        />
      ) : null}
      {/* Secondary (UX1A): the stage's own next action is the page's primary. */}
      <SubmitButton
        variant={toStatus === "rejected" ? "danger" : "outline"}
        className="w-fit"
        size="sm"
      >
        Update status
      </SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function AssignForm({
  organisationId,
  applicationId,
  team,
  current,
}: Ids & { team: { profileId: string; displayName: string | null }[]; current: string | null }) {
  const [state, action] = useActionState(assignRecruiterAction, null);
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-end" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <FormField id="assign-recruiter" label="Recruiter" className="sm:flex-1">
        <Select name="profileId" defaultValue={current ?? ""}>
          <option value="">Unassigned</option>
          {team.map((member) => (
            <option key={member.profileId} value={member.profileId}>
              {member.displayName ?? "Unnamed member"}
            </option>
          ))}
        </Select>
      </FormField>
      <SubmitButton variant="outline" size="sm" className="w-fit">
        Assign
      </SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function NoteForm({ organisationId, applicationId }: Ids) {
  const [state, action] = useActionState(addNoteAction, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  return (
    <form ref={formRef} action={action} className="flex flex-col gap-2" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <FormField
        id="note-body"
        label="Add a note"
        description="Visible to your recruitment team only."
        errors={fieldErrorsFor(state, "body")}
      >
        <Textarea name="body" rows={3} maxLength={2000} />
      </FormField>
      <SubmitButton variant="outline" size="sm" className="w-fit">
        Add note
      </SubmitButton>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </form>
  );
}

// -----------------------------------------------------------------------------
// Interviews
// -----------------------------------------------------------------------------
export function InterviewForm({
  organisationId,
  applicationId,
  team,
  defaultTimezone,
}: Ids & { team: { profileId: string; displayName: string | null }[]; defaultTimezone: string }) {
  const [state, action] = useActionState(scheduleInterviewAction, null);
  const [method, setMethod] = useState<InterviewMethod>("video");
  return (
    <form action={action} className="grid gap-3 md:grid-cols-2" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <FormField
        id="interview-start"
        label="Date and time"
        required
        errors={fieldErrorsFor(state, "startsAtLocal")}
      >
        <Input name="startsAtLocal" type="datetime-local" />
      </FormField>
      <FormField
        id="interview-timezone"
        label="Timezone"
        required
        description="The interview's local time zone (IANA name)."
        errors={fieldErrorsFor(state, "timezone")}
      >
        <Input name="timezone" defaultValue={defaultTimezone} maxLength={64} />
      </FormField>
      <FormField
        id="interview-duration"
        label="Length (minutes)"
        required
        errors={fieldErrorsFor(state, "durationMinutes")}
      >
        <Input name="durationMinutes" type="number" min={10} max={480} defaultValue={30} />
      </FormField>
      <FormField id="interview-method" label="Method" required>
        <Select
          name="method"
          value={method}
          onChange={(event) => setMethod(event.target.value as InterviewMethod)}
        >
          {INTERVIEW_METHODS.map((value) => (
            <option key={value} value={value}>
              {INTERVIEW_METHOD_LABELS[value]}
            </option>
          ))}
        </Select>
      </FormField>
      {method === "video" ? (
        <FormField
          id="interview-url"
          label="Video call link"
          required
          errors={fieldErrorsFor(state, "meetingUrl")}
        >
          <Input name="meetingUrl" type="url" placeholder="https://" maxLength={500} />
        </FormField>
      ) : null}
      {method === "in_person" ? (
        <FormField
          id="interview-location"
          label="Where"
          required
          errors={fieldErrorsFor(state, "location")}
        >
          <Input name="location" maxLength={300} />
        </FormField>
      ) : null}
      <FormField id="interview-interviewer" label="Interviewer">
        <Select name="interviewerProfileId" defaultValue="">
          <option value="">Not set</option>
          {team.map((member) => (
            <option key={member.profileId} value={member.profileId}>
              {member.displayName ?? "Unnamed member"}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        id="interview-notes"
        label="Internal notes"
        className="md:col-span-2"
        errors={fieldErrorsFor(state, "internalNotes")}
      >
        <Textarea name="internalNotes" rows={2} maxLength={2000} />
      </FormField>
      <div className="flex flex-col gap-2 md:col-span-2">
        <Check
          name="notifyApplicant"
          label="Email the interview details to the applicant"
          defaultChecked
        />
        <SubmitButton size="sm" className="w-fit">
          Schedule interview
        </SubmitButton>
        <FormAlert state={state} />
      </div>
    </form>
  );
}

export function InterviewUpdateForm({
  organisationId,
  applicationId,
  interviewId,
  timezone,
}: Ids & { interviewId: string; timezone: string }) {
  const [state, action] = useActionState(updateInterviewAction, null);
  const [kind, setKind] = useState<"complete" | "reschedule" | "cancel" | "no_show">("complete");
  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <Hidden values={{ organisationId, applicationId, interviewId, timezone }} />
      <FormField id={`interview-action-${interviewId}`} label="Update">
        <Select
          name="action"
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          <option value="complete">Record outcome</option>
          <option value="reschedule">Reschedule</option>
          <option value="no_show">Mark as no-show</option>
          <option value="cancel">Cancel</option>
        </Select>
      </FormField>
      {kind === "complete" ? (
        <>
          <FormField
            id={`interview-outcome-${interviewId}`}
            label="Outcome"
            required
            errors={fieldErrorsFor(state, "outcome")}
          >
            <Select name="outcome" defaultValue="">
              <option value="">Choose</option>
              {INTERVIEW_OUTCOMES.map((value) => (
                <option key={value} value={value}>
                  {INTERVIEW_OUTCOME_LABELS[value]}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`interview-outcome-notes-${interviewId}`} label="Notes (internal)">
            <Textarea name="outcomeNotes" rows={2} maxLength={2000} />
          </FormField>
        </>
      ) : null}
      {kind === "reschedule" ? (
        <FormField
          id={`interview-new-start-${interviewId}`}
          label={`New date and time (${timezone})`}
          required
          errors={fieldErrorsFor(state, "startsAtLocal")}
        >
          <Input name="startsAtLocal" type="datetime-local" />
        </FormField>
      ) : null}
      {kind === "reschedule" || kind === "cancel" ? (
        <Check
          name="notifyApplicant"
          label="Email the applicant about this change"
          defaultChecked
        />
      ) : null}
      <SubmitButton variant={kind === "cancel" ? "danger" : "outline"} size="sm" className="w-fit">
        Save
      </SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

// -----------------------------------------------------------------------------
// Offers and hire
// -----------------------------------------------------------------------------
export function OfferForm({
  organisationId,
  applicationId,
  disciplines,
  defaultDiscipline,
}: Ids & { disciplines: { key: string; name: string }[]; defaultDiscipline: string | null }) {
  const [state, action] = useActionState(recordOfferAction, null);
  return (
    <form action={action} className="grid gap-3 md:grid-cols-2" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <FormField id="offer-discipline" label="Role">
        <Select name="disciplineKey" defaultValue={defaultDiscipline ?? ""}>
          <option value="">Not set</option>
          {disciplines.map((discipline) => (
            <option key={discipline.key} value={discipline.key}>
              {discipline.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="offer-type" label="Type of work">
        <Select name="employmentType" defaultValue="">
          <option value="">Not set</option>
          {EMPLOYMENT_TYPES.map((value) => (
            <option key={value} value={value}>
              {EMPLOYMENT_TYPE_LABELS[value]}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        id="offer-start"
        label="Expected start"
        errors={fieldErrorsFor(state, "expectedStartDate")}
      >
        <Input name="expectedStartDate" type="date" />
      </FormField>
      <FormField
        id="offer-conditions"
        label="Conditions"
        className="md:col-span-2"
        description="For example: subject to license verification and references."
        errors={fieldErrorsFor(state, "conditions")}
      >
        <Textarea name="conditions" rows={3} maxLength={2000} />
      </FormField>
      <FormField id="offer-notes" label="Internal notes" className="md:col-span-2">
        <Textarea name="internalNotes" rows={2} maxLength={2000} />
      </FormField>
      <div className="flex flex-col gap-2 md:col-span-2">
        <SubmitButton size="sm" className="w-fit">
          Record conditional offer
        </SubmitButton>
        <FormAlert state={state} />
      </div>
    </form>
  );
}

export function HireForm({
  organisationId,
  applicationId,
  converted,
  emphasis = "primary",
}: Ids & {
  converted: boolean;
  /** Visual weight only (UX1A): "outline" while hiring is not the stage's next step. */
  emphasis?: "primary" | "outline";
}) {
  const [state, action] = useActionState(hireApplicantAction, null);
  const outcome = state?.ok ? state.data : null;
  return (
    <div className="flex flex-col gap-3">
      {outcome?.kind === "invited" ? <IssuedInviteLink invite={outcome.invite} /> : null}
      {outcome?.kind === "linked" ? (
        <p
          role="status"
          className="rounded-md bg-success-soft p-3 text-sm text-success-soft-foreground"
        >
          Hired and linked to the existing worker record.
        </p>
      ) : null}
      {outcome?.kind === "already_converted" ? (
        <p role="status" className="rounded-md bg-info-soft p-3 text-sm text-info-soft-foreground">
          This applicant was already hired.
        </p>
      ) : null}
      {outcome?.kind === "existing_worker" ? (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
        >
          <p>
            Someone with this email is already a member of your agency. Link the applicant to their
            worker record instead of sending a new invitation.
          </p>
          {outcome.workers.length === 0 ? (
            <p>They have no worker record yet. Add one from Workforce, then try again.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {outcome.workers.map((worker) => (
                <li key={worker.workerId}>
                  <form action={action} className="flex flex-wrap items-center gap-3">
                    <Hidden
                      values={{ organisationId, applicationId, linkWorkerId: worker.workerId }}
                    />
                    <span>
                      {worker.displayName ?? "Unnamed worker"} ({worker.status})
                    </span>
                    <SubmitButton size="sm" variant="outline">
                      Hire and link
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {outcome === null && !converted ? (
        <form action={action} className="flex flex-col gap-2">
          <Hidden values={{ organisationId, applicationId }} />
          <p className="text-sm text-slate-600">
            Hiring sends a worker invitation to the applicant&apos;s email. Their credentials stay
            unverified until your compliance team checks them, and they cannot be assigned to shifts
            until they are eligible.
          </p>
          <SubmitButton className="w-fit" size="sm" variant={emphasis}>
            Hire and send invitation
          </SubmitButton>
        </form>
      ) : null}
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </div>
  );
}

export function ResendInviteForm({ organisationId, applicationId }: Ids) {
  const [state, action] = useActionState(resendHireInvitationAction, null);
  return (
    <div className="flex flex-col gap-2">
      {state?.ok ? <IssuedInviteLink invite={state.data} /> : null}
      <form action={action}>
        <Hidden values={{ organisationId, applicationId }} />
        <SubmitButton variant="outline" size="sm">
          Resend invitation
        </SubmitButton>
      </form>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </div>
  );
}

export function AnonymiseForm({ organisationId, applicationId }: Ids) {
  const [state, action] = useActionState(anonymiseApplicationAction, null);
  return (
    <form action={action} className="flex flex-col gap-2" noValidate>
      <Hidden values={{ organisationId, applicationId }} />
      <label className="flex items-start gap-2.5 text-sm text-foreground">
        <input type="checkbox" required className="mt-0.5 size-4" />I understand this permanently
        deletes the applicant&apos;s personal details, answers and files. The pipeline history is
        kept without personal data.
      </label>
      <SubmitButton variant="danger" size="sm" className="w-fit">
        Delete applicant data
      </SubmitButton>
      <FormAlert state={state} successMessage="Applicant data deleted." />
    </form>
  );
}
