import {
  RECORD_ROW,
  RECORD_ROW_META,
  RECORD_ROW_TITLE,
  RecordList,
  RecordNote,
} from "@/components/reference/record-page";
import type { RetentionPreview } from "@/features/recruitment";

function formatBytes(bytes: number, locale: string): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

/**
 * Retention preview (P0-E9-4A.3-R1): aggregate counts only, computed by the
 * database for retention managers at AAL2. Nothing here deletes anything.
 */
export function RetentionPreviewPanel({
  preview,
  locale,
}: {
  preview: RetentionPreview;
  locale: string;
}) {
  const number = new Intl.NumberFormat(locale);
  const rows: { label: string; value: number; meta: string }[] = [
    {
      label: "Expired unfinished drafts",
      value: preview.expiredDrafts,
      meta: `Older than ${preview.retentionDraftDays} days without activity.`,
    },
    {
      label: "Abandoned uploads",
      value: preview.abandonedUploads,
      meta: "Uploads that were never completed.",
    },
    {
      label: "Files waiting to be removed",
      value: preview.filesAwaitingRemoval,
      meta: "Rejected or already deleted files.",
    },
    {
      label: "Rejected applications past retention",
      value: preview.rejectedPastRetention,
      meta: `Rejected more than ${preview.retentionUnsuccessfulDays} days ago.`,
    },
    {
      label: "Withdrawn applications past retention",
      value: preview.withdrawnPastRetention,
      meta: `Withdrawn more than ${preview.retentionUnsuccessfulDays} days ago.`,
    },
    {
      label: "Under legal hold",
      value: preview.legalHoldTotal,
      meta: `${number.format(preview.legalHoldPastRetention)} past retention, excluded from deletion.`,
    },
    {
      label: "Hired applicants",
      value: preview.excludedHired,
      meta: "Excluded: they follow the workforce process.",
    },
    {
      label: "Quarantined files",
      value: preview.quarantinedFiles,
      meta: "Kept and never opened. No removal rule yet.",
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <RecordList label="Retention preview">
        {rows.map((row) => (
          <li key={row.label} className={RECORD_ROW}>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className={RECORD_ROW_TITLE}>{row.label}</span>
              <span className={RECORD_ROW_META}>{row.meta}</span>
            </div>
            <span className="font-display text-lg font-semibold text-chelth-navy tabular-nums">
              {number.format(row.value)}
            </span>
          </li>
        ))}
      </RecordList>
      <RecordNote>
        {preview.eligibleObjects === 0
          ? "No stored files would be removed today."
          : `${number.format(preview.eligibleObjects)} stored ${preview.eligibleObjects === 1 ? "file" : "files"} (${formatBytes(preview.eligibleBytes, locale)}) would be eligible for removal.`}{" "}
        This is a preview: nothing is deleted, and no cleanup is scheduled.
      </RecordNote>
    </div>
  );
}
