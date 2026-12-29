import { logger } from "@/lib/logging";
import { getIntakeClient, isIntakeConfigured } from "@/lib/supabase/intake";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * The agency logo of a PUBLISHED recruitment page (P0-E9-4A.3-R1). The bytes
 * come from the database through the intake boundary; an unpublished page, a
 * suspended agency or an unknown slug are indistinguishable (404). No Storage
 * path or identifier exists for logos. Served as a non-sniffable
 * PNG; caches briefly so unpublishing takes effect quickly.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext<"/apply/[agencySlug]/logo.png">,
) {
  const { agencySlug } = await params;
  if (!SLUG.test(agencySlug) || agencySlug.length > 63 || !isIntakeConfigured()) return notFound();
  try {
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_get_logo", { p_slug: agencySlug });
    const row = data?.[0];
    if (error || !row) return notFound();
    const bytes = Buffer.from(row.content_base64, "base64");
    if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return notFound();
    return new Response(bytes, {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": 'inline; filename="logo.png"',
        "Cache-Control": "public, max-age=300",
        ETag: `"${row.sha256.slice(0, 32)}"`,
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch (error) {
    logger.error("Public recruitment logo failed to load", { error });
    return notFound();
  }
}
