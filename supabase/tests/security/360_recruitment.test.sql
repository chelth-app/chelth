-- =============================================================================
-- Recruitment, agency-branded application forms and applicant management
-- (P0-E9-4A.3)
-- R1  intake principal: the ONLY identity that reaches the public intake RPCs
-- R2  anonymous and ordinary identities: no table or RPC access
-- R3  page publishing: privileged (AAL2), admin-only, privacy notice required
-- R4  forms are versioned and validated; jobs are scoped to their agency
-- R5  applicant lifecycle: verify → save → submit (idempotent, consent-checked)
-- R6  staff visibility: drafts never visible; other agencies / roles see nothing
-- R7  no direct writes; pipeline transitions explicit, hired only via hire
-- R8  interviews: validated timezone, applicant emails queued with dedupe
-- R9  documents: scanning gate, AAL2, audited, cross-agency refused
-- R10 hire: AAL2, locked, idempotent, existing invitation service, worker
--     linked on acceptance in `onboarding`; duplicate protection (CHK10)
-- R11 retention: legal hold, anonymisation, no PII in audit metadata
-- =============================================================================
begin;
\ir _helpers.psql

select plan(117);

create temp table ids as
select
  pg_temp.create_user('alice@example.test')   as alice,   -- Alpha admin (owner)
  pg_temp.create_user('rita@example.test')    as rita,    -- Alpha recruiter
  pg_temp.create_user('olly@example.test')    as olly,    -- Alpha operations manager
  pg_temp.create_user('sam@example.test')     as sam,     -- Alpha scheduler
  pg_temp.create_user('will@example.test')    as will,    -- Alpha healthcare worker
  pg_temp.create_user('bob@example.test')     as bob,     -- Bravo admin (owner)
  pg_temp.create_user('fiona@example.test')   as fiona,   -- facility admin
  pg_temp.create_user('intake@example.test')  as intake,  -- intake principal
  pg_temp.create_user('scan@example.test')    as scanner, -- scanner principal
  pg_temp.create_user('mallory@example.test') as mallory; -- ordinary user
grant select on ids to authenticated;

create temp table orgs as
select
  pg_temp.create_org_as((select alice from ids), 'Alpha Agency', 'alpha-agency') as alpha,
  pg_temp.create_org_as((select bob from ids),   'Bravo Agency', 'bravo-agency') as bravo,
  pg_temp.create_facility_org('Gamma Hospital', 'gamma-hospital') as gamma;
grant select on orgs to authenticated;
select pg_temp.add_member((select alpha from orgs), (select rita from ids), 'agency.recruiter');
-- P0-E9-4A.3-R1: final hiring is delegated to this recruiter explicitly.
insert into public.membership_roles (organisation_id, organisation_type, membership_id, role_key)
values ((select alpha from orgs), 'agency', pg_temp.membership_of((select alpha from orgs), (select rita from ids)),
  'agency.hiring_authority');
select pg_temp.add_member((select alpha from orgs), (select olly from ids), 'agency.operations_manager');
select pg_temp.add_member((select alpha from orgs), (select sam from ids),  'agency.scheduler');
select pg_temp.add_member((select alpha from orgs), (select will from ids), 'agency.healthcare_worker');
select pg_temp.add_member((select gamma from orgs), (select fiona from ids), 'facility.admin');

-- Helpers -------------------------------------------------------------------
create function pg_temp.intake(p_sql text, variadic p_args text[] default '{}')
returns text language sql as $$
  select pg_temp.scalar_as((select intake from ids), 'aal1', format(p_sql, variadic p_args))
$$;
create function pg_temp.client_key(p_seed text) returns text language sql as $$
  select encode(extensions.digest(p_seed, 'sha256'), 'hex')
$$;
create temp table sessions (label text primary key, token text, code text);
grant select on sessions to authenticated;

-- Start, verify and fill a complete application (no submit).
create function pg_temp.draft(p_label text, p_slug text, p_job text, p_email text)
returns text language plpgsql as $$
declare
  r jsonb;
