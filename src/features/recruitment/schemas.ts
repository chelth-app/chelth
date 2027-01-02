import { z } from "zod";

import {
  APPLICATION_STATUSES,
  COMPENSATION_PERIODS,
  EMPLOYMENT_TYPES,
  INTERVIEW_METHODS,
  INTERVIEW_OUTCOMES,
  JOB_STATUSES,
  OFFER_STATUSES,
  RECRUITMENT_DOCUMENT_CATEGORIES,
  SHIFT_PREFERENCES,
  SLUG_PATTERN,
} from "@/lib/domain/recruitment";
import { emailSchema } from "@/lib/validation";

const organisationId = z.uuid();
const applicationId = z.uuid();

/** Optional text from a form field: blank ⇒ undefined. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .regex(/^[^\p{Cc}]*$/u, "Remove unsupported characters.")
    .optional()
    .transform((value) => (value ? value : undefined));

const optionalMultiline = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .regex(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/, "Remove unsupported characters.")
    .optional()
    .transform((value) => (value ? value : undefined));

const requiredText = (min: number, max: number, message: string) =>
  z
    .string()
    .trim()
    .min(min, message)
    .max(max, `Use at most ${max} characters.`)
    .regex(/^[^\p{Cc}]*$/u, "Remove unsupported characters.");

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Use at least 2 characters.")
  .max(63, "Use at most 63 characters.")
  .regex(SLUG_PATTERN, "Use lowercase letters, numbers and single hyphens.");

const optionalDate = z
  .string()
  .optional()
  .transform((value) => (value ? value : undefined))
  .pipe(z.iso.date().optional());

const optionalMoney = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined))
  .pipe(
    z
      .string()
      .regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount such as 42 or 42.50.")
      .transform(Number)
      .optional(),
  );

const checkbox = z
  .union([z.literal("on"), z.literal("true"), z.literal("")])
  .optional()
  .transform((value) => value === "on" || value === "true");

// -----------------------------------------------------------------------------
// Staff
// -----------------------------------------------------------------------------
export const organisationOnlySchema = z.object({ organisationId });

export const savePageSchema = z.object({
  organisationId,
  publicSlug: slug,
  headline: optionalText(120),
  introduction: optionalMultiline(2000),
  accentColor: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value.toLowerCase() : undefined))
    .pipe(
      z
        .string()
        .regex(/^#[0-9a-f]{6}$/, "Use a hex colour such as #0f4c5c.")
        .optional(),
    ),
  contactEmail: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(emailSchema.optional()),
  contactPhone: optionalText(40),
  showContact: checkbox,
  privacyNotice: optionalMultiline(8000).refine(
    (value) => value === undefined || value.length >= 40,
    "Write at least 40 characters, or leave it empty.",
  ),
});

export const setPublishedSchema = z.object({
  organisationId,
  published: z.enum(["true", "false"]).transform((value) => value === "true"),
  /** Unpublishing: the number of accepting openings the administrator was shown. */
  confirmAffected: z.coerce.number().int().min(0).optional(),
});

export const saveRetentionSchema = z.object({
  organisationId,
  unsuccessfulDays: z.coerce.number().int().min(30).max(2555),
  draftDays: z.coerce.number().int().min(1).max(90),
});

export const saveFormSchema = z.object({
  organisationId,
  definition: z.string().max(70000),
});

