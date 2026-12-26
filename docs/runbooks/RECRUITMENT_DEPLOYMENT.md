# Recruitment deployment runbook (P0-E9-4A.3 + R1, release order corrected in C1A)

For the Chelth operator who deploys recruitment to production. Each step says
whether it **reads** or **writes** production. Nothing in this runbook has
been run against production; it was prepared and rehearsed on the local stack
only.

Recruitment stays dark after deployment: no agency has a page until an admin
sets one up, and nothing is public until that admin publishes it. Without the
intake principal, `/apply/...` shows "not available".

## 0. Release order — read this first

**Merging into `main` deploys production.** The Vercel Git integration
builds and promotes every commit on `main` automatically. For example,
PR #38 was merged at 06:50:29Z on 2026-10-14 and was live in production at
06:51:42Z. The database must therefore be ready **before** the merge, never
after it.

Why the order matters: the new application's document scan worker
(`POST /api/internal/documents/scan`) runs the credential scan pass and then
a recruitment pass that calls `claim_recruitment_document_scans`. If the new
application is deployed before the recruitment migrations, that function
does not exist. Every scheduled scan run then answers 500, even though the
credential scans in that run completed. Other paths degrade safely: the
Recruitment navigation needs `recruitment.view`, which only the migrations
create, and My Shifts and the post-invitation redirect fall back on error.

The reverse is safe. The **current** production application was tested
locally against the new schema (all six migrations applied). It passed its
own full E2E suite: 384 passed, 0 failed, 14 deliberate skips, 0 did not
run (P0-E9-4A.3-C1A report §6). Its pgTAP and integration failures there
were exact-list snapshots of the old vocabulary, not behaviour failures.
That is strong local evidence, not proof against production data.

### Release sequence

Each step needs the previous one. Steps marked **owner** need an explicit
decision recorded in the release ticket.

| #   | Step                                                                                                                                                                        | Reads/writes production |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | Complete local implementation and certification (full local regression, recruitment E2E 8/8 executed).                                                                      | no                      |
| 2   | Verify Vercel **Preview** isolation: Preview must not use the production Supabase project or production secrets (Vercel → Settings → Environment Variables, Preview scope). | read (Vercel settings)  |
| 3   | Push the approved branch (normal fast-forward; never force).                                                                                                                | no                      |
| 4   | Open a pull request into `main`. Do not merge.                                                                                                                              | no                      |
| 5   | GitHub-hosted CI passes, including **"E2E certification"** with recruitment 4 + 4 passed. A local run does not count.                                                       | no                      |
| 6   | **Owner:** explicit production release approval and change window.                                                                                                          | no                      |
| 7   | Verify production migration history (§0.1). READ.                                                                                                                           | read                    |
| 8   | Take a backup and verify it (§1).                                                                                                                                           | read                    |
| 9   | Migration dry run (§2a). READ.                                                                                                                                              | read                    |
| 10  | Review the exact pending list: the six files of §2, in order, and nothing else.                                                                                             | no                      |
| 11  | **Owner:** apply only the separately approved migrations (§2b). WRITE.                                                                                                      | **write**               |
| 12  | Post-migration checks: schema and credential compatibility (§0.2). READ.                                                                                                    | read                    |
| 13  | Intake principal (§3) and server-only Vercel **Production** variables (§4), set before the merge so the merge deployment starts with them. WRITE.                           | **write**               |
| 14  | **Owner:** merge the approved pull request.                                                                                                                                 | **write** (deploys)     |
| 15  | Verify the automatic Vercel production deployment (§0.3).                                                                                                                   | read                    |
| 16  | Controlled production smoke test with fictional data (§5).                                                                                                                  | write (test agency)     |
| 17  | **Owner:** explicitly approve live applicant intake. Until then no customer page is published.                                                                              | no                      |