begin
  r := pg_temp.query_as((select intake from ids), 'aal1', format(
    'select * from public.recruitment_intake_start(%L, %L, %L, ''Pat'', ''Applicant'', %L)',
    p_slug, p_job, p_email, pg_temp.client_key(p_label))) -> 0;
  insert into sessions values (p_label, r ->> 'session_token', r ->> 'verification_code');
  perform pg_temp.intake('select public.recruitment_intake_verify(%L, %L)', r ->> 'session_token', r ->> 'verification_code');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'personal', %L::jsonb)$q$, r ->> 'session_token',
    '{"first_name":"Pat","last_name":"Applicant","phone":"+1 555 0100","city":"Austin","country":"US"}');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'professional', %L::jsonb)$q$, r ->> 'session_token',
    '{"discipline_key":"rn","years_experience":4}');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'availability', %L::jsonb)$q$, r ->> 'session_token',
    format('{"employment_types":["per_diem"],"earliest_start_date":"%s"}', current_date + 14));
  return r ->> 'session_token';
end;
$$;
create function pg_temp.submit(p_label text, p_key uuid default gen_random_uuid())
returns jsonb language sql as $$
  select pg_temp.query_as((select intake from ids), 'aal1', format(
    'select * from public.recruitment_intake_submit(%L, %L, %s, 1, true)',
    (select token from sessions where label = p_label), p_key,
    (select privacy_notice_version from public.recruitment_pages where organisation_id = (select alpha from orgs)))) -> 0
$$;
create function pg_temp.app_of(p_email text) returns uuid language sql as $$
  select id from public.recruitment_applications where email = p_email order by created_at desc limit 1
$$;
create function pg_temp.sees_apps(p_user uuid, p_aal text default 'aal1') returns integer language sql as $$
  select pg_temp.scalar_as(p_user, p_aal, 'select count(*) from public.recruitment_applications')::int
$$;

-- ---------------------------------------------------------------------------
-- R1 intake principal
-- ---------------------------------------------------------------------------
select internal.register_recruitment_intake((select intake from ids), 'pgTAP intake');
select is((select status::text from public.profiles where id = (select intake from ids)), 'suspended',
  'registering the intake principal suspends its application profile');
select is(pg_temp.scalar_as((select intake from ids), 'aal1', 'select authz.is_recruitment_intake()'), 'true',
  'the intake principal is recognised');
select is(pg_temp.scalar_as((select mallory from ids), 'aal1', 'select authz.is_recruitment_intake()'), 'false',
  'an ordinary identity is not the intake principal');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', 'select public.recruitment_intake_get_page(''alpha-agency'', null)') $$, (select mallory from ids)),
  'CH403', null, 'an ordinary identity cannot use the public intake');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', 'select public.recruitment_intake_get_page(''alpha-agency'', null)') $$, (select alice from ids)),
  'CH403', null, 'a staff identity cannot use the public intake');

-- ---------------------------------------------------------------------------
-- R2 anonymous access
-- ---------------------------------------------------------------------------
select throws_ok(
  $$ select pg_temp.scalar_as(null, 'aal1', 'select public.recruitment_intake_get_page(''alpha-agency'', null)') $$,
  '42501', null, 'anonymous cannot execute the intake RPCs');
select throws_ok(
  $$ select pg_temp.scalar_as(null, 'aal1', 'select count(*) from public.recruitment_applications') $$,
  '42501', null, 'anonymous cannot read applications');
select throws_ok(
  $$ select pg_temp.scalar_as(null, 'aal1', 'select count(*) from public.recruitment_pages') $$,
  '42501', null, 'anonymous cannot read recruitment pages');
select is(
  (select count(*)::int from information_schema.role_table_grants
   where table_schema = 'public' and table_name like 'recruitment%' and grantee in ('anon', 'authenticated')
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
  0, 'no API role holds write privileges on any recruitment table');
select is((select public from storage.buckets where id = 'recruitment-documents'), false,
  'the recruitment document bucket is private');

-- ---------------------------------------------------------------------------
-- R3 setup and publishing
-- ---------------------------------------------------------------------------
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_ensure_setup(%%L)', %L) $$, (select alice from ids), (select alpha from orgs)),
  'an agency admin can set up recruitment');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_ensure_setup(%%L)', %L) $$, (select bob from ids), (select bravo from orgs)),
  'Bravo can set up its own recruitment');
select is((select is_published from public.recruitment_pages where organisation_id = (select alpha from orgs)), false,
  'setup never publishes');
