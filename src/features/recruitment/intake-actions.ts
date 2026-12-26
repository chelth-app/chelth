"use server";

/**
 * Public application Server Actions (/apply). They run as the registered
 * intake principal; the applicant is identified ONLY by the HttpOnly session
 * cookie, never by an id from the browser. Every RPC re-checks the principal,
 * the session and the application state (migration 20261020100200).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { serverEnv } from "@/config/env.server";
import { type ActionResult, AppError, fail, normalizeError, ok } from "@/lib/errors";
import {
  isRecruitmentDocumentMimeType,
  MAX_RECRUITMENT_DOCUMENT_BYTES,
  RECRUITMENT_DOCUMENT_BUCKET,
  recruitmentContentMatches,
  recruitmentDocumentTypeOf,
} from "@/lib/domain/recruitment";
import { logger } from "@/lib/logging";
import { getIntakeClient, isIntakeConfigured } from "@/lib/supabase/intake";
import { parseInput } from "@/lib/validation";

import {
  checkFormTime,
  clearIntakeToken,
  clientKey,
  readIntakeToken,
  sendVerificationCode,
  writeIntakeToken,
} from "./intake-session";
import {
  draftSchema,
  INTAKE_SECTIONS,
  type IntakeState,
  maskEmail,
  publicPageSchema,
} from "./public-types";
import {
  intakeDocumentSchema,
  intakeDocumentStartSchema,
  intakeStartSchema,
  intakeSubmitSchema,
  intakeVerifySchema,
} from "./schemas";

const target = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(63),
  jobSlug: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(63)
    .optional(),
});
type Target = z.infer<typeof target>;

async function run<T>(name: string, body: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    if (!isIntakeConfigured()) throw new AppError("NOT_FOUND", { internalMessage: "intake off" });
    return ok(await body());
  } catch (error) {
    const appError = normalizeError(error);
    if (appError.kind === "internal")
      logger.error("Intake action failed", { action: name, code: appError.code, error });
    else logger.info("Intake action rejected", { action: name, code: appError.code });
    return fail(appError);
  }
}

async function requireToken(input: Target): Promise<string> {
  const token = await readIntakeToken(input.slug, input.jobSlug);
  if (!token) throw new AppError("FORBIDDEN", { internalMessage: "no intake session" });
  return token;
}

async function agencyName(slug: string, jobSlug: string | undefined): Promise<string | null> {
  const intake = await getIntakeClient();
  const { data } = await intake.rpc("recruitment_intake_get_page", {
    p_slug: slug,
    ...(jobSlug ? { p_job_slug: jobSlug } : {}),
  });
  const page = publicPageSchema.safeParse(data);
  return page.success ? page.data.agency_name : null;
}

// -----------------------------------------------------------------------------
// Session
// -----------------------------------------------------------------------------
/** Where this browser is in the flow for this agency (and opening). */
export async function loadIntakeStateAction(input: Target): Promise<ActionResult<IntakeState>> {
  return run("intake.state", async (): Promise<IntakeState> => {
    const where = parseInput(target, input);
    const token = await readIntakeToken(where.slug, where.jobSlug);
    if (!token) return { stage: "start" };
    const intake = await getIntakeClient();
    const { data: state, error } = await intake.rpc("recruitment_intake_session_state", {
      p_token: token,
    });
    if (error) {
      // Expired or unknown session: start again (nothing is revealed).
      await clearIntakeToken();
      return { stage: "start" };
    }
    const parsed = z
      .object({ verified: z.boolean(), submitted: z.boolean(), reference: z.string().nullish() })
      .parse(state);
    if (!parsed.verified) return { stage: "verify", maskedEmail: null };
    if (parsed.submitted) return { stage: "submitted", reference: parsed.reference ?? null };
    const { data: draft, error: draftError } = await intake.rpc(
      "recruitment_intake_get_application",
      {
        p_token: token,
      },
    );
    if (draftError) throw draftError;
    const view = draftSchema.safeParse(draft);
    if (!view.success) return { stage: "submitted", reference: null };
    return { stage: "form", draft: view.data };
  });
}

