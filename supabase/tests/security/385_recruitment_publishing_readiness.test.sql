-- =============================================================================
-- Recruitment publishing readiness (P0-REC-UX2)
-- P1  an opening cannot be published (or reopened) while its agency's
--     application page is unpublished: CHK07, for recruiters and admins alike
-- P2  an opening cannot be published without an application form: CHK08
-- P3  unpublishing a page keeps openings, their addresses and applications;
--     republishing restores exactly the openings that are still eligible
-- P4  closed openings stay closed; closing still works while unpublished
-- P5  tenant isolation: another agency's page state or openings never count
-- P6  the function keeps its security properties
-- =============================================================================
begin;
\ir _helpers.psql

select plan(32);

create temp table ids as
select
  pg_temp.create_user('alice@example.test')  as alice,   -- Alpha admin (owner)
  pg_temp.create_user('rita@example.test')   as rita,    -- Alpha recruiter
  pg_temp.create_user('bob@example.test')    as bob,     -- Bravo admin (owner)
  pg_temp.create_user('carl@example.test')   as carl,    -- Charlie admin (owner)
  pg_temp.create_user('intake@example.test') as intake;  -- intake principal
grant select on ids to authenticated;

create temp table orgs as
select
  pg_temp.create_org_as((select alice from ids), 'Alpha Agency', 'alpha-agency') as alpha,
  pg_temp.create_org_as((select bob from ids),   'Bravo Agency', 'bravo-agency') as bravo,
  pg_temp.create_org_as((select carl from ids),  'Charlie Agency', 'charlie-agency') as charlie;
grant select on orgs to authenticated;
select pg_temp.add_member((select alpha from orgs), (select rita from ids), 'agency.recruiter');
select internal.register_recruitment_intake((select intake from ids), 'pgTAP intake');

create function pg_temp.intake(p_sql text, variadic p_args text[] default '{}')
returns text language sql as $$
  select pg_temp.scalar_as((select intake from ids), 'aal1', format(p_sql, variadic p_args))
$$;
create function pg_temp.new_job(p_user uuid, p_org uuid, p_slug text, p_closes date default null)
returns uuid language sql as $$
  select pg_temp.rpc(p_user, 'aal1',
    $q$select public.recruitment_save_job(%L, null, %L, 'Opening ' || %L, 'rn',
       array['per_diem']::public.recruitment_employment_type[], 'Shifts.', null, null, 'Austin, TX', '{}',
       null, null, null, null, %L)$q$,
    p_org::text, p_slug, p_slug, p_closes::text)::uuid
$$;
create function pg_temp.set_status(p_user uuid, p_job uuid, p_status text)
returns text language sql as $$
  select pg_temp.rpc(p_user, 'aal1', 'select public.recruitment_set_job_status(%L, %L)', p_job::text, p_status)
$$;
create function pg_temp.set_page(p_user uuid, p_org uuid, p_published boolean)
returns text language sql as $$
  select pg_temp.rpc(p_user, 'aal2', 'select public.recruitment_set_page_published(%L, %L)', p_org::text, p_published::text)
$$;
create function pg_temp.served(p_slug text, p_job text) returns boolean language sql as $$
  select pg_temp.intake('select public.recruitment_intake_get_page(%L, %L)', p_slug, p_job) is not null
$$;
create function pg_temp.job_status(p_job uuid) returns text language sql as $$
  select status::text from public.recruitment_job_openings where id = p_job
$$;

-- ---------------------------------------------------------------------------
-- P1 publishing an opening before the application page
-- ---------------------------------------------------------------------------
select pg_temp.rpc((select alice from ids), 'aal1', 'select public.recruitment_ensure_setup(%L)', (select alpha from orgs)::text);
create temp table jobs as
select pg_temp.new_job((select rita from ids), (select alpha from orgs), 'icu-rn') as icu,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'night-rn') as night,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'old-rn', current_date - 1) as expired;
grant select on jobs to authenticated;

select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select icu from jobs)),
  'CHK07', null, 'a recruiter cannot publish an opening while the application page is unpublished');
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select alice from ids), (select icu from jobs)),
  'CHK07', null, 'an admin cannot either: the rule is not a permission');
select is(pg_temp.job_status((select icu from jobs)), 'draft', 'the refused opening stays a draft');
select is((select title from public.recruitment_job_openings where id = (select icu from jobs)), 'Opening icu-rn',
  'its details are kept');
select is((select count(*)::int from public.audit_events
           where action = 'recruitment.job_published' and organisation_id = (select alpha from orgs)), 0,
  'a refused publication is not audited as published');
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select expired from jobs)),
  'CHK05', null, 'a passed closing date is still reported first');
select is((select is_published from public.recruitment_pages where organisation_id = (select alpha from orgs)), false,
  'publishing an opening never publishes the page');

-- Setup, then publication succeeds.
select pg_temp.rpc((select alice from ids), 'aal2',
  $q$select public.recruitment_save_page(%L, 'alpha-agency', 'Join Alpha', null, null, null, null, false,
     'Alpha Agency applicant privacy notice: how we use your application data.')$q$, (select alpha from orgs)::text);