export const saveJobSchema = z
  .object({
    organisationId,
    jobId: z
      .string()
      .optional()
      .transform((value) => (value ? value : undefined))
      .pipe(z.uuid().optional()),
    slug,
    title: requiredText(2, 120, "Give the opening a title."),
    disciplineKey: z
      .string()
      .optional()
      .transform((value) => (value ? value : undefined)),
    description: optionalMultiline(5000),
    requiredExperience: optionalMultiline(1000),
    qualifications: optionalMultiline(2000),
    locations: optionalText(300),
    compensationMin: optionalMoney,
    compensationMax: optionalMoney,
    compensationCurrency: z
      .string()
      .optional()
      .transform((value) => (value ? value : undefined))
      .pipe(
        z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
      ),
    compensationPeriod: z
      .string()
      .optional()
      .transform((value) => (value ? value : undefined))
      .pipe(z.enum(COMPENSATION_PERIODS).optional()),
    closesOn: optionalDate,
    employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(4),
    shiftPreferences: z.array(z.enum(SHIFT_PREFERENCES)).max(4),
  })
  .superRefine((job, ctx) => {
    const hasPay = job.compensationMin !== undefined || job.compensationMax !== undefined;
    if (hasPay && (!job.compensationCurrency || !job.compensationPeriod)) {
      ctx.addIssue({
        code: "custom",
        path: ["compensationPeriod"],
        message: "Choose a currency and period for the pay range.",
      });
    }
    if (
      job.compensationMin !== undefined &&
      job.compensationMax !== undefined &&
      job.compensationMin > job.compensationMax
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["compensationMax"],
        message: "The maximum must not be below the minimum.",
      });
    }
  });

export const setJobStatusSchema = z.object({
  organisationId,
  jobId: z.uuid(),
  status: z.enum(JOB_STATUSES),
  /** Publishing is confirmed explicitly in the publish dialog (P0-REC-UX2). */
  confirmPublish: z.literal("true").optional(),
});

export const transitionSchema = z.object({
  organisationId,
  applicationId,
  toStatus: z.enum(APPLICATION_STATUSES),
  reason: optionalMultiline(500),
  notifyApplicant: checkbox,
});

export const assignSchema = z.object({
  organisationId,
  applicationId,
  profileId: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(z.uuid().optional()),
});

export const addNoteSchema = z.object({
  organisationId,
  applicationId,
  body: z
    .string()
    .trim()
    .min(1, "Write a note.")
    .max(2000, "Use at most 2000 characters.")
    .regex(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/, "Remove unsupported characters."),
});

/** A wall-clock date + time in the chosen IANA timezone. */
const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Choose a date and time.");

export const scheduleInterviewSchema = z
  .object({
    organisationId,
    applicationId,
    startsAtLocal: localDateTime,
    timezone: z.string().min(1).max(64),
    durationMinutes: z.coerce.number().int().min(10).max(480),
    method: z.enum(INTERVIEW_METHODS),
    interviewerProfileId: z
      .string()
      .optional()
      .transform((value) => (value ? value : undefined))
      .pipe(z.uuid().optional()),
    location: optionalText(300),
    meetingUrl: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value ? value : undefined))
      .pipe(
        z
          .url({ protocol: /^https$/, error: "Use an https:// link." })
          .max(500)
          .optional(),
      ),
    internalNotes: optionalMultiline(2000),
    notifyApplicant: checkbox,
  })
  .superRefine((interview, ctx) => {
    if (interview.method === "video" && !interview.meetingUrl) {
      ctx.addIssue({ code: "custom", path: ["meetingUrl"], message: "Add the video call link." });
    }
    if (interview.method === "in_person" && !interview.location) {
      ctx.addIssue({ code: "custom", path: ["location"], message: "Add where the interview is." });
    }
  });

export const updateInterviewSchema = z.object({
  organisationId,
  applicationId,
  interviewId: z.uuid(),
  action: z.enum(["reschedule", "cancel", "complete", "no_show"]),
  startsAtLocal: localDateTime.optional().or(z.literal("").transform(() => undefined)),
  timezone: z.string().max(64).optional(),
  outcome: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(z.enum(INTERVIEW_OUTCOMES).optional()),
  outcomeNotes: optionalMultiline(2000),
  notifyApplicant: checkbox,
});

export const recordOfferSchema = z.object({
  organisationId,
  applicationId,
  disciplineKey: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined)),
  employmentType: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(z.enum(EMPLOYMENT_TYPES).optional()),
  expectedStartDate: optionalDate,
  conditions: optionalMultiline(2000),
  internalNotes: optionalMultiline(2000),
});

export const setOfferStatusSchema = z.object({
  organisationId,
  applicationId,
  offerId: z.uuid(),
  status: z.enum(OFFER_STATUSES).exclude(["proposed"]),
});