Automatic retention cleanup stays **disabled** throughout: do not schedule
`POST /api/internal/recruitment/cleanup`, and leave
`RECRUITMENT_MAINTENANCE_SECRET` unset until a retention policy is approved.

### Prerequisites

- [ ] The owner decisions in `docs/security/RECRUITMENT_DATA_PROTECTION.md`
      §11 are recorded (at minimum: the cleanup job stays unscheduled, and
      the custom-question safeguards are accepted as advisory, not legal
      review).
- [ ] Email delivery (`EMAIL_PROVIDER=resend`) and malware scanning
      (`MALWARE_SCAN_PROVIDER=cloudmersive`) already work in production for
      credentials. Recruitment reuses both.
- [ ] Production has `APP_BASE_URL` (https) and the existing scanner and
      notification variables. Recruitment adds only the variables in §4.
- [ ] The person running steps 7–13 has production database access through
      the Supabase CLI link, and the password manager entry for the intake
      identity.

### 0.1 Pre-deployment checks — READ

The repository shows six new migration files compared with `main`. That
does **not** prove the production database already has every earlier
migration. Verify it:

```sh
supabase migration list --linked
```

- Every migration up to and including
  `20261014100000_additional_business.sql` must show as applied remotely.
  Also confirm `20261012100000_platform_control_plane.sql` and
  `20261013100000_facility_connection_invites.sql`.
- The six recruitment files (§2) must show as **not** applied.
- If any earlier migration is missing, or any recruitment migration is
  already applied: **stop** (see "Stop immediately" below).

### 0.2 Post-migration checks — READ

```sql
-- credential_types visibility now uses the helper (migration #6)
select pg_get_expr(polqual, polrelid) from pg_policy
 where polname = 'credential_types_select';            -- mentions authz.holds_credential_of_type
-- the recruitment scan queue and the functions the new scan worker calls exist
select to_regclass('internal.recruitment_document_scan_queue');      -- not null
select proname from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('claim_recruitment_document_scans',
                   'complete_recruitment_document_scan',
                   'recruitment_document_scan_health');            -- three rows
-- nothing is scheduled for recruitment cleanup
select jobname from cron.job where command ilike '%recruitment%';   -- no rows
```

Then, with the **current** application still live, sign in as an operator
test account and confirm that credential types and credential records still
load, a credential document still opens, and the shift detail page loads.

### 0.3 After the merge — READ

- Vercel shows the production deployment for the merge commit as Ready, and
  `GET /api/health` answers.
- The next scheduled document scan run answers 200 (scan worker logs), not 500.
- `/apply/does-not-exist` shows "This application page is not available".

### Credential secrecy

- The intake password and maintenance secret live only in the password
  manager and in Vercel Production variables. Never put them in chat,
  tickets, the repository, screenshots or logs.
- The intake identity is a dedicated address the team controls, never a
  person's address. It is not a service-role key.
- CI uses its own throwaway, runner-local intake identity
  (`scripts/ci-recruitment-intake.mjs`). It is unrelated to production and
  needs no GitHub secret.

### Controlled fictional applicant testing

Production smoke tests (§5) use an operator-owned test agency and fictional
applicants only. Use team-controlled email addresses and fictional names.
Upload small synthetic documents only, never real résumés or identity
documents. Delete the test applicant data and unpublish the page when done.
No real applicant data is entered before step 17.

### Stop immediately if

- the dry run lists anything other than the six files of §2, in order;
- `migration list --linked` shows any earlier migration as missing;
- a migration errors, or the post-migration checks of §0.2 fail;
- credential pages fail for the current application after the migrations;
- the production deployment after the merge fails, or scan runs answer 500;
- the public route shows anything other than "not available" before a page
  is published;
- any real applicant data is entered during testing.

On a stop: do not retry blindly, and do not revert migrations. Keep the
current deployment live, record what happened, and decide with the owner
(see §7 and §8).

## 1. Backup — WRITE (local files only)

