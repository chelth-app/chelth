import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { SUPABASE_DB_URL } from "./support/env";
import { signUpVerified, slug, stepUpToAal2, type TestIdentity } from "./support/identities";
import { createAgency, must, run } from "./support/staffing";

/*
 * P0-REC-UX2-R2 on the real stack: the administrator's confirmed number of
 * openings to pause is checked by the database, under the page row lock, in
 * the same transaction as the unpublish. Every operation that changes that
 * number (publish, reopen, close, archive, closing-date edit) serialises on
 * the same row, so a confirmation can never silently go stale.
 *
 * Concurrency is deterministic: a test proceeds only once pg_stat_activity
 * shows the second session actually waiting on a lock (no fixed sleeps).
 */
const NOTICE = "We use your application only to assess it for employment with us.";

type Agency = { admin: TestIdentity; agency: string };

async function setupAgency(label: string): Promise<Agency> {
  const admin = await signUpVerified(`unpub-${label}`);
  const agency = await createAgency(admin, `Unpublish ${label}`);
  await stepUpToAal2(admin);
  await run(admin.client.rpc("recruitment_ensure_setup", { p_organisation_id: agency }));
  await run(
    admin.client.rpc("recruitment_save_page", {
      p_organisation_id: agency,
      p_public_slug: slug(`careers-${label}`),
      p_privacy_notice: NOTICE,
    }),
  );
  await run(
    admin.client.rpc("recruitment_confirm_page_publication", {
      p_organisation_id: agency,
      p_published: true,
      p_expected_affected: 0,
    }),
  );
  return { admin, agency };
}

async function opening(
  { admin, agency }: Agency,
  label: string,
  status: "draft" | "published" | "closed" = "draft",
) {
  const address = slug(label);
  const id = await must(
    admin.client.rpc("recruitment_save_job", {
      p_organisation_id: agency,
      p_slug: address,
      p_title: `Opening ${label}`,
      p_employment_types: ["per_diem"],
      p_shift_preferences: [],
    }),
  );
  if (status !== "draft") {
    await run(
      admin.client.rpc("recruitment_set_job_status", { p_job_id: id, p_status: "published" }),
    );
  }
  if (status === "closed") {
    await run(admin.client.rpc("recruitment_set_job_status", { p_job_id: id, p_status: "closed" }));
  }
  return { id, slug: address };
}

/** What the server action's pre-count sees (RLS, the caller's agency only). */
async function preCount({ admin, agency }: Agency): Promise<number> {
  const { data, error } = await admin.client
    .from("recruitment_job_openings")
    .select("closes_on")
    .eq("organisation_id", agency)
    .eq("status", "published");
  if (error) throw error;
  return data.filter((job) => job.closes_on === null).length;
}

function unpublishViaApi({ admin, agency }: Agency, expected: number) {
  return admin.client.rpc("recruitment_confirm_page_publication", {
    p_organisation_id: agency,
    p_published: false,
    p_expected_affected: expected,
  });
}

