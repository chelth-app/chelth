/**
 * Shapes of the PUBLIC intake payloads (recruitment_intake_get_page and
 * recruitment_intake_get_application), validated before use. Shared by the
 * server pages and the client application flow; contains no secrets.
 */
import { z } from "zod";

import { EMPLOYMENT_TYPES, formDefinitionSchema } from "@/lib/domain/recruitment";

const nullableString = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

export const publicJobSchema = z.object({
  slug: z.string(),
  title: z.string(),
  discipline_key: nullableString,
  discipline_name: nullableString,
  employment_types: z.array(z.enum(EMPLOYMENT_TYPES)).default([]),
  locations: nullableString,
  shift_preferences: z.array(z.string()).default([]),
  closes_on: nullableString,
  description: nullableString,
  required_experience: nullableString,
  qualifications: nullableString,
  compensation_min: z.number().nullish(),
  compensation_max: z.number().nullish(),
  compensation_currency: nullableString,
  compensation_period: nullableString,
});
export type PublicJob = z.infer<typeof publicJobSchema>;

export const publicPageSchema = z.object({
  slug: z.string(),
  agency_name: z.string(),
  locale: z.string().nullish(),
  headline: nullableString,
  introduction: nullableString,
  accent_color: nullableString,
  logo_version: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .nullish(),
  contact_email: nullableString,
  contact_phone: nullableString,
  privacy_notice: nullableString,
  privacy_notice_version: z.number().int(),
  consent_version: z.number().int(),
  form_version: z.number().int(),
  form: formDefinitionSchema,
  jobs: z.array(publicJobSchema),
  job: publicJobSchema.nullish(),
  disciplines: z.array(z.object({ key: z.string(), name: z.string() })).default([]),
});
export type PublicPage = z.infer<typeof publicPageSchema>;

export const draftDocumentSchema = z.object({
  id: z.uuid(),
  category: z.enum(["resume", "cover_letter", "qualification", "certification"]),
  display_name: z.string(),
  mime_type: z.string(),
  size_bytes: z.number().int(),
  status: z.enum(["upload_pending", "scanning", "clean", "rejected"]),
});
export type DraftDocument = z.infer<typeof draftDocumentSchema>;

const jsonList = z.array(z.record(z.string(), z.unknown())).default([]);

export const draftSchema = z.object({
  submitted: z.literal(false),
  email: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  preferred_name: nullableString,
  phone: nullableString,
  city: nullableString,
  region: nullableString,
  postal_code: nullableString,
  country: nullableString,
  discipline_key: nullableString,
  other_role: nullableString,
  years_experience: z.number().int().nullish(),
  specialties: z.array(z.string()).default([]),
  care_settings: z.array(z.string()).default([]),
  professional_summary: nullableString,
  education: jsonList,
  employment_history: jsonList,
  declared_credentials: jsonList,
  professional_references: jsonList,
  employment_types: z.array(z.string()).default([]),
  preferred_days: z.array(z.string()).default([]),
  shift_times: z.array(z.string()).default([]),
  weekend_availability: z.boolean().nullish(),
  earliest_start_date: nullableString,
  preferred_locations: nullableString,
  travel_radius: z.number().int().nullish(),
  travel_radius_unit: nullableString,
  answers: z.record(z.string(), z.unknown()).default({}),
  documents: z.array(draftDocumentSchema).default([]),
  form: formDefinitionSchema,
  problem: nullableString,
});
export type Draft = z.infer<typeof draftSchema>;

export const INTAKE_SECTIONS = [
  "personal",
  "professional",
  "history",
  "availability",
  "questions",
] as const;
export type IntakeSection = (typeof INTAKE_SECTIONS)[number];

/** What the browser needs to resume: never another applicant's data. */
export type IntakeState =
  | { stage: "start" }
  | { stage: "verify"; maskedEmail: string | null; devCode?: string }
  | { stage: "form"; draft: Draft }
  | { stage: "submitted"; reference: string | null };

/** Readable explanation of a submission problem code from the database. */
export function problemLabel(problem: string | null): string | null {
  if (!problem) return null;
  if (problem === "document_incomplete") return "A file is still uploading. Wait for it to finish.";
  const [kind, detail] = problem.split(":");
  if (kind === "missing") {
    const labels: Record<string, string> = {
      city: "your city",
      country: "your country",
      phone: "your phone number",
      postal_code: "your postal code",
      region: "your region",
      role: "your professional role",
      years_experience: "your years of experience",
      education: "your education",
      employment: "your employment history",
      credentials: "your licenses or certifications",
      references: "your professional references",
      availability: "the type of work you want and your earliest start date",
      resume: "your résumé",
      cover_letter: "your cover letter",
    };
    return `Add ${labels[detail ?? ""] ?? "the missing information"}.`;
  }
  if (kind === "answer_required" || kind === "answer_missing")
    return "Answer every required question.";
  if (kind?.startsWith("answer")) return "Check your answers to the screening questions.";
  return "Some information is missing.";
}

export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"•".repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}
