import { beforeAll, describe, expect, it } from "vitest";

import { ALL_ROLE_KEYS } from "@/lib/authz";
import { APPLICATION_STATUSES, EMPLOYMENT_TYPES, JOB_STATUSES } from "@/lib/domain/recruitment";
import { prohibitedRequest } from "@/lib/domain/recruitment-questions";

import { ALLOWED_CASES, PROHIBITED_CASES } from "../support/recruitment-question-cases";

import {
  anonClient,
  ownerQuery,
  signUpVerified,
  slug,
  stepUpToAal2,
  type TestIdentity,
} from "./support/identities";
import { createAgency, run } from "./support/staffing";

/*
 * P0-E9-4A.3 recruitment on the real stack: anonymous visitors and ordinary
 * signed-in users reach no applicant table or intake RPC directly (intake is
 * only through the server-held intake principal), one agency never sees
 * another's recruitment data, and the TypeScript vocabulary matches the
 * database enums. The full applicant journey is covered by
 * tests/e2e/recruitment.spec.ts and supabase/tests/security/360_recruitment.
 */
const APPLICANT_TABLES = [
  "recruitment_pages",
  "recruitment_form_versions",
  "recruitment_job_openings",
  "recruitment_applications",
  "recruitment_application_events",
  "recruitment_notes",
  "recruitment_interviews",
  "recruitment_offers",
  "recruitment_application_documents",
] as const;

async function enumValues(name: string): Promise<string[]> {
  const rows = await ownerQuery(
    (sql) =>
      sql<{ value: string }[]>`
        select e.enumlabel as value from pg_enum e
        join pg_type t on t.oid = e.enumtypid
        join pg_namespace n on n.oid = t.typnamespace
        where n.nspname = 'public' and t.typname = ${name}
        order by e.enumsortorder`,
  );
  return rows.map((row) => row.value);
}

describe("recruitment (P0-E9-4A.3)", () => {
  let adminA: TestIdentity;
  let adminB: TestIdentity;
  let outsider: TestIdentity;
  let agencyA: string;
  let agencyB: string;
  const publicSlug = slug("alpha-careers");

  beforeAll(async () => {
    adminA = await signUpVerified("recruit-admin-a");
    adminB = await signUpVerified("recruit-admin-b");
    outsider = await signUpVerified("recruit-outsider");
    agencyA = await createAgency(adminA, "Recruit Agency A");
    agencyB = await createAgency(adminB, "Recruit Agency B");
    await stepUpToAal2(adminA);
    await run(adminA.client.rpc("recruitment_ensure_setup", { p_organisation_id: agencyA }));
    await run(
      adminA.client.rpc("recruitment_save_page", {
        p_organisation_id: agencyA,
        p_public_slug: publicSlug,
        p_privacy_notice: "We use your application only to assess it for employment.",
      }),
    );
    await run(
      adminA.client.rpc("recruitment_set_page_published", {
        p_organisation_id: agencyA,
        p_published: true,
      }),
    );
  });

  it("anonymous visitors read and write no recruitment table", async () => {
    const anon = anonClient();
    for (const table of APPLICANT_TABLES) {
      const { data, error } = await anon.from(table).select("id").limit(1);
      expect(error !== null || data?.length === 0, `${table} read`).toBe(true);
    }
    const { error: insertError } = await anon
      .from("recruitment_applications")
      .insert({ organisation_id: agencyA } as never);
    expect(insertError).not.toBeNull();
  });

  it("anonymous visitors cannot call the intake RPCs, even for a published page", async () => {
    const { error } = await anonClient().rpc("recruitment_intake_get_page", {
      p_slug: publicSlug,
    });
    expect(error).not.toBeNull();
  });

  it("an ordinary signed-in user is not the intake principal", async () => {
    const { error } = await outsider.client.rpc("recruitment_intake_get_page", {
      p_slug: publicSlug,
    });
    expect(error?.code).toBe("CH403");
    const { error: cleanupError } = await outsider.client.rpc("recruitment_intake_cleanup", {
      p_limit: 1,
    });
    expect(cleanupError?.code).toBe("CH403");
  });

  it("the owning agency sees its page; another agency and outsiders do not", async () => {
    const own = await adminA.client
      .from("recruitment_pages")
      .select("public_slug")
      .eq("organisation_id", agencyA);
    expect(own.data?.map((row) => row.public_slug)).toEqual([publicSlug]);

    for (const other of [adminB, outsider]) {
      const { data } = await other.client
        .from("recruitment_pages")
        .select("id")
        .eq("organisation_id", agencyA);
      expect(data ?? []).toHaveLength(0);
    }
  });

  it("another agency cannot run Agency A's recruitment RPCs", async () => {
    const { error } = await adminB.client.rpc("recruitment_overview", {
      p_organisation_id: agencyA,
      p_from: "2026-01-01",
      p_to: "2026-12-31",
    });
    expect(error?.code).toBe("CH403");
    const { error: setupError } = await adminB.client.rpc("recruitment_ensure_setup", {
      p_organisation_id: agencyA,
    });
    expect(setupError?.code).toBe("CH403");
    // Agency B's own recruitment is untouched by A's setup.
    const { data } = await adminB.client
      .from("recruitment_pages")
      .select("id")
      .eq("organisation_id", agencyB);
    expect(data ?? []).toHaveLength(0);
  });

  it("the application, job and employment-type vocabulary matches the database", async () => {
    expect(await enumValues("recruitment_application_status")).toEqual(
      expect.arrayContaining([...APPLICATION_STATUSES, "draft"]),
    );
    expect((await enumValues("recruitment_application_status")).sort()).toEqual(
      [...APPLICATION_STATUSES, "draft"].sort(),
    );
    expect(await enumValues("recruitment_job_status")).toEqual([...JOB_STATUSES]);
    expect(await enumValues("recruitment_employment_type")).toEqual([...EMPLOYMENT_TYPES]);
  });
});

