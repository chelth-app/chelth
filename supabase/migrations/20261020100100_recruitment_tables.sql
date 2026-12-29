-- =============================================================================
-- Migration: recruitment_tables
-- Stage:     P0-E9-4A.3
--
-- Purpose
--   The recruitment data model. Recruitment belongs to the AGENCY organisation;
--   every tenant-owned row carries an authoritative organisation_id, and every
--   cross-table reference is a COMPOSITE foreign key that includes it, so a row
--   can never point at another agency's job, form version, application or
--   worker even if application code fails.
--
--     recruitment_pages                one per agency: public slug, content,
--                                      privacy notice, retention policy
--     recruitment_form_versions        immutable, versioned form definitions
--     recruitment_job_openings         draft → published → closed → archived
--     recruitment_applications         draft (applicant only) → pipeline
--     recruitment_application_events   append-only pipeline history
--     recruitment_notes                append-only internal recruiter notes
--     recruitment_interviews           lightweight interview scheduling
--     recruitment_offers               conditional offers (not contracts)
--     recruitment_application_documents applicant files with the scan trust gate
--
--   An applicant is NOT a worker. Applications are separate records; a worker
--   record is only ever created by the existing invitation flow after an
--   explicit, authorised hire (migration 20261020100300).
--
--   Access (deny by default):
--   - authenticated: SELECT only, through RLS that calls authz.has_capability
--     for the row's own organisation. No INSERT/UPDATE/DELETE grants: every
--     write is an RPC.
--   - anon: nothing (schema-wide invariant).
--   - Drafts are invisible to staff (status <> 'draft').
--   - Internal notes need recruitment.applications.manage.
--   - Session and verification secrets live in the internal schema (no API
--     access at all).
--
--   Configurable answers and repeatable sections are jsonb, but each is
--   checked by a strict, immutable validator (whitelisted keys, types and
--   lengths). Searchable fields are structured columns.
--
-- Verified by: supabase/tests/security/360_recruitment.test.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Validators (immutable; used by CHECK constraints)
-- -----------------------------------------------------------------------------

