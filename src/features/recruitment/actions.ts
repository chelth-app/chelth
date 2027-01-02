"use server";

/**
 * Recruitment Server Actions (agency workspace). Authorization, state rules,
 * events and audit live in the recruitment_* RPCs (migration 20261020100300);
 * `organisationId` in forms is used for navigation and revalidation only —
 * every RPC derives the agency from the target row.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { deliverIssuedInvite, type IssuedInvite } from "@/features/organisations";
import { type ActionState, runAction } from "@/lib/actions/run-action";
import { requireAuthIdentity } from "@/lib/auth/session";
import { ROLES } from "@/lib/authz";
import { zonedLocalToInstant } from "@/lib/domain/attendance";
import {
  closingDateAllows,
  formDefinitionSchema,
  isReopen,
  RECRUITMENT_DOCUMENT_BUCKET,
} from "@/lib/domain/recruitment";
import { SIGNED_URL_TTL_SECONDS } from "@/lib/domain/credentials";
import { AppError, normalizeError } from "@/lib/errors";
import { logger } from "@/lib/logging";
import { redirectToExternalUrl } from "@/lib/navigation";
import { trustedAppOrigin } from "@/lib/security/trusted-app-origin";
import { getIntakeClient, isIntakeConfigured } from "@/lib/supabase/intake";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formDataToObject, parseInput } from "@/lib/validation";

import {
  addNoteSchema,
  applicationActionSchema,
  assignSchema,
  hireSchema,
  legalHoldSchema,
  openDocumentSchema,
  organisationOnlySchema,
  recordOfferSchema,
  removeLogoSchema,
  saveFormSchema,
  saveJobSchema,
  savePageSchema,
  saveRetentionSchema,
  scheduleInterviewSchema,
  setJobStatusSchema,
  setOfferStatusSchema,
  setPublishedSchema,
  transitionSchema,
  updateInterviewSchema,
} from "./schemas";

function recruitmentPath(organisationId: string, rest = "") {
  return `/app/organisations/${organisationId}/recruitment${rest}` as const;
}

function applicationPath(organisationId: string, applicationId: string) {
  return recruitmentPath(organisationId, `/applications/${applicationId}`);
}

async function rpcClient() {
  await requireAuthIdentity();
  return createSupabaseServerClient();
}

// -----------------------------------------------------------------------------
// Setup, page, retention, form
// -----------------------------------------------------------------------------
export async function ensureSetupAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.ensureSetup", async () => {
    const input = parseInput(organisationOnlySchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_ensure_setup", {
      p_organisation_id: input.organisationId,
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId), "layout");
    return null;
  });
}

export async function savePageAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.savePage", async () => {
    const input = parseInput(savePageSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_save_page", {
      p_organisation_id: input.organisationId,
      p_public_slug: input.publicSlug,
      ...(input.headline ? { p_headline: input.headline } : {}),
      ...(input.introduction ? { p_introduction: input.introduction } : {}),
      ...(input.accentColor ? { p_accent_color: input.accentColor } : {}),
      ...(input.contactEmail ? { p_contact_email: input.contactEmail } : {}),
      ...(input.contactPhone ? { p_contact_phone: input.contactPhone } : {}),
      p_show_contact: input.showContact,
      ...(input.privacyNotice ? { p_privacy_notice: input.privacyNotice } : {}),
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId), "layout");
    return null;
  });
}

export async function setPublishedAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.setPublished", async () => {
    const input = parseInput(setPublishedSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    if (!input.published) {
      // Unpublishing pauses every accepting opening: the administrator must
      // have seen (and confirmed) the current number. This pre-count only
      // saves a round trip; the database checks the confirmed number again
      // under the page row lock (CHK09), which is authoritative.
      const affected = await countAcceptingOpenings(supabase, input.organisationId);
      if ((input.confirmAffected ?? 0) !== affected) throw staleConfirmation(affected);
    }
    const { error } = await supabase.rpc("recruitment_confirm_page_publication", {
      p_organisation_id: input.organisationId,
      p_published: input.published,
      // Read only when unpublishing, where the database checks it.
      p_expected_affected: input.confirmAffected ?? 0,
    });
    if (error) {
      // The openings changed between the pre-count and the database update:
      // nothing was changed; show the new number and ask again.
      if (error.code === "CHK09") {
        throw staleConfirmation(await countAcceptingOpenings(supabase, input.organisationId));
      }
      throw error;
    }
    revalidatePath(recruitmentPath(input.organisationId), "layout");
    return null;
  });
}

/** The confirmed number of openings to pause no longer matches: ask again. */
function staleConfirmation(affected: number): AppError {
  return new AppError("VALIDATION_FAILED", {
    fieldErrors: {
      confirmAffected: [
        affected === 0
          ? "The openings changed since you opened this dialog. No openings are accepting applications now. Confirm to continue."
          : `Unpublishing pauses ${affected} ${affected === 1 ? "opening" : "openings"} that ${affected === 1 ? "is" : "are"} accepting applications. Confirm to continue.`,
      ],
    },
  });
}

