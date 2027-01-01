import { beforeAll, describe, expect, it } from "vitest";

import { generateTotp } from "../support/totp";
import {
  anonClient,
  ownerQuery,
  PASSWORD,
  signUpVerified,
  stepUpToAal2,
  type TestClient,
  type TestIdentity,
} from "./support/identities";

/**
 * P0-SEC2: authenticator replacement against real local Supabase Auth, in the
 * same order as completeAuthenticatorReplacementAction: enrol new → verify new
 * → remove old → sign out other sessions → record. Also proves that Auth itself
 * refuses factor changes from a password-only (AAL1) session.
 */

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

async function signInAs(identity: TestIdentity): Promise<TestClient> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({
    email: identity.email,
    password: PASSWORD,
  });
  if (error) throw error;
  return client;
}

async function verifiedTotp(client: TestClient) {
  const { data, error } = await client.auth.mfa.listFactors();
  if (error) throw error;
  return data.all.filter((factor) => factor.factor_type === "totp" && factor.status === "verified");
}

async function auditCount(profileId: string, action: string): Promise<number> {
  const [row] = await ownerQuery(
    (sql) => sql<{ n: number }[]>`
      select count(*)::int as n from public.audit_events
      where target_id = ${profileId}::uuid and action = ${action}`,
  );
  return row?.n ?? 0;
}

describe("authenticator replacement", () => {
  let person: TestIdentity;
  let other: TestIdentity;

  beforeAll(async () => {
    person = await signUpVerified("sec2-replacer");
    other = await signUpVerified("sec2-bystander");
    // Sequential step-ups (concurrent ones race in local Auth).
    await stepUpToAal2(person);
    await stepUpToAal2(other);
  });

  it("password-only sessions cannot add or remove authenticators", async () => {
    const aal1 = await signInAs(person);
    const enrol = await aal1.auth.mfa.enroll({ factorType: "totp", friendlyName: "sec2-aal1" });
    expect(enrol.error?.code).toBe("insufficient_aal");

    const [factor] = await verifiedTotp(aal1);
    const unenrol = await aal1.auth.mfa.unenroll({ factorId: defined(factor).id });
    expect(unenrol.error).not.toBeNull();
    expect(await verifiedTotp(aal1)).toHaveLength(1);

    const record = await aal1.rpc("record_my_authenticator_change", {
      p_event: "authenticator_replaced",
    });
    expect(record.error?.code).toBe("CH402");
  });

  it("a wrong code from the new app changes nothing (interrupted replacement is safe)", async () => {
    const { client } = person;
    const before = await verifiedTotp(client);
    const { data, error } = await client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "sec2-wrong-code",
    });
    expect(error).toBeNull();
    const wrong = await client.auth.mfa.challengeAndVerify({
      factorId: defined(data).id,
      code: "000000",
    });
    expect(wrong.error?.code).toBe("mfa_verification_failed");

    const after = await verifiedTotp(client);
    expect(after.map((factor) => factor.id)).toEqual(before.map((factor) => factor.id));
    // Abandoned factor: discarded, the current authenticator is untouched.
    expect((await client.auth.mfa.unenroll({ factorId: defined(data).id })).error).toBeNull();
    await stepUpToAal2(person);
  });

  it("replaces the authenticator: old codes stop working, other sessions end, audit recorded", async () => {
    const { client } = person;
    // A second device, verified with the OLD authenticator.
    const otherDevice = await signInAs(person);
    const [oldFactor] = await verifiedTotp(otherDevice);
    expect(
      (
        await otherDevice.auth.mfa.challengeAndVerify({
          factorId: defined(oldFactor).id,
          code: generateTotp(defined(person.totpSecret)),
        })
      ).error,
    ).toBeNull();

    // 1–3: enrol and verify the new authenticator.
    const { data: enrolled, error: enrolError } = await client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "sec2-new-device",
    });
    expect(enrolError).toBeNull();
    const newSecret = defined(enrolled).totp.secret;
    expect(
      (
        await client.auth.mfa.challengeAndVerify({
          factorId: defined(enrolled).id,
          code: generateTotp(newSecret),
        })
      ).error,
    ).toBeNull();

    // 4: only now remove the old one.
    expect((await client.auth.mfa.unenroll({ factorId: defined(oldFactor).id })).error).toBeNull();
    const remaining = await verifiedTotp(client);
    expect(remaining.map((factor) => factor.id)).toEqual([defined(enrolled).id]);

    // 5: end other sessions, then record.
    expect((await client.auth.signOut({ scope: "others" })).error).toBeNull();
    const bystanderBefore = await auditCount(other.userId, "account.authenticator_replaced");
    const record = await client.rpc("record_my_authenticator_change", {
      p_event: "authenticator_replaced",
    });
    expect(record.error).toBeNull();
    expect(await auditCount(person.userId, "account.authenticator_replaced")).toBe(1);
    // Acts on the caller only: nobody else's trail changes.
    expect(await auditCount(other.userId, "account.authenticator_replaced")).toBe(bystanderBefore);

    // The other device can no longer refresh its session.
    const refreshed = await otherDevice.auth.refreshSession();
    expect(refreshed.error).not.toBeNull();

    // The current session keeps working at AAL2.
    const { data: aal } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(aal?.currentLevel).toBe("aal2");

    // A fresh sign-in: the old factor is gone, the new authenticator works.
    const fresh = await signInAs(person);
    const challengeOld = await fresh.auth.mfa.challenge({ factorId: defined(oldFactor).id });
    expect(challengeOld.error).not.toBeNull();
    expect(
      (
        await fresh.auth.mfa.challengeAndVerify({
          factorId: defined(enrolled).id,
          code: generateTotp(newSecret),
        })
      ).error,
    ).toBeNull();
    const { data: freshAal } = await fresh.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(freshAal?.currentLevel).toBe("aal2");
    person.totpSecret = newSecret;
  });

  it("the audit record holds no secret material", async () => {
    const rows = await ownerQuery(
      (sql) => sql<{ metadata: unknown; organisation_id: string | null }[]>`
        select metadata, organisation_id from public.audit_events
        where target_id = ${person.userId}::uuid and action like 'account.authenticator%'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.organisation_id).toBeNull();
      expect(JSON.stringify(row.metadata)).not.toMatch(/secret|otpauth|qr|[A-Z2-7]{32}/);
    }
  });
});
