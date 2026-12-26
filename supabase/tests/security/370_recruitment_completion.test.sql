-- =============================================================================
-- P0-E9-4A.3-R1 — recruitment completion: hiring authority, agency logo,
-- custom question safeguards, retention preview and applicant → worker
-- onboarding continuity (name, start date, credential drafts, document reuse).
-- =============================================================================
begin;
\ir _helpers.psql

select plan(116);

create temp table ids as
select
  pg_temp.create_user('alice@example.test')   as alice,   -- Alpha admin (owner)
  pg_temp.create_user('rita@example.test')    as rita,    -- Alpha recruiter (no hiring authority)
  pg_temp.create_user('rhea@example.test')    as rhea,    -- Alpha recruiter + hiring authority
  pg_temp.create_user('olly@example.test')    as olly,    -- Alpha operations manager
  pg_temp.create_user('sam@example.test')     as sam,     -- Alpha scheduler
  pg_temp.create_user('bob@example.test')     as bob,     -- Bravo admin (owner)
  pg_temp.create_user('intake@example.test')  as intake,  -- intake principal
  pg_temp.create_user('scan@example.test')    as scanner, -- scanner principal
  pg_temp.create_user('mallory@example.test') as mallory; -- ordinary user
grant select on ids to authenticated;

create temp table orgs as
select
  pg_temp.create_org_as((select alice from ids), 'Alpha Agency', 'alpha-agency') as alpha,
  pg_temp.create_org_as((select bob from ids),   'Bravo Agency', 'bravo-agency') as bravo;
grant select on orgs to authenticated;
select pg_temp.add_member((select alpha from orgs), (select rita from ids), 'agency.recruiter');
select pg_temp.add_member((select alpha from orgs), (select rhea from ids), 'agency.recruiter');
select pg_temp.add_member((select alpha from orgs), (select olly from ids), 'agency.operations_manager');
select pg_temp.add_member((select alpha from orgs), (select sam from ids),  'agency.scheduler');
select internal.register_recruitment_intake((select intake from ids), 'pgTAP intake');
select internal.register_document_scanner((select scanner from ids), 'pgTAP scanner');

-- Helpers -------------------------------------------------------------------
create function pg_temp.intake(p_sql text, variadic p_args text[] default '{}')
returns text language sql as $$
  select pg_temp.scalar_as((select intake from ids), 'aal1', format(p_sql, variadic p_args))
$$;
create temp table sessions (label text primary key, token text);
grant select on sessions to authenticated;
create function pg_temp.draft(p_label text, p_email text, p_credentials jsonb default '[]')
returns text language plpgsql as $$
declare
  r jsonb;
begin
  r := pg_temp.query_as((select intake from ids), 'aal1', format(
    'select * from public.recruitment_intake_start(''alpha-agency'', null, %L, ''Nia'', ''Okafor'', %L)',
    p_email, encode(extensions.digest(p_label, 'sha256'), 'hex'))) -> 0;
  insert into sessions values (p_label, r ->> 'session_token');
  perform pg_temp.intake('select public.recruitment_intake_verify(%L, %L)', r ->> 'session_token', r ->> 'verification_code');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'personal', %L::jsonb)$q$, r ->> 'session_token',
    '{"first_name":"Nia","preferred_name":"Nee","last_name":"Okafor","phone":"+1 555 0101","city":"Austin","country":"US"}');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'professional', %L::jsonb)$q$, r ->> 'session_token',
    '{"discipline_key":"rn","years_experience":6}');
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'availability', %L::jsonb)$q$, r ->> 'session_token',
    format('{"employment_types":["per_diem"],"earliest_start_date":"%s"}', current_date + 14));
  perform pg_temp.intake($q$select public.recruitment_intake_save(%L, 'history', %L::jsonb)$q$, r ->> 'session_token',
    jsonb_build_object('declared_credentials', p_credentials)::text);
  return r ->> 'session_token';
end;
$$;
create function pg_temp.submit(p_label text) returns jsonb language sql as $$
  select pg_temp.query_as((select intake from ids), 'aal1', format(
    'select * from public.recruitment_intake_submit(%L, gen_random_uuid(), %s, 1, true)',
    (select token from sessions where label = p_label),
    (select privacy_notice_version from public.recruitment_pages where organisation_id = (select alpha from orgs)))) -> 0
$$;
create function pg_temp.app_of(p_email text) returns uuid language sql as $$
  select id from public.recruitment_applications where email = p_email order by created_at desc limit 1
$$;
-- A structurally valid PNG (CRCs are not checked; the server re-encodes with sharp).
create function pg_temp.chunk(p_type text, p_data bytea) returns bytea language sql immutable as $$
  select int4send(length(p_data)) || convert_to(p_type, 'UTF8') || p_data || '\x00000000'::bytea