/** Published openings still inside their closing date (RLS: the caller's agency only). */
async function countAcceptingOpenings(
  supabase: Awaited<ReturnType<typeof rpcClient>>,
  organisationId: string,
): Promise<number> {
  const { data, error } = await supabase
    .from("recruitment_job_openings")
    .select("closes_on")
    .eq("organisation_id", organisationId)
    .eq("status", "published");
  if (error) throw error;
  return data.filter((job) => closingDateAllows(job.closes_on)).length;
}

export async function removeLogoAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.removeLogo", async () => {
    const input = parseInput(removeLogoSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_remove_logo", {
      p_organisation_id: input.organisationId,
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId, "/sharing"));
    return null;
  });
}

export async function saveRetentionAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.saveRetention", async () => {
    const input = parseInput(saveRetentionSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_save_retention", {
      p_organisation_id: input.organisationId,
      p_unsuccessful_days: input.unsuccessfulDays,
      p_draft_days: input.draftDays,
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId, "/sharing"));
    return null;
  });
}

export async function saveFormAction(
  _state: ActionState<{ version: number }>,
  formData: FormData,
): Promise<ActionState<{ version: number }>> {
  return runAction("recruitment.saveForm", async () => {
    const input = parseInput(saveFormSchema, formDataToObject(formData));
    let raw: unknown;
    try {
      raw = JSON.parse(input.definition);
    } catch {
      throw new AppError("VALIDATION_FAILED", { internalMessage: "Form definition is not JSON" });
    }
    const definition = parseInput(formDefinitionSchema, raw);
    const supabase = await rpcClient();
    const { data, error } = await supabase.rpc("recruitment_save_form", {
      p_organisation_id: input.organisationId,
      p_definition: definition,
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId, "/form"));
    return { version: data };
  });
}

// -----------------------------------------------------------------------------
// Job openings
// -----------------------------------------------------------------------------
export async function saveJobAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  let target: string | null = null;
  const result = await runAction("recruitment.saveJob", async () => {
    const input = parseInput(saveJobSchema, {
      ...formDataToObject(formData),
      employmentTypes: formData.getAll("employmentTypes"),
      shiftPreferences: formData.getAll("shiftPreferences"),
    });
    const supabase = await rpcClient();
    const { data, error } = await supabase.rpc("recruitment_save_job", {
      p_organisation_id: input.organisationId,
      ...(input.jobId ? { p_job_id: input.jobId } : {}),
      p_slug: input.slug,
      p_title: input.title,
      ...(input.disciplineKey ? { p_discipline_key: input.disciplineKey } : {}),
      p_employment_types: input.employmentTypes,
      ...(input.description ? { p_description: input.description } : {}),
      ...(input.requiredExperience ? { p_required_experience: input.requiredExperience } : {}),
      ...(input.qualifications ? { p_qualifications: input.qualifications } : {}),
      ...(input.locations ? { p_locations: input.locations } : {}),
      p_shift_preferences: input.shiftPreferences,
      ...(input.compensationMin !== undefined ? { p_compensation_min: input.compensationMin } : {}),
      ...(input.compensationMax !== undefined ? { p_compensation_max: input.compensationMax } : {}),
      ...(input.compensationCurrency
        ? { p_compensation_currency: input.compensationCurrency }
        : {}),
      ...(input.compensationPeriod ? { p_compensation_period: input.compensationPeriod } : {}),
      ...(input.closesOn ? { p_closes_on: input.closesOn } : {}),
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId, "/jobs"));
    target = recruitmentPath(input.organisationId, `/jobs/${data}`);
    return null;
  });
  if (result.ok && target) redirect(target);
  return result;
}

