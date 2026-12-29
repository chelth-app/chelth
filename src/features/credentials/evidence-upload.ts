import "server-only";

import {
  contentMatchesMimeType,
  CREDENTIAL_DOCUMENT_BUCKET,
  type DocumentMimeType,
  isAllowedDocumentMimeType,
  MAX_DOCUMENT_BYTES,
} from "@/lib/domain/credentials";
import { AppError } from "@/lib/errors";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Credential evidence, server side. One verification for every way evidence
 * arrives (a browser upload, or a worker-confirmed copy of their own
 * recruitment document): the stored bytes are re-read, checked against the
 * declared size and type, hashed, and completed through
 * complete_credential_document_upload, which queues the malware scan. Nothing
 * is trusted until the scanner marks the document clean.
 */
type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export type CompletedEvidence = { status: string; valid: boolean };

export async function completeCredentialEvidence(
  supabase: Client,
  documentId: string,
): Promise<CompletedEvidence> {
  const { data: document, error } = await supabase
    .from("credential_documents")
    .select("storage_path, mime_type, declared_size_bytes, status")
    .eq("id", documentId)
    .maybeSingle();
  if (error) throw error;
  if (!document?.storage_path || !isAllowedDocumentMimeType(document.mime_type)) {
    throw new AppError("NOT_FOUND");
  }
  const storagePath = document.storage_path;

  // Server-side verification of what was actually stored — never trust the client.
  const download = await supabase.storage.from(CREDENTIAL_DOCUMENT_BUCKET).download(storagePath);
  if (download.error)
    throw new AppError("VALIDATION_FAILED", { internalMessage: "Uploaded object missing" });
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  const valid =
    bytes.byteLength > 0 &&
    bytes.byteLength <= MAX_DOCUMENT_BYTES &&
    bytes.byteLength === document.declared_size_bytes &&
    contentMatchesMimeType(bytes, document.mime_type);
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

  const { data: status, error: completeError } = await supabase.rpc(
    "complete_credential_document_upload",
    { p_document_id: documentId, p_sha256: digest, p_content_valid: valid },
  );
  if (completeError) throw completeError;
  if (!valid) {
    // Remove the rejected bytes (the Storage policy only allows this for rejected uploads).
    await supabase.storage.from(CREDENTIAL_DOCUMENT_BUCKET).remove([storagePath]);
  }
  return { status, valid };
}

/**
 * Adds server-held bytes as new evidence on the caller's own draft version,
 * through the same begin → signed upload → verify → complete path as a
 * browser upload (the caller's own session; Storage policies apply).
 */
export async function addCredentialEvidence(
  supabase: Client,
  input: { versionId: string; mimeType: DocumentMimeType; bytes: Uint8Array },
): Promise<{ documentId: string } & CompletedEvidence> {
  const { data, error } = await supabase.rpc("begin_credential_document_upload", {
    p_credential_version_id: input.versionId,
    p_mime_type: input.mimeType,
    p_size_bytes: input.bytes.byteLength,
  });
  if (error) throw error;
  const ticket = data[0];
  if (!ticket) throw new AppError("INTERNAL", { internalMessage: "begin upload returned no row" });
  const bucket = supabase.storage.from(CREDENTIAL_DOCUMENT_BUCKET);
  const signed = await bucket.createSignedUploadUrl(ticket.object_path);
  if (signed.error)
    throw new AppError("INTERNAL", { internalMessage: "createSignedUploadUrl failed" });
  const uploaded = await bucket.uploadToSignedUrl(
    signed.data.path,
    signed.data.token,
    input.bytes,
    {
      contentType: input.mimeType,
    },
  );
  if (uploaded.error) throw new AppError("INTERNAL", { internalMessage: "evidence upload failed" });
  const completed = await completeCredentialEvidence(supabase, ticket.document_id);
  return { documentId: ticket.document_id, ...completed };
}