select is((select public_slug from public.recruitment_pages where organisation_id = (select alpha from orgs)), 'alpha-agency',
  'the public address defaults to the agency slug');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null)'), null,
  'an unpublished page is not served');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_ensure_setup(%%L)', %L) $$, (select bob from ids), (select alpha from orgs)),
  'CH403', null, 'Bravo cannot set up recruitment in Alpha');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_ensure_setup(%%L)', %L) $$, (select fiona from ids), (select gamma from orgs)),
  'CH403', null, 'a facility has no recruitment');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_page_published(%%L, true)', %L) $$, (select alice from ids), (select alpha from orgs)),
  'CHK04', null, 'publishing requires a privacy notice');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_save_page(%%L, 'alpha-agency', 'Join us', null, null, null, null, false, 'Notice')$q$, %L) $$,
    (select alice from ids), (select alpha from orgs)),
  'CH402', null, 'page settings require step-up');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', $q$select public.recruitment_save_page(%%L, 'alpha-agency', 'Join us', null, null, null, null, false, 'Notice')$q$, %L) $$,
    (select rita from ids), (select alpha from orgs)),
  'CH403', null, 'a recruiter cannot change or publish the public page');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', $q$select public.recruitment_save_page(%%L, 'alpha-agency', 'Join', null, '#00ff00', null, null, false, 'Alpha Agency applicant privacy notice: how we use your application data.')$q$, %L) $$,
    (select alice from ids), (select alpha from orgs)),
  '23514', null, 'an accent colour without enough contrast is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', $q$select public.recruitment_save_page(%%L, 'bravo-agency', 'Join', null, null, null, null, false, 'Alpha Agency applicant privacy notice: how we use your application data.')$q$, %L) $$,
    (select alice from ids), (select alpha from orgs)),
  'CHK03', null, 'another agency''s public address cannot be taken');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', $q$select public.recruitment_save_page(%%L, 'alpha-agency', 'Join Alpha', 'We staff hospitals.', '#0f4c5c', 'jobs@alpha.test', null, true, 'Alpha Agency applicant privacy notice: how we use your application data.')$q$, %L) $$,
    (select alice from ids), (select alpha from orgs)),
  'an admin can configure the page at AAL2');
select is((select privacy_notice_version from public.recruitment_pages where organisation_id = (select alpha from orgs)), 1,
  'changing the privacy notice bumps its version');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_page_published(%%L, true)', %L) $$, (select alice from ids), (select alpha from orgs)),
  'an admin can publish at AAL2');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null) ->> ''agency_name'''), 'Alpha Agency',
  'the published page is served');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''bravo-agency'', null)'), null,
  'Bravo''s unpublished page is not served');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', $q$select public.recruitment_save_page(%%L, 'alpha-jobs', 'Join', null, null, null, null, false, 'Alpha Agency applicant privacy notice: how we use your application data.')$q$, %L) $$,
    (select alice from ids), (select alpha from orgs)),
  'CH409', null, 'the address cannot change while published');

-- ---------------------------------------------------------------------------
-- R4 forms and jobs
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_save_form(%%L, %%L::jsonb)', %L, '{"schema":1}') $$,
    (select rita from ids), (select alpha from orgs)),
  'CH400', null, 'an invalid form definition is refused');
select is(
  pg_temp.rpc((select rita from ids), 'aal1', 'select public.recruitment_save_form(%L, %L::jsonb)', (select alpha from orgs)::text,
    (internal.recruitment_default_form_definition()
       || jsonb_build_object('sections', internal.recruitment_default_form_definition() -> 'sections' || '{"resume":"optional"}')
       || '{"questions":[{"key":"q_shift1","type":"yes_no","label":"Can you work nights?","required":true}]}')::text),
  '2', 'saving a form creates a new version');
select is((select count(*)::int from public.recruitment_form_versions where organisation_id = (select alpha from orgs)), 2,
  'earlier form versions are kept');
select throws_ok(
  $$ update public.recruitment_form_versions set definition = '{}' where version = 1 $$,
  'CH409', null, 'form versions are immutable');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_save_form(%%L, %%L::jsonb)', %L, %L) $$,
    (select bob from ids), (select alpha from orgs), internal.recruitment_default_form_definition()::text),
  'CH403', null, 'Bravo cannot change Alpha''s form');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_save_form(%%L, %%L::jsonb)', %L, %L) $$,
    (select sam from ids), (select alpha from orgs), internal.recruitment_default_form_definition()::text),
  'CH403', null, 'a scheduler cannot change the form');

create temp table jobs as
select pg_temp.rpc((select rita from ids), 'aal1',
  $q$select public.recruitment_save_job(%L, null, 'icu-rn', 'ICU Registered Nurse', 'rn', array['per_diem']::public.recruitment_employment_type[],
     'Night and day ICU shifts.', null, null, 'Austin, TX', '{}', null, null, null, null, null)$q$,
  (select alpha from orgs)::text)::uuid as icu;
grant select on jobs to authenticated;
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', ''icu-rn'')'), null,
  'a draft opening is not served');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_set_job_status(%%L, 'published')$q$, %L) $$, (select rita from ids), (select icu from jobs)),
  'a recruiter can publish an opening');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', ''icu-rn'') -> ''job'' ->> ''title'''), 'ICU Registered Nurse',
  'a published opening is served under its agency');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''bravo-agency'', ''icu-rn'')'), null,
  'an opening is never served under another agency''s address');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_set_job_status(%%L, 'closed')$q$, %L) $$, (select bob from ids), (select icu from jobs)),
  'CH403', null, 'Bravo cannot change Alpha''s opening');
