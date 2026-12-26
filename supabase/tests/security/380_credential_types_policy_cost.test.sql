-- =============================================================================
-- credential_types SELECT policy: cost and equivalence (P0-E9-4A.3-R2)
--
-- Regression for 20261028100000_credential_types_policy_cost:
--   - the "holds a credential of this type" branch no longer runs a subquery
--     under the credentials RLS policy. That subquery evaluated
--     authz.can_access_shared_credential() for every credential on the
--     platform on each read.
--   - visibility is unchanged.
-- Visibility under tenancy is also covered by 310_custom_credential_types.
-- =============================================================================
begin;
\ir _helpers.psql

select plan(14);

create temp table ids as select
  pg_temp.create_user('alice.r2@example.test') as alice,    -- Alpha owner
  pg_temp.create_user('bob.r2@example.test') as bob,        -- Beta owner
  pg_temp.create_user('wanda.r2@example.test') as wanda,    -- holds a credential of Alpha's custom type
  pg_temp.create_user('nobody.r2@example.test') as nobody;  -- no membership, no credential
grant select on ids to authenticated;

create temp table orgs as select
  pg_temp.create_org_as((select alice from ids), 'Alpha R2 Staffing', 'alpha-r2-staffing') as alpha,
  pg_temp.create_org_as((select bob from ids), 'Beta R2 Staffing', 'beta-r2-staffing') as beta;
grant select on orgs to authenticated;

create temp table ct as select pg_temp.scalar_as((select alice from ids), 'aal2', format(
  'select public.create_custom_credential_type(%L, %L, ''training'', true, true, true, false)',
  (select alpha from orgs), 'R2 Bariatric Handling')) as alpha_type;
grant select on ct to authenticated;

-- Arrange: Wanda holds a credential of Alpha's custom type (she is not, or no
-- longer, an Alpha member). Background credentials from other people make
-- the old per-row cost visible in the plan.
insert into public.credentials (profile_id, credential_type_key, issuing_authority)
values ((select wanda from ids), (select alpha_type from ct), 'Alpha training');
insert into public.credentials (profile_id, credential_type_key, issuing_authority)
select pg_temp.create_user(format('bg%s.r2@example.test', g)), 'bls_certification', 'Board'
from generate_series(1, 25) g;

create function pg_temp.plan_as(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v_plan text := '';
  r record;
begin
  perform pg_temp.become(p_user, 'aal1');
  for r in execute 'explain (verbose, costs off) ' || p_sql loop
    v_plan := v_plan || r."QUERY PLAN" || E'\n';
  end loop;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v_plan;
end;
$$;

-- ---------------------------------------------------------------------------
-- Helper shape and grants
-- ---------------------------------------------------------------------------
select ok((select prosecdef from pg_proc where oid = 'authz.holds_credential_of_type(text)'::regprocedure),
  'helper is SECURITY DEFINER');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid = 'authz.holds_credential_of_type(text)'::regprocedure),
  'helper pins an empty search_path');
select ok(not has_function_privilege('anon', 'authz.holds_credential_of_type(text)', 'execute'),
  'anon cannot execute the helper');

-- ---------------------------------------------------------------------------
-- Policy and plan shape
-- ---------------------------------------------------------------------------
select ok((select qual from pg_policies where tablename = 'credential_types' and policyname = 'credential_types_select')
           ~ 'holds_credential_of_type'
       and (select qual from pg_policies where tablename = 'credential_types' and policyname = 'credential_types_select')
           !~ 'credentials c',
  'policy uses the helper, not an RLS-subject subquery on credentials');
select ok(pg_temp.plan_as((select wanda from ids), 'select key, name from public.credential_types')
          !~ 'can_access_shared_credential',
  'reading credential_types no longer evaluates credential sharing per platform credential');
select ok(pg_temp.plan_as((select wanda from ids), 'select key, name from public.credential_types')
          !~ 'Seq Scan on public\.credentials',
  'reading credential_types no longer scans every credential');

-- ---------------------------------------------------------------------------
-- Equivalence: same visibility as before
-- ---------------------------------------------------------------------------
select is(pg_temp.count_as((select alice from ids), 'aal1',
  format('select 1 from public.credential_types where key = %L', (select alpha_type from ct))), 1,
  'the owning agency member sees its custom type');
select is(pg_temp.count_as((select bob from ids), 'aal1',
  format('select 1 from public.credential_types where key = %L', (select alpha_type from ct))), 0,
  'another agency never sees it');
select is(pg_temp.count_as((select wanda from ids), 'aal1',
  format('select 1 from public.credential_types where key = %L', (select alpha_type from ct))), 1,
  'a person holding a credential of that type still sees it (renders their credential)');
select is(pg_temp.count_as((select nobody from ids), 'aal1',
  format('select 1 from public.credential_types where key = %L', (select alpha_type from ct))), 0,
  'a person without membership or credential does not see it');
select is(pg_temp.count_as((select nobody from ids), 'aal1',
  'select 1 from public.credential_types where owner_organisation_id is null'),
  (select count(*)::int from public.credential_types where owner_organisation_id is null),
  'every authenticated person still sees all standard types');
select ok(not has_table_privilege('anon', 'public.credential_types', 'select'),
  'anonymous callers cannot read credential types');

-- The helper answers only for the caller's own credentials.
select is(pg_temp.scalar_as((select wanda from ids), 'aal1',
  format('select authz.holds_credential_of_type(%L)', (select alpha_type from ct))), 'true',
  'helper: true for the caller''s own credential type');
select is(pg_temp.scalar_as((select bob from ids), 'aal1',
  format('select authz.holds_credential_of_type(%L)', (select alpha_type from ct))), 'false',
  'helper: false for another person''s credential type (no probing of others)');

select * from finish();
rollback;
