-- =============================================================================
-- record_my_authenticator_change (P0-SEC2)
--
-- The RPC only RECORDS an authenticator change made in Supabase Auth, so it
-- must refuse anything the caller's real state does not support:
--   - anonymous, AAL1, stale or missing authenticator verification;
--   - no verified authenticator, or no recently added one for 'replaced';
--   - unknown events;
--   - more than 10 changes per hour (rate limit).
-- It acts on the caller only (no target parameter), so nobody can record
-- events for another account. The audit row holds no secrets.
-- =============================================================================
begin;
\ir _helpers.psql

select plan(18);

create temp table ids as select
  pg_temp.create_user('replacer.sec2@example.test') as replacer,
  pg_temp.create_user('stale.sec2@example.test') as stale,
  pg_temp.create_user('nofactor.sec2@example.test') as nofactor,
  pg_temp.create_user('oldfactor.sec2@example.test') as oldfactor;
grant select on ids to authenticated;

-- Verified TOTP factors (inserted as the owner; secrets are placeholders).
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
select gen_random_uuid(), u, n, 'totp', 'verified', c, c, 'placeholder'
from (values
  ((select replacer from ids), 'Old device', now() - interval '90 days'),
  ((select replacer from ids), 'New device', now() - interval '1 minute'),
  ((select stale from ids), 'Device', now() - interval '1 minute'),
  ((select oldfactor from ids), 'Device', now() - interval '90 days')
) as v(u, n, c);

-- Calls the RPC as p_user with an explicit aal and TOTP verification age.
-- p_mfa_age_seconds NULL = no TOTP entry in amr (password-only session).
create function pg_temp.record_as(p_user uuid, p_aal text, p_mfa_age_seconds integer, p_event text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
  v_amr jsonb := jsonb_build_array(jsonb_build_object(
    'method', 'password', 'timestamp', floor(extract(epoch from now())) - 3600));
begin
  if p_mfa_age_seconds is not null then
    v_amr := v_amr || jsonb_build_array(jsonb_build_object(
      'method', 'totp', 'timestamp', floor(extract(epoch from now())) - p_mfa_age_seconds));
  end if;
  if p_user is null then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', p_user, 'role', 'authenticated', 'aal', p_aal, 'amr', v_amr)::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  v_result := public.record_my_authenticator_change(p_event);
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v_result;
end;
$$;

-- --- Grants ------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.record_my_authenticator_change(text)', 'execute'),
  'anon cannot execute');
select ok(has_function_privilege('authenticated', 'public.record_my_authenticator_change(text)', 'execute'),
  'authenticated can execute');

-- --- Refusals ----------------------------------------------------------------
select throws_ok(
  format($$select pg_temp.record_as(null, null, null, 'authenticator_replaced')$$),
  '42501', null, 'anonymous caller refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal1', null, 'authenticator_replaced')$$, (select replacer from ids)),
  'CH402', null, 'AAL1 session refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', null, 'authenticator_replaced')$$, (select replacer from ids)),
  'CH402', null, 'AAL2 claim without a TOTP verification refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 3600, 'authenticator_replaced')$$, (select stale from ids)),
  'CH402', null, 'verification older than 15 minutes refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'authenticator_replaced')$$, (select nofactor from ids)),
  'CH409', null, 'no verified authenticator: refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'authenticator_replaced')$$, (select oldfactor from ids)),
  'CH409', null, 'replaced without a recently added authenticator: refused');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'factor_deleted')$$, (select replacer from ids)),
  'CH400', null, 'unknown event refused');
select is(
  (select count(*)::int from public.audit_events
   where action like 'account.authenticator%'
     and target_id in (select unnest(array[replacer, stale, nofactor, oldfactor]) from ids)),
  0, 'refusals record nothing');

-- --- Success -----------------------------------------------------------------
select is(
  pg_temp.record_as((select replacer from ids), 'aal2', 30, 'authenticator_replaced') ->> 'display_name',
  'replacer.sec2', 'replacement recorded; returns the caller''s display name only');
select is(
  (select count(*)::int from public.audit_events
   where action = 'account.authenticator_replaced'
     and actor_profile_id = (select replacer from ids)
     and target_id = (select replacer from ids)
     and organisation_id is null
     and actor_aal = 'aal2'),
  1, 'audit event: actor = target = caller, no organisation, AAL2');
select is(
  (select metadata from public.audit_events
   where action = 'account.authenticator_replaced' and target_id = (select replacer from ids)),
  '{"verified_authenticators": 2}'::jsonb, 'audit metadata holds only the authenticator count');
select ok(
  (select metadata::text !~* '(secret|placeholder|otpauth|qr)' from public.audit_events
   where action = 'account.authenticator_replaced' and target_id = (select replacer from ids)),
  'audit metadata holds no secret material');
select lives_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'authenticator_removed')$$, (select oldfactor from ids)),
  'removal recorded for an account that still has a verified authenticator');
select is(
  (select count(*)::int from public.audit_events
   where action = 'account.authenticator_removed' and target_id = (select oldfactor from ids)),
  1, 'removal audit event recorded for the caller');

-- --- Rate limit: 10 per hour per account --------------------------------------
select lives_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'authenticator_removed') from generate_series(1, 9)$$,
    (select oldfactor from ids)),
  'up to 10 changes per hour allowed');
select throws_ok(
  format($$select pg_temp.record_as(%L, 'aal2', 30, 'authenticator_removed')$$, (select oldfactor from ids)),
  'CH429', null, 'the 11th change in an hour is rate-limited');

select * from finish();
rollback;
