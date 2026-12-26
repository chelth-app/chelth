/**
 * Whether the recruitment E2E specs may run, must be skipped, or must fail
 * (P0-E9-4A.3-C1). Pure: decided from the environment only.
 *
 * The specs need the local recruitment intake principal in the server env
 * (RECRUITMENT_INTAKE_EMAIL + RECRUITMENT_INTAKE_PASSWORD).
 *
 * - Configured: run.
 * - Half configured (one of the two set): fail, in every mode. That is a
 *   misconfiguration, never an intentional opt-out.
 * - Not configured, certification mode (CI, or RECRUITMENT_E2E_REQUIRED=1):
 *   fail. A run that skips recruitment must never look like a pass.
 * - Not configured, local developer run: skip, as before.
 *
 * Reasons name variables only; they never contain values.
 */
export type RecruitmentIntakeGate =
  { mode: "run" } | { mode: "skip"; reason: string } | { mode: "fail"; reason: string };

type Env = Readonly<Record<string, string | undefined>>;

const present = (value: string | undefined) => typeof value === "string" && value.trim() !== "";

export function isRecruitmentCertification(env: Env): boolean {
  return env.RECRUITMENT_E2E_REQUIRED === "1" || present(env.CI);
}

export function recruitmentIntakeGate(env: Env): RecruitmentIntakeGate {
  const email = present(env.RECRUITMENT_INTAKE_EMAIL);
  const password = present(env.RECRUITMENT_INTAKE_PASSWORD);
  if (email && password) return { mode: "run" };
  if (email !== password) {
    return {
      mode: "fail",
      reason: `recruitment intake is half configured: ${
        email ? "RECRUITMENT_INTAKE_PASSWORD" : "RECRUITMENT_INTAKE_EMAIL"
      } is missing`,
    };
  }
  if (isRecruitmentCertification(env)) {
    return {
      mode: "fail",
      reason:
        "recruitment E2E certification requires RECRUITMENT_INTAKE_EMAIL and RECRUITMENT_INTAKE_PASSWORD (register the local intake principal: node scripts/ci-recruitment-intake.mjs in CI, npm run dev:recruitment-intake locally)",
    };
  }
  return {
    mode: "skip",
    reason: "the recruitment intake principal is not configured for this server",
  };
}
