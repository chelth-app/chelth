# Recruitment data protection

Stage: P0-E9-4A.3. Scope: applicant personal data collected through an
agency's public application page, from the first keystroke to deletion.

Related: [RECRUITMENT_DOMAIN_MODEL.md](../architecture/RECRUITMENT_DOMAIN_MODEL.md),
[DOCUMENT_STORAGE_MODEL.md](DOCUMENT_STORAGE_MODEL.md),
[SECURITY_INVARIANTS.md](SECURITY_INVARIANTS.md).
Verified by `supabase/tests/security/360_recruitment.test.sql`,
`tests/integration/recruitment.test.ts` and `tests/e2e/recruitment.spec.ts`.

## 1. Controller and processor

The **agency** decides to recruit, sets the form and the privacy notice,
and reviews applications. Chelth processes applicant data on the agency's
behalf. Every applicant record belongs to exactly one agency organisation
and is never shared with facilities, other agencies or platform
administrators.

## 2. The public boundary

The public page is the only Chelth surface used by people with no account.
It is treated as a high-risk boundary.

- Nothing is granted to `anon`. Anonymous visitors cannot read, insert or
  update any recruitment table or call any recruitment RPC
  (integration test: "anonymous visitors read and write no recruitment table").
- The Next.js server calls the database as the **intake principal**. This is
  a dedicated Auth identity whose application profile is suspended, so it
  holds no tenant capability. It is registered in
  `internal.recruitment_intake_principals`. Its credentials
  (`RECRUITMENT_INTAKE_EMAIL` / `RECRUITMENT_INTAKE_PASSWORD`) exist only in
  server configuration and never in the browser bundle
  (`npm run check:bundle`). No service-role key is used.
- Every `recruitment_intake_*` RPC refuses any caller that is not an active
  intake principal (CH403), including ordinary signed-in users.
- The agency is always derived from the public slug on the server. A client
  cannot direct an application to another agency or to an unpublished
  opening.
- Only published pages of active agencies are served. An unknown,
  unpublished or suspended page returns the same "not available" page, so
  existence is not disclosed.

## 3. Ownership proof and sessions

- The applicant gives a name and email. A 6-digit code is emailed to them.
  Until the code is verified, the session can read and write nothing.
- Session tokens are 256-bit random values held in an HttpOnly, SameSite=Lax
  cookie that is Secure outside local development. The database stores only
  their SHA-256 hash. Unverified sessions expire after 30 minutes and
  verified ones after 24 hours.
- Codes are stored only as hashes and expire after 15 minutes. Each session
  allows 5 attempts and each application 5 sends per day.
- Starting always returns the same response, so there is no account or
  applicant enumeration. An existing draft for the same email and agency is
  resumed and never disclosed.
- Throttles:
  - 20 starts per client per hour (hashed address);
  - 500 per agency per hour;
  - 8 per email per agency per day;
  - 30 uploads per application per day.
- Bot heuristics: a hidden honeypot field and a signed minimum form-fill
  time. Both get the normal-looking response, and nothing is created or sent.
- Drafts live only in the database, scoped to the verified session. Nothing
  sensitive is written to `localStorage` or `sessionStorage`.
- Submission is idempotent through a submission key and a one-way
  draft → new transition. A replay returns the original reference.

## 4. What is collected, and what is not

The default form asks for contact details, the role and discipline,
experience, education and employment history, self-declared
licences/certifications, availability, references, documents and
agency-defined questions. Each section can be set to off, optional or
required. Name, email, city, country, role and years of experience are
always asked.

Not collected by default, and not offered as a configurable field:

- SSN, National Insurance number, passport or immigration documents;
- bank or payment details;
- date of birth or age;
- race, ethnicity, religion, marital status, pregnancy, disability or other
  protected characteristics.

"Reason for leaving" is never required. Agency custom questions (at most 20)
are free text, single or multiple choice, yes/no, or number. The builder
states that the form never asks for the data above. Custom questions are
written by the agency, which is responsible for not using them to ask for
it. There is no automated content check (see §11).