export async function setJobStatusAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.setJobStatus", async () => {
    const input = parseInput(setJobStatusSchema, formDataToObject(formData));
    if (input.status === "published" && input.confirmPublish !== "true") {
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: { confirmPublish: ["Confirm that you want to publish this opening."] },
      });
    }
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_set_job_status", {
      p_job_id: input.jobId,
      p_status: input.status,
    });
    if (error) throw error;
    revalidatePath(recruitmentPath(input.organisationId, "/jobs"), "layout");
    return null;
  });
}

// -----------------------------------------------------------------------------
// Pipeline
// -----------------------------------------------------------------------------
export async function transitionApplicationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.transition", async () => {
    const input = parseInput(transitionSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { data: current, error: readError } = await supabase
      .from("recruitment_applications")
      .select("status")
      .eq("id", input.applicationId)
      .maybeSingle();
    if (readError) throw readError;
    if (
      current &&
      current.status !== "draft" &&
      isReopen(current.status, input.toStatus) &&
      !input.reason
    ) {
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: { reason: ["Give a reason for reopening this application."] },
      });
    }
    const { error } = await supabase.rpc("recruitment_transition_application", {
      p_application_id: input.applicationId,
      p_to_status: input.toStatus,
      ...(input.reason ? { p_reason: input.reason } : {}),
      p_notify_applicant: input.toStatus === "rejected" && input.notifyApplicant,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    revalidatePath(recruitmentPath(input.organisationId, "/applications"));
    return null;
  });
}

