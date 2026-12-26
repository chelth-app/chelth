#!/usr/bin/env node
/**
 * E2E certification check (P0-E9-4A.3-C1). Reads Playwright's JSON report and
 * fails unless the run actually executed and passed what it must:
 *
 *   node scripts/check-e2e-certification.mjs <playwright-report.json>
 *
 * Every test is judged by its outcome, not by counts:
 *   - failed, timed out, interrupted or flaky        → fail
 *   - did not run (status "skipped" although it was
 *     expected to pass: serial chain stopped, a
 *     beforeAll hook failed, run interrupted)        → fail
 *   - deliberately skipped (expectedStatus "skipped",
 *     e.g. device-specific test.skip)                → allowed, EXCEPT in
 *                                                      recruitment specs
 *   - report-level errors (a spec failed to load)    → fail
 *
 * Recruitment specs are every tests/e2e/recruitment*.spec.ts file, so new
 * recruitment specs are covered without editing this script. Each must pass
 * in EVERY configured project, and each project must execute at least
 * MIN_RECRUITMENT_TESTS_PER_PROJECT recruitment tests (guards against a
 * renamed, emptied or unloaded spec).
 *
 * Prints counts and test titles only; never environment values.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const RECRUITMENT_SPEC = /(^|\/)recruitment[^/]*\.spec\.ts$/;
export const MIN_RECRUITMENT_TESTS_PER_PROJECT = 4;

function* walk(suite, file) {
  const here = suite.file ?? file;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      yield { file: spec.file ?? here, title: spec.title, line: spec.line, test };
    }
  }
  for (const child of suite.suites ?? []) yield* walk(child, here);
}

/** "passed" | "deliberately-skipped" | "did-not-run" | "failed" | "flaky" */
export function outcomeOf(test) {
  const results = test.results ?? [];
  const last = results.at(-1);
  if (test.status === "flaky") return "flaky";
  if (test.status === "unexpected") return "failed";
  if (test.expectedStatus === "skipped") return "deliberately-skipped";
  if (!last || test.status === "skipped" || last.status === "skipped") return "did-not-run";
  if (last.status === "interrupted") return "did-not-run";
  if (test.status === "expected" && last.status === "passed") return "passed";
  return "failed";
}

/**
 * @param report Playwright JSON reporter output.
 * @param options.minRecruitmentPerProject defaults to MIN_RECRUITMENT_TESTS_PER_PROJECT.
 * @returns {{ ok: boolean, problems: string[], summary: object }}
 */
export function evaluateE2eCertification(report, options = {}) {
  const min = options.minRecruitmentPerProject ?? MIN_RECRUITMENT_TESTS_PER_PROJECT;
  const problems = [];
  const projects = (report?.config?.projects ?? []).map((project) => project.name);
  if (projects.length === 0) problems.push("the report lists no projects");
  for (const error of report?.errors ?? []) {
    problems.push(`report error: ${String(error?.message ?? error).split("\n")[0]}`);
  }

  const totals = { discovered: 0, passed: 0, failed: 0, flaky: 0, skipped: 0, didNotRun: 0 };
  const recruitment = Object.fromEntries(projects.map((name) => [name, 0]));

  for (const suite of report?.suites ?? []) {
    for (const { file, title, line, test } of walk(suite)) {
      totals.discovered += 1;
      const outcome = outcomeOf(test);
      const where = `[${test.projectName}] ${file}:${line} › ${title}`;
      const isRecruitment = RECRUITMENT_SPEC.test(file ?? "");
      if (outcome === "passed") totals.passed += 1;
      if (outcome === "failed") totals.failed += 1;
      if (outcome === "flaky") totals.flaky += 1;
      if (outcome === "deliberately-skipped") totals.skipped += 1;
      if (outcome === "did-not-run") totals.didNotRun += 1;

      if (outcome === "failed") problems.push(`failed: ${where}`);
      if (outcome === "flaky") problems.push(`flaky (passed only on retry): ${where}`);
      if (outcome === "did-not-run") problems.push(`did not run: ${where}`);
      if (isRecruitment && outcome === "deliberately-skipped") {
        problems.push(`recruitment test skipped: ${where}`);
      }
      if (isRecruitment && outcome === "passed") {
        recruitment[test.projectName] = (recruitment[test.projectName] ?? 0) + 1;
      }
    }
  }

  for (const name of projects) {
    if ((recruitment[name] ?? 0) < min) {
      problems.push(
        `project ${name} executed ${recruitment[name] ?? 0} passing recruitment tests (at least ${min} required)`,
      );
    }
  }

  return { ok: problems.length === 0, problems, summary: { totals, recruitment } };
}

function main(argv) {
  const path = argv[2];
  if (!path) {
    console.error("usage: node scripts/check-e2e-certification.mjs <playwright-report.json>");
    return 2;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`check-e2e-certification: cannot read ${path} (${error.code ?? error.name})`);
    return 1;
  }
  const { ok, problems, summary } = evaluateE2eCertification(report);
  const t = summary.totals;
  console.log(
    `E2E: ${t.discovered} discovered, ${t.passed} passed, ${t.failed} failed, ${t.flaky} flaky, ${t.skipped} deliberately skipped, ${t.didNotRun} did not run`,
  );
  for (const [name, count] of Object.entries(summary.recruitment)) {
    console.log(`recruitment [${name}]: ${count} passed`);
  }
  if (ok) {
    console.log("E2E certification: PASSED");
    return 0;
  }
  for (const problem of problems.slice(0, 50)) console.error(`  - ${problem}`);
  if (problems.length > 50) console.error(`  … and ${problems.length - 50} more`);
  console.error(`E2E certification: FAILED (${problems.length} problem(s))`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv);
}
