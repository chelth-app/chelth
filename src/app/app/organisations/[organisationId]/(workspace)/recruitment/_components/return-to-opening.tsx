import Link from "next/link";

import { getJob } from "@/features/recruitment";

import { recruitmentHref } from "./recruitment-frame";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * P0-REC-UX2: an opening's publish dialog links to a setup page with
 * `?opening=<id>`. The id is looked up WITHIN this agency (RLS) and the way
 * back is built from it, never taken as a free-form URL.
 */
export async function loadReturnOpening(
  organisationId: string,
  raw: string | string[] | undefined,
): Promise<{ id: string; title: string } | null> {
  if (typeof raw !== "string" || !UUID.test(raw)) return null;
  const job = await getJob(organisationId, raw);
  return job && job.status !== "archived" ? { id: job.id, title: job.title } : null;
}

export function ReturnToOpening({
  organisationId,
  opening,
  message,
}: {
  organisationId: string;
  opening: { id: string; title: string };
  message: string;
}) {
  return (
    <section
      aria-label="Return to opening"
      className="flex flex-col gap-2 rounded-xl border border-[rgba(18,107,103,0.14)] bg-white px-4 py-3 text-[14px] text-slate-700 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <span>{message}</span>
      <Link
        href={recruitmentHref(organisationId, `/jobs/${opening.id}`)}
        className="inline-flex min-h-11 shrink-0 items-center font-medium text-primary underline underline-offset-4 sm:min-h-9"
      >
        Return to “{opening.title}”
      </Link>
    </section>
  );
}
