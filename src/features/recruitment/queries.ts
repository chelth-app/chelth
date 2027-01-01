import "server-only";

import { requireAuthIdentity } from "@/lib/auth/session";
import {
  type ApplicationStatus,
  type FormDefinition,
  formDefinitionSchema,
  type InterviewMethod,
  type InterviewOutcome,
  type InterviewStatus,
  type JobStatus,
  type OfferStatus,
  type RecruitmentDocumentCategory,
} from "@/lib/domain/recruitment";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database.types";

import type { ApplicationFilters } from "./schemas";

/* All reads run as the signed-in user; RLS (recruitment.view and friends) decides visibility. */

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];

export type RecruitmentPage = Row<"recruitment_pages">;
export type JobOpening = Row<"recruitment_job_openings">;
export type ApplicationRow = Row<"recruitment_applications">;
export type InterviewRow = Row<"recruitment_interviews">;
export type OfferRow = Row<"recruitment_offers">;
export type ApplicationDocumentRow = Row<"recruitment_application_documents">;

export type FormVersion = {
  id: string;
  version: number;
  createdAt: string;
  definition: FormDefinition;
};

export type TeamMember = { profileId: string; displayName: string | null };

export async function getRecruitmentPage(organisationId: string): Promise<RecruitmentPage | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_pages")
    .select("*")
    .eq("organisation_id", organisationId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function getLatestForm(organisationId: string): Promise<FormVersion | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_form_versions")
    .select("id, version, created_at, definition")
    .eq("organisation_id", organisationId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const parsed = formDefinitionSchema.safeParse(data.definition);
  if (!parsed.success) return null;
  return {
    id: data.id,
    version: data.version,
    createdAt: data.created_at,
    definition: parsed.data,
  };
}

export async function listFormVersions(
  organisationId: string,
): Promise<{ version: number; createdAt: string; questions: number }[]> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_form_versions")
    .select("version, created_at, definition")
    .eq("organisation_id", organisationId)
    .order("version", { ascending: false })
    .limit(20);
  if (error) throw error;
  return data.map((row) => ({
    version: row.version,
    createdAt: row.created_at,
    questions: Array.isArray((row.definition as { questions?: unknown }).questions)
      ? ((row.definition as { questions: unknown[] }).questions.length ?? 0)
      : 0,
  }));
}

export async function listJobs(
  organisationId: string,
  options: { status?: JobStatus; includeArchived?: boolean } = {},
): Promise<(JobOpening & { applicationCount: number })[]> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from("recruitment_job_openings")
    .select("*")
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (options.status) query = query.eq("status", options.status);
  else if (!options.includeArchived) query = query.neq("status", "archived");
  const { data, error } = await query;
  if (error) throw error;

  const counts = await Promise.all(
    data.map(async (job) => {
      const { count } = await supabase
        .from("recruitment_applications")
        .select("id", { count: "exact", head: true })
        .eq("organisation_id", organisationId)
        .eq("job_opening_id", job.id);
      return count ?? 0;
    }),
  );
  return data.map((job, index) => ({ ...job, applicationCount: counts[index] ?? 0 }));
}

/** Lifecycle facts of every non-archived opening, for readiness and availability (P0-REC-UX2). */
export async function listOpeningStates(
  organisationId: string,
): Promise<Pick<JobOpening, "id" | "slug" | "status" | "closes_on" | "published_at">[]> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_job_openings")
    .select("id, slug, status, closes_on, published_at")
    .eq("organisation_id", organisationId)
    .neq("status", "archived")
    .limit(500);
  if (error) throw error;
  return data;
}

export async function getJob(organisationId: string, jobId: string): Promise<JobOpening | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_job_openings")
    .select("*")
    .eq("organisation_id", organisationId)
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function listTeam(organisationId: string): Promise<TeamMember[]> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_list_team", {
    p_organisation_id: organisationId,
  });
  if (error) throw error;
  return data.map((row) => ({ profileId: row.profile_id, displayName: row.display_name }));
}

// -----------------------------------------------------------------------------
// Applications (server-side filters + keyset pagination)
// -----------------------------------------------------------------------------
export const APPLICATIONS_PAGE_SIZE = 25;

