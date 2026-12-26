-- =============================================================================
-- Migration: recruitment_completion
-- Stage:     P0-E9-4A.3-R1 (recruitment completion, branding and onboarding
--            continuity)
--
-- Purpose (additive; no existing record is rewritten except the one role
-- mapping called out in §1)
--   1. Hiring authority. Final hiring belongs to Agency Admin and Operations
--      Manager. Recruiters keep review, shortlist, interview and conditional
--      offers; a recruiter hires only with the delegated Hiring Authority role
--      (the existing multi-role membership model: no new permissions engine).
--   2. Agency logo for the public recruitment page. The server decodes,
--      bounds, re-encodes and strips the upload (src/lib/images/logo.ts); the
--      database accepts ONLY a re-encoded PNG whose structure it verifies
--      itself (signature, IHDR dimensions, chunk allow-list), so metadata or
--      other payloads cannot be stored even by a direct RPC call. Bytes live
--      in the database and leave it only through authorised per-request
--      routes (the financial-export pattern): no Storage path, URL or
--      identifier is ever exposed.
--   3. Custom question safeguards. A save is refused (CHK11) when a custom
--      question asks for bank or card details, passwords, or government
--      identity numbers. Historical form versions are untouched.
--   4. Retention preview. Aggregate, read-only counts for retention managers
--      (AAL2). Nothing is deleted or scheduled.
--   5. Onboarding continuity. After a hired applicant accepts the invitation,
--      THEY review what carries over (their name; the role and start date the
--      agency decided), turn declared credentials into UNVERIFIED drafts of
--      their own, and copy clean application documents into their own
--      credential evidence (re-uploaded and re-scanned). The link is the
--      explicit application → worker record relationship, never an email
--      match.
--
-- Verified by: supabase/tests/security/370_recruitment_completion.test.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Hiring authority
-- -----------------------------------------------------------------------------
insert into public.roles (key, organisation_type, name, description, is_owner_role) values
  ('agency.hiring_authority', 'agency', 'Hiring Authority',
   'Delegated final hiring for recruitment. Add it to a Recruiter who may hire.', false);

insert into public.role_capabilities (role_key, capability_key) values
  ('agency.hiring_authority', 'recruitment.view'),
  ('agency.hiring_authority', 'recruitment.hire');

-- Recruiters review, shortlist, interview and record conditional offers.
-- Final hiring needs Agency Admin, Operations Manager or delegated Hiring
-- Authority. (Recruitment is not deployed anywhere yet: no recruiter has
-- hired through this mapping in production.)
delete from public.role_capabilities
 where role_key = 'agency.recruiter' and capability_key = 'recruitment.hire';

-- -----------------------------------------------------------------------------
-- 2. Agency logo
-- -----------------------------------------------------------------------------
-- Structural PNG check: signature, IHDR first (13 bytes, matching the stated
-- dimensions), only rendering chunks (no text, EXIF, ICC or private chunks),
-- IEND last with nothing after it.
create function internal.recruitment_png_ok(p_content bytea, p_width integer, p_height integer)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_size integer := octet_length(p_content);
  v_pos integer := 8;
  v_len bigint;
  v_type text;
begin
  if p_content is null or v_size < 45
     or substring(p_content from 1 for 8) <> '\x89504e470d0a1a0a'::bytea then
    return false;
  end if;
  while v_pos + 12 <= v_size loop
    v_len := (get_byte(p_content, v_pos)::bigint << 24) + (get_byte(p_content, v_pos + 1) << 16)
           + (get_byte(p_content, v_pos + 2) << 8) + get_byte(p_content, v_pos + 3);
    if v_len > v_size - v_pos - 12 then
      return false;
    end if;
    v_type := encode(substring(p_content from v_pos + 5 for 4), 'escape');
    if v_pos = 8 then
      if v_type <> 'IHDR' or v_len <> 13
         or ((get_byte(p_content, 16)::bigint << 24) + (get_byte(p_content, 17) << 16)
             + (get_byte(p_content, 18) << 8) + get_byte(p_content, 19)) <> p_width
         or ((get_byte(p_content, 20)::bigint << 24) + (get_byte(p_content, 21) << 16)
             + (get_byte(p_content, 22) << 8) + get_byte(p_content, 23)) <> p_height then
        return false;
      end if;
    elsif v_type not in ('PLTE', 'tRNS', 'pHYs', 'IDAT', 'IEND') then
      return false;
    end if;
    if v_type = 'IEND' then
      return v_len = 0 and v_pos + 12 = v_size;
    end if;
    v_pos := v_pos + 12 + v_len::integer;
  end loop;
  return false;