$$;
create function pg_temp.png(p_w int, p_h int, p_extra bytea default ''::bytea) returns text language sql immutable as $$
  select encode('\x89504e470d0a1a0a'::bytea
    || pg_temp.chunk('IHDR', int4send(p_w) || int4send(p_h) || '\x0806000000'::bytea)
    || p_extra
    || pg_temp.chunk('IDAT', '\x789c63000100000500010d0a2db4'::bytea)
    || pg_temp.chunk('IEND', ''::bytea), 'base64')
$$;

-- The default form with the résumé optional, plus the given questions.
create function pg_temp.form(p_questions jsonb default '[]') returns text language sql as $$
  select (internal.recruitment_default_form_definition()
    || jsonb_build_object('sections', internal.recruitment_default_form_definition() -> 'sections' || '{"resume":"optional"}')
    || jsonb_build_object('questions', p_questions))::text
$$;
-- Setup: Alpha's page is configured and published; Bravo has its own.
select pg_temp.rpc((select alice from ids), 'aal1', 'select public.recruitment_ensure_setup(%L)', (select alpha from orgs)::text);
select pg_temp.rpc((select bob from ids), 'aal1', 'select public.recruitment_ensure_setup(%L)', (select bravo from orgs)::text);
select pg_temp.rpc((select alice from ids), 'aal2',
  $q$select public.recruitment_save_page(%L, 'alpha-agency', 'Join Alpha', 'We staff hospitals.', '#0f4c5c', 'jobs@alpha.test', null, true, 'Alpha Agency applicant privacy notice: how we use your application data.')$q$,
  (select alpha from orgs)::text);
select pg_temp.rpc((select alice from ids), 'aal1', 'select public.recruitment_save_form(%L, %L::jsonb)',
  (select alpha from orgs)::text, pg_temp.form());

-- ---------------------------------------------------------------------------
-- L agency logo
-- ---------------------------------------------------------------------------
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(32, 32)),
  'CH402', null, 'changing the logo requires step-up');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select rita from ids), (select alpha from orgs), pg_temp.png(32, 32)),
  'CH403', null, 'a recruiter cannot change the logo');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select bob from ids), (select alpha from orgs), pg_temp.png(32, 32)),
  'CH403', null, 'another agency cannot change the logo');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), encode('\xffd8ffe000104a464946'::bytea || repeat('x', 60)::bytea, 'base64')),
  'CHK12', null, 'a non-PNG payload is refused (only re-encoded PNG is stored)');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), encode(convert_to('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>', 'UTF8'), 'base64')),
  'CHK12', null, 'SVG is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(32, 32, pg_temp.chunk('tEXt', convert_to('GPS 30.26,-97.74', 'UTF8')))),
  'CHK12', null, 'a PNG carrying a metadata chunk is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(32, 32, pg_temp.chunk('eXIf', '\x4d4d002a'::bytea))),
  'CHK12', null, 'a PNG carrying EXIF is refused');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 32, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(30000, 30000)),
  'CHK12', null, 'declared dimensions that disagree with the header (or exceed the bound) are refused');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 64, 32)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(64, 32)),
  'an admin can upload a logo at AAL2');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_set_logo(%%L, %%L, 48, 48)', %L, %L) $$,
    (select alice from ids), (select alpha from orgs), pg_temp.png(48, 48)),
  'an admin can replace the logo');
select is((select width || 'x' || height from public.recruitment_page_logos where organisation_id = (select alpha from orgs)),
  '48x48', 'replacing keeps one logo per agency');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', 'select count(content) from public.recruitment_page_logos') $$, (select rita from ids)),
  '42501', null, 'staff cannot read logo bytes from the table directly');
select is(pg_temp.scalar_as((select rita from ids), 'aal1', 'select count(*) from public.recruitment_page_logos'), '1',
  'staff with recruitment access see their own logo metadata');
select is(pg_temp.scalar_as((select bob from ids), 'aal1', 'select count(*) from public.recruitment_page_logos'), '0',
  'another agency sees no logo metadata');
select is(pg_temp.count_as((select rita from ids), 'aal1',
  format('select * from public.recruitment_get_logo(%L)', (select alpha from orgs))), 1,
  'staff can preview their own logo');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal1', %L) $$, (select bob from ids),
    format('select * from public.recruitment_get_logo(%L)', (select alpha from orgs))),
  'CH403', null, 'another agency cannot preview the logo');
select is(pg_temp.intake('select count(*) from public.recruitment_intake_get_logo(''alpha-agency'')'), '0',
  'an unpublished page serves no logo');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null)'), null,
  'an unpublished page is not served at all');
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_page_published(%L, true)', (select alpha from orgs)::text);
select is(pg_temp.intake('select count(*) from public.recruitment_intake_get_logo(''alpha-agency'')'), '1',
  'a published page serves its logo');
