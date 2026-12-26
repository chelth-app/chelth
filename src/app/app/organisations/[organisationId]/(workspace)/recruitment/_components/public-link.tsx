import type { Route } from "next";

import { serverEnv } from "@/config/env.server";
import { encodeQr, qrSvgPath } from "@/lib/qr/qr-code";

/** The public application URL from TRUSTED configuration (never the request host). */
export function publicApplyUrl(slug: string, jobSlug?: string): string | null {
  const base = serverEnv.APP_BASE_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/apply/${slug}${jobSlug ? `/${jobSlug}` : ""}`;
}

/**
 * The link and a QR code generated LOCALLY (src/lib/qr): no applicant or
 * agency data is sent to an external QR service.
 */
export function PublicLink({
  slug,
  jobSlug,
  published,
  downloadHref,
  label,
}: {
  slug: string;
  jobSlug?: string;
  published: boolean;
  downloadHref: Route;
  label: string;
}) {
  const url = publicApplyUrl(slug, jobSlug);
  if (!url) {
    return (
      <p className="text-sm text-slate-600">
        The public link appears once the application base URL (APP_BASE_URL) is configured for this
        environment.
      </p>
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
      <div className="flex min-w-0 flex-col gap-2 text-sm">
        <p className="font-medium break-all text-chelth-navy">{url}</p>
        {!published ? (
          <p className="text-slate-600">
            Not live yet: the link shows “not available” until you publish.
          </p>
        ) : null}
        <a
          href={downloadHref}
          className="w-fit font-medium text-primary underline underline-offset-4"
        >
          Download QR code (SVG)
        </a>
      </div>
    </div>
  );
}
