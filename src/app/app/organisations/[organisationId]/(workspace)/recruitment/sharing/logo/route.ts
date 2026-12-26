import { revalidatePath } from "next/cache";

import { getAuthIdentity } from "@/lib/auth/session";
import { normalizeError } from "@/lib/errors";
import {
  LOGO_MAX_UPLOAD_BYTES,
  LOGO_REJECTION_MESSAGES,
  LogoError,
  processLogo,
} from "@/lib/images/logo";
import { logger } from "@/lib/logging";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Multipart framing around a 2 MB file. */
const MAX_BODY_BYTES = LOGO_MAX_UPLOAD_BYTES + 64 * 1024;

type Context = RouteContext<"/app/organisations/[organisationId]/recruitment/sharing/logo">;

function json(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** Reads at most `limit` bytes of the body; null when it is larger. */
async function readLimited(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Staff preview of the agency logo (recruitment.view), published or not.
 * The bytes leave the database only through this authorised request.
 */
export async function GET(_request: Request, { params }: Context) {
  const { organisationId } = await params;
  if (!UUID.test(organisationId) || !(await getAuthIdentity())) {
    return new Response("Not found", { status: 404 });
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_get_logo", {
    p_organisation_id: organisationId,
  });
  const row = data?.[0];
  if (error || !row) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(row.content_base64, "base64"), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Upload or replace the agency logo (P0-E9-4A.3-R1). Same origin only;
 * recruitment.publish at AAL2 is enforced by recruitment_set_logo. The
 * original file is decoded, bounded and re-encoded here and never stored.
 */
export async function POST(request: Request, { params }: Context) {
  if (!isSameOriginRequest(request)) return json(403, { error: "Forbidden" });
  const { organisationId } = await params;
  if (!UUID.test(organisationId)) return json(404, { error: "Not found" });
  if (!(await getAuthIdentity())) return json(401, { error: "Sign in to change the logo." });

  const body = await readLimited(request, MAX_BODY_BYTES);
  if (!body) return json(413, { error: LOGO_REJECTION_MESSAGES.too_large });
  let file: FormDataEntryValue | null;
  try {
    const form = await new Response(body, {
      headers: { "Content-Type": request.headers.get("content-type") ?? "" },
    }).formData();
    file = form.get("logo");
  } catch {
    return json(400, { error: LOGO_REJECTION_MESSAGES.empty });
  }
  if (!(file instanceof File) || file.size === 0) {
    return json(400, { error: LOGO_REJECTION_MESSAGES.empty });
  }

  let processed;
  try {
    processed = await processLogo(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    const reason = error instanceof LogoError ? error.reason : "undecodable";
    logger.info("Recruitment logo rejected", { reason });
    return json(400, { error: LOGO_REJECTION_MESSAGES[reason] });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_set_logo", {
    p_organisation_id: organisationId,
    p_png_base64: processed.png.toString("base64"),
    p_width: processed.width,
    p_height: processed.height,
  });
  if (error) {
    const appError = normalizeError(error);
    logger.info("Recruitment logo refused", { code: appError.code });
    return json(appError.status, { error: appError.publicMessage, code: appError.code });
  }
  revalidatePath(`/app/organisations/${organisationId}/recruitment/sharing`);
  return json(200, {
    ok: true,
    version: data.slice(0, 16),
    width: processed.width,
    height: processed.height,
  });
}