select ok(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null) ->> ''logo_version''') ~ '^[0-9a-f]{16}$',
  'the public page carries only a short content version for the logo');
select is(pg_temp.intake('select count(*) from public.recruitment_intake_get_logo(''bravo-agency'')'), '0',
  'an agency without a published logo serves none');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', 'select count(*) from public.recruitment_intake_get_logo(''alpha-agency'')') $$, (select mallory from ids)),
  'CH403', null, 'only the intake principal reads public logos');
select throws_ok(
  $$ select pg_temp.scalar_as(null, 'aal1', 'select count(*) from public.recruitment_intake_get_logo(''alpha-agency'')') $$,
  '42501', null, 'anonymous cannot call the logo RPC');
select is((select count(*)::int from public.audit_events where action = 'recruitment.logo_updated'
  and organisation_id = (select alpha from orgs) and metadata ?& array['width', 'height', 'bytes']
  and not metadata ? 'content'), 2, 'logo changes are audited without content');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.recruitment_remove_logo(%%L)', %L) $$, (select alice from ids), (select alpha from orgs)),
  'an admin can remove the logo');
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null) ->> ''logo_version'''), null,
  'after removal the page falls back to the agency name');

-- ---------------------------------------------------------------------------
-- H hiring authority
-- ---------------------------------------------------------------------------
select is((select count(*)::int from public.role_capabilities
  where role_key = 'agency.recruiter' and capability_key = 'recruitment.hire'), 0,
  'the Recruiter role no longer holds final hiring');
select is((select string_agg(capability_key, ',' order by capability_key) from public.role_capabilities
  where role_key = 'agency.hiring_authority'), 'recruitment.hire,recruitment.view',
  'Hiring Authority grants only final hiring (plus seeing recruitment)');
select is((select count(*)::int from public.role_capabilities
  where role_key in ('agency.admin', 'agency.operations_manager') and capability_key = 'recruitment.hire'), 2,
  'Agency Admin and Operations Manager keep final hiring');
select is((select is_owner_role::text from public.roles where key = 'agency.hiring_authority'), 'false',
  'Hiring Authority is an add-on role, never granted to a new organisation''s creator');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.assign_membership_role(%%L, %%L)', %L, 'agency.hiring_authority') $$,
    (select rita from ids), pg_temp.membership_of((select alpha from orgs), (select rita from ids))),
  'CH403', null, 'a recruiter cannot grant themselves Hiring Authority');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.assign_membership_role(%%L, %%L)', %L, 'agency.hiring_authority') $$,
    (select rita from ids), pg_temp.membership_of((select alpha from orgs), (select rhea from ids))),
  'CH403', null, 'a recruiter cannot delegate Hiring Authority to a colleague');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal2', 'select public.assign_membership_role(%%L, %%L)', %L, 'agency.hiring_authority') $$,
    (select alice from ids), pg_temp.membership_of((select alpha from orgs), (select rhea from ids))),
  'an agency admin delegates final hiring to a named recruiter');
select is((select count(*)::int from public.audit_events where action = 'role.assigned'
  and organisation_id = (select alpha from orgs) and metadata ->> 'role_key' = 'agency.hiring_authority'), 1,
  'the delegation is audited');

-- One applicant per hiring scenario.
select pg_temp.draft('nia', 'nia@example.test',
  '[{"name":"BLS","credential_type_key":"bls_certification","issuing_authority":"American Heart Association","expiry_date":"2028-03-31"},
    {"name":"TB test","issuing_authority":"County clinic"}]');
create temp table nia_doc as
select (pg_temp.query_as((select intake from ids), 'aal1', format(
  $q$select * from public.recruitment_intake_begin_document(%L, 'certification', 'application/pdf', 4096, 'bls-card.pdf')$q$,
  (select token from sessions where label = 'nia'))) -> 0) as d;
grant select on nia_doc to authenticated;
insert into storage.objects (bucket_id, name, owner_id, metadata)
values ('recruitment-documents', (select d ->> 'object_path' from nia_doc), (select intake from ids), '{"size":4096}');
select pg_temp.intake('select public.recruitment_intake_complete_document(%L, %L, %L, true)',
  (select token from sessions where label = 'nia'), (select d ->> 'document_id' from nia_doc), repeat('d', 64));
select pg_temp.submit('nia');
create temp table claim as
select c from jsonb_array_elements(pg_temp.query_as((select scanner from ids), 'aal1',
  'select * from public.claim_recruitment_document_scans(50, 300)')) c
where c ->> 'document_id' = (select d ->> 'document_id' from nia_doc);
select pg_temp.scalar_as((select scanner from ids), 'aal1', format(
  $q$select public.complete_recruitment_document_scan(%L, %L, 'clean', %L, 'test_engine', null)$q$,
  (select c ->> 'document_id' from claim), (select c ->> 'claim_token' from claim), repeat('d', 64)));
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_transition_application(%L, 'shortlisted')$q$,
  pg_temp.app_of('nia@example.test')::text);
select lives_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select rita from ids),
    format($q$select * from public.recruitment_record_offer(%L, 'rn', 'per_diem', %L, 'Subject to credential checks', null)$q$,
      pg_temp.app_of('nia@example.test'), current_date + 21)),
  'a recruiter can still record a conditional offer');