select is(pg_temp.scalar_as((select bob from ids), 'aal1', 'select count(*) from public.recruitment_job_openings'), '0',
  'Bravo cannot read Alpha''s openings');

-- ---------------------------------------------------------------------------
-- R5 applicant lifecycle
-- ---------------------------------------------------------------------------
select pg_temp.draft('pat', 'alpha-agency', 'icu-rn', 'pat@example.test');
select is(pg_temp.sees_apps((select alice from ids)), 0, 'a draft is never visible to staff');
select throws_ok(
  format($$ select pg_temp.intake('select public.recruitment_intake_get_application(%%L)', %L) $$, 'not-a-token'),
  'CH403', null, 'an unknown session token is refused');
select is(pg_temp.intake('select public.recruitment_intake_verify(%L, ''000000'')', (select token from sessions where label = 'pat')),
  'true', 'verifying an already verified session is a no-op');
select throws_ok(
  format($$ select pg_temp.intake($q$select public.recruitment_intake_save(%%L, 'personal', '{"first_name":"Pat","ssn":"123"}')$q$, %L) $$,
    (select token from sessions where label = 'pat')),
  'CH400', null, 'unknown fields (e.g. sensitive identifiers) are refused');
select throws_ok(
  format($$ select pg_temp.intake('select * from public.recruitment_intake_submit(%%L, gen_random_uuid(), 99, 1, true)', %L) $$,
    (select token from sessions where label = 'pat')),
  'CHK01', null, 'a stale privacy notice version is refused');
select throws_ok(
  format($$ select pg_temp.submit(%L) $$, 'pat'),
  'CHK02', null, 'a required screening question must be answered');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_shift1":true}}')$q$,
  (select token from sessions where label = 'pat'));

-- A document, through the scanning pipeline.
create temp table doc as
select (pg_temp.query_as((select intake from ids), 'aal1', format(
  $q$select * from public.recruitment_intake_begin_document(%L, 'resume', 'application/pdf', 2048, 'resume.pdf')$q$,
  (select token from sessions where label = 'pat'))) -> 0) as d;
grant select on doc to authenticated;
insert into storage.objects (bucket_id, name, owner_id)
values ('recruitment-documents', (select d ->> 'object_path' from doc), (select intake from ids));
select is(pg_temp.intake('select public.recruitment_intake_complete_document(%L, %L, %L, true)',
    (select token from sessions where label = 'pat'), (select d ->> 'document_id' from doc), repeat('b', 64)),
  'scanning', 'an uploaded file is scanned before anyone can open it');

create temp table sub as select pg_temp.submit('pat', '7b7e2f7a-1111-4a4a-8a8a-000000000001') as s;
select ok((select s ->> 'reference' from sub) ~ '^APP-[0-9A-Z]{8}$', 'submission returns a reference');
select is((pg_temp.submit('pat', '7b7e2f7a-1111-4a4a-8a8a-000000000001') ->> 'already_submitted'), 'true',
  'a repeated submission is idempotent');
select is((select count(*)::int from public.recruitment_applications where email = 'pat@example.test'), 1,
  'a repeated submission creates nothing');
