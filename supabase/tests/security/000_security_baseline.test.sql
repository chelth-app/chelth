-- =============================================================================
-- Security baseline invariants (docs/security/SECURITY_INVARIANTS.md).
--
-- Schema-wide rules that must hold for every current AND future object:
--   RLS on every table · no anon access · pinned search_path on every function
--   explicit allow-lists for every function an API role may execute
--   no direct writes except the profile display name · no public buckets
--   deny-by-default privileges for new objects
--
-- Adding an RPC or helper REQUIRES updating the allow-lists below in the same
-- pull request — that is the review checkpoint. A failure here blocks release.
-- =============================================================================
begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

-- Application functions (excludes extension-owned functions).
create temp view app_functions as
select p.oid, n.nspname as schema, p.proname as name,
       p.oid::regprocedure::text as signature, p.prosecdef, p.proconfig
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'authz', 'internal')
  and not exists (
    select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'
  );

-- ---------------------------------------------------------------------------
-- O / 4 / 5 — tables
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::int
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'authz', 'internal')
      and c.relkind in ('r', 'p')
      and not c.relrowsecurity),
  0,
  'every application table has row level security enabled'
);

select is(
  (select count(*)::int
     from information_schema.role_table_grants
    where table_schema in ('public', 'authz', 'internal')
      and grantee in ('anon', 'PUBLIC')),
  0,
  'anon and PUBLIC hold no table privileges'
);

select is(
  (select coalesce(array_agg(distinct privilege_type::text order by privilege_type::text), '{}')
     from information_schema.role_table_grants
    where table_schema in ('public', 'authz', 'internal')
      and grantee = 'authenticated'),
  array['SELECT'],
  'authenticated holds only SELECT at table level (all writes go through RPCs)'
);

select is(
  (select coalesce(array_agg(table_name || '.' || column_name order by table_name, column_name), '{}')
     from information_schema.column_privileges
    where table_schema in ('public', 'authz', 'internal')
      and grantee = 'authenticated'
      and privilege_type in ('INSERT', 'UPDATE', 'DELETE')),
  array['profiles.display_name'],
  'the only direct write is a user editing their own display name'
);

select is(
  (select count(*)::int from information_schema.role_table_grants
    where table_schema in ('authz', 'internal') and grantee in ('authenticated', 'anon')),
  0,
  'no API role holds privileges on tables in private schemas'
);

-- ---------------------------------------------------------------------------
-- N — schemas
-- ---------------------------------------------------------------------------
select ok(not has_schema_privilege('anon', 'authz', 'usage'), 'anon cannot use schema authz');
select ok(not has_schema_privilege('anon', 'internal', 'usage'), 'anon cannot use schema internal');
select ok(not has_schema_privilege('authenticated', 'internal', 'usage'), 'authenticated cannot use schema internal');

-- ---------------------------------------------------------------------------
-- M — every application function pins search_path
-- ---------------------------------------------------------------------------
select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where not exists (
      select 1 from unnest(coalesce(proconfig, '{}')) cfg where cfg like 'search_path=%'
    )),
  '{}'::text[],
  'every application function sets an explicit search_path'
);

select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where prosecdef
      and not exists (select 1 from unnest(proconfig) cfg where cfg = 'search_path=""')),
  '{}'::text[],
  'every SECURITY DEFINER function uses an empty search_path'
);

-- ---------------------------------------------------------------------------
-- L — function execute grants (explicit allow-lists)
-- ---------------------------------------------------------------------------
select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where has_function_privilege('anon', oid, 'execute')),
  '{}'::text[],
  'anon can execute no application function'
);

