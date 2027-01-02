-- =============================================================================
-- Confirmed unpublishing (P0-REC-UX2-R2)
-- C1  security properties and grants of recruitment_confirm_page_publication;
--     the legacy recruitment_set_page_published is kept, unchanged in grants
-- C2  AAL2 and the recruitment.publish capability are required
-- C3  tenant isolation: another agency's admin cannot change (or count) it
-- C4  an unpublish without a valid confirmed count is refused (CH400)
-- C5  the count is exactly the openings accepting applications (published and
--     inside the closing date); drafts, closed and expired openings excluded
-- C6  a stale count (too low or too high) is refused with CHK09 and changes
--     nothing: page, openings, addresses, applications and audit trail
-- C7  reconfirming with the updated count succeeds; openings, addresses and
--     applications are preserved and served again after republishing
-- C8  zero affected openings; an already-unpublished page is a no-op
-- C9  legacy compatibility: the two-argument function still works, without a
--     confirmation (documented legacy exception)
-- =============================================================================
begin;
\ir _helpers.psql

select plan(45);

create temp table ids as
select
  pg_temp.create_user('alice@example.test')  as alice,   -- Alpha admin (owner)
  pg_temp.create_user('rita@example.test')   as rita,    -- Alpha recruiter
  pg_temp.create_user('bob@example.test')    as bob,     -- Bravo admin (owner)
  pg_temp.create_user('intake@example.test') as intake;  -- intake principal
grant select on ids to authenticated;

create temp table orgs as
select
  pg_temp.create_org_as((select alice from ids), 'Alpha Agency', 'alpha-agency') as alpha,
  pg_temp.create_org_as((select bob from ids),   'Bravo Agency', 'bravo-agency') as bravo;
grant select on orgs to authenticated;
select pg_temp.add_member((select alpha from orgs), (select rita from ids), 'agency.recruiter');
select internal.register_recruitment_intake((select intake from ids), 'pgTAP intake');

create function pg_temp.new_job(p_user uuid, p_org uuid, p_slug text, p_closes date default null)
returns uuid language sql as $$
  select pg_temp.rpc(p_user, 'aal1',
    $q$select public.recruitment_save_job(%L, null, %L, 'Opening ' || %L, 'rn',
       array['per_diem']::public.recruitment_employment_type[], 'Shifts.', null, null, 'Austin, TX', '{}',
       null, null, null, null, %L)$q$,
    p_org::text, p_slug, p_slug, p_closes::text)::uuid
$$;
create function pg_temp.edit_closes(p_user uuid, p_org uuid, p_job uuid, p_slug text, p_closes date)
returns text language sql as $$
  select pg_temp.rpc(p_user, 'aal1',
    $q$select public.recruitment_save_job(%L, %L, %L, 'Opening ' || %L, 'rn',
       array['per_diem']::public.recruitment_employment_type[], 'Shifts.', null, null, 'Austin, TX', '{}',
       null, null, null, null, %L)$q$,
    p_org::text, p_job::text, p_slug, p_slug, p_closes::text)
$$;
create function pg_temp.set_status(p_user uuid, p_job uuid, p_status text)
returns text language sql as $$
  select pg_temp.rpc(p_user, 'aal1', 'select public.recruitment_set_job_status(%L, %L)', p_job::text, p_status)
$$;
create function pg_temp.confirm(p_user uuid, p_aal text, p_org uuid, p_published boolean, p_expected integer)
returns text language sql as $$
  select pg_temp.rpc(p_user, p_aal, 'select public.recruitment_confirm_page_publication(%L, %L, %L)',
    p_org::text, p_published::text, p_expected::text)
$$;
create function pg_temp.page_published(p_org uuid) returns boolean language sql as $$
  select is_published from public.recruitment_pages where organisation_id = p_org
$$;
create function pg_temp.unpublished_events(p_org uuid) returns int language sql as $$
  select count(*)::int from public.audit_events
  where action = 'recruitment.page_unpublished' and organisation_id = p_org
$$;
create function pg_temp.served(p_slug text, p_job text) returns boolean language sql as $$
  select pg_temp.scalar_as((select intake from ids), 'aal1',
    format('select public.recruitment_intake_get_page(%L, %L)', p_slug, p_job)) is not null
$$;
-- A fingerprint of every opening (status, address, dates) and application.
create function pg_temp.snapshot(p_org uuid) returns text language sql as $$
  select coalesce(string_agg(format('%s:%s:%s:%s', slug, status, closes_on, published_at), ',' order by slug), '')
         || '|' || (select count(*) from public.recruitment_applications a where a.organisation_id = p_org)
  from public.recruitment_job_openings where organisation_id = p_org
$$;

-- ---------------------------------------------------------------------------
-- C1 security properties and grants
-- ---------------------------------------------------------------------------
select ok((select prosecdef from pg_proc
           where oid = 'public.recruitment_confirm_page_publication(uuid, boolean, integer)'::regprocedure),
  'the confirmed RPC is SECURITY DEFINER');
