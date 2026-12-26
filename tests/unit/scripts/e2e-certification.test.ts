import { describe, expect, it, vi } from "vitest";

import {
  evaluateE2eCertification,
  outcomeOf,
  type PlaywrightJsonReport,
  type ReportTest,
} from "../../../scripts/check-e2e-certification.mjs";
import {
  parseRegistrationOutput,
  registerRecruitmentIntakeForCi,
} from "../../../scripts/ci-recruitment-intake.mjs";
import { recruitmentIntakeGate } from "../../support/recruitment-intake-gate";

/*
 * P0-E9-4A.3-C1: CI must register the recruitment intake principal and must
 * fail, never silently pass, when recruitment E2E does not run.
 */

// ---------------------------------------------------------------------------
// Playwright JSON report fixtures (shape verified against a real report).
// ---------------------------------------------------------------------------
const PROJECTS = ["desktop-chromium", "mobile-chromium"];
const passed: Omit<ReportTest, "projectName"> = {
  status: "expected",
  expectedStatus: "passed",
  results: [{ status: "passed" }],
};
const deliberateSkip: Omit<ReportTest, "projectName"> = {
  status: "skipped",
  expectedStatus: "skipped",
  annotations: [{ type: "skip", description: "desktop widths" }],
  results: [{ status: "skipped" }],
};
const didNotRun: Omit<ReportTest, "projectName"> = {
  status: "skipped",
  expectedStatus: "passed",
  results: [{ status: "skipped" }],
};
const failed: Omit<ReportTest, "projectName"> = {
  status: "unexpected",
  expectedStatus: "passed",
  results: [{ status: "failed" }],
};

type Row = { file: string; title: string; outcome: Omit<ReportTest, "projectName"> };

const RECRUITMENT_TITLES = [
  [
    "recruitment.spec.ts",
    "an agency publishes an opening, an applicant applies, the recruiter hires",
  ],
  ["recruitment.spec.ts", "an unpublished or unknown page reveals nothing"],
  ["recruitment-golden-path.spec.ts", "brand, publish, apply, hire, onboard, verify and assign"],
  [
    "recruitment-golden-path.spec.ts",
    "a rejected application on legal hold, then deleted; a withdrawn one",
  ],
] as const;

function report(
  perProject: (project: string) => Row[],
  extra: Partial<PlaywrightJsonReport> = {},
): PlaywrightJsonReport {
  const byFile = new Map<string, { title: string; tests: ReportTest[] }[]>();
  for (const project of PROJECTS) {
    for (const row of perProject(project)) {
      const specs = byFile.get(row.file) ?? [];
      let spec = specs.find((entry) => entry.title === row.title);
      if (!spec) {
        spec = { title: row.title, tests: [] };
        specs.push(spec);
      }
      spec.tests.push({ ...row.outcome, projectName: project });
      byFile.set(row.file, specs);
    }
  }
  return {
    config: { projects: PROJECTS.map((name) => ({ name })) },
    suites: [...byFile.entries()].map(([file, specs]) => ({
      title: file,
      file,
      specs: specs.map((spec, index) => ({ ...spec, file, line: index + 10 })),
    })),
    errors: [],
    ...extra,
  };
}

const recruitmentRows = (outcome = passed): Row[] =>
  RECRUITMENT_TITLES.map(([file, title]) => ({ file, title, outcome }));
function firstRecruitmentRow(): Row {
  const [file, title] = RECRUITMENT_TITLES[0];
  return { file, title, outcome: passed };
}
const unrelated: Row = { file: "workspace-shell.spec.ts", title: "sidebar", outcome: passed };
const deviceSkip = (project: string): Row => ({
  file: "workspace-width.spec.ts",
  title: "desktop widths only",
  outcome: project === "mobile-chromium" ? deliberateSkip : passed,
});