select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where schema = 'public' and has_function_privilege('authenticated', oid, 'execute')),
  array[
    'accept_facility_connection_invite(text,text,uuid,text)',
    'accept_organisation_invite(text)',
    'accept_shift_assignment(uuid)',
    'accept_shift_offer(uuid)',
    'activate_rate_version(uuid)',
    'add_agency_worker_note(uuid,text)',
    'add_shift_internal_note(uuid,text)',
    'adjust_attendance_time(uuid,attendance_event_type,timestamp with time zone,attendance_adjustment_reason,text,smallint,boolean)',
    'approve_invoice_adjustment(uuid)',
    'approve_invoice_draft(uuid)',
    'approve_payroll_adjustment(uuid)',
    'approve_payroll_batch(uuid)',
    'approve_timesheet(uuid,integer)',
    'assign_membership_role(uuid,text)',
    'assign_worker_to_shift(uuid,uuid)',
    'authorize_credential_document_access(uuid,uuid)',
    'begin_credential_document_upload(uuid,text,integer)',
    'cancel_payroll_adjustment(uuid,text)',
    'cancel_payroll_batch(uuid,text)',
    'cancel_shift(uuid,shift_cancellation_reason)',
    'cancel_shift_assignment(uuid,assignment_cancellation_reason)',
    'cancel_shift_offer(uuid)',
    'claim_document_scans(integer,integer)',
    'claim_recruitment_document_scans(integer,integer)',
    'clock_in_assignment(uuid,double precision,double precision,double precision,timestamp with time zone)',
    'clock_out_assignment(uuid,double precision,double precision,double precision,timestamp with time zone)',
    'complete_credential_document_upload(uuid,text,boolean)',
    'complete_document_scan(uuid,uuid,text,text,text,text)',
    'complete_recruitment_document_scan(uuid,uuid,text,text,text,text)',
    'complete_shift(uuid)',
    'create_agency_facility(uuid,text,text,text,text,text,text,text,text,text,text,text,text)',
    'create_credential(text,text,text,text,date,date)',
    'create_credential_requirement(uuid,text,date,uuid,text,boolean,integer,integer,text)',
    'create_credential_version(uuid,date,date)',
    'create_custom_credential_type(uuid,text,credential_category,boolean,boolean,boolean,boolean,credential_jurisdiction_rule,integer,text)',
    'create_facility_location(uuid,text,text,text,text,text)',
    'create_facility_relationship(uuid)',
    'create_invoice_adjustment(uuid,uuid)',
    'create_invoice_adjustment_export(uuid,text)',
    'create_invoice_draft(uuid,uuid,date,text)',
    'create_invoice_export(uuid,text)',
    'create_organisation(organisation_type,text,text)',
    'create_organisation_invite(uuid,text,text)',
    'create_overtime_policy(uuid,pricing_side,overtime_mode,date,integer,integer,integer)',
    'create_payroll_adjustment(uuid)',
    'create_payroll_adjustment_export(uuid)',
    'create_payroll_batch(uuid,date,text)',
    'create_payroll_export(uuid)',
    'create_rate_card(uuid,text,uuid,shift_classification)',
    'create_rate_version(uuid,text,bigint,bigint,date,date)',
    'create_rounding_policy(uuid,rounding_mode,date,smallint)',
    'create_shift(uuid,uuid,text,date,time without time zone,time without time zone,integer,text,text,boolean)',
    'decline_shift_assignment(uuid)',
    'decline_shift_offer(uuid)',
    'discard_rate_version(uuid)',
    'document_scan_health()',
    'download_financial_export(uuid)',
    'end_break_assignment(uuid)',
    'evaluate_worker_compliance(uuid,uuid,date)',
    'facility_decide_timesheet_entry(uuid,integer,boolean,timesheet_dispute_reason,text)',
    'financial_reconciliation(uuid,text)',
    'get_agency_financial_settings(uuid)',
    'get_invoice_adjustment(uuid)',
    'get_invoice_draft(uuid)',
    'get_organisation_currency(uuid)',
    'get_payroll_adjustment(uuid)',
    'get_payroll_batch(uuid)',
    'get_priced_timesheet(uuid)',
    'get_thread(uuid)',
    'get_timesheet(uuid)',
    'invite_facility_connection(uuid,text,text)',
    'list_agency_attendance(uuid,date,date,uuid)',
    'list_agency_shifts(uuid,shift_status,uuid,date,date)',
    'list_agency_shifts_page(uuid,shift_status,uuid,date,date,integer,timestamp with time zone,uuid)',
    'list_agency_timesheets(uuid,date,timesheet_status)',
    'list_agency_worker_credentials(uuid)',
    'list_assignment_issues(uuid,uuid)',
    'list_assignment_readiness(uuid,uuid,timestamp with time zone,timestamp with time zone)',
    'list_attendance_history(uuid)',
    'list_attendance_location_evidence(uuid)',
    'list_billable_work(uuid)',
    'list_custom_credential_types(uuid)',
    'list_facility_connection_invites(uuid)',
    'list_facility_coverage(uuid,date,date)',
    'list_facility_request_options(uuid)',
    'list_facility_shift_assignments(uuid)',
    'list_facility_shift_attendance(uuid)',
    'list_facility_shifts(uuid,uuid)',
    'list_facility_shifts_page(uuid,integer,timestamp with time zone,uuid)',
    'list_facility_timesheet_entries(uuid)',
    'list_financial_exports(text,uuid)',
    'list_geofence_readiness(uuid)',
    'list_invoice_adjustment_candidates(uuid)',
    'list_invoice_adjustment_history(uuid)',
    'list_invoice_adjustment_lines(uuid)',
    'list_invoice_adjustments(uuid)',
    'list_invoice_draft_history(uuid)',
    'list_invoice_draft_lines(uuid)',
    'list_invoice_drafts(uuid,invoice_draft_status)',
    'list_invoice_issues(uuid)',
    'list_location_evidence_holds(uuid)',
    'list_my_additional_business_requests()',
    'list_my_attendance(uuid)',
    'list_my_shift_assignments(uuid)',
    'list_my_shift_offers(uuid)',
    'list_my_threads(uuid,boolean,integer)',
    'list_my_timesheets(uuid)',
    'list_notification_deliveries(uuid,boolean,integer)',
    'list_organisation_invites(uuid)',
    'list_partner_agency_relationships(uuid)',
    'list_payroll_adjustment_candidates(uuid)',
    'list_payroll_adjustment_history(uuid)',
    'list_payroll_adjustment_lines(uuid)',
    'list_payroll_adjustments(uuid)',
    'list_payroll_batch_history(uuid)',
    'list_payroll_batch_lines(uuid)',
    'list_payroll_batch_workers(uuid)',
    'list_payroll_batches(uuid,payroll_batch_status)',
    'list_payroll_issues(uuid)',
    'list_payroll_work(uuid)',
    'list_priced_timesheet_lines(uuid)',
    'list_pricing_queue(uuid,text,date,uuid,integer)',
    'list_rate_cards(uuid,timestamp with time zone,uuid,integer)',
    'list_relationship_affected_shifts(uuid)',
    'list_shared_worker_compliance(uuid)',
    'list_shift_candidates(uuid)',
    'list_shift_candidates_page(uuid,boolean,integer,text,uuid)',
    'list_thread_messages(uuid,timestamp with time zone,uuid,integer)',
    'list_timesheet_entries(uuid)',
    'list_timesheet_history(uuid)',
    'lock_invoice_adjustment(uuid)',
    'lock_invoice_draft(uuid)',
    'lock_payroll_adjustment(uuid)',
    'lock_payroll_batch(uuid)',
    'mark_thread_read(uuid)',
    'my_business_ownership()',
    'my_capabilities(uuid)',
    'offer_shift_to_workers(uuid,uuid[],integer)',
    'open_facility_thread(uuid,uuid)',
    'open_shift(uuid)',
    'open_worker_thread(uuid,uuid)',
    'place_location_evidence_hold(uuid,text)',
    'platform_create_organisation(organisation_type,text,text,text)',
    'platform_decline_business_request(uuid,text)',
    'platform_fulfil_business_request(uuid,customer_account_status,text,text,date)',
    'platform_get_customer(uuid)',
    'platform_get_overview()',
    'platform_get_system_health()',
    'platform_link_agency_facility(uuid,uuid)',
    'platform_list_activity(integer,timestamp with time zone)',
    'platform_list_admins()',
    'platform_list_agency_facility_records(uuid)',
    'platform_list_business_requests()',
    'platform_list_connection_invites(uuid)',
    'platform_list_customers()',
    'platform_list_organisations()',
    'platform_list_plans()',
    'platform_save_customer_account(uuid,customer_account_status,text,text,text,text,date,date,boolean)',
    'platform_save_plan(text,text,text,integer,text,integer,integer)',
    'platform_set_organisation_lifecycle(uuid,organisation_status,text)',
    'platform_set_organisation_status(uuid,organisation_status)',
    'platform_set_profile_status(uuid,profile_status)',
    'preview_facility_connection_invite(text)',
    'preview_organisation_invite(text)',
    'price_timesheet(uuid,integer)',
    'rebuild_timesheet(uuid)',
    'recheck_shift_readiness(uuid)',
    'record_credential_verification(uuid,uuid,verification_outcome,verification_rejection_reason,uuid)',
    'record_facility_connection_delivery(uuid,invite_delivery_status,text,text)',
    'record_my_authenticator_change(text)',
    'record_organisation_invite_delivery(uuid,invite_delivery_status,text,text,text)',
    'recruitment_add_note(uuid,text)',
    'recruitment_anonymise_application(uuid)',
    'recruitment_assign_recruiter(uuid,uuid)',
    'recruitment_authorize_document_access(uuid)',
    'recruitment_confirm_page_publication(uuid,boolean,integer)',
    'recruitment_document_scan_health()',
    'recruitment_ensure_setup(uuid)',
    'recruitment_find_existing_worker(uuid)',
    'recruitment_get_logo(uuid)',
    'recruitment_hire_applicant(uuid,uuid)',
    'recruitment_hire_invitation_status(uuid)',
    'recruitment_intake_begin_document(text,recruitment_document_category,text,integer,text)',
    'recruitment_intake_cleanup(integer)',
    'recruitment_intake_complete_document(text,uuid,text,boolean)',
    'recruitment_intake_get_application(text)',
    'recruitment_intake_get_logo(text)',
    'recruitment_intake_get_page(text,text)',
    'recruitment_intake_remove_document(text,uuid)',
    'recruitment_intake_resend_code(text)',
    'recruitment_intake_save(text,text,jsonb)',
    'recruitment_intake_session_state(text)',
    'recruitment_intake_start(text,text,text,text,text,text)',
    'recruitment_intake_submit(text,uuid,integer,integer,boolean)',
    'recruitment_intake_verify(text,text)',
    'recruitment_list_team(uuid)',
    'recruitment_overview(uuid,date,date)',
    'recruitment_record_offer(uuid,text,recruitment_employment_type,date,text,text)',
    'recruitment_remove_logo(uuid)',
    'recruitment_resend_hire_invitation(uuid)',
    'recruitment_retention_preview(uuid)',
    'recruitment_save_form(uuid,jsonb)',
    'recruitment_save_job(uuid,uuid,text,text,text,recruitment_employment_type[],text,text,text,text,text[],numeric,numeric,text,text,date)',
    'recruitment_save_page(uuid,text,text,text,text,text,text,boolean,text)',
    'recruitment_save_retention(uuid,integer,integer)',
    'recruitment_schedule_interview(uuid,timestamp with time zone,integer,text,recruitment_interview_method,uuid,text,text,text,boolean)',
    'recruitment_set_job_status(uuid,recruitment_job_status)',
    'recruitment_set_legal_hold(uuid,boolean)',
    'recruitment_set_logo(uuid,text,integer,integer)',
    'recruitment_set_offer_status(uuid,recruitment_offer_status)',
    'recruitment_set_page_published(uuid,boolean)',
    'recruitment_transition_application(uuid,recruitment_application_status,text,boolean)',
    'recruitment_update_interview(uuid,text,timestamp with time zone,integer,text,recruitment_interview_method,text,text,text,text,boolean)',
    'recruitment_worker_begin_document_copy(uuid,uuid,uuid)',
    'recruitment_worker_confirm_details(uuid,boolean)',
    'recruitment_worker_draft_credential(uuid,integer,text,text,date,date,boolean,text)',
    'recruitment_worker_onboarding(uuid)',
    'recruitment_worker_record_document_copy(uuid,uuid,uuid)',
    'reject_timesheet(uuid,timesheet_rejection_reason,text)',
    'release_location_evidence_hold(uuid)',
    'reopen_timesheet(uuid,timesheet_reopen_reason,text)',
    'request_additional_business(text,text,text)',
    'request_attendance_correction(uuid,attendance_event_type,timestamp with time zone,attendance_correction_reason,text,smallint)',
    'resend_facility_connection_invite(uuid)',
    'resend_organisation_invite(uuid)',
    'resolve_timesheet_dispute(uuid,text)',
    'review_attendance_correction(uuid,boolean,attendance_correction_resolution,timestamp with time zone,attendance_adjustment_reason,text,boolean)',
    'review_attendance_exception(uuid,attendance_exception_status,attendance_exception_resolution)',
    'review_invoice_adjustment(uuid)',
    'review_invoice_draft(uuid)',
    'review_payroll_adjustment(uuid)',
    'review_payroll_batch(uuid)',
    'revoke_credential_share(uuid)',
    'revoke_facility_connection_invite(uuid)',
    'revoke_membership_role(uuid,text)',
    'revoke_organisation_invite(uuid)',
    'revoke_worker_compliance_share(uuid)',
    'send_message(uuid,text,uuid)',
    'set_agency_attendance_settings(uuid,integer,integer,integer,integer,integer,integer,integer)',
    'set_agency_facility_status(uuid,facility_status)',
    'set_agency_financial_settings(uuid,payroll_period_type,date,text,text)',
    'set_agency_timesheet_settings(uuid,smallint)',
    'set_agency_worker_discipline(uuid,text,boolean)',
    'set_agency_worker_status(uuid,worker_status)',
    'set_custom_credential_type_active(text,boolean)',
    'set_facility_image(uuid,text)',
    'set_facility_relationship_status(uuid,relationship_status)',
    'set_financial_maker_checker(uuid,boolean)',
    'set_geofence_policy(uuid,boolean,integer,integer,geofence_outside_policy)',
    'set_location_evidence_retention(uuid,integer)',
    'set_location_geofence(uuid,boolean,double precision,double precision,integer,integer,geofence_outside_policy)',
    'set_membership_status(uuid,membership_status)',
    'set_my_display_preferences(timezone_mode,text,text)',
    'set_organisation_currency(uuid,text)',
    'set_organisation_locale(uuid,text)',
    'set_pricing_policy_status(uuid,rate_version_status)',
    'set_shift_classification(uuid,shift_classification)',
    'set_shift_unit(uuid,text)',
    'share_credential(uuid,uuid)',
    'share_worker_compliance(uuid,uuid)',
    'start_break_assignment(uuid)',
    'submit_credential_version(uuid)',
    'submit_facility_shift_request(uuid,uuid,text,date,time without time zone,time without time zone,integer,text,text)',
    'submit_timesheet(uuid)',
    'sync_my_device_timezone(text)',
    'unread_message_count(uuid)',
    'update_agency_facility(uuid,text,text,text,text,text,text,text,text,text,text,text,text)',
    'update_agency_worker(uuid,text)',
    'update_credential_requirement(uuid,boolean,integer,integer,requirement_status,date)',
    'update_custom_credential_type(text,text,credential_category,boolean,boolean,boolean,boolean,credential_jurisdiction_rule,integer,text)',
    'update_facility_worker_context(uuid,text,text,text,text)',
    'update_rate_version_draft(uuid,text,bigint,bigint,date,date)',
    'update_shift(uuid,uuid,text,date,time without time zone,time without time zone,integer,text,text)',
    'void_invoice_adjustment(uuid,text)',
    'void_invoice_draft(uuid,text)',
    'withdraw_additional_business_request(uuid)',
    'withdraw_credential(uuid)',
    'withdraw_credential_version(uuid)',
    'worker_readiness(uuid,uuid,date)'
  ],
  'authenticated can execute exactly the approved public RPCs'
);

