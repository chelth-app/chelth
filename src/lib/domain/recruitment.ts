/**
 * Recruitment vocabulary (P0-E9-4A.3). Mirrors the database enums and rules in
 * supabase/migrations/20261020100000…100300; the database is authoritative and
 * re-checks everything. Display labels are American English source copy; the
 * locale-specific vocabulary (résumé / CV, ZIP code / postcode, state /
 * county) comes from recruitmentTerms().
 */
import { z } from "zod";

import type { StatusTone } from "@/components/ui/status-chip";
import type { SupportedLocale } from "@/lib/i18n/terminology";

// -----------------------------------------------------------------------------
// Application pipeline
// -----------------------------------------------------------------------------
/** Statuses staff can see (`draft` is the applicant's unsubmitted form). */
export const APPLICATION_STATUSES = [
  "new",
  "under_review",
  "shortlisted",
  "interview",
  "conditional_offer",
  "hired",
  "rejected",
  "withdrawn",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export function isApplicationStatus(value: unknown): value is ApplicationStatus {
  return typeof value === "string" && (APPLICATION_STATUSES as readonly string[]).includes(value);
}

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  new: "New",
  under_review: "Under review",
  shortlisted: "Shortlisted",
  interview: "Interview",
  conditional_offer: "Conditional offer",
  hired: "Hired",
  rejected: "Not progressing",
  withdrawn: "Withdrawn",
};

export const APPLICATION_STATUS_TONES: Record<ApplicationStatus, StatusTone> = {
  new: "info",
  under_review: "neutral",
  shortlisted: "attention",
  interview: "attention",
  conditional_offer: "warning",
  hired: "success",
  rejected: "danger",
  withdrawn: "neutral",
};

/**
 * Transitions a recruiter can choose (the database trigger is authoritative).
 * `hired` is reachable only through the hire operation; reopening
 * (rejected / withdrawn → under review) requires a reason.
 */
const MANUAL_TRANSITIONS: Record<ApplicationStatus, readonly ApplicationStatus[]> = {
  new: ["under_review", "shortlisted", "rejected", "withdrawn"],
  under_review: ["shortlisted", "rejected", "withdrawn"],
  shortlisted: ["under_review", "interview", "conditional_offer", "rejected", "withdrawn"],
  interview: ["shortlisted", "conditional_offer", "rejected", "withdrawn"],
  conditional_offer: ["interview", "rejected", "withdrawn"],
  hired: [],
  rejected: ["under_review"],
  withdrawn: ["under_review"],
};

export function nextStatuses(status: ApplicationStatus): readonly ApplicationStatus[] {
  return MANUAL_TRANSITIONS[status];
}

export function isReopen(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return (from === "rejected" || from === "withdrawn") && to === "under_review";
}

export const HIREABLE_STATUSES: readonly ApplicationStatus[] = [
  "shortlisted",
  "interview",
  "conditional_offer",
];

export const TERMINAL_STATUSES: readonly ApplicationStatus[] = ["hired", "rejected", "withdrawn"];

/** Action wording for a transition button. */
export const TRANSITION_ACTION_LABELS: Record<ApplicationStatus, string> = {
  new: "Mark as new",
  under_review: "Move to review",
  shortlisted: "Shortlist",
  interview: "Move to interview",
  conditional_offer: "Move to conditional offer",
  hired: "Hire",
  rejected: "Mark not progressing",
  withdrawn: "Mark withdrawn",
};

export const APPLICATION_EVENT_LABELS: Record<string, string> = {
  submitted: "Application submitted",
  status_changed: "Status changed",
  assigned: "Recruiter assigned",
  interview_scheduled: "Interview scheduled",
  interview_updated: "Interview updated",
  offer_recorded: "Conditional offer recorded",
  offer_updated: "Conditional offer updated",
  hired: "Hired: worker invitation sent",
  linked_worker: "Linked to an existing worker",
  worker_record_linked: "Invitation accepted: worker record created",
  invitation_resent: "Worker invitation resent",
  anonymised: "Applicant data deleted",
  legal_hold_changed: "Legal hold changed",
  applicant_updated: "Applicant updated their application",
  worker_details_confirmed: "Worker confirmed their details",
  credential_drafted: "Worker added a declared credential as a draft",
  document_reused: "Worker attached an application document to a credential",
};

