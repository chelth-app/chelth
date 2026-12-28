import "server-only";

/**
 * Post-commit delivery of an invitation the database has just issued.
 *
 * Deliberately NOT a Server Action module: these helpers send an email with a
 * raw invitation token, so they must only be reachable from server code that
 * has just received that token from an authorising RPC (create / resend
 * invitation, recruitment hire). A "use server" export would be a public
 * endpoint.
 */
import type { IssuedInviteView } from "@/components/shared/issued-invite-link";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { deliverInvitation, type InvitationDelivery } from "./invitation-delivery";
import { buildInvitationUrl } from "./invitation-url";
import { getOrganisation } from "./queries";

/**
 * Outcome of issuing (or re-issuing) an invitation. The link is returned ONLY
 * when it was not emailed, so the issuer can share it; after a successful
 * send it is never exposed again.
 */
export type IssuedInvite = IssuedInviteView & { delivery: InvitationDelivery };

async function namesFor(organisationId: string, roleKey: string) {
  const supabase = await createSupabaseServerClient();
  const [organisation, role] = await Promise.all([
    getOrganisation(organisationId),
    supabase.from("roles").select("name").eq("key", roleKey).maybeSingle(),
  ]);
  return { organisationName: organisation?.name ?? "CHELTH", roleName: role.data?.name ?? roleKey };
}

export async function deliverIssuedInvite(input: {
  /**
   * The trusted application origin (trustedAppOrigin()), resolved by the
   * caller BEFORE the invitation was issued, so a misconfigured environment
   * fails without creating or rotating an invitation.
   */
  origin: string;
  organisationId: string;
  inviteId: string;
  email: string;
  roleKey: string;
  token: string;
  expiresAt: string;
  reissued: boolean;
}): Promise<IssuedInvite> {
  const inviteUrl = buildInvitationUrl(input.origin, input.token);
  const delivery = await deliverInvitation({
    inviteId: input.inviteId,
    email: input.email,
    inviteUrl,
    expiresAt: input.expiresAt,
    ...(await namesFor(input.organisationId, input.roleKey)),
  });
  return {
    email: input.email,
    expiresAt: input.expiresAt,
    delivery,
    inviteUrl: delivery === "sent" ? null : inviteUrl,
    reissued: input.reissued,
  };
}