Declared credentials are always shown as **Unverified (applicant-declared)**.
Applicant documents are never promoted to verified credentials. See §8.

## 5. Consent and notices

- The agency must publish a privacy notice before the page can be published.
  Publishing without one is refused (tested end to end).
- The applicant acknowledges the privacy notice and the declaration
  of accuracy before submitting. The application stores the privacy-notice
  version and the consent version it was submitted under.
- Every applicant email carries: "You are receiving this because you applied
  to <agency>". Applicant emails never link into the `/app` workspace.

## 6. Documents

- PDF, JPEG, PNG and DOCX only, up to 10 MB. At most 8 files per application
  and 3 per category.
- The files go to the private bucket `recruitment-documents`. There is no
  public bucket and no permanent URL.
- Upload flow:
  1. The server decides the type from the file name and the declared type.
  2. It reserves a document row and returns a signed one-time upload URL.
     The browser receives an HMAC-signed ticket that binds the document id,
     path, type and size.
  3. Completion verifies the ticket with a timing-safe compare, then
     re-downloads the object.
  4. It checks the size and magic bytes against the signed type, and
     records the SHA-256 hash.
  5. A mismatch deletes the object.
- Every file goes through the existing malware-scanning pipeline. That
  pipeline has its own queue (`internal.recruitment_document_scan_queue`),
  its own claim/complete RPCs and its own health RPC. DOCX files are
  scanned with macros disallowed.
- Staff can open only **clean** files, and only with
  `recruitment.documents.view` at AAL2. Each open is authorised by
  `recruitment_authorize_document_access`. That check writes an audit event
  and then issues a 60-second signed URL. Unscanned, quarantined, rejected
  or deleted files cannot be opened, and Storage RLS refuses them too.
- Purging objects:
  - Rejected and deleted objects are purged only by the intake principal.
    Storage RLS lets it read and delete those rows and nothing else.
  - No staff role can delete Storage objects directly.
  - Anonymisation removes an application's objects at once.
  - The cleanup job removes any leftovers.

## 6a. Agency logo (P0-E9-4A.3-R1)

- **Who:** `recruitment.publish` (Agency Admin) at AAL2. Recruiters and other
  agencies are refused (CH403).
- **Upload path:** a same-origin Route Handler
  (`/app/organisations/[id]/recruitment/sharing/logo`, POST). It checks the
  origin, streams the body with a hard cap (2 MB + form overhead), and never
  stores the original:
  1. the file is identified by its **signature** only (PNG, JPEG or WebP).
     SVG, GIF, HEIC, PDF and executables are refused before any decoder runs,
     whatever the file name or declared type;
  2. the header is read and bounded before decoding (≤ 4096 px a side,
     ≤ 16.7 MP, one frame, aspect ≤ 8:1); decoding uses a pixel limit, so a
     decompression bomb is refused rather than expanded;
  3. the decoded pixels are re-encoded to a PNG of at most 600 × 300 px.
     EXIF (including GPS), XMP, ICC and text chunks do not survive.
- **Database check:** `recruitment_set_logo` re-verifies the PNG itself
  (`internal.recruitment_png_ok`: signature, IHDR first with matching
  dimensions, a chunk allow-list of IHDR/PLTE/tRNS/pHYs/IDAT/IEND, IEND
  last, ≤ 512 KB). A direct RPC call cannot store metadata or another format
  (CHK12). Changes are rate-limited (30 a day) and audited
  (`recruitment.logo_updated` / `_removed`, with width, height and size only).
- **Storage:** the bytes live in `recruitment_page_logos` (one row per agency),
  not in a Storage bucket, so there is no object path or bucket to expose.
  The table grants staff only the metadata columns; the bytes are served
  through RPCs.
- **Public serving:** `/apply/[slug]/logo.png` reads through the intake
  principal (`recruitment_intake_get_logo`), which returns a logo only for a
  **published** page of an **active** agency. Unknown, unpublished and
  suspended are indistinguishable (404). The page carries only a 16-hex
  content version (`?v=`), never an id. Responses are `image/png`, `nosniff`,
  same-origin resource policy and a 5-minute public cache, under the
  site-wide CSP.