// -----------------------------------------------------------------------------
// Job openings
// -----------------------------------------------------------------------------
export const JOB_STATUSES = ["draft", "published", "closed", "archived"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  draft: "Draft",
  published: "Published",
  closed: "Closed",
  archived: "Archived",
};

export const JOB_STATUS_TONES: Record<JobStatus, StatusTone> = {
  draft: "neutral",
  published: "success",
  closed: "warning",
  archived: "neutral",
};

/** Job lifecycle (mirrors internal.recruitment_job_transition). */
export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  draft: ["published", "archived"],
  published: ["closed", "archived"],
  closed: ["published", "archived"],
  archived: [],
};

export const JOB_TRANSITION_LABELS: Record<JobStatus, string> = {
  draft: "Move to draft",
  published: "Publish",
  closed: "Close",
  archived: "Archive",
};

// -----------------------------------------------------------------------------
// Publishing readiness (P0-REC-UX2)
// -----------------------------------------------------------------------------
/**
 * Whether the closing date still allows applications. Mirrors
 * internal.recruitment_job_accepting: the closing day is honoured to its end
 * anywhere (UTC−12), i.e. until 12:00 UTC on the following day.
 */
export function closingDateAllows(closesOn: string | null, now: Date = new Date()): boolean {
  if (!closesOn) return true;
  const [year, month, day] = closesOn.split("-").map(Number);
  if (!year || !month || !day) return false;
  return now.getTime() < Date.UTC(year, month - 1, day + 1, 12);
}

/**
 * What an applicant following the opening's link actually experiences,
 * derived from the lifecycle status and the page — never stored.
 */
export const OPENING_AVAILABILITIES = [
  "draft",
  "accepting",
  "paused",
  "closed",
  "archived",
] as const;
export type OpeningAvailability = (typeof OPENING_AVAILABILITIES)[number];

export const OPENING_AVAILABILITY_LABELS: Record<OpeningAvailability, string> = {
  draft: "Draft",
  accepting: "Accepting applications",
  paused: "Applications paused",
  closed: "Closed",
  archived: "Archived",
};

export const OPENING_AVAILABILITY_TONES: Record<OpeningAvailability, StatusTone> = {
  draft: "neutral",
  accepting: "success",
  paused: "warning",
  closed: "neutral",
  archived: "neutral",
};

export function openingAvailability(
  job: { status: JobStatus; closes_on: string | null },
  pagePublished: boolean,
  now: Date = new Date(),
): OpeningAvailability {
  if (job.status === "draft") return "draft";
  if (job.status === "archived") return "archived";
  if (job.status === "closed" || !closingDateAllows(job.closes_on, now)) return "closed";
  return pagePublished ? "accepting" : "paused";
}

/** Why an opening cannot be published yet (the server enforces the same). */
export type PublishBlocker =
  "page_not_configured" | "page_not_published" | "form_not_ready" | "closing_date_passed";

export function openingPublishBlockers(input: {
  page: { is_published: boolean; privacy_notice: string | null } | null;
  formReady: boolean;
  closesOn: string | null;
  today: string;
}): PublishBlocker[] {
  const blockers: PublishBlocker[] = [];
  if (!input.page || (!input.page.is_published && !input.page.privacy_notice)) {
    blockers.push("page_not_configured");
  }
  if (!input.page?.is_published) blockers.push("page_not_published");
  if (!input.formReady) blockers.push("form_not_ready");
  if (input.closesOn && input.closesOn < input.today) blockers.push("closing_date_passed");
  return blockers;
}

export type ReadinessStep = "form" | "page_configured" | "page_published" | "opening_accepting";

export const READINESS_STEP_LABELS: Record<ReadinessStep, string> = {
  form: "Application form configured and ready",
  page_configured: "Application page configured",
  page_published: "Application page published",
  opening_accepting: "First opening published and accepting applications",
};

/**
 * First-time setup checklist, from persisted state only. `completedOnce`
 * (the page and an opening have each been published at some point) keeps the
 * checklist hidden afterwards; later problems surface as warnings instead.
 */