select throws_ok(
  format($$ select pg_temp.intake($q$select public.recruitment_intake_save(%%L, 'personal', '{"first_name":"X","last_name":"Y"}')$q$, %L) $$,
    (select token from sessions where label = 'pat')),
  'CH409', null, 'a submitted application can no longer be edited');

-- ---------------------------------------------------------------------------
-- R6 visibility
-- ---------------------------------------------------------------------------
select is(pg_temp.sees_apps((select alice from ids)), 1, 'the agency admin sees the submitted application');
select is(pg_temp.sees_apps((select rita from ids)), 1, 'the recruiter sees it');
select is(pg_temp.sees_apps((select bob from ids)), 0, 'Bravo sees nothing of Alpha''s applicants');
select is(pg_temp.sees_apps((select sam from ids)), 0, 'a scheduler sees no applicants');
select is(pg_temp.sees_apps((select will from ids)), 0, 'a healthcare worker sees no applicants');
select is(pg_temp.sees_apps((select fiona from ids)), 0, 'a facility sees no applicants');
select is(pg_temp.sees_apps((select intake from ids)), 0, 'the intake principal cannot read applications');

select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_add_note(%%L, ''Strong ICU background'')', %L) $$,
    (select rita from ids), pg_temp.app_of('pat@example.test')),
  'a recruiter can add a private note');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_add_note(%%L, ''x'')', %L) $$,
    (select bob from ids), pg_temp.app_of('pat@example.test')),
  'CH403', null, 'Bravo cannot write notes on Alpha''s applicant');
select is(pg_temp.scalar_as((select bob from ids), 'aal1', 'select count(*) from public.recruitment_notes'), '0',
  'Bravo cannot read Alpha''s notes');

-- Notifications: recruiter fan-out + applicant acknowledgement; no address stored.
select ok((select count(*) from internal.notification_outbox
  where event = 'recruitment_application_submitted' and organisation_id = (select alpha from orgs)) >= 2,
  'recruiters are notified of a new application');
select is((select count(*)::int from internal.notification_outbox
  where event = 'recruitment_application_received' and recipient_application_id = pg_temp.app_of('pat@example.test')), 1,
  'the applicant receives exactly one acknowledgement');
select is((select count(*)::int from internal.notification_outbox
  where event::text like 'recruitment%' and organisation_id = (select bravo from orgs)), 0,
  'Bravo receives no Alpha recruitment notifications');

-- ---------------------------------------------------------------------------
-- R7 no direct writes; explicit transitions
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.exec_as(%L, 'aal2', $q$update public.recruitment_applications set status = 'hired'$q$) $$, (select alice from ids)),
  '42501', null, 'staff cannot update applications directly');
select throws_ok(
  format($$ select pg_temp.exec_as(%L, 'aal2', $q$insert into public.recruitment_notes (organisation_id, application_id, author_profile_id, body) values (%L, %L, %L, 'x')$q$) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.app_of('pat@example.test'), (select alice from ids)),
  '42501', null, 'staff cannot insert notes directly');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_transition_application(%%L, 'hired')$q$, %L) $$,
    (select rita from ids), pg_temp.app_of('pat@example.test')),
  'CH409', null, 'hired is reachable only through the hire operation');
select throws_ok(
  format($$ update public.recruitment_applications set status = 'hired' where id = %L $$, pg_temp.app_of('pat@example.test')),
  null, null, 'even the owner role cannot jump to hired without the hire path');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_transition_application(%%L, 'shortlisted')$q$, %L) $$,
    (select rita from ids), pg_temp.app_of('pat@example.test')),
  'a recruiter can shortlist');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_transition_application(%%L, 'rejected')$q$, %L) $$,
    (select bob from ids), pg_temp.app_of('pat@example.test')),
  'CH403', null, 'Bravo cannot move Alpha''s applicant');
select is((select count(*)::int from public.recruitment_application_events
  where application_id = pg_temp.app_of('pat@example.test') and event = 'status_changed'), 1,
  'every transition is recorded in the application history');