- The Chelth logo is unchanged; the public page shows only "Powered by" and
  the canonical mark in its footer.

## 7. Staff access

- Access is capability-based. Each capability below is held by the listed
  agency roles:

  | Capability                        | Roles that hold it                                     | AAL2 |
  | --------------------------------- | ------------------------------------------------------ | ---- |
  | `recruitment.view`                | admin, recruiter, operations manager, hiring authority |      |
  | `recruitment.applications.manage` | admin, recruiter, operations manager                   |      |
  | `recruitment.forms.manage`        | admin, recruiter, operations manager                   |      |
  | `recruitment.jobs.manage`         | admin, recruiter, operations manager                   |      |
  | `recruitment.interviews.manage`   | admin, recruiter, operations manager                   |      |
  | `recruitment.documents.view`      | admin, recruiter, operations manager                   | yes  |
  | `recruitment.hire`                | admin, operations manager, **hiring authority** (R1)   | yes  |
  | `recruitment.publish`             | admin                                                  | yes  |
  | `recruitment.retention.manage`    | admin                                                  | yes  |

  Facility roles, healthcare workers and platform administrators hold none.

- **Final hiring (P0-E9-4A.3-R1).** Recruiters review, shortlist, interview
  and record conditional offers, but no longer hire. Final hiring is held by
  Agency Admin and Operations Manager, and by anyone given the add-on role
  **Hiring Authority** (`agency.hiring_authority`: `recruitment.view` +
  `recruitment.hire` only). An admin grants it from Settings → Team ("Add
  role…") through the existing `assign_membership_role` (role.assign, role
  ceiling, no self-assignment, audited `role.assigned`). Hiring Authority is
  meant to be added to a Recruiter: hiring issues an invitation, which also
  needs `membership.invite` (held by Recruiter). The database enforces this
  (`recruitment_hire_applicant` → CH403 without `recruitment.hire`, CH402
  without AAL2); the UI only explains who can hire.

- RLS gives authenticated users SELECT only, and only within their own
  agency. Every write goes through a SECURITY DEFINER RPC that checks the
  capability and the organisation.
- Unsubmitted drafts are never visible to staff.
- Internal notes, interview notes and offer notes are staff-only. They never
  reach applicant emails or the applicant.
- Audit metadata never contains form answers, PII, documents, tokens, notes
  or payment data. It records only ids, statuses and modes.

## 8. Compliance boundary

Hiring does not make anyone eligible to work.

- "Hire and onboard" issues a **worker invitation** through the existing
  invitation service, for the healthcare worker role.
- A worker record is created only when the applicant accepts the
  invitation with a verified account. The new record starts in
  `onboarding`.
- Credentials are verified through Compliance as for any worker, and
  assignment eligibility is unchanged.
- Duplicate protection:
  - an existing worker or member with the same email is offered as
    "Hire and link", never as a second account;
  - a repeat hire returns the recorded conversion;
  - hire holds a row lock and requires AAL2.

### Onboarding continuity (P0-E9-4A.3-R1)

After accepting, the worker sees **My Onboarding** (`/my-onboarding`), reached
from the post-acceptance redirect and a My Shifts banner. It is read through
`recruitment_worker_onboarding`, which returns data only when **all** hold:
the caller is the person linked by `converted_worker_id` (never matched by
email), the application is `hired` and not anonymised, the worker record is in
the **same agency** and not terminated, and the caller is a member. Anyone
else gets nothing (null), the same as having no application.