end;
$$;

create table public.recruitment_page_logos (
  organisation_id uuid primary key references public.recruitment_pages (organisation_id) on delete cascade,
  content bytea not null check (octet_length(content) between 45 and 524288),
  width integer not null check (width between 16 and 1024),
  height integer not null check (height between 16 and 1024),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  updated_by_profile_id uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (internal.recruitment_png_ok(content, width, height))
);

comment on table public.recruitment_page_logos is
  'Agency recruitment logo: a server re-encoded PNG verified by the database. Served only through authorised routes; never through Storage.';

alter table public.recruitment_page_logos enable row level security;
-- Staff see that a logo exists (dimensions, version); the bytes are read only
-- through recruitment_get_logo / recruitment_intake_get_logo.
grant select (organisation_id, width, height, sha256, updated_at) on public.recruitment_page_logos to authenticated;
create policy recruitment_page_logos_select on public.recruitment_page_logos
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create function public.recruitment_set_logo(
  p_organisation_id uuid,
  p_png_base64 text,
  p_width integer,
  p_height integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_content bytea;
  v_sha text;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.publish');
  if not exists (select 1 from public.recruitment_pages p where p.organisation_id = p_organisation_id) then
    raise exception 'set up recruitment first' using errcode = 'CH409';
  end if;
  if p_png_base64 is null or char_length(p_png_base64) > 700000 then
    raise exception 'invalid logo' using errcode = 'CHK12';
  end if;
  begin
    v_content := decode(p_png_base64, 'base64');
  exception when others then
    raise exception 'invalid logo' using errcode = 'CHK12';
  end;
  if octet_length(v_content) > 524288
     or p_width not between 16 and 1024 or p_height not between 16 and 1024
     or not internal.recruitment_png_ok(v_content, p_width, p_height) then
    raise exception 'invalid logo' using errcode = 'CHK12';
  end if;
  if not internal.consume_rate_limit('recruitment.logo:' || p_organisation_id, 30, interval '1 day') then
    raise exception 'too many logo changes' using errcode = 'CH429';
  end if;
  v_sha := encode(sha256(v_content), 'hex');
  insert into public.recruitment_page_logos (organisation_id, content, width, height, sha256, updated_by_profile_id)
  values (p_organisation_id, v_content, p_width, p_height, v_sha, auth.uid())
  on conflict (organisation_id) do update
    set content = excluded.content, width = excluded.width, height = excluded.height,
        sha256 = excluded.sha256, updated_by_profile_id = excluded.updated_by_profile_id, updated_at = now();
  perform internal.record_audit_event('recruitment.logo_updated', p_organisation_id, 'organisation',
    p_organisation_id, jsonb_build_object('width', p_width, 'height', p_height, 'bytes', octet_length(v_content)));
  return v_sha;
end;
$$;

create function public.recruitment_remove_logo(p_organisation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.publish');
  delete from public.recruitment_page_logos l where l.organisation_id = p_organisation_id;
  if found then
    perform internal.record_audit_event('recruitment.logo_removed', p_organisation_id, 'organisation',
      p_organisation_id, '{}'::jsonb);
  end if;
end;
$$;

-- Staff preview (recruitment.view): published or not.
create function public.recruitment_get_logo(p_organisation_id uuid)
returns table (content_base64 text, sha256 text)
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
    select encode(l.content, 'base64'), l.sha256 from public.recruitment_page_logos l
    where l.organisation_id = p_organisation_id;
end;
$$;

-- Public: only an intentionally published page of an active agency, by slug.
create function public.recruitment_intake_get_logo(p_slug text)
returns table (content_base64 text, sha256 text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform internal.require_recruitment_intake();
  if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_slug) > 63 then
    return;
  end if;
  return query
    select encode(l.content, 'base64'), l.sha256
    from public.recruitment_pages p
    join public.organisations o on o.id = p.organisation_id and o.status = 'active'
    join public.recruitment_page_logos l on l.organisation_id = p.organisation_id
    where p.public_slug = p_slug and p.is_published;
end;
$$;

-- The public page carries the logo VERSION (for cache-busting), never bytes.
create or replace function public.recruitment_intake_get_page(p_slug text, p_job_slug text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.recruitment_pages;
  o public.organisations;
  v public.recruitment_form_versions;
  j public.recruitment_job_openings;
  v_jobs jsonb;
begin
  perform internal.require_recruitment_intake();
  if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_slug) > 63 then
    return null;
  end if;
  select * into p from public.recruitment_pages x where x.public_slug = p_slug and x.is_published;
  if p.organisation_id is null then
    return null;
  end if;
  select * into o from public.organisations x where x.id = p.organisation_id and x.status = 'active';
  if o.id is null then
    return null;
  end if;
  select * into v from public.recruitment_form_versions x
  where x.organisation_id = p.organisation_id order by x.version desc limit 1;
  if v.id is null then
    return null;
  end if;

  if p_job_slug is not null then
    if p_job_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_job_slug) > 63 then
      return null;
    end if;
    -- Same agency only: the opening is looked up WITHIN the page's agency.
    select * into j from public.recruitment_job_openings x
    where x.organisation_id = p.organisation_id and x.slug = p_job_slug;
    if j.id is null or not internal.recruitment_job_accepting(j) then
      return null;
    end if;
  end if;

  select coalesce(jsonb_agg(internal.recruitment_job_public(x, false) order by x.published_at desc nulls last, x.title), '[]'::jsonb)
    into v_jobs
  from public.recruitment_job_openings x
  where x.organisation_id = p.organisation_id and internal.recruitment_job_accepting(x);

  return jsonb_strip_nulls(jsonb_build_object(
    'slug', p.public_slug,
    'agency_name', o.name,
    'locale', o.locale,
    'headline', p.headline,
    'introduction', p.introduction,
    'accent_color', p.accent_color,
    'logo_version', (select left(l.sha256, 16) from public.recruitment_page_logos l where l.organisation_id = p.organisation_id),
    'contact_email', case when p.show_contact then p.contact_email end,
    'contact_phone', case when p.show_contact then p.contact_phone end,
    'privacy_notice', p.privacy_notice,
    'privacy_notice_version', p.privacy_notice_version,
    'consent_version', internal.recruitment_consent_version(),
    'form_version', v.version,
    'form', v.definition,
    'jobs', v_jobs,
    'job', case when j.id is not null then internal.recruitment_job_public(j, true) end,
    'disciplines', (select coalesce(jsonb_agg(jsonb_build_object('key', d.key, 'name', d.name) order by d.name), '[]'::jsonb)
                    from public.disciplines d where d.is_active)
  ));
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Custom question safeguards
-- -----------------------------------------------------------------------------
-- Returns the prohibited category a text asks for, or NULL. Deliberately
-- narrow phrases (word boundaries), so ordinary healthcare questions pass:
-- "BLS card", "NMC PIN", "bank holidays", "a valid passport for travel".
-- Mirrored for instant feedback by src/lib/domain/recruitment-questions.ts
-- (parity is tested). Wording checks never guarantee legal compliance.
create function internal.recruitment_prohibited_request(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_text is null then null
    when p_text ~* '\m(bank|banking|checking|savings|current)\s+account'
      or p_text ~* '\mbank\s+(details|information|info)\M'
      or p_text ~* '\mrouting\s+(number|no)\M'
      or p_text ~* '\msort\s*code\M'
      or p_text ~* '\m(iban|swift\s+code|bic\s+code)\M' then 'bank_details'
    when p_text ~* '\m(credit|debit|payment)\s+card'
      or p_text ~* '\m(cvv2?|cvc2?)\M'
      or p_text ~* '\mcard\s+(security|verification)\s+(code|number|value)' then 'payment_card'
    when p_text ~* '\mpass(word|code|phrase)s?\M' then 'password'
    when p_text ~* '\msocial\s+security\M'
      or p_text ~* '\mssn\M'
      or p_text ~* '\msocial\s+insurance\s+(number|no)\M' then 'social_security_number'
    when p_text ~* '\mnational\s+insurance\M'
      or p_text ~* '\mni\s+(number|no)\M'
      or p_text ~* '\mnino\M' then 'national_insurance_number'
    when p_text ~* '\mpassport\s+(number|no|details|copy|scan|photo)' then 'passport_number'
    when p_text ~* '\m(driver|drivers|driving)(''s|’s)?\s+licen[cs]e\s+(number|no)\M'
      or p_text ~* '\m(taxpayer|tax)\s+(id|identification|reference)\M'
      or p_text ~* '\mitin\M'
      or p_text ~* '\malien\s+(registration\s+)?number\M' then 'government_id_number'
  end
$$;

create function internal.recruitment_form_prohibited(p_definition jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select min(q ->> 'key') from jsonb_array_elements(coalesce(p_definition -> 'questions', '[]'::jsonb)) q
  where internal.recruitment_prohibited_request(q ->> 'label') is not null
     or internal.recruitment_prohibited_request(q ->> 'help') is not null
     or exists (select 1 from jsonb_array_elements_text(
                  case when jsonb_typeof(q -> 'options') = 'array' then q -> 'options' else '[]'::jsonb end) o
                where internal.recruitment_prohibited_request(o) is not null)
$$;

-- Same as 20261020100300 plus the safeguard. Earlier versions are never
-- re-validated (they stay exactly as applicants saw them).
create or replace function public.recruitment_save_form(p_organisation_id uuid, p_definition jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version integer;
  v_blocked text;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.forms.manage');
  if not internal.recruitment_form_definition_valid(p_definition) then
    raise exception 'invalid form definition' using errcode = 'CH400';
  end if;
  v_blocked := internal.recruitment_form_prohibited(p_definition);
  if v_blocked is not null then
    raise exception 'a question asks for prohibited information' using errcode = 'CHK11', detail = v_blocked;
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
-- 4. Retention preview (read-only)
-- -----------------------------------------------------------------------------
-- Aggregate counts only: no names, emails, references or ids. Uses the
-- agency's own configured periods; it introduces no legal assumption.
create function public.recruitment_retention_preview(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.recruitment_pages;
  v_result jsonb;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.retention.manage');
  select * into p from public.recruitment_pages x where x.organisation_id = p_organisation_id;
  if p.organisation_id is null then
    return null;
  end if;

  with apps as (
    select a.id, a.status, a.legal_hold, a.draft_expires_at,
           (a.status in ('rejected', 'withdrawn') and a.anonymised_at is null
            and a.status_changed_at <= now() - make_interval(days => p.retention_unsuccessful_days)) as past_retention
    from public.recruitment_applications a
    where a.organisation_id = p_organisation_id
  ),
  docs as (
    select d.id, d.application_id, d.status, d.deleted_at, d.created_at,
           o.id is not null as has_object,
           coalesce((o.metadata ->> 'size')::bigint, 0) as bytes
    from public.recruitment_application_documents d
    left join storage.objects o on o.bucket_id = 'recruitment-documents' and o.name = d.storage_path
    where d.organisation_id = p_organisation_id
  ),
  eligible as (
    select d.* from docs d join apps a on a.id = d.application_id
    where d.has_object and (
      d.deleted_at is not null or d.status = 'rejected'
      or (a.status = 'draft' and (a.draft_expires_at <= now()
          or (d.status = 'upload_pending' and d.created_at < now() - interval '2 hours')))
      or (a.past_retention and not a.legal_hold))
  )
  select jsonb_build_object(
    'retention_unsuccessful_days', p.retention_unsuccessful_days,
    'retention_draft_days', p.retention_draft_days,
    'expired_drafts', (select count(*) from apps where status = 'draft' and draft_expires_at <= now()),
    'abandoned_uploads', (select count(*) from docs d join apps a on a.id = d.application_id
                          where d.deleted_at is null and d.status = 'upload_pending'
                            and d.created_at < now() - interval '2 hours'),
    'files_awaiting_removal', (select count(*) from docs where has_object and (deleted_at is not null or status = 'rejected')),
    'rejected_past_retention', (select count(*) from apps where past_retention and status = 'rejected' and not legal_hold),
    'withdrawn_past_retention', (select count(*) from apps where past_retention and status = 'withdrawn' and not legal_hold),
    'legal_hold_past_retention', (select count(*) from apps where past_retention and legal_hold),
    'legal_hold_total', (select count(*) from apps where legal_hold),
    'excluded_hired', (select count(*) from apps where status = 'hired'),
    'quarantined_files', (select count(*) from docs where has_object and deleted_at is null and status = 'quarantined'),
    'eligible_objects', (select count(*) from eligible),
    'eligible_bytes', (select coalesce(sum(bytes), 0) from eligible),
    'generated_at', now()
  ) into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Onboarding continuity
-- -----------------------------------------------------------------------------
alter table public.recruitment_applications
  add column worker_details_confirmed_at timestamptz;

comment on column public.recruitment_applications.worker_details_confirmed_at is
  'When the hired worker reviewed and confirmed what carried over from this application.';

alter table public.recruitment_application_events
  drop constraint recruitment_application_events_event_check;
alter table public.recruitment_application_events
  add constraint recruitment_application_events_event_check check (event in (
    'submitted', 'status_changed', 'assigned', 'interview_scheduled', 'interview_updated',
    'offer_recorded', 'offer_updated', 'hired', 'linked_worker', 'worker_record_linked',
    'invitation_resent', 'anonymised', 'legal_hold_changed', 'applicant_updated',
    'worker_details_confirmed', 'credential_drafted', 'document_reused'));

-- Provenance of everything a worker carried over (no values: ids only).
create table public.recruitment_onboarding_transfers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  profile_id uuid not null references public.profiles (id) on delete restrict,
  kind text not null check (kind in ('credential_draft', 'document_copy')),
  declared_index smallint check (declared_index between 0 and 49),
  credential_id uuid references public.credentials (id) on delete restrict,
  source_document_id uuid references public.recruitment_application_documents (id) on delete set null,
  credential_document_id uuid references public.credential_documents (id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade,
  check (kind <> 'credential_draft' or (declared_index is not null and credential_id is not null)),
  check (kind <> 'document_copy' or credential_document_id is not null)
);

create unique index recruitment_onboarding_one_draft_per_declaration
  on public.recruitment_onboarding_transfers (application_id, declared_index) where kind = 'credential_draft';
create unique index recruitment_onboarding_one_copy_per_version
  on public.recruitment_onboarding_transfers (source_document_id, credential_document_id) where kind = 'document_copy';
create index recruitment_onboarding_transfers_app_idx on public.recruitment_onboarding_transfers (application_id);

alter table public.recruitment_onboarding_transfers enable row level security;
grant select on public.recruitment_onboarding_transfers to authenticated;
create policy recruitment_onboarding_transfers_select on public.recruitment_onboarding_transfers
  for select to authenticated
  using (profile_id = auth.uid() or authz.has_capability(organisation_id, 'recruitment.view'));

-- Short-lived, single-document read grant for the worker's own copy (the
-- same idea as the scanner's claim). No API access.
create table internal.recruitment_document_reuse_grants (
  document_id uuid not null references public.recruitment_application_documents (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  primary key (document_id, profile_id)
);
alter table internal.recruitment_document_reuse_grants enable row level security;
revoke all on internal.recruitment_document_reuse_grants from public, anon, authenticated;

-- The caller's own hired application, linked to the caller's CURRENT worker
-- record in the same agency through the explicit conversion link. Anything
-- else (another person, another agency, a terminated record, an anonymised
-- application) is indistinguishable: CH403.
create function internal.recruitment_worker_application(p_application_id uuid)
returns public.recruitment_applications
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications;
begin
  perform internal.require_identity();
  select x.* into a from public.recruitment_applications x
  join public.agency_workers w on w.id = x.converted_worker_id and w.agency_organisation_id = x.organisation_id
  where x.id = p_application_id and x.status = 'hired' and x.anonymised_at is null
    and w.profile_id = auth.uid() and w.status <> 'terminated'
  for update of x;
  if a.id is null or not authz.is_org_member(a.organisation_id) then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  return a;
end;
$$;

-- Name the worker would carry over: preferred name if given, else first name.
create function internal.recruitment_application_name(a public.recruitment_applications)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(coalesce(nullif(btrim(a.preferred_name), ''), a.first_name) || ' ' || a.last_name), 120)
$$;

create function public.recruitment_worker_onboarding(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications;
  w public.agency_workers;
begin
  perform internal.require_identity();
  select x.* into a from public.recruitment_applications x
  join public.agency_workers w2 on w2.id = x.converted_worker_id and w2.agency_organisation_id = x.organisation_id
  where x.organisation_id = p_organisation_id and x.status = 'hired' and x.anonymised_at is null
    and w2.profile_id = auth.uid() and w2.status <> 'terminated'
  order by x.converted_at desc limit 1;
  if a.id is null or not authz.is_org_member(p_organisation_id) then
    return null;
  end if;
  select * into w from public.agency_workers x where x.id = a.converted_worker_id;

  -- Only what the worker may see of their own application. Never: notes,
  -- interviews, offers' internal notes or conditions, reasons, references,
  -- screening answers, contact or availability details.
  return jsonb_build_object(
    'application_id', a.id,
    'reference', a.reference,
    'confirmed_at', a.worker_details_confirmed_at,
    'display_name', (select p.display_name from public.profiles p where p.id = auth.uid()),
    'application_name', internal.recruitment_application_name(a),
    'role', (select d.name from public.disciplines d where d.key = a.discipline_key),
    'assigned_roles', (select coalesce(jsonb_agg(d.name order by d.name), '[]'::jsonb)
                       from public.agency_worker_disciplines wd join public.disciplines d on d.key = wd.discipline_key
                       where wd.agency_worker_id = w.id),
    'start_date', w.start_date,
    'declared_credentials', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'index', e.ord - 1,
        'name', e.value ->> 'name',
        'issuing_authority', e.value ->> 'issuing_authority',
        'jurisdiction', e.value ->> 'jurisdiction',
        'expiry_date', e.value ->> 'expiry_date',
        'credential_type_key', ct.key,
        'credential_type_name', ct.name,
        'requires_number', coalesce(ct.requires_credential_number, false),
        'requires_issue_date', coalesce(ct.requires_issue_date, false),
        'requires_expiry_date', coalesce(ct.requires_expiry_date, false),
        'jurisdiction_rule', ct.jurisdiction_rule,
        'credential_id', t.credential_id) order by e.ord), '[]'::jsonb)
      from jsonb_array_elements(a.declared_credentials) with ordinality e(value, ord)
      left join public.credential_types ct on ct.key = e.value ->> 'credential_type_key' and ct.is_active
        and (ct.owner_organisation_id is null or ct.owner_organisation_id = a.organisation_id)
      left join public.recruitment_onboarding_transfers t
        on t.application_id = a.id and t.kind = 'credential_draft' and t.declared_index = e.ord - 1),
    'documents', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'category', d.category, 'file_name', d.display_name,
        'mime_type', d.mime_type, 'size_bytes', d.declared_size_bytes) order by d.created_at), '[]'::jsonb)
      from public.recruitment_application_documents d
      where d.application_id = a.id and d.deleted_at is null and d.status = 'clean'
        and d.mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
    'draft_credentials', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'credential_id', c.id, 'credential_type_name', ct.name, 'version_id', v.id,
        'copied_document_ids', (select coalesce(jsonb_agg(t2.source_document_id), '[]'::jsonb)
                                from public.recruitment_onboarding_transfers t2
                                join public.credential_documents cd on cd.id = t2.credential_document_id
                                where t2.kind = 'document_copy' and cd.credential_version_id = v.id))
        order by t.created_at), '[]'::jsonb)
      from public.recruitment_onboarding_transfers t
      join public.credentials c on c.id = t.credential_id and c.profile_id = auth.uid()
      join public.credential_types ct on ct.key = c.credential_type_key
      join public.credential_versions v on v.credential_id = c.id and v.status = 'draft'
      where t.application_id = a.id and t.kind = 'credential_draft')
  );
