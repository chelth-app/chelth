import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * P0-REC-UX2-R2: setPublishedAction sends the administrator's confirmed
 * number of openings to the database, which checks it atomically (CHK09).
 * The server pre-count is only a shortcut: when the database reports a
 * stale confirmation, the action recounts and asks again; nothing is
 * revalidated as if it had succeeded.
 *
 * The Supabase client is a fake that records calls; the database behaviour
 * itself is covered by pgTAP (386) and the integration suite.
 */

const ORG = "00000000-0000-4000-8000-000000000001";

const state = vi.hoisted(() => ({
  // Published openings returned by successive pre-count queries.
  counts: [] as number[],
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  rpcErrors: [] as ({ code: string; message: string } | null)[],
  revalidated: 0,
}));

vi.mock("@/config/env.server", () => ({
  serverEnv: {
    APP_BASE_URL: "https://app.chelth.com",
    EMAIL_PROVIDER: "disabled",
    LOG_LEVEL: "info",
  },
}));
vi.mock("@/config/env.public", () => ({
  publicEnv: {
    NEXT_PUBLIC_APP_ENV: "test",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fictional-anon-key-for-unit-tests",
  },
  isProduction: false,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => {
    state.revalidated += 1;
  },
}));
vi.mock("@/lib/auth/session", () => ({
  requireAuthIdentity: async () => ({ userId: "00000000-0000-4000-8000-0000000000aa" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args });
      return { data: null, error: state.rpcErrors.shift() ?? null };
    },
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq"]) chain[method] = () => chain;
      chain.then = (resolve: (value: unknown) => unknown) => {
        const count = state.counts.shift() ?? 0;
        return resolve({
          data: Array.from({ length: count }, () => ({ closes_on: null })),
          error: null,
        });
      };
      return chain;
    },
  }),
}));

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function unpublish(confirmAffected?: number) {
  const { setPublishedAction } = await import("@/features/recruitment/actions");
  return setPublishedAction(
    null,
    form({
      organisationId: ORG,
      published: "false",
      ...(confirmAffected === undefined ? {} : { confirmAffected: String(confirmAffected) }),
    }),
  );
}

function staleMessage(result: unknown): string | undefined {
  const value = result as { ok: boolean; error?: { fieldErrors?: Record<string, string[]> } };
  return value.ok ? undefined : value.error?.fieldErrors?.confirmAffected?.[0];
}

beforeEach(() => {
  state.counts = [];
  state.rpcCalls = [];
  state.rpcErrors = [];
  state.revalidated = 0;
});

describe("setPublishedAction — confirmed unpublishing", () => {
  it("sends the confirmed count to the confirmed RPC", async () => {
    state.counts = [2];
    const result = await unpublish(2);
    expect(result).toMatchObject({ ok: true });
    expect(state.rpcCalls).toEqual([
      {
        name: "recruitment_confirm_page_publication",
        args: { p_organisation_id: ORG, p_published: false, p_expected_affected: 2 },
      },
    ]);
    expect(state.revalidated).toBe(1);
  });

  it("asks again without calling the database when the pre-count already differs", async () => {
    state.counts = [3];
    const result = await unpublish(2);
    expect(staleMessage(result)).toContain("pauses 3 openings");
    expect(state.rpcCalls).toEqual([]);
    expect(state.revalidated).toBe(0);
  });

  it("on CHK09 (changed after the pre-count) recounts and asks again with the new number", async () => {
    state.counts = [2, 3];
    state.rpcErrors = [{ code: "CHK09", message: "the openings accepting applications changed" }];
    const result = await unpublish(2);
    expect(staleMessage(result)).toContain("pauses 3 openings");
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.revalidated).toBe(0);
  });

  it("on CHK09 with no openings left, says so", async () => {
    state.counts = [1, 0];
    state.rpcErrors = [{ code: "CHK09", message: "changed" }];
    const result = await unpublish(1);
    expect(staleMessage(result)).toContain("No openings are accepting applications now");
  });

  it("zero affected: a missing count is treated as zero and sent as zero", async () => {
    state.counts = [0];
    const result = await unpublish();
    expect(result).toMatchObject({ ok: true });
    expect(state.rpcCalls[0]?.args.p_expected_affected).toBe(0);
  });

  it("rejects a negative count before anything runs", async () => {
    const result = await unpublish(-1);
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(state.rpcCalls).toEqual([]);
  });

  it("publishing goes through the confirmed RPC without a pre-count", async () => {
    const { setPublishedAction } = await import("@/features/recruitment/actions");
    const result = await setPublishedAction(null, form({ organisationId: ORG, published: "true" }));
    expect(result).toMatchObject({ ok: true });
    expect(state.rpcCalls[0]).toMatchObject({
      name: "recruitment_confirm_page_publication",
      args: { p_organisation_id: ORG, p_published: true },
    });
  });

  it("other database errors surface normally", async () => {
    state.counts = [1];
    state.rpcErrors = [{ code: "CH402", message: "multi-factor authentication required" }];
    const result = await unpublish(1);
    expect(result).toMatchObject({ ok: false });
    expect(staleMessage(result)).toBeUndefined();
    expect(state.revalidated).toBe(0);
  });
});