select is(
  (select array_to_string(proconfig, ',') from pg_proc
   where oid = 'public.recruitment_confirm_page_publication(uuid, boolean, integer)'::regprocedure),
  'search_path=""', 'with an empty search_path');
select ok(has_function_privilege('authenticated', 'public.recruitment_confirm_page_publication(uuid, boolean, integer)', 'execute'),
  'authenticated users can execute it (capabilities are checked inside)');
select ok(not has_function_privilege('anon', 'public.recruitment_confirm_page_publication(uuid, boolean, integer)', 'execute'),
  'anonymous cannot execute it');
select ok(not exists (
    select 1 from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'public.recruitment_confirm_page_publication(uuid, boolean, integer)'::regprocedure
      and a.grantee = 0),
  'PUBLIC holds no privilege on it');
select ok(not has_function_privilege('service_role', 'public.recruitment_confirm_page_publication(uuid, boolean, integer)', 'execute'),
  'service_role cannot execute it');
select ok(has_function_privilege('authenticated', 'public.recruitment_set_page_published(uuid, boolean)', 'execute')
          and not has_function_privilege('anon', 'public.recruitment_set_page_published(uuid, boolean)', 'execute'),
  'the legacy function keeps its grants (authenticated only)');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'recruitment_confirm_page_publication'), 1,
  'a single overload, so PostgREST resolves it unambiguously');

-- ---------------------------------------------------------------------------
-- Fixture: Alpha's page published with openings in every state.
-- ---------------------------------------------------------------------------
select pg_temp.rpc((select alice from ids), 'aal1', 'select public.recruitment_ensure_setup(%L)', (select alpha from orgs)::text);
select pg_temp.rpc((select alice from ids), 'aal2',
  $q$select public.recruitment_save_page(%L, 'alpha-agency', 'Join Alpha', null, null, null, null, false,
     'Alpha Agency applicant privacy notice: how we use your application data.')$q$, (select alpha from orgs)::text);
select lives_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, true, 0) $$, (select alice from ids), (select alpha from orgs)),
  'the admin publishes the page through the confirmed RPC');

create temp table jobs as
select pg_temp.new_job((select rita from ids), (select alpha from orgs), 'icu-rn')    as icu,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'night-rn')  as night,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'er-rn')     as er,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'draft-rn')  as draft,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'closed-rn') as closed,
       pg_temp.new_job((select rita from ids), (select alpha from orgs), 'later-rn')  as later;
grant select on jobs to authenticated;
select pg_temp.set_status((select rita from ids), (select icu from jobs), 'published');
select pg_temp.set_status((select rita from ids), (select night from jobs), 'published');
select pg_temp.set_status((select rita from ids), (select er from jobs), 'published');
select pg_temp.set_status((select rita from ids), (select closed from jobs), 'published');
select pg_temp.set_status((select rita from ids), (select closed from jobs), 'closed');
-- er-rn stays published but its closing date is moved into the past: not accepting.
select pg_temp.edit_closes((select rita from ids), (select alpha from orgs), (select er from jobs), 'er-rn', current_date - 3);

-- An applicant starts an application (must survive everything below).
select pg_temp.query_as((select intake from ids), 'aal1', format(
  'select * from public.recruitment_intake_start(''alpha-agency'', ''icu-rn'', %L, ''Jo'', ''Ade'', %L)',
  'jo@example.test', encode(extensions.digest('jo', 'sha256'), 'hex')));
select is((select count(*)::int from public.recruitment_applications where organisation_id = (select alpha from orgs)), 1,
  'fixture: one application exists');

create temp table before_state as select pg_temp.snapshot((select alpha from orgs)) as snap;

-- ---------------------------------------------------------------------------
-- C2 AAL2 and capability
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal1', %L, false, 2) $$, (select alice from ids), (select alpha from orgs)),
  'CH402', null, 'an admin without AAL2 cannot unpublish (multi-factor authentication required)');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 2) $$, (select rita from ids), (select alpha from orgs)),
  'CH403', null, 'a recruiter (no recruitment.publish) cannot unpublish, even at AAL2');

-- ---------------------------------------------------------------------------
-- C3 tenant isolation
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 2) $$, (select bob from ids), (select alpha from orgs)),
  'CH403', null, 'another agency''s admin cannot unpublish Alpha''s page');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 0) $$, (select bob from ids), (select alpha from orgs)),
  'CH403', null, 'nor learn anything by guessing counts: refused before counting');
select ok(pg_temp.page_published((select alpha from orgs)), 'Alpha''s page is still published after refused calls');

-- ---------------------------------------------------------------------------
-- C4 invalid confirmations
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, null) $$, (select alice from ids), (select alpha from orgs)),
  'CH400', null, 'unpublishing without a confirmed count is refused');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, -1) $$, (select alice from ids), (select alpha from orgs)),
  'CH400', null, 'a negative count is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_confirm_page_publication(%%L, null, 0)', %L) $$,
         (select alice from ids), (select alpha from orgs)),
  'CH400', null, 'a null publication flag is refused');