describe("recruitment completion (P0-E9-4A.3-R1)", () => {
  it("the database and the form builder block the same question wording", async () => {
    const texts = [...PROHIBITED_CASES.map(([text]) => text), ...ALLOWED_CASES];
    const rows = await ownerQuery(
      (sql) =>
        sql<{ text: string; category: string | null }[]>`
          select t as text, internal.recruitment_prohibited_request(t) as category
          from unnest(${texts}::text[]) t`,
    );
    for (const row of rows) {
      expect({ text: row.text, category: row.category }).toEqual({
        text: row.text,
        category: prohibitedRequest(row.text),
      });
    }
    expect(rows).toHaveLength(texts.length);
  });

  it("every role in the TypeScript vocabulary exists, and only managers and Hiring Authority hire", async () => {
    const roles = await ownerQuery(
      (sql) => sql<{ key: string }[]>`select key from public.roles order by key`,
    );
    expect(roles.map((role) => role.key).sort()).toEqual([...ALL_ROLE_KEYS].sort());
    const hirers = await ownerQuery(
      (sql) =>
        sql<{ role_key: string }[]>`
          select role_key from public.role_capabilities
          where capability_key = 'recruitment.hire' order by role_key`,
    );
    expect(hirers.map((row) => row.role_key)).toEqual([
      "agency.admin",
      "agency.hiring_authority",
      "agency.operations_manager",
    ]);
  });

  it("no API role can call the logo, preview or onboarding RPCs anonymously", async () => {
    const anon = anonClient();
    for (const [name, args] of [
      ["recruitment_intake_get_logo", { p_slug: "alpha" }],
      ["recruitment_get_logo", { p_organisation_id: crypto.randomUUID() }],
      ["recruitment_retention_preview", { p_organisation_id: crypto.randomUUID() }],
      ["recruitment_worker_onboarding", { p_organisation_id: crypto.randomUUID() }],
    ] as const) {
      const { error } = await anon.rpc(name, args);
      expect(error, name).not.toBeNull();
    }
  });
});
