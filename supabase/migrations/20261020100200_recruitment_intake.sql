-- =============================================================================
-- Migration: recruitment_intake
-- Stage:     P0-E9-4A.3
--
-- Purpose
--   The PUBLIC application boundary: the one deliberate entry point for
--   people who have no Chelth account. It is treated as a high-risk boundary.
--
--   Who can call it
--     * internal.recruitment_intake_principals — registry of INTAKE PRINCIPALS
--       (the same design as the document scanner, migration 20261009100000):
--       a dedicated Auth identity whose application profile is SUSPENDED, so
--       authz.current_profile_id() is NULL for it and every application RPC
--       and tenant policy refuses it. Only the Next.js server holds its
--       credentials (RECRUITMENT_INTAKE_EMAIL / _PASSWORD); browsers never do.
--     * Every public.recruitment_intake_* function refuses any caller that is
--       not a registered, active intake principal (CH403).
--     * Nothing is granted to `anon`. There is no service-role key. The
--       intake principal has NO table privileges beyond the authenticated
--       role's SELECT, and RLS returns it no tenant rows (no capability).
--
--   What a caller can reach
--     * Published pages of ACTIVE agencies only, by public slug (never by
--       organisation id), and published, still-open job openings of that
--       same agency only. The agency is always derived from the slug
--       server-side: a client cannot inject another agency or opening.
--     * One draft application per session token. Tokens are 256-bit random,
--       stored only as SHA-256 in internal.recruitment_application_sessions
--       (no API access), expire (30 min until verified, 24 h after), and are
--       bound to exactly one draft.
--     * Ownership proof: a 6-digit code emailed to the applicant (sent by the
--       server post-commit; stored only as a hash; 15-minute expiry; 5
--       attempts per session; 5 sends per application per day). Until the
--       session is verified it can read and write NOTHING.
--     * Starting always answers the same way (no account or applicant
--       enumeration); an existing draft is resumed, never disclosed.
--     * Throttling per client (hashed address), per agency and per email.
--     * Submission is idempotent (submission key + one-way draft → new): a
--       replay returns the original reference and never creates a second
--       application.
--
--   Documents
--     * Private bucket `recruitment-documents`; object key
--       {organisation}/{application}/{document} generated server-side.
--     * The intake principal may upload ONLY into an upload_pending document
--       of a DRAFT application created within the last 2 hours and read it
--       back while it is pending (content verification). It is also the ONLY
--       identity that purges objects: rejected files and files whose metadata
--       was deleted (applicant removal, cleanup, anonymisation). Storage needs
--       read access to delete, so that access is granted to this server-held
--       principal and to no user.
--     * Uploaded files enter `scanning`; the existing scanner principal scans
--       them through its own queue here (same lease/claim/integrity rules as
--       credential documents). Nothing but an explicit clean verdict over the
--       validated SHA-256 makes a file clean.
--
-- Verified by: supabase/tests/security/360_recruitment.test.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Intake principals
-- -----------------------------------------------------------------------------
create table internal.recruitment_intake_principals (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 80),
  active boolean not null default true,
  registered_at timestamptz not null default now(),
  revoked_at timestamptz
);
comment on table internal.recruitment_intake_principals is
  'Auth identities allowed to act as the public recruitment intake boundary. Operator-managed.';
alter table internal.recruitment_intake_principals enable row level security;

create function authz.is_recruitment_intake()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from internal.recruitment_intake_principals p
    where p.profile_id = auth.uid() and p.active
  )
$$;

-- Operator procedure: registers an EXISTING Auth user as the intake principal
-- and suspends its application profile. Never callable through the API.
create function internal.register_recruitment_intake(p_profile_id uuid, p_label text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.organisation_memberships m where m.profile_id = p_profile_id) then
    raise exception 'an intake identity must not belong to any organisation' using errcode = 'CH409';
  end if;
  if exists (select 1 from public.platform_admins a where a.profile_id = p_profile_id) then
    raise exception 'an intake identity must not be a platform admin' using errcode = 'CH409';
  end if;
  if exists (select 1 from internal.document_scanners s where s.profile_id = p_profile_id and s.active) then
    raise exception 'an intake identity must not be a document scanner' using errcode = 'CH409';
  end if;
  update public.profiles p set status = 'suspended' where p.id = p_profile_id;
  if not found then
    raise exception 'profile not found' using errcode = 'CH404';
  end if;
  insert into internal.recruitment_intake_principals (profile_id, label)
  values (p_profile_id, btrim(p_label))
  on conflict (profile_id) do update set label = excluded.label, active = true, revoked_at = null;
  perform internal.record_audit_event('recruitment.intake_registered', null, 'profile', p_profile_id,
    jsonb_build_object('label', btrim(p_label)));
end;
$$;

create function internal.revoke_recruitment_intake(p_profile_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update internal.recruitment_intake_principals p set active = false, revoked_at = now()
   where p.profile_id = p_profile_id and p.active;
  if found then
    perform internal.record_audit_event('recruitment.intake_revoked', null, 'profile', p_profile_id, '{}'::jsonb);
  end if;
end;
$$;

create function internal.require_recruitment_intake()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not authz.is_recruitment_intake() then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Application sessions (secrets; internal schema; no API access)
-- -----------------------------------------------------------------------------
create table internal.recruitment_application_sessions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.recruitment_applications (id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  verified_at timestamptz,
  code_hash bytea check (code_hash is null or octet_length(code_hash) = 32),
  code_expires_at timestamptz,
  code_attempts integer not null default 0 check (code_attempts between 0 and 50),
  last_seen_at timestamptz not null default now()
);
comment on table internal.recruitment_application_sessions is
  'Applicant draft sessions. Token and code stored only as SHA-256. Bound to exactly one draft application.';
create index recruitment_application_sessions_app_idx
  on internal.recruitment_application_sessions (application_id, created_at desc);
create index recruitment_application_sessions_expiry_idx
  on internal.recruitment_application_sessions (expires_at);
alter table internal.recruitment_application_sessions enable row level security;

create function internal.recruitment_code_hash(p_application_id uuid, p_code text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select sha256(convert_to('recruitment-code:' || p_application_id::text || ':' || p_code, 'UTF8'))
$$;

-- 6 random digits (uniform: rejection-free modulo over 32 bits is close enough
-- for a 15-minute, 5-attempt code).
create function internal.recruitment_new_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint & 2147483647) % 1000000)::text, 6, '0')
$$;

-- APP- + 8 Crockford base32 characters (40 random bits).
create function internal.recruitment_new_reference()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_out text := 'APP-';
begin
  for i in 0..7 loop
    v_out := v_out || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;
  return v_out;
end;
$$;

-- The acknowledgement wording version (mirrored in src/features/recruitment;
-- drift-tested). Bump when the applicant declaration text changes.
create function internal.recruitment_consent_version()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 1
$$;

