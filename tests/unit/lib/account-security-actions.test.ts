import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * P0-SEC2: the replacement and removal actions run Supabase Auth steps in an
 * order that can never lock the person out, then revoke other sessions,
 * record the change and email the account owner. The Supabase client here is
 * a fake that records every call; Auth's own enforcement (AAL2 for factor
 * changes) is proven against real local Auth in the integration suite.
 */

const NEW = "00000000-0000-4000-8000-00000000000b";
const OLD = "00000000-0000-4000-8000-00000000000a";
const USER = "00000000-0000-4000-8000-0000000000aa";
const now = () => Math.floor(Date.now() / 1000);

type Factor = { id: string; factor_type: "totp"; status: "verified" | "unverified" };

const state = vi.hoisted(() => ({
  calls: [] as string[],
  factors: [] as Factor[],
  aal: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: [] as unknown[] },
  verifyError: null as null | { code: string; message: string },
  unenrollError: null as null | { code: string; message: string },
  rpcError: null as null | { code: string; message: string },
  sent: [] as { to: string; subject: string; html: string; text: string }[],
  redirects: [] as string[],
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
    NEXT_PUBLIC_APP_ENV: "production",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fictional-anon-key-for-unit-tests",
  },
  isProduction: true,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  redirect: (path: string) => {
    state.redirects.push(path);
    return undefined as never;
  },
}));
vi.mock("@/lib/auth/session", () => ({
  requireAuthIdentity: async () => ({
    userId: USER,
    email: "ana@example.test",
    emailVerified: true,
  }),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEmailSender: () => ({
    send: async (message: { to: string; subject: string; html: string; text: string }) => {
      state.calls.push("email");
      state.sent.push(message);
      return { status: "sent", provider: "fake", providerMessageId: null };
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: state.aal, error: null }),
        listFactors: async () => ({
          data: { all: state.factors.map((factor) => ({ ...factor })) },
          error: null,
        }),
        enroll: async () => {
          state.calls.push("enroll");
          state.factors.push({ id: NEW, factor_type: "totp", status: "unverified" });
          return {
            data: {
              id: NEW,
              totp: { qr_code: "data:image/svg+xml;fictional", secret: "FICTIONAL" },
            },
            error: null,
          };
        },
        challengeAndVerify: async ({ factorId }: { factorId: string }) => {
          state.calls.push(`verify:${factorId}`);
          if (state.verifyError) return { data: null, error: state.verifyError };
          const factor = state.factors.find((candidate) => candidate.id === factorId);
          if (factor) factor.status = "verified";
          return { data: {}, error: null };
        },
        unenroll: async ({ factorId }: { factorId: string }) => {
          state.calls.push(`unenroll:${factorId}`);
          if (state.unenrollError) return { data: null, error: state.unenrollError };
          state.factors = state.factors.filter((factor) => factor.id !== factorId);
          return { data: { id: factorId }, error: null };
        },
      },
      signOut: async ({ scope }: { scope: string }) => {
        state.calls.push(`signOut:${scope}`);
        return { error: null };
      },
    },
    rpc: async (name: string, args: { p_event: string }) => {
      state.calls.push(`rpc:${name}:${args.p_event}`);
      return state.rpcError
        ? { data: null, error: state.rpcError }
        : { data: { display_name: "Ana Lee" }, error: null };
    },
  }),
}));

const actions = await import("@/features/identity/mfa-actions");

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  state.calls = [];
  state.sent = [];
  state.redirects = [];
  state.verifyError = null;
  state.unenrollError = null;
  state.rpcError = null;
  state.factors = [{ id: OLD, factor_type: "totp", status: "verified" }];
  state.aal = {
    currentLevel: "aal2",
    nextLevel: "aal2",
    currentAuthenticationMethods: [{ method: "totp", timestamp: now() - 30 }],
  };
});

describe("start replacement", () => {
  it("requires a recent verification with the current authenticator", async () => {
    state.aal.currentAuthenticationMethods = [{ method: "totp", timestamp: now() - 3600 }];
    const result = await actions.startAuthenticatorReplacementAction();
    expect(result?.ok).toBe(false);
    expect(result?.ok === false && result.error.code).toBe("MFA_RECENT_VERIFICATION_REQUIRED");
    expect(state.calls).not.toContain("enroll");
  });

  it("refuses a password-only session", async () => {
    state.aal = { currentLevel: "aal1", nextLevel: "aal2", currentAuthenticationMethods: [] };
    const result = await actions.startAuthenticatorReplacementAction();
    expect(result?.ok === false && result.error.code).toBe("MFA_RECENT_VERIFICATION_REQUIRED");
  });

  it("discards abandoned setups, then enrols a new authenticator", async () => {
    state.factors.push({
      id: "00000000-0000-4000-8000-0000000000cc",
      factor_type: "totp",
      status: "unverified",
    });
    const result = await actions.startAuthenticatorReplacementAction();
    expect(result?.ok).toBe(true);
    expect(state.calls).toEqual(["unenroll:00000000-0000-4000-8000-0000000000cc", "enroll"]);
    expect(state.factors.find((factor) => factor.id === OLD)?.status).toBe("verified");
  });
});