select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select rita from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))),
  'CH403', null, 'a recruiter without delegated authority cannot hire, even at AAL2');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select sam from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))),
  'CH403', null, 'a scheduler cannot hire');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal1', %L) $$, (select rhea from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))),
  'CH402', null, 'delegated hiring still requires step-up');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal2', %L) $$, (select bob from ids),
    format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))),
  'CH403', null, 'another agency cannot hire the applicant');
create temp table hire as
select pg_temp.query_as((select rhea from ids), 'aal2',
  format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))) -> 0 as h;
grant select on hire to authenticated;
select ok((select h ->> 'invite_token' from hire) is not null,
  'a recruiter with delegated Hiring Authority can hire at AAL2');
select is((pg_temp.query_as((select olly from ids), 'aal2',
  format('select * from public.recruitment_hire_applicant(%L)', pg_temp.app_of('nia@example.test'))) -> 0 ->> 'already_converted'),
  'true', 'an Operations Manager can hire (concurrent hire returns the recorded conversion)');
select is((select count(*)::int from public.organisation_invites where email = 'nia@example.test'), 1,
  'repeated or concurrent hires issue one invitation');

-- ---------------------------------------------------------------------------
-- Q custom question safeguards
-- ---------------------------------------------------------------------------
create function pg_temp.blocked(p_text text) returns text language sql as $$
  select internal.recruitment_prohibited_request(p_text)
$$;
select is(pg_temp.blocked('What is your bank account number?'), 'bank_details', 'bank account requests are blocked');
select is(pg_temp.blocked('Routing number for direct deposit'), 'bank_details', 'routing numbers are blocked');
select is(pg_temp.blocked('Enter your credit card number'), 'payment_card', 'card numbers are blocked');
select is(pg_temp.blocked('Choose a password for your portal'), 'password', 'passwords are blocked');
select is(pg_temp.blocked('Social Security Number (SSN)'), 'social_security_number', 'SSN is blocked');
select is(pg_temp.blocked('National Insurance number'), 'national_insurance_number', 'NI numbers are blocked');
select is(pg_temp.blocked('Upload a scan of your passport photo page'), 'passport_number', 'passport copies are blocked');
select is(pg_temp.blocked('Driver''s license number'), 'government_id_number', 'driving licence numbers are blocked');
select is(pg_temp.blocked('Can you work nights on a med-surg unit?'), null, 'ordinary scheduling questions pass');
select is(pg_temp.blocked('Do you hold a current RN license number in Texas?'), null,
  'professional licence questions are not mistaken for government ID');
select is(pg_temp.blocked('Are you comfortable with blood draws and passing nasogastric tubes?'), null,
  'clinical wording ("passing", "blood bank") is not blocked');
select is(pg_temp.blocked('Experience with the blood bank or card-based medication systems?'), null,
  'healthcare terms that resemble banking or cards pass');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_save_form(%%L, %%L::jsonb)', %L, %L) $$,
    (select rita from ids), (select alpha from orgs),
    pg_temp.form('[{"key":"q_pay1","type":"short_text","label":"Payroll setup","help":"Your bank account and routing number","required":false}]')),
  'CHK11', null, 'the database refuses a form that asks for prohibited data (help text included)');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_save_form(%%L, %%L::jsonb)', %L, %L) $$,
    (select rita from ids), (select alpha from orgs),
    pg_temp.form('[{"key":"q_idcard","type":"single_select","label":"Which ID will you bring?","options":["Driver licence","Social Security card number"],"required":false}]')),
  'CHK11', null, 'options are checked too');
select is(
  pg_temp.rpc((select rita from ids), 'aal1', 'select public.recruitment_save_form(%L, %L::jsonb)', (select alpha from orgs)::text,
    pg_temp.form('[{"key":"q_night","type":"yes_no","label":"Can you work nights?","required":true}]')),
  '3', 'an ordinary question saves as a new version');
select is((select count(*)::int from public.recruitment_form_versions where organisation_id = (select alpha from orgs)), 3,
  'refused saves create no version; history is preserved');

-- ---------------------------------------------------------------------------
-- P retention preview
-- ---------------------------------------------------------------------------
select pg_temp.draft('lee', 'lee@example.test');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_night":true}}')$q$,
  (select token from sessions where label = 'lee'));
select pg_temp.submit('lee');
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_transition_application(%L, 'rejected', 'Not licensed', true)$q$,
  pg_temp.app_of('lee@example.test')::text);
select pg_temp.draft('kim', 'kim@example.test');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_night":true}}')$q$,
  (select token from sessions where label = 'kim'));
select pg_temp.submit('kim');
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_transition_application(%L, 'rejected', null, true)$q$,
  pg_temp.app_of('kim@example.test')::text);
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_legal_hold(%L, true)', pg_temp.app_of('kim@example.test')::text);
update public.recruitment_applications set status_changed_at = now() - interval '400 days'
where id in (pg_temp.app_of('lee@example.test'), pg_temp.app_of('kim@example.test'));
select pg_temp.draft('old', 'old@example.test');
update public.recruitment_applications set draft_expires_at = now() - interval '1 day' where id = pg_temp.app_of('old@example.test');