describe("E2E certification check", () => {
  it("1. correct configuration: recruitment runs and passes in both projects → certified", () => {
    const result = evaluateE2eCertification(report(() => [...recruitmentRows(), unrelated]));
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.summary.recruitment).toEqual({ "desktop-chromium": 4, "mobile-chromium": 4 });
    expect(result.summary.totals).toMatchObject({ discovered: 10, passed: 10, didNotRun: 0 });
  });

  it("4. an unexpected recruitment skip fails certification", () => {
    const result = evaluateE2eCertification(
      report((project) =>
        project === "mobile-chromium"
          ? [...recruitmentRows().slice(1), { ...firstRecruitmentRow(), outcome: deliberateSkip }]
          : recruitmentRows(),
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/recruitment test skipped: \[mobile-chromium\]/);
    expect(result.problems.join("\n")).toMatch(/project mobile-chromium executed 3 passing/);
  });

  it("a whole recruitment suite skipped (the old silent CI behaviour) fails", () => {
    const result = evaluateE2eCertification(
      report(() => [...recruitmentRows(deliberateSkip), unrelated]),
    );
    expect(result.ok).toBe(false);
    expect(result.problems.filter((p) => p.startsWith("recruitment test skipped"))).toHaveLength(8);
  });

  it("5. expected unrelated device-specific skips remain permitted", () => {
    const result = evaluateE2eCertification(
      report((project) => [...recruitmentRows(), unrelated, deviceSkip(project)]),
    );
    expect(result.ok).toBe(true);
    expect(result.summary.totals.skipped).toBe(1);
  });

  it("a test that did not run fails, even outside recruitment", () => {
    const result = evaluateE2eCertification(
      report(() => [...recruitmentRows(), { ...unrelated, outcome: didNotRun }]),
    );
    expect(result.ok).toBe(false);
    expect(result.summary.totals.didNotRun).toBe(2);
    expect(result.problems[0]).toMatch(/^did not run: /);
  });

  it("failed, flaky and interrupted tests fail certification", () => {
    expect(outcomeOf({ ...failed, projectName: "x" })).toBe("failed");
    expect(
      outcomeOf({
        projectName: "x",
        status: "flaky",
        expectedStatus: "passed",
        results: [{ status: "failed" }, { status: "passed" }],
      }),
    ).toBe("flaky");
    expect(
      outcomeOf({ projectName: "x", status: "expected", expectedStatus: "passed", results: [] }),
    ).toBe("did-not-run");
    expect(
      outcomeOf({
        projectName: "x",
        status: "expected",
        expectedStatus: "passed",
        results: [{ status: "interrupted" }],
      }),
    ).toBe("did-not-run");
    const result = evaluateE2eCertification(
      report((project) =>
        project === "desktop-chromium"
          ? [{ ...firstRecruitmentRow(), outcome: failed }, ...recruitmentRows().slice(1)]
          : recruitmentRows(),
      ),
    );
    expect(result.ok).toBe(false);
  });

  it("a missing or unloaded recruitment spec fails (floor per project)", () => {
    const result = evaluateE2eCertification(
      report(() => recruitmentRows().slice(2), {
        errors: [{ message: "Error: tests/e2e/recruitment.spec.ts: SyntaxError\n at line 1" }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.problems).toContain(
      "report error: Error: tests/e2e/recruitment.spec.ts: SyntaxError",
    );
    expect(result.problems.some((p) => p.includes("executed 2 passing recruitment tests"))).toBe(
      true,
    );
  });

  it("new recruitment*.spec.ts files are covered without editing the check", () => {
    const result = evaluateE2eCertification(
      report(() => [
        ...recruitmentRows(),
        { file: "recruitment-interviews.spec.ts", title: "new flow", outcome: deliberateSkip },
      ]),
    );
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/recruitment-interviews\.spec\.ts/);
  });

  it("a report without projects is rejected", () => {
    expect(evaluateE2eCertification({ config: { projects: [] }, suites: [] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Spec gate (tests/support/recruitment-intake-gate.ts)
// ---------------------------------------------------------------------------
describe("recruitment E2E gate", () => {
  const configured = {
    RECRUITMENT_INTAKE_EMAIL: "recruitment-intake@local.chelth.test",
    RECRUITMENT_INTAKE_PASSWORD: "p".repeat(32),
  };

  it("1. runs when the intake principal is configured, in CI and locally", () => {
    expect(recruitmentIntakeGate({ ...configured, CI: "true" })).toEqual({ mode: "run" });
    expect(recruitmentIntakeGate(configured)).toEqual({ mode: "run" });
  });

  it("2. fails in certification when intake configuration is missing", () => {
    expect(recruitmentIntakeGate({ CI: "true" }).mode).toBe("fail");
    expect(recruitmentIntakeGate({ RECRUITMENT_E2E_REQUIRED: "1" }).mode).toBe("fail");
    expect(recruitmentIntakeGate({ CI: "true", RECRUITMENT_INTAKE_EMAIL: "  " }).mode).toBe("fail");
  });

  it("fails when only the email or only the password is set, in every mode", () => {
    const email = { RECRUITMENT_INTAKE_EMAIL: configured.RECRUITMENT_INTAKE_EMAIL };
    const password = { RECRUITMENT_INTAKE_PASSWORD: configured.RECRUITMENT_INTAKE_PASSWORD };
    expect(recruitmentIntakeGate(email)).toMatchObject({
      mode: "fail",
      reason: expect.stringContaining("RECRUITMENT_INTAKE_PASSWORD is missing"),
    });
    expect(recruitmentIntakeGate({ ...password, CI: "true" })).toMatchObject({
      mode: "fail",
      reason: expect.stringContaining("RECRUITMENT_INTAKE_EMAIL is missing"),
    });
  });

  it("keeps the intentional local skip outside certification", () => {
    expect(recruitmentIntakeGate({}).mode).toBe("skip");
    expect(recruitmentIntakeGate({ RECRUITMENT_E2E_REQUIRED: "0" }).mode).toBe("skip");
  });

  it("never puts values in its reasons", () => {
    const gate = recruitmentIntakeGate({
      RECRUITMENT_INTAKE_PASSWORD: "secret-value-123456789012",
      CI: "1",
    });
    expect(JSON.stringify(gate)).not.toContain("secret-value");
  });
});

// ---------------------------------------------------------------------------
// CI intake registration (scripts/ci-recruitment-intake.mjs)
// ---------------------------------------------------------------------------
describe("CI recruitment intake registration", () => {
  const PASSWORD = "A".repeat(32);
  const SECRET = "S".repeat(43);
  const goodOutput = (password = PASSWORD) =>
    [
      "RECRUITMENT_INTAKE_EMAIL=recruitment-intake@local.chelth.test",
      `RECRUITMENT_INTAKE_PASSWORD=${password}`,
      `RECRUITMENT_MAINTENANCE_SECRET=${SECRET}`,
      "",
    ].join("\n");
  const ciEnv = {
    GITHUB_ENV: "/tmp/github_env",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321",
  };

  function harness(
    register: (extra: { RECRUITMENT_INTAKE_PASSWORD: string }) => {
      status: number | null;
      stdout: string;
    },
  ) {
    const events: string[] = [];
    const appended: string[] = [];
    const registerSpy = vi.fn((extra: { RECRUITMENT_INTAKE_PASSWORD: string }) => {
      events.push("register");
      return register(extra);
    });
    return {
      events,
      appended,
      registerSpy,
      run: (env: Record<string, string | undefined> = ciEnv) =>
        registerRecruitmentIntakeForCi({
          env,
          register: registerSpy,
          appendEnv: (text) => appended.push(text),
          out: (text) =>
            events.push(text.startsWith("::add-mask::") ? `mask:${text.slice(12).trim()}` : "log"),
          generate: () => PASSWORD,
        }),
    };
  }

  it("1. registers, masks the password BEFORE registration and the secret before export", () => {
    const h = harness((extra) => ({
      status: 0,
      stdout: goodOutput(extra.RECRUITMENT_INTAKE_PASSWORD),
    }));
    h.run();
    expect(h.registerSpy).toHaveBeenCalledWith({ RECRUITMENT_INTAKE_PASSWORD: PASSWORD });
    expect(h.events).toEqual([`mask:${PASSWORD}`, "register", `mask:${SECRET}`, "log"]);
    expect(h.appended.join("")).toBe(goodOutput());
  });

  it("3. a failed registration fails CI and exports nothing", () => {
    const h = harness(() => ({ status: 1, stdout: "" }));
    expect(() => h.run()).toThrow(/registration failed \(exit 1\)/);
    expect(h.appended).toEqual([]);
  });

  it("refuses a non-local Supabase target without registering", () => {
    const h = harness(() => ({ status: 0, stdout: goodOutput() }));
    expect(() => h.run({ ...ciEnv, NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co" })).toThrow(
      /not the local/,
    );
    expect(() => h.run({ GITHUB_ENV: "/tmp/x" })).toThrow(/not the local/);
    expect(h.registerSpy).not.toHaveBeenCalled();
  });

  it("refuses outside GitHub Actions and refuses a pre-set password", () => {
    const h = harness(() => ({ status: 0, stdout: goodOutput() }));
    expect(() => h.run({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321" })).toThrow(
      /GITHUB_ENV/,
    );
    expect(() => h.run({ ...ciEnv, RECRUITMENT_INTAKE_PASSWORD: "x".repeat(30) })).toThrow(
      /pre-set/,
    );
    expect(h.registerSpy).not.toHaveBeenCalled();
  });

  it("rejects incomplete, unexpected or mismatched registration output", () => {
    const missing = harness(() => ({
      status: 0,
      stdout: goodOutput().replace(/RECRUITMENT_MAINTENANCE_SECRET=.*\n/, ""),
    }));
    expect(() => missing.run()).toThrow(/missing RECRUITMENT_MAINTENANCE_SECRET/);
    const mismatch = harness(() => ({ status: 0, stdout: goodOutput("B".repeat(32)) }));
    expect(() => mismatch.run()).toThrow(/did not use the generated password/);
    expect(mismatch.appended).toEqual([]);
    expect(() => parseRegistrationOutput(`${goodOutput()}DATABASE_URL=postgres://x\n`)).toThrow(
      /unexpected registration output key/,
    );
    expect(() => parseRegistrationOutput("registered. Add these lines\n")).toThrow(
      /unexpected registration output line/,
    );
    expect(() =>
      parseRegistrationOutput(goodOutput().replace("local.chelth.test", "gmail.com")),
    ).toThrow(/local \.test address/);
  });

  it("never logs a credential value outside the mask commands", () => {
    const logs: string[] = [];
    registerRecruitmentIntakeForCi({
      env: ciEnv,
      register: (extra) => ({ status: 0, stdout: goodOutput(extra.RECRUITMENT_INTAKE_PASSWORD) }),
      appendEnv: () => undefined,
      out: (text) => {
        if (!text.startsWith("::add-mask::")) logs.push(text);
      },
      generate: () => PASSWORD,
    });
    expect(logs.join("")).not.toContain(PASSWORD);
    expect(logs.join("")).not.toContain(SECRET);
  });
});
