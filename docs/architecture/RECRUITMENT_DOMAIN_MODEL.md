# Recruitment domain model

Stage: P0-E9-4A.3. Recruitment is a module **inside the agency
organisation**. It has no organisation, commercial account or subscription
of its own. Security and retention are covered in
[RECRUITMENT_DATA_PROTECTION.md](../security/RECRUITMENT_DATA_PROTECTION.md).

## Layers

| Layer                                                                                                                        | Where                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Vocabulary (enums, capabilities, notification events)                                                                        | `supabase/migrations/20261020100000_recruitment_vocabulary.sql`                                                    |
| Tables, triggers, RLS, Storage bucket and policies                                                                           | `20261020100100_recruitment_tables.sql`                                                                            |
| Public intake boundary (intake principal, sessions, codes, drafts, uploads, submission, cleanup)                             | `20261020100200_recruitment_intake.sql`                                                                            |
| Staff RPCs (page, form, openings, pipeline, interviews, offers, hire, retention, overview, scanning, notification templates) | `20261020100300_recruitment_rpcs.sql`                                                                              |
| Domain constants and pure rules                                                                                              | `src/lib/domain/recruitment.ts`                                                                                    |
| Server actions and queries                                                                                                   | `src/features/recruitment/` (`actions.ts`, `queries.ts`, `intake-actions.ts`, `intake-session.ts`)                 |
| Intake client (server-only, in-memory session)                                                                               | `src/lib/supabase/intake.ts`                                                                                       |
| QR encoder (local, no dependency)                                                                                            | `src/lib/qr/`                                                                                                      |
| Public routes                                                                                                                | `src/app/apply/[agencySlug]/`, `src/app/apply/[agencySlug]/[jobSlug]/`                                             |
| Workspace routes                                                                                                             | `src/app/app/organisations/[organisationId]/(workspace)/recruitment/`                                              |
| Internal jobs                                                                                                                | `/api/internal/documents/scan` (also scans recruitment files), `/api/internal/recruitment/cleanup` (not scheduled) |

## Entities

````
organisations (agency)
 └─ recruitment_pages            1:1. Public slug, branding, privacy notice, retention, published flag
     └─ recruitment_page_logos   0..1 (R1). Re-encoded PNG bytes + width/height/sha256; served only via RPCs
 └─ recruitment_form_versions    append-only. Version n+1 on every save; applications pin their version
 └─ recruitment_job_openings     draft → published ⇄ closed → archived
 └─ recruitment_applications     draft (applicant only) → pipeline
     ├─ recruitment_application_events     append-only history (status, assignment, notes, hire, anonymise)
     ├─ recruitment_notes                  staff-only
     ├─ recruitment_interviews             scheduled / rescheduled / completed / cancelled / no-show; schedule_version
     ├─ recruitment_offers                 conditional offers; one open offer per application
     ├─ recruitment_application_documents  private Storage objects plus scan state
     └─ recruitment_onboarding_transfers   (R1) provenance: declared credential → draft, document → evidence copy
internal.recruitment_application_sessions   hashed tokens and codes (no API access)
internal.recruitment_document_scan_queue    scanner work queue
internal.recruitment_intake_principals      registry of server identities
internal.recruitment_document_reuse_grants  (R1) five-minute, one-file read grants for a hired worker```

Every child row carries `organisation_id` and uses composite foreign keys
`(id, organisation_id)`, so a row can never point across agencies.
Application references are `APP-` followed by 8 Crockford base-32
characters. A unique index allows one draft per agency, email and opening.

## Application pipeline

````

new → under_review → shortlisted → interview → conditional_offer → hired
↘──────────────↘───────────↘───────────↘──→ rejected | withdrawn
rejected | withdrawn → under_review (reopen; a reason is required)

```

- Transitions are explicit. A database trigger enforces them. The
  TypeScript map (`nextStatuses`) only drives the UI.
- `hired` is reachable only through `recruitment_hire_applicant`, from
  `shortlisted`, `interview` or `conditional_offer`.