export async function startApplicationAction(
  input: z.input<typeof intakeStartSchema>,
): Promise<ActionResult<IntakeState>> {
  return run("intake.start", async (): Promise<IntakeState> => {
    const form = parseInput(intakeStartSchema, input);
    const masked = maskEmail(form.email);
    // Bot heuristics: a filled honeypot or an instant submission gets the
    // normal-looking answer and nothing is created or sent.
    if (form.website || checkFormTime(form.startedAt) !== "ok") {
      return { stage: "verify", maskedEmail: masked };
    }
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_start", {
      p_slug: form.slug,
      p_job_slug: form.jobSlug ?? "",
      p_email: form.email,
      p_first_name: form.firstName,
      p_last_name: form.lastName,
      p_client_key: await clientKey(),
    });
    if (error) throw error;
    const row = data[0];
    if (!row) throw new AppError("INTERNAL", { internalMessage: "start returned no row" });
    await writeIntakeToken(row.session_token, form.slug, form.jobSlug);
    let devCode: string | undefined;
    if (row.verification_code) {
      const name = (await agencyName(form.slug, form.jobSlug)) ?? "the agency";
      ({ devCode } = await sendVerificationCode({
        to: form.email,
        agencyName: name,
        code: row.verification_code,
        token: row.session_token,
      }));
    }
    return { stage: "verify", maskedEmail: masked, ...(devCode ? { devCode } : {}) };
  });
}

export async function resendCodeAction(input: Target): Promise<ActionResult<{ devCode?: string }>> {
  return run("intake.resend", async () => {
    const where = parseInput(target, input);
    const token = await requireToken(where);
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_resend_code", { p_token: token });
    if (error) throw error;
    const row = data[0];
    // No row: the daily limit is reached. The response looks the same.
    if (!row?.verification_code || !row.email) return {};
    const name = (await agencyName(where.slug, where.jobSlug)) ?? "the agency";
    return sendVerificationCode({
      to: row.email,
      agencyName: name,
      code: row.verification_code,
      token,
    });
  });
}

export async function verifyCodeAction(
  input: z.input<typeof intakeVerifySchema>,
): Promise<ActionResult<IntakeState>> {
  return run("intake.verify", async () => {
    const form = parseInput(intakeVerifySchema, input);
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const { data: verified, error } = await intake.rpc("recruitment_intake_verify", {
      p_token: token,
      p_code: form.code,
    });
    if (error) throw error;
    if (!verified) {
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: {
          code: ["That code is not right or has expired. Check the email or send a new code."],
        },
      });
    }
    const state = await loadIntakeStateAction(form);
    if (!state.ok) throw new AppError("INTERNAL", { internalMessage: "state after verify" });
    return state.data;
  });
}

export async function discardSessionAction(): Promise<void> {
  await clearIntakeToken();
}

// -----------------------------------------------------------------------------
// Saving steps
// -----------------------------------------------------------------------------
const sectionInput = target.extend({
  section: z.enum(INTAKE_SECTIONS),
  data: z.record(z.string(), z.unknown()),
});

/** Saves one step; the database validates every field against the form version. */
export async function saveSectionAction(
  input: z.input<typeof sectionInput>,
): Promise<ActionResult<{ problem: string | null }>> {
  return run("intake.save", async () => {
    const form = parseInput(sectionInput, input);
    if (JSON.stringify(form.data).length > 60000) throw new AppError("VALIDATION_FAILED");
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const { error } = await intake.rpc("recruitment_intake_save", {
      p_token: token,
      p_section: form.section,
      p_data: form.data as never,
    });
    if (error) throw error;
    const { data: draft } = await intake.rpc("recruitment_intake_get_application", {
      p_token: token,
    });
    const view = draftSchema.safeParse(draft);
    return { problem: view.success ? view.data.problem : null };
  });
}

// -----------------------------------------------------------------------------
// Documents: signed upload → server verifies the stored bytes → scanning
// -----------------------------------------------------------------------------
function uploadSecret(): Buffer {
  return createHmac("sha256", "chelth-recruitment-upload")
    .update(serverEnv.RECRUITMENT_INTAKE_PASSWORD ?? "")
    .digest();
}

/**
 * Binds the document, its object path and the type and size the SERVER
 * accepted at the start of the upload. Object paths carry no file extension,
 * so the completion step must never infer the type from the path.
 */
function signTicket(documentId: string, path: string, mimeType: string, sizeBytes: number): string {
  return createHmac("sha256", uploadSecret())
    .update(`${documentId}:${path}:${mimeType}:${sizeBytes}`)
    .digest("hex");
}

export type IntakeUploadTicket = {
  documentId: string;
  path: string;
  token: string;
  /** The accepted type, echoed back unchanged on completion. */
  mimeType: string;
  signature: string;
};