| Collected on the application                                                   | Existing worker field                    | Transferred?                                                                            |
| ------------------------------------------------------------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------- |
| First, preferred and last name                                                 | `profiles.display_name`                  | Only if the worker chooses "Use the application name"; "Keep" changes nothing           |
| Professional role (discipline)                                                 | `agency_worker_disciplines`              | Yes, by the acceptance trigger (since 4A.3), never overwriting an existing assignment   |
| Offer expected start date                                                      | `agency_workers.start_date`              | Yes, at acceptance, only when the worker record has no start date                       |
| Declared licences/certificates                                                 | `credentials` (person-owned)             | Only as an **unverified draft**, per declaration, after the worker confirms the details |
| Clean PDF/JPEG/PNG documents                                                   | `credential_documents` (worker evidence) | Only as a **new copy**, chosen by the worker, re-verified and re-scanned                |
| Email                                                                          | `auth.users` / profile                   | Not transferred: the worker signs up with it (the invitation is bound to it)            |
| Phone, city, region, postcode, country                                         | none                                     | Not transferred: no worker field exists. Kept on the hired application                  |
| Years of experience, specialties, care settings, summary                       | none                                     | Not transferred: no worker field exists                                                 |
| Availability (types of work, days, shifts, start, travel)                      | none                                     | Not transferred: worker availability is not modelled                                    |
| Education, employment history                                                  | none                                     | Not transferred                                                                         |
| References, screening answers                                                  | none                                     | **Never** transferred                                                                   |
| Notes, interview notes/outcomes, offer conditions and notes, rejection reasons | none                                     | **Never** shown to the worker or transferred                                            |

- **Name.** `recruitment_worker_confirm_details(app, use_application_name)`
  records the confirmation and updates `display_name` only on that explicit
  choice. Audit: `{name_updated}` only.
- **Credentials.** `recruitment_worker_draft_credential` calls the normal
  `create_credential` and `share_credential` as the worker, so all type
  rules (jurisdiction, number, dates) apply. The public form collects free
  text, so the worker says which credential type a declaration is. At most
  one draft per declaration (CH409). Nothing is verified or submitted: the
  worker uploads evidence and submits, and the agency verifies as for any
  credential. Provenance: `recruitment_onboarding_transfers`.
- **Documents.** `recruitment_worker_begin_document_copy` checks the file is
  the worker's own, clean, PDF/JPEG/PNG, not already attached, and the target
  is the worker's own **draft** version (20 a day). It grants read access to
  that one object for five minutes (`internal.recruitment_document_reuse_grants`
  consulted by the Storage policy). The server downloads it as the worker,
  re-checks size and signature, uploads it through the normal evidence flow
  (new object, worker-owned path, new scan), then records provenance and
  drops the grant. The application file is untouched, and later recruitment
  retention never deletes the worker's copy.

## 9. Retention

Agency settings live on Page and sharing → Data retention. Each setting has
documented limits that the database enforces with CHECK constraints:

| Data                               | Setting                                    | Limit        | What happens                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unsubmitted drafts                 | `retention_draft_days`, default 30         | 1–90 days    | Each draft has an expiry (`draft_expires_at`), extended while the applicant is active. After expiry, `recruitment_intake_cleanup` deletes the draft and its files. |
| Abandoned uploads                  | (follows the draft)                        | —            | Pending uploads that never complete, and rejected files, are removed by cleanup.                                                                                   |
| Rejected or withdrawn applications | `retention_unsuccessful_days`, default 365 | 30–2555 days | **Recorded, not yet applied automatically.** An admin deletes the data from the applicant record (`recruitment_anonymise_application`).                            |
| Hired applicants                   | —                                          | —            | Never anonymised through recruitment. The worker record and its own retention rules take over.                                                                     |
| Legal hold                         | per application                            | —            | Blocks deletion (CHK06) until it is released.                                                                                                                      |

Anonymisation:

- **What it removes:**
  - name, email, phone and address fields;
  - professional summary, history and declared credentials;
  - references and answers;
  - notes, interview and offer notes, and transition reasons;
  - pending applicant emails;
  - all documents and their objects.
- **What it keeps:** a de-identified skeleton, so that pipeline counts
  and the audit trail stay intact:
  - status, opening, role, dates;
  - the event history without reasons.