- Each transition records the actor, any reason, and whether the applicant
  was notified. A rejection email is sent only when the recruiter chooses
  to notify.
- Once an application is submitted, its form version is frozen.

## Hire and onboard

`recruitment_hire_applicant(application, link_worker?)` takes a row lock and
requires AAL2. It returns one of four outcomes:

| Outcome             | Meaning                                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invited`           | An invitation for the healthcare worker role was created through the existing service. The one-time link is shown to the recruiter, as for any worker invitation. |
| `existing_worker`   | A worker or member with this email already exists. The recruiter can "Hire and link" instead. Nothing is duplicated.                                              |
| `linked`            | The application was linked to the existing worker.                                                                                                                |
| `already_converted` | Hire is idempotent: a repeat returns the recorded conversion.                                                                                                     |

The worker record is created only when the invitation is accepted, and it
starts in `onboarding`. The recruiter sees the invitation's status through
`recruitment_hire_invitation_status`. `organisation_invites` has no table
policies. The invitation can be resent with
`recruitment_resend_hire_invitation`.

## Hiring authority (R1)

Final hiring (`recruitment.hire`) is held by `agency.admin`,
`agency.operations_manager` and the add-on role `agency.hiring_authority`
(view + hire). `agency.recruiter` no longer holds it. Delegation reuses the
existing role model: one more role on the recruiter's membership, assigned
with `assign_membership_role`. No per-person permission table or new engine
was added.

## Onboarding continuity (R1)

```

hire ─► invitation ─► accept (verified account, same email)
└─ link trigger: converted_worker_id, discipline, start_date (only if empty)
worker ─► /my-onboarding ─► recruitment_worker_onboarding (own, hired, same agency, current record)
├─ confirm details (name only on explicit choice)
├─ draft credential (create_credential + share_credential, unverified)
└─ copy document (5-min grant → server re-upload → normal evidence flow → new scan)

```

None of these steps verifies, submits or activates anything. Agency
verification, worker activation and assignment eligibility are unchanged.

## Retention preview (R1)

`recruitment_retention_preview(agency)` returns aggregate counts for the
retention manager (AAL2) and changes nothing. See
`docs/security/RECRUITMENT_DATA_PROTECTION.md` §9.

## Custom question safeguards (R1)

`recruitment_save_form` refuses a definition whose question label, help or
options ask for a prohibited identifier (`internal.recruitment_prohibited_request`,
CHK11). Earlier versions are append-only and untouched. The builder mirrors
the check (`src/lib/domain/recruitment-questions.ts`, kept in parity by the
integration suite) and adds advisory wording warnings.

## Notifications

Applicant and recruiter emails go through the existing outbox
(`internal.notification_outbox`) and the existing Resend dispatcher.

- **Applicant audience** (the verified application email):
  - application received;
  - interview scheduled, rescheduled or cancelled;
  - applicant update (rejection, if the recruiter chose to notify).
- **Agency audience** (holders of `recruitment.applications.manage`): new
  application.
- Templates are built in `internal.recruitment_notification_template`.
  Applicant templates never include internal notes or `/app` links.
- The verification code is not sent through the outbox: the server sends it
  directly, after commit, through the same email sender.

## Commercial entitlement hook (future)

The module is gated only by capabilities today. There is no applicant
limit, and it is not marked free or paid anywhere. When subscriptions
enforce modules, put the check in one place:

- **Where:**
  - `recruitment_ensure_setup` (enabling recruitment);
  - `recruitment_set_page_published(…, true)` (going live);
  - `recruitment_intake_get_page` (serving the page).
- **What:** call a single `internal.organisation_has_entitlement(org,
'recruitment')` that reads the existing commercial account
  (`customer_accounts`).
- **Behaviour when not entitled:**
  - existing data is kept and stays readable to staff;
  - publishing is refused with a clear message;
  - the public page shows "not available".

Nothing in this phase creates commercial accounts, plans or payment
integration.
```
