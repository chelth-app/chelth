-- =============================================================================
-- Migration: credential_types_policy_cost (P0-E9-4A.3-R2)
--
-- Defect: the credential_types SELECT policy tested "the caller holds a
-- credential of this type" with a plain subquery on public.credentials. That
-- subquery runs under the credentials RLS policy, which Postgres must apply
-- BEFORE the subquery's own `profile_id = auth.uid()` filter. So
-- authz.can_access_shared_credential() ran once for every credential row on
-- the platform, across all tenants:
--   - about 600 ms for 861 rows at idle, measured with EXPLAIN ANALYZE;
--   - the cost grows with total platform credentials, not with the caller's
--     data;
--   - every shift detail page reads credential_types, so under load that
--     page streamed for seconds.
--
-- Fix: the same check runs in a SECURITY DEFINER helper that reads the
-- caller's own credentials through credentials_profile_idx
-- (profile_id, credential_type_key).
--
-- Visibility is unchanged:
--   - the old subquery already required c.profile_id = auth.uid();
--   - a caller's own credentials always pass credentials RLS
--     (profile_id = auth.uid() is its first branch);
--   - so "visible own credentials of type K" and "own credentials of type K"
--     are the same set.
--
-- Verified by: supabase/tests/security/310_custom_credential_types.test.sql
-- (visibility) and 380_credential_types_policy_cost.test.sql (plan shape and
-- equivalence).
-- =============================================================================

create function authz.holds_credential_of_type(p_credential_type_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.credentials c
    where c.profile_id = auth.uid()
      and c.credential_type_key = p_credential_type_key
  )
$$;

revoke all on function authz.holds_credential_of_type(text) from public, anon;
grant execute on function authz.holds_credential_of_type(text) to authenticated;

drop policy credential_types_select on public.credential_types;
create policy credential_types_select on public.credential_types
  for select to authenticated
  using (
    owner_organisation_id is null
    or authz.is_org_member(owner_organisation_id)
    or authz.holds_credential_of_type(key)
  );