export const hireSchema = z.object({
  organisationId,
  applicationId,
  linkWorkerId: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .pipe(z.uuid().optional()),
});

export const applicationActionSchema = z.object({ organisationId, applicationId });

export const legalHoldSchema = z.object({
  organisationId,
  applicationId,
  hold: z.enum(["true", "false"]).transform((value) => value === "true"),
});

export const openDocumentSchema = z.object({
  organisationId,
  applicationId,
  documentId: z.uuid(),
});

/** Workspace list filters (all from the URL). */
export const applicationFiltersSchema = z.object({
  status: z.enum(APPLICATION_STATUSES).optional().catch(undefined),
  job: z
    .union([z.uuid(), z.literal("general")])
    .optional()
    .catch(undefined),
  role: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,40}$/)
    .optional()
    .catch(undefined),
  assigned: z
    .union([z.uuid(), z.literal("me"), z.literal("none")])
    .optional()
    .catch(undefined),
  q: z
    .string()
    .trim()
    .max(80)
    .transform((value) => value.replace(/[^\p{L}\p{N} @.'_-]/gu, "").trim())
    .optional()
    .catch(undefined),
  after: z
    .string()
    .regex(/^[0-9T:.+\-Z]{10,40}~[0-9a-f-]{36}$/)
    .optional()
    .catch(undefined),
});
export type ApplicationFilters = z.infer<typeof applicationFiltersSchema>;

// -----------------------------------------------------------------------------
// Public intake (applicant)
// -----------------------------------------------------------------------------
const personName = requiredText(1, 80, "Enter your name.");

export const intakeStartSchema = z.object({
  slug,
  jobSlug: slug.optional().or(z.literal("").transform(() => undefined)),
  email: emailSchema,
  firstName: personName,
  lastName: personName,
  /** Honeypot: humans leave it empty. */
  website: z.string().max(0).optional().or(z.literal("")),
  /** Milliseconds since the form rendered (signed by the server). */
  startedAt: z.string().regex(/^\d{10,16}\.[0-9a-f]{64}$/),
});

export const intakeVerifySchema = z.object({
  slug,
  jobSlug: slug.optional().or(z.literal("").transform(() => undefined)),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter the 6-digit code from the email."),
});

export const intakeDocumentStartSchema = z.object({
  slug,
  jobSlug: slug.optional(),
  category: z.enum(RECRUITMENT_DOCUMENT_CATEGORIES),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().max(120),
  sizeBytes: z.number().int().positive(),
});

export const intakeDocumentSchema = z.object({
  slug,
  jobSlug: slug.optional(),
  documentId: z.uuid(),
});

export const intakeSubmitSchema = z.object({
  slug,
  jobSlug: slug.optional(),
  submissionKey: z.uuid(),
  privacyNoticeVersion: z.number().int().min(1),
  consentVersion: z.number().int().min(1),
  acknowledged: z.literal(true, { error: "Confirm the statement to submit." }),
});

// -----------------------------------------------------------------------------
// Worker onboarding continuity (P0-E9-4A.3-R1)
// -----------------------------------------------------------------------------
const optionalIsoDate = z
  .string()
  .optional()
  .transform((value) => (value ? value : undefined))
  .pipe(
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date.")
      .optional(),
  );

export const confirmDetailsSchema = z.object({
  organisationId,
  applicationId,
  name: z.enum(["keep", "application"], { error: "Choose which name to use." }),
});

export const draftCredentialSchema = z.object({
  organisationId,
  applicationId,
  declaredIndex: z.coerce.number().int().min(0).max(49),
  /** Only when the declaration names no type: the worker's own choice. */
  credentialTypeKey: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,80}$/)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  jurisdictionCode: optionalText(10),
  credentialNumber: optionalText(100),
  issueDate: optionalIsoDate,
  expiryDate: optionalIsoDate,
  shareWithAgency: z
    .string()
    .optional()
    .transform((value) => value === "on"),
});

export const copyDocumentSchema = z.object({
  organisationId,
  applicationId,
  documentId: z.uuid(),
  versionId: z.uuid({ error: "Choose a credential." }),
});

export const removeLogoSchema = z.object({ organisationId });