export type ApplicationListItem = {
  id: string;
  reference: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  email: string;
  status: ApplicationStatus;
  submittedAt: string;
  lastActivityAt: string;
  disciplineKey: string | null;
  otherRole: string | null;
  yearsExperience: number | null;
  city: string | null;
  region: string | null;
  jobOpeningId: string | null;
  jobTitle: string | null;
  assignedRecruiterProfileId: string | null;
  anonymised: boolean;
};

const LIST_COLUMNS =
  "id, reference, first_name, last_name, preferred_name, email, status, submitted_at, last_activity_at, discipline_key, other_role, years_experience, city, region, job_opening_id, assigned_recruiter_profile_id, anonymised_at, job:recruitment_job_openings(title)";

type ListRow = {
  id: string;
  reference: string;
  first_name: string;
  last_name: string;
  preferred_name: string | null;
  email: string;
  status: ApplicationStatus;
  submitted_at: string | null;
  last_activity_at: string;
  discipline_key: string | null;
  other_role: string | null;
  years_experience: number | null;
  city: string | null;
  region: string | null;
  job_opening_id: string | null;
  assigned_recruiter_profile_id: string | null;
  anonymised_at: string | null;
  job: { title: string } | null;
};

function toListItem(row: ListRow): ApplicationListItem {
  return {
    id: row.id,
    reference: row.reference,
    firstName: row.first_name,
    lastName: row.last_name,
    preferredName: row.preferred_name,
    email: row.email,
    status: row.status,
    submittedAt: row.submitted_at ?? row.last_activity_at,
    lastActivityAt: row.last_activity_at,
    disciplineKey: row.discipline_key,
    otherRole: row.other_role,
    yearsExperience: row.years_experience,
    city: row.city,
    region: row.region,
    jobOpeningId: row.job_opening_id,
    jobTitle: row.job?.title ?? null,
    assignedRecruiterProfileId: row.assigned_recruiter_profile_id,
    anonymised: row.anonymised_at !== null,
  };
}

export type ApplicationPage = {
  items: ApplicationListItem[];
  total: number;
  nextCursor: string | null;
};