-- ---------------------------------------------------------------------------
-- R8 interviews
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_schedule_interview(%%L, now() + interval '2 days', 30, 'Mars/Olympus', 'video', null, null, 'https://meet.example/x', null, true)$q$, %L) $$,
    (select rita from ids), pg_temp.app_of('pat@example.test')),
  'CH400', null, 'an unknown timezone is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_schedule_interview(%%L, now() + interval '2 days', 30, 'America/Chicago', 'video', %%L, null, 'https://meet.example/x', null, true)$q$, %L, %L) $$,
    (select rita from ids), pg_temp.app_of('pat@example.test'), (select bob from ids)),
  'CH400', null, 'the interviewer must belong to the agency');
create temp table iv as
select pg_temp.rpc((select rita from ids), 'aal1',
  $q$select public.recruitment_schedule_interview(%L, now() + interval '2 days', 30, 'America/Chicago', 'video', %L, null, 'https://meet.example/x', 'Panel', true)$q$,
  pg_temp.app_of('pat@example.test')::text, (select rita from ids)::text)::uuid as id;
grant select on iv to authenticated;
select is((select status::text from public.recruitment_applications where id = pg_temp.app_of('pat@example.test')), 'interview',
  'scheduling moves a shortlisted applicant to interview');
select is((select count(*)::int from internal.notification_outbox
  where event = 'recruitment_interview_scheduled' and recipient_application_id = pg_temp.app_of('pat@example.test')), 1,
  'the applicant is emailed the interview');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_update_interview(%%L, 'reschedule', now() + interval '3 days')$q$, %L) $$,
    (select rita from ids), (select id from iv)),
  'an interview can be rescheduled');
select is((select count(*)::int from internal.notification_outbox
  where event = 'recruitment_interview_rescheduled' and subject_id = (select id from iv)), 1,
  'a reschedule is emailed once per schedule version');
select is((internal.recruitment_notification_template(
    (select id from internal.notification_outbox where event = 'recruitment_interview_rescheduled' and subject_id = (select id from iv))) ->> 'audience'),
  'applicant', 'applicant emails resolve to the applicant template');
select ok((internal.recruitment_notification_template(
    (select id from internal.notification_outbox where event = 'recruitment_interview_rescheduled' and subject_id = (select id from iv))))::text
    !~ 'Panel', 'interview internal notes never reach the applicant email');

-- ---------------------------------------------------------------------------
-- R9 documents
-- ---------------------------------------------------------------------------
select is(pg_temp.count_as((select rita from ids), 'aal2', format(
  'select * from public.recruitment_authorize_document_access(%L)', (select d ->> 'document_id' from doc))), 0,
  'a file still being scanned cannot be opened');
select is(pg_temp.scalar_as((select rita from ids), 'aal2', format(
  'select count(*) from storage.objects where bucket_id = ''recruitment-documents'' and name = %L', (select d ->> 'object_path' from doc))), '0',
  'Storage refuses a file still being scanned');
select internal.register_document_scanner((select scanner from ids), 'pgTAP scanner');
-- Pick this test's file: the local queue may hold other environments' rows.
create temp table claim as
select c from jsonb_array_elements(pg_temp.query_as((select scanner from ids), 'aal1',
  'select * from public.claim_recruitment_document_scans(50, 300)')) c
where c ->> 'document_id' = (select d ->> 'document_id' from doc);
select is(pg_temp.scalar_as((select scanner from ids), 'aal1', format(
  $q$select public.complete_recruitment_document_scan(%L, %L, 'clean', %L, 'test_engine', null)$q$,
  (select c ->> 'document_id' from claim), (select c ->> 'claim_token' from claim), repeat('b', 64))), 'clean',
  'the scanner clears a clean file');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal1', %L) $$, (select rita from ids),
    format('select * from public.recruitment_authorize_document_access(%L)', (select d ->> 'document_id' from doc))),
  'CH402', null, 'opening an applicant document requires step-up');
select is(pg_temp.count_as((select rita from ids), 'aal2', format(
  'select * from public.recruitment_authorize_document_access(%L)', (select d ->> 'document_id' from doc))), 1,
  'a recruiter at AAL2 can open a clean document');
select is(pg_temp.count_as((select bob from ids), 'aal2', format(
  'select * from public.recruitment_authorize_document_access(%L)', (select d ->> 'document_id' from doc))), 0,
  'Bravo cannot open Alpha''s applicant document');
select is((select count(*)::int from public.audit_events where action = 'recruitment.document_accessed'
  and organisation_id = (select alpha from orgs)), 1, 'document access is audited');

