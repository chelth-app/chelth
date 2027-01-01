import type { Route } from "next";
import type { ReactNode } from "react";

import { buttonSizes, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { encodeQr, qrSvgPath } from "@/lib/qr/qr-code";
import { buildAppUrl } from "@/lib/security/app-base-url";
import { trustedAppOriginOrNull } from "@/lib/security/trusted-app-origin";
import { cn } from "@/lib/utils/cn";

/**
 * The public application URL from TRUSTED configuration (never the request
 * host). SEC1: validated by the same helper as invitation links; an invalid
 * APP_BASE_URL hides the link instead of publishing a wrong one.
 */
export function publicApplyUrl(slug: string, jobSlug?: string): string | null {
  const origin = trustedAppOriginOrNull();
  if (!origin) return null;
  return buildAppUrl(origin, `/apply/${slug}${jobSlug ? `/${jobSlug}` : ""}`);
}

/**
 * Customer-facing copy when the environment has no public base URL. The
 * configuration detail (APP_BASE_URL) belongs in operator docs and logs, not
 * in front of agency staff.
 */
export const LINK_UNAVAILABLE_MESSAGE =
  "Your recruitment link is temporarily unavailable. Please contact Chelth support if this continues.";

/**
 * The link and a QR code generated LOCALLY (src/lib/qr): no applicant or
 * agency data is sent to an external QR service.
 *
 * P0-REC-UX2: when the link does not lead to a working application (page not
 * published, opening paused or closed) there is nothing to copy, open or
 * download — the address is shown only as a reference, with the reason.
 */
export function PublicLink({
  slug,
  jobSlug,
  available,
  unavailable,
  downloadHref,
  label,
}: {
  slug: string;
  jobSlug?: string;
  available: boolean;
  /** Why applicants cannot use the link, and what to do about it. */
  unavailable?: ReactNode;
  downloadHref: Route;
  label: string;
}) {
  const url = publicApplyUrl(slug, jobSlug);
  if (!url) {
    return (
      <p
        role="status"
        className="rounded-md bg-warning-soft p-3 text-sm text-warning-soft-foreground"
      >
        {LINK_UNAVAILABLE_MESSAGE}
      </p>
    );
  }
  if (!available) {
    return (
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        <div
          role="status"
          className="flex flex-col gap-2 rounded-md bg-warning-soft p-3 text-warning-soft-foreground"
        >
          <p className="font-semibold">Link not accepting applications</p>
          {unavailable ? <div>{unavailable}</div> : null}
        </div>
        <p className="text-slate-600">
          Don&apos;t share this link yet. Anyone opening it sees “This application page is not
          available”.
        </p>
        <p
          aria-label={`Inactive link for ${label}`}
          className="rounded-md border border-dashed border-[rgba(18,107,103,0.25)] bg-surface-muted px-3 py-2 break-all text-slate-600"
        >
          {url}
        </p>
      </div>
    );
  }
  const matrix = encodeQr(url);
  const size = matrix.size + 8;
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`QR code for ${label}`}
        className="size-36 shrink-0 rounded-md border border-[rgba(18,107,103,0.14)] bg-white"
        shapeRendering="crispEdges"
      >
        <rect width={size} height={size} fill="#ffffff" />
        <path d={qrSvgPath(matrix, 4)} fill="#0c1e46" />
      </svg>
      <div className="flex min-w-0 flex-1 flex-col gap-3 text-sm">
        <p className="rounded-md border border-[rgba(18,107,103,0.14)] bg-white px-3 py-2 font-medium break-all text-chelth-navy">
          {url}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton value={url} label="Copy link" copiedLabel="Link copied" />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md font-medium",
              buttonVariants.outline,
              buttonSizes.sm,
            )}
          >
            Open page
            <span aria-hidden="true">↗</span>
            <span className="sr-only">(opens in a new tab)</span>
          </a>
          <a
            href={downloadHref}
            className="inline-flex h-11 items-center rounded-md px-3 text-sm font-medium text-primary underline underline-offset-4 hover:bg-surface-muted sm:h-9"
          >
            Download QR code (SVG)
          </a>
        </div>
      </div>
    </div>
  );
}