export async function listApplications(
  organisationId: string,
  filters: ApplicationFilters,
): Promise<ApplicationPage> {
  const identity = await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from("recruitment_applications")
    .select(LIST_COLUMNS, { count: "exact" })
    .eq("organisation_id", organisationId)
    .neq("status", "draft")
    .order("submitted_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(APPLICATIONS_PAGE_SIZE + 1);

  if (filters.status) query = query.eq("status", filters.status);
  if (filters.job === "general") query = query.is("job_opening_id", null);
  else if (filters.job) query = query.eq("job_opening_id", filters.job);
  if (filters.role) query = query.eq("discipline_key", filters.role);
  if (filters.assigned === "me") query = query.eq("assigned_recruiter_profile_id", identity.userId);
  else if (filters.assigned === "none") query = query.is("assigned_recruiter_profile_id", null);
  else if (filters.assigned) query = query.eq("assigned_recruiter_profile_id", filters.assigned);
  if (filters.q) {
    // Sanitised in the schema to letters, numbers, space, @ . ' _ - : no
    // PostgREST filter syntax can be injected.
    const term = `%${filters.q.replace(/[%_]/g, (c) => `\\${c}`)}%`;
    query = query.or(
      ["first_name", "last_name", "email", "reference"].map((c) => `${c}.ilike.${term}`).join(","),
    );
  }
  if (filters.after) {
    const [submittedAt, id] = filters.after.split("~");
    query = query.or(
      `submitted_at.lt."${submittedAt}",and(submitted_at.eq."${submittedAt}",id.lt.${id})`,
    );
  }

  const { data, error, count } = await query.overrideTypes<ListRow[], { merge: false }>();
  if (error) throw error;
  const rows = data.slice(0, APPLICATIONS_PAGE_SIZE);
  const last = rows.at(-1);
  return {
    items: rows.map(toListItem),
    total: count ?? rows.length,
    nextCursor:
      data.length > APPLICATIONS_PAGE_SIZE && last?.submitted_at
        ? `${last.submitted_at}~${last.id}`
        : null,
  };
}

export async function countApplicationsByStatus(
  organisationId: string,
): Promise<Record<ApplicationStatus, number>> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const statuses: ApplicationStatus[] = [
    "new",
    "under_review",
    "shortlisted",
    "interview",
    "conditional_offer",
    "hired",
    "rejected",
    "withdrawn",
  ];
  const counts = await Promise.all(
    statuses.map(async (status) => {
      const { count, error } = await supabase
        .from("recruitment_applications")
        .select("id", { count: "exact", head: true })
        .eq("organisation_id", organisationId)
        .eq("status", status);
      if (error) throw error;
      return [status, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(counts) as Record<ApplicationStatus, number>;
}

// -----------------------------------------------------------------------------
// Application detail
// -----------------------------------------------------------------------------
export type ApplicationDetail = {
  application: ApplicationRow;
  job: Pick<JobOpening, "id" | "title" | "slug" | "status"> | null;
  form: FormDefinition | null;
  formVersion: number | null;
  documents: ApplicationDocumentRow[];
  interviews: InterviewRow[];
  offers: OfferRow[];
  notes: { id: string; authorProfileId: string | null; body: string; createdAt: string }[] | null;
  events: {
    id: string;
    event: string;
    fromStatus: ApplicationStatus | null;
    toStatus: ApplicationStatus | null;
    reason: string | null;
    actorProfileId: string | null;
    occurredAt: string;
  }[];
  invite: { status: string; expiresAt: string } | null;
};

export async function getApplication(
  organisationId: string,
  applicationId: string,
  options: { includeNotes: boolean },
): Promise<ApplicationDetail | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data: application, error } = await supabase
    .from("recruitment_applications")
    .select("*")
    .eq("organisation_id", organisationId)
    .eq("id", applicationId)
    .neq("status", "draft")
    .maybeSingle();
  if (error) throw error;
  if (!application) return null;

  const [job, form, documents, interviews, offers, notes, events, invite] = await Promise.all([
    application.job_opening_id
      ? supabase
          .from("recruitment_job_openings")
          .select("id, title, slug, status")
          .eq("id", application.job_opening_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("recruitment_form_versions")
      .select("version, definition")
      .eq("id", application.form_version_id)
      .maybeSingle(),
    supabase
      .from("recruitment_application_documents")
      .select("*")
      .eq("application_id", application.id)
      .order("created_at"),
    supabase
      .from("recruitment_interviews")
      .select("*")
      .eq("application_id", application.id)
      .order("starts_at", { ascending: false }),
    supabase
      .from("recruitment_offers")
      .select("*")
      .eq("application_id", application.id)
      .order("created_at", { ascending: false }),
    options.includeNotes
      ? supabase
          .from("recruitment_notes")
          .select("id, author_profile_id, body, created_at")
          .eq("application_id", application.id)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("recruitment_application_events")
      .select("id, event, from_status, to_status, reason, actor_profile_id, occurred_at")
      .eq("application_id", application.id)
      .order("occurred_at", { ascending: false })
      .limit(100),
    // organisation_invites has no table policies: status only, via the RPC.
    application.converted_invite_id
      ? supabase.rpc("recruitment_hire_invitation_status", { p_application_id: application.id })
      : Promise.resolve({ data: null, error: null }),
  ]);
  for (const result of [job, form, documents, interviews, offers, notes, events, invite]) {
    if (result.error) throw result.error;
  }
  const definition = formDefinitionSchema.safeParse(form.data?.definition);

  return {
    application,
    job: job.data,
    form: definition.success ? definition.data : null,
    formVersion: form.data?.version ?? null,
    documents: documents.data ?? [],
    interviews: interviews.data ?? [],
    offers: offers.data ?? [],
    notes:
      notes.data?.map((note) => ({
        id: note.id,
        authorProfileId: note.author_profile_id,
        body: note.body,
        createdAt: note.created_at,
      })) ?? null,
    events: (events.data ?? []).map((event) => ({
      id: event.id,
      event: event.event,
      fromStatus: event.from_status === "draft" ? null : event.from_status,
      toStatus: event.to_status === "draft" ? null : event.to_status,
      reason: event.reason,
      actorProfileId: event.actor_profile_id,
      occurredAt: event.occurred_at,
    })),
    invite: invite.data?.[0]
      ? { status: invite.data[0].invite_status, expiresAt: invite.data[0].invite_expires_at }
      : null,
  };
}

export type RecruitmentOverview = {
  received: number;
  hiredInRange: number;
  interviewsUpcoming: number;
  openJobs: number;
  pipeline: Partial<Record<ApplicationStatus, number>>;
  receivedByStatus: Partial<Record<ApplicationStatus, number>>;
  series: { day: string; count: number }[];
  recent: {
    id: string;
    reference: string;
    first_name: string;
    last_name: string;
    status: ApplicationStatus;
    submitted_at: string;
    discipline_key: string | null;
    other_role: string | null;
    job_title: string | null;
  }[];
};

export async function getOverview(
  organisationId: string,
  from: string,
  to: string,
): Promise<RecruitmentOverview> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_overview", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: to,
  });
  if (error) throw error;
  const raw = data as Record<string, unknown>;
  return {
    received: Number(raw.received ?? 0),
    hiredInRange: Number(raw.hired_in_range ?? 0),
    interviewsUpcoming: Number(raw.interviews_upcoming ?? 0),
    openJobs: Number(raw.open_jobs ?? 0),
    pipeline: (raw.pipeline ?? {}) as RecruitmentOverview["pipeline"],
    receivedByStatus: (raw.received_by_status ?? {}) as RecruitmentOverview["receivedByStatus"],
    series: (raw.series ?? []) as RecruitmentOverview["series"],
    recent: (raw.recent ?? []) as RecruitmentOverview["recent"],
  };
}