select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal1', %L) $$, (select alice from ids),
    format('select public.recruitment_retention_preview(%L)', (select alpha from orgs))),
  'CH402', null, 'the retention preview requires step-up');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal2', %L) $$, (select rita from ids),
    format('select public.recruitment_retention_preview(%L)', (select alpha from orgs))),
  'CH403', null, 'a recruiter cannot see the retention preview');
select throws_ok(
  format($$ select pg_temp.scalar_as(%L, 'aal2', %L) $$, (select bob from ids),
    format('select public.recruitment_retention_preview(%L)', (select alpha from orgs))),
  'CH403', null, 'another agency cannot see the retention preview');
create temp table preview as
select pg_temp.scalar_as((select alice from ids), 'aal2',
  format('select public.recruitment_retention_preview(%L)', (select alpha from orgs)))::jsonb as p;
select is((select (p ->> 'rejected_past_retention')::int from preview), 1, 'rejected applications past retention are counted');
select is((select (p ->> 'legal_hold_past_retention')::int || '/' || (p ->> 'legal_hold_total') from preview), '1/1',
  'legal hold is counted separately and excluded');
select is((select (p ->> 'expired_drafts')::int from preview), 1, 'expired drafts are counted');
select is((select (p ->> 'excluded_hired')::int from preview), 1, 'hired applicants are excluded');
select is((select (p ->> 'eligible_bytes')::bigint from preview), 0::bigint, 'no stored bytes are eligible here');
select is((select count(*)::int from preview, jsonb_object_keys(p) k
  where k not in ('retention_unsuccessful_days', 'retention_draft_days', 'expired_drafts', 'abandoned_uploads',
    'files_awaiting_removal', 'rejected_past_retention', 'withdrawn_past_retention', 'legal_hold_past_retention',
    'legal_hold_total', 'excluded_hired', 'quarantined_files', 'eligible_objects', 'eligible_bytes', 'generated_at')), 0,
  'the preview returns aggregate counts only (no names, emails or ids)');
select is((select count(*)::int from public.recruitment_applications
  where organisation_id = (select alpha from orgs) and anonymised_at is not null), 0,
  'the preview deletes nothing');

-- ---------------------------------------------------------------------------
-- O onboarding continuity (the hired applicant accepts and reviews)
-- ---------------------------------------------------------------------------
select pg_temp.rpc((select alice from ids), 'aal1', 'select public.recruitment_add_note(%L, %L)',
  pg_temp.app_of('nia@example.test')::text, 'Strong ICU background; ask about weekend cover');
create temp table nia as select pg_temp.create_user('nia@example.test') as id;
grant select on nia to authenticated;
update public.profiles set display_name = 'N. Okafor' where id = (select id from nia);
select is(pg_temp.scalar_as((select id from nia), 'aal1',
    format('select public.recruitment_worker_onboarding(%L)', (select alpha from orgs))), null,
  'nothing is shown before the invitation is accepted');
select pg_temp.rpc((select id from nia), 'aal1', 'select public.accept_organisation_invite(%L)', (select h ->> 'invite_token' from hire));
select is((select w.start_date from public.agency_workers w where w.profile_id = (select id from nia)), current_date + 21,
  'the offer''s start date is carried into the new worker record');
create temp table onb as
select pg_temp.scalar_as((select id from nia), 'aal1',
  format('select public.recruitment_worker_onboarding(%L)', (select alpha from orgs)))::jsonb as o;
select is((select o ->> 'application_name' from onb), 'Nee Okafor', 'the worker sees the name they applied with');
select is((select o ->> 'display_name' from onb), 'N. Okafor', 'and their current profile name, unchanged');
select is((select jsonb_array_length(o -> 'declared_credentials') from onb), 2, 'declared credentials are listed for review');
select is((select o -> 'declared_credentials' -> 0 ->> 'credential_type_key' from onb), 'bls_certification',
  'a declaration with a known type can become a draft');
select is((select jsonb_array_length(o -> 'documents') from onb), 1, 'only clean application documents are offered');
select is((select o::text ~* '(Strong ICU|weekend cover|555 0101|Austin|Subject to credential)' from onb), false,
  'notes, offer conditions, contact and location details are never included');
select is(pg_temp.scalar_as((select mallory from ids), 'aal1',
    format('select public.recruitment_worker_onboarding(%L)', (select alpha from orgs))), null,
  'another person sees no onboarding view');
select is(pg_temp.scalar_as((select alice from ids), 'aal2',
    format('select public.recruitment_worker_onboarding(%L)', (select alpha from orgs))), null,
  'staff see no onboarding view (it is the worker''s own)');