-- Resolves a session token to its draft. Uniform CH403 for unknown, expired,
-- unverified (when required) or no-longer-draft sessions: no oracle.
create function internal.recruitment_session_application(p_token text, p_require_verified boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  s internal.recruitment_application_sessions;
begin
  perform internal.require_recruitment_intake();
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'session invalid' using errcode = 'CH403';
  end if;
  select * into s from internal.recruitment_application_sessions x
  where x.token_hash = internal.hash_invite_token(p_token);
  if s.id is null or s.expires_at <= now() or (p_require_verified and s.verified_at is null) then
    raise exception 'session invalid' using errcode = 'CH403';
  end if;
  update internal.recruitment_application_sessions x set last_seen_at = now() where x.id = s.id;
  return s.application_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Answer and completeness validation (against the application's form version)
-- Returns NULL when valid, otherwise a short machine code naming the problem.
-- -----------------------------------------------------------------------------
create function internal.recruitment_answers_problem(p_definition jsonb, p_answers jsonb, p_complete boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_question jsonb;
  v_key text;
  v_type text;
  v_answer jsonb;
  v_options jsonb;
  v_item jsonb;
  v_number numeric;
begin
  if jsonb_typeof(p_answers) <> 'object' then
    return 'answers';
  end if;
  -- No answers to questions that do not exist in this form version.
  for v_key in select jsonb_object_keys(p_answers) loop
    if not exists (select 1 from jsonb_array_elements(p_definition -> 'questions') q where q ->> 'key' = v_key) then
      return 'answer_unknown';
    end if;
  end loop;

  for v_question in select * from jsonb_array_elements(p_definition -> 'questions') loop
    v_key := v_question ->> 'key';
    v_type := v_question ->> 'type';
    v_answer := p_answers -> v_key;
    v_options := v_question -> 'options';
    if v_answer is null or jsonb_typeof(v_answer) = 'null'
       or (jsonb_typeof(v_answer) = 'array' and jsonb_array_length(v_answer) = 0)
       or (jsonb_typeof(v_answer) = 'string' and btrim(v_answer #>> '{}') = '') then
      if p_complete and (v_question ->> 'required')::boolean then
        return 'answer_required:' || v_key;
      end if;
      continue;
    end if;
    case v_type
      when 'short_text' then
        if jsonb_typeof(v_answer) <> 'string' or not internal.recruitment_text_ok(v_answer #>> '{}', 1, 300) then
          return 'answer_invalid:' || v_key;
        end if;
      when 'long_text' then
        if jsonb_typeof(v_answer) <> 'string' or not internal.recruitment_text_ok(v_answer #>> '{}', 1, 3000, true) then
          return 'answer_invalid:' || v_key;
        end if;
      when 'yes_no' then
        if jsonb_typeof(v_answer) <> 'boolean' then
          return 'answer_invalid:' || v_key;
        end if;
      when 'single_select' then
        if jsonb_typeof(v_answer) <> 'string' or not (v_options ? (v_answer #>> '{}')) then
          return 'answer_invalid:' || v_key;
        end if;
      when 'multi_select' then
        if jsonb_typeof(v_answer) <> 'array' or jsonb_array_length(v_answer) > 20 then
          return 'answer_invalid:' || v_key;
        end if;
        for v_item in select * from jsonb_array_elements(v_answer) loop
          if jsonb_typeof(v_item) <> 'string' or not (v_options ? (v_item #>> '{}')) then
            return 'answer_invalid:' || v_key;
          end if;
        end loop;
        if (select count(distinct e) from jsonb_array_elements_text(v_answer) e) <> jsonb_array_length(v_answer) then
          return 'answer_invalid:' || v_key;
        end if;
      when 'number' then
        if jsonb_typeof(v_answer) <> 'number' then
          return 'answer_invalid:' || v_key;
        end if;
        v_number := (v_answer #>> '{}')::numeric;
        if (v_question ? 'min' and v_number < (v_question ->> 'min')::numeric)
           or (v_question ? 'max' and v_number > (v_question ->> 'max')::numeric)
           or abs(v_number) > 1000000000 then
          return 'answer_invalid:' || v_key;
        end if;
      when 'date' then
        if not internal.jsonb_date_ok(p_answers, v_key, true) then
          return 'answer_invalid:' || v_key;
        end if;
      else
        return 'answer_invalid:' || v_key;
    end case;
  end loop;
  return null;
end;
$$;

-- Everything the form version requires before submission.
create function internal.recruitment_submission_problem(p_application_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  a public.recruitment_applications;
  d jsonb;
  v_sections jsonb;
  v_fields jsonb;
begin
  select * into a from public.recruitment_applications x where x.id = p_application_id;
  select v.definition into d from public.recruitment_form_versions v where v.id = a.form_version_id;
  v_sections := d -> 'sections';
  v_fields := d -> 'fields';

  if a.city is null then return 'missing:city'; end if;
  if a.country is null then return 'missing:country'; end if;
  if v_fields ->> 'phone' = 'required' and a.phone is null then return 'missing:phone'; end if;
  if v_fields ->> 'postal_code' = 'required' and a.postal_code is null then return 'missing:postal_code'; end if;
  if v_fields ->> 'region' = 'required' and a.region is null then return 'missing:region'; end if;
  if a.discipline_key is null and a.other_role is null then return 'missing:role'; end if;
  if a.years_experience is null then return 'missing:years_experience'; end if;

  if v_sections ->> 'education' = 'required' and jsonb_array_length(a.education) = 0 then
    return 'missing:education';
  end if;
  if v_sections ->> 'employment' = 'required' and jsonb_array_length(a.employment_history) = 0 then
    return 'missing:employment';
  end if;
  if v_sections ->> 'credentials' = 'required' and jsonb_array_length(a.declared_credentials) = 0 then
    return 'missing:credentials';
  end if;
  if v_sections ->> 'references' <> 'off'
     and jsonb_array_length(a.professional_references) < (d ->> 'references_min')::integer then
    return 'missing:references';
  end if;
  if v_sections ->> 'references' = 'required' and jsonb_array_length(a.professional_references) = 0 then
    return 'missing:references';
  end if;
  if v_sections ->> 'availability' = 'required'
     and (cardinality(a.employment_types) = 0 or a.earliest_start_date is null) then
    return 'missing:availability';
  end if;

  if exists (select 1 from public.recruitment_application_documents doc
             where doc.application_id = a.id and doc.deleted_at is null and doc.status = 'upload_pending') then
    return 'document_incomplete';
  end if;
  if v_sections ->> 'resume' = 'required' and not exists (
       select 1 from public.recruitment_application_documents doc
       where doc.application_id = a.id and doc.deleted_at is null and doc.category = 'resume'
         and doc.status in ('scanning', 'clean')) then
    return 'missing:resume';
  end if;
  if v_sections ->> 'cover_letter' = 'required' and not exists (
       select 1 from public.recruitment_application_documents doc
       where doc.application_id = a.id and doc.deleted_at is null and doc.category = 'cover_letter'
         and doc.status in ('scanning', 'clean')) then
    return 'missing:cover_letter';
  end if;

  return internal.recruitment_answers_problem(d, a.answers, true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Public page (published pages of active agencies only, by slug)
-- -----------------------------------------------------------------------------
create function internal.recruitment_job_public(j public.recruitment_job_openings, p_detail boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'slug', j.slug,
    'title', j.title,
    'discipline_key', j.discipline_key,
    'discipline_name', (select d.name from public.disciplines d where d.key = j.discipline_key),
    'employment_types', to_jsonb(j.employment_types),
    'locations', j.locations,
    'shift_preferences', to_jsonb(j.shift_preferences),
    'closes_on', j.closes_on,
    'description', case when p_detail then j.description end,
    'required_experience', case when p_detail then j.required_experience end,
    'qualifications', case when p_detail then j.qualifications end,
    'compensation_min', j.compensation_min,
    'compensation_max', j.compensation_max,
    'compensation_currency', j.compensation_currency,
    'compensation_period', j.compensation_period
  ))
$$;

create function public.recruitment_intake_get_page(p_slug text, p_job_slug text default null)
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
-- Start (or resume) an application. Always the same observable result.
-- Returns the session token and a verification code for the SERVER to email
-- post-commit (code is NULL when the send limit is reached; the response to
-- the applicant is unchanged).
-- -----------------------------------------------------------------------------
create function public.recruitment_intake_start(
  p_slug text,
  p_job_slug text,
  p_email text,
  p_first_name text,
  p_last_name text,
  p_client_key text
)
returns table (session_token text, verification_code text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_email text := lower(btrim(p_email));
  -- '' and NULL both mean a general application (no specific opening).
  v_job_slug text := nullif(btrim(p_job_slug), '');
  p public.recruitment_pages;
  j public.recruitment_job_openings;
  v_form uuid;
  a public.recruitment_applications;
  v_token text := internal.new_invite_token();
  v_code text;
begin
  perform internal.require_recruitment_intake();
  if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid request' using errcode = 'CH400';
  end if;
  if not internal.recruitment_email_ok(v_email) or v_email is null
     or not internal.recruitment_text_ok(p_first_name, 1, 80) or p_first_name is null
     or not internal.recruitment_text_ok(p_last_name, 1, 80) or p_last_name is null then
    raise exception 'invalid applicant details' using errcode = 'CH400';
  end if;
  if not internal.consume_rate_limit('recruitment.intake.start:' || p_client_key, 20, interval '1 hour') then
    raise exception 'too many attempts' using errcode = 'CH429';
  end if;

  select x.* into p from public.recruitment_pages x
  join public.organisations o on o.id = x.organisation_id and o.status = 'active'
  where x.public_slug = p_slug and x.is_published;
  if p.organisation_id is null then
    raise exception 'not accepting applications' using errcode = 'CH404';
  end if;
  if v_job_slug is not null then
    select * into j from public.recruitment_job_openings x
    where x.organisation_id = p.organisation_id and x.slug = v_job_slug;
    if j.id is null or not internal.recruitment_job_accepting(j) then
      raise exception 'not accepting applications' using errcode = 'CH404';
    end if;
  end if;

  if not internal.consume_rate_limit('recruitment.intake.agency:' || p.organisation_id, 500, interval '1 hour') then
    perform internal.record_audit_event('recruitment.intake_throttled', p.organisation_id, 'organisation',
      p.organisation_id, jsonb_build_object('limit', 'agency_hourly'));
    raise exception 'too many attempts' using errcode = 'CH429';
  end if;
  if not internal.consume_rate_limit(
       'recruitment.intake.email:' || p.organisation_id || ':' || encode(sha256(convert_to(v_email, 'UTF8')), 'hex'),
       8, interval '1 day') then
    raise exception 'too many attempts' using errcode = 'CH429';
  end if;

  -- Serialise starts for this person at this agency.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'recruitment_draft:' || p.organisation_id || ':' || v_email || ':' || coalesce(j.id::text, ''), 0));

  select * into a from public.recruitment_applications x
  where x.organisation_id = p.organisation_id and x.email = v_email and x.status = 'draft'
    and x.job_opening_id is not distinct from j.id
  for update;

  select f.id into v_form from public.recruitment_form_versions f
  where f.organisation_id = p.organisation_id order by f.version desc limit 1;

  if a.id is null then
    insert into public.recruitment_applications as x
      (organisation_id, job_opening_id, form_version_id, reference, email, first_name, last_name, draft_expires_at)
    values (p.organisation_id, j.id, v_form, internal.recruitment_new_reference(), v_email,
            btrim(p_first_name), btrim(p_last_name), now() + make_interval(days => p.retention_draft_days))
    returning * into a;
  elsif a.draft_expires_at <= now() then
    -- An abandoned draft past its retention is wiped before it is reused:
    -- nothing from it is resumed, and its files are removed by cleanup.
    update public.recruitment_application_documents doc set deleted_at = now()
     where doc.application_id = a.id and doc.deleted_at is null;
    delete from internal.recruitment_application_sessions s where s.application_id = a.id;
    update public.recruitment_applications x
       set form_version_id = v_form, first_name = btrim(p_first_name), last_name = btrim(p_last_name),
           preferred_name = null, phone = null, city = null, region = null, postal_code = null, country = null,
           discipline_key = null, other_role = null, years_experience = null, specialties = '{}',
           care_settings = '{}', professional_summary = null, education = '[]', employment_history = '[]',
           declared_credentials = '[]', professional_references = '[]', employment_types = '{}',
           preferred_days = '{}', shift_times = '{}', weekend_availability = null, earliest_start_date = null,
           preferred_locations = null, travel_radius = null, travel_radius_unit = null, answers = '{}',
           email_verified_at = null,
           draft_expires_at = now() + make_interval(days => p.retention_draft_days)
     where x.id = a.id
    returning * into a;
  end if;
  -- An existing live draft is resumed unchanged (names are NOT overwritten by an
  -- unverified start); the person proves ownership with the emailed code.

  -- At most 5 sessions per draft: drop the oldest.
  delete from internal.recruitment_application_sessions s
  where s.id in (
    select s2.id from internal.recruitment_application_sessions s2
    where s2.application_id = a.id
    order by s2.created_at desc offset 4
  );

  if internal.consume_rate_limit('recruitment.intake.code:' || a.id, 5, interval '1 day') then
    v_code := internal.recruitment_new_code();
  end if;

  insert into internal.recruitment_application_sessions
    (application_id, token_hash, expires_at, code_hash, code_expires_at)
  values (a.id, internal.hash_invite_token(v_token), now() + interval '30 minutes',
          case when v_code is not null then internal.recruitment_code_hash(a.id, v_code) end,
          case when v_code is not null then now() + interval '15 minutes' end);

  return query select v_token, v_code;
end;
$$;

-- New code for an UNVERIFIED session (no row when the daily send limit is
-- reached). The address goes to the SERVER, which emails the code; it is never
-- returned to the browser.
create function public.recruitment_intake_resend_code(p_token text)
returns table (verification_code text, email text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  s internal.recruitment_application_sessions;
  v_code text;
begin
  perform internal.require_recruitment_intake();
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'session invalid' using errcode = 'CH403';
  end if;
  select * into s from internal.recruitment_application_sessions x
  where x.token_hash = internal.hash_invite_token(p_token) for update;
  if s.id is null or s.expires_at <= now() or s.verified_at is not null then
    raise exception 'session invalid' using errcode = 'CH403';
  end if;
  if not internal.consume_rate_limit('recruitment.intake.code:' || s.application_id, 5, interval '1 day') then
    return;
  end if;
  v_code := internal.recruitment_new_code();
  update internal.recruitment_application_sessions x
     set code_hash = internal.recruitment_code_hash(s.application_id, v_code),
         code_expires_at = now() + interval '15 minutes', code_attempts = 0,
         expires_at = greatest(x.expires_at, now() + interval '20 minutes')
   where x.id = s.id;
  return query select v_code, a.email from public.recruitment_applications a where a.id = s.application_id;
end;
$$;

-- Proves email ownership. Uniform FALSE for any failure (wrong, expired,
-- exhausted). Commits the attempt counter (no exception on failure).
create function public.recruitment_intake_verify(p_token text, p_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  s internal.recruitment_application_sessions;
begin
  perform internal.require_recruitment_intake();
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or p_code is null or p_code !~ '^[0-9]{6}$' then
    return false;
  end if;
  select * into s from internal.recruitment_application_sessions x
  where x.token_hash = internal.hash_invite_token(p_token) for update;
  if s.id is null or s.expires_at <= now() then
    return false;
  end if;
  if s.verified_at is not null then
    return true;
  end if;
  if s.code_hash is null or s.code_expires_at <= now() or s.code_attempts >= 5 then
    return false;
  end if;
  if s.code_hash <> internal.recruitment_code_hash(s.application_id, p_code) then
    update internal.recruitment_application_sessions x set code_attempts = x.code_attempts + 1 where x.id = s.id;
    return false;
  end if;
  update internal.recruitment_application_sessions x
     set verified_at = now(), code_hash = null, code_expires_at = null, expires_at = now() + interval '24 hours'
   where x.id = s.id;
  update public.recruitment_applications a
     set email_verified_at = coalesce(a.email_verified_at, now())
   where a.id = s.application_id and a.status = 'draft';
  return true;
end;
$$;

-- Session state for the browser flow (no draft content before verification).
-- Returns: { verified, submitted, reference? }
create function public.recruitment_intake_session_state(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app uuid := internal.recruitment_session_application(p_token, false);
  s internal.recruitment_application_sessions;
  a public.recruitment_applications;
begin
  select * into s from internal.recruitment_application_sessions x where x.token_hash = internal.hash_invite_token(p_token);
  select * into a from public.recruitment_applications x where x.id = v_app;
  return jsonb_build_object(
    'verified', s.verified_at is not null,
    'submitted', a.status <> 'draft',
    'reference', case when s.verified_at is not null and a.status <> 'draft' then a.reference end
  );
end;
$$;

-- The draft, for a VERIFIED session (applicant's own data only; never staff
-- notes, history or status beyond "submitted").
create function public.recruitment_intake_get_application(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  a public.recruitment_applications;
  v_docs jsonb;
begin
  select * into a from public.recruitment_applications x where x.id = v_app;
  if a.status <> 'draft' then
    return jsonb_build_object('submitted', true, 'reference', a.reference);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'category', d.category, 'display_name', d.display_name,
           'mime_type', d.mime_type, 'size_bytes', d.declared_size_bytes, 'status', d.status)
         order by d.created_at), '[]'::jsonb)
    into v_docs
  from public.recruitment_application_documents d
  where d.application_id = a.id and d.deleted_at is null and d.status in ('upload_pending', 'scanning', 'clean', 'rejected');

  return jsonb_build_object(
    'submitted', false,
    'email', a.email,
    'first_name', a.first_name, 'last_name', a.last_name, 'preferred_name', a.preferred_name,
    'phone', a.phone, 'city', a.city, 'region', a.region, 'postal_code', a.postal_code, 'country', a.country,
    'discipline_key', a.discipline_key, 'other_role', a.other_role, 'years_experience', a.years_experience,
    'specialties', to_jsonb(a.specialties), 'care_settings', to_jsonb(a.care_settings),
    'professional_summary', a.professional_summary,
    'education', a.education, 'employment_history', a.employment_history,
    'declared_credentials', a.declared_credentials, 'professional_references', a.professional_references,
    'employment_types', to_jsonb(a.employment_types), 'preferred_days', to_jsonb(a.preferred_days),
    'shift_times', to_jsonb(a.shift_times), 'weekend_availability', a.weekend_availability,
    'earliest_start_date', a.earliest_start_date, 'preferred_locations', a.preferred_locations,
    'travel_radius', a.travel_radius, 'travel_radius_unit', a.travel_radius_unit,
    'answers', a.answers,
    'documents', v_docs,
    'form', (select v.definition from public.recruitment_form_versions v where v.id = a.form_version_id),
    'problem', internal.recruitment_submission_problem(a.id)
  );
end;
$$;

-- Saves one step. Each section maps named keys to columns explicitly; fields
-- the form switched off are stored as NULL. Constraints back up every value.
create function public.recruitment_intake_save(p_token text, p_section text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  a public.recruitment_applications;
  d jsonb;
  v_fields jsonb;
  v_sections jsonb;
  v_problem text;
  v_draft_days integer;
begin
  select * into a from public.recruitment_applications x where x.id = v_app for update;
  if a.status <> 'draft' or a.draft_expires_at <= now() then
    raise exception 'application is not editable' using errcode = 'CH409';
  end if;
  if jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 65536 then
    raise exception 'invalid data' using errcode = 'CH400';
  end if;
  select v.definition into d from public.recruitment_form_versions v where v.id = a.form_version_id;
  v_fields := d -> 'fields';
  v_sections := d -> 'sections';
  select pg.retention_draft_days into v_draft_days from public.recruitment_pages pg where pg.organisation_id = a.organisation_id;

  case p_section
    when 'personal' then
      if not internal.jsonb_keys_within(p_data, array['first_name', 'last_name', 'preferred_name', 'phone', 'city', 'region', 'postal_code', 'country']) then
        raise exception 'invalid data' using errcode = 'CH400';
      end if;
      update public.recruitment_applications x set
        first_name = btrim(p_data ->> 'first_name'),
        last_name = btrim(p_data ->> 'last_name'),
        preferred_name = case when v_fields ->> 'preferred_name' = 'off' then null else nullif(btrim(p_data ->> 'preferred_name'), '') end,
        phone = nullif(btrim(p_data ->> 'phone'), ''),
        city = nullif(btrim(p_data ->> 'city'), ''),
        region = case when v_fields ->> 'region' = 'off' then null else nullif(btrim(p_data ->> 'region'), '') end,
        postal_code = case when v_fields ->> 'postal_code' = 'off' then null else nullif(upper(btrim(p_data ->> 'postal_code')), '') end,
        country = nullif(upper(btrim(p_data ->> 'country')), '')
      where x.id = a.id;
    when 'professional' then
      if not internal.jsonb_keys_within(p_data, array['discipline_key', 'other_role', 'years_experience', 'specialties', 'care_settings', 'professional_summary']) then
        raise exception 'invalid data' using errcode = 'CH400';
      end if;
      if p_data ->> 'discipline_key' is not null and not exists (
           select 1 from public.disciplines k where k.key = p_data ->> 'discipline_key' and k.is_active) then
        raise exception 'invalid role' using errcode = 'CH400';
      end if;
      update public.recruitment_applications x set
        discipline_key = nullif(p_data ->> 'discipline_key', ''),
        other_role = nullif(btrim(p_data ->> 'other_role'), ''),
        years_experience = (p_data ->> 'years_experience')::smallint,
        specialties = coalesce(array(select btrim(e) from jsonb_array_elements_text(coalesce(p_data -> 'specialties', '[]')) e where btrim(e) <> ''), '{}'),
        care_settings = coalesce(array(select e from jsonb_array_elements_text(coalesce(p_data -> 'care_settings', '[]')) e), '{}'),
        professional_summary = case when v_fields ->> 'summary' = 'off' then null else nullif(btrim(p_data ->> 'professional_summary'), '') end
      where x.id = a.id;
    when 'history' then
      if not internal.jsonb_keys_within(p_data, array['education', 'employment_history', 'declared_credentials']) then
        raise exception 'invalid data' using errcode = 'CH400';
      end if;
      update public.recruitment_applications x set
        education = case when v_sections ->> 'education' = 'off' then '[]'::jsonb else coalesce(p_data -> 'education', '[]') end,
        employment_history = case when v_sections ->> 'employment' = 'off' then '[]'::jsonb else coalesce(p_data -> 'employment_history', '[]') end,
        declared_credentials = case when v_sections ->> 'credentials' = 'off' then '[]'::jsonb else coalesce(p_data -> 'declared_credentials', '[]') end
      where x.id = a.id;
    when 'availability' then
      if not internal.jsonb_keys_within(p_data, array['employment_types', 'preferred_days', 'shift_times', 'weekend_availability', 'earliest_start_date', 'preferred_locations', 'travel_radius', 'travel_radius_unit', 'professional_references']) then
        raise exception 'invalid data' using errcode = 'CH400';
      end if;
      update public.recruitment_applications x set
        employment_types = coalesce(array(select e::public.recruitment_employment_type from jsonb_array_elements_text(coalesce(p_data -> 'employment_types', '[]')) e), '{}'),
        preferred_days = coalesce(array(select e from jsonb_array_elements_text(coalesce(p_data -> 'preferred_days', '[]')) e), '{}'),
        shift_times = coalesce(array(select e from jsonb_array_elements_text(coalesce(p_data -> 'shift_times', '[]')) e), '{}'),
        weekend_availability = (p_data ->> 'weekend_availability')::boolean,
        earliest_start_date = (p_data ->> 'earliest_start_date')::date,
        preferred_locations = nullif(btrim(p_data ->> 'preferred_locations'), ''),
        travel_radius = case when v_fields ->> 'travel_radius' = 'off' then null else (p_data ->> 'travel_radius')::integer end,
        travel_radius_unit = case when v_fields ->> 'travel_radius' = 'off' or p_data ->> 'travel_radius' is null then null
                                  else p_data ->> 'travel_radius_unit' end,
        professional_references = case when v_sections ->> 'references' = 'off' then '[]'::jsonb
                                       else coalesce(p_data -> 'professional_references', '[]') end
      where x.id = a.id;
    when 'questions' then
      if not internal.jsonb_keys_within(p_data, array['answers']) or jsonb_typeof(p_data -> 'answers') <> 'object' then
        raise exception 'invalid data' using errcode = 'CH400';
      end if;
      v_problem := internal.recruitment_answers_problem(d, p_data -> 'answers', false);
      if v_problem is not null then
        raise exception 'invalid answers (%)', v_problem using errcode = 'CH400';
      end if;
      update public.recruitment_applications x set answers = p_data -> 'answers' where x.id = a.id;
    else
      raise exception 'unknown section' using errcode = 'CH400';
  end case;

  update public.recruitment_applications x
     set draft_expires_at = now() + make_interval(days => coalesce(v_draft_days, 30)), last_activity_at = now()
   where x.id = a.id;
exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
       or numeric_value_out_of_range then
    raise exception 'invalid data' using errcode = 'CH400';
end;
$$;

-- -----------------------------------------------------------------------------
-- Documents (signed-upload pattern; server verifies content before scanning)
-- -----------------------------------------------------------------------------
create function public.recruitment_intake_begin_document(
  p_token text,
  p_category public.recruitment_document_category,
  p_mime_type text,
  p_size_bytes integer,
  p_display_name text
)
returns table (document_id uuid, object_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  a public.recruitment_applications;
  doc public.recruitment_application_documents;
begin
  select * into a from public.recruitment_applications x where x.id = v_app for update;
  if a.status <> 'draft' or a.draft_expires_at <= now() then
    raise exception 'application is not editable' using errcode = 'CH409';
  end if;
  if (select count(*) from public.recruitment_application_documents d
      where d.application_id = a.id and d.deleted_at is null and d.status <> 'rejected') >= 8 then
    raise exception 'too many documents' using errcode = 'CH409';
  end if;
  if (select count(*) from public.recruitment_application_documents d
      where d.application_id = a.id and d.deleted_at is null and d.status <> 'rejected'
        and d.category = p_category) >= 3 then
    raise exception 'too many documents of this kind' using errcode = 'CH409';
  end if;
  if not internal.consume_rate_limit('recruitment.intake.upload:' || a.id, 30, interval '1 day') then
    raise exception 'too many uploads' using errcode = 'CH429';
  end if;

  insert into public.recruitment_application_documents as d
    (organisation_id, application_id, category, display_name, mime_type, declared_size_bytes)
  values (a.organisation_id, a.id, p_category, btrim(p_display_name), p_mime_type, p_size_bytes)
  returning * into doc;

  return query select doc.id, doc.storage_path;
end;
$$;

-- After the upload, with the SERVER's content check. Valid → `scanning`
-- (still untrusted); invalid → `rejected`. Nothing here can make it clean.
create function public.recruitment_intake_complete_document(
  p_token text,
  p_document_id uuid,
  p_sha256 text,
  p_content_valid boolean
)
returns public.document_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  doc public.recruitment_application_documents;
  v_status public.document_status;
begin
  select * into doc from public.recruitment_application_documents d
  where d.id = p_document_id and d.application_id = v_app for update;
  if doc.id is null or doc.deleted_at is not null then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  if doc.status <> 'upload_pending' then
    raise exception 'upload already completed' using errcode = 'CH409';
  end if;
  if not exists (select 1 from storage.objects o
                 where o.bucket_id = 'recruitment-documents' and o.name = doc.storage_path) then
    raise exception 'no uploaded file' using errcode = 'CH409';
  end if;
  if p_content_valid and (p_sha256 is null or lower(p_sha256) !~ '^[0-9a-f]{64}$') then
    raise exception 'invalid digest' using errcode = 'CH400';
  end if;

  v_status := case when p_content_valid then 'scanning'::public.document_status else 'rejected'::public.document_status end;
  update public.recruitment_application_documents d
     set status = v_status,
         status_reason = case when p_content_valid then null else 'content_type_mismatch' end,
         sha256 = case when p_content_valid then lower(p_sha256) else null end
   where d.id = doc.id;
  return v_status;
end;
$$;

-- Removes a file before submission. Returns the object path for the server to
-- delete (the Storage policy allows it only for removed/rejected files of a draft).
create function public.recruitment_intake_remove_document(p_token text, p_document_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  doc public.recruitment_application_documents;
begin
  select d.* into doc from public.recruitment_application_documents d
  join public.recruitment_applications a on a.id = d.application_id and a.status = 'draft'
  where d.id = p_document_id and d.application_id = v_app for update of d;
  if doc.id is null or doc.deleted_at is not null then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  update public.recruitment_application_documents d set deleted_at = now() where d.id = doc.id;
  return doc.storage_path;
end;
$$;

-- -----------------------------------------------------------------------------
-- Submit (idempotent)
-- -----------------------------------------------------------------------------
create function public.recruitment_intake_submit(
  p_token text,
  p_submission_key uuid,
  p_privacy_notice_version integer,
  p_consent_version integer,
  p_acknowledged boolean
)
returns table (reference text, submitted_at timestamptz, already_submitted boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_app uuid := internal.recruitment_session_application(p_token, true);
  a public.recruitment_applications;
  p public.recruitment_pages;
  j public.recruitment_job_openings;
  v_problem text;
begin
  if p_submission_key is null then
    raise exception 'submission key required' using errcode = 'CH400';
  end if;
  select * into a from public.recruitment_applications x where x.id = v_app for update;

  -- Replays (same or another tab) return the original submission.
  if a.status <> 'draft' then
    return query select a.reference, a.submitted_at, true;
    return;
  end if;
  if a.draft_expires_at <= now() then
    raise exception 'application is not editable' using errcode = 'CH409';
  end if;

  select x.* into p from public.recruitment_pages x
  join public.organisations o on o.id = x.organisation_id and o.status = 'active'
  where x.organisation_id = a.organisation_id and x.is_published;
  if p.organisation_id is null then
    raise exception 'not accepting applications' using errcode = 'CH404';
  end if;
  if a.job_opening_id is not null then
    select * into j from public.recruitment_job_openings x where x.id = a.job_opening_id and x.organisation_id = a.organisation_id;
    if j.id is null or not internal.recruitment_job_accepting(j) then
      raise exception 'not accepting applications' using errcode = 'CH404';
    end if;
  end if;
  if p_acknowledged is distinct from true
     or p_consent_version is distinct from internal.recruitment_consent_version() then
    raise exception 'acknowledgement required' using errcode = 'CH400';
  end if;
  if p_privacy_notice_version is distinct from p.privacy_notice_version then
    raise exception 'the privacy notice changed; review it again' using errcode = 'CHK01';
  end if;
  if a.email_verified_at is null then
    raise exception 'email not verified' using errcode = 'CH403';
  end if;

  v_problem := internal.recruitment_submission_problem(a.id);
  if v_problem is not null then
    raise exception 'application incomplete (%)', v_problem using errcode = 'CHK02';
  end if;

  update public.recruitment_applications x
     set status = 'new', submitted_at = now(), consented_at = now(),
         consent_version = p_consent_version, privacy_notice_version = p_privacy_notice_version,
         submission_key = p_submission_key, draft_expires_at = null, last_activity_at = now()
   where x.id = a.id
  returning * into a;

  insert into public.recruitment_application_events (organisation_id, application_id, event, to_status)
  values (a.organisation_id, a.id, 'submitted', 'new');

  perform internal.record_audit_event('recruitment.application_submitted', a.organisation_id,
    'recruitment_application', a.id,
    jsonb_build_object('job_opening_id', a.job_opening_id, 'form_version_id', a.form_version_id));

  perform internal.enqueue_recruitment_notifications('recruitment_application_submitted', a.id, null, null);

  return query select a.reference, a.submitted_at, false;
end;
$$;

-- -----------------------------------------------------------------------------
-- Cleanup of abandoned uploads and expired drafts (intake principal).
-- NOT scheduled: an operator or an approved schedule calls the cleanup route.
-- Step 1 marks abandoned files removed and returns object paths still stored;
-- the server deletes those objects; step 2 (the next call) deletes expired
-- draft rows whose objects are gone. Submitted applications are never touched.
-- -----------------------------------------------------------------------------
create function public.recruitment_intake_cleanup(p_limit integer default 100)
returns table (object_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
begin
  perform internal.require_recruitment_intake();

  -- Uploads never completed within 2 hours, and files of expired drafts.
  update public.recruitment_application_documents d set deleted_at = now()
   where d.id in (
     select d2.id from public.recruitment_application_documents d2
     join public.recruitment_applications a on a.id = d2.application_id
     where d2.deleted_at is null and a.status = 'draft'
       and ((d2.status = 'upload_pending' and d2.created_at < now() - interval '2 hours')
            or a.draft_expires_at <= now())
     limit v_limit
   );

  delete from internal.recruitment_application_sessions s where s.expires_at < now() - interval '1 day';

  -- Expired drafts with no stored objects left are deleted outright.
  delete from public.recruitment_applications a
   where a.id in (
     select a2.id from public.recruitment_applications a2
     where a2.status = 'draft' and a2.draft_expires_at <= now()
       and not exists (
         select 1 from public.recruitment_application_documents d
         join storage.objects o on o.bucket_id = 'recruitment-documents' and o.name = d.storage_path
         where d.application_id = a2.id)
     limit v_limit
   );

  -- Every object whose file is pending removal, including leftovers of
  -- anonymised applications whose purge did not finish.
  return query
    select d.storage_path from public.recruitment_application_documents d
    join storage.objects o on o.bucket_id = 'recruitment-documents' and o.name = d.storage_path
    where d.deleted_at is not null or d.status = 'rejected'
    limit v_limit;
end;
$$;

-- -----------------------------------------------------------------------------
-- Storage authorization (one helper per operation, mirrored by policies)
-- -----------------------------------------------------------------------------
create table internal.recruitment_document_scan_queue (
  document_id uuid primary key references public.recruitment_application_documents (id) on delete cascade,
  state text not null default 'pending'
    check (state in ('pending', 'processing', 'completed', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  claimed_by uuid references public.profiles (id),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z][a-z0-9_]{1,40}$'),
  outcome text check (outcome is null or outcome ~ '^[a-z][a-z0-9_]{1,40}$'),
  engine text check (engine is null or engine ~ '^[a-z][a-z0-9_]{1,30}$'),
  enqueued_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((state = 'processing') = (claim_token is not null and claimed_until is not null and claimed_by is not null))
);
comment on table internal.recruitment_document_scan_queue is
  'Scanner work queue for applicant documents. Trust state lives on public.recruitment_application_documents.';
create index recruitment_document_scan_queue_due_idx on internal.recruitment_document_scan_queue (state, next_attempt_at)
  where state in ('pending', 'processing');
alter table internal.recruitment_document_scan_queue enable row level security;

create function internal.sync_recruitment_document_scan_queue()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'scanning' and old.status is distinct from 'scanning' then
    insert into internal.recruitment_document_scan_queue (document_id) values (new.id)
    on conflict (document_id) do nothing;
  elsif new.status in ('clean', 'quarantined', 'rejected') and old.status = 'scanning' then
    update internal.recruitment_document_scan_queue q
       set state = 'completed', completed_at = coalesce(q.completed_at, now()),
           outcome = coalesce(q.outcome, new.status::text),
           claim_token = null, claimed_until = null, claimed_by = null, updated_at = now()
     where q.document_id = new.id and q.state <> 'completed';
  end if;
  return null;
end;
$$;

create trigger recruitment_documents_scan_queue
  after update of status on public.recruitment_application_documents
  for each row execute function internal.sync_recruitment_document_scan_queue();

create function authz.holds_recruitment_scan_claim(p_document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select authz.is_document_scanner() and exists (
    select 1 from internal.recruitment_document_scan_queue q
    where q.document_id = p_document_id
      and q.state = 'processing'
      and q.claimed_by = auth.uid()
      and q.claimed_until > now()
  )
$$;

create function authz.can_read_recruitment_object(p_object_name text)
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
      )
  )
$$;

create function authz.can_upload_recruitment_object(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select authz.is_recruitment_intake() and exists (
    select 1 from public.recruitment_application_documents d
    join public.recruitment_applications a on a.id = d.application_id and a.status = 'draft'
    where d.storage_path = p_object_name
      and d.status = 'upload_pending'
      and d.deleted_at is null
      and d.created_at > now() - interval '2 hours'
  )
$$;

create function authz.can_delete_recruitment_object(p_object_name text)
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
      -- Only the server-held intake principal purges objects: rejected files
      -- and files whose metadata was deleted (applicant removal, cleanup,
      -- anonymisation after recruitment.retention.manage at AAL2).
      and authz.is_recruitment_intake()
      and (d.deleted_at is not null or d.status = 'rejected')
  )
$$;

create policy recruitment_documents_object_read on storage.objects
  for select to authenticated
  using (bucket_id = 'recruitment-documents' and authz.can_read_recruitment_object(name));

create policy recruitment_documents_object_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'recruitment-documents' and authz.can_upload_recruitment_object(name));

create policy recruitment_documents_object_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'recruitment-documents' and authz.can_delete_recruitment_object(name));
-- No UPDATE policy: stored files are never replaced in place.

-- -----------------------------------------------------------------------------
-- Scanner API for applicant documents (the existing scanner principal)
-- -----------------------------------------------------------------------------
create function internal.record_recruitment_document_scan_result(
  p_document_id uuid,
  p_result public.document_status,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  doc public.recruitment_application_documents;
begin
  if p_result not in ('clean', 'quarantined', 'rejected') then
    raise exception 'scan result must be clean, quarantined or rejected' using errcode = 'CH400';
  end if;
  select * into doc from public.recruitment_application_documents d where d.id = p_document_id for update;
  if doc.id is null then
    raise exception 'document not found' using errcode = 'CH404';
  end if;
  update public.recruitment_application_documents d set status = p_result, status_reason = p_reason
   where d.id = p_document_id;
  perform internal.record_audit_event('recruitment.document_scanned', doc.organisation_id,
    'recruitment_application', doc.application_id,
    jsonb_build_object('document_id', p_document_id, 'result', p_result));
end;
$$;

create function internal.fail_recruitment_document_scan(p_document_id uuid, p_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  doc public.recruitment_application_documents;
  v_attempts integer;
begin
  update internal.recruitment_document_scan_queue q
     set state = 'failed', last_error_code = p_code, claim_token = null, claimed_until = null,
         claimed_by = null, updated_at = now()
   where q.document_id = p_document_id
  returning q.attempts into v_attempts;
  update public.recruitment_application_documents d set status_reason = 'scan_failed'
   where d.id = p_document_id and d.status = 'scanning'
  returning * into doc;
  perform internal.record_audit_event('recruitment.document_scan_failed', doc.organisation_id,
    'recruitment_application', doc.application_id,
    jsonb_build_object('document_id', p_document_id, 'error_code', p_code, 'attempts', v_attempts));
end;
$$;

create function public.claim_recruitment_document_scans(p_limit integer default 5, p_lease_seconds integer default 300)
returns table (
  document_id uuid,
  claim_token uuid,
  object_path text,
  mime_type text,
  size_bytes integer,
  sha256 text,
  attempt integer
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 25);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 300), 60), 900));
  v_max integer := (select s.max_document_scan_attempts from internal.operations_settings s);
  v_row internal.recruitment_document_scan_queue;
  doc public.recruitment_application_documents;
  v_token uuid;
begin
  if not authz.is_document_scanner() then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;

  for v_row in
    select q.* from internal.recruitment_document_scan_queue q
    where (q.state = 'pending' and q.next_attempt_at <= now())
       or (q.state = 'processing' and q.claimed_until < now())
    order by q.next_attempt_at, q.enqueued_at, q.document_id
    limit v_limit
    for update of q skip locked
  loop
    select * into doc from public.recruitment_application_documents d where d.id = v_row.document_id;
    if doc.status is distinct from 'scanning' or doc.deleted_at is not null then
      update internal.recruitment_document_scan_queue q
         set state = 'completed', completed_at = now(), claim_token = null, claimed_until = null,
             claimed_by = null, updated_at = now()
       where q.document_id = v_row.document_id;
      continue;
    end if;
    if v_row.state = 'processing' and v_row.attempts >= v_max then
      perform internal.fail_recruitment_document_scan(v_row.document_id, 'lease_expired');
      continue;
    end if;

    v_token := gen_random_uuid();
    update internal.recruitment_document_scan_queue q
       set state = 'processing', attempts = q.attempts + 1, claim_token = v_token,
           claimed_until = now() + v_lease, claimed_by = auth.uid(), updated_at = now()
     where q.document_id = v_row.document_id;

    return query select doc.id, v_token, doc.storage_path, doc.mime_type,
                        doc.declared_size_bytes, doc.sha256, v_row.attempts + 1;
  end loop;
end;
$$;

-- Same outcome vocabulary and integrity rule as complete_document_scan.
create function public.complete_recruitment_document_scan(
  p_document_id uuid,
  p_claim_token uuid,
  p_outcome text,
  p_observed_sha256 text default null,
  p_engine text default null,
  p_error_code text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  q internal.recruitment_document_scan_queue;
  doc public.recruitment_application_documents;
  v_settings internal.operations_settings;
  v_code text := case when p_error_code ~ '^[a-z][a-z0-9_]{1,40}$' then p_error_code else null end;
  v_engine text := case when p_engine ~ '^[a-z][a-z0-9_]{1,30}$' then p_engine else 'unknown' end;
  v_delay interval;
  v_result public.document_status;
  v_reason text;
  v_outcome text := p_outcome;
begin
  if not authz.is_document_scanner() then
    raise exception 'not permitted' using errcode = 'CH403';
  end if;
  if p_outcome is null or p_outcome not in
       ('clean', 'malicious', 'unscannable', 'integrity_mismatch', 'object_missing', 'transient_failure') then
    raise exception 'invalid scan outcome' using errcode = 'CH400';
  end if;

  select * into q from internal.recruitment_document_scan_queue x
  where x.document_id = p_document_id and x.claim_token = p_claim_token
    and x.state = 'processing' and x.claimed_by = auth.uid()
  for update;
  if q.document_id is null then
    return 'stale_claim';
  end if;

  select * into doc from public.recruitment_application_documents d where d.id = p_document_id for update;
  if doc.status is distinct from 'scanning' then
    update internal.recruitment_document_scan_queue x
       set state = 'completed', completed_at = now(), claim_token = null, claimed_until = null,
           claimed_by = null, updated_at = now()
     where x.document_id = p_document_id;
    return 'already_final';
  end if;

  if v_outcome = 'clean' and (
       doc.sha256 is null or p_observed_sha256 is null or lower(p_observed_sha256) is distinct from doc.sha256) then
    v_outcome := 'integrity_mismatch';
  end if;

  if v_outcome = 'transient_failure' then
    select * into v_settings from internal.operations_settings s;
    if q.attempts >= v_settings.max_document_scan_attempts then
      perform internal.fail_recruitment_document_scan(p_document_id, coalesce(v_code, 'scan_unavailable'));
      return 'failed';
    end if;
    v_delay := coalesce(
      v_settings.document_scan_retry_schedule[least(q.attempts, cardinality(v_settings.document_scan_retry_schedule))],
      interval '2 hours');
    update internal.recruitment_document_scan_queue x
       set state = 'pending', next_attempt_at = now() + v_delay, last_error_code = coalesce(v_code, 'scan_unavailable'),
           engine = v_engine, claim_token = null, claimed_until = null, claimed_by = null, updated_at = now()
     where x.document_id = p_document_id;
    return 'retry';
  end if;

  case v_outcome
    when 'clean' then v_result := 'clean'; v_reason := null;
    when 'malicious' then v_result := 'quarantined'; v_reason := 'malware_detected';
    when 'integrity_mismatch' then v_result := 'quarantined'; v_reason := 'integrity_mismatch';
    when 'unscannable' then v_result := 'rejected'; v_reason := 'unscannable';
    when 'object_missing' then v_result := 'rejected'; v_reason := 'object_missing';
  end case;

  update internal.recruitment_document_scan_queue x
     set outcome = v_outcome, engine = v_engine, last_error_code = v_code, updated_at = now()
   where x.document_id = p_document_id;
  perform internal.record_recruitment_document_scan_result(p_document_id, v_result, v_reason);
  return v_result::text;
end;
$$;

-- Scan-kick: the existing dispatch request also fires when applicant files wait.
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

-- -----------------------------------------------------------------------------
-- Privileges: deny by default; explicit, reviewed grants only.
-- -----------------------------------------------------------------------------
revoke all on function
  authz.is_recruitment_intake(),
  authz.holds_recruitment_scan_claim(uuid),
  authz.can_read_recruitment_object(text),
  authz.can_upload_recruitment_object(text),
  authz.can_delete_recruitment_object(text),
  internal.register_recruitment_intake(uuid, text),
  internal.revoke_recruitment_intake(uuid),
  internal.require_recruitment_intake(),
  internal.recruitment_code_hash(uuid, text),
  internal.recruitment_new_code(),
  internal.recruitment_new_reference(),
  internal.recruitment_consent_version(),
  internal.recruitment_session_application(text, boolean),
  internal.recruitment_answers_problem(jsonb, jsonb, boolean),
  internal.recruitment_submission_problem(uuid),
  internal.recruitment_job_public(public.recruitment_job_openings, boolean),
  internal.sync_recruitment_document_scan_queue(),
  internal.record_recruitment_document_scan_result(uuid, public.document_status, text),
  internal.fail_recruitment_document_scan(uuid, text),
  public.recruitment_intake_get_page(text, text),
  public.recruitment_intake_start(text, text, text, text, text, text),
  public.recruitment_intake_resend_code(text),
  public.recruitment_intake_verify(text, text),
  public.recruitment_intake_session_state(text),
  public.recruitment_intake_get_application(text),
  public.recruitment_intake_save(text, text, jsonb),
  public.recruitment_intake_begin_document(text, public.recruitment_document_category, text, integer, text),
  public.recruitment_intake_complete_document(text, uuid, text, boolean),
  public.recruitment_intake_remove_document(text, uuid),
  public.recruitment_intake_submit(text, uuid, integer, integer, boolean),
  public.recruitment_intake_cleanup(integer),
  public.claim_recruitment_document_scans(integer, integer),
  public.complete_recruitment_document_scan(uuid, uuid, text, text, text, text)
from public, anon, authenticated, service_role;

-- Policy helpers run as the caller inside RLS / Storage checks.
grant execute on function
  authz.is_recruitment_intake(),
  authz.holds_recruitment_scan_claim(uuid),
  authz.can_read_recruitment_object(text),
  authz.can_upload_recruitment_object(text),
  authz.can_delete_recruitment_object(text)
to authenticated;

-- Intake API: authenticated callers, gated inside on the intake registry.
grant execute on function
  public.recruitment_intake_get_page(text, text),
  public.recruitment_intake_start(text, text, text, text, text, text),
  public.recruitment_intake_resend_code(text),
  public.recruitment_intake_verify(text, text),
  public.recruitment_intake_session_state(text),
  public.recruitment_intake_get_application(text),
  public.recruitment_intake_save(text, text, jsonb),
  public.recruitment_intake_begin_document(text, public.recruitment_document_category, text, integer, text),
  public.recruitment_intake_complete_document(text, uuid, text, boolean),
  public.recruitment_intake_remove_document(text, uuid),
  public.recruitment_intake_submit(text, uuid, integer, integer, boolean),
  public.recruitment_intake_cleanup(integer)
to authenticated;

-- Scanner API: authenticated callers, gated inside on the scanner registry.
grant execute on function
  public.claim_recruitment_document_scans(integer, integer),
  public.complete_recruitment_document_scan(uuid, uuid, text, text, text, text)
to authenticated;
