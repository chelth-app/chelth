"use client";

import { useId, useState } from "react";

import { RefChip } from "@/components/reference/locked-reference";
import { Button } from "@/components/ui/button";
import type { StatusTone } from "@/components/ui/status-chip";
import {
  documentCategoryLabel,
  MAX_RECRUITMENT_DOCUMENT_BYTES,
  RECRUITMENT_DOCUMENT_BUCKET,
  type RecruitmentDocumentCategory,
  recruitmentDocumentTypeOf,
  type RecruitmentTerms,
} from "@/lib/domain/recruitment";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

import {
  beginDocumentAction,
  completeDocumentAction,
  removeDocumentAction,
} from "../../intake-actions";
import type { DraftDocument } from "../../public-types";

const STATUS_TEXT: Record<DraftDocument["status"], string> = {
  upload_pending: "Uploading",
  scanning: "Received, being checked",
  clean: "Received",
  rejected: "Not accepted",
};

const STATUS_TONE: Record<DraftDocument["status"], StatusTone> = {
  upload_pending: "neutral",
  scanning: "info",
  clean: "success",
  rejected: "danger",
};

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Applicant files: signed upload straight to private Storage, then the server
 * checks the stored bytes and the file enters malware scanning. Nothing here
 * marks a file as trusted.
 */
export function DocumentStep({
  slug,
  jobSlug,
  categories,
  documents,
  terms,
  onChanged,
}: {
  slug: string;
  jobSlug?: string;
  categories: { category: RecruitmentDocumentCategory; required: boolean }[];
  documents: DraftDocument[];
  terms: RecruitmentTerms;
  onChanged: () => Promise<void>;
}) {
  const baseId = useId();
  const [busy, setBusy] = useState<RecruitmentDocumentCategory | null>(null);
  const [errors, setErrors] = useState<Partial<Record<RecruitmentDocumentCategory, string>>>({});

  async function upload(category: RecruitmentDocumentCategory, file: File) {
    setErrors((current) => ({ ...current, [category]: undefined }));
    const mimeType = recruitmentDocumentTypeOf(file.name, file.type);
    if (!mimeType) {
      setErrors((current) => ({
        ...current,
        [category]: "Upload a PDF, Word document, JPEG or PNG.",
      }));
      return;
    }
    if (file.size === 0 || file.size > MAX_RECRUITMENT_DOCUMENT_BYTES) {
      setErrors((current) => ({ ...current, [category]: "Files can be up to 10 MB." }));
      return;
    }
    setBusy(category);
    try {
      const ticket = await beginDocumentAction({
        slug,
        ...(jobSlug ? { jobSlug } : {}),
        category,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
      });
      if (!ticket.ok) {
        setErrors((current) => ({
          ...current,
          [category]: ticket.error.fieldErrors?.file?.[0] ?? ticket.error.message,
        }));
        return;
      }
      const stored = await createSupabaseBrowserClient()
        .storage.from(RECRUITMENT_DOCUMENT_BUCKET)
        .uploadToSignedUrl(ticket.data.path, ticket.data.token, file, { contentType: mimeType });
      if (stored.error) {
        setErrors((current) => ({
          ...current,
          [category]: "The upload did not finish. Check your connection and try again.",
        }));
        return;
      }
      const completed = await completeDocumentAction({
        slug,
        ...(jobSlug ? { jobSlug } : {}),
        documentId: ticket.data.documentId,
        path: ticket.data.path,
        signature: ticket.data.signature,
        mimeType: ticket.data.mimeType,
        sizeBytes: file.size,
      });
      if (!completed.ok) {
        setErrors((current) => ({
          ...current,
          [category]: completed.error.fieldErrors?.file?.[0] ?? completed.error.message,
        }));
      }
    } finally {
      setBusy(null);
      await onChanged();
    }
  }

  async function remove(documentId: string) {
    await removeDocumentAction({ slug, ...(jobSlug ? { jobSlug } : {}), documentId });
    await onChanged();
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-slate-600">
        PDF, Word, JPEG or PNG, up to 10 MB each. Files are checked for viruses before the agency
        can open them.
      </p>
      {categories.map(({ category, required }) => {
        const id = `${baseId}-${category}`;
        const files = documents.filter((doc) => doc.category === category);
        const label = documentCategoryLabel(category, terms);
        // "résumé" / "CV": never lower-case an acronym.
        const labelLower = category === "resume" ? terms.resumeLower : label.toLowerCase();
        const error = errors[category];
        return (
          <section key={category} aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
            <h3
              id={`${id}-label`}
              className="font-display text-base font-semibold text-chelth-navy"
            >
              {label}
              {required ? (
                <span className="text-danger"> *</span>
              ) : (
                <span className="text-sm font-normal text-slate-600"> (optional)</span>
              )}
            </h3>
            {files.length > 0 ? (
              <ul className="flex flex-col gap-2">
                {files.map((doc) => (
                  <li
                    key={doc.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[rgba(18,107,103,0.14)] bg-white px-3 py-2 text-sm"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="break-all text-foreground">{doc.display_name}</span>
                      <span className="flex flex-wrap items-center gap-2 text-slate-600">
                        {formatSize(doc.size_bytes)}
                        <RefChip tone={STATUS_TONE[doc.status]} className="font-normal">
                          {STATUS_TEXT[doc.status]}
                        </RefChip>
                      </span>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void remove(doc.id)}
                      aria-label={`Remove ${doc.display_name}`}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {files.filter((doc) => doc.status !== "rejected").length < 3 ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={id} className="text-sm font-medium text-foreground">
                  {files.length > 0 ? `Add another ${labelLower}` : `Upload ${labelLower}`}
                </label>
                <input
                  id={id}
                  type="file"
                  accept=".pdf,.docx,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  disabled={busy !== null}
                  aria-describedby={error ? `${id}-error` : undefined}
                  className="block w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:border-input-border file:bg-surface file:px-4 file:text-sm file:font-medium"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void upload(category, file);
                  }}
                />
                <p role="status" className="text-sm text-slate-600 empty:hidden">
                  {busy === category ? "Uploading… please keep this page open." : ""}
                </p>
                {error ? (
                  <p id={`${id}-error`} role="alert" className="text-sm text-danger">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