-- Plain text within a length range. Single-line text refuses every control
-- character; multi-line text allows tab / newline / carriage return only.
-- NULL passes (nullability is the column's own decision).
create function internal.recruitment_text_ok(p_value text, p_min integer, p_max integer, p_multiline boolean default false)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is null or (
    char_length(btrim(p_value)) between p_min and p_max
    and case when p_multiline then p_value !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
             else p_value !~ '[[:cntrl:]]' end
  )
$$;

create function internal.recruitment_email_ok(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is null or (
    p_value = lower(btrim(p_value))
    and char_length(p_value) <= 320
    and p_value ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  )
$$;

create function internal.recruitment_phone_ok(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is null or p_value ~ '^\+?[0-9][0-9 ().-]{5,28}[0-9]$'
$$;

-- Accent colour must keep white text at WCAG AA (4.5:1) on buttons/headers.
-- Contrast with white = 1.05 / (L + 0.05) ≥ 4.5  ⇔  relative luminance L ≤ 0.18333.
create function internal.recruitment_accent_ok(p_hex text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_channel numeric;
  v_lin numeric[] := array[]::numeric[];
begin
  if p_hex is null then
    return true;
  end if;
  if p_hex !~ '^#[0-9a-f]{6}$' then
    return false;
  end if;
  for i in 0..2 loop
    v_channel := (('x' || substr(p_hex, 2 + i * 2, 2))::bit(8)::integer)::numeric / 255;
    v_lin := v_lin || case when v_channel <= 0.04045 then v_channel / 12.92
                           else power((v_channel + 0.055) / 1.055, 2.4) end;
  end loop;
  return 0.2126 * v_lin[1] + 0.7152 * v_lin[2] + 0.0722 * v_lin[3] <= 0.18333;
end;
$$;

-- Every key of an object is in the allowed list.
create function internal.jsonb_keys_within(p_object jsonb, p_allowed text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_object) = 'object'
     and not exists (select 1 from jsonb_object_keys(p_object) k where not (k = any (p_allowed)))
$$;

-- A string member: present (when required) and within limits; absent/null when optional.
create function internal.jsonb_text_ok(p_object jsonb, p_key text, p_min integer, p_max integer, p_required boolean, p_multiline boolean default false)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_object -> p_key is null or jsonb_typeof(p_object -> p_key) = 'null' then not p_required
    when jsonb_typeof(p_object -> p_key) <> 'string' then false
    else internal.recruitment_text_ok(p_object ->> p_key, p_min, p_max, p_multiline)
  end
$$;

create function internal.jsonb_month_ok(p_object jsonb, p_key text, p_required boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_object -> p_key is null or jsonb_typeof(p_object -> p_key) = 'null' then not p_required
    when jsonb_typeof(p_object -> p_key) <> 'string' then false
    else (p_object ->> p_key) ~ '^(19[5-9][0-9]|20[0-9][0-9]|2100)-(0[1-9]|1[0-2])$'
  end
$$;

create function internal.jsonb_date_ok(p_object jsonb, p_key text, p_required boolean)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_value text := p_object ->> p_key;
begin
  if p_object -> p_key is null or jsonb_typeof(p_object -> p_key) = 'null' then
    return not p_required;
  end if;
  if jsonb_typeof(p_object -> p_key) <> 'string' or v_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return false;
  end if;
  -- make_date is immutable (a text cast depends on DateStyle) and raises on
  -- an impossible date, which the handler below turns into false.
  return make_date(substr(v_value, 1, 4)::integer, substr(v_value, 6, 2)::integer, substr(v_value, 9, 2)::integer)
         between date '1950-01-01' and date '2100-12-31';
exception when others then
  return false;
end;
$$;

-- Education: up to 10 entries.
create function internal.recruitment_education_valid(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'array'
     and jsonb_array_length(p_value) <= 10
     and not exists (
       select 1 from jsonb_array_elements(p_value) e
       where not (
         internal.jsonb_keys_within(e, array['institution', 'qualification', 'field', 'completion_year'])
         and internal.jsonb_text_ok(e, 'institution', 1, 120, true)
         and internal.jsonb_text_ok(e, 'qualification', 1, 120, true)
         and internal.jsonb_text_ok(e, 'field', 1, 120, false)
         and (e -> 'completion_year' is null or jsonb_typeof(e -> 'completion_year') = 'null'
              or (jsonb_typeof(e -> 'completion_year') = 'number'
                  and (e ->> 'completion_year') ~ '^(19[5-9][0-9]|20[0-9][0-9]|2100)$'))
       )
     )
$$;

-- Employment history: up to 15 entries. No "reason for leaving".
create function internal.recruitment_employment_valid(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'array'
     and jsonb_array_length(p_value) <= 15
     and not exists (
       select 1 from jsonb_array_elements(p_value) e
       where not (
         internal.jsonb_keys_within(e, array['employer', 'position', 'start_month', 'end_month', 'current', 'responsibilities'])
         and internal.jsonb_text_ok(e, 'employer', 1, 120, true)
         and internal.jsonb_text_ok(e, 'position', 1, 120, true)
         and internal.jsonb_month_ok(e, 'start_month', true)
         and internal.jsonb_month_ok(e, 'end_month', false)
         and (e -> 'current' is null or jsonb_typeof(e -> 'current') in ('boolean', 'null'))
         and internal.jsonb_text_ok(e, 'responsibilities', 1, 1500, false, true)
         and (e ->> 'end_month' is null or e ->> 'end_month' >= e ->> 'start_month')
         and not (coalesce((e ->> 'current')::boolean, false) and e ->> 'end_month' is not null)
       )
     )
$$;

-- Declared credentials: UNVERIFIED applicant statements. No licence numbers.
create function internal.recruitment_credentials_valid(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'array'
     and jsonb_array_length(p_value) <= 15
     and not exists (
       select 1 from jsonb_array_elements(p_value) e
       where not (
         internal.jsonb_keys_within(e, array['credential_type_key', 'name', 'issuing_authority', 'jurisdiction', 'expiry_date'])
         and (e -> 'credential_type_key' is null or jsonb_typeof(e -> 'credential_type_key') = 'null'
              or (jsonb_typeof(e -> 'credential_type_key') = 'string'
                  and (e ->> 'credential_type_key') ~ '^[a-z][a-z0-9_]{1,80}$'))
         and internal.jsonb_text_ok(e, 'name', 1, 120, true)
         and internal.jsonb_text_ok(e, 'issuing_authority', 1, 120, false)
         and internal.jsonb_text_ok(e, 'jurisdiction', 1, 80, false)
         and internal.jsonb_date_ok(e, 'expiry_date', false)
       )
     )
$$;

-- Professional references: up to 5. Never contacted automatically.
create function internal.recruitment_references_valid(p_value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_value) = 'array'
     and jsonb_array_length(p_value) <= 5
     and not exists (
       select 1 from jsonb_array_elements(p_value) e
       where not (
         internal.jsonb_keys_within(e, array['name', 'relationship', 'organisation', 'contact'])
         and internal.jsonb_text_ok(e, 'name', 1, 120, true)
         and internal.jsonb_text_ok(e, 'relationship', 1, 120, true)
         and internal.jsonb_text_ok(e, 'organisation', 1, 120, false)
         and internal.jsonb_text_ok(e, 'contact', 3, 200, true)
       )
     )
$$;

-- Form definition (structured, validated; no HTML, scripts or expressions).
--   sections.<name>: "required" | "optional" | "off"
--     (availability and resume cannot be "off"? availability may be off;
--      resume may be required or optional only)
--   fields.<name>:   "required" | "optional" | "off" (per-field allowed sets)
--   references_min:  0..3 (only meaningful when references are enabled)
--   questions:       0..20 custom screening questions
-- Core identity (first/last name, email, city, country), privacy notice and
-- submission acknowledgements are NOT configurable and cannot be disabled.
create function internal.recruitment_form_definition_valid(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_sections jsonb := p_value -> 'sections';
  v_fields jsonb := p_value -> 'fields';
  v_questions jsonb := p_value -> 'questions';
  v_question jsonb;
  v_keys text[] := array[]::text[];
  v_type text;
  v_option jsonb;
  v_options text[];
begin
  if jsonb_typeof(p_value) <> 'object'
     or not internal.jsonb_keys_within(p_value, array['schema', 'intro', 'confirmation', 'sections', 'fields', 'references_min', 'questions'])
     or coalesce(p_value ->> 'schema', '') <> '1'
     or not internal.jsonb_text_ok(p_value, 'intro', 1, 1000, false, true)
     or not internal.jsonb_text_ok(p_value, 'confirmation', 1, 1000, false, true)
     or octet_length(p_value::text) > 65536 then
    return false;
  end if;

  -- Sections: every key present, closed vocabulary.
  if jsonb_typeof(v_sections) <> 'object'
     or not internal.jsonb_keys_within(v_sections, array['education', 'employment', 'credentials', 'references', 'availability', 'cover_letter', 'resume'])
     or (select count(*) from jsonb_object_keys(v_sections)) <> 7
     or coalesce(v_sections ->> 'education', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'employment', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'credentials', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'references', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'availability', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'cover_letter', '') not in ('required', 'optional', 'off')
     or coalesce(v_sections ->> 'resume', '') not in ('required', 'optional') then
    return false;
  end if;

  if jsonb_typeof(v_fields) <> 'object'
     or not internal.jsonb_keys_within(v_fields, array['preferred_name', 'phone', 'postal_code', 'region', 'summary', 'travel_radius'])
     or (select count(*) from jsonb_object_keys(v_fields)) <> 6
     or coalesce(v_fields ->> 'preferred_name', '') not in ('optional', 'off')
     or coalesce(v_fields ->> 'phone', '') not in ('required', 'optional')
     or coalesce(v_fields ->> 'postal_code', '') not in ('required', 'optional', 'off')
     or coalesce(v_fields ->> 'region', '') not in ('required', 'optional', 'off')
     or coalesce(v_fields ->> 'summary', '') not in ('optional', 'off')
     or coalesce(v_fields ->> 'travel_radius', '') not in ('optional', 'off') then
    return false;
  end if;

  if jsonb_typeof(p_value -> 'references_min') <> 'number'
     or (p_value ->> 'references_min') !~ '^[0-3]$' then
    return false;
  end if;

  if jsonb_typeof(v_questions) <> 'array' or jsonb_array_length(v_questions) > 20 then
    return false;
  end if;

  for v_question in select * from jsonb_array_elements(v_questions) loop
    v_type := v_question ->> 'type';
    if not internal.jsonb_keys_within(v_question, array['key', 'type', 'label', 'help', 'required', 'options', 'min', 'max'])
       or coalesce(v_question ->> 'key', '') !~ '^q_[a-z0-9]{4,16}$'
       or (v_question ->> 'key') = any (v_keys)
       or v_type is null
       or v_type not in ('short_text', 'long_text', 'yes_no', 'single_select', 'multi_select', 'number', 'date')
       or not internal.jsonb_text_ok(v_question, 'label', 1, 200, true)
       or not internal.jsonb_text_ok(v_question, 'help', 1, 300, false)
       or jsonb_typeof(v_question -> 'required') is distinct from 'boolean' then
      return false;
    end if;
    v_keys := v_keys || (v_question ->> 'key');

    if v_type in ('single_select', 'multi_select') then
      if jsonb_typeof(v_question -> 'options') <> 'array'
         or jsonb_array_length(v_question -> 'options') not between 2 and 20 then
        return false;
      end if;
      v_options := array[]::text[];
      for v_option in select * from jsonb_array_elements(v_question -> 'options') loop
        if jsonb_typeof(v_option) <> 'string'
           or not internal.recruitment_text_ok(v_option #>> '{}', 1, 100)
           or (v_option #>> '{}') = any (v_options) then
          return false;
        end if;
        v_options := v_options || (v_option #>> '{}');
      end loop;
    elsif v_question ? 'options' then
      return false;
    end if;

    if v_type = 'number' then
      if (v_question ? 'min' and jsonb_typeof(v_question -> 'min') <> 'number')
         or (v_question ? 'max' and jsonb_typeof(v_question -> 'max') <> 'number')
         or (v_question ? 'min' and v_question ? 'max'
             and (v_question ->> 'min')::numeric > (v_question ->> 'max')::numeric) then
        return false;
      end if;
    elsif v_question ? 'min' or v_question ? 'max' then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

create function internal.recruitment_default_form_definition()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'schema', 1,
    'sections', jsonb_build_object(
      'education', 'optional', 'employment', 'optional', 'credentials', 'optional',
      'references', 'optional', 'availability', 'required', 'cover_letter', 'optional',
      'resume', 'required'),
    'fields', jsonb_build_object(
      'preferred_name', 'optional', 'phone', 'required', 'postal_code', 'optional',
      'region', 'optional', 'summary', 'optional', 'travel_radius', 'optional'),
    'references_min', 0,
    'questions', '[]'::jsonb
  )
$$;

-- Text arrays drawn from a closed vocabulary.
create function internal.text_array_within(p_value text[], p_allowed text[], p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is null or (cardinality(p_value) <= p_max and p_value <@ p_allowed
         and cardinality(p_value) = (select count(distinct v) from unnest(p_value) v))
$$;

-- Free-text tags (specialties).
create function internal.text_tags_ok(p_value text[], p_max_items integer, p_max_length integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is null or (
    cardinality(p_value) <= p_max_items
    and not exists (select 1 from unnest(p_value) v where not internal.recruitment_text_ok(v, 1, p_max_length))
  )
$$;

-- -----------------------------------------------------------------------------
-- Recruitment page (one per agency)
-- -----------------------------------------------------------------------------
create table public.recruitment_pages (
  organisation_id uuid primary key,
  organisation_type public.organisation_type not null default 'agency' check (organisation_type = 'agency'),
  public_slug text not null unique
    check (char_length(public_slug) between 3 and 63 and public_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  is_published boolean not null default false,
  headline text check (internal.recruitment_text_ok(headline, 2, 120)),
  introduction text check (internal.recruitment_text_ok(introduction, 1, 2000, true)),
  accent_color text check (internal.recruitment_accent_ok(accent_color)),
  contact_email text check (internal.recruitment_email_ok(contact_email)),
  contact_phone text check (internal.recruitment_phone_ok(contact_phone)),
  show_contact boolean not null default false,
  privacy_notice text check (internal.recruitment_text_ok(privacy_notice, 40, 8000, true)),
  privacy_notice_version integer not null default 0 check (privacy_notice_version >= 0),
  -- Retention (days) within documented limits (docs/security/RECRUITMENT_DATA_PROTECTION.md).
  retention_unsuccessful_days integer not null default 365 check (retention_unsuccessful_days between 30 and 2555),
  retention_draft_days integer not null default 30 check (retention_draft_days between 1 and 90),
  published_at timestamptz,
  published_by_profile_id uuid references public.profiles (id) on delete set null,
  updated_by_profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organisation_id, organisation_type) references public.organisations (id, type) on delete restrict,
  check (not is_published or (privacy_notice is not null and privacy_notice_version > 0)),
  check (not show_contact or contact_email is not null or contact_phone is not null)
);

comment on table public.recruitment_pages is
  'Agency recruitment page. Starts unpublished; only recruitment.publish (AAL2) publishes. Public reads go through the intake boundary only.';

create trigger recruitment_pages_set_updated_at
  before update on public.recruitment_pages
  for each row execute function internal.set_updated_at();

create trigger recruitment_pages_ownership_immutable
  before update on public.recruitment_pages
  for each row execute function internal.enforce_immutable_columns('organisation_id', 'organisation_type');

-- -----------------------------------------------------------------------------
-- Form versions (immutable)
-- -----------------------------------------------------------------------------
create table public.recruitment_form_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  version integer not null check (version >= 1),
  definition jsonb not null check (internal.recruitment_form_definition_valid(definition)),
  created_by_profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organisation_id, version),
  unique (id, organisation_id)
);

comment on table public.recruitment_form_versions is
  'Immutable form versions. Applications keep the version they were submitted with, so editing a form never rewrites history.';

create trigger recruitment_form_versions_append_only
  before update or delete on public.recruitment_form_versions
  for each row execute function internal.refuse_update_delete();

-- -----------------------------------------------------------------------------
-- Job openings
-- -----------------------------------------------------------------------------
create table public.recruitment_job_openings (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  slug text not null check (char_length(slug) between 3 and 63 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (internal.recruitment_text_ok(title, 2, 120)),
  discipline_key text references public.disciplines (key) on delete restrict,
  employment_types public.recruitment_employment_type[] not null default '{}'
    check (cardinality(employment_types) <= 4),
  description text check (internal.recruitment_text_ok(description, 1, 5000, true)),
  required_experience text check (internal.recruitment_text_ok(required_experience, 1, 1000, true)),
  qualifications text check (internal.recruitment_text_ok(qualifications, 1, 2000, true)),
  locations text check (internal.recruitment_text_ok(locations, 1, 300)),
  shift_preferences text[] not null default '{}'
    check (internal.text_array_within(shift_preferences, array['day', 'evening', 'night', 'weekend'], 4)),
  compensation_min numeric(12, 2) check (compensation_min is null or compensation_min >= 0),
  compensation_max numeric(12, 2) check (compensation_max is null or compensation_max >= 0),
  compensation_currency text references public.currencies (code) on delete restrict,
  compensation_period text check (compensation_period is null or compensation_period in ('hour', 'year')),
  closes_on date,
  status public.recruitment_job_status not null default 'draft',
  published_at timestamptz,
  closed_at timestamptz,
  archived_at timestamptz,
  created_by_profile_id uuid references public.profiles (id) on delete set null,
  updated_by_profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, slug),
  unique (id, organisation_id),
  check ((compensation_min is null and compensation_max is null)
         or (compensation_currency is not null and compensation_period is not null)),
  check (compensation_min is null or compensation_max is null or compensation_max >= compensation_min)
);

comment on table public.recruitment_job_openings is
  'Recruitment job openings (NOT shifts or staffing requests). Only published, unexpired openings accept applications.';

create index recruitment_job_openings_org_idx on public.recruitment_job_openings (organisation_id, status, created_at desc);

create trigger recruitment_job_openings_set_updated_at
  before update on public.recruitment_job_openings
  for each row execute function internal.set_updated_at();

create trigger recruitment_job_openings_ownership_immutable
  before update on public.recruitment_job_openings
  for each row execute function internal.enforce_immutable_columns('organisation_id', 'created_at');

create function internal.recruitment_job_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and not (
    (old.status = 'draft' and new.status in ('published', 'archived'))
    or (old.status = 'published' and new.status in ('closed', 'archived'))
    or (old.status = 'closed' and new.status in ('published', 'archived'))
  ) then
    raise exception 'invalid job opening transition' using errcode = 'CH409';
  end if;
  if old.status = 'archived' and new is distinct from old then
    raise exception 'archived job openings are read-only' using errcode = 'CH409';
  end if;
  -- The public address of a published opening never changes under applicants.
  if new.slug is distinct from old.slug and old.status <> 'draft' then
    raise exception 'the address of a published job opening cannot change' using errcode = 'CH409';
  end if;
  return new;
end;
$$;

create trigger recruitment_job_openings_transition
  before update on public.recruitment_job_openings
  for each row execute function internal.recruitment_job_transition();

-- Accepting applications: published and not past its closing date. The
-- closing date is honoured to the end of that calendar day anywhere
-- (UTC−12), so no applicant loses their last day to a timezone.
create function internal.recruitment_job_accepting(p_job public.recruitment_job_openings)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_job.status = 'published'
     and (p_job.closes_on is null
          or now() < ((p_job.closes_on + 1)::timestamp at time zone 'Etc/GMT+12'))
$$;

-- -----------------------------------------------------------------------------
-- Applications
-- -----------------------------------------------------------------------------
create table public.recruitment_applications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  organisation_type public.organisation_type not null default 'agency' check (organisation_type = 'agency'),
  job_opening_id uuid,
  form_version_id uuid not null,
  reference text not null unique check (reference ~ '^APP-[0-9A-HJKMNP-TV-Z]{8}$'),
  status public.recruitment_application_status not null default 'draft',
  status_changed_at timestamptz not null default now(),

  -- Personal information (the default set; nothing sensitive by default).
  email text not null check (internal.recruitment_email_ok(email)),
  email_verified_at timestamptz,
  first_name text not null check (internal.recruitment_text_ok(first_name, 1, 80)),
  last_name text not null check (internal.recruitment_text_ok(last_name, 1, 80)),
  preferred_name text check (internal.recruitment_text_ok(preferred_name, 1, 80)),
  phone text check (internal.recruitment_phone_ok(phone)),
  city text check (internal.recruitment_text_ok(city, 1, 80)),
  region text check (internal.recruitment_text_ok(region, 1, 80)),
  postal_code text check (postal_code is null or postal_code ~ '^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$'),
  country text check (country is null or country ~ '^[A-Z]{2}$'),

  -- Professional information.
  discipline_key text references public.disciplines (key) on delete restrict,
  other_role text check (internal.recruitment_text_ok(other_role, 1, 80)),
  years_experience smallint check (years_experience is null or years_experience between 0 and 60),
  specialties text[] not null default '{}' check (internal.text_tags_ok(specialties, 20, 60)),
  care_settings text[] not null default '{}'
    check (internal.text_array_within(care_settings,
      array['hospital', 'long_term_care', 'home_care', 'clinic', 'behavioral_health', 'rehabilitation', 'hospice', 'school', 'other'], 9)),
  professional_summary text check (internal.recruitment_text_ok(professional_summary, 1, 2000, true)),

  -- Repeatable sections (strictly validated jsonb).
  education jsonb not null default '[]'::jsonb check (internal.recruitment_education_valid(education)),
  employment_history jsonb not null default '[]'::jsonb check (internal.recruitment_employment_valid(employment_history)),
  declared_credentials jsonb not null default '[]'::jsonb check (internal.recruitment_credentials_valid(declared_credentials)),
  professional_references jsonb not null default '[]'::jsonb check (internal.recruitment_references_valid(professional_references)),

  -- Availability and preferences (never operational availability).
  employment_types public.recruitment_employment_type[] not null default '{}' check (cardinality(employment_types) <= 4),
  preferred_days text[] not null default '{}'
    check (internal.text_array_within(preferred_days, array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], 7)),
  shift_times text[] not null default '{}'
    check (internal.text_array_within(shift_times, array['day', 'evening', 'night'], 3)),
  weekend_availability boolean,
  earliest_start_date date check (earliest_start_date is null or earliest_start_date between date '2020-01-01' and date '2100-12-31'),
  preferred_locations text check (internal.recruitment_text_ok(preferred_locations, 1, 300)),
  travel_radius integer check (travel_radius is null or travel_radius between 0 and 1000),
  travel_radius_unit text check (travel_radius_unit is null or travel_radius_unit in ('km', 'mi')),

  -- Custom screening answers, validated against the form version by the RPCs.
  answers jsonb not null default '{}'::jsonb
    check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) <= 32768),

  -- Submission and acknowledgement record.
  consent_version integer check (consent_version is null or consent_version >= 1),
  privacy_notice_version integer check (privacy_notice_version is null or privacy_notice_version >= 1),
  consented_at timestamptz,
  submitted_at timestamptz,
  submission_key uuid unique,

  assigned_recruiter_profile_id uuid references public.profiles (id) on delete set null,
  last_activity_at timestamptz not null default now(),

  -- Conversion (set only by public.recruitment_hire_applicant).
  converted_invite_id uuid references public.organisation_invites (id) on delete restrict,
  converted_worker_id uuid,
  converted_at timestamptz,
  converted_by_profile_id uuid references public.profiles (id) on delete set null,

  -- Retention.
  legal_hold boolean not null default false,
  anonymised_at timestamptz,
  draft_expires_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  foreign key (organisation_id, organisation_type) references public.organisations (id, type) on delete restrict,
  foreign key (job_opening_id, organisation_id)
    references public.recruitment_job_openings (id, organisation_id) on delete restrict,
  foreign key (form_version_id, organisation_id)
    references public.recruitment_form_versions (id, organisation_id) on delete restrict,
  foreign key (converted_worker_id, organisation_id)
    references public.agency_workers (id, agency_organisation_id) on delete restrict,
  unique (id, organisation_id),
  check (status = 'draft' or (submitted_at is not null and consented_at is not null and email_verified_at is not null
                              and consent_version is not null and privacy_notice_version is not null)),
  check (status = 'draft' or draft_expires_at is null),
  check (status <> 'draft' or draft_expires_at is not null),
  check (status <> 'hired' or converted_at is not null),
  check (converted_at is null or converted_invite_id is not null or converted_worker_id is not null),
  check ((travel_radius is null) = (travel_radius_unit is null)),
  check (anonymised_at is null or status in ('rejected', 'withdrawn'))
);

comment on table public.recruitment_applications is
  'Employment applications owned by ONE agency. Not workers. Drafts are applicant-only. Same person may apply to several agencies; each agency sees only its own records.';
comment on column public.recruitment_applications.declared_credentials is
  'Applicant-declared and UNVERIFIED. Never evidence of compliance.';

-- One open draft per person per agency per opening (resume rather than duplicate).
create unique index recruitment_applications_one_draft
  on public.recruitment_applications (organisation_id, email, coalesce(job_opening_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'draft';
create index recruitment_applications_org_submitted_idx
  on public.recruitment_applications (organisation_id, submitted_at desc) where status <> 'draft';
create index recruitment_applications_org_status_idx
  on public.recruitment_applications (organisation_id, status, last_activity_at desc);
create index recruitment_applications_org_email_idx on public.recruitment_applications (organisation_id, email);
create index recruitment_applications_job_idx on public.recruitment_applications (job_opening_id) where job_opening_id is not null;
create index recruitment_applications_draft_expiry_idx
  on public.recruitment_applications (draft_expires_at) where status = 'draft';
-- Several applications of the same person may share one invitation (one worker).
create index recruitment_applications_invite_idx
  on public.recruitment_applications (converted_invite_id) where converted_invite_id is not null;

create trigger recruitment_applications_set_updated_at
  before update on public.recruitment_applications
  for each row execute function internal.set_updated_at();

create trigger recruitment_applications_ownership_immutable
  before update on public.recruitment_applications
  for each row execute function internal.enforce_immutable_columns(
    'organisation_id', 'organisation_type', 'job_opening_id', 'reference', 'created_at');

-- Pipeline state machine. Hiring is only reachable inside the hire RPC
-- (transaction-local flag), and a conversion, once recorded, is permanent.
create function internal.recruitment_application_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if not (
      (old.status = 'draft' and new.status = 'new')
      or (old.status = 'new' and new.status in ('under_review', 'shortlisted', 'rejected', 'withdrawn'))
      or (old.status = 'under_review' and new.status in ('shortlisted', 'rejected', 'withdrawn'))
      or (old.status = 'shortlisted' and new.status in ('under_review', 'interview', 'conditional_offer', 'hired', 'rejected', 'withdrawn'))
      or (old.status = 'interview' and new.status in ('shortlisted', 'conditional_offer', 'hired', 'rejected', 'withdrawn'))
      or (old.status = 'conditional_offer' and new.status in ('interview', 'hired', 'rejected', 'withdrawn'))
      -- Explicit, audited reopening only (never straight to hired).
      or (old.status in ('rejected', 'withdrawn') and new.status = 'under_review')
    ) then
      raise exception 'invalid application transition' using errcode = 'CH409';
    end if;
    if new.status = 'hired' and coalesce(current_setting('chelth.recruitment_hire', true), '') <> 'on' then
      raise exception 'hiring requires the hire operation' using errcode = 'CH409';
    end if;
    if old.anonymised_at is not null then
      raise exception 'anonymised applications cannot change state' using errcode = 'CH409';
    end if;
    new.status_changed_at := now();
  end if;
  -- A conversion is permanent. Only the hire operation may re-issue the
  -- invitation of a conversion (e.g. after it was revoked), and only until a
  -- worker record is linked.
  if old.converted_at is not null and (
       new.converted_at is distinct from old.converted_at
       or (old.converted_worker_id is not null and new.converted_worker_id is distinct from old.converted_worker_id)
       or (new.converted_invite_id is distinct from old.converted_invite_id
           and (old.converted_worker_id is not null
                or coalesce(current_setting('chelth.recruitment_hire', true), '') <> 'on'))) then
    raise exception 'a recorded conversion is permanent' using errcode = 'CH409';
  end if;
  if old.status <> 'draft' and new.form_version_id is distinct from old.form_version_id then
    raise exception 'a submitted application keeps its form version' using errcode = 'CH409';
  end if;
  return new;
end;
$$;

create trigger recruitment_applications_transition
  before update on public.recruitment_applications
  for each row execute function internal.recruitment_application_transition();

-- -----------------------------------------------------------------------------
-- Pipeline history (append-only)
-- -----------------------------------------------------------------------------
create table public.recruitment_application_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  event text not null check (event in (
    'submitted', 'status_changed', 'assigned', 'interview_scheduled', 'interview_updated',
    'offer_recorded', 'offer_updated', 'hired', 'linked_worker', 'worker_record_linked',
    'invitation_resent', 'anonymised', 'legal_hold_changed', 'applicant_updated')),
  from_status public.recruitment_application_status,
  to_status public.recruitment_application_status,
  reason text check (internal.recruitment_text_ok(reason, 1, 500, true)),
  actor_profile_id uuid references public.profiles (id) on delete set null,
  occurred_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade
);

create index recruitment_application_events_app_idx
  on public.recruitment_application_events (application_id, occurred_at desc);
create index recruitment_application_events_org_idx
  on public.recruitment_application_events (organisation_id, occurred_at desc);

-- Append-only, except that rows are removed with their application by
-- retention deletion (cascade), which never happens through the API.
create function internal.refuse_recruitment_history_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- Anonymisation clears free-text reasons; nothing else may change.
    if (to_jsonb(new) - 'reason') is distinct from (to_jsonb(old) - 'reason')
       or (new.reason is not null and new.reason is distinct from old.reason) then
      raise exception '% rows are append-only', tg_table_name using errcode = 'CH409';
    end if;
    return new;
  end if;
  return old;
end;
$$;

create trigger recruitment_application_events_append_only
  before update on public.recruitment_application_events
  for each row execute function internal.refuse_recruitment_history_update();

-- -----------------------------------------------------------------------------
-- Internal notes (append-only; recruitment staff only; never transferred)
-- -----------------------------------------------------------------------------
create table public.recruitment_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  author_profile_id uuid references public.profiles (id) on delete set null,
  body text not null check (internal.recruitment_text_ok(body, 1, 4000, true)),
  created_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade
);

comment on table public.recruitment_notes is
  'Internal recruiter notes. Never shown to applicants, facilities or workers; never transferred to worker records.';

create index recruitment_notes_app_idx on public.recruitment_notes (application_id, created_at desc);

create trigger recruitment_notes_append_only
  before update on public.recruitment_notes
  for each row execute function internal.refuse_update_delete();

-- -----------------------------------------------------------------------------
-- Interviews
-- -----------------------------------------------------------------------------
create table public.recruitment_interviews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  starts_at timestamptz not null,
  duration_minutes integer not null default 30 check (duration_minutes between 10 and 480),
  timezone text not null check (char_length(timezone) between 1 and 64),
  method public.recruitment_interview_method not null,
  interviewer_profile_id uuid references public.profiles (id) on delete set null,
  location text check (internal.recruitment_text_ok(location, 1, 300)),
  meeting_url text check (meeting_url is null or (char_length(meeting_url) <= 500 and meeting_url ~ '^https://[^[:space:]<>"]{3,}$')),
  internal_notes text check (internal.recruitment_text_ok(internal_notes, 1, 2000, true)),
  status public.recruitment_interview_status not null default 'scheduled',
  outcome text check (outcome is null or outcome in ('advance', 'hold', 'not_progressing')),
  outcome_notes text check (internal.recruitment_text_ok(outcome_notes, 1, 2000, true)),
  schedule_version integer not null default 1 check (schedule_version >= 1),
  created_by_profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade,
  unique (id, organisation_id),
  check (outcome is null or status = 'completed')
);

create index recruitment_interviews_app_idx on public.recruitment_interviews (application_id, starts_at desc);
create index recruitment_interviews_org_idx on public.recruitment_interviews (organisation_id, starts_at);

create trigger recruitment_interviews_set_updated_at
  before update on public.recruitment_interviews
  for each row execute function internal.set_updated_at();

create function internal.recruitment_interview_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.organisation_id is distinct from old.organisation_id
     or new.application_id is distinct from old.application_id then
    raise exception 'interview ownership is immutable' using errcode = 'CH409';
  end if;
  if new.status is distinct from old.status and not (
    (old.status in ('scheduled', 'rescheduled') and new.status in ('rescheduled', 'completed', 'cancelled', 'no_show'))
  ) then
    raise exception 'invalid interview transition' using errcode = 'CH409';
  end if;
  if old.status in ('completed', 'cancelled', 'no_show')
     and (new.starts_at, new.duration_minutes, new.timezone, new.method)
         is distinct from (old.starts_at, old.duration_minutes, old.timezone, old.method) then
    raise exception 'a closed interview cannot be rescheduled' using errcode = 'CH409';
  end if;
  return new;
end;
$$;

create trigger recruitment_interviews_transition
  before update on public.recruitment_interviews
  for each row execute function internal.recruitment_interview_transition();

-- -----------------------------------------------------------------------------
-- Conditional offers (a record, never a contract; never activates a worker)
-- -----------------------------------------------------------------------------
create table public.recruitment_offers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  discipline_key text references public.disciplines (key) on delete restrict,
  employment_type public.recruitment_employment_type,
  expected_start_date date,
  conditions text check (internal.recruitment_text_ok(conditions, 1, 2000, true)),
  internal_notes text check (internal.recruitment_text_ok(internal_notes, 1, 2000, true)),
  status public.recruitment_offer_status not null default 'proposed',
  decided_at timestamptz,
  created_by_profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade,
  check ((status = 'proposed') = (decided_at is null))
);

create unique index recruitment_offers_one_open
  on public.recruitment_offers (application_id) where status in ('proposed', 'accepted');
create index recruitment_offers_app_idx on public.recruitment_offers (application_id, created_at desc);

create trigger recruitment_offers_set_updated_at
  before update on public.recruitment_offers
  for each row execute function internal.set_updated_at();

create function internal.recruitment_offer_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.organisation_id is distinct from old.organisation_id
     or new.application_id is distinct from old.application_id then
    raise exception 'offer ownership is immutable' using errcode = 'CH409';
  end if;
  if new.status is distinct from old.status and not (
    (old.status = 'proposed' and new.status in ('accepted', 'declined', 'withdrawn'))
    or (old.status = 'accepted' and new.status = 'withdrawn')
  ) then
    raise exception 'invalid offer transition' using errcode = 'CH409';
  end if;
  return new;
end;
$$;

create trigger recruitment_offers_transition
  before update on public.recruitment_offers
  for each row execute function internal.recruitment_offer_transition();

-- -----------------------------------------------------------------------------
-- Applicant documents (private bucket, scan trust gate)
--   Object path (server-generated, no PII):
--     {organisation_id}/{application_id}/{document_id}
--   Trust states reuse public.document_status:
--     upload_pending → scanning → clean | quarantined | rejected
--   Only `clean` documents can ever be opened by recruiters.
-- -----------------------------------------------------------------------------
create table public.recruitment_application_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  application_id uuid not null,
  category public.recruitment_document_category not null,
  display_name text not null check (internal.recruitment_text_ok(display_name, 1, 120)
                                    and display_name !~ '[/\\<>:"|?*]'),
  storage_path text generated always as (
    organisation_id::text || '/' || application_id::text || '/' || id::text
  ) stored,
  mime_type text not null check (mime_type in (
    'application/pdf', 'image/jpeg', 'image/png',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  declared_size_bytes integer not null check (declared_size_bytes between 1 and 10485760),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  status public.document_status not null default 'upload_pending',
  status_reason text check (status_reason is null or status_reason ~ '^[a-z_]{1,60}$'),
  status_changed_at timestamptz not null default now(),
  -- Removed by the applicant before submission, or deleted under retention.
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (application_id, organisation_id)
    references public.recruitment_applications (id, organisation_id) on delete cascade,
  unique (storage_path),
  unique (id, organisation_id)
);

comment on table public.recruitment_application_documents is
  'Applicant files. Private storage, random server-generated keys, malware scan gate; only clean files are downloadable by authorised recruiters.';

create index recruitment_documents_app_idx on public.recruitment_application_documents (application_id, created_at);
create index recruitment_documents_pending_idx on public.recruitment_application_documents (created_at)
  where status = 'upload_pending' and deleted_at is null;

create function internal.protect_recruitment_document()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.organisation_id is distinct from old.organisation_id
     or new.application_id is distinct from old.application_id
     or new.category is distinct from old.category
     or new.mime_type is distinct from old.mime_type
     or new.declared_size_bytes is distinct from old.declared_size_bytes
     or new.created_at is distinct from old.created_at
     or (old.sha256 is not null and new.sha256 is distinct from old.sha256)
     or (old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at) then
    raise exception 'applicant document evidence is immutable' using errcode = 'CH409';
  end if;
  if new.status is distinct from old.status and not (
    (old.status = 'upload_pending' and new.status in ('scanning', 'rejected'))
    or (old.status = 'scanning' and new.status in ('clean', 'quarantined', 'rejected'))
  ) then
    raise exception 'invalid document status transition' using errcode = 'CH409';
  end if;
  new.status_changed_at := case when new.status is distinct from old.status then now() else old.status_changed_at end;
  return new;
end;
$$;

create trigger recruitment_documents_protect
  before update on public.recruitment_application_documents
  for each row execute function internal.protect_recruitment_document();

-- -----------------------------------------------------------------------------
-- RLS (deny by default; SELECT only, capability-scoped to the row's agency)
-- -----------------------------------------------------------------------------
alter table public.recruitment_pages enable row level security;
alter table public.recruitment_form_versions enable row level security;
alter table public.recruitment_job_openings enable row level security;
alter table public.recruitment_applications enable row level security;
alter table public.recruitment_application_events enable row level security;
alter table public.recruitment_notes enable row level security;
alter table public.recruitment_interviews enable row level security;
alter table public.recruitment_offers enable row level security;
alter table public.recruitment_application_documents enable row level security;

grant select on
  public.recruitment_pages,
  public.recruitment_form_versions,
  public.recruitment_job_openings,
  public.recruitment_applications,
  public.recruitment_application_events,
  public.recruitment_notes,
  public.recruitment_interviews,
  public.recruitment_offers,
  public.recruitment_application_documents
to authenticated;

create policy recruitment_pages_select on public.recruitment_pages
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_form_versions_select on public.recruitment_form_versions
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_job_openings_select on public.recruitment_job_openings
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_applications_select on public.recruitment_applications
  for select to authenticated
  using (status <> 'draft' and authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_application_events_select on public.recruitment_application_events
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_notes_select on public.recruitment_notes
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.applications.manage'));

create policy recruitment_interviews_select on public.recruitment_interviews
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

create policy recruitment_offers_select on public.recruitment_offers
  for select to authenticated
  using (authz.has_capability(organisation_id, 'recruitment.view'));

-- Metadata only (category, name, scan state). Opening a file additionally
-- needs recruitment.documents.view at AAL2 through the audited RPC.
create policy recruitment_documents_select on public.recruitment_application_documents
  for select to authenticated
  using (
    deleted_at is null
    and authz.has_capability(organisation_id, 'recruitment.view')
    and exists (
      select 1 from public.recruitment_applications a
      where a.id = application_id and a.organisation_id = recruitment_application_documents.organisation_id
        and a.status <> 'draft'
    )
  );

-- -----------------------------------------------------------------------------
-- Private bucket (policies are created with the intake boundary,
-- migration 20261020100200, which owns every Storage path into it).
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recruitment-documents', 'recruitment-documents', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);

-- -----------------------------------------------------------------------------
-- Privileges for helpers: immutable validators run inside CHECK constraints
-- (as the table owner); no API role needs them.
-- -----------------------------------------------------------------------------
revoke all on function
  internal.recruitment_text_ok(text, integer, integer, boolean),
  internal.recruitment_email_ok(text),
  internal.recruitment_phone_ok(text),
  internal.recruitment_accent_ok(text),
  internal.jsonb_keys_within(jsonb, text[]),
  internal.jsonb_text_ok(jsonb, text, integer, integer, boolean, boolean),
  internal.jsonb_month_ok(jsonb, text, boolean),
  internal.jsonb_date_ok(jsonb, text, boolean),
  internal.recruitment_education_valid(jsonb),
  internal.recruitment_employment_valid(jsonb),
  internal.recruitment_credentials_valid(jsonb),
  internal.recruitment_references_valid(jsonb),
  internal.recruitment_form_definition_valid(jsonb),
  internal.recruitment_default_form_definition(),
  internal.text_array_within(text[], text[], integer),
  internal.text_tags_ok(text[], integer, integer),
  internal.recruitment_job_transition(),
  internal.recruitment_job_accepting(public.recruitment_job_openings),
  internal.recruitment_application_transition(),
  internal.refuse_recruitment_history_update(),
  internal.recruitment_interview_transition(),
  internal.recruitment_offer_transition(),
  internal.protect_recruitment_document()
from public, anon, authenticated, service_role;