select is(pg_temp.scalar_as((select id from nia), 'aal1',
    format('select public.recruitment_worker_onboarding(%L)', (select bravo from orgs))), null,
  'the worker has no onboarding view at another agency');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_worker_confirm_details(%%L, true)', %L) $$,
    (select alice from ids), pg_temp.app_of('nia@example.test')),
  'CH403', null, 'staff cannot confirm on the worker''s behalf');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_worker_confirm_details(%%L, false)', %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test')),
  'the worker confirms keeping their current name');
select is((select display_name from public.profiles where id = (select id from nia)), 'N. Okafor',
  'confirmed profile data is not overwritten without an explicit choice');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_worker_confirm_details(%%L, true)', %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test')),
  'the worker may choose the application name instead');
select is((select display_name from public.profiles where id = (select id from nia)), 'Nee Okafor',
  'the name changes only on that explicit choice');

select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', 'select public.recruitment_worker_draft_credential(%%L, 1)', %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test')),
  'CH400', null, 'a free-text declaration needs the worker to say which credential it is');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_worker_draft_credential(%%L, 1, null, null, current_date - 30, null, true, 'no_such_type')$q$, %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test')),
  'CH400', null, 'an unknown credential type is refused');
select lives_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_worker_draft_credential(%%L, 1, null, null, %%L, null, true, 'tb_screening')$q$, %L, %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test'), current_date - 30),
  'the worker chooses the type for a free-text declaration');
create temp table drafted as
select pg_temp.rpc((select id from nia), 'aal1',
  $q$select public.recruitment_worker_draft_credential(%L, 0, null, null, '2024-04-01', '2028-03-31')$q$,
  pg_temp.app_of('nia@example.test')::text) as r;
select is((select v.status::text from public.credentials c join public.credential_versions v on v.credential_id = c.id
  where c.profile_id = (select id from nia) and c.credential_type_key = 'bls_certification'), 'draft',
  'the declared credential becomes an unverified draft owned by the worker');
select is((select count(*)::int from public.credential_verifications v join public.credentials c on c.id = v.credential_id
  where c.profile_id = (select id from nia)), 0, 'nothing is verified automatically');
select throws_ok(
  format($$ select pg_temp.rpc(%L, 'aal1', $q$select public.recruitment_worker_draft_credential(%%L, 0, null, null, '2024-04-01', '2028-03-31')$q$, %L) $$,
    (select id from nia), pg_temp.app_of('nia@example.test')),
  'CH409', null, 'a declaration is drafted at most once');

-- Document reuse: a five-minute, single-file grant for the worker.
create temp table copy as
select pg_temp.query_as((select id from nia), 'aal1', format(
  'select * from public.recruitment_worker_begin_document_copy(%L, %L, %L)', pg_temp.app_of('nia@example.test'),
  (select d ->> 'document_id' from nia_doc),
  (select v.id from public.credential_versions v join public.credentials c on c.id = v.credential_id
    where c.profile_id = (select id from nia) and c.credential_type_key = 'bls_certification'
      and v.status = 'draft'))) -> 0 as c;
grant select on copy to authenticated;
select is((select c ->> 'mime_type' from copy), 'application/pdf', 'the worker may copy their own clean document');
select is(pg_temp.scalar_as((select id from nia), 'aal1', format(
  'select count(*) from storage.objects where bucket_id = ''recruitment-documents'' and name = %L',
  (select d ->> 'object_path' from nia_doc))), '1', 'the grant lets the worker read exactly that file');
select is(pg_temp.scalar_as((select mallory from ids), 'aal1', format(
  'select count(*) from storage.objects where bucket_id = ''recruitment-documents'' and name = %L',
  (select d ->> 'object_path' from nia_doc))), '0', 'nobody else gains access');
select throws_ok(
  format($$ select pg_temp.query_as(%L, 'aal1', %L) $$, (select mallory from ids),
    format('select * from public.recruitment_worker_begin_document_copy(%L, %L, gen_random_uuid())',
      pg_temp.app_of('nia@example.test'), (select d ->> 'document_id' from nia_doc))),
  'CH403', null, 'another person cannot start a copy');
select is((select count(*)::int from public.audit_events where action like 'recruitment.%'
  and metadata::text ~* '(nia@example|Okafor|Nee |bls-card|Strong ICU|object_path|recruitment-documents/)'), 0,
  'onboarding audit metadata carries no names, emails, file names or storage paths');

-- ---------------------------------------------------------------------------
-- S public intake regression (P0-E9-4A.3-R1 §7)
-- ---------------------------------------------------------------------------
create temp table s_start as
select pg_temp.query_as((select intake from ids), 'aal1', format(
  'select * from public.recruitment_intake_start(''alpha-agency'', null, %L, ''Ola'', ''Ade'', %L)',
  'ola@example.test', encode(extensions.digest('ola', 'sha256'), 'hex'))) -> 0 as r;
