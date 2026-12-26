-- =============================================================================
-- Migration: recruitment_vocabulary
-- Stage:     P0-E9-4A.3 (recruitment, agency-branded application forms and
--            applicant management)
--
-- Purpose
--   Vocabulary for the recruitment module, in its own migration because a new
--   enum value cannot be used in the transaction that adds it:
--   - recruitment enums (application pipeline, job openings, interviews,
--     conditional offers, document categories, employment types);
--   - notification events for applicant and recruiter emails;
--   - recruitment capabilities and their role mappings.
--
--   Recruitment belongs to the AGENCY organisation. Only agency roles receive
--   recruitment capabilities (admin, recruiter, operations manager). Facility roles, healthcare workers and platform
--   administrators receive none (platform administrators are members of no
--   tenant and have no tenant rows by construction).
--
-- Verified by: supabase/tests/security/360_recruitment.test.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
-- `draft` is the applicant's unsubmitted application (never visible to staff).
create type public.recruitment_application_status as enum (
  'draft', 'new', 'under_review', 'shortlisted', 'interview', 'conditional_offer',
  'hired', 'rejected', 'withdrawn'
);

create type public.recruitment_job_status as enum ('draft', 'published', 'closed', 'archived');

create type public.recruitment_interview_status as enum (
  'scheduled', 'completed', 'cancelled', 'rescheduled', 'no_show'
);

create type public.recruitment_interview_method as enum ('in_person', 'phone', 'video');

create type public.recruitment_offer_status as enum ('proposed', 'accepted', 'declined', 'withdrawn');

create type public.recruitment_document_category as enum (
  'resume', 'cover_letter', 'qualification', 'certification'
);

create type public.recruitment_employment_type as enum ('full_time', 'part_time', 'per_diem', 'contract');

-- -----------------------------------------------------------------------------
-- Notification events
--   applicant audience (recipient = the application's verified email):
--     recruitment_application_received, recruitment_interview_scheduled,
--     recruitment_interview_rescheduled, recruitment_interview_cancelled,
--     recruitment_applicant_update
--   agency audience (recipients = recruitment.applications.manage holders):
--     recruitment_application_submitted
-- -----------------------------------------------------------------------------
alter type internal.notification_event add value if not exists 'recruitment_application_received';
alter type internal.notification_event add value if not exists 'recruitment_application_submitted';
alter type internal.notification_event add value if not exists 'recruitment_interview_scheduled';
alter type internal.notification_event add value if not exists 'recruitment_interview_rescheduled';
alter type internal.notification_event add value if not exists 'recruitment_interview_cancelled';
alter type internal.notification_event add value if not exists 'recruitment_applicant_update';

-- -----------------------------------------------------------------------------
-- Capabilities
-- -----------------------------------------------------------------------------
insert into public.capabilities (key, description, is_privileged) values
  ('recruitment.view',                'See the recruitment overview, applications, job openings and forms.', false),
  ('recruitment.applications.manage', 'Move applications through the pipeline, assign recruiters and add internal notes.', false),
  ('recruitment.documents.view',      'Open scanned applicant documents (every access audited).', true),
  ('recruitment.forms.manage',        'Configure the application form (creates a new form version).', false),
  ('recruitment.jobs.manage',         'Create, publish, close and archive recruitment job openings.', false),
  ('recruitment.interviews.manage',   'Schedule, reschedule, cancel and record interviews and conditional offers.', false),
  ('recruitment.hire',                'Hire an applicant and start existing worker onboarding.', true),
  ('recruitment.publish',             'Edit, publish and unpublish the public recruitment page.', true),
  ('recruitment.retention.manage',    'Set recruitment retention, legal holds and delete applicant data.', true);

-- Agency Admin: all. Recruiter: the recruitment workflow, but not publishing
-- the agency's public page or retention/deletion (owner decisions).
-- Operations manager: the same workflow set as the recruiter. It manages
-- people and access (role.assign) and has always held every capability of
-- the recruiter role, so the role-assignment ceiling still lets it assign
-- recruiters. Scheduler, credentialing officer, finance, healthcare worker
-- and every facility role: none.
insert into public.role_capabilities (role_key, capability_key)
select role_key, capability_key
from (values
  ('agency.admin', 'recruitment.view'),
  ('agency.admin', 'recruitment.applications.manage'),
  ('agency.admin', 'recruitment.documents.view'),
  ('agency.admin', 'recruitment.forms.manage'),
  ('agency.admin', 'recruitment.jobs.manage'),
  ('agency.admin', 'recruitment.interviews.manage'),
  ('agency.admin', 'recruitment.hire'),
  ('agency.admin', 'recruitment.publish'),
  ('agency.admin', 'recruitment.retention.manage'),
  ('agency.recruiter', 'recruitment.view'),
  ('agency.recruiter', 'recruitment.applications.manage'),
  ('agency.recruiter', 'recruitment.documents.view'),
  ('agency.recruiter', 'recruitment.forms.manage'),
  ('agency.recruiter', 'recruitment.jobs.manage'),
  ('agency.recruiter', 'recruitment.interviews.manage'),
  ('agency.recruiter', 'recruitment.hire'),
  ('agency.operations_manager', 'recruitment.view'),
  ('agency.operations_manager', 'recruitment.applications.manage'),
  ('agency.operations_manager', 'recruitment.documents.view'),
  ('agency.operations_manager', 'recruitment.forms.manage'),
  ('agency.operations_manager', 'recruitment.jobs.manage'),
  ('agency.operations_manager', 'recruitment.interviews.manage'),
  ('agency.operations_manager', 'recruitment.hire')
) as grants(role_key, capability_key);
