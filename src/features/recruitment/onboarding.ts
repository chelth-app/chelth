import "server-only";

import { z } from "zod";

import { requireAuthIdentity } from "@/lib/auth/session";
import { logger } from "@/lib/logging";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/*
 * Onboarding continuity (P0-E9-4A.3-R1): what a hired worker may see of their
 * OWN application at this agency, through recruitment_worker_onboarding
 * (explicit application → worker record link; same agency; current worker
 * record). Never includes notes, interviews, offers, references, answers,
 * contact or availability details.
 */

const text = z.string().nullish();

const declaredSchema = z.object({
  index: z.number().int().min(0),
  name: text,
  issuing_authority: text,
  jurisdiction: text,
  expiry_date: text,
  credential_type_key: text,
  credential_type_name: text,
  requires_number: z.boolean(),
  requires_issue_date: z.boolean(),
  requires_expiry_date: z.boolean(),
  jurisdiction_rule: text,
  credential_id: z.uuid().nullish(),
});

const onboardingSchema = z.object({
  application_id: z.uuid(),
  reference: z.string(),
  confirmed_at: text,
  display_name: text,
  application_name: z.string(),
  role: text,
  assigned_roles: z.array(z.string()),
  start_date: text,
  declared_credentials: z.array(declaredSchema),
  documents: z.array(
    z.object({
      id: z.uuid(),
      category: z.string(),
      file_name: z.string(),
      mime_type: z.enum(["application/pdf", "image/jpeg", "image/png"]),
      size_bytes: z.number().int(),
    }),
  ),
  draft_credentials: z.array(
    z.object({
      credential_id: z.uuid(),
      credential_type_name: z.string(),
      version_id: z.uuid(),
      copied_document_ids: z.array(z.uuid().nullable()),
    }),
  ),
});

export type WorkerOnboarding = z.infer<typeof onboardingSchema>;
export type DeclaredCredentialView = z.infer<typeof declaredSchema>;

export async function getWorkerOnboarding(
  organisationId: string,
): Promise<WorkerOnboarding | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_worker_onboarding", {
    p_organisation_id: organisationId,
  });
  if (error) throw error;
  if (!data) return null;
  const parsed = onboardingSchema.safeParse(data);
  if (!parsed.success) {
    logger.error("Worker onboarding did not match the expected shape", {
      issues: parsed.error.issues.length,
    });
    return null;
  }
  return parsed.data;
}

/** Whether the worker still has application details to review here. */
export async function hasPendingOnboardingReview(organisationId: string): Promise<boolean> {
  try {
    const onboarding = await getWorkerOnboarding(organisationId);
    return Boolean(onboarding && !onboarding.confirmed_at);
  } catch {
    return false;
  }
}