-- ---------------------------------------------------------------------------
-- R10 hire and onboard
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal1', %L) $$, (select rita from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('pat@example.test'))),
  'CH402', null, 'hiring requires step-up');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select bob from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('pat@example.test'))),
  'CH403', null, 'Bravo cannot hire Alpha''s applicant');
create temp table hire as
select pg_temp.query_as((select rita from ids), 'aal2',
  format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('pat@example.test'))) -> 0 as h;
grant select on hire to authenticated;
select ok((select h ->> 'invite_token' from hire) is not null, 'hiring issues a worker invitation through the existing service');
select is((select role_key from public.organisation_invites where id = (select (h ->> 'invite_id')::uuid from hire)),
  'agency.healthcare_worker', 'the invitation is for the healthcare worker role');
select is((pg_temp.query_as((select rita from ids), 'aal2',
  format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('pat@example.test'))) -> 0 ->> 'already_converted'),
  'true', 'a repeated hire returns the recorded conversion');
select is(pg_temp.scalar_as((select rita from ids), 'aal1', format(
  'select invite_status from public.recruitment_hire_invitation_status(%L)', pg_temp.app_of('pat@example.test'))),
  'pending', 'the recruiter sees the hire invitation status (no email or token)');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', %L) $$, (select bob from ids),
    format('select invite_status from public.recruitment_hire_invitation_status(%L)', pg_temp.app_of('pat@example.test'))),
  'CH403', null, 'Bravo cannot read Alpha''s hire invitation');
select is((select count(*)::int from public.organisation_invites where email = 'pat@example.test'), 1,
  'a repeated hire issues no second invitation');
select is((select count(*)::int from public.agency_workers w join auth.users u on u.id = w.profile_id
  where u.email = 'pat@example.test'), 0, 'no worker exists until the invitation is accepted');

-- The applicant accepts with a verified account.
create temp table pat as select pg_temp.create_user('pat@example.test') as id;
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.accept_organisation_invite(%%L)', %L) $$,
    (select id from pat), (select h ->> 'invite_token' from hire)),
  'the applicant accepts the invitation');
select is((select w.status::text from public.recruitment_applications a join public.agency_workers w on w.id = a.converted_worker_id
  where a.id = pg_temp.app_of('pat@example.test')), 'onboarding',
  'the linked worker starts onboarding (never active or eligible)');
select is((select count(*)::int from public.agency_worker_disciplines d
  join public.recruitment_applications a on a.converted_worker_id = d.agency_worker_id
  where a.id = pg_temp.app_of('pat@example.test') and d.discipline_key = 'rn'), 1,
  'the professional role is transferred');
select is((select count(*)::int from public.credential_verifications), 0,
  'no credential is verified by hiring');

-- Duplicate protection: an existing Alpha worker applies.
select pg_temp.draft('will', 'alpha-agency', null, 'will@example.test');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_shift1":false}}')$q$,
  (select token from sessions where label = 'will'));
select pg_temp.submit('will');
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_transition_application(%L, 'shortlisted')$q$,
  pg_temp.app_of('will@example.test')::text);
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select rita from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('will@example.test'))),
  'CHK10', null, 'an existing member is never re-invited or duplicated');
select is(pg_temp.count_as((select rita from ids), 'aal2',
  format('select * from public.recruitment_find_existing_worker(%L)', pg_temp.app_of('will@example.test'))), 1,
  'the existing same-agency worker is found');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select rita from ids),
    format('select * from public.recruitment_hire_applicant(%L, %L)', pg_temp.app_of('will@example.test'),
      (select w.id from public.agency_workers w where w.profile_id = (select id from pat)))),
  'CH403', null, 'a worker whose verified email differs cannot be linked');
select is((pg_temp.query_as((select rita from ids), 'aal2',
  format('select * from public.recruitment_hire_applicant(%L, %L)', pg_temp.app_of('will@example.test'),
    (select w.id from public.agency_workers w where w.profile_id = (select will from ids)))) -> 0 ->> 'linked_worker_id')::uuid,
  (select w.id from public.agency_workers w where w.profile_id = (select will from ids)),
  'the applicant is linked to the existing worker instead');

-- ---------------------------------------------------------------------------
-- R11 retention
-- ---------------------------------------------------------------------------
select pg_temp.draft('lee', 'alpha-agency', null, 'lee@example.test');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_shift1":true}}')$q$,
  (select token from sessions where label = 'lee'));