end;
$$;

create function public.recruitment_worker_confirm_details(p_application_id uuid, p_use_application_name boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_worker_application(p_application_id);
  v_name text := internal.recruitment_application_name(a);
  v_changed boolean := false;
begin
  -- The worker's confirmed name changes only on this explicit choice.
  if coalesce(p_use_application_name, false) then
    update public.profiles p set display_name = v_name
     where p.id = auth.uid() and p.display_name is distinct from v_name;
    v_changed := found;
  end if;
  update public.recruitment_applications x
     set worker_details_confirmed_at = coalesce(x.worker_details_confirmed_at, now())
   where x.id = a.id;
  insert into public.recruitment_application_events (organisation_id, application_id, event, actor_profile_id)
  values (a.organisation_id, a.id, 'worker_details_confirmed', auth.uid());
  perform internal.record_audit_event('recruitment.worker_details_confirmed', a.organisation_id,
    'recruitment_application', a.id, jsonb_build_object('name_updated', v_changed));
end;
$$;

-- Declared credential → the worker's OWN unverified draft, through the
-- existing credential service (same validation, limits and sharing consent).
create function public.recruitment_worker_draft_credential(
  p_application_id uuid,
  p_declared_index integer,
  p_jurisdiction_code text default null,
  p_credential_number text default null,
  p_issue_date date default null,
  p_expiry_date date default null,
  p_share_with_agency boolean default true,
  -- The public form collects free text; when the declaration carries no
  -- type, the worker says which credential it is (their explicit choice).
  p_credential_type_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_worker_application(p_application_id);
  e jsonb;
  ct public.credential_types;
  v_created record;
begin
  if p_declared_index is null or p_declared_index < 0 or p_declared_index > 49 then
    raise exception 'unknown declaration' using errcode = 'CH404';
  end if;
  e := a.declared_credentials -> p_declared_index;
  if e is null then
    raise exception 'unknown declaration' using errcode = 'CH404';
  end if;
  -- A declaration that already names a type keeps it; otherwise the worker's choice.
  select * into ct from public.credential_types x
  where x.key = coalesce(nullif(e ->> 'credential_type_key', ''), nullif(btrim(p_credential_type_key), ''))
    and x.is_active
    and (x.owner_organisation_id is null or x.owner_organisation_id = a.organisation_id);
  if ct.key is null then
    raise exception 'choose which credential this is' using errcode = 'CH400';
  end if;
  if exists (select 1 from public.recruitment_onboarding_transfers t
             where t.application_id = a.id and t.kind = 'credential_draft' and t.declared_index = p_declared_index) then
    raise exception 'already added to your credentials' using errcode = 'CH409';
  end if;

  select * into v_created from public.create_credential(
    ct.key,
    nullif(btrim(p_jurisdiction_code), ''),
    nullif(btrim(e ->> 'issuing_authority'), ''),
    p_credential_number,
    p_issue_date,
    coalesce(p_expiry_date, nullif(e ->> 'expiry_date', '')::date));
  if coalesce(p_share_with_agency, false) then
    perform public.share_credential(v_created.credential_id, a.organisation_id);
  end if;

  insert into public.recruitment_onboarding_transfers
    (organisation_id, application_id, profile_id, kind, declared_index, credential_id)
  values (a.organisation_id, a.id, auth.uid(), 'credential_draft', p_declared_index, v_created.credential_id);
  insert into public.recruitment_application_events (organisation_id, application_id, event, actor_profile_id)
  values (a.organisation_id, a.id, 'credential_drafted', auth.uid());
  perform internal.record_audit_event('recruitment.credential_drafted', a.organisation_id,
    'recruitment_application', a.id,
    jsonb_build_object('credential_id', v_created.credential_id, 'credential_type', ct.key));
  return v_created.credential_id;
end;
$$;

-- Step 1 of a document copy: authorise the worker to read ONE clean file of
-- their own hired application for five minutes, for ONE of their own draft
-- credential versions. The server then re-uploads the bytes through the
-- normal credential evidence flow (re-verified and re-scanned).
create function public.recruitment_worker_begin_document_copy(
  p_application_id uuid,
  p_document_id uuid,
  p_credential_version_id uuid
)
returns table (object_path text, mime_type text, size_bytes integer)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a public.recruitment_applications := internal.recruitment_worker_application(p_application_id);
  d public.recruitment_application_documents;
begin
  select * into d from public.recruitment_application_documents x
  where x.id = p_document_id and x.application_id = a.id and x.deleted_at is null and x.status = 'clean'
    and x.mime_type in ('application/pdf', 'image/jpeg', 'image/png');
  if d.id is null then
    raise exception 'that document cannot be used' using errcode = 'CH403';
  end if;
  if not exists (select 1 from public.credential_versions v
                 where v.id = p_credential_version_id and v.profile_id = auth.uid() and v.status = 'draft') then
    raise exception 'that credential cannot take new evidence' using errcode = 'CH403';
  end if;
  if exists (select 1 from public.recruitment_onboarding_transfers t
             join public.credential_documents cd on cd.id = t.credential_document_id
             where t.kind = 'document_copy' and t.source_document_id = d.id
               and cd.credential_version_id = p_credential_version_id) then
    raise exception 'this document is already attached' using errcode = 'CH409';
  end if;
  if not internal.consume_rate_limit('recruitment.document_copy:' || auth.uid(), 20, interval '1 day') then
    raise exception 'too many attempts' using errcode = 'CH429';
  end if;
  insert into internal.recruitment_document_reuse_grants (document_id, profile_id, expires_at)
  values (d.id, auth.uid(), now() + interval '5 minutes')
  on conflict (document_id, profile_id) do update set expires_at = excluded.expires_at;
  return query select d.storage_path, d.mime_type, d.declared_size_bytes;
end;
$$;

-- Step 2: record the copy (provenance), and close the read grant.
create function public.recruitment_worker_record_document_copy(
  p_application_id uuid,
  p_document_id uuid,
  p_credential_document_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications := internal.recruitment_worker_application(p_application_id);
begin
  if not exists (select 1 from public.recruitment_application_documents x
                 where x.id = p_document_id and x.application_id = a.id and x.status = 'clean' and x.deleted_at is null)
     or not exists (select 1 from public.credential_documents cd
                    where cd.id = p_credential_document_id and cd.profile_id = auth.uid()) then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  delete from internal.recruitment_document_reuse_grants g
   where g.document_id = p_document_id and g.profile_id = auth.uid();
  insert into public.recruitment_onboarding_transfers
    (organisation_id, application_id, profile_id, kind, source_document_id, credential_document_id)
  values (a.organisation_id, a.id, auth.uid(), 'document_copy', p_document_id, p_credential_document_id)
  on conflict do nothing;
  insert into public.recruitment_application_events (organisation_id, application_id, event, actor_profile_id)
  values (a.organisation_id, a.id, 'document_reused', auth.uid());
  perform internal.record_audit_event('recruitment.document_reused', a.organisation_id,
    'recruitment_application', a.id,
    jsonb_build_object('source_document_id', p_document_id, 'credential_document_id', p_credential_document_id));
end;
$$;

-- Storage: add the worker's time-boxed read of their own clean file.
create or replace function authz.can_read_recruitment_object(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.recruitment_application_documents d
    join public.recruitment_applications a on a.id = d.application_id and a.organisation_id = d.organisation_id
    where d.storage_path = p_object_name
      and (
        -- Intake: read back its own pending upload for content verification.
        (d.deleted_at is null and d.status = 'upload_pending' and a.status = 'draft'
         and d.created_at > now() - interval '2 hours' and authz.is_recruitment_intake())
        -- Intake: files pending REMOVAL (rejected, or deleted by the applicant,
        -- by cleanup or by anonymisation). Storage deletes only rows the caller
        -- can also read; this server-held principal performs every purge, so
        -- no user ever gains read access to a file that is being removed.
        or ((d.deleted_at is not null or d.status = 'rejected') and authz.is_recruitment_intake())
        -- Scanner: a scanning file under a live claim.
        or (d.deleted_at is null and d.status = 'scanning' and authz.holds_recruitment_scan_claim(d.id))
        -- Recruiters: clean files of submitted applications (AAL2 capability).
        or (d.deleted_at is null and d.status = 'clean' and a.status <> 'draft'
            and authz.has_capability(d.organisation_id, 'recruitment.documents.view'))
        -- The hired worker: their own clean file, under a live five-minute
        -- grant issued by recruitment_worker_begin_document_copy.
        or (d.deleted_at is null and d.status = 'clean' and a.status = 'hired' and a.anonymised_at is null
            and exists (select 1 from internal.recruitment_document_reuse_grants g
                        where g.document_id = d.id and g.profile_id = auth.uid() and g.expires_at > now()))
      )
  )
$$;

-- Acceptance link: also carry the start date the agency recorded on the
-- conditional offer, only when the worker record has none (never overwrite).
create or replace function internal.link_recruitment_conversion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  w public.agency_workers;
  a public.recruitment_applications;
  v_start date;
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
    select f.expected_start_date into v_start from public.recruitment_offers f
    where f.application_id = a.id and f.status in ('accepted', 'proposed') and f.expected_start_date is not null
    order by (f.status = 'accepted') desc, f.created_at desc limit 1;
    if v_start is not null then
      update public.agency_workers x set start_date = v_start
       where x.id = w.id and x.start_date is null and (x.end_date is null or x.end_date >= v_start);
    end if;
  end loop;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke all on function
  internal.recruitment_png_ok(bytea, integer, integer),
  internal.recruitment_prohibited_request(text),
  internal.recruitment_form_prohibited(jsonb),
  internal.recruitment_worker_application(uuid),
  internal.recruitment_application_name(public.recruitment_applications),
  public.recruitment_set_logo(uuid, text, integer, integer),
  public.recruitment_remove_logo(uuid),
  public.recruitment_get_logo(uuid),
  public.recruitment_intake_get_logo(text),
  public.recruitment_retention_preview(uuid),
  public.recruitment_worker_onboarding(uuid),
  public.recruitment_worker_confirm_details(uuid, boolean),
  public.recruitment_worker_draft_credential(uuid, integer, text, text, date, date, boolean, text),
  public.recruitment_worker_begin_document_copy(uuid, uuid, uuid),
  public.recruitment_worker_record_document_copy(uuid, uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.recruitment_set_logo(uuid, text, integer, integer),
  public.recruitment_remove_logo(uuid),
  public.recruitment_get_logo(uuid),
  public.recruitment_intake_get_logo(text),
  public.recruitment_retention_preview(uuid),
  public.recruitment_worker_onboarding(uuid),
  public.recruitment_worker_confirm_details(uuid, boolean),
  public.recruitment_worker_draft_credential(uuid, integer, text, text, date, date, boolean, text),
  public.recruitment_worker_begin_document_copy(uuid, uuid, uuid),
  public.recruitment_worker_record_document_copy(uuid, uuid, uuid)
to authenticated;
