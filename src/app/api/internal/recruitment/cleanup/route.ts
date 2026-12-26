/**
 * Recruitment intake cleanup (P0-E9-4A.3). Server-to-server only and NOT
 * scheduled by this change: an operator (or a scheduler the owner approves)
 * calls it with the maintenance bearer secret.
 *
 * Scope is deliberately narrow and non-destructive for real applications:
 * abandoned uploads, files of EXPIRED UNSUBMITTED drafts, expired intake
 * sessions and the drafts themselves. Submitted applications are never
 * touched here (their retention is applied by a recruiter, P0-E9-4A.3 §19).
 *
 * Runs as the registered intake principal (no service-role key). Responds
 * with counts only.
 */
import { serverEnv } from "@/config/env.server";
import { RECRUITMENT_DOCUMENT_BUCKET } from "@/lib/domain/recruitment";
import { logger } from "@/lib/logging";
import { isAuthorizedDispatch } from "@/lib/notifications/dispatch-auth";
import { getIntakeClient, isIntakeConfigured } from "@/lib/supabase/intake";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const secret = serverEnv.RECRUITMENT_MAINTENANCE_SECRET;
  if (!secret || !isIntakeConfigured()) {
    return Response.json({ status: "not_configured" }, { status: 503, headers: NO_STORE });
  }
  if (!isAuthorizedDispatch(request.headers.get("authorization"), secret)) {
    return Response.json({ status: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    const intake = await getIntakeClient();
    const { data, error } = await intake.rpc("recruitment_intake_cleanup", { p_limit: 200 });
    if (error) throw error;
    const paths = (data ?? []).map((row) => row.object_path).filter(Boolean);
    let removed = 0;
    if (paths.length > 0) {
      const result = await intake.storage.from(RECRUITMENT_DOCUMENT_BUCKET).remove(paths);
      if (result.error)
        logger.warn("Recruitment cleanup could not remove objects", { count: paths.length });
      else removed = result.data.length;
    }
    // A second call deletes drafts whose objects are now gone.
    if (removed > 0) await intake.rpc("recruitment_intake_cleanup", { p_limit: 200 });
    logger.info("Recruitment cleanup completed", { candidates: paths.length, removed });
    return Response.json(
      { status: "completed", candidates: paths.length, removed },
      { headers: NO_STORE },
    );
  } catch (error) {
    logger.error("Recruitment cleanup failed", { error });
    return Response.json({ status: "error" }, { status: 500, headers: NO_STORE });
  }
}
