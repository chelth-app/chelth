import { type NextRequest, NextResponse } from "next/server";

import { getRecruitmentPage, listOpeningStates } from "@/features/recruitment";
import { getAuthIdentity } from "@/lib/auth/session";
import { openingAvailability } from "@/lib/domain/recruitment";
import { qrSvg } from "@/lib/qr/qr-code";

import { publicApplyUrl } from "../../_components/public-link";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Downloadable QR code for the agency's application link (or one opening).
 * Signed-in members who can see the recruitment page only (RLS:
 * recruitment.view); generated locally, never cached publicly.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ organisationId: string }> },
) {
  const { organisationId } = await params;
  if (!UUID.test(organisationId) || !(await getAuthIdentity())) {
    return new NextResponse("Not found", { status: 404 });
  }
  const page = await getRecruitmentPage(organisationId).catch(() => null);
  const job = request.nextUrl.searchParams.get("job") ?? undefined;
  if (!page || (job !== undefined && (!SLUG.test(job) || job.length > 63))) {
    return new NextResponse("Not found", { status: 404 });
  }
  // P0-REC-UX2: no QR code for a link that leads nowhere (unpublished page,
  // or an opening that is not accepting applications).
  if (!page.is_published) return new NextResponse("Not found", { status: 404 });
  if (job !== undefined) {
    const opening = (await listOpeningStates(organisationId).catch(() => [])).find(
      (row) => row.slug === job,
    );
    if (!opening || openingAvailability(opening, true) !== "accepting") {
      return new NextResponse("Not found", { status: 404 });
    }
  }
  const url = publicApplyUrl(page.public_slug, job);
  if (!url) return new NextResponse("Not found", { status: 404 });
  const svg = qrSvg(url, { title: url });
  return new NextResponse(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="apply-${job ?? page.public_slug}-qr.svg"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