Follow `PILOT_OPERATIONS.md` §9:

1. Take a manual logical backup (roles, schema, data) into
   `~/chelth-backups/prod-recruitment-<UTC timestamp>/`, permissions `700`.
2. Record the latest applied migration: `supabase migration list --linked`
   — READ.

## 2. Migrations, in this order

| #   | File                                                   | What it does                                                                                                                               |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `20261020100000_recruitment_vocabulary.sql`            | Recruitment capabilities and their role grants, enums                                                                                      |
| 2   | `20261020100100_recruitment_tables.sql`                | Pages, form versions, openings, applications, events, notes, interviews, offers, documents; RLS; private bucket                            |
| 3   | `20261020100200_recruitment_intake.sql`                | Intake principal registry and the intake RPCs; document scan queue; cleanup                                                                |
| 4   | `20261020100300_recruitment_rpcs.sql`                  | Staff RPCs: pipeline, interviews, offers, hire, retention, overview                                                                        |
| 5   | `20261027100000_recruitment_completion.sql` (R1)       | Hiring Authority role and recruiter change; logo table and RPCs; question safeguards; retention preview; onboarding continuity             |
| 6   | `20261028100000_credential_types_policy_cost.sql` (R2) | Replaces the `credential_types` SELECT policy's credentials subquery with `authz.holds_credential_of_type`: same visibility, constant cost |

Notes on #5: it removes `recruitment.hire` from `agency.recruiter`, and it
replaces `recruitment_intake_get_page`, `recruitment_save_form`,
`authz.can_read_recruitment_object` and `internal.link_recruitment_conversion`.
That is safe because recruitment has never been used in production. If any
migration from #1–#4 was applied earlier and used, stop and ask the owner
before applying #5.

Notes on #6: it recreates the existing `credential_types_select` policy with
the same three branches and adds one SECURITY DEFINER helper. It changes no
data and can be applied independently of recruitment. Without it, every read of
`credential_types` scans all platform credentials under RLS, and the shift
detail page slows as the platform grows (P0-E9-4A.3-R2 report §3).

### 2a. Dry run — READ

```sh
supabase link --project-ref <production project ref>     # if not already linked
supabase migration list --linked                         # the six files above must show as "not applied"
supabase db push --linked --dry-run                      # lists exactly what would be applied; applies nothing
```

The dry run must list exactly the six files above, in that order, and
nothing else. If it lists anything else, stop.

### 2b. Apply — WRITE

Only with the owner's go-ahead, inside the agreed change window:

```sh
supabase db push --linked
supabase migration list --linked                         # READ: the six are now applied
```

Migrations are forward-only (`docs/architecture/DATABASE_MIGRATION_POLICY.md`
§8). If something is wrong, fix forward with a new migration (§8 below).

## 3. Intake principal — WRITE

The public application pages call the intake RPCs as one dedicated, server-held
identity. It is **not** a service-role key and holds no membership.

1. Create the identity in Supabase Auth (Dashboard → Authentication → Add user):
   - email: a dedicated address the team controls, for example
     `recruitment-intake@<your domain>`; never a person's address;
   - password: at least 24 random characters, generated by a password
     manager and stored there only;
   - mark the email as confirmed.
2. Find its user id: Authentication → Users → the new user → copy the UUID.
3. Register it in the SQL editor (it must not be a member of any
   organisation, a platform admin or a document scanner):

   ```sql
   select internal.register_recruitment_intake('<user id>', 'Production intake');
   ```

   This suspends the identity's application profile, records it in
   `internal.recruitment_intake_principals` and writes the audit event
   `recruitment.intake_registered`.

4. Check — READ:

   ```sql
   select profile_id, label, active from internal.recruitment_intake_principals;
   select status from public.profiles where id = '<user id>';     -- suspended
   ```

To revoke later: `select internal.revoke_recruitment_intake('<user id>');`

## 4. Vercel environment variables — WRITE