create temp table lee_doc as
select (pg_temp.query_as((select intake from ids), 'aal1', format(
  $q$select * from public.recruitment_intake_begin_document(%L, 'resume', 'application/pdf', 2048, 'lee.pdf')$q$,
  (select token from sessions where label = 'lee'))) -> 0) as d;
grant select on lee_doc to authenticated;
insert into storage.objects (bucket_id, name, owner_id)
values ('recruitment-documents', (select d ->> 'object_path' from lee_doc), (select intake from ids));
select pg_temp.intake('select public.recruitment_intake_complete_document(%L, %L, %L, true)',
  (select token from sessions where label = 'lee'), (select d ->> 'document_id' from lee_doc), repeat('c', 64));
select pg_temp.submit('lee');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_transition_application(%%L, 'rejected', 'Not licensed in TX', true)$q$, %L) $$,
    (select rita from ids), pg_temp.app_of('lee@example.test')),
  'a recruiter can reject with an internal reason');
select is((internal.recruitment_notification_template(
    (select id from internal.notification_outbox where event = 'recruitment_applicant_update'
       and recipient_application_id = pg_temp.app_of('lee@example.test'))))::text ~ 'licensed', false,
  'the internal rejection reason never reaches the applicant');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select rita from ids),
    format('select * from public.recruitment_anonymise_application(%L)', pg_temp.app_of('lee@example.test'))),
  'CH403', null, 'a recruiter cannot delete applicant data');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select alice from ids),
    format('select * from public.recruitment_anonymise_application(%L)', pg_temp.app_of('pat@example.test'))),
  'CH409', null, 'a hired applicant''s record cannot be deleted');
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_legal_hold(%L, true)', pg_temp.app_of('lee@example.test')::text);
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select alice from ids),
    format('select * from public.recruitment_anonymise_application(%L)', pg_temp.app_of('lee@example.test'))),
  'CHK06', null, 'a legal hold blocks deletion');
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_legal_hold(%L, false)', pg_temp.app_of('lee@example.test')::text);
create temp table lee as select pg_temp.app_of('lee@example.test') as id;
select lives_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select alice from ids),
    format('select * from public.recruitment_anonymise_application(%L)', (select id from lee))),
  'an admin can delete a rejected applicant''s data');
select is((select first_name || ':' || coalesce(phone, '-') || ':' || (email like '%@anonymised.invalid')::text
  from public.recruitment_applications where id = (select id from lee)), 'Removed:-:true',
  'personal data is removed, the minimal record is kept');
select is(pg_temp.scalar_as((select alice from ids), 'aal2', format(
  'select count(*) from storage.objects where bucket_id = ''recruitment-documents'' and name = %L',
  (select d ->> 'object_path' from lee_doc))), '0',
  'no user can read a file pending removal, even with retention rights');
select is(pg_temp.scalar_as((select intake from ids), 'aal1', format(
  'select authz.can_delete_recruitment_object(%L)', (select d ->> 'object_path' from lee_doc))), 'true',
  'the server-held intake principal purges the removed file');
select is(pg_temp.scalar_as((select alice from ids), 'aal2', format(
  'select authz.can_delete_recruitment_object(%L)', (select d ->> 'object_path' from lee_doc))), 'false',
  'staff never delete applicant objects directly');
select is((select count(*)::int from internal.notification_outbox
  where recipient_application_id = (select id from lee) and state in ('pending', 'retry')), 0,
  'no pending email remains for an anonymised applicant');
select is((select count(*)::int from public.audit_events
  where action like 'recruitment.%' and metadata::text ~* '(example\.test|Not licensed|Strong ICU|Austin)'), 0,
  'recruitment audit metadata carries no applicant PII, notes or reasons');

-- Overview
select is((pg_temp.scalar_as((select alice from ids), 'aal1', format(
  'select public.recruitment_overview(%L, current_date - 7, current_date) ->> ''received''', (select alpha from orgs))))::int, 3,
  'the overview counts real submissions');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', %L) $$, (select bob from ids),
    format('select public.recruitment_overview(%L, current_date - 7, current_date)', (select alpha from orgs))),
  'CH403', null, 'Bravo cannot read Alpha''s overview');

select * from finish();
rollback;
