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
import { headers } from "next/headers";

import type { IssuedInviteView } from "@/components/shared/issued-invite-link";
import { AppError } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { deliverInvitation, type InvitationDelivery } from "./invitation-delivery";
import { getOrganisation } from "./queries";

async function requestOrigin(): Promise<string> {
  const origin = (await headers()).get("origin");
  if (!origin) throw new AppError("INTERNAL", { internalMessage: "Missing Origin header" });
  return origin;
}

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
  organisationId: string;
  inviteId: string;
  email: string;
  roleKey: string;
  token: string;
  expiresAt: string;
  reissued: boolean;
}): Promise<IssuedInvite> {
  const inviteUrl = `${await requestOrigin()}/invite/${input.token}`;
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