describe("confirmed unpublishing (P0-REC-UX2-R2)", () => {
  // Two sessions acting as an administrator, and an observer.
  const first = postgres(SUPABASE_DB_URL, { max: 1 });
  const second = postgres(SUPABASE_DB_URL, { max: 1 });
  const observer = postgres(SUPABASE_DB_URL, { max: 1 });

  afterAll(async () => {
    await Promise.all([first.end(), second.end(), observer.end()]);
  });

  function actAs(tx: postgres.TransactionSql, admin: TestIdentity) {
    const claims = JSON.stringify({ sub: admin.userId, role: "authenticated", aal: "aal2" });
    return tx`select set_config('request.jwt.claims', ${claims}, true), set_config('role', 'authenticated', true)`;
  }

  /** Resolves once the backend is waiting on a lock; fails if it never does. */
  async function blockedOnLock(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await observer<{ wait_event_type: string | null }[]>`
        select wait_event_type from pg_stat_activity where pid = ${pid}`;
      if (row?.wait_event_type === "Lock") return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  /**
   * Runs `statement` in the second session while the first session holds an
   * uncommitted `holder`; the holder commits only after the statement is
   * provably blocked. Returns the statement's outcome (value or error).
   */
  async function whileHeld(
    admin: TestIdentity,
    holder: (tx: postgres.TransactionSql) => Promise<unknown>,
    statement: (tx: postgres.TransactionSql) => Promise<unknown>,
  ): Promise<unknown> {
    let outcome: Promise<unknown> = Promise.resolve();
    await first.begin(async (tx) => {
      await actAs(tx, admin);
      await holder(tx);
      let announce: (pid: number) => void = () => {};
      const pidKnown = new Promise<number>((resolve) => {
        announce = resolve;
      });
      outcome = second
        .begin(async (other) => {
          await actAs(other, admin);
          const [row] = await other<{ pid: number }[]>`select pg_backend_pid() as pid`;
          if (!row) throw new Error("no backend pid");
          announce(row.pid);
          await statement(other);
          return "ok";
        })
        .catch((error: unknown) => error);
      await blockedOnLock(await pidKnown);
    });
    return outcome;
  }

  async function pageState(agency: string) {
    const [row] = await observer<{ is_published: boolean; unpublished: number }[]>`
      select p.is_published,
             (select count(*)::int from public.audit_events e
              where e.action = 'recruitment.page_unpublished' and e.organisation_id = p.organisation_id) as unpublished
      from public.recruitment_pages p where p.organisation_id = ${agency}`;
    if (!row) throw new Error("page missing");
    return row;
  }

  async function status(jobId: string): Promise<string> {
    const [row] = await observer<{ status: string }[]>`
      select status::text as status from public.recruitment_job_openings where id = ${jobId}`;
    return row?.status ?? "missing";
  }

  it("a publication landing between the server pre-count and the RPC is refused (CHK09), then reconfirmed", async () => {
    const a = await setupAgency("between");
    await opening(a, "between-live", "published");
    const late = await opening(a, "between-late");
    const counted = await preCount(a);
    expect(counted).toBe(1);

    // Another administrator publishes after the pre-count...
    await run(
      a.admin.client.rpc("recruitment_set_job_status", {
        p_job_id: late.id,
        p_status: "published",
      }),
    );
    // ...so the confirmation the administrator gave is stale.
    const { error } = await unpublishViaApi(a, counted);
    expect(error?.code).toBe("CHK09");
    expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
    expect(await status(late.id)).toBe("published");

    // The action recounts; confirming the updated number succeeds.
    expect(await preCount(a)).toBe(2);
    await run(unpublishViaApi(a, 2));
    expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
    expect(await status(late.id)).toBe("published");
  });

  it("a publication in flight makes the unpublish wait; its commit makes the confirmation stale", async () => {
    const a = await setupAgency("inflight");
    await opening(a, "inflight-live", "published");
    const pending = await opening(a, "inflight-pending");
    const outcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_set_job_status(${pending.id}, 'published')`,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
    );
    expect(outcome).toMatchObject({ code: "CHK09" });
    expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
    expect(await status(pending.id)).toBe("published");
  });

  it("a reopening in flight makes the unpublish wait, then refuses the stale count", async () => {
    const a = await setupAgency("reopen");
    await opening(a, "reopen-live", "published");
    const closed = await opening(a, "reopen-closed", "closed");
    const outcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_set_job_status(${closed.id}, 'published')`,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
    );
    expect(outcome).toMatchObject({ code: "CHK09" });
    expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
  });

  it.each(["closed", "archived"] as const)(
    "an opening being %s in flight makes the unpublish wait, then refuses the stale count",
    async (target) => {
      const a = await setupAgency(`lower-${target}`);
      await opening(a, `lower-${target}-keep`, "published");
      const leaving = await opening(a, `lower-${target}-leave`, "published");
      const outcome = await whileHeld(
        a.admin,
        (tx) => tx`select public.recruitment_set_job_status(${leaving.id}, ${target})`,
        (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${2})`,
      );
      expect(outcome).toMatchObject({ code: "CHK09" });
      expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
      expect(await status(leaving.id)).toBe(target);
      await run(unpublishViaApi(a, 1));
      expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
    },
  );

  it("a closing-date edit on a published opening in flight makes the unpublish wait", async () => {
    const a = await setupAgency("closes");
    const live = await opening(a, "closes-live", "published");
    const outcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_save_job(
        ${a.agency}::uuid, ${live.id}::uuid, ${live.slug}, 'Opening closes-live', null,
        array['per_diem']::public.recruitment_employment_type[], null, null, null, null, '{}'::text[],
        null, null, null, null, (current_date - 5)::date)`,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
    );
    expect(outcome).toMatchObject({ code: "CHK09" });
    expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
    await run(unpublishViaApi(a, 0));
    expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
  });

  it("an unpublish in flight makes publication and closing wait; the count it confirmed is exact", async () => {
    const a = await setupAgency("reverse");
    const live = await opening(a, "reverse-live", "published");
    const draft = await opening(a, "reverse-draft");
    const publishOutcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
      (tx) => tx`select public.recruitment_set_job_status(${draft.id}, 'published')`,
    );
    expect(publishOutcome).toMatchObject({ code: "CHK07" });
    expect(await status(draft.id)).toBe("draft");
    expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
    expect(await status(live.id)).toBe("published");

    // Closing also waits for an unpublish, then applies.
    await run(
      a.admin.client.rpc("recruitment_confirm_page_publication", {
        p_organisation_id: a.agency,
        p_published: true,
        p_expected_affected: 0,
      }),
    );
    const closeOutcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
      (tx) => tx`select public.recruitment_set_job_status(${live.id}, 'closed')`,
    );
    expect(closeOutcome).toBe("ok");
    expect(await status(live.id)).toBe("closed");
  });

  it("two concurrent unpublishes: the second waits, then finds the page unpublished (no-op)", async () => {
    const a = await setupAgency("double");
    await opening(a, "double-live", "published");
    const outcome = await whileHeld(
      a.admin,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
      (tx) => tx`select public.recruitment_confirm_page_publication(${a.agency}, false, ${1})`,
    );
    expect(outcome).toBe("ok");
    expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
  });

  it("through PostgREST: no default for the count, invalid counts refused, tenant and AAL2 enforced", async () => {
    const a = await setupAgency("api");
    await opening(a, "api-live", "published");
    const b = await setupAgency("api-other");

    // The confirmed RPC has no two-argument form: omitting the count does not
    // resolve to it (so it cannot be bypassed by omission).
    const omitted = await a.admin.client.rpc("recruitment_confirm_page_publication", {
      p_organisation_id: a.agency,
      p_published: false,
    } as never);
    expect(omitted.error?.code).toBe("PGRST202");

    expect((await unpublishViaApi(a, -1)).error?.code).toBe("CH400");
    expect((await unpublishViaApi(b, 0)).error).toBeNull(); // B's own page, nothing accepting
    const cross = await b.admin.client.rpc("recruitment_confirm_page_publication", {
      p_organisation_id: a.agency,
      p_published: false,
      p_expected_affected: 1,
    });
    expect(cross.error?.code).toBe("CH403");

    const aal1 = await signUpVerified("unpub-aal1");
    const own = await createAgency(aal1, "Unpublish aal1");
    const weak = await aal1.client.rpc("recruitment_confirm_page_publication", {
      p_organisation_id: own,
      p_published: false,
      p_expected_affected: 0,
    });
    expect(weak.error?.code).toBe("CH402");
    expect(await pageState(a.agency)).toEqual({ is_published: true, unpublished: 0 });
  });

  it("legacy compatibility: the two-argument RPC still works through PostgREST, without a confirmation", async () => {
    const a = await setupAgency("legacy");
    await opening(a, "legacy-live", "published");
    await run(
      a.admin.client.rpc("recruitment_set_page_published", {
        p_organisation_id: a.agency,
        p_published: false,
      }),
    );
    expect(await pageState(a.agency)).toEqual({ is_published: false, unpublished: 1 });
    await run(
      a.admin.client.rpc("recruitment_set_page_published", {
        p_organisation_id: a.agency,
        p_published: true,
      }),
    );
    expect((await pageState(a.agency)).is_published).toBe(true);
  });
});