export function recruitmentReadiness(input: {
  formReady: boolean;
  page: { is_published: boolean; privacy_notice: string | null; published_at: string | null };
  jobs: { status: JobStatus; closes_on: string | null; published_at: string | null }[];
  now?: Date;
}): { steps: { key: ReadinessStep; done: boolean }[]; complete: boolean; completedOnce: boolean } {
  const accepting = input.jobs.some(
    (job) => openingAvailability(job, input.page.is_published, input.now) === "accepting",
  );
  const steps: { key: ReadinessStep; done: boolean }[] = [
    { key: "form", done: input.formReady },
    { key: "page_configured", done: Boolean(input.page.privacy_notice) },
    { key: "page_published", done: input.page.is_published },
    { key: "opening_accepting", done: accepting },
  ];
  const complete = steps.every((step) => step.done);
  const completedOnce =
    complete ||
    (input.page.published_at !== null && input.jobs.some((job) => job.published_at !== null));
  return { steps, complete, completedOnce };
}

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "per_diem", "contract"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  per_diem: "Per diem",
  contract: "Contract",
};

export const COMPENSATION_PERIODS = ["hour", "year"] as const;
export type CompensationPeriod = (typeof COMPENSATION_PERIODS)[number];
export const COMPENSATION_PERIOD_LABELS: Record<CompensationPeriod, string> = {
  hour: "per hour",
  year: "per year",
};

/** Applicant shift times (application.shift_times). */
export const SHIFT_TIMES = ["day", "evening", "night"] as const;
/** Job opening shift patterns (job.shift_preferences) also include weekends. */
export const SHIFT_PREFERENCES = ["day", "evening", "night", "weekend"] as const;
export const SHIFT_PREFERENCE_LABELS: Record<(typeof SHIFT_PREFERENCES)[number], string> = {
  day: "Days",
  evening: "Evenings",
  night: "Nights",
  weekend: "Weekends",
};

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const WEEKDAY_LABELS: Record<(typeof WEEKDAYS)[number], string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

export const CARE_SETTINGS = [
  "hospital",
  "long_term_care",
  "home_care",
  "clinic",
  "behavioral_health",
  "rehabilitation",
  "hospice",
  "school",
  "other",
] as const;
export const CARE_SETTING_LABELS: Record<(typeof CARE_SETTINGS)[number], string> = {
  hospital: "Hospital",
  long_term_care: "Long-term care",
  home_care: "Home care",
  clinic: "Clinic",
  behavioral_health: "Behavioral health",
  rehabilitation: "Rehabilitation",
  hospice: "Hospice",
  school: "School",
  other: "Other",
};

// -----------------------------------------------------------------------------
// Interviews and offers
// -----------------------------------------------------------------------------
export const INTERVIEW_STATUSES = [
  "scheduled",
  "rescheduled",
  "completed",
  "cancelled",
  "no_show",
] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];
export const INTERVIEW_STATUS_LABELS: Record<InterviewStatus, string> = {
  scheduled: "Scheduled",
  rescheduled: "Rescheduled",
  completed: "Completed",
  cancelled: "Canceled",
  no_show: "No show",
};
export const INTERVIEW_STATUS_TONES: Record<InterviewStatus, StatusTone> = {
  scheduled: "info",
  rescheduled: "info",
  completed: "success",
  cancelled: "neutral",
  no_show: "danger",
};

export const INTERVIEW_METHODS = ["in_person", "phone", "video"] as const;
export type InterviewMethod = (typeof INTERVIEW_METHODS)[number];
export const INTERVIEW_METHOD_LABELS: Record<InterviewMethod, string> = {
  in_person: "In person",
  phone: "Phone",
  video: "Video call",
};

export const INTERVIEW_OUTCOMES = ["advance", "hold", "not_progressing"] as const;
export type InterviewOutcome = (typeof INTERVIEW_OUTCOMES)[number];
export const INTERVIEW_OUTCOME_LABELS: Record<InterviewOutcome, string> = {
  advance: "Advance",
  hold: "Hold",
  not_progressing: "Not progressing",
};

export const OFFER_STATUSES = ["proposed", "accepted", "declined", "withdrawn"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  proposed: "Proposed",
  accepted: "Accepted",
  declined: "Declined",
  withdrawn: "Withdrawn",
};
export const OFFER_STATUS_TONES: Record<OfferStatus, StatusTone> = {
  proposed: "info",
  accepted: "success",
  declined: "neutral",
  withdrawn: "neutral",
};

// -----------------------------------------------------------------------------
// Applicant documents
// -----------------------------------------------------------------------------
export const RECRUITMENT_DOCUMENT_BUCKET = "recruitment-documents";
export const MAX_RECRUITMENT_DOCUMENT_BYTES = 10 * 1024 * 1024;

