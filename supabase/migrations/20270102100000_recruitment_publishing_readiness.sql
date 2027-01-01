-- =============================================================================
-- P0-REC-UX2 — recruitment publishing readiness.
--
-- An opening's public link works only when its agency's application page is
-- published, the agency is active and an application form exists
-- (public.recruitment_intake_get_page). Until now an opening could be
-- published while its page was not, so staff shared links that showed
-- "This application page is not available".
--
-- Publishing (and reopening) an opening now requires those same conditions.
-- The page row is locked FOR SHARE, which serialises with
-- recruitment_set_page_published (FOR UPDATE): an opening can never be
-- published against a page that is being unpublished in the same instant.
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
  if p_status = 'published' and j.status <> 'published' then
    select * into p from public.recruitment_pages x
    where x.organisation_id = j.organisation_id
    for share;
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
  'Move an opening through its lifecycle (recruitment.jobs.manage). Publishing requires a published application page, an active agency and an application form (P0-REC-UX2).';
