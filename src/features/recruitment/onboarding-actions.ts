"use server";

/**
 * Worker onboarding continuity (P0-E9-4A.3-R1). Every call runs as the signed-in
 * WORKER; the recruitment_worker_* RPCs confirm it is their own hired
 * application, linked to their current worker record at the same agency.
 */
import { revalidatePath } from "next/cache";

import { addCredentialEvidence } from "@/features/credentials";
import { type ActionState, runAction } from "@/lib/actions/run-action";
import { requireAuthIdentity } from "@/lib/auth/session";
import {
  contentMatchesMimeType,
  isAllowedDocumentMimeType,
  MAX_DOCUMENT_BYTES,
} from "@/lib/domain/credentials";
import { RECRUITMENT_DOCUMENT_BUCKET } from "@/lib/domain/recruitment";
import { AppError } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formDataToObject, parseInput } from "@/lib/validation";

import { confirmDetailsSchema, copyDocumentSchema, draftCredentialSchema } from "./schemas";

function onboardingPath(organisationId: string) {
  return `/app/organisations/${organisationId}/my-onboarding` as const;
}

async function workerClient() {
  await requireAuthIdentity();
  return createSupabaseServerClient();
}

export async function confirmDetailsAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.onboarding.confirm", async () => {
    const input = parseInput(confirmDetailsSchema, formDataToObject(formData));
    const supabase = await workerClient();
    const { error } = await supabase.rpc("recruitment_worker_confirm_details", {
      p_application_id: input.applicationId,
      p_use_application_name: input.name === "application",
    });
    if (error) throw error;
    revalidatePath(onboardingPath(input.organisationId));
    return null;
  });
}

export async function draftCredentialAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.onboarding.draftCredential", async () => {
    const input = parseInput(draftCredentialSchema, formDataToObject(formData));
    const supabase = await workerClient();
    const { error } = await supabase.rpc("recruitment_worker_draft_credential", {
      p_application_id: input.applicationId,
      p_declared_index: input.declaredIndex,
      p_share_with_agency: input.shareWithAgency,
      ...(input.jurisdictionCode ? { p_jurisdiction_code: input.jurisdictionCode } : {}),
      ...(input.credentialNumber ? { p_credential_number: input.credentialNumber } : {}),
      ...(input.issueDate ? { p_issue_date: input.issueDate } : {}),
      ...(input.expiryDate ? { p_expiry_date: input.expiryDate } : {}),
      ...(input.credentialTypeKey ? { p_credential_type_key: input.credentialTypeKey } : {}),
    });
    if (error) throw error;
    revalidatePath(onboardingPath(input.organisationId));
    return null;
  });
}

/**
 * Copies one of the worker's own clean application documents into their own
 * draft credential as NEW evidence: the bytes are read under a five-minute,
 * single-file grant, re-checked, uploaded through the normal evidence path and
 * scanned again. The copy is independent of recruitment retention.
 */
export async function copyDocumentAction(
  _state: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runAction("recruitment.onboarding.copyDocument", async () => {
    const input = parseInput(copyDocumentSchema, formDataToObject(formData));
    const supabase = await workerClient();
    const { data, error } = await supabase.rpc("recruitment_worker_begin_document_copy", {
      p_application_id: input.applicationId,
      p_document_id: input.documentId,
      p_credential_version_id: input.versionId,
    });
    if (error) throw error;
    const source = data[0];
    if (!source || !isAllowedDocumentMimeType(source.mime_type)) throw new AppError("NOT_FOUND");

    const download = await supabase.storage
      .from(RECRUITMENT_DOCUMENT_BUCKET)
      .download(source.object_path);
    if (download.error) throw new AppError("NOT_FOUND", { internalMessage: "source unreadable" });
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    if (
      bytes.byteLength !== source.size_bytes ||
      bytes.byteLength > MAX_DOCUMENT_BYTES ||
      !contentMatchesMimeType(bytes, source.mime_type)
    ) {
      throw new AppError("VALIDATION_FAILED", {
        internalMessage: "source document failed re-validation",
        fieldErrors: { documentId: ["This document cannot be used. Upload it again instead."] },
      });
    }

    const added = await addCredentialEvidence(supabase, {
      versionId: input.versionId,
      mimeType: source.mime_type,
      bytes,
    });
    if (!added.valid) {
      throw new AppError("VALIDATION_FAILED", {
        internalMessage: "copied evidence failed validation",
        fieldErrors: { documentId: ["This document cannot be used. Upload it again instead."] },
      });
    }
    const { error: recordError } = await supabase.rpc("recruitment_worker_record_document_copy", {
      p_application_id: input.applicationId,
      p_document_id: input.documentId,
      p_credential_document_id: added.documentId,
    });
    if (recordError) throw recordError;
    revalidatePath(onboardingPath(input.organisationId));
    return null;
  });
}