export const RECRUITMENT_DOCUMENT_CATEGORIES = [
  "resume",
  "cover_letter",
  "qualification",
  "certification",
] as const;
export type RecruitmentDocumentCategory = (typeof RECRUITMENT_DOCUMENT_CATEGORIES)[number];

export const RECRUITMENT_DOCUMENT_TYPES = {
  "application/pdf": { extensions: ["pdf"], label: "PDF" },
  "image/jpeg": { extensions: ["jpg", "jpeg"], label: "JPEG" },
  "image/png": { extensions: ["png"], label: "PNG" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    extensions: ["docx"],
    label: "Word",
  },
} as const;
export type RecruitmentDocumentMimeType = keyof typeof RECRUITMENT_DOCUMENT_TYPES;

export function isRecruitmentDocumentMimeType(value: string): value is RecruitmentDocumentMimeType {
  return Object.hasOwn(RECRUITMENT_DOCUMENT_TYPES, value);
}

/** Picks the allowed type from the file name and declared type (both must agree). */
export function recruitmentDocumentTypeOf(
  fileName: string,
  declaredType: string,
): RecruitmentDocumentMimeType | null {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  const fromExtension = (
    Object.keys(RECRUITMENT_DOCUMENT_TYPES) as RecruitmentDocumentMimeType[]
  ).find((type) =>
    (RECRUITMENT_DOCUMENT_TYPES[type].extensions as readonly string[]).includes(extension),
  );
  if (!fromExtension) return null;
  const declared = declaredType.trim().toLowerCase();
  if (declared === "" || declared === "application/octet-stream") return fromExtension;
  if (declared === "image/jpg") return fromExtension === "image/jpeg" ? fromExtension : null;
  return declared === fromExtension ? fromExtension : null;
}

/**
 * Magic-byte check of the STORED content (server-side). A .docx is a ZIP
 * package; it must also name the Word main part, so another ZIP renamed to
 * .docx is refused. The malware scan still runs on every accepted file.
 */
export function recruitmentContentMatches(
  bytes: Uint8Array,
  mimeType: RecruitmentDocumentMimeType,
): boolean {
  const startsWith = (signature: number[]) =>
    signature.every((byte, index) => bytes[index] === byte);
  switch (mimeType) {
    case "application/pdf":
      return startsWith([0x25, 0x50, 0x44, 0x46, 0x2d]);
    case "image/png":
      return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith([0xff, 0xd8, 0xff]);
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
      if (!startsWith([0x50, 0x4b, 0x03, 0x04])) return false;
      const head = new TextDecoder("latin1").decode(
        bytes.subarray(0, Math.min(bytes.length, 65536)),
      );
      return head.includes("[Content_Types].xml") && head.includes("word/");
    }
  }
}

// -----------------------------------------------------------------------------
// Form definition (mirrors internal.recruitment_form_definition_valid)
// -----------------------------------------------------------------------------
const sectionMode = z.enum(["required", "optional", "off"]);
const fieldMode = z.enum(["required", "optional", "off"]);

export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "yes_no",
  "single_select",
  "multi_select",
  "number",
  "date",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  short_text: "Short answer",
  long_text: "Paragraph",
  yes_no: "Yes / no",
  single_select: "Single choice",
  multi_select: "Multiple choice",
  number: "Number",
  date: "Date",
};

const plainText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Remove control characters.");

export const formQuestionSchema = z
  .object({
    key: z.string().regex(/^q_[a-z0-9]{4,16}$/),
    type: z.enum(QUESTION_TYPES),
    label: plainText(2, 200),
    help: plainText(1, 300).optional(),
    required: z.boolean(),
    options: z.array(plainText(1, 120)).min(2).max(20).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .strict()
  .superRefine((question, ctx) => {
    const selects = question.type === "single_select" || question.type === "multi_select";
    if (selects && !question.options)
      ctx.addIssue({ code: "custom", path: ["options"], message: "Add at least two options." });
    if (!selects && question.options)
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "Only choice questions have options.",
      });
    if (question.options && new Set(question.options).size !== question.options.length)
      ctx.addIssue({ code: "custom", path: ["options"], message: "Options must be different." });
    if (question.type !== "number" && (question.min !== undefined || question.max !== undefined))
      ctx.addIssue({
        code: "custom",
        path: ["min"],
        message: "Only number questions have limits.",
      });
    if (question.min !== undefined && question.max !== undefined && question.min > question.max)
      ctx.addIssue({
        code: "custom",
        path: ["max"],
        message: "Maximum must not be below minimum.",
      });
  });