create temp table s_other as
select pg_temp.query_as((select intake from ids), 'aal1', format(
  'select * from public.recruitment_intake_start(''alpha-agency'', null, %L, ''Max'', ''Ade'', %L)',
  'max@example.test', encode(extensions.digest('max', 'sha256'), 'hex'))) -> 0 as r;
grant select on s_start, s_other to authenticated;
select is(pg_temp.intake('select public.recruitment_intake_verify(%L, %L)',
    (select r ->> 'session_token' from s_start), (select r ->> 'verification_code' from s_other)), 'false',
  'a code issued to another session is refused (no cross-session replay)');
select pg_temp.intake('select public.recruitment_intake_verify(%L, ''000001'')', (select r ->> 'session_token' from s_start));
select pg_temp.intake('select public.recruitment_intake_verify(%L, ''000002'')', (select r ->> 'session_token' from s_start));
select pg_temp.intake('select public.recruitment_intake_verify(%L, ''000003'')', (select r ->> 'session_token' from s_start));
select pg_temp.intake('select public.recruitment_intake_verify(%L, ''000004'')', (select r ->> 'session_token' from s_start));
select pg_temp.intake('select public.recruitment_intake_verify(%L, ''000005'')', (select r ->> 'session_token' from s_start));
select is(pg_temp.intake('select public.recruitment_intake_verify(%L, %L)',
    (select r ->> 'session_token' from s_start), (select r ->> 'verification_code' from s_start)), 'false',
  'after five wrong attempts even the right code is refused');
select throws_ok(
  format($$ select pg_temp.intake($q$select public.recruitment_intake_save(%%L, 'personal', '{"first_name":"Ola"}')$q$, %L) $$,
    (select r ->> 'session_token' from s_start)),
  'CH403', null, 'an unverified session cannot save');
select is(pg_temp.intake('select public.recruitment_intake_verify(%L, %L)',
    (select r ->> 'session_token' from s_other), (select r ->> 'verification_code' from s_other)), 'true',
  'the right code verifies its own session');
update internal.recruitment_application_sessions set expires_at = now() - interval '1 minute'
where token_hash = internal.hash_invite_token((select r ->> 'session_token' from s_other));
select throws_ok(
  format($$ select pg_temp.intake('select public.recruitment_intake_get_application(%%L)', %L) $$,
    (select r ->> 'session_token' from s_other)),
  'CH403', null, 'an expired session is refused');
select is(pg_temp.intake('select public.recruitment_intake_verify(%L, %L)',
    (select r ->> 'session_token' from s_other), (select r ->> 'verification_code' from s_other)), 'false',
  'a code cannot be replayed on an expired session');

select pg_temp.draft('uma', 'uma@example.test');
select throws_ok(
  format($$ select pg_temp.intake($q$select * from public.recruitment_intake_begin_document(%%L, 'resume', 'application/pdf', 10485761, 'big.pdf')$q$, %L) $$,
    (select token from sessions where label = 'uma')),
  '23514', null, 'an oversized document is refused');
select throws_ok(
  format($$ select pg_temp.intake($q$select * from public.recruitment_intake_begin_document(%%L, 'resume', 'image/svg+xml', 2048, 'cv.svg')$q$, %L) $$,
    (select token from sessions where label = 'uma')),
  '23514', null, 'an unsupported (e.g. SVG) document type is refused');
create temp table uma_doc as
select (pg_temp.query_as((select intake from ids), 'aal1', format(
  $q$select * from public.recruitment_intake_begin_document(%L, 'resume', 'application/pdf', 2048, 'cv.pdf')$q$,
  (select token from sessions where label = 'uma'))) -> 0) as d;
grant select on uma_doc to authenticated;
select throws_ok(
  format($$ select pg_temp.intake('select public.recruitment_intake_complete_document(%%L, %%L, %%L, true)', %L, %L, %L) $$,
    (select token from sessions where label = 'uma'), (select d ->> 'document_id' from uma_doc), repeat('e', 64)),
  'CH409', null, 'a document cannot complete without an uploaded object');
insert into storage.objects (bucket_id, name, owner_id)
values ('recruitment-documents', (select d ->> 'object_path' from uma_doc), (select intake from ids));
select is(pg_temp.intake('select public.recruitment_intake_complete_document(%L, %L, %L, false)',
    (select token from sessions where label = 'uma'), (select d ->> 'document_id' from uma_doc), repeat('e', 64)),
  'rejected', 'a file whose signature does not match its type is rejected');
select throws_ok(
  format($$ select pg_temp.intake('select public.recruitment_intake_remove_document(%%L, %%L)', %L, %L) $$,
    (select token from sessions where label = 'nia'), (select d ->> 'document_id' from uma_doc)),
  'CH403', null, 'another applicant''s session cannot touch the document');

-- A quarantined file is never served to staff.
create temp table uma_doc2 as
select (pg_temp.query_as((select intake from ids), 'aal1', format(
  $q$select * from public.recruitment_intake_begin_document(%L, 'resume', 'application/pdf', 2048, 'cv2.pdf')$q$,
  (select token from sessions where label = 'uma'))) -> 0) as d;