- **Audit:** it writes `recruitment.application_deleted` with only
  `{mode: "anonymised"}`.

### Retention preview (P0-E9-4A.3-R1)

Page and sharing → **Retention preview** shows aggregate counts only, from
`recruitment_retention_preview` (`recruitment.retention.manage`, AAL2, the
caller's own agency): expired drafts, abandoned uploads, files awaiting
removal, rejected and withdrawn applications past the retention period
(legal hold excluded), legal holds (past retention and total), hired
applicants (excluded), quarantined files, and the number and stored size of
files that would be eligible for removal. No names, emails or ids are
returned. It deletes nothing and schedules nothing.

### Records with no lifecycle yet

| Record                                                     | Today                                                                        |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Hired applications and their recruitment documents         | Kept indefinitely; excluded from recruitment deletion                        |
| Worker records, credentials, credential documents          | No retention lifecycle (workforce retention covers attendance evidence only) |
| Quarantined recruitment files                              | Kept, never served, never purged                                             |
| Anonymised application skeletons and events                | Kept indefinitely (de-identified)                                            |
| Onboarding provenance (`recruitment_onboarding_transfers`) | Deleted with the application row; otherwise kept                             |

These need an owner decision (§11).

### Scheduled cleanup: not active

The cleanup endpoint is `POST /api/internal/recruitment/cleanup`. It needs
the bearer secret `RECRUITMENT_MAINTENANCE_SECRET` and returns 503 when that
secret is not configured. It is **not scheduled**. No destructive production
job runs until the owner approves it after a policy review (§11).

## 10. Applicant requests (access, correction, deletion)

There is no self-service applicant portal in this phase. Requests are
handled by the agency (the controller):

1. **Verify identity.** The request must come from the email address on the
   application. The agency replies to that address and does not act on
   details given only in the request.
2. **Access.** A user with `recruitment.view` opens the applicant record.
   The Overview, Answers, Experience and Documents tabs hold everything the
   applicant submitted. The agency provides a copy, and documents through
   the audited open.
3. **Correction.** The applicant sends corrections, and the agency records
   them as a note. Submitted answers are not edited in place, because they
   are the applicant's own submission.
4. **Deletion.**
   - Withdraw the application first if it is still active
     (Status → Withdrawn), then use Data retention → Delete applicant data.
   - A legal hold must be released first.
   - Hired applicants are workers: deletion follows the workforce process,
     not recruitment.
5. **Record** the request and its outcome outside the applicant record, for
   example in the agency's request log, because the applicant record itself
   is anonymised.

Chelth support never reads applicant data on an agency's behalf. Platform
administrators have no tenant rows.

## 11. Owner decisions before production

- Approve and schedule the cleanup job for drafts, abandoned uploads and
  leftovers, after a policy review.
- Decide whether unsuccessful-application retention should be enforced
  automatically. The proposal is a dry-run report first, then anonymisation.
- Register the production intake principal (operator procedure in the
  report) and set `APP_BASE_URL`, which the QR code and share links need.
- Custom questions (R1): the database refuses questions that ask for bank or
  card details, passwords or passcodes, Social Security/social insurance,
  National Insurance, passport, driving licence, taxpayer or alien
  registration numbers (CHK11, label, help and options). The builder also
  shows advisory warnings for wording about age, race or origin, religion,
  family, health, sex or orientation, criminal history and pay history.
  These are phrase checks, not legal review: they will miss rephrasings and
  cannot make a form compliant. Decide whether a human review step is
  needed, and whether any warning should become a block in some
  jurisdictions.
- Decide the lifecycle for hired applications and their documents, worker
  records, credentials and credential documents, and quarantined recruitment
  files (§9 "Records with no lifecycle yet").
- Decide whether to model worker contact, location, experience and
  availability fields, so that more application data could carry over (§8
  mapping). Until then it stays on the hired application only.
- Confirm the jurisdictions' recordkeeping periods, for example US EEOC/OFCCP
  recordkeeping and UK GDPR storage limitation. The limits above are
  technical bounds, not legal advice.
