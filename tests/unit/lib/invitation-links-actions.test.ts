import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * P0-E9-4A.3-SEC1: every invitation issuance and resend path builds its link
 * from the TRUSTED APP_BASE_URL. Each request below carries hostile Origin,
 * Host, X-Forwarded-Host and X-Forwarded-Proto headers; the generated link (as
 * returned to the issuer AND as written into the captured email) must still
 * point at the configured origin. A missing or invalid configuration must fail
 * BEFORE the invitation RPC runs, so nothing is issued or rotated.
 *
 * Authorisation itself is the database's (RPCs + RLS, covered by pgTAP and the
 * integration suite); here the Supabase client is a fake that records calls.
 */

const state = vi.hoisted(() => ({
  serverEnv: {
    APP_BASE_URL: "https://app.chelth.com" as string | undefined,
    EMAIL_PROVIDER: "disabled",
    LOG_LEVEL: "info",
  } as Record<string, unknown>,
  appEnv: "production" as "development" | "test" | "preview" | "production",
  requestHeaders: new Headers(),
  rpcCalls: [] as string[],
  rpcResults: {} as Record<string, unknown>,
  sent: [] as { to: string; subject: string; html: string; text: string }[],
}));

vi.mock("@/config/env.server", () => ({ serverEnv: state.serverEnv }));
vi.mock("@/config/env.public", () => ({
  get publicEnv() {
    return {
      NEXT_PUBLIC_APP_ENV: state.appEnv,
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "fictional-anon-key-for-unit-tests",
    };
  },
  get isProduction() {
    return state.appEnv === "production";
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => state.requestHeaders,
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/session", () => ({
  requireAuthIdentity: async () => ({ userId: "00000000-0000-4000-8000-0000000000aa" }),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEmailSender: () => ({
    send: async (message: { to: string; subject: string; html: string; text: string }) => {
      state.sent.push(message);
      return { status: "skipped", provider: "disabled" };
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => {
  const query = (data: unknown) => {
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order", "limit"]) chain[method] = () => chain;
    chain.maybeSingle = async () => ({ data, error: null });
    return chain;
  };
  return {
    createSupabaseServerClient: async () => ({
      rpc: async (name: string) => {
        state.rpcCalls.push(name);
        return { data: state.rpcResults[name] ?? null, error: null };
      },
      from: (table: string) =>
        query(
          table === "recruitment_applications"
            ? { email: "rosa.applicant@example.test" }
            : { id: ORG, name: "Harbourside Care (fictional)", type: "agency", status: "active" },
        ),
    }),
  };
});

const ORG = "00000000-0000-4000-8000-000000000001";
const FACILITY = "00000000-0000-4000-8000-000000000002";
const INVITE = "00000000-0000-4000-8000-000000000003";
const APPLICATION = "00000000-0000-4000-8000-000000000004";
const WORKER = "00000000-0000-4000-8000-000000000005";
const TOKEN = "Tok_en-0123456789abcdefghijklmnopqrstuvwxyz"; // fictional, 43 chars
const EXPIRES = "2027-01-04T10:00:00.000Z";
const TRUSTED_LINK = `https://app.chelth.com/invite/${TOKEN}`;

function hostileHeaders(): Headers {
  return new Headers({
    origin: "https://evil.example",
    host: "evil.example",
    "x-forwarded-host": "evil.example",
    "x-forwarded-proto": "http",
    referer: "https://evil.example/phish",
  });
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

type Outcome = { ok: boolean; data?: unknown; error?: { code: string } } | null;

type Case = {
  name: string;
  issuingRpc: string;
  run: () => Promise<Outcome>;
};

async function cases(): Promise<Case[]> {
  const { ROLES } = await import("@/lib/authz");
  const organisations = await import("@/features/organisations/actions");
  const workforce = await import("@/features/workforce/actions");
  const recruitment = await import("@/features/recruitment/actions");
  const platform = await import("@/features/platform/actions");
  const facilities = await import("@/features/facilities/connection-actions");
  return [
    {
      name: "O. worker invitation",
      issuingRpc: "create_organisation_invite",
      run: () =>
        workforce.inviteWorkerAction(
          null,
          form({ organisationId: ORG, email: "nina.worker@example.test" }),
        ),
    },
    {
      name: "O. agency staff invitation",
      issuingRpc: "create_organisation_invite",
      run: () =>
        organisations.inviteMemberAction(
          null,
          form({
            organisationId: ORG,
            email: "sam.scheduler@example.test",
            roleKey: ROLES.AGENCY_SCHEDULER,
          }),
        ),
    },
    {
      name: "O. agency staff resend",
      issuingRpc: "resend_organisation_invite",
      run: () =>
        organisations.resendInviteAction(null, form({ organisationId: ORG, inviteId: INVITE })),
    },
    {
      name: "P. recruitment hire",
      issuingRpc: "recruitment_hire_applicant",
      run: () =>
        recruitment.hireApplicantAction(
          null,
          form({ organisationId: ORG, applicationId: APPLICATION }),
        ),
    },
    {
      name: "P. recruitment hire resend",
      issuingRpc: "recruitment_resend_hire_invitation",
      run: () =>
        recruitment.resendHireInvitationAction(
          null,
          form({ organisationId: ORG, applicationId: APPLICATION }),
        ),
    },
    {
      name: "Q. facility connection invitation",
      issuingRpc: "invite_facility_connection",
      run: () =>
        facilities.inviteFacilityConnectionAction(
          null,
          form({ organisationId: ORG, facilityId: FACILITY, email: "mia.admin@example.test" }),
        ),
    },
    {
      name: "Q. facility connection resend",
      issuingRpc: "resend_facility_connection_invite",
      run: () =>
        facilities.resendFacilityConnectionAction(
          null,
          form({ organisationId: ORG, facilityId: FACILITY, inviteId: INVITE }),
        ),
    },
    {
      name: "R. platform-issued owner invitation",
      issuingRpc: "platform_create_organisation",
      run: () =>
        platform.createPlatformOrganisationAction(
          null,
          form({
            type: "facility",
            name: "Metro Health (fictional)",
            ownerEmail: "owner@example.test",
          }),
        ),
    },
    {
      name: "R. platform-issued owner resend",
      issuingRpc: "resend_organisation_invite",
      run: () =>
        platform.resendPlatformInviteAction(null, form({ organisationId: ORG, inviteId: INVITE })),
    },
  ];
}

function linkFrom(result: Outcome): string | null {
  const data = result?.data as { inviteUrl?: string | null; invite?: { inviteUrl: string | null } };
  return data?.invite?.inviteUrl ?? data?.inviteUrl ?? null;
}

beforeEach(() => {
  state.serverEnv.APP_BASE_URL = "https://app.chelth.com";
  state.appEnv = "production";
  state.requestHeaders = hostileHeaders();
  state.rpcCalls = [];
  state.sent = [];
  const issued = {
    invite_id: INVITE,
    invite_token: TOKEN,
    invite_expires_at: EXPIRES,
    invite_reissued: false,
  };
  state.rpcResults = {
    create_organisation_invite: [issued],
    list_organisation_invites: [
      {
        invite_id: INVITE,
        invitee_email: "sam.scheduler@example.test",
        invite_role_key: "agency.scheduler",
      },
    ],
    resend_organisation_invite: [issued],
    recruitment_hire_applicant: [{ ...issued, already_converted: false, linked_worker_id: null }],
    recruitment_resend_hire_invitation: [issued],
    invite_facility_connection: [
      {
        ...issued,
        agency_name: "Harbourside Care (fictional)",
        facility_name: "Metro Health (fictional)",
      },
    ],
    resend_facility_connection_invite: [
      {
        ...issued,
        email: "mia.admin@example.test",
        agency_name: "Harbourside Care (fictional)",
        facility_name: "Metro Health (fictional)",
      },
    ],
    platform_create_organisation: [{ organisation_id: ORG, ...issued }],
    platform_get_customer: {
      identity: { name: "Metro Health (fictional)", type: "facility" },
      invites: [{ id: INVITE, email: "owner@example.test" }],
    },
  };
});

describe("invitation links ignore hostile request headers (I, J, K, L)", () => {
  it("every issuance and resend path links to the configured origin, in the result and the email", async () => {
    const all = await cases();
    expect(all).toHaveLength(9);
    for (const testCase of all) {
      state.sent = [];
      state.rpcCalls = [];
      const result = await testCase.run();
      expect(result, testCase.name).toMatchObject({ ok: true });
      expect(state.rpcCalls, testCase.name).toContain(testCase.issuingRpc);

      // The one-time link shown to the issuer (email not sent in this environment).
      expect(linkFrom(result), testCase.name).toBe(TRUSTED_LINK);

      // The email actually built for delivery.
      expect(state.sent, testCase.name).toHaveLength(1);
      const email = state.sent[0];
      expect(email?.text, testCase.name).toContain(TRUSTED_LINK);
      expect(email?.html, testCase.name).toContain(`href="${TRUSTED_LINK}"`);
      expect(JSON.stringify(email), testCase.name).not.toMatch(/evil\.example/);
      expect(JSON.stringify(result), testCase.name).not.toMatch(/evil\.example/);
    }
  });

  it("the link is identical with or without the hostile headers", async () => {
    const worker = (await cases())[0] as Case;
    const hostile = linkFrom(await worker.run());
    state.requestHeaders = new Headers();
    const none = linkFrom(await worker.run());
    expect(hostile).toBe(TRUSTED_LINK);
    expect(none).toBe(TRUSTED_LINK);
  });

  it("B. a configured local test origin is used as-is", async () => {
    state.serverEnv.APP_BASE_URL = "http://localhost:3100/";
    state.appEnv = "test";
    const worker = (await cases())[0] as Case;
    expect(linkFrom(await worker.run())).toBe(`http://localhost:3100/invite/${TOKEN}`);
  });
});

describe("failure handling: configuration is checked before anything is issued", () => {
  const broken: [string, string | undefined, typeof state.appEnv][] = [
    ["missing", undefined, "production"],
    ["malformed", "staging-host.invalid", "production"],
    ["insecure", "http://app.chelth.com", "production"],
    ["loopback in production", "http://localhost:3000", "production"],
    ["base path", "https://app.chelth.com/app", "production"],
    ["credentials", "https://user:pass@app.chelth.com", "production"],
  ];

  for (const [label, value, appEnv] of broken) {
    it(`D/E/F/G/H. ${label}: every path fails safely without calling its invitation RPC`, async () => {
      state.serverEnv.APP_BASE_URL = value;
      state.appEnv = appEnv;
      const logged: string[] = [];
      const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
      vi.spyOn(console, "error").mockImplementation(capture);
      vi.spyOn(console, "warn").mockImplementation(capture);
      vi.spyOn(console, "info").mockImplementation(capture);
      vi.spyOn(console, "log").mockImplementation(capture);
      for (const testCase of await cases()) {
        state.rpcCalls = [];
        state.sent = [];
        const result = await testCase.run();
        expect(result, testCase.name).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
        expect(state.rpcCalls, testCase.name).not.toContain(testCase.issuingRpc);
        expect(state.sent, testCase.name).toHaveLength(0);
        expect(JSON.stringify(result), testCase.name).not.toContain("APP_BASE_URL");
      }
      // Logs carry the actionable reason, never a token or the configured value.
      expect(logged.join("\n")).not.toContain(TOKEN);
      if (value) expect(logged.join("\n")).not.toContain(value);
    });
  }

  it("linking a hired applicant to an existing worker issues no invitation and needs no link", async () => {
    state.serverEnv.APP_BASE_URL = undefined;
    state.rpcResults.recruitment_hire_applicant = [
      { already_converted: false, linked_worker_id: WORKER, invite_id: null, invite_token: null },
    ];
    const recruitment = await import("@/features/recruitment/actions");
    const result = await recruitment.hireApplicantAction(
      null,
      form({ organisationId: ORG, applicationId: APPLICATION, linkWorkerId: WORKER }),
    );
    expect(result).toEqual({ ok: true, data: { kind: "linked" } });
    expect(state.rpcCalls).toContain("recruitment_hire_applicant");
  });
});

describe("token confidentiality", () => {
  it("no issuance or resend path logs the invitation token", async () => {
    const logged: string[] = [];
    const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    for (const method of ["error", "warn", "info", "log", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation(capture);
    }
    for (const testCase of await cases()) await testCase.run();
    expect(logged.join("\n")).not.toContain(TOKEN);
  });
});
