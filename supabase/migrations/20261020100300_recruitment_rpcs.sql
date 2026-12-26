-- =============================================================================
-- Migration: recruitment_rpcs
-- Stage:     P0-E9-4A.3
--
-- Purpose
--   Authoritative staff operations for recruitment (every write is an RPC):
--   page and form configuration, job openings, the application pipeline,
--   interviews, conditional offers, audited document access, retention, and
--   the applicant → worker conversion. Plus the notification plumbing for
--   applicant and recruiter emails through the EXISTING outbox.
--
--   Every RPC: SECURITY DEFINER, empty search_path, identity required, the
--   organisation derived from the target row (never trusted from the
--   client), capability checked with internal.require_capability (CH402 →
--   step-up for privileged capabilities), state rules enforced, audited.
--
--   Conversion (public.recruitment_hire_applicant) — the critical path:
--   * recruitment.hire (AAL2) AND the existing invitation authority
--     (membership.invite, AAL2, role ceiling) — it calls the existing
--     public.create_organisation_invite; there is no second worker-creation
--     path and no separate worker authentication.
--   * The application row is locked FOR UPDATE: concurrent or repeated hires
--     serialise, and a recorded conversion is returned, never repeated.
--   * Duplicate protection inside the SAME agency only: if a verified
--     account with the applicant's email is already a member, conversion
--     refuses (CHK10) and offers to LINK the existing worker instead (which
--     requires that worker's verified email to equal the application email).
--     No global applicant or worker discovery exists.
--   * The worker record is created by the existing trigger when the invitation
--     is accepted; it starts `onboarding`. A trigger here then links it to
--     the application and transfers the mapped professional role. Nothing is
--     verified, activated, or made eligible: credentials, compliance and
--     shift eligibility rules are untouched and remain authoritative.
--   * Transferred: email (as the invitation address), professional role.
--     Never transferred: notes, rejection history, screening answers,
--     interview assessments, offer notes, documents, declared credentials.
--
--   Notifications
--   * internal.notification_outbox gains recipient_application_id: an
--     applicant recipient. The address is resolved at CLAIM time from the
--     submitted, verified, non-anonymised application only — the outbox still
--     stores no address. The agency (audience) is the application's agency.
--   * Recruiter fan-out uses recruitment.applications.manage holders.
--   * internal.notification_template dispatches recruitment subjects to
--     internal.recruitment_notification_template; every other subject keeps
--     the existing resolver (renamed internal.notification_template_operations).
--
-- Verified by: supabase/tests/security/360_recruitment.test.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Outbox: applicant recipients
-- -----------------------------------------------------------------------------
alter table internal.notification_outbox
  add column recipient_application_id uuid references public.recruitment_applications (id) on delete cascade;

alter table internal.notification_outbox drop constraint notification_outbox_recipient_required;
-- The original (unnamed) recipient check, widened to applicant recipients.
alter table internal.notification_outbox drop constraint notification_outbox_check;
alter table internal.notification_outbox
  add constraint notification_outbox_check
    check (recipient_profile_id is not null or recipient_organisation_id is not null
           or recipient_application_id is not null),
  add constraint notification_outbox_recipient_required
    check (recipient_profile_id is not null or recipient_application_id is not null
           or last_error_code = 'legacy_undelivered'),
  add constraint notification_outbox_single_recipient
    check (recipient_profile_id is null or recipient_application_id is null);

create index notification_outbox_application_idx
  on internal.notification_outbox (recipient_application_id) where recipient_application_id is not null;

-- Recruiter fan-out capability for recruitment_* agency events.
create or replace function internal.enqueue_notification(
  p_event internal.notification_event,
  p_organisation_id uuid,
  p_recipient_profile_id uuid,
  p_recipient_organisation_id uuid,
  p_subject_type text,
  p_subject_id uuid,
  p_detail jsonb default '{}'::jsonb,
  p_deliver_until timestamptz default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_audience uuid := coalesce(p_recipient_organisation_id, p_organisation_id);
  v_capability text;
  v_count integer := 0;
  v_deliver_until timestamptz := coalesce(p_deliver_until, now() + interval '7 days');
begin
  if p_recipient_profile_id is not null then
    insert into internal.notification_outbox
      (event, organisation_id, recipient_profile_id, recipient_organisation_id, audience_organisation_id,
       subject_type, subject_id, detail, deliver_until)
    values (p_event, p_organisation_id, p_recipient_profile_id, null, v_audience,
            p_subject_type, p_subject_id, coalesce(p_detail, '{}'::jsonb), v_deliver_until)
    on conflict do nothing;
    get diagnostics v_count = row_count;
    return v_count;
  end if;

  v_capability := case
    when v_audience <> p_organisation_id and p_event::text like 'timesheet\_%' then 'timesheet.facility_signoff'
    when v_audience <> p_organisation_id then 'shift.request'
    when p_event::text like 'attendance\_%' then 'attendance.review'
    when p_event::text like 'timesheet\_%' then 'timesheet.approve'
    when p_event::text like 'pricing\_%' then 'pricing.run'
    when p_event::text like 'recruitment\_%' then 'recruitment.applications.manage'
    else 'assignment.manage' end;
  insert into internal.notification_outbox
    (event, organisation_id, recipient_profile_id, recipient_organisation_id, audience_organisation_id,
     subject_type, subject_id, detail, deliver_until)
  select p_event, p_organisation_id, r, v_audience, v_audience, p_subject_type, p_subject_id,
         coalesce(p_detail, '{}'::jsonb), v_deliver_until
  from internal.notification_recipients(v_audience, v_capability) r
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Queues recruitment emails. Applicant events go to the application itself
-- (address resolved at claim time); recruitment_application_submitted fans
-- out to the agency's recruiters. Every row carries a permanent dedupe key.
create function internal.enqueue_recruitment_notifications(
  p_event internal.notification_event,
  p_application_id uuid,
  p_interview_id uuid,
  p_dedupe_suffix text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications;
  v_subject_type text := case when p_interview_id is null then 'recruitment_application' else 'recruitment_interview' end;
  v_subject uuid := coalesce(p_interview_id, p_application_id);
  v_suffix text := case when p_dedupe_suffix ~ '^[0-9a-f-]{1,40}$' then ':' || p_dedupe_suffix else '' end;
  v_count integer := 0;
begin
  select * into a from public.recruitment_applications x where x.id = p_application_id;
  if a.id is null or a.status = 'draft' or a.anonymised_at is not null then
    return 0;
  end if;

  if p_event = 'recruitment_application_submitted' then
    insert into internal.notification_outbox
      (event, organisation_id, recipient_profile_id, recipient_organisation_id, audience_organisation_id,
       subject_type, subject_id, deliver_until, dedupe_key)
    select p_event, a.organisation_id, r, a.organisation_id, a.organisation_id,
           'recruitment_application', a.id, now() + interval '7 days',
           p_event::text || ':' || a.id || ':' || r
    from internal.notification_recipients(a.organisation_id, 'recruitment.applications.manage') r
    on conflict do nothing;
    get diagnostics v_count = row_count;
    -- The applicant's own acknowledgement.
    insert into internal.notification_outbox
      (event, organisation_id, recipient_application_id, audience_organisation_id,
       subject_type, subject_id, deliver_until, dedupe_key)
    values ('recruitment_application_received', a.organisation_id, a.id, a.organisation_id,
            'recruitment_application', a.id, now() + interval '2 days',
            'recruitment_application_received:' || a.id)
    on conflict do nothing;
    return v_count + 1;
  end if;

  insert into internal.notification_outbox
    (event, organisation_id, recipient_application_id, audience_organisation_id,
     subject_type, subject_id, deliver_until, dedupe_key)
  values (p_event, a.organisation_id, a.id, a.organisation_id, v_subject_type, v_subject,
          now() + interval '3 days', p_event::text || ':' || v_subject || v_suffix)
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Claim: as before, plus applicant recipients resolved from the application.
create or replace function internal.claim_notifications(p_limit integer default 25, p_lease_seconds integer default 120)
returns table (
  notification_id uuid,
  event text,
  attempt integer,
  claim_token uuid,
  recipient_email text,
  template jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 900));
  v_max integer := (select s.max_notification_attempts from internal.operations_settings s);
  v_row internal.notification_outbox;
  v_email text;
  v_template jsonb;
  v_token uuid;
begin
  for v_row in
    select o.* from internal.notification_outbox o
    where (o.state in ('pending', 'retry') and o.next_attempt_at <= now())
       or (o.state = 'processing' and o.claimed_until < now())
    order by o.next_attempt_at, o.created_at, o.id
    limit v_limit
    for update of o skip locked
  loop
    if v_row.state = 'processing' and v_row.attempts >= v_max then
      perform internal.fail_notification(v_row.id, 'lease_expired');
      continue;
    end if;
    if v_row.deliver_until is not null and v_row.deliver_until < now() then
      perform internal.fail_notification(v_row.id, 'expired_before_delivery');
      continue;
    end if;

    v_email := null;
    if v_row.recipient_application_id is not null then
      -- Applicant: the verified address of a submitted, non-anonymised
      -- application of the audience agency.
      select a.email into v_email
      from public.recruitment_applications a
      where a.id = v_row.recipient_application_id
        and a.organisation_id = v_row.audience_organisation_id
        and a.status <> 'draft'
        and a.email_verified_at is not null
        and a.anonymised_at is null;
    else
      select u.email into v_email
      from auth.users u
      join public.profiles p on p.id = u.id and p.status = 'active'
      join public.organisation_memberships m
        on m.profile_id = u.id and m.organisation_id = v_row.audience_organisation_id and m.status = 'active'
      where u.id = v_row.recipient_profile_id
        and u.email is not null
        and u.email_confirmed_at is not null;
    end if;
    if v_email is null then
      perform internal.fail_notification(v_row.id, 'recipient_unavailable');
      continue;
    end if;

    v_template := internal.notification_template(v_row.id);
    if v_template is null then
      perform internal.fail_notification(v_row.id, 'subject_unavailable');
      continue;
    end if;

    v_token := gen_random_uuid();
    update internal.notification_outbox x
       set state = 'processing', attempts = x.attempts + 1, claim_token = v_token,
           claimed_until = now() + v_lease
     where x.id = v_row.id;

    return query select v_row.id, v_row.event::text, v_row.attempts + 1, v_token, v_email, v_template;
  end loop;
end;
$$;

-- Template data for recruitment emails. Display strings only: never notes,
-- screening answers, documents, licence numbers or internal reasons.
create function internal.recruitment_notification_template(p_notification_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  n internal.notification_outbox;
  a public.recruitment_applications;
  i public.recruitment_interviews;
  o public.organisations;
  v_job text;
  v_slug text;
begin
  select * into n from internal.notification_outbox x where x.id = p_notification_id;
  if n.id is null then
    return null;
  end if;

  if n.subject_type = 'recruitment_interview' then
    select * into i from public.recruitment_interviews x
    where x.id = n.subject_id and x.organisation_id = n.organisation_id;
    if i.id is null then
      return null;
    end if;
    select * into a from public.recruitment_applications x where x.id = i.application_id;
  elsif n.subject_type = 'recruitment_application' then
    select * into a from public.recruitment_applications x where x.id = n.subject_id;
  else
    return null;
  end if;

  if a.id is null or a.organisation_id <> n.organisation_id or a.status = 'draft' or a.anonymised_at is not null then
    return null;
  end if;
  if n.recipient_application_id is not null and n.recipient_application_id <> a.id then
    return null;
  end if;

  select * into o from public.organisations x where x.id = a.organisation_id;
  select j.title into v_job from public.recruitment_job_openings j where j.id = a.job_opening_id;
  select pg.public_slug into v_slug from public.recruitment_pages pg where pg.organisation_id = a.organisation_id;

  -- Interview emails are only delivered while still true.
  if n.event in ('recruitment_interview_scheduled', 'recruitment_interview_rescheduled')
     and (i.status not in ('scheduled', 'rescheduled') or i.starts_at <= now()) then
    return null;
  end if;
  if n.event = 'recruitment_interview_cancelled' and i.status <> 'cancelled' then
    return null;
  end if;

  if n.recipient_application_id is not null then
    return jsonb_strip_nulls(jsonb_build_object(
      'event', n.event,
      'audience', 'applicant',
      'path', case when v_slug is not null then '/apply/' || v_slug end,
      'recipientName', coalesce(a.preferred_name, a.first_name),
      'agencyName', o.name,
      'applicationReference', a.reference,
      'jobTitle', v_job,
      'startAt', i.starts_at,
      'durationMinutes', i.duration_minutes,
      'timezone', i.timezone,
      'interviewMethod', i.method,
      'locationName', case when i.method = 'in_person' then i.location end,
      'meetingUrl', case when i.method = 'video' then i.meeting_url end,
      'updateKind', n.detail ->> 'kind',
      'locale', o.locale
    ));
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'event', n.event,
    'audience', 'agency',
    'path', '/app/organisations/' || a.organisation_id || '/recruitment/applications/' || a.id,
    'recipientName', (select p.display_name from public.profiles p where p.id = n.recipient_profile_id),
    'agencyName', o.name,
    'applicantName', a.first_name || ' ' || a.last_name,
    'applicationReference', a.reference,
    'jobTitle', v_job,
    'disciplineName', (select d.name from public.disciplines d where d.key = a.discipline_key),
    'locale', o.locale
  ));
end;
$$;

alter function internal.notification_template(uuid) rename to notification_template_operations;

create function internal.notification_template(p_notification_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject_type text;
begin
  select x.subject_type into v_subject_type from internal.notification_outbox x where x.id = p_notification_id;
  if v_subject_type like 'recruitment\_%' then
    return internal.recruitment_notification_template(p_notification_id);
  end if;
  return internal.notification_template_operations(p_notification_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- Shared helpers
-- -----------------------------------------------------------------------------

-- Locks the application and authorises the caller in ITS agency.
create function internal.recruitment_lock_application(p_application_id uuid, p_capability text)
returns public.recruitment_applications
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications;
begin
  perform internal.require_identity();
  select * into a from public.recruitment_applications x where x.id = p_application_id for update;
  -- Unknown, draft and other-agency applications are indistinguishable.
  if a.id is null or a.status = 'draft' then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  perform internal.require_capability(a.organisation_id, p_capability);
  return a;
end;
$$;

create function internal.recruitment_log(
  p_application public.recruitment_applications,
  p_event text,
  p_from public.recruitment_application_status,
  p_to public.recruitment_application_status,
  p_reason text
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.recruitment_application_events
    (organisation_id, application_id, event, from_status, to_status, reason, actor_profile_id)
  values (p_application.organisation_id, p_application.id, p_event, p_from, p_to,
          nullif(btrim(p_reason), ''), auth.uid());
  update public.recruitment_applications x set last_activity_at = now() where x.id = p_application.id;
$$;

-- An active member of the organisation (assignees and interviewers).
create function internal.is_active_member(p_organisation_id uuid, p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organisation_memberships m
    join public.profiles p on p.id = m.profile_id and p.status = 'active'
    where m.organisation_id = p_organisation_id and m.profile_id = p_profile_id and m.status = 'active'
  )
$$;

-- -----------------------------------------------------------------------------
-- Setup, page and form
-- -----------------------------------------------------------------------------

-- Idempotent defaults: an UNPUBLISHED page and form version 1. Never publishes.
create function public.recruitment_ensure_setup(p_organisation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.organisations;
  v_slug text;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.view');
  select * into o from public.organisations x where x.id = p_organisation_id;
  if o.type <> 'agency' then
    raise exception 'recruitment belongs to agencies' using errcode = 'CH403';
  end if;
  if not exists (select 1 from public.recruitment_pages p where p.organisation_id = p_organisation_id) then
    v_slug := o.slug;
    if exists (select 1 from public.recruitment_pages p where p.public_slug = v_slug) then
      v_slug := left(o.slug, 54) || '-' || substr(replace(o.id::text, '-', ''), 1, 8);
    end if;
    insert into public.recruitment_pages (organisation_id, public_slug, updated_by_profile_id)
    values (p_organisation_id, v_slug, auth.uid())
    on conflict (organisation_id) do nothing;
  end if;
  if not exists (select 1 from public.recruitment_form_versions f where f.organisation_id = p_organisation_id) then
    insert into public.recruitment_form_versions (organisation_id, version, definition, created_by_profile_id)
    values (p_organisation_id, 1, internal.recruitment_default_form_definition(), auth.uid())
    on conflict (organisation_id, version) do nothing;
  end if;
end;
$$;

create function public.recruitment_save_page(
  p_organisation_id uuid,
  p_public_slug text,
  p_headline text default null,
  p_introduction text default null,
  p_accent_color text default null,
  p_contact_email text default null,
  p_contact_phone text default null,
  p_show_contact boolean default false,
  p_privacy_notice text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.recruitment_pages;
  v_slug text := lower(btrim(p_public_slug));
  v_notice text := nullif(btrim(p_privacy_notice), '');
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.publish');
  select * into p from public.recruitment_pages x where x.organisation_id = p_organisation_id for update;
  if p.organisation_id is null then
    raise exception 'recruitment is not set up' using errcode = 'CH404';
  end if;
  if p.is_published and v_slug is distinct from p.public_slug then
    raise exception 'unpublish the page before changing its address' using errcode = 'CH409';
  end if;
  if v_slug is distinct from p.public_slug and exists (
       select 1 from public.recruitment_pages x where x.public_slug = v_slug) then
    raise exception 'that address is already in use' using errcode = 'CHK03';
  end if;

  update public.recruitment_pages x
     set public_slug = v_slug,
         headline = nullif(btrim(p_headline), ''),
         introduction = nullif(btrim(p_introduction), ''),
         accent_color = nullif(lower(btrim(p_accent_color)), ''),
         contact_email = nullif(lower(btrim(p_contact_email)), ''),
         contact_phone = nullif(btrim(p_contact_phone), ''),
         show_contact = coalesce(p_show_contact, false),
         privacy_notice = v_notice,
         privacy_notice_version = case when v_notice is distinct from p.privacy_notice
                                       then p.privacy_notice_version + 1 else p.privacy_notice_version end,
         updated_by_profile_id = auth.uid()
   where x.organisation_id = p_organisation_id;

  perform internal.record_audit_event('recruitment.page_updated', p_organisation_id, 'organisation',
    p_organisation_id, jsonb_build_object('privacy_notice_changed', v_notice is distinct from p.privacy_notice));
end;
$$;

create function public.recruitment_set_page_published(p_organisation_id uuid, p_published boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.recruitment_pages;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.publish');
  select * into p from public.recruitment_pages x where x.organisation_id = p_organisation_id for update;
  if p.organisation_id is null then
    raise exception 'recruitment is not set up' using errcode = 'CH404';
  end if;
  if p_published and p.privacy_notice is null then
    raise exception 'add an applicant privacy notice before publishing' using errcode = 'CHK04';
  end if;
  if p.is_published = coalesce(p_published, false) then
    return;
  end if;
  update public.recruitment_pages x
     set is_published = p_published,
         published_at = case when p_published then now() else x.published_at end,
         published_by_profile_id = case when p_published then auth.uid() else x.published_by_profile_id end,
         updated_by_profile_id = auth.uid()
   where x.organisation_id = p_organisation_id;
  perform internal.record_audit_event(
    case when p_published then 'recruitment.page_published' else 'recruitment.page_unpublished' end,
    p_organisation_id, 'organisation', p_organisation_id, '{}'::jsonb);
end;
$$;

create function public.recruitment_save_retention(
  p_organisation_id uuid,
  p_unsuccessful_days integer,
  p_draft_days integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.retention.manage');
  update public.recruitment_pages x
     set retention_unsuccessful_days = p_unsuccessful_days, retention_draft_days = p_draft_days,
         updated_by_profile_id = auth.uid()
   where x.organisation_id = p_organisation_id;
  if not found then
    raise exception 'recruitment is not set up' using errcode = 'CH404';
  end if;
  perform internal.record_audit_event('recruitment.retention_changed', p_organisation_id, 'organisation',
    p_organisation_id, jsonb_build_object('unsuccessful_days', p_unsuccessful_days, 'draft_days', p_draft_days));
end;
$$;

-- Every save is a NEW immutable version; drafts started earlier keep theirs.
create function public.recruitment_save_form(p_organisation_id uuid, p_definition jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version integer;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.forms.manage');
  if not internal.recruitment_form_definition_valid(p_definition) then
    raise exception 'invalid form definition' using errcode = 'CH400';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('recruitment_form:' || p_organisation_id, 0));
  select coalesce(max(f.version), 0) + 1 into v_version
  from public.recruitment_form_versions f where f.organisation_id = p_organisation_id;
  insert into public.recruitment_form_versions (organisation_id, version, definition, created_by_profile_id)
  values (p_organisation_id, v_version, p_definition, auth.uid());
  perform internal.record_audit_event('recruitment.form_version_created', p_organisation_id, 'organisation',
    p_organisation_id, jsonb_build_object('version', v_version,
      'questions', jsonb_array_length(p_definition -> 'questions')));
  return v_version;
end;
$$;

-- -----------------------------------------------------------------------------
-- Job openings
-- -----------------------------------------------------------------------------
create function public.recruitment_save_job(
  p_organisation_id uuid,
  p_job_id uuid default null,
  p_slug text default null,
  p_title text default null,
  p_discipline_key text default null,
  p_employment_types public.recruitment_employment_type[] default '{}',
  p_description text default null,
  p_required_experience text default null,
  p_qualifications text default null,
  p_locations text default null,
  p_shift_preferences text[] default '{}',
  p_compensation_min numeric default null,
  p_compensation_max numeric default null,
  p_compensation_currency text default null,
  p_compensation_period text default null,
  p_closes_on date default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.recruitment_job_openings;
  v_id uuid;
  v_slug text := lower(btrim(p_slug));
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.jobs.manage');
  if nullif(btrim(p_title), '') is null or v_slug is null or v_slug = '' then
    raise exception 'a title and address are required' using errcode = 'CH400';
  end if;
  if (select o.type from public.organisations o where o.id = p_organisation_id) <> 'agency' then
    raise exception 'recruitment belongs to agencies' using errcode = 'CH403';
  end if;
  if p_discipline_key is not null and not exists (
       select 1 from public.disciplines d where d.key = p_discipline_key and d.is_active) then
    raise exception 'unknown professional role' using errcode = 'CH400';
  end if;
  if exists (select 1 from public.recruitment_job_openings x
             where x.organisation_id = p_organisation_id and x.slug = v_slug
               and x.id is distinct from p_job_id) then
    raise exception 'that address is already in use' using errcode = 'CHK03';
  end if;

  if p_job_id is null then
    insert into public.recruitment_job_openings as x
      (organisation_id, slug, title, discipline_key, employment_types, description, required_experience,
       qualifications, locations, shift_preferences, compensation_min, compensation_max,
       compensation_currency, compensation_period, closes_on, created_by_profile_id, updated_by_profile_id)
    values (p_organisation_id, v_slug, btrim(p_title), p_discipline_key, coalesce(p_employment_types, '{}'),
            nullif(btrim(p_description), ''), nullif(btrim(p_required_experience), ''),
            nullif(btrim(p_qualifications), ''), nullif(btrim(p_locations), ''),
            coalesce(p_shift_preferences, '{}'), p_compensation_min, p_compensation_max,
            p_compensation_currency, p_compensation_period, p_closes_on, auth.uid(), auth.uid())
    returning x.id into v_id;
    perform internal.record_audit_event('recruitment.job_created', p_organisation_id, 'recruitment_job_opening', v_id, '{}'::jsonb);
    return v_id;
  end if;

  select * into j from public.recruitment_job_openings x where x.id = p_job_id for update;
  if j.id is null or j.organisation_id <> p_organisation_id then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  update public.recruitment_job_openings x
     set slug = v_slug, title = btrim(p_title), discipline_key = p_discipline_key,
         employment_types = coalesce(p_employment_types, '{}'),
         description = nullif(btrim(p_description), ''),
         required_experience = nullif(btrim(p_required_experience), ''),
         qualifications = nullif(btrim(p_qualifications), ''),
         locations = nullif(btrim(p_locations), ''),
         shift_preferences = coalesce(p_shift_preferences, '{}'),
         compensation_min = p_compensation_min, compensation_max = p_compensation_max,
         compensation_currency = p_compensation_currency, compensation_period = p_compensation_period,
         closes_on = p_closes_on, updated_by_profile_id = auth.uid()
   where x.id = p_job_id;
  perform internal.record_audit_event('recruitment.job_updated', p_organisation_id, 'recruitment_job_opening', p_job_id, '{}'::jsonb);
  return p_job_id;
end;
$$;

create function public.recruitment_set_job_status(p_job_id uuid, p_status public.recruitment_job_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.recruitment_job_openings;
begin
  perform internal.require_identity();
  select * into j from public.recruitment_job_openings x where x.id = p_job_id for update;
  if j.id is null then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  perform internal.require_capability(j.organisation_id, 'recruitment.jobs.manage');
  if p_status = 'published' and j.closes_on is not null and j.closes_on < current_date then
    raise exception 'the closing date has passed' using errcode = 'CHK05';
  end if;
  update public.recruitment_job_openings x
     set status = p_status,
         published_at = case when p_status = 'published' then now() else x.published_at end,
         closed_at = case when p_status = 'closed' then now() else x.closed_at end,
         archived_at = case when p_status = 'archived' then now() else x.archived_at end,
         updated_by_profile_id = auth.uid()
   where x.id = p_job_id;
  perform internal.record_audit_event(
    case p_status when 'published' then 'recruitment.job_published'
                  when 'closed' then 'recruitment.job_closed'
                  when 'archived' then 'recruitment.job_archived'
                  else 'recruitment.job_updated' end,
    j.organisation_id, 'recruitment_job_opening', p_job_id, jsonb_build_object('from', j.status, 'to', p_status));
end;
$$;

-- -----------------------------------------------------------------------------
-- Pipeline
-- -----------------------------------------------------------------------------
create function public.recruitment_transition_application(
  p_application_id uuid,
  p_to_status public.recruitment_application_status,
  p_reason text default null,
  p_notify_applicant boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.applications.manage');
  v_reopen boolean;
begin
  if p_to_status in ('draft', 'new', 'hired') then
    raise exception 'use the dedicated operation for this state' using errcode = 'CH409';
  end if;
  if a.status = p_to_status then
    return;
  end if;
  v_reopen := a.status in ('rejected', 'withdrawn');
  if v_reopen and nullif(btrim(p_reason), '') is null then
    raise exception 'a reason is required to reopen an application' using errcode = 'CH400';
  end if;
  if a.converted_at is not null then
    raise exception 'this applicant has been hired' using errcode = 'CH409';
  end if;

  update public.recruitment_applications x set status = p_to_status where x.id = a.id;
  perform internal.recruitment_log(a, 'status_changed', a.status, p_to_status, p_reason);
  perform internal.record_audit_event(
    case when v_reopen then 'recruitment.application_reopened' else 'recruitment.application_status_changed' end,
    a.organisation_id, 'recruitment_application', a.id,
    jsonb_build_object('from', a.status, 'to', p_to_status));

  -- Explicit, generic applicant communication only (never the internal reason).
  if p_to_status = 'rejected' and coalesce(p_notify_applicant, false) then
    insert into internal.notification_outbox
      (event, organisation_id, recipient_application_id, audience_organisation_id,
       subject_type, subject_id, deliver_until, dedupe_key, detail)
    values ('recruitment_applicant_update', a.organisation_id, a.id, a.organisation_id,
            'recruitment_application', a.id, now() + interval '3 days',
            'recruitment_applicant_update:' || a.id || ':1', jsonb_build_object('kind', 'not_progressing'))
    on conflict do nothing;
  end if;
end;
$$;

create function public.recruitment_assign_recruiter(p_application_id uuid, p_profile_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.applications.manage');
begin
  if p_profile_id is not null and not (
       internal.is_active_member(a.organisation_id, p_profile_id)
       and exists (select 1 from internal.profile_capabilities(p_profile_id, a.organisation_id) c
                   where c.capability_key = 'recruitment.view')) then
    raise exception 'that person cannot be assigned' using errcode = 'CH400';
  end if;
  update public.recruitment_applications x set assigned_recruiter_profile_id = p_profile_id where x.id = a.id;
  perform internal.recruitment_log(a, 'assigned', null, null, null);
  perform internal.record_audit_event('recruitment.application_assigned', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('assignee', p_profile_id));
end;
$$;

create function public.recruitment_add_note(p_application_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.applications.manage');
  v_id uuid;
begin
  insert into public.recruitment_notes (organisation_id, application_id, author_profile_id, body)
  values (a.organisation_id, a.id, auth.uid(), btrim(p_body))
  returning id into v_id;
  update public.recruitment_applications x set last_activity_at = now() where x.id = a.id;
  perform internal.record_audit_event('recruitment.note_added', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('note_id', v_id));
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Interviews
-- -----------------------------------------------------------------------------
create function internal.recruitment_valid_timezone(p_timezone text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from pg_catalog.pg_timezone_names t where t.name = p_timezone)
$$;

create function public.recruitment_schedule_interview(
  p_application_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_timezone text,
  p_method public.recruitment_interview_method,
  p_interviewer_profile_id uuid default null,
  p_location text default null,
  p_meeting_url text default null,
  p_internal_notes text default null,
  p_notify_applicant boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.interviews.manage');
  v_id uuid;
begin
  if a.status not in ('shortlisted', 'interview', 'conditional_offer') then
    raise exception 'shortlist the applicant before scheduling an interview' using errcode = 'CH409';
  end if;
  if p_starts_at is null or p_starts_at <= now() then
    raise exception 'the interview must be in the future' using errcode = 'CH400';
  end if;
  if not internal.recruitment_valid_timezone(p_timezone) then
    raise exception 'unknown timezone' using errcode = 'CH400';
  end if;
  if p_interviewer_profile_id is not null and not internal.is_active_member(a.organisation_id, p_interviewer_profile_id) then
    raise exception 'the interviewer must be a member of this agency' using errcode = 'CH400';
  end if;

  insert into public.recruitment_interviews
    (organisation_id, application_id, starts_at, duration_minutes, timezone, method, interviewer_profile_id,
     location, meeting_url, internal_notes, created_by_profile_id)
  values (a.organisation_id, a.id, p_starts_at, coalesce(p_duration_minutes, 30), p_timezone, p_method,
          p_interviewer_profile_id, nullif(btrim(p_location), ''), nullif(btrim(p_meeting_url), ''),
          nullif(btrim(p_internal_notes), ''), auth.uid())
  returning id into v_id;

  if a.status = 'shortlisted' then
    update public.recruitment_applications x set status = 'interview' where x.id = a.id;
    perform internal.recruitment_log(a, 'status_changed', a.status, 'interview', null);
  end if;
  perform internal.recruitment_log(a, 'interview_scheduled', null, null, null);
  perform internal.record_audit_event('recruitment.interview_scheduled', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('interview_id', v_id, 'method', p_method));
  if coalesce(p_notify_applicant, true) then
    perform internal.enqueue_recruitment_notifications('recruitment_interview_scheduled', a.id, v_id, null);
  end if;
  return v_id;
end;
$$;

-- p_action: reschedule | cancel | complete | no_show
create function public.recruitment_update_interview(
  p_interview_id uuid,
  p_action text,
  p_starts_at timestamptz default null,
  p_duration_minutes integer default null,
  p_timezone text default null,
  p_method public.recruitment_interview_method default null,
  p_location text default null,
  p_meeting_url text default null,
  p_outcome text default null,
  p_outcome_notes text default null,
  p_notify_applicant boolean default true
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.recruitment_interviews;
  a public.recruitment_applications;
begin
  perform internal.require_identity();
  select * into i from public.recruitment_interviews x where x.id = p_interview_id for update;
  if i.id is null then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  a := internal.recruitment_lock_application(i.application_id, 'recruitment.interviews.manage');
  if i.status not in ('scheduled', 'rescheduled') then
    raise exception 'this interview is closed' using errcode = 'CH409';
  end if;

  case p_action
    when 'reschedule' then
      if p_starts_at is null or p_starts_at <= now() then
        raise exception 'the interview must be in the future' using errcode = 'CH400';
      end if;
      if p_timezone is not null and not internal.recruitment_valid_timezone(p_timezone) then
        raise exception 'unknown timezone' using errcode = 'CH400';
      end if;
      update public.recruitment_interviews x
         set status = 'rescheduled', starts_at = p_starts_at,
             duration_minutes = coalesce(p_duration_minutes, x.duration_minutes),
             timezone = coalesce(p_timezone, x.timezone), method = coalesce(p_method, x.method),
             location = coalesce(nullif(btrim(p_location), ''), case when p_method is null then x.location end),
             meeting_url = coalesce(nullif(btrim(p_meeting_url), ''), case when p_method is null then x.meeting_url end),
             schedule_version = x.schedule_version + 1
       where x.id = i.id
      returning * into i;
      if coalesce(p_notify_applicant, true) then
        perform internal.enqueue_recruitment_notifications('recruitment_interview_rescheduled', a.id, i.id,
          i.schedule_version::text);
      end if;
    when 'cancel' then
      update public.recruitment_interviews x set status = 'cancelled' where x.id = i.id;
      if coalesce(p_notify_applicant, true) then
        perform internal.enqueue_recruitment_notifications('recruitment_interview_cancelled', a.id, i.id, null);
      end if;
    when 'complete' then
      if p_outcome is null or p_outcome not in ('advance', 'hold', 'not_progressing') then
        raise exception 'record an outcome' using errcode = 'CH400';
      end if;
      update public.recruitment_interviews x
         set status = 'completed', outcome = p_outcome, outcome_notes = nullif(btrim(p_outcome_notes), '')
       where x.id = i.id;
    when 'no_show' then
      update public.recruitment_interviews x
         set status = 'no_show', outcome_notes = nullif(btrim(p_outcome_notes), '')
       where x.id = i.id;
    else
      raise exception 'unknown action' using errcode = 'CH400';
  end case;

  perform internal.recruitment_log(a, 'interview_updated', null, null, null);
  perform internal.record_audit_event('recruitment.interview_updated', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('interview_id', i.id, 'action', p_action));
end;
$$;

-- -----------------------------------------------------------------------------
-- Conditional offers (records only; never a contract, never an activation)
-- -----------------------------------------------------------------------------
create function public.recruitment_record_offer(
  p_application_id uuid,
  p_discipline_key text default null,
  p_employment_type public.recruitment_employment_type default null,
  p_expected_start_date date default null,
  p_conditions text default null,
  p_internal_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.interviews.manage');
  v_id uuid;
begin
  if a.status not in ('shortlisted', 'interview', 'conditional_offer') then
    raise exception 'an offer needs a shortlisted or interviewed applicant' using errcode = 'CH409';
  end if;
  if exists (select 1 from public.recruitment_offers x where x.application_id = a.id and x.status in ('proposed', 'accepted')) then
    raise exception 'an offer is already open' using errcode = 'CH409';
  end if;
  if p_discipline_key is not null and not exists (select 1 from public.disciplines d where d.key = p_discipline_key) then
    raise exception 'unknown professional role' using errcode = 'CH400';
  end if;
  insert into public.recruitment_offers
    (organisation_id, application_id, discipline_key, employment_type, expected_start_date, conditions,
     internal_notes, created_by_profile_id)
  values (a.organisation_id, a.id, p_discipline_key, p_employment_type, p_expected_start_date,
          nullif(btrim(p_conditions), ''), nullif(btrim(p_internal_notes), ''), auth.uid())
  returning id into v_id;
  if a.status <> 'conditional_offer' then
    update public.recruitment_applications x set status = 'conditional_offer' where x.id = a.id;
    perform internal.recruitment_log(a, 'status_changed', a.status, 'conditional_offer', null);
  end if;
  perform internal.recruitment_log(a, 'offer_recorded', null, null, null);
  perform internal.record_audit_event('recruitment.offer_recorded', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('offer_id', v_id));
  return v_id;
end;
$$;

create function public.recruitment_set_offer_status(p_offer_id uuid, p_status public.recruitment_offer_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  f public.recruitment_offers;
  a public.recruitment_applications;
begin
  perform internal.require_identity();
  select * into f from public.recruitment_offers x where x.id = p_offer_id for update;
  if f.id is null then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  a := internal.recruitment_lock_application(f.application_id, 'recruitment.interviews.manage');
  if p_status = 'proposed' then
    raise exception 'invalid offer transition' using errcode = 'CH409';
  end if;
  update public.recruitment_offers x set status = p_status, decided_at = coalesce(x.decided_at, now()) where x.id = f.id;
  perform internal.recruitment_log(a, 'offer_updated', null, null, null);
  perform internal.record_audit_event('recruitment.offer_updated', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('offer_id', f.id, 'status', p_status));
end;
$$;

-- -----------------------------------------------------------------------------
-- Documents (audited gate; the server then mints a 60 s signed URL, which
-- Storage re-checks against the same rule)
-- -----------------------------------------------------------------------------
create function public.recruitment_authorize_document_access(p_document_id uuid)
returns table (object_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  doc public.recruitment_application_documents;
  v_allowed boolean := false;
  v_org uuid;
begin
  perform internal.require_identity();
  select d.* into doc from public.recruitment_application_documents d
  join public.recruitment_applications a on a.id = d.application_id and a.status <> 'draft'
  where d.id = p_document_id;

  if doc.id is not null then
    v_allowed := doc.status = 'clean' and doc.deleted_at is null
                 and authz.has_capability(doc.organisation_id, 'recruitment.documents.view');
    -- Privileged capability held at AAL1: ask for step-up (no access, no URL).
    if not v_allowed and doc.status = 'clean' and doc.deleted_at is null and exists (
         select 1 from internal.profile_capabilities(auth.uid(), doc.organisation_id) c
         where c.capability_key = 'recruitment.documents.view') then
      raise exception 'multi-factor authentication required' using errcode = 'CH402';
    end if;
  end if;

  -- Audit in the agency's history only when the caller belongs to it.
  v_org := case when doc.organisation_id is not null and authz.is_org_member(doc.organisation_id)
                then doc.organisation_id end;
  if not v_allowed then
    perform internal.record_audit_event('recruitment.document_access_denied', v_org,
      'recruitment_document', p_document_id, '{}'::jsonb);
    return;
  end if;
  perform internal.record_audit_event('recruitment.document_accessed', doc.organisation_id,
    'recruitment_application', doc.application_id,
    jsonb_build_object('document_id', doc.id, 'category', doc.category));
  return query select doc.storage_path;
end;
$$;

-- -----------------------------------------------------------------------------
-- Applicant → worker conversion
-- -----------------------------------------------------------------------------

-- Same-agency duplicate check only (exact, verified email). Never global.
create function public.recruitment_find_existing_worker(p_application_id uuid)
returns table (worker_id uuid, display_name text, worker_status public.worker_status)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.hire');
begin
  return query
    select w.id, p.display_name, w.status
    from public.agency_workers w
    join public.profiles p on p.id = w.profile_id
    join auth.users u on u.id = w.profile_id
    where w.agency_organisation_id = a.organisation_id
      and w.status <> 'terminated'
      and u.email_confirmed_at is not null
      and lower(u.email) = a.email;
end;
$$;

-- Returns the invitation token ONCE (for post-commit delivery), or the linked
-- worker, or already_converted = true for any repeat (no second conversion).
create function public.recruitment_hire_applicant(p_application_id uuid, p_link_worker_id uuid default null)
returns table (
  invite_id uuid,
  invite_token text,
  invite_expires_at timestamptz,
  invite_reissued boolean,
  linked_worker_id uuid,
  already_converted boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.hire');
  w public.agency_workers;
  v_invite record;
begin
  if a.converted_at is not null then
    return query select a.converted_invite_id, null::text, null::timestamptz, false, a.converted_worker_id, true;
    return;
  end if;
  if a.status not in ('shortlisted', 'interview', 'conditional_offer') then
    raise exception 'only shortlisted, interviewed or offered applicants can be hired' using errcode = 'CH409';
  end if;
  if a.email_verified_at is null then
    raise exception 'the applicant email is not verified' using errcode = 'CH409';
  end if;

  perform set_config('chelth.recruitment_hire', 'on', true);

  if p_link_worker_id is not null then
    -- Explicit link to an existing worker of THIS agency whose verified
    -- account email is the application email (verified identity).
    select w2.* into w from public.agency_workers w2
    join auth.users u on u.id = w2.profile_id and u.email_confirmed_at is not null and lower(u.email) = a.email
    where w2.id = p_link_worker_id and w2.agency_organisation_id = a.organisation_id and w2.status <> 'terminated';
    if w.id is null then
      raise exception 'that worker cannot be linked to this application' using errcode = 'CH403';
    end if;
    update public.recruitment_applications x
       set status = 'hired', converted_worker_id = w.id, converted_at = now(), converted_by_profile_id = auth.uid()
     where x.id = a.id;
    perform internal.recruitment_log(a, 'linked_worker', a.status, 'hired', null);
    perform internal.record_audit_event('recruitment.applicant_hired', a.organisation_id,
      'recruitment_application', a.id, jsonb_build_object('from', a.status));
    perform internal.record_audit_event('recruitment.applicant_converted', a.organisation_id,
      'recruitment_application', a.id, jsonb_build_object('mode', 'linked_existing_worker', 'worker_id', w.id));
    return query select null::uuid, null::text, null::timestamptz, false, w.id, false;
    return;
  end if;

  -- Duplicate protection (same agency): an existing member is linked, never
  -- re-invited or duplicated.
  if exists (
    select 1 from auth.users u
    join public.organisation_memberships m on m.profile_id = u.id and m.organisation_id = a.organisation_id
      and m.status in ('active', 'suspended')
    where lower(u.email) = a.email
  ) then
    raise exception 'this person already has an account in this agency' using errcode = 'CHK10';
  end if;

  -- The EXISTING invitation service: membership.invite (AAL2), role ceiling,
  -- one pending invitation per person (re-issued, never duplicated), audit.
  select * into v_invite from public.create_organisation_invite(a.organisation_id, a.email, 'agency.healthcare_worker');

  update public.recruitment_applications x
     set status = 'hired', converted_invite_id = v_invite.invite_id, converted_at = now(),
         converted_by_profile_id = auth.uid()
   where x.id = a.id;
  perform internal.recruitment_log(a, 'hired', a.status, 'hired', null);
  perform internal.record_audit_event('recruitment.applicant_hired', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('from', a.status));
  perform internal.record_audit_event('recruitment.applicant_converted', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('mode', 'invitation', 'invite_id', v_invite.invite_id));

  return query select v_invite.invite_id, v_invite.invite_token, v_invite.invite_expires_at,
                      v_invite.invite_reissued, null::uuid, false;
end;
$$;

-- Recovery for a conversion whose email did not arrive (or whose invitation
-- was revoked): rotates the SAME pending invitation, or issues a new one after
-- a revocation. Never converts again.
create function public.recruitment_resend_hire_invitation(p_application_id uuid)
returns table (invite_id uuid, invite_token text, invite_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.hire');
  v_status public.invite_status;
  v_new record;
begin
  if a.converted_invite_id is null or a.converted_worker_id is not null then
    raise exception 'there is no invitation to resend' using errcode = 'CH409';
  end if;
  select i.status into v_status from public.organisation_invites i where i.id = a.converted_invite_id;
  if v_status = 'accepted' then
    raise exception 'the invitation was already accepted' using errcode = 'CH409';
  end if;

  if v_status = 'pending' then
    select * into v_new from public.resend_organisation_invite(a.converted_invite_id);
  else
    select * into v_new from public.create_organisation_invite(a.organisation_id, a.email, 'agency.healthcare_worker');
    perform set_config('chelth.recruitment_hire', 'on', true);
    update public.recruitment_applications x set converted_invite_id = v_new.invite_id where x.id = a.id;
  end if;
  perform internal.recruitment_log(a, 'invitation_resent', null, null, null);
  return query select v_new.invite_id, v_new.invite_token, v_new.invite_expires_at;
end;
$$;

-- When a conversion invitation is accepted, the existing trigger has already
-- created the worker record (`onboarding`). Link it and transfer the mapped
-- professional role. Nothing is verified, activated or made eligible.
create function internal.link_recruitment_conversion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  w public.agency_workers;
  a public.recruitment_applications;
begin
  select * into w from public.agency_workers x
  where x.agency_organisation_id = new.organisation_id and x.profile_id = new.accepted_by_profile_id
    and x.status <> 'terminated'
  order by x.created_at desc limit 1;
  if w.id is null then
    return null;
  end if;
  for a in
    select * from public.recruitment_applications x
    where x.converted_invite_id = new.id and x.organisation_id = new.organisation_id
      and x.converted_worker_id is null
    for update
  loop
    update public.recruitment_applications x set converted_worker_id = w.id, last_activity_at = now() where x.id = a.id;
    insert into public.recruitment_application_events
      (organisation_id, application_id, event, actor_profile_id)
    values (a.organisation_id, a.id, 'worker_record_linked', new.accepted_by_profile_id);
    if a.discipline_key is not null then
      insert into public.agency_worker_disciplines (agency_organisation_id, agency_worker_id, discipline_key, assigned_by_profile_id)
      values (w.agency_organisation_id, w.id, a.discipline_key, a.converted_by_profile_id)
      on conflict (agency_worker_id, discipline_key) do nothing;
      if found then
        perform internal.record_audit_event('worker.discipline_changed', w.agency_organisation_id, 'worker', w.id,
          jsonb_build_object('discipline', a.discipline_key, 'assigned', true, 'via', 'recruitment'));
      end if;
    end if;
  end loop;
  return null;
end;
$$;

create trigger organisation_invites_link_recruitment
  after update of status on public.organisation_invites
  for each row
  when (new.status = 'accepted' and old.status is distinct from 'accepted')
  execute function internal.link_recruitment_conversion();

-- -----------------------------------------------------------------------------
-- Retention: legal hold and anonymisation (never for hired applicants)
-- -----------------------------------------------------------------------------
create function public.recruitment_set_legal_hold(p_application_id uuid, p_hold boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.retention.manage');
begin
  update public.recruitment_applications x set legal_hold = coalesce(p_hold, false) where x.id = a.id;
  perform internal.recruitment_log(a, 'legal_hold_changed', null, null, null);
  perform internal.record_audit_event('recruitment.legal_hold_changed', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('hold', coalesce(p_hold, false)));
end;
$$;

-- Removes applicant personal data from a rejected or withdrawn application,
-- keeping a minimal, non-identifying record (reference, dates, states) for
-- audit integrity. Returns object paths for the server to delete (the Storage
-- policy allows recruitment.retention.manage to delete deleted files only).
create function public.recruitment_anonymise_application(p_application_id uuid)
returns table (object_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_lock_application(p_application_id, 'recruitment.retention.manage');
begin
  if a.status not in ('rejected', 'withdrawn') then
    raise exception 'only rejected or withdrawn applications can be deleted' using errcode = 'CH409';
  end if;
  if a.legal_hold then
    raise exception 'this application is under a legal hold' using errcode = 'CHK06';
  end if;
  if a.anonymised_at is not null then
    return query select d.storage_path from public.recruitment_application_documents d
      join storage.objects o on o.bucket_id = 'recruitment-documents' and o.name = d.storage_path
      where d.application_id = a.id;
    return;
  end if;

  update public.recruitment_applications x set
    email = 'removed-' || replace(x.id::text, '-', '') || '@anonymised.invalid',
    first_name = 'Removed', last_name = 'applicant', preferred_name = null, phone = null,
    city = null, region = null, postal_code = null, professional_summary = null, other_role = null,
    specialties = '{}', care_settings = '{}', education = '[]', employment_history = '[]',
    declared_credentials = '[]', professional_references = '[]', answers = '{}',
    preferred_locations = null, travel_radius = null, travel_radius_unit = null,
    assigned_recruiter_profile_id = null, anonymised_at = now()
  where x.id = a.id;
  update public.recruitment_application_documents d set deleted_at = now()
   where d.application_id = a.id and d.deleted_at is null;
  delete from public.recruitment_notes n where n.application_id = a.id;
  update public.recruitment_interviews i
     set internal_notes = null, outcome_notes = null, location = null, meeting_url = null
   where i.application_id = a.id;
  update public.recruitment_offers f set internal_notes = null, conditions = null where f.application_id = a.id;
  update public.recruitment_application_events e set reason = null where e.application_id = a.id and e.reason is not null;
  delete from internal.notification_outbox o
   where o.recipient_application_id = a.id and o.state in ('pending', 'retry');
  insert into public.recruitment_application_events (organisation_id, application_id, event, actor_profile_id)
  values (a.organisation_id, a.id, 'anonymised', auth.uid());
  perform internal.record_audit_event('recruitment.application_deleted', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('mode', 'anonymised'));

  return query select d.storage_path from public.recruitment_application_documents d
    join storage.objects o on o.bucket_id = 'recruitment-documents' and o.name = d.storage_path
    where d.application_id = a.id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Overview (real counts only)
-- -----------------------------------------------------------------------------
create function public.recruitment_overview(p_organisation_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from timestamptz;
  v_to timestamptz;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.view');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'invalid date range' using errcode = 'CH400';
  end if;
  v_from := p_from::timestamp at time zone 'UTC';
  v_to := (p_to + 1)::timestamp at time zone 'UTC';

  return jsonb_build_object(
    'received', (select count(*) from public.recruitment_applications a
                 where a.organisation_id = p_organisation_id and a.status <> 'draft'
                   and a.submitted_at >= v_from and a.submitted_at < v_to),
    'pipeline', (select coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb) from (
                   select a.status::text as status, count(*) as n from public.recruitment_applications a
                   where a.organisation_id = p_organisation_id and a.status <> 'draft'
                   group by a.status) s),
    'received_by_status', (select coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb) from (
                   select a.status::text as status, count(*) as n from public.recruitment_applications a
                   where a.organisation_id = p_organisation_id and a.status <> 'draft'
                     and a.submitted_at >= v_from and a.submitted_at < v_to
                   group by a.status) s),
    'interviews_upcoming', (select count(*) from public.recruitment_interviews i
                   where i.organisation_id = p_organisation_id and i.status in ('scheduled', 'rescheduled')
                     and i.starts_at >= now()),
    'hired_in_range', (select count(*) from public.recruitment_applications a
                   where a.organisation_id = p_organisation_id and a.converted_at >= v_from and a.converted_at < v_to),
    'series', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', d.n) order by d.day), '[]'::jsonb)
               from (
                 select g::date as day,
                        (select count(*) from public.recruitment_applications a
                         where a.organisation_id = p_organisation_id and a.status <> 'draft'
                           and a.submitted_at >= g and a.submitted_at < g + interval '1 day') as n
                 from generate_series(v_from, v_to - interval '1 day', interval '1 day') g
               ) d),
    'open_jobs', (select count(*) from public.recruitment_job_openings j
                  where j.organisation_id = p_organisation_id and j.status = 'published'),
    'recent', (select coalesce(jsonb_agg(r order by r.submitted_at desc), '[]'::jsonb) from (
                 select a.id, a.reference, a.first_name, a.last_name, a.status, a.submitted_at,
                        a.discipline_key, a.other_role,
                        (select j.title from public.recruitment_job_openings j where j.id = a.job_opening_id) as job_title
                 from public.recruitment_applications a
                 where a.organisation_id = p_organisation_id and a.status <> 'draft'
                 order by a.submitted_at desc limit 6) r)
  );
end;
$$;

-- People who can be assigned or interview (recruitment.view holders).
create function public.recruitment_list_team(p_organisation_id uuid)
returns table (profile_id uuid, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.view');
  return query
    select m.profile_id, p.display_name
    from public.organisation_memberships m
    join public.profiles p on p.id = m.profile_id and p.status = 'active'
    where m.organisation_id = p_organisation_id and m.status = 'active'
      and exists (select 1 from internal.profile_capabilities(m.profile_id, p_organisation_id) c
                  where c.capability_key = 'recruitment.view')
    order by p.display_name nulls last, m.profile_id;
end;
$$;

-- Status of the worker invitation a hire issued (no email, no token):
-- organisation_invites has no table policies, so recruiters read only this.
create function public.recruitment_hire_invitation_status(p_application_id uuid)
returns table (invite_status text, invite_expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications;
begin
  perform internal.require_identity();
  select * into a from public.recruitment_applications x where x.id = p_application_id;
  if a.id is null or a.status = 'draft' then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  perform internal.require_capability(a.organisation_id, 'recruitment.view');
  return query
    select i.status::text, i.expires_at from public.organisation_invites i
    where i.id = a.converted_invite_id and i.organisation_id = a.organisation_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Document scanning: the SAME scan worker and dispatch as credential
-- documents (20261009100000). The kick now also fires for due recruitment
-- uploads; the scanner principal reads backlog counts (no identifiers).
-- -----------------------------------------------------------------------------
create or replace function internal.request_document_scan_dispatch()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (
    select 1 from internal.document_scan_queue q
    where (q.state = 'pending' and q.next_attempt_at <= now())
       or (q.state = 'processing' and q.claimed_until < now())
  ) and not exists (
    select 1 from internal.recruitment_document_scan_queue q
    where (q.state = 'pending' and q.next_attempt_at <= now())
       or (q.state = 'processing' and q.claimed_until < now())
  ) then
    return 'idle';
  end if;

  select max(case when s.name = 'chelth_document_scan_url' then s.decrypted_secret end),
         max(case when s.name = 'chelth_document_scan_secret' then s.decrypted_secret end)
    into v_url, v_secret
  from vault.decrypted_secrets s
  where s.name in ('chelth_document_scan_url', 'chelth_document_scan_secret');

  if v_url is null or v_secret is null or v_url !~ '^https://' then
    return 'not_configured';
  end if;
  if not exists (select 1 from pg_catalog.pg_extension e where e.extname = 'pg_net') then
    return 'pg_net_missing';
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  return 'requested';
end;
$$;

create function public.recruitment_document_scan_health()
returns table (
  pending_due integer,
  retrying integer,
  processing integer,
  failed integer,
  stuck integer,
  oldest_scanning_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not authz.is_document_scanner() then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  return query select
    (select count(*)::int from internal.recruitment_document_scan_queue q
      where q.state = 'pending' and q.next_attempt_at <= now()),
    (select count(*)::int from internal.recruitment_document_scan_queue q
      where q.state = 'pending' and q.attempts > 0),
    (select count(*)::int from internal.recruitment_document_scan_queue q where q.state = 'processing'),
    (select count(*)::int from internal.recruitment_document_scan_queue q where q.state = 'failed'),
    (select count(*)::int from public.recruitment_application_documents d
      where d.status = 'scanning' and d.deleted_at is null
        and d.status_changed_at < now() - (select s.document_scan_stuck_after from internal.operations_settings s)),
    (select min(d.status_changed_at) from public.recruitment_application_documents d
      where d.status = 'scanning' and d.deleted_at is null);
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke all on function
  internal.request_document_scan_dispatch(),
  public.recruitment_document_scan_health(),
  public.recruitment_hire_invitation_status(uuid),
  internal.enqueue_recruitment_notifications(internal.notification_event, uuid, uuid, text),
  internal.recruitment_notification_template(uuid),
  internal.notification_template(uuid),
  internal.recruitment_lock_application(uuid, text),
  internal.recruitment_log(public.recruitment_applications, text, public.recruitment_application_status, public.recruitment_application_status, text),
  internal.is_active_member(uuid, uuid),
  internal.recruitment_valid_timezone(text),
  internal.link_recruitment_conversion(),
  public.recruitment_ensure_setup(uuid),
  public.recruitment_save_page(uuid, text, text, text, text, text, text, boolean, text),
  public.recruitment_set_page_published(uuid, boolean),
  public.recruitment_save_retention(uuid, integer, integer),
  public.recruitment_save_form(uuid, jsonb),
  public.recruitment_save_job(uuid, uuid, text, text, text, public.recruitment_employment_type[], text, text, text, text, text[], numeric, numeric, text, text, date),
  public.recruitment_set_job_status(uuid, public.recruitment_job_status),
  public.recruitment_transition_application(uuid, public.recruitment_application_status, text, boolean),
  public.recruitment_assign_recruiter(uuid, uuid),
  public.recruitment_add_note(uuid, text),
  public.recruitment_schedule_interview(uuid, timestamptz, integer, text, public.recruitment_interview_method, uuid, text, text, text, boolean),
  public.recruitment_update_interview(uuid, text, timestamptz, integer, text, public.recruitment_interview_method, text, text, text, text, boolean),
  public.recruitment_record_offer(uuid, text, public.recruitment_employment_type, date, text, text),
  public.recruitment_set_offer_status(uuid, public.recruitment_offer_status),
  public.recruitment_authorize_document_access(uuid),
  public.recruitment_find_existing_worker(uuid),
  public.recruitment_hire_applicant(uuid, uuid),
  public.recruitment_resend_hire_invitation(uuid),
  public.recruitment_set_legal_hold(uuid, boolean),
  public.recruitment_anonymise_application(uuid),
  public.recruitment_overview(uuid, date, date),
  public.recruitment_list_team(uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.recruitment_document_scan_health(),
  public.recruitment_hire_invitation_status(uuid),
  public.recruitment_ensure_setup(uuid),
  public.recruitment_save_page(uuid, text, text, text, text, text, text, boolean, text),
  public.recruitment_set_page_published(uuid, boolean),
  public.recruitment_save_retention(uuid, integer, integer),
  public.recruitment_save_form(uuid, jsonb),
  public.recruitment_save_job(uuid, uuid, text, text, text, public.recruitment_employment_type[], text, text, text, text, text[], numeric, numeric, text, text, date),
  public.recruitment_set_job_status(uuid, public.recruitment_job_status),
  public.recruitment_transition_application(uuid, public.recruitment_application_status, text, boolean),
  public.recruitment_assign_recruiter(uuid, uuid),
  public.recruitment_add_note(uuid, text),
  public.recruitment_schedule_interview(uuid, timestamptz, integer, text, public.recruitment_interview_method, uuid, text, text, text, boolean),
  public.recruitment_update_interview(uuid, text, timestamptz, integer, text, public.recruitment_interview_method, text, text, text, text, boolean),
  public.recruitment_record_offer(uuid, text, public.recruitment_employment_type, date, text, text),
  public.recruitment_set_offer_status(uuid, public.recruitment_offer_status),
  public.recruitment_authorize_document_access(uuid),
  public.recruitment_find_existing_worker(uuid),
  public.recruitment_hire_applicant(uuid, uuid),
  public.recruitment_resend_hire_invitation(uuid),
  public.recruitment_set_legal_hold(uuid, boolean),
  public.recruitment_anonymise_application(uuid),
  public.recruitment_overview(uuid, date, date),
  public.recruitment_list_team(uuid)
to authenticated;