describe("complete replacement", () => {
  beforeEach(() => {
    state.factors.push({ id: NEW, factor_type: "totp", status: "unverified" });
  });

  it("verifies the new app BEFORE removing the old one, then revokes, records and notifies", async () => {
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: NEW, code: "123456" }),
    );
    expect(result?.ok).toBe(true);
    expect(state.calls).toEqual([
      `verify:${NEW}`,
      `unenroll:${OLD}`,
      "signOut:others",
      "rpc:record_my_authenticator_change:authenticator_replaced",
      "email",
    ]);
    expect(state.factors.map((factor) => factor.id)).toEqual([NEW]);
    expect(state.redirects).toEqual(["/app/security?notice=authenticator-replaced"]);

    const [email] = state.sent;
    expect(email?.to).toBe("ana@example.test");
    expect(email?.subject).toBe("Your CHELTH authenticator app was replaced");
    expect(email?.text).toContain("Hello Ana Lee,");
    expect(`${email?.html}${email?.text}`).not.toContain("FICTIONAL");
  });

  it("a wrong code leaves the current authenticator in place and sends nothing", async () => {
    state.verifyError = { code: "mfa_verification_failed", message: "Invalid TOTP code entered" };
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: NEW, code: "000000" }),
    );
    expect(result?.ok === false && result.error.code).toBe("MFA_CODE_INVALID");
    expect(state.calls).toEqual([`verify:${NEW}`]);
    expect(state.factors.find((factor) => factor.id === OLD)?.status).toBe("verified");
    expect(state.sent).toHaveLength(0);
  });

  it("a failed removal after verification leaves two working authenticators (no lockout)", async () => {
    state.unenrollError = { code: "unexpected_failure", message: "network" };
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: NEW, code: "123456" }),
    );
    expect(result?.ok).toBe(false);
    expect(
      state.factors
        .filter((factor) => factor.status === "verified")
        .map((f) => f.id)
        .sort(),
    ).toEqual([OLD, NEW].sort());
  });

  it("an unknown or cancelled factor id is refused without touching anything", async () => {
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: "00000000-0000-4000-8000-0000000000ff", code: "123456" }),
    );
    expect(result?.ok === false && result.error.code).toBe("AUTH_LINK_INVALID");
    expect(state.calls).toEqual([]);
  });

  it("a duplicate submit after success finishes idempotently", async () => {
    state.factors = [{ id: NEW, factor_type: "totp", status: "verified" }];
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: NEW, code: "123456" }),
    );
    expect(result?.ok).toBe(true);
    expect(state.calls).not.toContain(`verify:${NEW}`);
    expect(state.calls.some((call) => call.startsWith("unenroll"))).toBe(false);
  });

  it("the email is still sent if the audit record is refused (the change is real)", async () => {
    state.rpcError = { code: "CH429", message: "too many authenticator changes" };
    const result = await actions.completeAuthenticatorReplacementAction(
      null,
      form({ factorId: NEW, code: "123456" }),
    );
    expect(result?.ok).toBe(true);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.text).toContain("Hello,");
  });
});

describe("remove authenticator", () => {
  it("never removes the last authenticator", async () => {
    const result = await actions.removeAuthenticatorAction(null, form({ factorId: OLD }));
    expect(result?.ok === false && result.error.code).toBe("MFA_LAST_AUTHENTICATOR");
    expect(state.calls).toEqual([]);
  });

  it("removes one of two after a recent verification, records and notifies", async () => {
    state.factors.push({ id: NEW, factor_type: "totp", status: "verified" });
    const result = await actions.removeAuthenticatorAction(null, form({ factorId: OLD }));
    expect(result?.ok).toBe(true);
    expect(state.calls).toEqual([
      `unenroll:${OLD}`,
      "rpc:record_my_authenticator_change:authenticator_removed",
      "email",
    ]);
  });

  it("requires a recent verification", async () => {
    state.factors.push({ id: NEW, factor_type: "totp", status: "verified" });
    state.aal.currentAuthenticationMethods = [{ method: "password", timestamp: now() }];
    const result = await actions.removeAuthenticatorAction(null, form({ factorId: OLD }));
    expect(result?.ok === false && result.error.code).toBe("MFA_RECENT_VERIFICATION_REQUIRED");
    expect(state.calls).toEqual([]);
  });

  it("cannot remove another account's factor id", async () => {
    state.factors.push({ id: NEW, factor_type: "totp", status: "verified" });
    const result = await actions.removeAuthenticatorAction(
      null,
      form({ factorId: "00000000-0000-4000-8000-0000000000ee" }),
    );
    expect(result?.ok === false && result.error.code).toBe("NOT_FOUND");
    expect(state.calls).toEqual([]);
  });
});