select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where schema = 'authz' and has_function_privilege('authenticated', oid, 'execute')),
  array[
    'authz.can_access_shared_credential(uuid,text)',
    'authz.can_delete_credential_object(text)',
    'authz.can_delete_recruitment_object(text)',
    'authz.can_read_credential_document(uuid)',
    'authz.can_read_credential_object(text)',
    'authz.can_read_facility_image(text)',
    'authz.can_read_recruitment_object(text)',
    'authz.can_read_thread(uuid)',
    'authz.can_upload_credential_object(text)',
    'authz.can_upload_recruitment_object(text)',
    'authz.can_view_profile(uuid)',
    'authz.can_write_facility_image(text)',
    'authz.current_aal()',
    'authz.current_profile_id()',
    'authz.has_active_assignment_at_facility(uuid)',
    'authz.has_capability(uuid,text)',
    'authz.has_relationship_capability(uuid,text)',
    'authz.holds_credential_of_type(text)',
    'authz.holds_document_scan_claim(uuid)',
    'authz.holds_recruitment_scan_claim(uuid)',
    'authz.is_document_scanner()',
    'authz.is_org_member(uuid)',
    'authz.is_own_active_membership(uuid)',
    'authz.is_own_active_worker(uuid)',
    'authz.is_own_membership(uuid)',
    'authz.is_platform_admin()',
    'authz.is_recruitment_intake()',
    'authz.thread_side(uuid,text)'
  ],
  'authenticated can execute exactly the approved policy helpers'
);

