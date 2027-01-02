-- =============================================================================
-- P0-REC-UX2 — recruitment publishing readiness.
--
-- An opening's public link works only when its agency's application page is
-- published, the agency is active and an application form exists
-- (public.recruitment_intake_get_page). Until now an opening could be
-- published while its page was not, so staff shared links that showed
-- "This application page is not available".
--
-- 1. Publishing (and reopening) an opening now requires those same
--    conditions (CHK07 / CHK08).
--
-- 2. Unpublishing the page pauses every opening that is accepting
--    applications. The administrator confirms how many; the new
--    public.recruitment_confirm_page_publication checks that number inside
--    its own transaction, under the page row lock, and refuses a stale
--    confirmation (CHK09) without changing anything.
--
--    Every operation that can change that number serialises on the same
--    page row:
--      recruitment_confirm_page_publication   page FOR UPDATE
--      recruitment_set_page_published (legacy) page FOR UPDATE
--      recruitment_set_job_status             page FOR SHARE on any
--                                             transition into or out of
--                                             'published' (publish, reopen,
--                                             close, archive)
--      recruitment_save_job                   page FOR SHARE when the opening
--                                             is published (its closing date
--                                             decides whether it accepts)
--    Lock order is always opening row, then page row; the page RPCs lock no
--    opening rows, so the two cannot deadlock. The only change that cannot
--    be serialised is time passing a closing date, which can only lower the
--    number, and the check then refuses and asks again.
--
-- 3. Backward compatibility. public.recruitment_set_page_published(uuid,
--    boolean) is left unchanged so the application already in production
--    (and any emergency rollback to it) keeps working during and after this
--    migration. It performs no confirmation check: an authenticated caller
--    holding recruitment.publish (AAL2) can still unpublish through it
--    without confirming. It is a legacy path, retired by a later migration
--    that drops it once no deployed or rollback-target application calls
--    it. The confirmation guarantee is therefore enforced by the database
--    for the confirmed RPC only, not universally.
--
-- Nothing else changes. Unpublishing a page still leaves its openings
-- published (their applications and addresses are kept); they accept
-- applications again as soon as the page is republished. No data migration.
-- =============================================================================

create or replace function public.recruitment_set_job_status(p_job_id uuid, p_status public.recruitment_job_status)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.recruitment_job_openings;
  p public.recruitment_pages;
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
  -- Any transition into or out of 'published' changes how many openings an
  -- unpublish would pause: serialise with the page publication RPCs
  -- (FOR UPDATE) so their confirmed count stays exact.
  if p_status = 'published' or j.status = 'published' then
    select * into p from public.recruitment_pages x
    where x.organisation_id = j.organisation_id
    for share;
  end if;
  if p_status = 'published' and j.status <> 'published' then
    if p.organisation_id is null or not p.is_published then
      raise exception 'publish the application page before publishing openings' using errcode = 'CHK07';
    end if;
    if not exists (select 1 from public.organisations o
                   where o.id = j.organisation_id and o.status = 'active') then
      raise exception 'the agency is not active' using errcode = 'CHK07';
    end if;
    if not exists (select 1 from public.recruitment_form_versions f
                   where f.organisation_id = j.organisation_id) then
      raise exception 'the application form is not ready' using errcode = 'CHK08';
    end if;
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

comment on function public.recruitment_set_job_status(uuid, public.recruitment_job_status) is
  'Move an opening through its lifecycle (recruitment.jobs.manage). Publishing requires a published application page, an active agency and an application form (P0-REC-UX2). Transitions into or out of published lock the page row FOR SHARE.';


-- -----------------------------------------------------------------------------
-- Opening edits (unchanged except for the page lock on published openings)
-- -----------------------------------------------------------------------------
create or replace function public.recruitment_save_job(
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
  if j.status = 'published' then
    -- A published opening's closing date decides whether it accepts
    -- applications, so changing it changes how many openings an unpublish
    -- would pause: serialise with the page publication RPCs.
    perform 1 from public.recruitment_pages x where x.organisation_id = p_organisation_id for share;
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


-- -----------------------------------------------------------------------------
-- Confirmed page publication
-- -----------------------------------------------------------------------------
create function public.recruitment_confirm_page_publication(
  p_organisation_id uuid,
  p_published boolean,
  p_expected_affected integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.recruitment_pages;
  v_affected integer;
begin
  perform internal.require_identity();
  perform internal.require_capability(p_organisation_id, 'recruitment.publish');
  if p_published is null then
    raise exception 'invalid request' using errcode = 'CH400';
  end if;
  if not p_published and (p_expected_affected is null or p_expected_affected < 0) then
    raise exception 'confirm how many openings unpublishing will pause' using errcode = 'CH400';
  end if;
  -- Blocks (and is blocked by) every operation that changes the number of
  -- accepting openings; see the header.
  select * into p from public.recruitment_pages x where x.organisation_id = p_organisation_id for update;
  if p.organisation_id is null then
    raise exception 'recruitment is not set up' using errcode = 'CH404';
  end if;
  if p_published and p.privacy_notice is null then
    raise exception 'add an applicant privacy notice before publishing' using errcode = 'CHK04';
  end if;
  if p.is_published = p_published then
    return;
  end if;
  if not p_published then
    -- A new statement, so a fresh snapshot taken after the lock: it sees
    -- every change committed by an operation this lock waited for.
    select count(*) into v_affected
    from public.recruitment_job_openings x
    where x.organisation_id = p_organisation_id
      and internal.recruitment_job_accepting(x);
    if v_affected <> p_expected_affected then
      raise exception 'the openings accepting applications changed; confirm again' using errcode = 'CHK09';
    end if;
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

comment on function public.recruitment_confirm_page_publication(uuid, boolean, integer) is
  'Publish or unpublish the application page (recruitment.publish, AAL2). Unpublishing requires p_expected_affected to equal the number of openings accepting applications, checked under the page row lock; a stale confirmation raises CHK09 and changes nothing (P0-REC-UX2).';

comment on function public.recruitment_set_page_published(uuid, boolean) is
  'LEGACY (pre-P0-REC-UX2 applications). Publishes or unpublishes without a confirmed opening count. Kept only for backward compatibility and emergency rollback; use recruitment_confirm_page_publication. To be dropped once no deployed or rollback-target application calls it.';

revoke all on function public.recruitment_confirm_page_publication(uuid, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.recruitment_confirm_page_publication(uuid, boolean, integer)
  to authenticated;