select lives_ok(
  format($$ select pg_temp.set_page(%L, %L, true) $$, (select alice from ids), (select alpha from orgs)),
  'the admin publishes the application page');
select lives_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select icu from jobs)),
  'the opening can then be published');
select lives_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select night from jobs)),
  'a second opening can be published');
select ok(pg_temp.served('alpha-agency', 'icu-rn'), 'the published opening is served to applicants');

-- An applicant starts an application (kept through unpublishing).
select pg_temp.query_as((select intake from ids), 'aal1', format(
  'select * from public.recruitment_intake_start(''alpha-agency'', ''icu-rn'', %L, ''Jo'', ''Ade'', %L)',
  'jo@example.test', encode(extensions.digest('jo', 'sha256'), 'hex')));
select is((select count(*)::int from public.recruitment_applications where organisation_id = (select alpha from orgs)), 1,
  'an application exists before unpublishing');

-- ---------------------------------------------------------------------------
-- P3/P4 unpublishing, closing and republishing
-- ---------------------------------------------------------------------------
select lives_ok(
  format($$ select pg_temp.set_status(%L, %L, 'closed') $$, (select rita from ids), (select night from jobs)),
  'an opening can be closed');
select lives_ok(
  format($$ select pg_temp.set_page(%L, %L, false) $$, (select alice from ids), (select alpha from orgs)),
  'the admin unpublishes the page');
select is(pg_temp.job_status((select icu from jobs)), 'published',
  'unpublishing keeps the opening published (applications paused, not lost)');
select is((select slug from public.recruitment_job_openings where id = (select icu from jobs)), 'icu-rn',
  'its address is kept');
select is((select count(*)::int from public.recruitment_applications where organisation_id = (select alpha from orgs)), 1,
  'existing applications are kept');
select ok(not pg_temp.served('alpha-agency', 'icu-rn'), 'a paused opening is not served');
select throws_ok(
  $$ select pg_temp.intake('select * from public.recruitment_intake_start(''alpha-agency'', ''icu-rn'', ''kim@example.test'', ''Kim'', ''Lee'', %L)',
    encode(extensions.digest('kim', 'sha256'), 'hex')) $$,
  'CH404', null, 'a paused opening accepts no new application');
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select night from jobs)),
  'CHK07', null, 'a closed opening cannot be reopened while the page is unpublished');
select lives_ok(
  format($$ select pg_temp.set_status(%L, %L, 'closed') $$, (select rita from ids), (select icu from jobs)),
  'closing still works while the page is unpublished');
select pg_temp.set_page((select alice from ids), (select alpha from orgs), true);
select lives_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select rita from ids), (select icu from jobs)),
  'after republishing, an eligible opening can be reopened');
select ok(pg_temp.served('alpha-agency', 'icu-rn'), 'republishing restores the opening''s availability');
select ok(not pg_temp.served('alpha-agency', 'night-rn'), 'a closed opening stays closed after republishing');
select is(pg_temp.job_status((select night from jobs)), 'closed', 'its status is unchanged');

-- ---------------------------------------------------------------------------
-- P2 application form required
-- ---------------------------------------------------------------------------
-- Charlie has a published page but (exceptionally) no form version.
insert into public.recruitment_pages (organisation_id, public_slug, is_published, privacy_notice, privacy_notice_version)
values ((select charlie from orgs), 'charlie-agency', true,
        'Charlie Agency applicant privacy notice: how we use your application data.', 1);
create temp table charlie_job as select pg_temp.new_job((select carl from ids), (select charlie from orgs), 'cna-days') as id;
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select carl from ids), (select id from charlie_job)),
  'CHK08', null, 'an opening cannot be published without an application form');

-- ---------------------------------------------------------------------------
-- P5 tenant isolation
-- ---------------------------------------------------------------------------
select pg_temp.rpc((select bob from ids), 'aal1', 'select public.recruitment_ensure_setup(%L)', (select bravo from orgs)::text);
create temp table bravo_job as select pg_temp.new_job((select bob from ids), (select bravo from orgs), 'icu-rn') as id;
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'published') $$, (select bob from ids), (select id from bravo_job)),
  'CHK07', null, 'Bravo''s own unpublished page blocks Bravo, even though Alpha''s is published');
select throws_ok(
  format($$ select pg_temp.set_status(%L, %L, 'closed') $$, (select bob from ids), (select icu from jobs)),
  'CH403', null, 'Bravo cannot change Alpha''s opening');
select ok(pg_temp.served('alpha-agency', 'icu-rn'), 'Bravo''s page state does not affect Alpha');

-- ---------------------------------------------------------------------------
-- P6 security properties
-- ---------------------------------------------------------------------------
select ok((select prosecdef from pg_proc where oid = 'public.recruitment_set_job_status(uuid, public.recruitment_job_status)'::regprocedure),
  'the function is SECURITY DEFINER');
select is(
  (select array_to_string(proconfig, ',') from pg_proc
   where oid = 'public.recruitment_set_job_status(uuid, public.recruitment_job_status)'::regprocedure),
  'search_path=""', 'with an empty search_path');
select ok(not has_function_privilege('anon', 'public.recruitment_set_job_status(uuid, public.recruitment_job_status)', 'execute'),
  'anonymous cannot execute it');

select * from finish();
rollback;