export async function beginDocumentAction(
  input: z.input<typeof intakeDocumentStartSchema>,
): Promise<ActionResult<IntakeUploadTicket>> {
  return run("intake.beginDocument", async () => {
    const form = parseInput(intakeDocumentStartSchema, input);
    const mimeType = recruitmentDocumentTypeOf(form.fileName, form.mimeType);
    if (!mimeType) {
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: { file: ["Upload a PDF, Word document, JPEG or PNG."] },
      });
    }
    if (form.sizeBytes > MAX_RECRUITMENT_DOCUMENT_BYTES) {
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: { file: ["Files can be up to 10 MB."] },
      });
    }
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_begin_document", {
      p_token: token,
      p_category: form.category,
      p_mime_type: mimeType,
      p_size_bytes: form.sizeBytes,
      p_display_name: form.fileName.slice(0, 200),
    });
    if (error) throw error;
    const ticket = data[0];
    if (!ticket)
      throw new AppError("INTERNAL", { internalMessage: "begin document returned no row" });
    const signed = await intake.storage
      .from(RECRUITMENT_DOCUMENT_BUCKET)
      .createSignedUploadUrl(ticket.object_path);
    if (signed.error) throw new AppError("INTERNAL", { internalMessage: "signed upload refused" });
    return {
      documentId: ticket.document_id,
      path: signed.data.path,
      token: signed.data.token,
      mimeType,
      signature: signTicket(ticket.document_id, ticket.object_path, mimeType, form.sizeBytes),
    };
  });
}

const completeInput = intakeDocumentSchema.extend({
  path: z.string().max(200),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
  mimeType: z.string().max(120),
  sizeBytes: z.number().int().positive(),
});

export async function completeDocumentAction(
  input: z.input<typeof completeInput>,
): Promise<ActionResult<{ status: string }>> {
  return run("intake.completeDocument", async () => {
    const form = parseInput(completeInput, input);
    const expected = Buffer.from(
      signTicket(form.documentId, form.path, form.mimeType, form.sizeBytes),
      "hex",
    );
    const given = Buffer.from(form.signature, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError("FORBIDDEN", { internalMessage: "upload ticket mismatch" });
    }
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const download = await intake.storage.from(RECRUITMENT_DOCUMENT_BUCKET).download(form.path);
    if (download.error) {
      throw new AppError("VALIDATION_FAILED", { internalMessage: "Uploaded object missing" });
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    // The signed ticket fixes the accepted type; only that type's bytes pass.
    const mimeType = isRecruitmentDocumentMimeType(form.mimeType) ? form.mimeType : null;
    const valid =
      mimeType !== null &&
      bytes.byteLength > 0 &&
      bytes.byteLength <= MAX_RECRUITMENT_DOCUMENT_BYTES &&
      bytes.byteLength === form.sizeBytes &&
      recruitmentContentMatches(bytes, mimeType);
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    const { data: status, error } = await intake.rpc("recruitment_intake_complete_document", {
      p_token: token,
      p_document_id: form.documentId,
      p_sha256: digest,
      p_content_valid: valid,
    });
    if (error) throw error;
    if (!valid) {
      await intake.storage.from(RECRUITMENT_DOCUMENT_BUCKET).remove([form.path]);
      throw new AppError("VALIDATION_FAILED", {
        fieldErrors: {
          file: ["The file content does not match a PDF, Word document, JPEG or PNG."],
        },
      });
    }
    return { status };
  });
}

export async function removeDocumentAction(
  input: z.input<typeof intakeDocumentSchema>,
): Promise<ActionResult<null>> {
  return run("intake.removeDocument", async () => {
    const form = parseInput(intakeDocumentSchema, input);
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const { data: path, error } = await intake.rpc("recruitment_intake_remove_document", {
      p_token: token,
      p_document_id: form.documentId,
    });
    if (error) throw error;
    if (path) await intake.storage.from(RECRUITMENT_DOCUMENT_BUCKET).remove([path]);
    return null;
  });
}

// -----------------------------------------------------------------------------
// Submit (idempotent per submission key)
// -----------------------------------------------------------------------------
export async function submitApplicationAction(
  input: z.input<typeof intakeSubmitSchema>,
): Promise<ActionResult<{ reference: string }>> {
  return run("intake.submit", async () => {
    const form = parseInput(intakeSubmitSchema, input);
    const token = await requireToken(form);
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_submit", {
      p_token: token,
      p_submission_key: form.submissionKey,
      p_privacy_notice_version: form.privacyNoticeVersion,
      p_consent_version: form.consentVersion,
      p_acknowledged: form.acknowledged,
    });
    if (error) throw error;
    const row = data[0];
    if (!row) throw new AppError("INTERNAL", { internalMessage: "submit returned no row" });
    return { reference: row.reference };
  });
}