export async function assignRecruiterAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.assign", async () => {
    const input = parseInput(assignSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_assign_recruiter", {
      p_application_id: input.applicationId,
      ...(input.profileId ? { p_profile_id: input.profileId } : {}),
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

export async function addNoteAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  return runAction("recruitment.addNote", async () => {
    const input = parseInput(addNoteSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_add_note", {
      p_application_id: input.applicationId,
      p_body: input.body,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

// -----------------------------------------------------------------------------
// Interviews
// -----------------------------------------------------------------------------
function toInstant(local: string, timezone: string): string {
  const [date = "", time = ""] = local.split("T");
  const instant = zonedLocalToInstant(date, time, timezone);
  if (!instant) {
    throw new AppError("VALIDATION_FAILED", {
      fieldErrors: { startsAtLocal: ["That time does not exist in the chosen timezone."] },
    });
  }
  if (new Date(instant).getTime() <= Date.now()) {
    throw new AppError("VALIDATION_FAILED", {
      fieldErrors: { startsAtLocal: ["Choose a time in the future."] },
    });
  }
  return instant;
}

export async function scheduleInterviewAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.scheduleInterview", async () => {
    const input = parseInput(scheduleInterviewSchema, formDataToObject(formData));
    const startsAt = toInstant(input.startsAtLocal, input.timezone);
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_schedule_interview", {
      p_application_id: input.applicationId,
      p_starts_at: startsAt,
      p_duration_minutes: input.durationMinutes,
      p_timezone: input.timezone,
      p_method: input.method,
      ...(input.interviewerProfileId
        ? { p_interviewer_profile_id: input.interviewerProfileId }
        : {}),
      ...(input.location ? { p_location: input.location } : {}),
      ...(input.meetingUrl ? { p_meeting_url: input.meetingUrl } : {}),
      ...(input.internalNotes ? { p_internal_notes: input.internalNotes } : {}),
      p_notify_applicant: input.notifyApplicant,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

export async function updateInterviewAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.updateInterview", async () => {
    const input = parseInput(updateInterviewSchema, formDataToObject(formData));
    let startsAt: string | undefined;
    if (input.action === "reschedule") {
      if (!input.startsAtLocal || !input.timezone) {
        throw new AppError("VALIDATION_FAILED", {
          fieldErrors: { startsAtLocal: ["Choose the new date and time."] },
        });
      }
      startsAt = toInstant(input.startsAtLocal, input.timezone);
    }
    if (input.action === "complete" && !input.outcome) {
      throw new AppError("VALIDATION_FAILED", { fieldErrors: { outcome: ["Choose an outcome."] } });
    }
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_update_interview", {
      p_interview_id: input.interviewId,
      p_action: input.action,
      ...(startsAt ? { p_starts_at: startsAt } : {}),
      ...(input.action === "reschedule" && input.timezone ? { p_timezone: input.timezone } : {}),
      ...(input.outcome ? { p_outcome: input.outcome } : {}),
      ...(input.outcomeNotes ? { p_outcome_notes: input.outcomeNotes } : {}),
      p_notify_applicant: input.notifyApplicant,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

// -----------------------------------------------------------------------------
// Conditional offers
// -----------------------------------------------------------------------------
export async function recordOfferAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.recordOffer", async () => {
    const input = parseInput(recordOfferSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_record_offer", {
      p_application_id: input.applicationId,
      ...(input.disciplineKey ? { p_discipline_key: input.disciplineKey } : {}),
      ...(input.employmentType ? { p_employment_type: input.employmentType } : {}),
      ...(input.expectedStartDate ? { p_expected_start_date: input.expectedStartDate } : {}),
      ...(input.conditions ? { p_conditions: input.conditions } : {}),
      ...(input.internalNotes ? { p_internal_notes: input.internalNotes } : {}),
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

export async function setOfferStatusAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.setOfferStatus", async () => {
    const input = parseInput(setOfferStatusSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_set_offer_status", {
      p_offer_id: input.offerId,
      p_status: input.status,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

// -----------------------------------------------------------------------------
// Hire and onboard
// -----------------------------------------------------------------------------
export type HireOutcome =
  | { kind: "invited"; invite: IssuedInvite }
  | { kind: "linked" }
  | { kind: "already_converted" }
  | {
      kind: "existing_worker";
      workers: { workerId: string; displayName: string | null; status: string }[];
    };

/**
 * Hire: the database converts once (row lock, idempotent), issuing the worker
 * invitation through the EXISTING invitation service; this action only
 * delivers the email post-commit. An existing same-agency account is offered
 * for linking instead (never duplicated).
 */
export async function hireApplicantAction(
  _state: ActionState<HireOutcome>,
  formData: FormData,
): Promise<ActionState<HireOutcome>> {
  return runAction("recruitment.hire", async (): Promise<HireOutcome> => {
    const input = parseInput(hireSchema, formDataToObject(formData));
    // SEC1: a hire that may issue a worker invitation needs the trusted origin;
    // checked before the database converts the applicant. Linking an existing
    // worker issues no invitation.
    const inviteOrigin = input.linkWorkerId ? null : trustedAppOrigin();
    const supabase = await rpcClient();
    const { data, error } = await supabase.rpc("recruitment_hire_applicant", {
      p_application_id: input.applicationId,
      ...(input.linkWorkerId ? { p_link_worker_id: input.linkWorkerId } : {}),
    });

    if (error) {
      if (normalizeError(error).code !== "RECRUITMENT_EXISTING_WORKER") throw error;
      const { data: workers, error: findError } = await supabase.rpc(
        "recruitment_find_existing_worker",
        { p_application_id: input.applicationId },
      );
      if (findError) throw findError;
      return {
        kind: "existing_worker",
        workers: workers.map((worker) => ({
          workerId: worker.worker_id,
          displayName: worker.display_name,
          status: worker.worker_status,
        })),
      };
    }

    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    revalidatePath(recruitmentPath(input.organisationId, "/applications"));
    const row = data[0];
    if (!row) throw new AppError("INTERNAL", { internalMessage: "hire returned no row" });
    if (row.already_converted) return { kind: "already_converted" };
    if (row.linked_worker_id) return { kind: "linked" };
    if (!row.invite_id || !row.invite_token || !row.invite_expires_at) {
      throw new AppError("INTERNAL", { internalMessage: "hire returned no invitation" });
    }

    const { data: application } = await supabase
      .from("recruitment_applications")
      .select("email")
      .eq("id", input.applicationId)
      .maybeSingle();
    if (!application) throw new AppError("NOT_FOUND");
    const invite = await deliverIssuedInvite({
      origin: inviteOrigin ?? trustedAppOrigin(),
      organisationId: input.organisationId,
      inviteId: row.invite_id,
      email: application.email,
      roleKey: ROLES.AGENCY_HEALTHCARE_WORKER,
      token: row.invite_token,
      expiresAt: row.invite_expires_at,
      reissued: row.invite_reissued ?? false,
    });
    return { kind: "invited", invite };
  });
}

export async function resendHireInvitationAction(
  _state: ActionState<IssuedInvite>,
  formData: FormData,
): Promise<ActionState<IssuedInvite>> {
  return runAction("recruitment.resendHireInvitation", async () => {
    const input = parseInput(applicationActionSchema, formDataToObject(formData));
    // SEC1: checked before the token is rotated.
    const origin = trustedAppOrigin();
    const supabase = await rpcClient();
    const { data, error } = await supabase.rpc("recruitment_resend_hire_invitation", {
      p_application_id: input.applicationId,
    });
    if (error) throw error;
    const row = data[0];
    if (!row) throw new AppError("INTERNAL", { internalMessage: "resend returned no row" });
    const { data: application } = await supabase
      .from("recruitment_applications")
      .select("email")
      .eq("id", input.applicationId)
      .maybeSingle();
    if (!application) throw new AppError("NOT_FOUND");
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return deliverIssuedInvite({
      origin,
      organisationId: input.organisationId,
      inviteId: row.invite_id,
      email: application.email,
      roleKey: ROLES.AGENCY_HEALTHCARE_WORKER,
      token: row.invite_token,
      expiresAt: row.invite_expires_at,
      reissued: true,
    });
  });
}

// -----------------------------------------------------------------------------
// Documents: audited gate → 60 s signed URL → redirect. URL never stored/logged.
// -----------------------------------------------------------------------------
export async function openApplicantDocumentAction(formData: FormData): Promise<void> {
  const input = parseInput(openDocumentSchema, formDataToObject(formData));
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc("recruitment_authorize_document_access", {
    p_document_id: input.documentId,
  });
  if (error) throw error;
  const path = data[0]?.object_path;
  if (!path) throw new AppError("FORBIDDEN", { internalMessage: "Document access denied" });
  const signed = await supabase.storage
    .from(RECRUITMENT_DOCUMENT_BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
  if (signed.error)
    throw new AppError("FORBIDDEN", { internalMessage: "Storage refused signed URL" });
  redirectToExternalUrl(signed.data.signedUrl);
}

// -----------------------------------------------------------------------------
// Retention
// -----------------------------------------------------------------------------
export async function setLegalHoldAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.setLegalHold", async () => {
    const input = parseInput(legalHoldSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { error } = await supabase.rpc("recruitment_set_legal_hold", {
      p_application_id: input.applicationId,
      p_hold: input.hold,
    });
    if (error) throw error;
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    return null;
  });
}

/** Deletes a rejected / withdrawn applicant's personal data and files. */
export async function anonymiseApplicationAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.anonymise", async () => {
    const input = parseInput(applicationActionSchema, formDataToObject(formData));
    const supabase = await rpcClient();
    const { data, error } = await supabase.rpc("recruitment_anonymise_application", {
      p_application_id: input.applicationId,
    });
    if (error) throw error;
    const paths = data.map((row) => row.object_path).filter(Boolean);
    if (paths.length > 0) {
      // Purged by the server-held intake principal (the only identity Storage
      // lets delete applicant files). The record is already anonymised and
      // its documents marked deleted, so a leftover object is unreadable by
      // any user and is retried by the cleanup route.
      const removed = isIntakeConfigured()
        ? await (await getIntakeClient()).storage.from(RECRUITMENT_DOCUMENT_BUCKET).remove(paths)
        : { data: [], error: new Error("intake not configured") };
      if (removed.error || removed.data.length < paths.length) {
        logger.warn("Applicant files not removed", {
          applicationId: input.applicationId,
          count: paths.length,
          removed: removed.data?.length ?? 0,
        });
      }
    }
    revalidatePath(applicationPath(input.organisationId, input.applicationId));
    revalidatePath(recruitmentPath(input.organisationId, "/applications"));
    return null;
  });
}