select is(
  (select coalesce(array_agg(signature order by signature collate "C"), '{}') from app_functions
    where schema = 'internal'
      and (has_function_privilege('authenticated', oid, 'execute')
           or has_function_privilege('service_role', oid, 'execute'))),
  '{}'::text[],
  'no API role can execute internal functions'
);

-- ---------------------------------------------------------------------------
-- 12 — storage
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::int from storage.buckets where public),
  0,
  'no storage bucket is public'
);

-- ---------------------------------------------------------------------------
-- 4 — default privileges (migration 20260929232049_security_baseline)
-- ---------------------------------------------------------------------------
create table public.__baseline_probe (id int primary key);
create sequence public.__baseline_probe_seq;
create function public.__baseline_probe_fn() returns int
  language sql as 'select 1';

select ok(
  not has_table_privilege('anon', 'public.__baseline_probe', 'select'),
  'new tables are not readable by anon by default'
);
select ok(
  not has_table_privilege('authenticated', 'public.__baseline_probe', 'select,insert,update,delete'),
  'new tables are not accessible to authenticated by default'
);
select ok(
  not has_sequence_privilege('authenticated', 'public.__baseline_probe_seq', 'usage'),
  'new sequences are not usable by authenticated by default'
);
select ok(
  not has_function_privilege('anon', 'public.__baseline_probe_fn()', 'execute'),
  'new functions are not executable by anon by default'
);
select ok(
  not has_function_privilege('authenticated', 'public.__baseline_probe_fn()', 'execute'),
  'new functions are not executable by authenticated by default'
);

select * from finish();
rollback;
