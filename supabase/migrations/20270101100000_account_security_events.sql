-- =============================================================================
-- Migration: account_security_events (P0-SEC2)
--
-- Records account-level authenticator changes in the audit trail.
--
-- Authenticators are account-level (auth.mfa_factors), not per organisation:
--   - the audit event carries no organisation_id;
--   - the notification email is sent by the server action to the account's
--     own address (notification_outbox requires an organisation).
--
-- The factor change itself happens in Supabase Auth. This RPC only RECORDS it,
-- so it refuses to record anything the caller's real state does not support:
--   - the session is AAL2 and its last authenticator verification is recent;
--   - the account still has at least one verified TOTP factor;
--   - 'authenticator_replaced': the newest verified TOTP factor is recent.
-- A per-account rate limit bounds audit rows and security emails.
--
-- No secret, QR payload, factor id or code is stored: metadata holds only the
-- remaining verified authenticator count.
--
-- Verified by: supabase/tests/security/390_account_security_events.test.sql
-- =============================================================================

create function public.record_my_authenticator_change(p_event text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_recent_seconds constant integer := 900;
  v_now_epoch double precision := extract(epoch from now());
  v_last_mfa double precision;
  v_verified integer;
  v_newest timestamptz;
  v_name text;
begin
  if v_actor is null then
    raise exception 'authentication required' using errcode = 'CH401';
  end if;

  if p_event is null or p_event not in ('authenticator_replaced', 'authenticator_removed') then
    raise exception 'unknown authenticator event' using errcode = 'CH400';
  end if;

  if authz.current_aal() <> 'aal2' then
    raise exception 'authenticator verification required' using errcode = 'CH402';
  end if;

  -- amr: [{"method": "totp", "timestamp": <epoch seconds>}, ...]
  select max((entry ->> 'timestamp')::double precision)
    into v_last_mfa
  from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) as entry
  where entry ->> 'method' = 'totp'
    and (entry ->> 'timestamp') ~ '^[0-9]+(\.[0-9]+)?$';

  if v_last_mfa is null or v_last_mfa < v_now_epoch - v_recent_seconds then
    raise exception 'recent authenticator verification required' using errcode = 'CH402';
  end if;

  select count(*), max(f.created_at)
    into v_verified, v_newest
  from auth.mfa_factors f
  where f.user_id = v_actor
    and f.factor_type = 'totp'
    and f.status = 'verified';

  if v_verified = 0 then
    raise exception 'no verified authenticator' using errcode = 'CH409';
  end if;

  if p_event = 'authenticator_replaced'
     and v_newest < now() - make_interval(secs => v_recent_seconds) then
    raise exception 'no recently added authenticator' using errcode = 'CH409';
  end if;

  if not internal.consume_rate_limit('account.authenticator:' || v_actor, 10, interval '1 hour') then
    raise exception 'too many authenticator changes' using errcode = 'CH429';
  end if;

  perform internal.record_audit_event(
    'account.' || p_event,
    null,
    'profile',
    v_actor,
    jsonb_build_object('verified_authenticators', v_verified)
  );

  select p.display_name into v_name from public.profiles p where p.id = v_actor;

  return jsonb_build_object('display_name', v_name);
end;
$$;

revoke all on function public.record_my_authenticator_change(text) from public, anon;
grant execute on function public.record_my_authenticator_change(text) to authenticated;

comment on function public.record_my_authenticator_change(text) is
  'P0-SEC2: records the caller''s own completed authenticator replacement or removal (AAL2, recent verification, state-checked, rate-limited). Stores no secrets.';
