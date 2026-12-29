/** Types for scripts/check-e2e-certification.mjs (used by its unit tests). */
export const RECRUITMENT_SPEC: RegExp;
export const MIN_RECRUITMENT_TESTS_PER_PROJECT: number;

export type ReportTest = {
  projectName: string;
  status: "expected" | "unexpected" | "flaky" | "skipped";
  expectedStatus: "passed" | "failed" | "skipped" | "timedOut" | "interrupted";
  annotations?: { type: string; description?: string }[];
  results?: { status: "passed" | "failed" | "timedOut" | "skipped" | "interrupted" }[];
};
export type ReportSuite = {
  title?: string;
  file?: string;
  specs?: { title: string; file?: string; line?: number; tests: ReportTest[] }[];
  suites?: ReportSuite[];
};
export type PlaywrightJsonReport = {
  config: { projects: { name: string }[] };
  suites: ReportSuite[];
  errors?: { message?: string }[];
};

export type TestOutcome = "passed" | "deliberately-skipped" | "did-not-run" | "failed" | "flaky";
export function outcomeOf(test: ReportTest): TestOutcome;

export function evaluateE2eCertification(
  report: PlaywrightJsonReport,
  options?: { minRecruitmentPerProject?: number },
): {
  ok: boolean;
  problems: string[];
  summary: {
    totals: {
      discovered: number;
      passed: number;
      failed: number;
      flaky: number;
      skipped: number;
      didNotRun: number;
    };
    recruitment: Record<string, number>;
  };
};