grant select on uma_doc2 to authenticated;
insert into storage.objects (bucket_id, name, owner_id)
values ('recruitment-documents', (select d ->> 'object_path' from uma_doc2), (select intake from ids));
select pg_temp.intake('select public.recruitment_intake_complete_document(%L, %L, %L, true)',
  (select token from sessions where label = 'uma'), (select d ->> 'document_id' from uma_doc2), repeat('f', 64));
create temp table claim2 as
select c from jsonb_array_elements(pg_temp.query_as((select scanner from ids), 'aal1',
  'select * from public.claim_recruitment_document_scans(50, 300)')) c
where c ->> 'document_id' = (select d ->> 'document_id' from uma_doc2);
select is(pg_temp.scalar_as((select scanner from ids), 'aal1', format(
  $q$select public.complete_recruitment_document_scan(%L, %L, 'malicious', %L, 'test_engine', 'eicar')$q$,
  (select c ->> 'document_id' from claim2), (select c ->> 'claim_token' from claim2), repeat('f', 64))), 'quarantined',
  'the scanner quarantines an infected file');
select pg_temp.intake($q$select public.recruitment_intake_save(%L, 'questions', '{"answers":{"q_night":true}}')$q$,
  (select token from sessions where label = 'uma'));
select pg_temp.submit('uma');
select is(pg_temp.count_as((select alice from ids), 'aal2', format(
  'select * from public.recruitment_authorize_document_access(%L)', (select d ->> 'document_id' from uma_doc2))), 0,
  'a quarantined file cannot be opened, even by an admin at AAL2');
select is(pg_temp.scalar_as((select alice from ids), 'aal2', format(
  'select count(*) from storage.objects where bucket_id = ''recruitment-documents'' and name = %L',
  (select d ->> 'object_path' from uma_doc2))), '0', 'Storage refuses a quarantined file');

-- Closed openings, unpublished pages and suspended agencies accept nothing.
create temp table s_job as
select pg_temp.rpc((select rita from ids), 'aal1',
  $q$select public.recruitment_save_job(%L, null, 'night-rn', 'Night RN', 'rn', array['per_diem']::public.recruitment_employment_type[],
     'Nights.', null, null, 'Austin, TX', '{}', null, null, null, null, null)$q$,
  (select alpha from orgs)::text)::uuid as id;
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_set_job_status(%L, 'published')$q$, (select id from s_job)::text);
create temp table s_jobdraft as
select pg_temp.query_as((select intake from ids), 'aal1', format(
  'select * from public.recruitment_intake_start(''alpha-agency'', ''night-rn'', %L, ''Jo'', ''Ade'', %L)',
  'jo@example.test', encode(extensions.digest('jo', 'sha256'), 'hex'))) -> 0 as r;
select pg_temp.rpc((select rita from ids), 'aal1', $q$select public.recruitment_set_job_status(%L, 'closed')$q$, (select id from s_job)::text);
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', ''night-rn'')'), null,
  'a closed opening is not served');
select throws_ok(
  $$ select pg_temp.intake('select * from public.recruitment_intake_start(''alpha-agency'', ''night-rn'', ''jo2@example.test'', ''Jo'', ''Ade'', %L)',
    encode(extensions.digest('jo2', 'sha256'), 'hex')) $$,
  'CH404', null, 'a closed opening accepts no new application');
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_page_published(%L, false)', (select alpha from orgs)::text);
select is((pg_temp.submit('lee') ->> 'already_submitted') || ':' ||
  (select count(*) from public.recruitment_applications where email = 'lee@example.test'), 'true:1',
  'replaying a submission returns the original and creates nothing');
select throws_ok(
  $$ select pg_temp.intake('select * from public.recruitment_intake_start(''alpha-agency'', null, ''new@example.test'', ''New'', ''Ade'', %L)',
    encode(extensions.digest('new', 'sha256'), 'hex')) $$,
  'CH404', null, 'an unpublished page accepts no new application');
select pg_temp.rpc((select alice from ids), 'aal2', 'select public.recruitment_set_page_published(%L, true)', (select alpha from orgs)::text);
update public.organisations set status = 'suspended' where id = (select alpha from orgs);
select is(pg_temp.intake('select public.recruitment_intake_get_page(''alpha-agency'', null)'), null,
  'a suspended agency''s page is not served');
select throws_ok(
  $$ select pg_temp.intake('select * from public.recruitment_intake_start(''alpha-agency'', null, ''sus@example.test'', ''Sus'', ''Ade'', %L)',
    encode(extensions.digest('sus', 'sha256'), 'hex')) $$,
  'CH404', null, 'a suspended agency accepts no new application');
select is(pg_temp.intake('select count(*) from public.recruitment_intake_get_logo(''alpha-agency'')'), '0',
  'a suspended agency serves no logo');

select * from finish();
rollback;
