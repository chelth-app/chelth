import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SUPABASE_DB_URL } from "./support/env";
import { signUpVerified, slug, stepUpToAal2, type TestIdentity } from "./support/identities";
import { createAgency, must, run } from "./support/staffing";

/*
 * P0-REC-UX2 on the real stack: the publication prerequisite holds through
 * the API (not only in the UI), it is per agency, and a publish racing an
 * unpublish is serialised by the page row lock — an opening can never end
 * up published against a page that was unpublished first.
 */
const NOTICE = "We use your application only to assess it for employment with us.";

async function newDraftOpening(admin: TestIdentity, agency: string, label: string) {
  return must(
    admin.client.rpc("recruitment_save_job", {
      p_organisation_id: agency,
      p_slug: slug(label),
      p_title: `Opening ${label}`,
      p_employment_types: ["per_diem"],
      p_shift_preferences: [],
    }),
  );
}

describe("recruitment publishing readiness (P0-REC-UX2)", () => {
  let adminA: TestIdentity;
  let adminB: TestIdentity;
  let agencyA: string;
  let agencyB: string;
  // Two independent database sessions, each acting as Agency A's admin.
  const first = postgres(SUPABASE_DB_URL, { max: 1 });
  const second = postgres(SUPABASE_DB_URL, { max: 1 });

  beforeAll(async () => {
    adminA = await signUpVerified("publish-admin-a");
    adminB = await signUpVerified("publish-admin-b");
    agencyA = await createAgency(adminA, "Publishing Agency A");
    agencyB = await createAgency(adminB, "Publishing Agency B");
    for (const [admin, agency] of [
      [adminA, agencyA],
      [adminB, agencyB],
    ] as const) {
      await stepUpToAal2(admin);
      await run(admin.client.rpc("recruitment_ensure_setup", { p_organisation_id: agency }));
      await run(
        admin.client.rpc("recruitment_save_page", {
          p_organisation_id: agency,
          p_public_slug: slug("careers"),
          p_privacy_notice: NOTICE,
        }),
      );
    }
  });

  afterAll(async () => {
    await first.end();
    await second.end();
  });

  function asAdminA(tx: postgres.TransactionSql) {
    const claims = JSON.stringify({ sub: adminA.userId, role: "authenticated", aal: "aal2" });
    return tx`select set_config('request.jwt.claims', ${claims}, true), set_config('role', 'authenticated', true)`;
  }

  async function jobStatus(jobId: string): Promise<string> {
    const [row] = await first<{ status: string }[]>`
      select status::text as status from public.recruitment_job_openings where id = ${jobId}`;
    return row?.status ?? "missing";
  }

  it("refuses to publish an opening through the API while the page is unpublished", async () => {
    const job = await newDraftOpening(adminA, agencyA, "api-guard");
    const { error } = await adminA.client.rpc("recruitment_set_job_status", {
      p_job_id: job,
      p_status: "published",
    });
    expect(error?.code).toBe("CHK07");
    expect(await jobStatus(job)).toBe("draft");
  });

  it("is per agency: B's published page does not let A publish", async () => {
    await run(
      adminB.client.rpc("recruitment_set_page_published", {
        p_organisation_id: agencyB,
        p_published: true,
      }),
    );
    const jobA = await newDraftOpening(adminA, agencyA, "isolation");
    const { error } = await adminA.client.rpc("recruitment_set_job_status", {
      p_job_id: jobA,
      p_status: "published",
    });
    expect(error?.code).toBe("CHK07");
    const jobB = await newDraftOpening(adminB, agencyB, "isolation");
    await run(
      adminB.client.rpc("recruitment_set_job_status", { p_job_id: jobB, p_status: "published" }),
    );
    // B cannot touch A's opening at all.
    const { error: crossError } = await adminB.client.rpc("recruitment_set_job_status", {
      p_job_id: jobA,
      p_status: "archived",
    });
    expect(crossError?.code).toBe("CH403");
  });

  it("an unpublish in progress blocks a concurrent publish, which then fails", async () => {
    await run(
      adminA.client.rpc("recruitment_set_page_published", {
        p_organisation_id: agencyA,
        p_published: true,
      }),
    );
    const job = await newDraftOpening(adminA, agencyA, "race-unpublish-first");
    let publishSettled = false;
    let publish: Promise<unknown> = Promise.resolve();

    await first.begin(async (tx) => {
      await asAdminA(tx);
      await tx`select public.recruitment_set_page_published(${agencyA}, false)`;
      publish = second
        .begin(async (other) => {
          await asAdminA(other);
          await other`select public.recruitment_set_job_status(${job}, 'published')`;
        })
        .finally(() => {
          publishSettled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 750));
      // Still waiting on the page row held by the unpublish.
      expect(publishSettled).toBe(false);
    });

    await expect(publish).rejects.toMatchObject({ code: "CHK07" });
    expect(await jobStatus(job)).toBe("draft");
  });

  it("a publish in progress makes a concurrent unpublish wait, then both apply in order", async () => {
    await run(
      adminA.client.rpc("recruitment_set_page_published", {
        p_organisation_id: agencyA,
        p_published: true,
      }),
    );
    const job = await newDraftOpening(adminA, agencyA, "race-publish-first");
    let unpublishSettled = false;
    let unpublish: Promise<unknown> = Promise.resolve();

    await first.begin(async (tx) => {
      await asAdminA(tx);
      await tx`select public.recruitment_set_job_status(${job}, 'published')`;
      unpublish = second
        .begin(async (other) => {
          await asAdminA(other);
          await other`select public.recruitment_set_page_published(${agencyA}, false)`;
        })
        .finally(() => {
          unpublishSettled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(unpublishSettled).toBe(false);
    });

    await unpublish;
    // Published while the page was live; now paused, not lost.
    expect(await jobStatus(job)).toBe("published");
    const [page] = await first<{ is_published: boolean }[]>`
      select is_published from public.recruitment_pages where organisation_id = ${agencyA}`;
    expect(page?.is_published).toBe(false);
  });
});
