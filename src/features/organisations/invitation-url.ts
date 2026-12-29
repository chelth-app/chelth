/**
 * Invitation links (P0-E9-4A.3-SEC1): /invite/<token> on the TRUSTED
 * application origin. Every invitation (organisation members and workers,
 * recruitment hires, platform-issued owners, facility connections) is built
 * here. The token is never included in an error message.
 */
import { buildAppUrl } from "@/lib/security/app-base-url";

import { isInviteTokenFormat } from "./schemas";

export function buildInvitationUrl(origin: string, token: string): string {
  if (!isInviteTokenFormat(token)) {
    throw new Error("Invitation token has an unexpected format.");
  }
  return buildAppUrl(origin, `/invite/${encodeURIComponent(token)}`);
}