-- ---------------------------------------------------------------------------
-- C5/C6 stale counts change nothing
-- ---------------------------------------------------------------------------
-- Accepting now: icu-rn and night-rn (er-rn expired, draft, closed, later: not).
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 1) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'a count that is too low is stale');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 3) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'a count that is too high (e.g. counting an expired opening) is stale');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 0) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'zero is stale while openings are accepting');
select ok(pg_temp.page_published((select alpha from orgs)), 'a stale confirmation leaves the page published');
select is(pg_temp.snapshot((select alpha from orgs)), (select snap from before_state),
  'and every opening, address and application unchanged');
select is(pg_temp.unpublished_events((select alpha from orgs)), 0, 'and records no unpublish audit event');
select ok(pg_temp.served('alpha-agency', 'icu-rn'), 'applicants can still open the accepting opening');

-- An opening is published after the administrator saw "2" (e.g. between the
-- server pre-count and the RPC): the old confirmation is now stale.
select pg_temp.set_status((select rita from ids), (select later from jobs), 'published');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 2) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'a publication after the count makes the confirmation stale');
select ok(pg_temp.page_published((select alpha from orgs)), 'still published');

-- Reopening a closed opening also changes the count.
select pg_temp.set_status((select rita from ids), (select closed from jobs), 'published');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 3) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'a reopening after the count makes the confirmation stale');

-- Closing and archiving lower it.
select pg_temp.set_status((select rita from ids), (select closed from jobs), 'closed');
select pg_temp.set_status((select rita from ids), (select later from jobs), 'archived');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 4) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'closing or archiving after the count makes the confirmation stale');

-- Extending a published opening's closing date brings it back.
select pg_temp.edit_closes((select rita from ids), (select alpha from orgs), (select er from jobs), 'er-rn', current_date + 30);
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 2) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'a closing-date change after the count makes the confirmation stale');

-- ---------------------------------------------------------------------------
-- C7 reconfirmation with the updated count
-- ---------------------------------------------------------------------------
create temp table mid_state as select pg_temp.snapshot((select alpha from orgs)) as snap;
select lives_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 3) $$, (select alice from ids), (select alpha from orgs)),
  'reconfirming with the updated count (3) unpublishes the page');
select ok(not pg_temp.page_published((select alpha from orgs)), 'the page is unpublished');
select is(pg_temp.unpublished_events((select alpha from orgs)), 1, 'one unpublish audit event');
select is(pg_temp.snapshot((select alpha from orgs)), (select snap from mid_state),
  'openings keep their status, addresses and dates; the application is kept');
select ok(not pg_temp.served('alpha-agency', 'icu-rn'), 'the opening is paused for applicants');

-- ---------------------------------------------------------------------------
-- C8 no-op and zero
-- ---------------------------------------------------------------------------
select lives_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 7) $$, (select alice from ids), (select alpha from orgs)),
  'unpublishing an already unpublished page is a no-op');
select is(pg_temp.unpublished_events((select alpha from orgs)), 1, 'and records nothing');
select lives_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, true, 0) $$, (select alice from ids), (select alpha from orgs)),
  'republishing (the count is not used for publishing)');
select ok(pg_temp.served('alpha-agency', 'icu-rn'), 'the same opening link is served again');
select is((select count(*)::int from public.recruitment_applications where organisation_id = (select alpha from orgs)), 1,
  'the application survived unpublish and republish');

-- Close every accepting opening: zero affected.
select pg_temp.set_status((select rita from ids), (select icu from jobs), 'closed');
select pg_temp.set_status((select rita from ids), (select night from jobs), 'closed');
select pg_temp.set_status((select rita from ids), (select er from jobs), 'closed');
select throws_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 1) $$, (select alice from ids), (select alpha from orgs)),
  'CHK09', null, 'with no accepting openings, a non-zero count is stale');
select lives_ok(
  format($$ select pg_temp.confirm(%L, 'aal2', %L, false, 0) $$, (select alice from ids), (select alpha from orgs)),
  'with no accepting openings, zero confirms the unpublish');

-- ---------------------------------------------------------------------------
-- C9 legacy compatibility (documented exception: no confirmation)
-- ---------------------------------------------------------------------------
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_page_published(%%L, true)', %L) $$,
         (select alice from ids), (select alpha from orgs)),
  'the legacy function still publishes');
select pg_temp.set_status((select rita from ids), (select icu from jobs), 'published');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_page_published(%%L, false)', %L) $$,
         (select alice from ids), (select alpha from orgs)),
  'the legacy function still unpublishes, without a confirmed count');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_set_page_published(%%L, true)', %L) $$,
         (select alice from ids), (select alpha from orgs)),
  'CH402', null, 'the legacy function still requires AAL2');

select * from finish();
rollback;
