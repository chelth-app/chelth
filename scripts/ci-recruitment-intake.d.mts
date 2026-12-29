/** Types for scripts/ci-recruitment-intake.mjs (used by its unit tests). */
export type RegistrationValues = {
  RECRUITMENT_INTAKE_EMAIL: string;
  RECRUITMENT_INTAKE_PASSWORD: string;
  RECRUITMENT_MAINTENANCE_SECRET: string;
};

export function parseRegistrationOutput(stdout: string): RegistrationValues;

export function registerRecruitmentIntakeForCi(deps: {
  env: Readonly<Record<string, string | undefined>>;
  register: (extraEnv: { RECRUITMENT_INTAKE_PASSWORD: string }) => {
    status: number | null;
    stdout: string;
  };
  appendEnv: (text: string) => void;
  out: (text: string) => void;
  generate?: () => string;
}): void;