export type {
  InterviewMethod,
  InterviewOutcome,
  InterviewStatus,
  OfferStatus,
  RecruitmentDocumentCategory,
};

// -----------------------------------------------------------------------------
// Branding (P0-E9-4A.3-R1)
// -----------------------------------------------------------------------------
export type RecruitmentLogo = { version: string; width: number; height: number; updatedAt: string };

export async function getRecruitmentLogo(organisationId: string): Promise<RecruitmentLogo | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("recruitment_page_logos")
    .select("sha256, width, height, updated_at")
    .eq("organisation_id", organisationId)
    .maybeSingle();
  if (error) throw error;
  return data
    ? {
        version: data.sha256.slice(0, 16),
        width: data.width,
        height: data.height,
        updatedAt: data.updated_at,
      }
    : null;
}

// -----------------------------------------------------------------------------
// Retention preview (P0-E9-4A.3-R1): aggregate counts, read-only
// -----------------------------------------------------------------------------
export type RetentionPreview = {
  retentionUnsuccessfulDays: number;
  retentionDraftDays: number;
  expiredDrafts: number;
  abandonedUploads: number;
  filesAwaitingRemoval: number;
  rejectedPastRetention: number;
  withdrawnPastRetention: number;
  legalHoldPastRetention: number;
  legalHoldTotal: number;
  excludedHired: number;
  quarantinedFiles: number;
  eligibleObjects: number;
  eligibleBytes: number;
  generatedAt: string;
};

/** Requires recruitment.retention.manage at AAL2 (enforced by the RPC). */
export async function getRetentionPreview(
  organisationId: string,
): Promise<RetentionPreview | null> {
  await requireAuthIdentity();
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("recruitment_retention_preview", {
    p_organisation_id: organisationId,
  });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const value = data as Record<string, unknown>;
  const count = (key: string) => Number(value[key] ?? 0);
  return {
    retentionUnsuccessfulDays: count("retention_unsuccessful_days"),
    retentionDraftDays: count("retention_draft_days"),
    expiredDrafts: count("expired_drafts"),
    abandonedUploads: count("abandoned_uploads"),
    filesAwaitingRemoval: count("files_awaiting_removal"),
    rejectedPastRetention: count("rejected_past_retention"),
    withdrawnPastRetention: count("withdrawn_past_retention"),
    legalHoldPastRetention: count("legal_hold_past_retention"),
    legalHoldTotal: count("legal_hold_total"),
    excludedHired: count("excluded_hired"),
    quarantinedFiles: count("quarantined_files"),
    eligibleObjects: count("eligible_objects"),
    eligibleBytes: count("eligible_bytes"),
    generatedAt: String(value.generated_at ?? ""),
  };
}