Production environment only. Set the values from the password manager. Never
paste them into a ticket, chat or this repository.

| Variable                         | Value                                                                                                        | Required |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------- |
| `RECRUITMENT_INTAKE_EMAIL`       | the intake identity's email (§3)                                                                             | yes      |
| `RECRUITMENT_INTAKE_PASSWORD`    | its password (≥ 24 characters)                                                                               | yes      |
| `APP_BASE_URL`                   | `https://app.chelth.com` (https; used by share links and QR)                                                 | yes      |
| `RECRUITMENT_MAINTENANCE_SECRET` | ≥ 32 random characters. Leave **unset** while cleanup is not approved: the cleanup endpoint then returns 503 | no       |

The two intake variables are set together or not at all (the server refuses
one without the other). Redeploy after setting them so the new values apply.
`sharp` is a declared dependency (image processing for logos); no other
service or paid add-on is needed.

## 5. Verification after deploy — READ (plus a reversible test page)

Use a test agency owned by the operator, not a customer.

1. **Public route closed by default.** `https://app.chelth.com/apply/does-not-exist`
   shows "This application page is not available".
2. **Setup and step-up.** As the test agency's admin: Recruitment → Set up
   recruitment (asks for the authenticator code). Page and sharing shows the
   page unpublished.
3. **Logo storage.** Upload a PNG or JPEG logo (≤ 2 MB). The preview appears.
   Uploading an SVG is refused. Remove the logo, upload it again.
4. **Publish and public page.** Add a privacy notice, publish, open the public
   link in a private window: the agency logo and name come first, "Powered
   by Chelth" is in the footer, and `…/logo.png?v=…` returns `image/png`.
5. **Email.** Start an application with a team address. The 6-digit code
   arrives by email (in production, the code is never shown on the page).
6. **Scanner.** Upload a small PDF résumé, submit. Within a few minutes the
   applicant record shows the file as "Ready" (then it opens at AAL2), or
   "Blocked" if the scanner flags it.
7. **Retention preview.** Page and sharing → Retention preview shows counts
   and the line "nothing is deleted, and no cleanup is scheduled".
8. **Hiring authority.** A Recruiter sees "Final hiring is decided by…" in
   place of the hire button; an Admin can hire.
9. **Clean up the test.** Delete the test applicant's data (Data retention →
   Delete applicant data), unpublish the page.

Do **not** schedule `POST /api/internal/recruitment/cleanup`. It stays
manual-only until the owner approves a retention policy.

## 6. What must not happen

- No public storage bucket, no permanent document URL, no service-role key in
  the app.
- No backfill of applicants or openings; no page is published for a
  customer by the operator.
- No production cleanup job, and no automatic anonymisation.

## 7. Rollback

Rollback means rolling back the **application**, never the schema. Do not
revert or drop migrations, and do not restore a backup as a routine recovery
step (§8).

- **App:** promote the previous Vercel deployment (Deployments → previous →
  Promote). The new tables and RPCs stay; the old app does not use them.
  This is the compatible direction: the previous application was tested
  locally against the new schema (§0). Two things to know. The previous
  application cannot render the six recruitment notification events, which
  only recruitment creates; unpublish recruitment pages first so none are
  produced. And it does not show the Recruitment area at all.
- **Public pages only:** remove `RECRUITMENT_INTAKE_EMAIL` and
  `RECRUITMENT_INTAKE_PASSWORD` and redeploy. Every `/apply/...` page then
  shows "not available" while staff data stays intact. Optionally revoke the
  principal (§3).
- **One agency:** its admin unpublishes the page (immediate), or removes the
  logo.
- **Hiring authority:** remove the role from the member in Settings → Team.

## 8. Fix forward

Schema problems are fixed with a new migration, not by reverting one.
Restoring the §1 backup is for data loss only, after an explicit owner
decision, because it discards every write since the backup.