export type FormQuestion = z.infer<typeof formQuestionSchema>;

export const formDefinitionSchema = z
  .object({
    schema: z.literal(1),
    intro: plainText(1, 1000).optional(),
    confirmation: plainText(1, 1000).optional(),
    sections: z
      .object({
        education: sectionMode,
        employment: sectionMode,
        credentials: sectionMode,
        references: sectionMode,
        availability: sectionMode,
        cover_letter: sectionMode,
        resume: z.enum(["required", "optional"]),
      })
      .strict(),
    fields: z
      .object({
        preferred_name: z.enum(["optional", "off"]),
        phone: z.enum(["required", "optional"]),
        postal_code: fieldMode,
        region: fieldMode,
        summary: z.enum(["optional", "off"]),
        travel_radius: z.enum(["optional", "off"]),
      })
      .strict(),
    references_min: z.number().int().min(0).max(3),
    questions: z.array(formQuestionSchema).max(20),
  })
  .strict()
  .superRefine((definition, ctx) => {
    const keys = definition.questions.map((question) => question.key);
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({
        code: "custom",
        path: ["questions"],
        message: "Question keys must be unique.",
      });
  });
export type FormDefinition = z.infer<typeof formDefinitionSchema>;

export const SECTION_LABELS: Record<keyof FormDefinition["sections"], string> = {
  education: "Education",
  employment: "Employment history",
  credentials: "Licenses and certifications",
  references: "Professional references",
  availability: "Availability",
  cover_letter: "Cover letter",
  resume: "Résumé",
};

export const FIELD_LABELS: Record<keyof FormDefinition["fields"], string> = {
  preferred_name: "Preferred name",
  phone: "Phone number",
  postal_code: "ZIP code",
  region: "State",
  summary: "Professional summary",
  travel_radius: "Travel distance",
};

export const MODE_LABELS = {
  required: "Required",
  optional: "Optional",
  off: "Not asked",
} as const;

export function newQuestionKey(random: () => number = Math.random): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let key = "q_";
  for (let index = 0; index < 8; index += 1)
    key += alphabet[Math.floor(random() * alphabet.length)];
  return key;
}

// -----------------------------------------------------------------------------
// Locale vocabulary (US / UK). Spelling is handled by localizeTerms; these are
// different WORDS for the same thing.
// -----------------------------------------------------------------------------
export type RecruitmentTerms = {
  resume: string;
  resumeLower: string;
  postalCode: string;
  region: string;
  phoneExample: string;
  postalCodeExample: string;
  distanceUnit: "mi" | "km";
  /** "License" / "Licence" (noun: a professional credential). */
  license: string;
  /** "Licenses" / "Licences". */
  licenses: string;
  /** "licenses" / "licences" (mid-sentence). */
  licensesLower: string;
};

const RECRUITMENT_TERMS: Record<SupportedLocale, RecruitmentTerms> = {
  "en-US": {
    resume: "Résumé",
    resumeLower: "résumé",
    postalCode: "ZIP code",
    region: "State",
    phoneExample: "(555) 010-0100",
    postalCodeExample: "78701",
    distanceUnit: "mi",
    license: "License",
    licenses: "Licenses",
    licensesLower: "licenses",
  },
  "en-GB": {
    resume: "CV",
    resumeLower: "CV",
    postalCode: "Postcode",
    region: "County",
    phoneExample: "07700 900123",
    postalCodeExample: "SW1A 1AA",
    distanceUnit: "km",
    license: "Licence",
    licenses: "Licences",
    licensesLower: "licences",
  },
};

export function recruitmentTerms(locale: SupportedLocale | null | undefined): RecruitmentTerms {
  return RECRUITMENT_TERMS[locale === "en-GB" ? "en-GB" : "en-US"];
}

export function documentCategoryLabel(
  category: RecruitmentDocumentCategory,
  terms: RecruitmentTerms,
): string {
  switch (category) {
    case "resume":
      return terms.resume;
    case "cover_letter":
      return "Cover letter";
    case "qualification":
      return "Qualification";
    case "certification":
      return "Certification";
  }
}

// -----------------------------------------------------------------------------
// Slugs
// -----------------------------------------------------------------------------
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
}

/** Accent colours must keep white text at >= 4.5:1 (mirrors internal.recruitment_accent_ok). */
export function accentColorIsAccessible(hex: string): boolean {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return false;
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance <= 0.18333;
}
