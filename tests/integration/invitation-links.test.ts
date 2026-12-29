import { beforeAll, describe, expect, it } from "vitest";

import { buildInvitationUrl } from "@/features/organisations/invitation-url";
import { INVITE_TOKEN_PATTERN } from "@/features/organisations/schemas";
import { parseAppBaseUrl } from "@/lib/security/app-base-url";

import { uniqueEmail } from "../support/mailpit";
import {
  grantPlatformAdmin,
  signUpVerified,
  slug,
  stepUpToAal2,
  type TestIdentity,
} from "./support/identities";

/*
 * P0-E9-4A.3-SEC1: links built on the TRUSTED origin carry the exact token the
 * database issued. For each invitation kind a real token is issued by its RPC,
 * the link is built with the production helper, the token is read back out of
 * the LINK (as a recipient's browser would) and accepted by the invited
 * identity. Resend rotation, recipient binding and tenant isolation are
 * unchanged.
 */

const ORIGIN = parseAppBaseUrl("https://app.chelth.com", "production");

function tokenFromLink(link: string): string {
  const url = new URL(link);
  expect(url.origin).toBe("https://app.chelth.com");
  expect(url.search).toBe("");
  expect(url.hash).toBe("");
  const match = /^\/invite\/([^/]+)$/.exec(url.pathname);
  expect(match).not.toBeNull();
  return decodeURIComponent(match?.[1] ?? "");
}

function linkFor(token: string | null | undefined): string {
  expect(token).toMatch(INVITE_TOKEN_PATTERN);
  const link = buildInvitationUrl(ORIGIN, token ?? "");
  expect(link).toBe(`https://app.chelth.com/invite/${token}`);
  return link;
}

async function createAgency(admin: TestIdentity, name: string): Promise<string> {
  const created = await admin.client.rpc("create_organisation", {
    p_type: "agency",
    p_name: name,
    p_slug: slug("sec1"),
  });
  if (created.error) throw created.error;
  await stepUpToAal2(admin);
  return created.data;
}

describe("invitation links on the trusted origin (P0-E9-4A.3-SEC1)", () => {
  let admin: TestIdentity;
  let otherAdmin: TestIdentity;
  let agencyId: string;

  beforeAll(async () => {
    [admin, otherAdmin] = await Promise.all([
      signUpVerified("sec1-admin"),
      signUpVerified("sec1-other"),
    ]);
    agencyId = await createAgency(admin, "SEC1 Harbour Staffing");
    await createAgency(otherAdmin, "SEC1 Other Staffing");
  });

  it("O. an agency staff link carries the issued token; only the invitee can accept it", async () => {
    const email = uniqueEmail("sec1-staff");
    const issued = await admin.client.rpc("create_organisation_invite", {
      p_organisation_id: agencyId,
      p_email: email,
      p_role_key: "agency.scheduler",
    });
    expect(issued.error).toBeNull();
    const token = tokenFromLink(linkFor(issued.data?.[0]?.invite_token));

    const impostor = await signUpVerified("sec1-impostor");
    const refused = await impostor.client.rpc("accept_organisation_invite", { p_token: token });
    expect(refused.data ?? []).toEqual([]);

    const invitee = await signUpVerified("sec1-staff", email);
    const accepted = await invitee.client.rpc("accept_organisation_invite", { p_token: token });
    expect(accepted.error).toBeNull();
    expect(accepted.data?.[0]?.organisation_id).toBe(agencyId);
  });

  it("O/S. a worker link survives resend rotation; the old link dies; another agency cannot resend", async () => {
    const email = uniqueEmail("sec1-worker");
    const issued = await admin.client.rpc("create_organisation_invite", {
      p_organisation_id: agencyId,
      p_email: email,
      p_role_key: "agency.healthcare_worker",
    });
    expect(issued.error).toBeNull();
    const inviteId = issued.data?.[0]?.invite_id ?? "";
    const firstToken = tokenFromLink(linkFor(issued.data?.[0]?.invite_token));

    const foreign = await otherAdmin.client.rpc("resend_organisation_invite", {
      p_invite_id: inviteId,
    });
    expect(foreign.error).not.toBeNull();

    const resent = await admin.client.rpc("resend_organisation_invite", { p_invite_id: inviteId });
    expect(resent.error).toBeNull();
    const secondToken = tokenFromLink(linkFor(resent.data?.[0]?.invite_token));
    expect(secondToken).not.toBe(firstToken);

    const worker = await signUpVerified("sec1-worker", email);
    const stale = await worker.client.rpc("accept_organisation_invite", { p_token: firstToken });
    expect(stale.data ?? []).toEqual([]);
    const accepted = await worker.client.rpc("accept_organisation_invite", {
      p_token: secondToken,
    });
    expect(accepted.error).toBeNull();
    expect(accepted.data?.[0]?.organisation_id).toBe(agencyId);
  });

  it("Q. a facility connection link carries the issued token; only the invited administrator accepts", async () => {
    const facility = await admin.client.rpc("create_agency_facility", {
      p_agency_organisation_id: agencyId,
      p_name: "SEC1 Metro Health",
      p_facility_type: "hospital",
      p_timezone: "America/New_York",
    });
    if (facility.error) throw facility.error;
    const email = uniqueEmail("sec1-facility");
    const invited = await admin.client.rpc("invite_facility_connection", {
      p_facility_id: facility.data,
      p_email: email,
    });
    expect(invited.error).toBeNull();
    const token = tokenFromLink(linkFor(invited.data?.[0]?.invite_token));

    const stranger = await signUpVerified("sec1-conn-stranger");
    const refused = await stranger.client.rpc("accept_facility_connection_invite", {
      p_token: token,
      p_mode: "create",
    });
    expect(refused.error?.code).toBe("CH404");

    const facilityAdmin = await signUpVerified("sec1-facility", email);
    const accepted = await facilityAdmin.client.rpc("accept_facility_connection_invite", {
      p_token: token,
      p_mode: "create",
    });
    expect(accepted.error).toBeNull();
    expect(accepted.data?.[0]?.created).toBe(true);
  });

  it("R. a platform-issued owner link carries the issued token; ordinary users cannot issue one", async () => {
    const ordinary = await admin.client.rpc("platform_create_organisation", {
      p_type: "facility",
      p_name: "SEC1 Not Allowed Clinic",
      p_slug: slug("sec1-denied"),
      p_owner_email: uniqueEmail("sec1-denied"),
    });
    expect(ordinary.error?.code).toBe("CH403");

    const operator = await signUpVerified("sec1-operator");
    await grantPlatformAdmin(operator.userId);
    await stepUpToAal2(operator);
    const email = uniqueEmail("sec1-owner");
    const created = await operator.client.rpc("platform_create_organisation", {
      p_type: "facility",
      p_name: "SEC1 Omega Clinic",
      p_slug: slug("sec1-omega"),
      p_owner_email: email,
    });
    expect(created.error).toBeNull();
    const token = tokenFromLink(linkFor(created.data?.[0]?.invite_token));

    const owner = await signUpVerified("sec1-owner", email);
    const accepted = await owner.client.rpc("accept_organisation_invite", { p_token: token });
    expect(accepted.error).toBeNull();
    expect(accepted.data?.[0]?.organisation_id).toBe(created.data?.[0]?.organisation_id);
  });
});
