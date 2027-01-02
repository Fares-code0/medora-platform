# Database data dictionary

> **Generated — do not edit by hand.** `npm --prefix backend run db:dictionary` against a database migrated with
> `prisma migrate deploy` (a disposable one), on PostgreSQL 19. `-- --check` exits 1 when this file is stale.
> Sources: structure from the PostgreSQL catalog; meaning from the `///` comments in `backend/prisma/schema/*.prisma`;
> tenant class and sensitivity from `docs/multi-hospital/RLS_DESIGN.md` Appendix A (#115).
>
> **⚑ definition needed (owner)** marks a table or column with no documented meaning. It is a request for the owner to
> define it (in the Prisma schema, as a `///` comment), not a gap to fill by guessing.

Migrations: 159 (latest `20270102100500_notice_hospital_from_its_row`).

| | Count |
|---|---|
| Tables | 142 |
| Columns | 1675 |
| Tables without a documented meaning | 7 |
| Columns without a documented meaning | 1471 |
| Tables missing from the RLS inventory (unclassified) | 0 |
| Enums | 80 |

## Enums

| Enum | Values |
|---|---|
| `active_status` | `active`, `inactive` |
| `activity_kind` | `profile`, `password`, `login`, `settings`, `security`, `integration`, `privacy` |
| `ai_chat_role` | `user`, `assistant` |
| `ai_context_mode` | `general`, `patient`, `record`, `labs`, `pharmacy` |
| `ai_language` | `en`, `ar` |
| `ai_message_status` | `complete`, `stopped`, `error` |
| `ai_response_length` | `concise`, `balanced`, `detailed` |
| `alert_severity` | `critical`, `warning` |
| `allergy_severity` | `mild`, `moderate`, `severe` |
| `announcement_priority` | `low`, `normal`, `high` |
| `appointment_action` | `approve`, `reject`, `cancel`, `reschedule`, `complete`, `no-show`, `created`, `nudged`, `reassigned` |
| `appointment_priority` | `low`, `normal`, `high`, `urgent` |
| `appointment_status` | `scheduled`, `confirmed`, `pending`, `completed`, `cancelled`, `rescheduled`, `no-show`, `awaiting-patient` |
| `attachment_kind` | `file`, `image` |
| `audit_category` | `authentication`, `security`, `user_action`, `admin_activity`, `system` |
| `audit_severity` | `info`, `warning`, `critical` |
| `backup_kind` | `automatic`, `manual` |
| `blood_type` | `A+`, `A-`, `B+`, `B-`, `AB+`, `AB-`, `O+`, `O-` |
| `conversation_kind` | `direct`, `group`, `announcement`, `system` |
| `date_range_key` | `today`, `week`, `month`, `quarter`, `year`, `custom` |
| `device_platform` | `windows`, `mac`, `ios`, `android`, `desktop`, `mobile`, `tablet` |
| `doctor_practice_status` | `active`, `suspended`, `vacation` |
| `doctor_verification_status` | `pending`, `verified`, `rejected`, `docs_requested` |
| `document_category` | `referral`, `consent`, `external-record`, `insurance`, `report` |
| `export_format` | `csv`, `excel`, `pdf`, `print` |
| `gender` | `female`, `male` |
| `history_event_kind` | `diagnosis`, `surgery`, `procedure`, `hospitalization`, `vaccination` |
| `holiday_kind` | `public`, `clinic` |
| `integration_id` | `google-calendar`, `outlook`, `zoom`, `teams` |
| `lab_attachment_kind` | `report`, `addendum`, `external`, `raw-data` |
| `lab_priority` | `routine`, `urgent`, `stat` |
| `lab_result_flag` | `normal`, `low`, `high`, `critical-low`, `critical-high`, `abnormal` |
| `lab_specimen_condition` | `Acceptable`, `Hemolyzed`, `Clotted`, `Insufficient volume` |
| `lab_specimen_type` | `Serum`, `Plasma`, `Whole blood`, `Urine`, `Swab`, `Tissue biopsy`, `Stool`, `Sputum`, `CSF` |
| `lab_status` | `ordered`, `collected`, `processing`, `completed`, `cancelled` |
| `lab_test_category` | `Hematology`, `Chemistry`, `Microbiology`, `Immunology`, `Pathology`, `Urinalysis`, `Hormones`, `Blood Bank` |
| `lab_timeline_kind` | `ordered`, `collected`, `received`, `processing`, `resulted`, `verified`, `cancelled` |
| `landing_page` | `overview`, `patients`, `appointments`, `labs`, `messages` |
| `login_result` | `success`, `failed` |
| `medication_category` | `Antibiotics`, `Analgesics`, `Antihypertensives`, `Antidiabetics`, `Lipid-lowering`, `Anticoagulants`, `Corticosteroids`, `Bronchodilators`, `Psychiatric`, `Gastrointestinal`, `Opioids`, `Thyroid` |
| `medication_form` | `Tablet`, `Capsule`, `Syrup`, `Injection`, `Inhaler`, `Cream`, `Drops`, `Patch` |
| `medication_route` | `Oral`, `Intravenous`, `Intramuscular`, `Subcutaneous`, `Topical`, `Inhalation`, `Ophthalmic`, `Transdermal` |
| `medication_status` | `active`, `completed`, `discontinued` |
| `message_kind` | `text`, `system` |
| `message_status` | `sending`, `sent`, `delivered`, `read`, `failed` |
| `notification_category` | `appointments`, `medical-records`, `laboratory`, `pharmacy`, `patients`, `ai`, `system`, `security` |
| `notification_channel` | `email`, `sms`, `push`, `desktop`, `inApp` |
| `notification_kind` | `alert`, `reminder`, `update` |
| `notification_priority` | `normal`, `important`, `critical` |
| `patient_status` | `active`, `under-treatment`, `critical`, `follow-up`, `discharged` |
| `patient_tab` | `summary`, `records`, `labs`, `prescriptions` |
| `prescription_status` | `draft`, `pending-approval`, `active`, `dispensed`, `completed`, `discontinued`, `expired` |
| `prescription_timeline_kind` | `prescribed`, `dispensed`, `refill-requested`, `refill-approved`, `renewed`, `note-added`, `discontinued`, `expired` |
| `presence_status` | `on-duty`, `on-break`, `off-duty`, `on-leave` |
| `queue_priority` | `routine`, `priority`, `urgent` |
| `record_attachment_kind` | `lab-result`, `imaging`, `referral`, `consent`, `external-report` |
| `record_priority` | `low`, `normal`, `high`, `critical` |
| `record_status` | `draft`, `active`, `completed`, `archived` |
| `record_timeline_kind` | `created`, `vitals-recorded`, `diagnosis-added`, `medication-prescribed`, `note-added`, `attachment-added`, `status-changed` |
| `records_tab` | `all`, `recent`, `critical` |
| `refill_status` | `none`, `available`, `due`, `pending` |
| `report_category` | `overview`, `revenue`, `patients`, `appointments`, `laboratory`, `records`, `pharmacy`, `messages`, `ai` |
| `resource_status` | `in-stock`, `low`, `out` |
| `risk_level` | `not_assessed`, `low`, `medium`, `high`, `critical` |
| `room_kind` | `consultation`, `lab`, `procedure`, `pharmacy`, `waiting` |
| `room_status` | `available`, `occupied`, `cleaning`, `maintenance` |
| `run_status` | `sent`, `failed` |
| `safety_warning_kind` | `interaction`, `allergy`, `duplicate`, `dosage` |
| `safety_warning_severity` | `info`, `warning`, `critical` |
| `schedule_frequency` | `daily`, `weekly`, `monthly` |
| `schedule_status` | `active`, `paused` |
| `shift_kind` | `morning`, `evening`, `on-call`, `vacation`, `leave` |
| `staff_role` | `doctor`, `nurse`, `receptionist`, `laboratory`, `pharmacy` |
| `study_modality` | `lab`, `imaging` |
| `study_status` | `completed`, `pending`, `critical` |
| `template_kind` | `prescription`, `certificate`, `referral`, `lab-request`, `radiology-request`, `discharge` |
| `token_kind` | `email_verification`, `password_reset` |
| `user_status` | `active`, `inactive`, `locked`, `suspended` |
| `waiting_status` | `waiting`, `called`, `in-room` |
| `weekday` | `Mon`, `Tue`, `Wed`, `Thu`, `Fri`, `Sat`, `Sun` |

## Tables

### `_conventions_reference`

The column conventions of M4.2, as executable reference rather than prose.  Every model M5 adds copies this shape. It is deliberately not domain data: the leading underscore in the table name marks it as infrastructure, alongside Prisma's own `_prisma_migrations`.  It also proves all three extensions are live — `gen_random_uuid()` is pgcrypto, `@db.Citext` is citext, and the migration adds a trigram index on `label` for pg_trgm.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: off

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | uuid v4 generated **by the database**, not the client. An id minted application-side is not unique across two processes inserting at once, and it makes raw inserts and seeds carry their own generator. |
| `label` | citext | NOT NULL |  |  | citext: case-insensitive comparison without `lower()` on every query, which also lets an index actually be used. Emails and usernames use this throughout M5. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | `timestamptz`, always. A `timestamp` without a zone silently means "whatever the server was set to", which for appointment times is a clinical safety problem, not a formatting one. |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | Soft delete. Null means live; a timestamp means deleted. Filtered out of every read by the client extension in `shared/database`. Clinical records are retained per ADR-007 — a hard delete would destroy the audit trail that retention policy exists to keep. |
| `created_by` | uuid | null |  |  | Audit columns. Nullable because a system action has no user (`shared/audit` models the same distinction as `actorId: null`). |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `_conventions_reference_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX _conventions_reference_pkey ON public._conventions_reference USING btree (id)`
- `CREATE INDEX conventions_reference_deleted_at_idx ON public._conventions_reference USING btree (deleted_at)`
- `CREATE INDEX conventions_reference_label_trgm_idx ON public._conventions_reference USING gin (label gin_trgm_ops)`

### `admin_invitations`

An administrator invitation (ADR-035 §5).  The table exists because an invitation is the one credential in this file that has **no user to hang off**. `verification_tokens.user_id` is NOT NULL, and rightly so — a verification token proves something about an account that already exists. An invitation is the opposite: it is the authority to *create* an account, issued before there is one. That is not a shape `verification_tokens` can hold, so this is a second table rather than a nullable column bolted onto the first.  ── Why administrators are invited and never self-register ───────────  Until ADR-035, `POST /auth/register` accepted `role: 'admin'` from anyone who could reach it, subject only to email verification — `registration.service.ts` named the risk in a comment and deferred it to M8.2 as RA-025.1. The deferral is what this table closes. An administrator holds `roles.manage`, `settings.manageSystem` and `patients.revealIdentity`; a role that can re-write the permission matrix cannot be obtainable by filling in a public form.  ── Two phases, one token ────────────────────────────────────────────  `accepted_at` is stamped when the invitee sets a password and the account is created INACTIVE with a TOTP secret provisioned; `completed_at` when they prove a code from it and the account becomes ACTIVE. One token spans both, and each phase is guarded by a different column, so neither can be replayed: phase 1 refuses a row that already has `accepted_at`, phase 2 refuses one that does not.  Splitting it in two is what makes MFA structurally mandatory rather than merely policy. An administrator account cannot reach ACTIVE without an enrolled second factor, because the only code path that sets ACTIVE is the one that just verified a TOTP code.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `email` | citext | NOT NULL |  |  | citext, matching `users.email` — an invitation to `Admin@…` and an account at `admin@…` must be the same address, or acceptance would create a duplicate the unique index then rejects. |
| `token_hash` | text | NOT NULL |  | UNIQUE | Hashed like every other single-use secret here (DB §A10). The raw token exists in the emailed link and nowhere else. |
| `role_id` | uuid | NOT NULL |  | FK → roles | The role the invitation confers. A FK and not a literal `'admin'`: ADR-017 models administrator as a role a user holds, and the same provisioning flow is what `reception` and `laboratory` will need. |
| `permissions` | text[] | null | `ARRAY[]::text[]` |  | Per-user capability overrides to apply on acceptance, as `permissions.code` values. Empty means "the role bundle, unmodified", which is the ordinary case.  Codes rather than ids, deliberately: an id would pin the invitation to one seeded database and break the moment it is re-seeded, and the code is the vocabulary every other layer already speaks. |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `accepted_at` | timestamp(3) with time zone | null |  |  | Phase 1 — password set, account created, awaiting MFA enrolment. |
| `completed_at` | timestamp(3) with time zone | null |  |  | Phase 2 — second factor proved, account ACTIVE. The invitation is spent. |
| `revoked_at` | timestamp(3) with time zone | null |  |  | Withdrawn by an administrator before it was used. |
| `invited_by` | uuid | null |  | FK → users | The administrator who sent it. **Null only for the bootstrap invitation** — the first administrator of a deployment, issued by an operator running `npm run admin:bootstrap` on the server when no administrator exists yet (ADR-035's "the first administrator must be seeded"). Every invitation sent through the API names its sender. |
| `user_id` | uuid | null |  | FK → users | The account phase 1 created, which phase 2 activates. Null until then. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `admin_invitations_invited_by_fkey`: `FOREIGN KEY (invited_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `admin_invitations_role_id_fkey`: `FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `admin_invitations_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `admin_invitations_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX admin_invitations_email_idx ON public.admin_invitations USING btree (email)`
- `CREATE INDEX admin_invitations_expires_at_idx ON public.admin_invitations USING btree (expires_at)`
- `CREATE UNIQUE INDEX admin_invitations_pkey ON public.admin_invitations USING btree (id)`
- `CREATE UNIQUE INDEX admin_invitations_token_hash_key ON public.admin_invitations USING btree (token_hash)`

### `admin_profiles`

The administrator profile (DB §B2).  The same 1:1-extension pattern as `doctors`, plus the two workspace preferences the admin shell reads. Not a singleton and not privileged by existing: ADR-017 is explicit that administrator is a role a user holds, so this table has no special-casing and no reserved row.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, UNIQUE | ⚑ definition needed (owner) |
| `photo_url` | text | null |  |  | ⚑ definition needed (owner) |
| `full_name` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `biography` | text | null |  |  | ⚑ definition needed (owner) |
| `contact_email` | citext | NOT NULL |  |  | ⚑ definition needed (owner) |
| `contact_phone` | character varying(30) | null |  |  | ⚑ definition needed (owner) |
| `office_location` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `emergency_contact_name` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `emergency_contact_phone` | character varying(30) | null |  |  | ⚑ definition needed (owner) |
| `education` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `certifications` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `experience` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `linkedin_url` | text | null |  |  | ⚑ definition needed (owner) |
| `website_url` | text | null |  |  | ⚑ definition needed (owner) |
| `landing_section` | character varying(30) | NOT NULL | `'overview'::character varying` |  | `AdministrationSectionSlug` — the admin's default landing panel. |
| `weekly_digest` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `admin_profiles_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `admin_profiles_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX admin_profiles_deleted_at_idx ON public.admin_profiles USING btree (deleted_at)`
- `CREATE UNIQUE INDEX admin_profiles_pkey ON public.admin_profiles USING btree (id)`
- `CREATE UNIQUE INDEX admin_profiles_user_id_key ON public.admin_profiles USING btree (user_id)`

Triggers:

- `admin_profiles_set_updated_at`: `CREATE TRIGGER admin_profiles_set_updated_at BEFORE UPDATE ON admin_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `ai_conversations`

An AI thread (DB §H1).  `patient_id` is required for every mode except `general`, by CHECK. UX 2.5's rule is that "AI never has cross-patient context in a single thread", and a patient-mode thread with no patient bound is precisely the row that would let context leak between patients.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `owner_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `context_mode` | ai_context_mode | NOT NULL | `'general'::ai_context_mode` |  | ⚑ definition needed (owner) |
| `patient_id` | uuid | null |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `ref_public_id` | character varying(20) | null |  |  | e.g. `LAB-100429` for record/labs/pharmacy modes. |
| `favorite` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | DB §7 — AI conversations soft-delete, because a patient-bound thread carries PHI. |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `patient_mode` | character varying(16) | null |  |  | ADR-050 — NULL for a clinician thread; for a patient's own thread under `/me/ai/conversations`, `unified` (Medora AI, since 2026-12-12) or the legacy `general` \| `personal`. Fixed at creation. A CHECK (migrations `20261126120000_patient_ai`, `20261222090000_patient_ai_unified_mode`) forbids a patient thread from binding a patient, chart or reference. |

Constraints:

- CHECK `ai_conversations_context_requires_patient`: `CHECK (context_mode = 'general'::ai_context_mode OR patient_id IS NOT NULL)`
- CHECK `ai_conversations_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `ai_conversations_patient_mode_check`: `CHECK (patient_mode IS NULL OR (patient_mode::text = ANY (ARRAY['general'::character varying, 'personal'::character varying, 'unified'::character varying]::text[])) AND context_mode = 'general'::ai_context_mode AND patient_id IS NULL AND hospital_id IS NULL AND hospital_medical_record_id IS NULL AND ref_public_id IS NULL)`
- FK `ai_conversations_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `ai_conversations_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `ai_conversations_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `ai_conversations_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX ai_conversations_deleted_at_idx ON public.ai_conversations USING btree (deleted_at)`
- `CREATE INDEX ai_conversations_hospital_scope_idx ON public.ai_conversations USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX ai_conversations_owner_id_updated_at_idx ON public.ai_conversations USING btree (owner_id, updated_at DESC)`
- `CREATE INDEX ai_conversations_patient_id_idx ON public.ai_conversations USING btree (patient_id)`
- `CREATE UNIQUE INDEX ai_conversations_pkey ON public.ai_conversations USING btree (id)`

Triggers:

- `ai_conversations_set_updated_at`: `CREATE TRIGGER ai_conversations_set_updated_at BEFORE UPDATE ON ai_conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_ai_conversations_trg`: `CREATE TRIGGER hospitalscope_ai_conversations_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON ai_conversations FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`

### `ai_messages`

A turn in an AI thread (DB §H2).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `conversation_id` | uuid | NOT NULL |  | FK → ai_conversations | ⚑ definition needed (owner) |
| `role` | ai_chat_role | NOT NULL |  |  | ⚑ definition needed (owner) |
| `content` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | ai_message_status | NOT NULL | `'complete'::ai_message_status` |  | ⚑ definition needed (owner) |
| `error` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `feedback` | smallint | null |  |  | −1 / +1 thumbs (UX 2.5 telemetry). |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `escalated` | boolean | NOT NULL | `false` |  | ADR-050 — a fixed escalation answer from the red-flag pre-check; no model was called for this turn. |

Constraints:

- CHECK `ai_messages_error_iff_error_status`: `CHECK ((status = 'error'::ai_message_status) = (error IS NOT NULL))`
- CHECK `ai_messages_feedback_values`: `CHECK (feedback IS NULL OR (feedback = ANY (ARRAY['-1'::integer, 1])))`
- FK `ai_messages_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `ai_messages_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX ai_messages_conversation_id_created_at_idx ON public.ai_messages USING btree (conversation_id, created_at)`
- `CREATE UNIQUE INDEX ai_messages_pkey ON public.ai_messages USING btree (id)`

### `ai_prompt_templates`

The AI prompt library (DB §H4).  `context_mode` is the affinity the frontend uses for *ranking* only — its own comment says "never a gate". Nullable, because a prompt with no affinity is general-purpose rather than mis-tagged.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `slug` | character varying(60) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `label` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `description` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `prompt_text` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `context_mode` | ai_context_mode | null |  |  | ⚑ definition needed (owner) |
| `position` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `ai_prompt_templates_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX ai_prompt_templates_pkey ON public.ai_prompt_templates USING btree (id)`
- `CREATE UNIQUE INDEX ai_prompt_templates_slug_key ON public.ai_prompt_templates USING btree (slug)`

Triggers:

- `ai_prompt_templates_set_updated_at`: `CREATE TRIGGER ai_prompt_templates_set_updated_at BEFORE UPDATE ON ai_prompt_templates FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `ai_user_settings`

Per-user AI settings (DB §H3).

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `temperature` | numeric(2,1) | NOT NULL | `0.3` |  | ⚑ definition needed (owner) |
| `response_length` | ai_response_length | NOT NULL | `'balanced'::ai_response_length` |  | ⚑ definition needed (owner) |
| `language` | ai_language | NOT NULL | `'en'::ai_language` |  | ⚑ definition needed (owner) |
| `auto_context` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `streaming` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `favorite_prompt_ids` | uuid[] | null | `ARRAY[]::uuid[]` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `ai_user_settings_temperature_range`: `CHECK (temperature >= 0::numeric AND temperature <= 1::numeric)`
- FK `ai_user_settings_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `ai_user_settings_pkey`: `PRIMARY KEY (user_id)`

Indexes:

- `CREATE UNIQUE INDEX ai_user_settings_pkey ON public.ai_user_settings USING btree (user_id)`

Triggers:

- `ai_user_settings_set_updated_at`: `CREATE TRIGGER ai_user_settings_set_updated_at BEFORE UPDATE ON ai_user_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `announcements`

A clinic announcement (DB §K10).

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `author_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `priority` | announcement_priority | NOT NULL | `'normal'::announcement_priority` |  | ⚑ definition needed (owner) |
| `pinned` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `archived` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | #261, D-261-01 (ADR-062): the hospital that owns this announcement. NULL = legacy row with no recorded owner (never inferred, #17); set once, never changed. |

Constraints:

- CHECK `announcements_expires_after_creation`: `CHECK (expires_at IS NULL OR expires_at > created_at)`
- FK `announcements_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `announcements_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `announcements_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX announcements_deleted_at_idx ON public.announcements USING btree (deleted_at)`
- `CREATE INDEX announcements_hospital_idx ON public.announcements USING btree (hospital_id)`
- `CREATE INDEX announcements_pinned_created_at_idx ON public.announcements USING btree (pinned, created_at DESC)`
- `CREATE UNIQUE INDEX announcements_pkey ON public.announcements USING btree (id)`

Triggers:

- `announcements_set_updated_at`: `CREATE TRIGGER announcements_set_updated_at BEFORE UPDATE ON announcements FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_announcement_trg`: `CREATE TRIGGER hospitalscope_announcement_trg BEFORE UPDATE OF hospital_id ON announcements FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `api_keys`

Programmatic access (DB §L3).  "The full key is only shown once at creation" — so only a hash is stored, and `prefix` is the displayable fragment that lets an administrator recognise a key in a list without it being usable. Revocation is a timestamp, never a delete: a revoked key's history is what explains what it did before it was revoked.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `label` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `prefix` | character varying(16) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `key_hash` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `last_used_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | Can only move earlier. |
| `hospital_id` | uuid | null |  | FK → hospitals | OD-003 (#411): the one hospital this key belongs to. NULL only on a key issued before that rule, which is never accepted. A CHECK makes hospital, owner, scopes and end date all present or all absent, and the trigger `api_keys_binding_guard` keeps them as they were issued. |
| `owner_id` | uuid | null |  | FK → users | The account the key acts for (`created_by` is only who issued it). |
| `rotated_from_id` | uuid | null |  | FK → api_keys, UNIQUE | The key this one replaces. |
| `scopes` | text[] | null |  |  | What the key may do. The names are not decided yet (#411). |

Constraints:

- CHECK `api_keys_binding_complete`: `CHECK ((num_nulls(hospital_id, owner_id, scopes, expires_at) = ANY (ARRAY[0, 4])) AND (rotated_from_id IS NULL OR hospital_id IS NOT NULL))`
- CHECK `api_keys_scopes_not_empty`: `CHECK (cardinality(scopes) > 0)`
- FK `api_keys_created_by_fkey`: `FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `api_keys_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `api_keys_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `api_keys_rotated_from_id_fkey`: `FOREIGN KEY (rotated_from_id) REFERENCES api_keys(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `api_keys_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX api_keys_hospital_id_idx ON public.api_keys USING btree (hospital_id)`
- `CREATE INDEX api_keys_live_idx ON public.api_keys USING btree (prefix) WHERE (revoked_at IS NULL)`
- `CREATE INDEX api_keys_owner_id_idx ON public.api_keys USING btree (owner_id)`
- `CREATE UNIQUE INDEX api_keys_pkey ON public.api_keys USING btree (id)`
- `CREATE UNIQUE INDEX api_keys_prefix_key ON public.api_keys USING btree (prefix)`
- `CREATE UNIQUE INDEX api_keys_rotated_from_id_key ON public.api_keys USING btree (rotated_from_id)`

Triggers:

- `api_keys_binding_guard`: `CREATE TRIGGER api_keys_binding_guard BEFORE INSERT OR UPDATE ON api_keys FOR EACH ROW EXECUTE FUNCTION api_keys_binding_guard()`

### `appointment_events`

Every appointment transition, with actor and timestamp (DB §C2).  UX §2.4's detail drawer and §3.5's admin drawer both render this, and it is what makes an accept/reject/reschedule reviewable after the fact. Insert-only in practice: an event that can be edited is not a history.  `actor_id` is SET NULL and `actor_name` is a snapshot written at insert time. ADR-003 §4 classes this as a **historical fact**: the FK may go null when an account is removed, and the snapshot keeps the trail readable. Serving the snapshot rather than resolving the FK is also what stops a later rename rewriting history.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `appointment_id` | uuid | NOT NULL |  | FK → appointments, UNIQUE (partial) | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `action` | appointment_action | NOT NULL |  |  | ⚑ definition needed (owner) |
| `from_status` | appointment_status | null |  |  | ⚑ definition needed (owner) |
| `to_status` | appointment_status | null |  |  | ⚑ definition needed (owner) |
| `actor_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `actor_name` | character varying(120) | null |  |  | The display name as it was. Never exposed as a separate API field — it populates the existing `actor` string (ADR-003 §4). |
| `reason` | character varying(300) | null |  |  | Required for destructive actions (P4). |
| `detail` | jsonb | null |  |  | Proposed slots, old/new times — shape varies by action, which is what `jsonb` is for here rather than fifteen nullable columns. |

Constraints:

- FK `appointment_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointment_events_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `appointment_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX appointment_events_appointment_id_occurred_at_idx ON public.appointment_events USING btree (appointment_id, occurred_at DESC)`
- `CREATE UNIQUE INDEX appointment_events_one_patient_cancel ON public.appointment_events USING btree (appointment_id) WHERE ((action = 'cancel'::appointment_action) AND ((detail ->> 'by'::text) = 'patient'::text))`
- `CREATE UNIQUE INDEX appointment_events_pkey ON public.appointment_events USING btree (id)`

Triggers:

- `appointment_events_record_canceller`: `CREATE TRIGGER appointment_events_record_canceller AFTER INSERT ON appointment_events FOR EACH ROW EXECUTE FUNCTION record_appointment_canceller()`

### `appointment_reschedule_proposals`

"Propose another time" — up to three slots (DB §S3).  The only way into `awaiting-patient` (ADR-001 §3). The proposal's own lifecycle is **distinct** from the appointment's status and must not be conflated with it: the appointment is `awaiting-patient` while the proposal is `pending`, and they resolve independently.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 8 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `appointment_id` | uuid | NOT NULL |  | FK → appointments | ⚑ definition needed (owner) |
| `proposed_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `slot_1` | timestamp(3) with time zone | NOT NULL |  |  | Three columns rather than a child table: API §5.8 fixes the maximum at three, and the first is mandatory. A child table would allow a proposal with none, which is not a proposal. |
| `slot_2` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `slot_3` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| accepted \| declined \| expired — closed by CHECK. |
| `chosen_slot` | smallint | null |  |  | 1, 2 or 3; set only when accepted. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `appointment_reschedule_proposals_chosen_iff_accepted`: `CHECK ((status::text = 'accepted'::text) = (chosen_slot IS NOT NULL))`
- CHECK `appointment_reschedule_proposals_chosen_slot_offered`: `CHECK (chosen_slot IS NULL OR chosen_slot = 1 OR chosen_slot = 2 AND slot_2 IS NOT NULL OR chosen_slot = 3 AND slot_3 IS NOT NULL)`
- CHECK `appointment_reschedule_proposals_slots_contiguous`: `CHECK (slot_3 IS NULL OR slot_2 IS NOT NULL)`
- CHECK `appointment_reschedule_proposals_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'accepted'::character varying, 'declined'::character varying, 'expired'::character varying]::text[]))`
- FK `appointment_reschedule_proposals_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `appointment_reschedule_proposals_proposed_by_fkey`: `FOREIGN KEY (proposed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `appointment_reschedule_proposals_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX appointment_reschedule_proposals_appointment_id_idx ON public.appointment_reschedule_proposals USING btree (appointment_id)`
- `CREATE UNIQUE INDEX appointment_reschedule_proposals_pkey ON public.appointment_reschedule_proposals USING btree (id)`
- `CREATE INDEX appointment_reschedule_proposals_status_idx ON public.appointment_reschedule_proposals USING btree (status)`

Triggers:

- `appointment_reschedule_proposals_a_patient_guard`: `CREATE TRIGGER appointment_reschedule_proposals_a_patient_guard BEFORE UPDATE ON appointment_reschedule_proposals FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_proposals_patient_guard()`
- `appointment_reschedule_proposals_set_updated_at`: `CREATE TRIGGER appointment_reschedule_proposals_set_updated_at BEFORE UPDATE ON appointment_reschedule_proposals FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `appointment_reschedule_requests`

A patient's request to move a booked appointment to another published slot (ADR-049; ADR-033 Q2 = R-B).  Distinct from `appointment_reschedule_proposals`, which is the doctor's offer of raw times: a request names a **published slot** of the same doctor at the same hospital, and the composite keys make that representable only that way — the appointment and the slot share `hospital_id`, and the slot's employment is recorded beside it.  The requested slot is NOT reserved while the request is pending; staff approval re-checks it inside the moving transaction.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `appointment_id` | uuid | NOT NULL |  | FK → appointments, UNIQUE (partial) | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → appointments, FK → published_slots | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | NOT NULL |  | FK → published_slots | ⚑ definition needed (owner) |
| `requested_slot_id` | uuid | NOT NULL |  | FK → published_slots | ⚑ definition needed (owner) |
| `requested_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| approved \| rejected \| withdrawn \| superseded — closed by CHECK. |
| `note` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `decision_reason` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `decided_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `decided_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `appointment_reschedule_requests_decision_check`: `CHECK ((status::text = 'pending'::text) = (decided_at IS NULL))`
- CHECK `appointment_reschedule_requests_rejection_reason_check`: `CHECK (status::text <> 'rejected'::text OR decision_reason IS NOT NULL)`
- CHECK `appointment_reschedule_requests_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'approved'::character varying, 'rejected'::character varying, 'withdrawn'::character varying, 'superseded'::character varying]::text[]))`
- FK `appointment_reschedule_requests_appointment_fkey`: `FOREIGN KEY (appointment_id, hospital_id) REFERENCES appointments(id, hospital_id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `appointment_reschedule_requests_decided_by_fkey`: `FOREIGN KEY (decided_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointment_reschedule_requests_requested_by_fkey`: `FOREIGN KEY (requested_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointment_reschedule_requests_slot_fkey`: `FOREIGN KEY (requested_slot_id, hospital_id, doctor_employment_id) REFERENCES published_slots(id, hospital_id, doctor_employment_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `appointment_reschedule_requests_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX appointment_reschedule_requests_appointment_idx ON public.appointment_reschedule_requests USING btree (appointment_id, created_at DESC)`
- `CREATE INDEX appointment_reschedule_requests_hospital_status_idx ON public.appointment_reschedule_requests USING btree (hospital_id, status)`
- `CREATE UNIQUE INDEX appointment_reschedule_requests_one_pending ON public.appointment_reschedule_requests USING btree (appointment_id) WHERE ((status)::text = 'pending'::text)`
- `CREATE UNIQUE INDEX appointment_reschedule_requests_pkey ON public.appointment_reschedule_requests USING btree (id)`
- `CREATE INDEX appointment_reschedule_requests_slot_idx ON public.appointment_reschedule_requests USING btree (requested_slot_id)`

Triggers:

- `appointment_reschedule_requests_a_patient_guard`: `CREATE TRIGGER appointment_reschedule_requests_a_patient_guard BEFORE UPDATE ON appointment_reschedule_requests FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_requests_patient_guard()`
- `appointment_reschedule_requests_b_transition_guard`: `CREATE TRIGGER appointment_reschedule_requests_b_transition_guard BEFORE UPDATE ON appointment_reschedule_requests FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_requests_transition_guard()`
- `hospitalscope_reschedule_requests_trg`: `CREATE TRIGGER hospitalscope_reschedule_requests_trg BEFORE UPDATE OF hospital_id, doctor_employment_id ON appointment_reschedule_requests FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'doctor_employment_id')`

### `appointments`

The appointment book (DB §C1).  `status` carries the 8-value enum of ADR-001, `awaiting-patient` included. The legal transitions are the ADR-001 matrix, enforced by the DB §4.1 trigger added in M5.10 and by the `AppointmentStatusMachine` in `shared/` — a trigger is the backstop, not the primary rule, so that a migration or a psql session cannot walk a row into a state the service would refuse.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 7 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `public_id` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → doctors | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `visit_type_id` | uuid | NOT NULL |  | FK → visit_types | ⚑ definition needed (owner) |
| `starts_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `duration_min` | smallint | NOT NULL | `30` |  | Minutes. DB §9's `duration_min > 0` is the constraint M5.6 verifies: a zero-length slot occupies no time and so conflicts with nothing, which would let it be booked on top of any other appointment. |
| `status` | appointment_status | NOT NULL | `'pending'::appointment_status` |  | ⚑ definition needed (owner) |
| `priority` | appointment_priority | NOT NULL | `'normal'::appointment_priority` |  | ⚑ definition needed (owner) |
| `is_new_patient` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `is_follow_up` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `reason` | character varying(300) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `notes` | text | null |  |  | ⚑ definition needed (owner) |
| `cancelled_reason` | character varying(300) | null |  |  | Required when the status is cancelled — the P4 confirm-with-reason modal. Enforced by CHECK, so a cancellation with no reason is not representable rather than merely discouraged. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `cancelled_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `cancelled_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `checked_in_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `completed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `ends_at` | timestamp(3) with time zone | null |  |  | The Database branch's lifecycle columns (`database/medora.dbml`).  All six are **derived, and written only by triggers** (`20261030130000_db_branch_additive_columns`): `ends_at` is `starts_at + duration_min` on every write, the three terminal timestamps are set by the transition into that status, `cancelled_by` is the actor of the `appointment_events` row that recorded the cancellation, and `checked_in_at` mirrors the live `waiting_room_entries` row. `appointment_events` stays the history; these are its latest answers, on the row, for queries that need them.  `ends_at` is NOT NULL in the design and is enforced by the CHECK `appointments_ends_at_present`. It is optional here only because a required field with no client-side default would have to be supplied by every `create`, and the trigger overwrites whatever is supplied. |
| `no_show_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments, FK → hospital_departments, FK → hospital_medical_records, FK → published_slots, part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments, FK → published_slots | ⚑ definition needed (owner) |
| `published_slot_id` | uuid | null |  | FK → published_slots, UNIQUE (partial) | ⚑ definition needed (owner) |

Constraints:

- CHECK `appointments_cancelled_reason_required`: `CHECK (status <> 'cancelled'::appointment_status OR cancelled_reason IS NOT NULL)`
- CHECK `appointments_duration_positive`: `CHECK (duration_min > 0)`
- CHECK `appointments_employment_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `appointments_ends_at_present`: `CHECK (ends_at IS NOT NULL)`
- CHECK `appointments_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `appointments_public_id_prefix`: `CHECK (public_id::text ~~ 'APT-%'::text)`
- FK `appointments_cancelled_by_fkey`: `FOREIGN KEY (cancelled_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointments_created_by_fkey`: `FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointments_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `appointments_doctor_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_published_slot_fkey`: `FOREIGN KEY (published_slot_id, hospital_id, doctor_employment_id) REFERENCES published_slots(id, hospital_id, doctor_employment_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `appointments_visit_type_id_fkey`: `FOREIGN KEY (visit_type_id) REFERENCES visit_types(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `appointments_pkey`: `PRIMARY KEY (id)`
- EXCLUDE `appointments_no_overlap`: `EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at, '[)'::text) WITH &&) WHERE (deleted_at IS NULL AND (status = ANY (ARRAY['scheduled'::appointment_status, 'confirmed'::appointment_status, 'pending'::appointment_status, 'rescheduled'::appointment_status, 'awaiting-patient'::appointment_status])))`

Indexes:

- `CREATE INDEX appointments_deleted_at_idx ON public.appointments USING btree (deleted_at)`
- `CREATE INDEX appointments_department_id_idx ON public.appointments USING btree (department_id)`
- `CREATE INDEX appointments_doctor_id_starts_at_idx ON public.appointments USING btree (doctor_id, starts_at)`
- `CREATE INDEX appointments_hospital_department_idx ON public.appointments USING btree (hospital_id, hospital_department_id)`
- `CREATE INDEX appointments_hospital_employment_idx ON public.appointments USING btree (hospital_id, doctor_employment_id)`
- `CREATE INDEX appointments_hospital_scope_idx ON public.appointments USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX appointments_hospital_starts_idx ON public.appointments USING btree (hospital_id, starts_at)`
- `CREATE UNIQUE INDEX appointments_id_hospital_key ON public.appointments USING btree (id, hospital_id)`
- `CREATE INDEX appointments_no_overlap ON public.appointments USING gist (doctor_id, tstzrange(starts_at, ends_at, '[)'::text)) WHERE ((deleted_at IS NULL) AND (status = ANY (ARRAY['scheduled'::appointment_status, 'confirmed'::appointment_status, 'pending'::appointment_status, 'rescheduled'::appointment_status, 'awaiting-patient'::appointment_status])))`
- `CREATE UNIQUE INDEX appointments_one_active_booking_per_slot ON public.appointments USING btree (published_slot_id) WHERE ((published_slot_id IS NOT NULL) AND (status <> ALL (ARRAY['cancelled'::appointment_status, 'rescheduled'::appointment_status, 'completed'::appointment_status, 'no-show'::appointment_status])))`
- `CREATE UNIQUE INDEX appointments_one_live_booking_per_slot ON public.appointments USING btree (published_slot_id) WHERE ((published_slot_id IS NOT NULL) AND (status <> ALL (ARRAY['cancelled'::appointment_status, 'completed'::appointment_status, 'no-show'::appointment_status])))`
- `CREATE INDEX appointments_patient_id_starts_at_idx ON public.appointments USING btree (patient_id, starts_at DESC)`
- `CREATE INDEX appointments_pending_idx ON public.appointments USING btree (starts_at) WHERE (status = 'pending'::appointment_status)`
- `CREATE UNIQUE INDEX appointments_pkey ON public.appointments USING btree (id)`
- `CREATE UNIQUE INDEX appointments_public_id_key ON public.appointments USING btree (public_id)`
- `CREATE INDEX appointments_published_slot_idx ON public.appointments USING btree (published_slot_id)`
- `CREATE INDEX appointments_status_starts_at_idx ON public.appointments USING btree (status, starts_at)`

Triggers:

- `appointments_a_patient_cancel_guard`: `CREATE TRIGGER appointments_a_patient_cancel_guard BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION app_rls.appointments_patient_cancel_guard()`
- `appointments_active_employment_trg`: `CREATE TRIGGER appointments_active_employment_trg BEFORE INSERT OR UPDATE OF hospital_id, doctor_employment_id, published_slot_id, starts_at, duration_min ON appointments FOR EACH ROW EXECUTE FUNCTION validate_active_appointment_employment()`
- `appointments_derive_columns`: `CREATE TRIGGER appointments_derive_columns BEFORE INSERT OR UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION derive_appointment_columns()`
- `appointments_employment_change_trg`: `CREATE TRIGGER appointments_employment_change_trg BEFORE UPDATE OF doctor_employment_id ON appointments FOR EACH ROW EXECUTE FUNCTION validate_appointment_employment_change()`
- `appointments_enforce_transition`: `CREATE TRIGGER appointments_enforce_transition BEFORE UPDATE OF status ON appointments FOR EACH ROW EXECUTE FUNCTION enforce_appointment_transition()`
- `appointments_set_updated_at`: `CREATE TRIGGER appointments_set_updated_at BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_appointments_trg`: `CREATE TRIGGER hospitalscope_appointments_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON appointments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`

### `audit_events`

The immutable platform audit ledger (DB §M1).  ── Why the primary key is composite ─────────────────────────────────  DB §M1 specifies `PK: id` **and** "partition by month". PostgreSQL cannot have both: a partitioned table's primary key must contain every partition-key column. The PK is therefore `(id, occurred_at)`.  `id` alone stays unique in practice — it is a `gen_random_uuid()` — and nothing references this table by foreign key, so the composite key costs nothing at the application layer. See ADR-024.  ── Why partitioning is not a performance nicety here ────────────────  ADR-007 R2: audit retention is executed by **dropping whole monthly partitions**, never by deleting rows. The app role holds no DELETE grant on this table (DB §7/§9), so partitioning is the only mechanism by which anything ever leaves it.  The BRIN index on `occurred_at` is the right shape for the access pattern: rows arrive in timestamp order and are queried by time range, which is exactly when a block-range index beats a B-tree at a fraction of the size — and this table is specified to hold 100k+ rows (UX §3.7).

Tenant class: **Internal/system** · Sensitivity: **Audit** · RLS: on, 3 policies · Partitioned

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `statement_timestamp()` | PK | Millisecond precision, per UX §3.7. D-03: filled by the database (`CURRENT_TIMESTAMP`), not by the client: Prisma omits a `dbgenerated` column it is not given, so the ledger's clock is the server's. Outside `system` scope a stated time more than two minutes off is refused (migration 20261205121000). |
| `actor_id` | uuid | null |  |  | ⚑ definition needed (owner) |
| `actor_role` | character varying(30) | null |  |  | Doctor / Admin / System — the role chip, snapshotted. ADR-003 §4: a historical fact, so a later role change cannot rewrite what this event says the actor was at the time. As wide as `roles.code`, which it is copied from (#414). |
| `category` | audit_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `event_type` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `severity` | audit_severity | NOT NULL | `'info'::audit_severity` |  | ⚑ definition needed (owner) |
| `summary` | character varying(300) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `target` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `ip_address` | inet | null |  |  | ⚑ definition needed (owner) |
| `device` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `session_id` | uuid | null |  |  | Correlation — "same session" in UX §3.7. Deliberately **not** a foreign key: `sessions` rows are purged, and an audit event whose session vanished must keep the id it correlated on. |
| `payload` | jsonb | null |  |  | Structured detail, including the before/after diff UX §3.7 requires. |
| `incident_ref` | character varying(40) | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  |  | Attribution stamp only — no foreign key (ADR-024 §3; migration 20261123120000_drop_audit_events_hospital_fkey). Immutable once set. |

Constraints:

- PK `audit_events_pkey`: `PRIMARY KEY (id, occurred_at)`

Indexes:

- `CREATE INDEX audit_events_actor_id_occurred_at_idx ON ONLY public.audit_events USING btree (actor_id, occurred_at DESC)`
- `CREATE INDEX audit_events_category_severity_occurred_at_idx ON ONLY public.audit_events USING btree (category, severity, occurred_at DESC)`
- `CREATE INDEX audit_events_hospital_occurred_idx ON ONLY public.audit_events USING btree (hospital_id, occurred_at DESC)`
- `CREATE INDEX audit_events_ip_address_idx ON ONLY public.audit_events USING btree (ip_address)`
- `CREATE INDEX audit_events_occurred_at_brin_idx ON ONLY public.audit_events USING brin (occurred_at)`
- `CREATE INDEX audit_events_occurred_at_idx ON ONLY public.audit_events USING btree (occurred_at DESC)`
- `CREATE UNIQUE INDEX audit_events_pkey ON ONLY public.audit_events USING btree (id, occurred_at)`
- `CREATE INDEX audit_events_session_id_idx ON ONLY public.audit_events USING btree (session_id)`
- `CREATE INDEX audit_events_summary_trgm_idx ON ONLY public.audit_events USING gin (summary gin_trgm_ops)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `audit_events_trusted_attribution`: `CREATE TRIGGER audit_events_trusted_attribution BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_trusted_attribution()`
- `hospitalscope_audit_events_trg`: `CREATE TRIGGER hospitalscope_audit_events_trg BEFORE UPDATE OF hospital_id ON audit_events FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `backups`

The backup catalogue (DB §L4).

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `label` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_mb` | numeric(10,1) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | backup_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `storage_ref` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `backups_size_positive`: `CHECK (size_mb > 0::numeric)`
- FK `backups_created_by_fkey`: `FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `backups_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX backups_created_at_idx ON public.backups USING btree (created_at DESC)`
- `CREATE UNIQUE INDEX backups_pkey ON public.backups USING btree (id)`

### `chronic_conditions`

The canonical chronic-condition vocabulary (DB §5, §B5) — 10 rows.  `code`, `description` and the 200-character `name` come from `database/medora.dbml`; `code` is nullable for the reason `VisitType` gives.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `position` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `code` | character varying(30) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `description` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `chronic_conditions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX chronic_conditions_code_key ON public.chronic_conditions USING btree (code)`
- `CREATE UNIQUE INDEX chronic_conditions_name_key ON public.chronic_conditions USING btree (name)`
- `CREATE UNIQUE INDEX chronic_conditions_pkey ON public.chronic_conditions USING btree (id)`

Triggers:

- `chronic_conditions_set_updated_at`: `CREATE TRIGGER chronic_conditions_set_updated_at BEFORE UPDATE ON chronic_conditions FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `clinic_operating_hours`

Per-clinic schedule. The legacy clinic_working_days table remains the platform-wide schedule.

Tenant class: **Indirect** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `clinic_id` | uuid | NOT NULL |  | FK → clinics, part of a UNIQUE key | ⚑ definition needed (owner) |
| `day` | weekday | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `open` | boolean | NOT NULL |  |  | ⚑ definition needed (owner) |
| `start_time` | time(0) without time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `end_time` | time(0) without time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `break_label` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |

Constraints:

- FK `clinic_operating_hours_clinic_id_fkey`: `FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `clinic_operating_hours_created_by_fkey`: `FOREIGN KEY (created_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `clinic_operating_hours_updated_by_fkey`: `FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `clinic_operating_hours_pkey`: `PRIMARY KEY (id)`
- UNIQUE `clinic_operating_hours_clinic_day_key`: `UNIQUE (clinic_id, day)`

Indexes:

- `CREATE UNIQUE INDEX clinic_operating_hours_clinic_day_key ON public.clinic_operating_hours USING btree (clinic_id, day)`
- `CREATE INDEX clinic_operating_hours_clinic_open_idx ON public.clinic_operating_hours USING btree (clinic_id, open)`
- `CREATE UNIQUE INDEX clinic_operating_hours_pkey ON public.clinic_operating_hours USING btree (id)`

Triggers:

- `hospitalscope_clinic_hours_trg`: `CREATE TRIGGER hospitalscope_clinic_hours_trg BEFORE UPDATE OF clinic_id ON clinic_operating_hours FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('clinic_id')`

### `clinic_working_days`

The clinic's opening hours (DB §K6) — seven rows, keyed by weekday.  Distinct from `doctor_availability` (ADR-005 §8): this is the building's hours, admin-owned; a doctor's grid is personal and independent. The weekday is the primary key, so an eighth row or a duplicate Tuesday is not representable.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `day` | weekday | NOT NULL |  | part of a UNIQUE key, UNIQUE (partial) | ⚑ definition needed (owner) |
| `open` | boolean | NOT NULL |  |  | ⚑ definition needed (owner) |
| `start_time` | time(0) without time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `end_time` | time(0) without time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `break_label` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals, part of a UNIQUE key | #261 (D-02): the hospital whose week this is. NULL = the platform-wide default week (never inferred onto a hospital, #17); set once, never changed. |

Constraints:

- CHECK `clinic_working_days_end_after_start`: `CHECK (end_time > start_time)`
- FK `clinic_working_days_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `clinic_working_days_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX clinic_working_days_hospital_day_key ON public.clinic_working_days USING btree (hospital_id, day)`
- `CREATE UNIQUE INDEX clinic_working_days_legacy_day_key ON public.clinic_working_days USING btree (day) WHERE (hospital_id IS NULL)`
- `CREATE UNIQUE INDEX clinic_working_days_pkey ON public.clinic_working_days USING btree (id)`

Triggers:

- `clinic_working_days_set_updated_at`: `CREATE TRIGGER clinic_working_days_set_updated_at BEFORE UPDATE ON clinic_working_days FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_working_day_trg`: `CREATE TRIGGER hospitalscope_working_day_trg BEFORE UPDATE OF hospital_id ON clinic_working_days FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `clinics`

Operational clinic that belongs to a hospital but is not a security boundary.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(40) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'ACTIVE'::character varying` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `clinics_status_check`: `CHECK (status::text = ANY (ARRAY['ACTIVE'::character varying, 'INACTIVE'::character varying]::text[]))`
- FK `clinics_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `clinics_pkey`: `PRIMARY KEY (id)`
- UNIQUE `clinics_hospital_id_name_key`: `UNIQUE (hospital_id, name)`
- UNIQUE `clinics_public_id_key`: `UNIQUE (public_id)`

Indexes:

- `CREATE INDEX clinics_deleted_at_idx ON public.clinics USING btree (deleted_at)`
- `CREATE UNIQUE INDEX clinics_hospital_id_name_key ON public.clinics USING btree (hospital_id, name)`
- `CREATE INDEX clinics_hospital_id_status_idx ON public.clinics USING btree (hospital_id, status)`
- `CREATE UNIQUE INDEX clinics_pkey ON public.clinics USING btree (id)`
- `CREATE UNIQUE INDEX clinics_public_id_key ON public.clinics USING btree (public_id)`

Triggers:

- `hospitalscope_clinic_trg`: `CREATE TRIGGER hospitalscope_clinic_trg BEFORE UPDATE OF hospital_id ON clinics FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `communication_access_requests`

The content-access gate (DB §S4, UX §3.6, ADR-006).  Reading a patient thread's *content* is not a standing capability even for an administrator holding `communications.viewContent`: it requires a justified, time-boxed, audited grant. This table is that grant, and `access_ref` is the reference shown in the watermark banner so a screenshot can be traced back to the request that allowed it.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 4 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `conversation_id` | uuid | NOT NULL |  | FK → conversations | ⚑ definition needed (owner) |
| `requested_by` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `justification_category` | character varying(40) | NOT NULL |  |  | patient_complaint \| safety_flag \| legal_request \| quality_audit. |
| `reason` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| approved \| denied \| expired \| terminated. |
| `approved_by` | uuid | null |  | FK → users | The second administrator, when ADR-006's approval mode is on. Never the requester — a self-approved grant is not a second pair of eyes. |
| `granted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `access_ref` | character varying(40) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `communication_access_requests_category_check`: `CHECK (justification_category::text = ANY (ARRAY['patient_complaint'::character varying, 'safety_flag'::character varying, 'legal_request'::character varying, 'quality_audit'::character varying]::text[]))`
- CHECK `communication_access_requests_grant_is_time_boxed`: `CHECK (granted_at IS NULL OR expires_at IS NOT NULL AND expires_at > granted_at)`
- CHECK `communication_access_requests_no_self_approval`: `CHECK (approved_by IS NULL OR approved_by <> requested_by)`
- CHECK `communication_access_requests_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'approved'::character varying, 'denied'::character varying, 'expired'::character varying, 'terminated'::character varying]::text[]))`
- FK `communication_access_requests_approved_by_fkey`: `FOREIGN KEY (approved_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `communication_access_requests_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `communication_access_requests_requested_by_fkey`: `FOREIGN KEY (requested_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `communication_access_requests_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX communication_access_requests_access_ref_key ON public.communication_access_requests USING btree (access_ref)`
- `CREATE INDEX communication_access_requests_conversation_id_idx ON public.communication_access_requests USING btree (conversation_id)`
- `CREATE UNIQUE INDEX communication_access_requests_pkey ON public.communication_access_requests USING btree (id)`
- `CREATE INDEX communication_access_requests_status_created_at_idx ON public.communication_access_requests USING btree (status, created_at)`

Triggers:

- `communication_access_requests_set_updated_at`: `CREATE TRIGGER communication_access_requests_set_updated_at BEFORE UPDATE ON communication_access_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `conversation_participants`

Membership, and all per-viewer thread state (DB §G2).  Unread count, pinned, starred, archived, muted and the composer draft live here rather than on `conversations`, and DB §14.5 flags exactly why: they are per-viewer, not thread-global. A draft on the thread row would be visible to everyone in it.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 6 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `conversation_id` | uuid | NOT NULL |  | FK → conversations, PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `unread_count` | integer | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `pinned` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `starred` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `archived` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `muted` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `draft` | text | NOT NULL | `''::text` |  | ⚑ definition needed (owner) |
| `favorite` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `last_read_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `joined_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `conversation_participants_unread_non_negative`: `CHECK (unread_count >= 0)`
- FK `conversation_participants_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `conversation_participants_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `conversation_participants_pkey`: `PRIMARY KEY (conversation_id, user_id)`

Indexes:

- `CREATE UNIQUE INDEX conversation_participants_pkey ON public.conversation_participants USING btree (conversation_id, user_id)`
- `CREATE INDEX conversation_participants_user_id_archived_idx ON public.conversation_participants USING btree (user_id, archived)`

Triggers:

- `conversation_participants_a_care_thread_guard`: `CREATE TRIGGER conversation_participants_a_care_thread_guard BEFORE UPDATE ON conversation_participants FOR EACH ROW EXECUTE FUNCTION conversation_participants_care_thread_guard()`
- `conversation_participants_a_care_thread_joined`: `CREATE TRIGGER conversation_participants_a_care_thread_joined BEFORE INSERT ON conversation_participants FOR EACH ROW EXECUTE FUNCTION conversation_participants_care_thread_joined()`
- `partyscope_conversation_participants_trg`: `CREATE TRIGGER partyscope_conversation_participants_trg BEFORE UPDATE OF conversation_id, user_id ON conversation_participants FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('conversation_id', 'user_id')`

### `conversation_shared_links`

Links surfaced in the conversation details drawer (DB §G5).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 3 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `conversation_id` | uuid | NOT NULL |  | FK → conversations | ⚑ definition needed (owner) |
| `label` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `url` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `shared_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `shared_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `conversation_shared_links_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `conversation_shared_links_shared_by_fkey`: `FOREIGN KEY (shared_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `conversation_shared_links_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX conversation_shared_links_conversation_id_idx ON public.conversation_shared_links USING btree (conversation_id)`
- `CREATE UNIQUE INDEX conversation_shared_links_pkey ON public.conversation_shared_links USING btree (id)`

### `conversations`

A messaging thread (DB §G1).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 8 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `kind` | conversation_kind | NOT NULL | `'direct'::conversation_kind` |  | ⚑ definition needed (owner) |
| `topic` | character varying(200) | null |  |  | ⚑ definition needed (owner) |
| `patient_id` | uuid | null |  | FK → hospital_medical_records, FK → patients | The bound patient context (UX 2.8's third pane). Its presence is what makes a thread a *patient thread*, which DB §7 forbids deleting from — archive only, and API §9.5 returns 405 on a delete. |
| `read_only` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `last_activity_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `with_patient` | boolean | NOT NULL | `false` |  | The patient takes part in this thread (#203). `patientId` alone does not say so: it is also the subject of a thread between colleagues. Set at creation, never changed; a CHECK requires the patient and the hospital. |
| `staff_hospital_id` | uuid | null |  | FK → hospitals | The hospital whose staff a conversation between colleagues is between (OD-12): only its current staff open it. Set at creation, never changed; a trigger fills it with the caller's hospital. Empty with a patient. |

Constraints:

- CHECK `conversations_group_needs_topic`: `CHECK (kind <> 'group'::conversation_kind OR topic IS NOT NULL)`
- CHECK `conversations_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `conversations_staff_hospital_check`: `CHECK (staff_hospital_id IS NULL OR NOT with_patient AND (hospital_id IS NULL OR hospital_id = staff_hospital_id))`
- CHECK `conversations_with_patient_scope_check`: `CHECK (NOT with_patient OR patient_id IS NOT NULL AND hospital_id IS NOT NULL AND kind = 'direct'::conversation_kind)`
- FK `conversations_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `conversations_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `conversations_staff_hospital_id_fkey`: `FOREIGN KEY (staff_hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `conversations_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX conversations_deleted_at_idx ON public.conversations USING btree (deleted_at)`
- `CREATE INDEX conversations_hospital_scope_idx ON public.conversations USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX conversations_last_activity_at_idx ON public.conversations USING btree (last_activity_at DESC)`
- `CREATE INDEX conversations_patient_id_idx ON public.conversations USING btree (patient_id)`
- `CREATE UNIQUE INDEX conversations_pkey ON public.conversations USING btree (id)`
- `CREATE INDEX conversations_staff_hospital_idx ON public.conversations USING btree (staff_hospital_id) WHERE (staff_hospital_id IS NOT NULL)`

Triggers:

- `conversations_a_care_thread_guard`: `CREATE TRIGGER conversations_a_care_thread_guard BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_care_thread_guard()`
- `conversations_a_care_thread_opened`: `CREATE TRIGGER conversations_a_care_thread_opened BEFORE INSERT ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_care_thread_opened()`
- `conversations_a_staff_hospital`: `CREATE TRIGGER conversations_a_staff_hospital BEFORE INSERT ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_staff_hospital()`
- `conversations_set_updated_at`: `CREATE TRIGGER conversations_set_updated_at BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `conversations_with_patient_immutable_trg`: `CREATE TRIGGER conversations_with_patient_immutable_trg BEFORE UPDATE OF with_patient ON conversations FOR EACH ROW EXECUTE FUNCTION conversations_with_patient_immutable()`
- `hospitalscope_conversations_trg`: `CREATE TRIGGER hospitalscope_conversations_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON conversations FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `staffscope_conversations_trg`: `CREATE TRIGGER staffscope_conversations_trg BEFORE UPDATE OF staff_hospital_id ON conversations FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('staff_hospital_id')`

### `departments`

The one department list (DB §K1, ADR-004).  ADR-004: "One `departments` table is the single source. All modules reference it by FK." The three diverging per-module string arrays in the frontend become presentation-layer subsets over this table.  `head_staff_id` has no relation field yet — `staff_members` is created in M5.3, and DB §14.2 resolves the resulting FK cycle with a deferred ALTER in that phase. `staff_count` is derived, never stored (§14.5-6).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: off

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(80) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `description` | character varying(300) | NOT NULL | `''::character varying` |  | ⚑ definition needed (owner) |
| `status` | active_status | NOT NULL | `'active'::active_status` |  | ⚑ definition needed (owner) |
| `head_staff_id` | uuid | null |  | FK → staff_members | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `departments_head_staff_id_fkey`: `FOREIGN KEY (head_staff_id) REFERENCES staff_members(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `departments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX departments_deleted_at_idx ON public.departments USING btree (deleted_at)`
- `CREATE UNIQUE INDEX departments_name_key ON public.departments USING btree (name)`
- `CREATE UNIQUE INDEX departments_pkey ON public.departments USING btree (id)`

Triggers:

- `departments_set_updated_at`: `CREATE TRIGGER departments_set_updated_at BEFORE UPDATE ON departments FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `doctor_availability`

The weekly availability grid (DB §S2, ADR-005 §1).  One row per contiguous range on one weekday. A break is a row with `is_break = true` *inside* a working range — which is why there are no `break_start`/`break_end` columns: those would limit a day to one break, and ADR-005 rejects that explicitly.  **A weekday with no rows is a non-working day.** There is no "enabled" boolean, because the absence of rows already says it, and two ways to say the same thing eventually disagree.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctors, FK → doctor_employments, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `weekday` | weekday | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `start_time` | time(0) without time zone | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `end_time` | time(0) without time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `is_break` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |

Constraints:

- CHECK `doctor_availability_end_after_start`: `CHECK (end_time > start_time)`
- CHECK `doctor_availability_hospital_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- FK `doctor_availability_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `doctor_availability_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `doctor_availability_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX doctor_availability_employment_idx ON public.doctor_availability USING btree (doctor_employment_id)`
- `CREATE UNIQUE INDEX doctor_availability_employment_unique ON public.doctor_availability USING btree (doctor_employment_id, weekday, start_time) WHERE (doctor_employment_id IS NOT NULL)`
- `CREATE UNIQUE INDEX doctor_availability_legacy_unique ON public.doctor_availability USING btree (doctor_id, weekday, start_time) WHERE (doctor_employment_id IS NULL)`
- `CREATE UNIQUE INDEX doctor_availability_pkey ON public.doctor_availability USING btree (id)`

Triggers:

- `doctor_availability_set_updated_at`: `CREATE TRIGGER doctor_availability_set_updated_at BEFORE UPDATE ON doctor_availability FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_availability_trg`: `CREATE TRIGGER hospitalscope_availability_trg BEFORE UPDATE OF hospital_id, doctor_employment_id ON doctor_availability FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'doctor_employment_id')`

### `doctor_employments`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctors, part of a UNIQUE key, UNIQUE (partial) | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospital_departments, FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `started_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `ended_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `doctor_employments_dates_check`: `CHECK (ended_at IS NULL OR ended_at >= started_at)`
- FK `doctor_employments_department_hospital_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `doctor_employments_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `doctor_employments_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `doctor_employments_pkey`: `PRIMARY KEY (id)`
- UNIQUE `doctor_employments_id_hospital_doctor_key`: `UNIQUE (id, hospital_id, doctor_id)`
- UNIQUE `doctor_employments_id_hospital_id_key`: `UNIQUE (id, hospital_id)`

Indexes:

- `CREATE INDEX doctor_employments_doctor_started_idx ON public.doctor_employments USING btree (doctor_id, started_at DESC)`
- `CREATE INDEX doctor_employments_hospital_ended_idx ON public.doctor_employments USING btree (hospital_id, ended_at)`
- `CREATE UNIQUE INDEX doctor_employments_id_hospital_doctor_key ON public.doctor_employments USING btree (id, hospital_id, doctor_id)`
- `CREATE UNIQUE INDEX doctor_employments_id_hospital_id_key ON public.doctor_employments USING btree (id, hospital_id)`
- `CREATE UNIQUE INDEX doctor_employments_one_active_per_doctor_key ON public.doctor_employments USING btree (doctor_id) WHERE (ended_at IS NULL)`
- `CREATE UNIQUE INDEX doctor_employments_pkey ON public.doctor_employments USING btree (id)`

Triggers:

- `doctor_employment_revoke_roles_trg`: `CREATE TRIGGER doctor_employment_revoke_roles_trg AFTER UPDATE OF ended_at ON doctor_employments FOR EACH ROW EXECUTE FUNCTION revoke_ended_hospital_affiliation_roles()`
- `hospitalscope_employment_trg`: `CREATE TRIGGER hospitalscope_employment_trg BEFORE UPDATE OF hospital_id ON doctor_employments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `doctor_specialties`

A doctor's specialties, with one flagged primary (ADR-010 group 4).  `doctors.specialty` carries the display string DB §B1 specifies; this table carries the identity. API §5.10 requires reassignment to a **same-specialty** doctor — a comparison that has to run on ids, because "Paediatrics" and "Pediatrics" are two strings and one specialty, and the frontend fixtures contain both.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `doctor_id` | uuid | NOT NULL |  | FK → doctors, PK, UNIQUE (partial) | ⚑ definition needed (owner) |
| `specialty_id` | uuid | NOT NULL |  | FK → specialties, PK | ⚑ definition needed (owner) |
| `is_primary` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `doctor_specialties_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `doctor_specialties_specialty_id_fkey`: `FOREIGN KEY (specialty_id) REFERENCES specialties(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `doctor_specialties_pkey`: `PRIMARY KEY (doctor_id, specialty_id)`

Indexes:

- `CREATE UNIQUE INDEX doctor_specialties_one_primary ON public.doctor_specialties USING btree (doctor_id) WHERE is_primary`
- `CREATE UNIQUE INDEX doctor_specialties_pkey ON public.doctor_specialties USING btree (doctor_id, specialty_id)`
- `CREATE INDEX doctor_specialties_specialty_id_idx ON public.doctor_specialties USING btree (specialty_id)`

### `doctor_time_off`

Absolute-time unavailability (DB §S2, ADR-005 §3).  Separate from the weekly grid because it is a different kind of time: the grid is recurring civil time, this is a specific interval. Conflating them is why DB §S2 specifies two tables.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctors, FK → doctor_employments | ⚑ definition needed (owner) |
| `starts_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `ends_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | character varying(30) | NOT NULL |  |  | vacation \| emergency-block — a varchar with a CHECK: DB §S2 names the values and §6's complete enum inventory does not list them. |
| `auto_behavior` | character varying(30) | NOT NULL |  |  | block-new \| reschedule-existing. ADR-005 RA-005.2 reads the second as a default pre-selection, never as automatic action: the blast-radius confirmation of §7 is mandatory. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |

Constraints:

- CHECK `doctor_time_off_auto_behavior_check`: `CHECK (auto_behavior::text = ANY (ARRAY['block-new'::character varying, 'reschedule-existing'::character varying]::text[]))`
- CHECK `doctor_time_off_end_after_start`: `CHECK (ends_at > starts_at)`
- CHECK `doctor_time_off_hospital_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `doctor_time_off_kind_check`: `CHECK (kind::text = ANY (ARRAY['vacation'::character varying, 'emergency-block'::character varying]::text[]))`
- FK `doctor_time_off_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `doctor_time_off_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `doctor_time_off_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX doctor_time_off_doctor_id_starts_at_ends_at_idx ON public.doctor_time_off USING btree (doctor_id, starts_at, ends_at)`
- `CREATE INDEX doctor_time_off_employment_idx ON public.doctor_time_off USING btree (doctor_employment_id)`
- `CREATE UNIQUE INDEX doctor_time_off_pkey ON public.doctor_time_off USING btree (id)`

Triggers:

- `doctor_time_off_set_updated_at`: `CREATE TRIGGER doctor_time_off_set_updated_at BEFORE UPDATE ON doctor_time_off FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_time_off_trg`: `CREATE TRIGGER hospitalscope_time_off_trg BEFORE UPDATE OF hospital_id, doctor_employment_id ON doctor_time_off FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'doctor_employment_id')`

### `doctor_verification_documents`

Verification documents (DB §S1, UX §3.3 Documents tab).  The three `check_*` booleans are the reviewer's checklist, and the overall verification completes only when every required document is approved — a service rule (M9), not a constraint, because "required" depends on the document kind.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctors | ⚑ definition needed (owner) |
| `kind` | character varying(40) | NOT NULL |  |  | medical_license \| degree_certificate \| national_id \| other. |
| `file_id` | uuid | NOT NULL |  | FK → files | ⚑ definition needed (owner) |
| `uploaded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `expires_on` | date | null |  |  | Expiring documents are flagged in the queue (UX §3.3). |
| `check_authentic` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `check_current` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `check_identity_match` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `decision` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| approved \| rejected. |
| `decided_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `decided_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `reject_reason` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `doctor_verification_documents_decision_check`: `CHECK (decision::text = ANY (ARRAY['pending'::character varying, 'approved'::character varying, 'rejected'::character varying]::text[]))`
- CHECK `doctor_verification_documents_kind_check`: `CHECK (kind::text = ANY (ARRAY['medical_license'::character varying, 'degree_certificate'::character varying, 'national_id'::character varying, 'other'::character varying]::text[]))`
- CHECK `doctor_verification_documents_reject_reason_required`: `CHECK (decision::text <> 'rejected'::text OR reject_reason IS NOT NULL)`
- FK `doctor_verification_documents_decided_by_fkey`: `FOREIGN KEY (decided_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `doctor_verification_documents_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `doctor_verification_documents_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `doctor_verification_documents_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX doctor_verification_documents_decision_idx ON public.doctor_verification_documents USING btree (decision)`
- `CREATE INDEX doctor_verification_documents_deleted_at_idx ON public.doctor_verification_documents USING btree (deleted_at)`
- `CREATE INDEX doctor_verification_documents_doctor_id_idx ON public.doctor_verification_documents USING btree (doctor_id)`
- `CREATE UNIQUE INDEX doctor_verification_documents_pkey ON public.doctor_verification_documents USING btree (id)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON doctor_verification_documents FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `doctor_verification_documents_decision_guard`: `CREATE TRIGGER doctor_verification_documents_decision_guard BEFORE INSERT OR UPDATE ON doctor_verification_documents FOR EACH ROW EXECUTE FUNCTION doctor_verification_documents_decision_guard()`
- `doctor_verification_documents_set_updated_at`: `CREATE TRIGGER doctor_verification_documents_set_updated_at BEFORE UPDATE ON doctor_verification_documents FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `doctors`

The doctor's professional profile (DB §B1).  A 1:1 extension of `users` for accounts holding the doctor role, and "the SINGLE SOURCE OF TRUTH for the signed-in doctor's identity" (`DoctorProfileProvider`). Admin-side lifecycle lives here too: verification, suspension and the rating the satisfaction surveys feed.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, UNIQUE | ⚑ definition needed (owner) |
| `photo_url` | text | null |  |  | ⚑ definition needed (owner) |
| `full_name` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(60) | null |  |  | ⚑ definition needed (owner) |
| `specialty` | character varying(60) | NOT NULL |  |  | The primary specialty as a display string, per DB §B1. The id-bearing form is `doctor_specialties`, which is what API §5.10's same-specialty reassignment rule can actually be enforced against. |
| `license_number` | character varying(40) | NOT NULL |  | UNIQUE | Unique: a licence number identifies one practitioner. Edits trigger re-verification (UX 2.11), which the service layer enforces.  **This column is the professional registration number** — the value ADR-035 collects at doctor registration. It is a professional identifier and never a login credential: nothing in `modules/auth` reads it to authenticate anyone, and `users.email` remains the only thing a sign-in is keyed on. |
| `license_expires_on` | date | null |  |  | ⚑ definition needed (owner) |
| `employee_id` | character varying(40) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `hospital` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `years_of_experience` | smallint | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `languages` | text[] | NOT NULL | `ARRAY[]::text[]` |  | `text[]` for the bounded string lists of DB §14.3. A child table would be five joins for data that is only ever read whole, and the caps are CHECK constraints rather than schema shape. |
| `biography` | text | null |  |  | ⚑ definition needed (owner) |
| `education` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `certifications` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `skills` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `linkedin_url` | text | null |  |  | ⚑ definition needed (owner) |
| `website_url` | text | null |  |  | ⚑ definition needed (owner) |
| `emergency_contact_name` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `emergency_contact_phone` | character varying(30) | null |  |  | ⚑ definition needed (owner) |
| `contact_email` | citext | NOT NULL |  |  | ⚑ definition needed (owner) |
| `contact_phone` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `office_location` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `office_hours` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `verification_status` | doctor_verification_status | NOT NULL | `'pending'::doctor_verification_status` |  | ⚑ definition needed (owner) |
| `verified_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `verified_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `practice_status` | doctor_practice_status | NOT NULL | `'active'::doctor_practice_status` |  | ⚑ definition needed (owner) |
| `rating_avg` | numeric(3,2) | null |  |  | Derived from satisfaction surveys, stored so the admin roster can sort on it (UX §3.2 Rating column). |
| `default_duration_min` | smallint | NOT NULL | `30` |  | Scheduling defaults (ADR-005 §2). They live on the doctor rather than on each availability row: they describe how this doctor books, not when. `default_duration_min` is constrained to the fixed set the API contract names. |
| `buffer_min` | smallint | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `professional_category` | character varying(40) | null |  |  | The register the number belongs to — `physician`, `dentist`, `pharmacist`, `nurse`, `technician` (ADR-035 §4).  A varchar rather than a native enum, and that is the whole point of the column. Medora is specified to be jurisdiction-neutral, and the category vocabulary is a *property of the register* a practitioner is listed on — SCFHS names five, another regulator names a different set. A Postgres enum would freeze one country's list into the schema and make every future jurisdiction a migration; a varchar lets the validated vocabulary live in the DTO, where a second register can be added without touching the database.  Nullable because every `doctors` row predating ADR-035 has no value for it and inventing one would be fabricating regulatory data. |

Constraints:

- CHECK `doctors_biography_length`: `CHECK (char_length(biography) <= 600)`
- CHECK `doctors_buffer_non_negative`: `CHECK (buffer_min >= 0)`
- CHECK `doctors_certifications_max`: `CHECK (COALESCE(array_length(certifications, 1), 0) <= 8)`
- CHECK `doctors_default_duration_allowed`: `CHECK (default_duration_min = ANY (ARRAY[15, 20, 30, 45, 60]))`
- CHECK `doctors_education_max`: `CHECK (COALESCE(array_length(education, 1), 0) <= 8)`
- CHECK `doctors_languages_max`: `CHECK (COALESCE(array_length(languages, 1), 0) <= 8)`
- CHECK `doctors_rating_avg_range`: `CHECK (rating_avg IS NULL OR rating_avg >= 0::numeric AND rating_avg <= 5::numeric)`
- CHECK `doctors_skills_max`: `CHECK (COALESCE(array_length(skills, 1), 0) <= 12)`
- CHECK `doctors_years_of_experience_range`: `CHECK (years_of_experience >= 0 AND years_of_experience <= 70)`
- FK `doctors_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `doctors_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `doctors_verified_by_fkey`: `FOREIGN KEY (verified_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `doctors_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX doctors_deleted_at_idx ON public.doctors USING btree (deleted_at)`
- `CREATE INDEX doctors_department_id_idx ON public.doctors USING btree (department_id)`
- `CREATE UNIQUE INDEX doctors_employee_id_key ON public.doctors USING btree (employee_id)`
- `CREATE UNIQUE INDEX doctors_license_number_key ON public.doctors USING btree (license_number)`
- `CREATE UNIQUE INDEX doctors_pkey ON public.doctors USING btree (id)`
- `CREATE INDEX doctors_practice_status_idx ON public.doctors USING btree (practice_status)`
- `CREATE UNIQUE INDEX doctors_user_id_key ON public.doctors USING btree (user_id)`
- `CREATE INDEX doctors_verification_status_idx ON public.doctors USING btree (verification_status)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON doctors FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `doctors_set_updated_at`: `CREATE TRIGGER doctors_set_updated_at BEFORE UPDATE ON doctors FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `doctors_verification_guard`: `CREATE TRIGGER doctors_verification_guard BEFORE UPDATE ON doctors FOR EACH ROW EXECUTE FUNCTION doctors_verification_guard()`

### `document_templates`

A document template (DB §K12).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: off

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | template_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `description` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `usage_count` | integer | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `archived` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `author_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `body` | text | null |  |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | null |  |  | From `database/medora.dbml`, optional for the reason `Policy` gives. Its `active` is not added: it is `NOT archived`, and two flags for one fact would disagree the first time only one is written. |

Constraints:

- CHECK `document_templates_usage_count_non_negative`: `CHECK (usage_count >= 0)`
- FK `document_templates_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `document_templates_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX document_templates_deleted_at_idx ON public.document_templates USING btree (deleted_at)`
- `CREATE INDEX document_templates_kind_archived_idx ON public.document_templates USING btree (kind, archived)`
- `CREATE UNIQUE INDEX document_templates_pkey ON public.document_templates USING btree (id)`

Triggers:

- `document_templates_set_updated_at`: `CREATE TRIGGER document_templates_set_updated_at BEFORE UPDATE ON document_templates FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `domain_events`

The transactional outbox (RM M19.1; ADR-019 §4 defined the port).  ## Why a table and not a queue client  A module that needs another module's *behaviour* publishes a message (ADR-019 §4). Publishing to a broker from inside a request is the failure the outbox pattern exists to prevent: the broker accepts the message, the transaction then rolls back, and an event now exists for a fact that never happened. Writing the row **inside the caller's transaction** makes the event and the fact atomic — either both land or neither does.  Draining this table into BullMQ is **M30.1**, which owns the queue registry, retries and dead-lettering. Until then M19.2's dispatcher claims rows directly; what M30 adds is the schedule and the retry policy, not the fan-out.  ## `dedupe_key` is UNIQUE, and that is the idempotency guarantee  Delivery is at-least-once by design (ADR-019 §4), so a publisher may retry. A plain UNIQUE over a nullable column is exactly the rule wanted: every message that names a key is deduplicated, and one that declines to name one never is, because Postgres permits many NULLs.

Tenant class: **Internal/system** · Sensitivity: **Audit** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `topic` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `payload` | jsonb | NOT NULL |  |  | Scalar identifiers only — never clinical content (MG §11.6). |
| `dedupe_key` | character varying(200) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `correlation_id` | character varying(64) | null |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| delivered \| failed — closed by CHECK, like `notification_deliveries.status` (ADR-010 group 7). |
| `attempts` | integer | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `delivered_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `last_error` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | ⚑ definition needed (owner) |
| `next_attempt_at` | timestamp(3) with time zone | null |  |  | The earliest time of the next attempt; NULL means now (#335). |

Constraints:

- CHECK `domain_events_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'delivered'::character varying, 'failed'::character varying]::text[]))`
- FK `domain_events_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `domain_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX domain_events_dedupe_key_key ON public.domain_events USING btree (dedupe_key)`
- `CREATE INDEX domain_events_hospital_created_idx ON public.domain_events USING btree (hospital_id, created_at)`
- `CREATE INDEX domain_events_pending_claim_idx ON public.domain_events USING btree (attempts, created_at) WHERE ((status)::text = 'pending'::text)`
- `CREATE UNIQUE INDEX domain_events_pkey ON public.domain_events USING btree (id)`
- `CREATE INDEX domain_events_status_created_at_idx ON public.domain_events USING btree (status, created_at)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON domain_events FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `domain_events_stamp_hospital`: `CREATE TRIGGER domain_events_stamp_hospital BEFORE INSERT ON domain_events FOR EACH ROW EXECUTE FUNCTION domain_events_stamp_hospital()`
- `hospitalscope_domain_events_trg`: `CREATE TRIGGER hospitalscope_domain_events_trg BEFORE UPDATE OF hospital_id ON domain_events FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `drug_interactions`

Pairwise interaction reference (ADR-010 group 8 — IN).  IN because RM M13.2 specifies a **severity-graded** screen, and one canned note per drug cannot grade anything: it says the same thing whatever the other drug is.  The pair is stored **once**, ordered, with a CHECK forcing `medication_a_id < medication_b_id`. Storing both directions would let the two rows disagree about severity, which for an interaction check is the worst possible failure — the answer would depend on which drug the caller happened to name first.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `medication_a_id` | uuid | NOT NULL |  | FK → medications, part of a UNIQUE key | ⚑ definition needed (owner) |
| `medication_b_id` | uuid | NOT NULL |  | FK → medications, part of a UNIQUE key | ⚑ definition needed (owner) |
| `severity` | safety_warning_severity | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `detail` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `management` | text | null |  |  | The clinical action, e.g. "Monitor INR closely". Distinct from `detail`, which explains the mechanism. |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `drug_interactions_pair_ordered`: `CHECK (medication_a_id < medication_b_id)`
- FK `drug_interactions_medication_a_id_fkey`: `FOREIGN KEY (medication_a_id) REFERENCES medications(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `drug_interactions_medication_b_id_fkey`: `FOREIGN KEY (medication_b_id) REFERENCES medications(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `drug_interactions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX drug_interactions_medication_a_id_medication_b_id_key ON public.drug_interactions USING btree (medication_a_id, medication_b_id)`
- `CREATE INDEX drug_interactions_medication_b_id_idx ON public.drug_interactions USING btree (medication_b_id)`
- `CREATE UNIQUE INDEX drug_interactions_pkey ON public.drug_interactions USING btree (id)`

Triggers:

- `drug_interactions_set_updated_at`: `CREATE TRIGGER drug_interactions_set_updated_at BEFORE UPDATE ON drug_interactions FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `exceptional_access_grants`

Break-Glass / Exceptional Access and Emergency Override (§2.11). One row is one narrowly scoped, time-limited grant: one requester, one patient Medical Record at one hospital, an explicit list of data categories. Status moves PENDING → ACTIVE (or REJECTED); ACTIVE ends by expiry or revocation. Every actual read under a grant is audited with the grant id (`exceptional_access.read`).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `kind` | character varying(20) | NOT NULL |  |  | EXCEPTIONAL (approval per hospital policy) or EMERGENCY (override, starts at once, always reviewed retrospectively). |
| `requester_user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | NOT NULL |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `categories` | character varying(40)[] | null |  |  | Data categories in scope (identity, records, labs, prescriptions, …). |
| `reason` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'PENDING'::character varying` |  | ⚑ definition needed (owner) |
| `requires_approval` | boolean | NOT NULL |  |  | ⚑ definition needed (owner) |
| `approver_user_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `decided_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `decision_note` | text | null |  |  | ⚑ definition needed (owner) |
| `reauthenticated_at` | timestamp(3) with time zone | NOT NULL |  |  | When the requester last proved their credentials (re-authentication). |
| `duration_minutes` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `starts_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `reviewed_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `reviewed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `review_outcome` | character varying(20) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `review_note` | text | null |  |  | The reviewer's note on a retrospective Emergency Override review (ADR-059). Written once, with `reviewed_at`. |
| `review_status` | character varying(20) | null |  |  | Post-event review of an Emergency Override (ADR-059): PENDING until the review is recorded, then REVIEWED. NULL for Exceptional Access. Set by the database on insert, never by the caller. |
| `review_due_at` | timestamp(3) with time zone | null |  |  | Start + 24 h. Immutable; a PENDING review past it is overdue. |

Constraints:

- CHECK `exceptional_access_grants_approval_check`: `CHECK (status::text <> 'ACTIVE'::text OR NOT requires_approval OR approver_user_id IS NOT NULL)`
- CHECK `exceptional_access_grants_categories_check`: `CHECK (cardinality(categories) > 0)`
- CHECK `exceptional_access_grants_categories_vocabulary_check`: `CHECK (categories IS NOT NULL AND categories <@ ARRAY['identity'::character varying(40), 'records'::character varying(40), 'labs'::character varying(40), 'prescriptions'::character varying(40), 'allergies'::character varying(40)])`
- CHECK `exceptional_access_grants_duration_check`: `CHECK (duration_minutes >= 1 AND duration_minutes <= 1440)`
- CHECK `exceptional_access_grants_exceptional_approved_check`: `CHECK (kind::text <> 'EXCEPTIONAL'::text OR status::text <> 'ACTIVE'::text OR approver_user_id IS NOT NULL)`
- CHECK `exceptional_access_grants_independent_approver_check`: `CHECK (approver_user_id IS NULL OR approver_user_id <> requester_user_id)`
- CHECK `exceptional_access_grants_kind_check`: `CHECK (kind::text = ANY (ARRAY['EXCEPTIONAL'::character varying, 'EMERGENCY'::character varying]::text[]))`
- CHECK `exceptional_access_grants_reason_check`: `CHECK (length(btrim(reason)) >= 12)`
- CHECK `exceptional_access_grants_review_check`: `CHECK ((review_status IS NULL) = (review_due_at IS NULL) AND (review_status IS NULL OR kind::text = 'EMERGENCY'::text AND (review_status::text = ANY (ARRAY['PENDING'::character varying, 'REVIEWED'::character varying]::text[])) AND (review_status::text = 'REVIEWED'::text) = (reviewed_at IS NOT NULL)) AND (kind::text <> 'EMERGENCY'::text OR review_status IS NOT NULL))`
- CHECK `exceptional_access_grants_review_outcome_check`: `CHECK (review_outcome IS NULL OR (review_outcome::text = ANY (ARRAY['JUSTIFIED'::character varying, 'UNJUSTIFIED'::character varying]::text[])))`
- CHECK `exceptional_access_grants_reviewer_check`: `CHECK (reviewed_by IS NULL OR reviewed_by <> requester_user_id)`
- CHECK `exceptional_access_grants_status_check`: `CHECK (status::text = ANY (ARRAY['PENDING'::character varying, 'ACTIVE'::character varying, 'REJECTED'::character varying, 'REVOKED'::character varying, 'EXPIRED'::character varying]::text[]))`
- CHECK `exceptional_access_grants_window_check`: `CHECK (status::text <> 'ACTIVE'::text OR starts_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at > starts_at)`
- FK `exceptional_access_grants_approver_user_id_fkey`: `FOREIGN KEY (approver_user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `exceptional_access_grants_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `exceptional_access_grants_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `exceptional_access_grants_record_scope_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `exceptional_access_grants_requester_user_id_fkey`: `FOREIGN KEY (requester_user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `exceptional_access_grants_reviewed_by_fkey`: `FOREIGN KEY (reviewed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `exceptional_access_grants_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX exceptional_access_grants_hospital_status_idx ON public.exceptional_access_grants USING btree (hospital_id, status)`
- `CREATE INDEX exceptional_access_grants_patient_idx ON public.exceptional_access_grants USING btree (patient_id)`
- `CREATE UNIQUE INDEX exceptional_access_grants_pkey ON public.exceptional_access_grants USING btree (id)`
- `CREATE INDEX exceptional_access_grants_requester_status_idx ON public.exceptional_access_grants USING btree (requester_user_id, status)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON exceptional_access_grants FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `b0_lifecycle_guard`: `CREATE TRIGGER b0_lifecycle_guard BEFORE INSERT OR DELETE OR UPDATE ON exceptional_access_grants FOR EACH ROW EXECUTE FUNCTION exceptional_access_grants_lifecycle_guard()`
- `b1_review_defaults`: `CREATE TRIGGER b1_review_defaults BEFORE INSERT ON exceptional_access_grants FOR EACH ROW EXECUTE FUNCTION exceptional_access_grants_review_defaults()`

### `files`

The central file register (DB §11).  Required by patient documents, record and lab attachments, message attachments and verification documents — every one of which currently carries a "Null until the files service exists" comment in the frontend. The row exists before the object does: M25 fills in the storage service behind `storage_key`.  `storage_key` is an object-store key, never a public URL. A URL in this column would be a signed link with an expiry stored as if it were an identity.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 12 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `storage_key` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `original_name` | character varying(255) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `mime_type` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_bytes` | bigint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `checksum_sha256` | character(64) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | character varying(30) | NOT NULL |  |  | One of the eight DB §11 values, closed by CHECK rather than by an enum: §6's complete enum inventory does not list this vocabulary. |
| `uploaded_by` | uuid | null |  | FK → users | FK added by the M5.2 migration — see `role_permissions.granted_by`. |
| `scanned_at` | timestamp(3) with time zone | null |  |  | The malware-scan gate — UX 2.8: "attachments are scanned before download links activate". Null means not yet scanned, which is not the same as clean, and the download path must treat it that way. |
| `scan_result` | character varying(20) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | ⚑ definition needed (owner) |

Constraints:

- CHECK `files_kind_check`: `CHECK (kind::text = ANY (ARRAY['profile_photo'::character varying, 'patient_document'::character varying, 'record_attachment'::character varying, 'lab_attachment'::character varying, 'message_attachment'::character varying, 'verification_document'::character varying, 'branding_asset'::character varying, 'backup_artifact'::character varying]::text[]))`
- CHECK `files_scan_result_check`: `CHECK (scan_result IS NULL OR (scan_result::text = ANY (ARRAY['clean'::character varying, 'infected'::character varying, 'error'::character varying]::text[])))`
- FK `files_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `files_uploaded_by_fkey`: `FOREIGN KEY (uploaded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `files_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX files_deleted_at_idx ON public.files USING btree (deleted_at)`
- `CREATE INDEX files_hospital_id_idx ON public.files USING btree (hospital_id)`
- `CREATE UNIQUE INDEX files_pkey ON public.files USING btree (id)`

Triggers:

- `files_attached_owner_immutable_trg`: `CREATE TRIGGER files_attached_owner_immutable_trg BEFORE UPDATE OF hospital_id ON files FOR EACH ROW EXECUTE FUNCTION prevent_attached_file_reassignment()`
- `hospitalscope_files_trg`: `CREATE TRIGGER hospitalscope_files_trg BEFORE UPDATE OF hospital_id ON files FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `holidays`

Public and clinic holidays (DB §K7).

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `date` | date | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `kind` | holiday_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `recurring` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals, part of a UNIQUE key (partial) | #261 (D-02): the hospital that owns this holiday. NULL = legacy row with no recorded owner (never inferred, #17); set once, never changed. |

Constraints:

- FK `holidays_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `holidays_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX holidays_date_idx ON public.holidays USING btree (date)`
- `CREATE INDEX holidays_deleted_at_idx ON public.holidays USING btree (deleted_at)`
- `CREATE UNIQUE INDEX holidays_hospital_name_date_key ON public.holidays USING btree (hospital_id, name, date) WHERE (hospital_id IS NOT NULL)`
- `CREATE UNIQUE INDEX holidays_name_date_key ON public.holidays USING btree (name, date) WHERE (hospital_id IS NULL)`
- `CREATE UNIQUE INDEX holidays_pkey ON public.holidays USING btree (id)`

Triggers:

- `holidays_set_updated_at`: `CREATE TRIGGER holidays_set_updated_at BEFORE UPDATE ON holidays FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_holiday_trg`: `CREATE TRIGGER hospitalscope_holiday_trg BEFORE UPDATE OF hospital_id ON holidays FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospital_departments`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `name` | character varying(80) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `description` | character varying(300) | NOT NULL | `''::character varying` |  | ⚑ definition needed (owner) |
| `status` | active_status | NOT NULL | `'active'::active_status` |  | ⚑ definition needed (owner) |
| `catalogue_department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `hospital_departments_catalogue_department_id_fkey`: `FOREIGN KEY (catalogue_department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_departments_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_departments_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospital_departments_hospital_id_name_key`: `UNIQUE (hospital_id, name)`
- UNIQUE `hospital_departments_id_hospital_id_key`: `UNIQUE (id, hospital_id)`

Indexes:

- `CREATE INDEX hospital_departments_catalogue_department_idx ON public.hospital_departments USING btree (catalogue_department_id)`
- `CREATE INDEX hospital_departments_deleted_at_idx ON public.hospital_departments USING btree (deleted_at)`
- `CREATE UNIQUE INDEX hospital_departments_hospital_id_name_key ON public.hospital_departments USING btree (hospital_id, name)`
- `CREATE INDEX hospital_departments_hospital_status_idx ON public.hospital_departments USING btree (hospital_id, status)`
- `CREATE UNIQUE INDEX hospital_departments_id_hospital_id_key ON public.hospital_departments USING btree (id, hospital_id)`
- `CREATE UNIQUE INDEX hospital_departments_pkey ON public.hospital_departments USING btree (id)`

Triggers:

- `hospitalscope_department_trg`: `CREATE TRIGGER hospitalscope_department_trg BEFORE UPDATE OF hospital_id ON hospital_departments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospital_insurance_coverage`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `provider_id` | uuid | NOT NULL |  | FK → insurance_providers, part of a UNIQUE key | ⚑ definition needed (owner) |
| `plan_code` | character varying(60) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `plan_name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `starts_on` | date | null |  |  | ⚑ definition needed (owner) |
| `ends_on` | date | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `hospital_insurance_coverage_dates_check`: `CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)`
- FK `hospital_insurance_coverage_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_insurance_coverage_provider_id_fkey`: `FOREIGN KEY (provider_id) REFERENCES insurance_providers(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_insurance_coverage_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospital_insurance_coverage_plan_key`: `UNIQUE (hospital_id, provider_id, plan_code)`

Indexes:

- `CREATE INDEX hospital_insurance_coverage_hospital_active_idx ON public.hospital_insurance_coverage USING btree (hospital_id, active)`
- `CREATE UNIQUE INDEX hospital_insurance_coverage_pkey ON public.hospital_insurance_coverage USING btree (id)`
- `CREATE UNIQUE INDEX hospital_insurance_coverage_plan_key ON public.hospital_insurance_coverage USING btree (hospital_id, provider_id, plan_code)`

Triggers:

- `hospitalscope_insurance_trg`: `CREATE TRIGGER hospitalscope_insurance_trg BEFORE UPDATE OF hospital_id ON hospital_insurance_coverage FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospital_locations`

Physical location belonging to one hospital. The direct foreign key prevents an orphan; tenant-scoped use is added with dependent models.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `address_line_1` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `address_line_2` | character varying(200) | null |  |  | ⚑ definition needed (owner) |
| `city` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `region` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `postal_code` | character varying(24) | null |  |  | ⚑ definition needed (owner) |
| `country_code` | character varying(2) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `latitude` | numeric(9,6) | null |  |  | ⚑ definition needed (owner) |
| `longitude` | numeric(9,6) | null |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'ACTIVE'::character varying` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `timezone` | character varying(64) | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `hospital_locations_coordinates_check`: `CHECK ((latitude IS NULL) = (longitude IS NULL) AND (latitude IS NULL OR latitude >= '-90'::integer::numeric AND latitude <= 90::numeric AND longitude >= '-180'::integer::numeric AND longitude <= 180::numeric))`
- CHECK `hospital_locations_status_check`: `CHECK (status::text = ANY (ARRAY['ACTIVE'::character varying, 'INACTIVE'::character varying]::text[]))`
- FK `hospital_locations_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_locations_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospital_locations_hospital_id_name_key`: `UNIQUE (hospital_id, name)`

Indexes:

- `CREATE INDEX hospital_locations_deleted_at_idx ON public.hospital_locations USING btree (deleted_at)`
- `CREATE UNIQUE INDEX hospital_locations_hospital_id_name_key ON public.hospital_locations USING btree (hospital_id, name)`
- `CREATE INDEX hospital_locations_hospital_id_status_idx ON public.hospital_locations USING btree (hospital_id, status)`
- `CREATE UNIQUE INDEX hospital_locations_pkey ON public.hospital_locations USING btree (id)`

Triggers:

- `hospital_locations_timezone_iana_trg`: `CREATE TRIGGER hospital_locations_timezone_iana_trg BEFORE INSERT OR UPDATE OF timezone ON hospital_locations FOR EACH ROW EXECUTE FUNCTION validate_facility_iana_timezone()`
- `hospitalscope_location_trg`: `CREATE TRIGGER hospitalscope_location_trg BEFORE UPDATE OF hospital_id ON hospital_locations FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospital_medical_record_conditions`

A chronic condition as one hospital records it.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | NOT NULL |  | FK → hospital_medical_records, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `condition_id` | uuid | NOT NULL |  | FK → chronic_conditions, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `diagnosed_on` | date | null |  |  | ⚑ definition needed (owner) |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `hospital_medical_record_conditions_condition_id_fkey`: `FOREIGN KEY (condition_id) REFERENCES chronic_conditions(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_medical_record_conditions_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_medical_record_conditions_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `hospital_medical_record_conditions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX hospital_medical_record_conditions_active_key ON public.hospital_medical_record_conditions USING btree (hospital_medical_record_id, condition_id) WHERE (deleted_at IS NULL)`
- `CREATE INDEX hospital_medical_record_conditions_condition_idx ON public.hospital_medical_record_conditions USING btree (condition_id)`
- `CREATE INDEX hospital_medical_record_conditions_hospital_deleted_idx ON public.hospital_medical_record_conditions USING btree (hospital_id, deleted_at)`
- `CREATE UNIQUE INDEX hospital_medical_record_conditions_pkey ON public.hospital_medical_record_conditions USING btree (id)`

Triggers:

- `hospitalscope_condition_trg`: `CREATE TRIGGER hospitalscope_condition_trg BEFORE UPDATE OF hospital_medical_record_id, hospital_id, patient_id ON hospital_medical_record_conditions FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_medical_record_id', 'hospital_id', 'patient_id')`

### `hospital_medical_records`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 9 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients, part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | This hospital removed the patient from its own list. The record and its clinical rows stay, and no other hospital's record changes. |

Constraints:

- FK `hospital_medical_records_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_medical_records_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_medical_records_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospital_medical_records_id_hospital_patient_key`: `UNIQUE (id, hospital_id, patient_id)`
- UNIQUE `hospital_medical_records_patient_hospital_key`: `UNIQUE (patient_id, hospital_id)`

Indexes:

- `CREATE INDEX hospital_medical_records_hospital_created_idx ON public.hospital_medical_records USING btree (hospital_id, created_at DESC)`
- `CREATE UNIQUE INDEX hospital_medical_records_id_hospital_patient_key ON public.hospital_medical_records USING btree (id, hospital_id, patient_id)`
- `CREATE UNIQUE INDEX hospital_medical_records_patient_hospital_key ON public.hospital_medical_records USING btree (patient_id, hospital_id)`
- `CREATE UNIQUE INDEX hospital_medical_records_pkey ON public.hospital_medical_records USING btree (id)`

Triggers:

- `hospital_medical_records_opened`: `CREATE TRIGGER hospital_medical_records_opened AFTER INSERT ON hospital_medical_records FOR EACH ROW EXECUTE FUNCTION hospital_medical_record_opened()`
- `hospital_medical_records_removal_guard`: `CREATE TRIGGER hospital_medical_records_removal_guard BEFORE UPDATE OF deleted_at ON hospital_medical_records FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL AND row_security_active('hospital_medical_records'::regclass::oid)) EXECUTE FUNCTION hospital_medical_records_removal_guard()`
- `hospitalscope_medical_record_trg`: `CREATE TRIGGER hospitalscope_medical_record_trg BEFORE UPDATE OF patient_id, hospital_id ON hospital_medical_records FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('patient_id', 'hospital_id')`

### `hospital_patient_states`

What one hospital decides about a patient: status and risk level. One row per Hospital Medical Record, made by a trigger when the record is opened. Not columns of the record: an approved `identity` grant opens another hospital's record row, and does not cover a clinical judgement.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 4 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `hospital_medical_record_id` | uuid | NOT NULL |  | FK → hospital_medical_records, PK | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospital_medical_records, PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, PK | ⚑ definition needed (owner) |
| `status` | patient_status | NOT NULL | `'active'::patient_status` |  | ⚑ definition needed (owner) |
| `risk_level` | risk_level | NOT NULL | `'not_assessed'::risk_level` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `risk_assessed_by` | uuid | null |  | FK → users | Who assessed the level, and when: written by the database. NULL beside a level is one from before it was recorded, which nothing confirms. |
| `risk_assessed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `medical_notes` | text | null |  |  | This hospital's own note about the patient. |

Constraints:

- CHECK `hospital_patient_states_risk_assessed_check`: `CHECK ((risk_assessed_at IS NOT NULL OR risk_assessed_by IS NULL) AND (risk_level <> 'not_assessed'::risk_level OR risk_assessed_at IS NULL))`
- FK `hospital_patient_states_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `hospital_patient_states_risk_assessed_by_fkey`: `FOREIGN KEY (risk_assessed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `hospital_patient_states_pkey`: `PRIMARY KEY (hospital_medical_record_id, hospital_id, patient_id)`

Indexes:

- `CREATE UNIQUE INDEX hospital_patient_states_pkey ON public.hospital_patient_states USING btree (hospital_medical_record_id, hospital_id, patient_id)`

Triggers:

- `hospital_patient_states_risk_guard`: `CREATE TRIGGER hospital_patient_states_risk_guard BEFORE INSERT OR UPDATE OF risk_level, risk_assessed_by, risk_assessed_at ON hospital_patient_states FOR EACH ROW EXECUTE FUNCTION hospital_patient_states_risk_guard()`
- `hospital_patient_states_set_updated_at`: `CREATE TRIGGER hospital_patient_states_set_updated_at BEFORE UPDATE ON hospital_patient_states FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `hospitalscope_patient_state_trg`: `CREATE TRIGGER hospitalscope_patient_state_trg BEFORE UPDATE OF hospital_medical_record_id, hospital_id, patient_id ON hospital_patient_states FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_medical_record_id', 'hospital_id', 'patient_id')`

### `hospital_role_assignments`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, part of a UNIQUE key (partial), UNIQUE (partial) | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → hospitals, FK → hospital_staff_affiliations, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `role_id` | uuid | NOT NULL |  | FK → roles, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `source_doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |
| `source_staff_affiliation_id` | uuid | null |  | FK → hospital_staff_affiliations | ⚑ definition needed (owner) |
| `granted_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `granted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `hospital_role_assignments_source_check`: `CHECK (source_doctor_employment_id IS NULL OR source_staff_affiliation_id IS NULL)`
- FK `hospital_role_assignments_doctor_employment_fkey`: `FOREIGN KEY (source_doctor_employment_id, hospital_id) REFERENCES doctor_employments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_role_assignments_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `hospital_role_assignments_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_role_assignments_role_id_fkey`: `FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_role_assignments_staff_affiliation_fkey`: `FOREIGN KEY (source_staff_affiliation_id, hospital_id) REFERENCES hospital_staff_affiliations(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_role_assignments_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_role_assignments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX hospital_role_assignments_active_key ON public.hospital_role_assignments USING btree (user_id, hospital_id, role_id) WHERE (revoked_at IS NULL)`
- `CREATE INDEX hospital_role_assignments_doctor_source_idx ON public.hospital_role_assignments USING btree (source_doctor_employment_id)`
- `CREATE INDEX hospital_role_assignments_hospital_user_revoked_idx ON public.hospital_role_assignments USING btree (hospital_id, user_id, revoked_at)`
- `CREATE UNIQUE INDEX hospital_role_assignments_one_active_per_user_key ON public.hospital_role_assignments USING btree (user_id) WHERE (revoked_at IS NULL)`
- `CREATE UNIQUE INDEX hospital_role_assignments_pkey ON public.hospital_role_assignments USING btree (id)`
- `CREATE INDEX hospital_role_assignments_role_idx ON public.hospital_role_assignments USING btree (role_id)`
- `CREATE INDEX hospital_role_assignments_staff_source_idx ON public.hospital_role_assignments USING btree (source_staff_affiliation_id)`

Triggers:

- `hospital_role_assignment_source_trg`: `CREATE TRIGGER hospital_role_assignment_source_trg BEFORE INSERT OR UPDATE OF user_id, hospital_id, source_doctor_employment_id, source_staff_affiliation_id ON hospital_role_assignments FOR EACH ROW EXECUTE FUNCTION validate_hospital_role_assignment_source()`
- `hospital_role_assignments_admin_exclusive`: `CREATE TRIGGER hospital_role_assignments_admin_exclusive BEFORE INSERT OR UPDATE ON hospital_role_assignments FOR EACH ROW EXECUTE FUNCTION hospital_admin_assignment_exclusive()`
- `hospitalscope_role_assignment_trg`: `CREATE TRIGGER hospitalscope_role_assignment_trg BEFORE UPDATE OF hospital_id ON hospital_role_assignments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospital_staff_affiliations`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `staff_id` | uuid | NOT NULL |  | FK → staff_members, part of a UNIQUE key, part of a UNIQUE key (partial), UNIQUE (partial) | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospital_departments, FK → hospitals, part of a UNIQUE key, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `started_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `ended_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `permission_labels` | jsonb | null |  |  | #383 Part A: DISPLAY-ONLY labels shown on the staff record at this hospital, the per-hospital form of `staff_members.permissions`. They are not `permissions.code` values and must never be read for authorization: authorization runs off `user_permissions` and hospital role assignments only. SQL NULL means "not set for this hospital yet": readers fall back to `staff_members.permissions`; an empty array `[]` means "set, no labels". jsonb, not text[], because Prisma Client reads a NULL text[] as [] and cannot write NULL to a list, which would erase that distinction (pinned by test/staff-affiliation-permission-labels.e2e-spec.ts). A CHECK constraint admits only NULL or a JSON array of strings; write NULL with `Prisma.DbNull` (the JSON literal null is refused). |
| `presence_status` | presence_status | null |  |  | #383 Part A: presence at this hospital (owner decision D6: presence is hospital-specific). NULL means "not set for this hospital yet": readers fall back to `staff_members.status`. Same enum as the global column. |
| `title` | character varying(80) | null |  |  | #383 Part A (D-261-05): the staff member's job title at this hospital. NULL means "not set for this hospital yet": readers fall back to `staff_members.title`. Nothing writes it yet, and no existing value is copied here (no backfill; Part B is blocked). |
| `working_hours` | character varying(80) | null |  |  | #383 Part A: working hours at this hospital, the same free-text shape as `staff_members.working_hours`. NULL means "not set for this hospital yet": readers fall back to `staff_members.working_hours`. |

Constraints:

- CHECK `hospital_staff_affiliations_dates_check`: `CHECK (ended_at IS NULL OR ended_at >= started_at)`
- CHECK `hospital_staff_affiliations_permission_labels_check`: `CHECK (permission_labels IS NULL OR jsonb_typeof(permission_labels) = 'array'::text AND NOT jsonb_path_exists(permission_labels, 'strict $[*]?(@.type() != "string")'::jsonpath))`
- FK `hospital_staff_affiliations_department_hospital_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_staff_affiliations_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `hospital_staff_affiliations_staff_id_fkey`: `FOREIGN KEY (staff_id) REFERENCES staff_members(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `hospital_staff_affiliations_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospital_staff_affiliations_id_hospital_id_key`: `UNIQUE (id, hospital_id)`
- UNIQUE `hospital_staff_affiliations_id_hospital_staff_key`: `UNIQUE (id, hospital_id, staff_id)`

Indexes:

- `CREATE INDEX hospital_staff_affiliations_hospital_ended_idx ON public.hospital_staff_affiliations USING btree (hospital_id, ended_at)`
- `CREATE UNIQUE INDEX hospital_staff_affiliations_id_hospital_id_key ON public.hospital_staff_affiliations USING btree (id, hospital_id)`
- `CREATE UNIQUE INDEX hospital_staff_affiliations_id_hospital_staff_key ON public.hospital_staff_affiliations USING btree (id, hospital_id, staff_id)`
- `CREATE UNIQUE INDEX hospital_staff_affiliations_one_active_per_hospital_key ON public.hospital_staff_affiliations USING btree (staff_id, hospital_id) WHERE (ended_at IS NULL)`
- `CREATE UNIQUE INDEX hospital_staff_affiliations_one_active_per_staff_key ON public.hospital_staff_affiliations USING btree (staff_id) WHERE (ended_at IS NULL)`
- `CREATE UNIQUE INDEX hospital_staff_affiliations_pkey ON public.hospital_staff_affiliations USING btree (id)`
- `CREATE INDEX hospital_staff_affiliations_staff_started_idx ON public.hospital_staff_affiliations USING btree (staff_id, started_at DESC)`

Triggers:

- `hospital_staff_affiliation_revoke_roles_trg`: `CREATE TRIGGER hospital_staff_affiliation_revoke_roles_trg AFTER UPDATE OF ended_at ON hospital_staff_affiliations FOR EACH ROW EXECUTE FUNCTION revoke_ended_hospital_affiliation_roles()`
- `hospitalscope_staff_affiliation_trg`: `CREATE TRIGGER hospitalscope_staff_affiliation_trg BEFORE UPDATE OF hospital_id ON hospital_staff_affiliations FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`

### `hospitals`

Hospital tenant boundary. New additive foundation; no legacy rows are reassigned until an approved backfill plan exists.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 3 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(40) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `name` | character varying(160) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `legal_name` | character varying(200) | null |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'ACTIVE'::character varying` |  | ⚑ definition needed (owner) |
| `timezone` | character varying(64) | NOT NULL | `'UTC'::character varying` |  | ⚑ definition needed (owner) |
| `phone` | character varying(30) | null |  |  | ⚑ definition needed (owner) |
| `email` | citext | null |  | UNIQUE | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `exceptional_access_requires_approval` | boolean | NOT NULL | `false` |  | Hospital security policy (§2.11): exceptional PHI access at this hospital needs an independent approver before it starts. |

Constraints:

- CHECK `hospitals_status_check`: `CHECK (status::text = ANY (ARRAY['ACTIVE'::character varying, 'SUSPENDED'::character varying, 'INACTIVE'::character varying]::text[]))`
- PK `hospitals_pkey`: `PRIMARY KEY (id)`
- UNIQUE `hospitals_email_key`: `UNIQUE (email)`
- UNIQUE `hospitals_public_id_key`: `UNIQUE (public_id)`

Indexes:

- `CREATE INDEX hospitals_deleted_at_idx ON public.hospitals USING btree (deleted_at)`
- `CREATE UNIQUE INDEX hospitals_email_key ON public.hospitals USING btree (email)`
- `CREATE UNIQUE INDEX hospitals_pkey ON public.hospitals USING btree (id)`
- `CREATE UNIQUE INDEX hospitals_public_id_key ON public.hospitals USING btree (public_id)`
- `CREATE INDEX hospitals_status_idx ON public.hospitals USING btree (status)`

Triggers:

- `hospitals_timezone_iana_trg`: `CREATE TRIGGER hospitals_timezone_iana_trg BEFORE INSERT OR UPDATE OF timezone ON hospitals FOR EACH ROW EXECUTE FUNCTION validate_facility_iana_timezone()`

### `icd_codes`

ICD-10 concepts (DB §5, §D2).  Seeded with the 14 the frontend `DIAGNOSES` vocabulary carries. DB §5 recommends a full ICD-10 import; the table shape does not change when that happens, only the row count.  `description` and the 20/255-character widths come from `database/medora.dbml`, which names `label` `title`: a naming conflict with the dictionary left for the owners (reconciliation §7).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `code` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `label` | character varying(255) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `description` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `icd_codes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX icd_codes_code_key ON public.icd_codes USING btree (code)`
- `CREATE UNIQUE INDEX icd_codes_pkey ON public.icd_codes USING btree (id)`

Triggers:

- `icd_codes_set_updated_at`: `CREATE TRIGGER icd_codes_set_updated_at BEFORE UPDATE ON icd_codes FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `idempotency_records`

`Idempotency-Key` replays (ADR-014, API §0.5, MG §8.4).  One row per `(user_id, key)`: the first request with a key executes and its response is stored here; a replay within 24 h returns the stored response without re-executing. Scoped per user, so one account's key can never return another account's result.  Durable rather than Redis-held, which is the open store choice ADR-014 flagged for M31: "a replay must survive a Redis restart if it is to be trusted; a durable store is the safer choice for prescription send".  `response_body` is the stored result of a clinical write — the same PHI the write's own tables hold, kept for the 24 h retry window and then purged by `idempotency.expiry-sweep`. Deleting the account cascades.

Tenant class: **Internal/system** · Sensitivity: **PHI (cached responses)** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, part of a UNIQUE key | ⚑ definition needed (owner) |
| `key` | character varying(128) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `endpoint` | character varying(300) | NOT NULL |  |  | `METHOD /path` as sent, ids included: a key reused on another prescription's `/sign` is a different request. |
| `fingerprint` | character(64) | NOT NULL |  |  | SHA-256 hex of the canonical request body. |
| `status` | character varying(20) | NOT NULL | `'in_progress'::character varying` |  | in_progress \| completed — closed by CHECK. |
| `response_body` | jsonb | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `completed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `idempotency_records_completed_stamped`: `CHECK (status::text <> 'completed'::text OR completed_at IS NOT NULL)`
- CHECK `idempotency_records_status_check`: `CHECK (status::text = ANY (ARRAY['in_progress'::character varying, 'completed'::character varying]::text[]))`
- FK `idempotency_records_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `idempotency_records_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX idempotency_records_expires_at_idx ON public.idempotency_records USING btree (expires_at)`
- `CREATE UNIQUE INDEX idempotency_records_pkey ON public.idempotency_records USING btree (id)`
- `CREATE UNIQUE INDEX idempotency_records_user_id_key_key ON public.idempotency_records USING btree (user_id, key)`

### `incident_bookmarks`

A named saved selection of audit events (ADR-010 group 14 — IN).  IN because API §14.4 exposes `GET/POST/DELETE /me/incident-bookmarks` and RM M28.4 builds it. UX §3.7 describes it as "a named saved selection of events for a case".  The event ids are a `uuid[]` rather than a join table, and that is a deliberate consequence of M5.10: `audit_events` is partitioned with a composite primary key `(id, occurred_at)`, so a foreign key to it would have to carry both columns — and the ledger is append-only, so referential integrity buys nothing an array does not. See ADR-024.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `owner_id` | uuid | NOT NULL |  | FK → users, part of a UNIQUE key | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `description` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `event_ids` | uuid[] | null | `ARRAY[]::uuid[]` |  | ⚑ definition needed (owner) |
| `incident_ref` | character varying(40) | null |  |  | The incident this bookmark belongs to, matching `audit_events.incident_ref`. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `incident_bookmarks_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `incident_bookmarks_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX incident_bookmarks_incident_ref_idx ON public.incident_bookmarks USING btree (incident_ref)`
- `CREATE UNIQUE INDEX incident_bookmarks_owner_id_name_key ON public.incident_bookmarks USING btree (owner_id, name)`
- `CREATE UNIQUE INDEX incident_bookmarks_pkey ON public.incident_bookmarks USING btree (id)`

### `information_requests`

Cross-hospital medical information request (§2.12). Not record access: the owning hospital's Hospital Admin approves specific items, and only those items are readable, by the requester, until `share_expires_at`.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `requester_user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `requester_hospital_id` | uuid | null |  | FK → hospitals | The requester's own hospital; NULL for a Platform Admin requester. |
| `target_hospital_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → hospitals | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | NOT NULL |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `requested_items` | character varying(40)[] | null |  |  | ⚑ definition needed (owner) |
| `reason` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'PENDING'::character varying` |  | ⚑ definition needed (owner) |
| `approved_items` | character varying(40)[] | null | `(ARRAY[]::character varying[])::character varying(40)[]` |  | ⚑ definition needed (owner) |
| `decided_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `decided_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `decision_note` | text | null |  |  | ⚑ definition needed (owner) |
| `share_expires_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `information_requests_approval_window_check`: `CHECK (status::text <> 'APPROVED'::text OR cardinality(approved_items) > 0 AND share_expires_at IS NOT NULL)`
- CHECK `information_requests_approved_subset_check`: `CHECK (approved_items <@ requested_items)`
- CHECK `information_requests_cross_hospital_check`: `CHECK (requester_hospital_id IS NULL OR requester_hospital_id <> target_hospital_id)`
- CHECK `information_requests_independent_decider_check`: `CHECK (decided_by IS NULL OR decided_by <> requester_user_id)`
- CHECK `information_requests_items_check`: `CHECK (cardinality(requested_items) > 0)`
- CHECK `information_requests_items_vocabulary_check`: `CHECK (requested_items IS NOT NULL AND approved_items IS NOT NULL AND requested_items <@ ARRAY['identity'::character varying(40), 'records'::character varying(40), 'labs'::character varying(40), 'prescriptions'::character varying(40), 'allergies'::character varying(40)] AND approved_items <@ ARRAY['identity'::character varying(40), 'records'::character varying(40), 'labs'::character varying(40), 'prescriptions'::character varying(40), 'allergies'::character varying(40)])`
- CHECK `information_requests_reason_check`: `CHECK (length(btrim(reason)) >= 12)`
- CHECK `information_requests_status_check`: `CHECK (status::text = ANY (ARRAY['PENDING'::character varying, 'APPROVED'::character varying, 'REJECTED'::character varying, 'EXPIRED'::character varying, 'REVOKED'::character varying]::text[]))`
- FK `information_requests_decided_by_fkey`: `FOREIGN KEY (decided_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `information_requests_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `information_requests_record_scope_fkey`: `FOREIGN KEY (hospital_medical_record_id, target_hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `information_requests_requester_hospital_id_fkey`: `FOREIGN KEY (requester_hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `information_requests_requester_user_id_fkey`: `FOREIGN KEY (requester_user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `information_requests_target_hospital_id_fkey`: `FOREIGN KEY (target_hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `information_requests_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX information_requests_pkey ON public.information_requests USING btree (id)`
- `CREATE INDEX information_requests_requester_status_idx ON public.information_requests USING btree (requester_user_id, status)`
- `CREATE INDEX information_requests_target_status_idx ON public.information_requests USING btree (target_hospital_id, status)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON information_requests FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `b0_lifecycle_guard`: `CREATE TRIGGER b0_lifecycle_guard BEFORE INSERT OR DELETE OR UPDATE ON information_requests FOR EACH ROW EXECUTE FUNCTION information_requests_lifecycle_guard()`

### `insurance_providers`

Insurance provider master (DB §5, §B7; ADR-010 group 5 — IN).  Seeded empty: DB §5 records "none seeded (free-text `insurance` today)". The table exists because `patient_insurance.provider_id` references it with RESTRICT; rows arrive with real clinic data, not with the seed.  `code`, `phone`, `website` and the 200-character `name` come from `database/medora.dbml`. `code` is nullable because the rows that would carry one do not exist until a clinic adds its providers.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: off

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `code` | character varying(30) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `phone` | character varying(30) | null |  |  | ⚑ definition needed (owner) |
| `website` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `insurance_providers_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX insurance_providers_code_key ON public.insurance_providers USING btree (code)`
- `CREATE UNIQUE INDEX insurance_providers_name_key ON public.insurance_providers USING btree (name)`
- `CREATE UNIQUE INDEX insurance_providers_pkey ON public.insurance_providers USING btree (id)`

Triggers:

- `insurance_providers_set_updated_at`: `CREATE TRIGGER insurance_providers_set_updated_at BEFORE UPDATE ON insurance_providers FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `job_dead_letters`

A background job that exhausted its retry policy (RM M30.1, ADR-051, #137). Durable and shared by every API instance.  A platform operations table, not clinical data: no `hospital_id` and no RLS policy — classified like `platform_settings` (RLS_DESIGN.md, Appendix A); a defence-in-depth platform-scope policy is an open follow-up (ADR-051). It holds a job name, a correlation id, counters and an error *classification* (`classifyFailure`); never a payload, a stack, a message or a credential.  A replay is an atomic claim: `UPDATE … SET replayed_at = now() WHERE id = $1 AND replayed_at IS NULL`, so exactly one of N concurrent replays wins. A replayed row stays (history) until the retention sweep removes it.

Tenant class: **Internal/system** · Sensitivity: **Operational (sanitized, no PHI)** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `job` | character varying(100) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `trigger` | character varying(16) | NOT NULL |  |  | schedule \| manual \| replay — closed by CHECK. |
| `attempts` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `error` | character varying(1000) | NOT NULL |  |  | A classification (class, code, constraint names), never message text (`classifyFailure`, ADR-051). |
| `correlation_id` | character varying(128) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `failed_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `replayed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `replayed_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `replay_correlation_id` | character varying(128) | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `job_dead_letters_attempts_check`: `CHECK (attempts >= 1)`
- CHECK `job_dead_letters_replay_check`: `CHECK ((replayed_at IS NULL) = (replay_correlation_id IS NULL))`
- CHECK `job_dead_letters_trigger_check`: `CHECK (trigger::text = ANY (ARRAY['schedule'::character varying, 'manual'::character varying, 'replay'::character varying]::text[]))`
- FK `job_dead_letters_replayed_by_fkey`: `FOREIGN KEY (replayed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `job_dead_letters_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX job_dead_letters_failed_at_idx ON public.job_dead_letters USING btree (failed_at)`
- `CREATE INDEX job_dead_letters_job_failed_at_idx ON public.job_dead_letters USING btree (job, failed_at)`
- `CREATE UNIQUE INDEX job_dead_letters_pkey ON public.job_dead_letters USING btree (id)`

### `job_schedule_leases`

One inline scheduler's claim on one occurrence of a scheduled job (#138, ADR-052). The primary key `(job_name, slot_start)` is the mechanism: every replica's timer computes the same slot on the epoch grid (`nextRunAfter`), inserts with `ON CONFLICT DO NOTHING`, and only the one insert that returns a row runs the job. The owner renews `expires_at` while the run lasts and sets `finished_at` when it ends; a claim is refused while another unfinished, unexpired lease of the same job exists (no overlap) and for a slot older than one already claimed (no late catch-up).  Platform operations data, not clinical data: a job name, a time, an instance label. No `hospital_id`, no RLS policy — classified like `job_dead_letters` (RLS_DESIGN.md, Appendix A).

Tenant class: **Internal/system** · Sensitivity: **Operational (job name, slot time, instance label; no PHI)** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `job_name` | character varying(100) | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `slot_start` | timestamp(3) with time zone | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `owner_instance` | character varying(128) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `acquired_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `finished_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `job_schedule_leases_expiry_check`: `CHECK (expires_at >= acquired_at)`
- CHECK `job_schedule_leases_finished_check`: `CHECK (finished_at IS NULL OR finished_at >= acquired_at)`
- PK `job_schedule_leases_pkey`: `PRIMARY KEY (job_name, slot_start)`

Indexes:

- `CREATE UNIQUE INDEX job_schedule_leases_pkey ON public.job_schedule_leases USING btree (job_name, slot_start)`
- `CREATE INDEX job_schedule_leases_slot_start_idx ON public.job_schedule_leases USING btree (slot_start)`

### `lab_analyte_specs`

Per-test analytes with reference ranges and critical thresholds (DB §E2).  The critical thresholds are what turn a number into an alert, so the CHECKs on them are clinical: a `critical_low` above `ref_low` would mark ordinary results critical and bury the real ones.  `ref_low` and `ref_high` both null means a qualitative analyte, whose possible values are in `qualitative_options` with index 0 the normal result. That convention comes straight from `AnalyteSpec`.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `test_id` | uuid | NOT NULL |  | FK → lab_test_catalogue, part of a UNIQUE key | ⚑ definition needed (owner) |
| `analyte` | character varying(80) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `unit` | character varying(20) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `ref_low` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `ref_high` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `decimals` | smallint | null | `0` |  | Display precision, 0–3. |
| `critical_low` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `critical_high` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `qualitative_options` | text[] | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `lab_analyte_specs_critical_high_above_ref`: `CHECK (critical_high IS NULL OR ref_high IS NULL OR critical_high > ref_high)`
- CHECK `lab_analyte_specs_critical_low_below_ref`: `CHECK (critical_low IS NULL OR ref_low IS NULL OR critical_low < ref_low)`
- CHECK `lab_analyte_specs_decimals_range`: `CHECK (decimals IS NULL OR decimals >= 0 AND decimals <= 3)`
- CHECK `lab_analyte_specs_range_or_options`: `CHECK (ref_low IS NOT NULL OR ref_high IS NOT NULL OR COALESCE(array_length(qualitative_options, 1), 0) > 0)`
- CHECK `lab_analyte_specs_ref_range_ordered`: `CHECK (ref_low IS NULL OR ref_high IS NULL OR ref_low <= ref_high)`
- FK `lab_analyte_specs_test_id_fkey`: `FOREIGN KEY (test_id) REFERENCES lab_test_catalogue(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `lab_analyte_specs_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX lab_analyte_specs_pkey ON public.lab_analyte_specs USING btree (id)`
- `CREATE UNIQUE INDEX lab_analyte_specs_test_id_analyte_key ON public.lab_analyte_specs USING btree (test_id, analyte)`

Triggers:

- `lab_analyte_specs_set_updated_at`: `CREATE TRIGGER lab_analyte_specs_set_updated_at BEFORE UPDATE ON lab_analyte_specs FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_attachments`

Files attached to a lab order (DB §E6).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 17 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `lab_order_id` | uuid | NOT NULL |  | FK → lab_orders | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | lab_attachment_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_kb` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `file_id` | uuid | NOT NULL |  | FK → files | ⚑ definition needed (owner) |
| `uploaded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `uploaded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `lab_attachments_size_positive`: `CHECK (size_kb > 0)`
- FK `lab_attachments_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_attachments_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `lab_attachments_uploaded_by_fkey`: `FOREIGN KEY (uploaded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `lab_attachments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX lab_attachments_file_id_idx ON public.lab_attachments USING btree (file_id)`
- `CREATE INDEX lab_attachments_lab_order_id_idx ON public.lab_attachments USING btree (lab_order_id)`
- `CREATE UNIQUE INDEX lab_attachments_pkey ON public.lab_attachments USING btree (id)`

Triggers:

- `lab_attachments_file_owner_trg`: `CREATE TRIGGER lab_attachments_file_owner_trg BEFORE INSERT OR UPDATE OF file_id, lab_order_id ON lab_attachments FOR EACH ROW EXECUTE FUNCTION validate_clinical_file_owner()`
- `lab_attachments_set_updated_at`: `CREATE TRIGGER lab_attachments_set_updated_at BEFORE UPDATE ON lab_attachments FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_orders`

A lab order (DB §E3).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 15 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `test_id` | uuid | NOT NULL |  | FK → lab_test_catalogue | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `ordered_by` | uuid | NOT NULL |  | FK → doctor_employments, FK → doctors | ⚑ definition needed (owner) |
| `clinical_indication` | character varying(300) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | lab_status | NOT NULL | `'ordered'::lab_status` |  | ⚑ definition needed (owner) |
| `priority` | lab_priority | NOT NULL | `'routine'::lab_priority` |  | ⚑ definition needed (owner) |
| `requested_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `collected_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `completed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `interpretation` | text | null |  |  | Present only once completed — an interpretation of results that do not exist yet is a draft opinion in a clinical record. |
| `has_critical_result` | boolean | NOT NULL | `false` |  | Derived, trigger-maintained (M5.10). See the file header for why this one derived value is stored when DB §14.5-6 forbids the rest. |
| `reviewed_at` | timestamp(3) with time zone | null |  |  | The "Mark reviewed" workflow UX 2.6 requires for critical results. |
| `reviewed_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments, FK → hospital_departments, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |

Constraints:

- CHECK `lab_orders_collected_after_requested`: `CHECK (collected_at IS NULL OR collected_at >= requested_at)`
- CHECK `lab_orders_completed_after_collected`: `CHECK (completed_at IS NULL OR collected_at IS NULL OR completed_at >= collected_at)`
- CHECK `lab_orders_employment_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `lab_orders_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `lab_orders_interpretation_requires_completion`: `CHECK (interpretation IS NULL OR status = 'completed'::lab_status)`
- CHECK `lab_orders_public_id_prefix`: `CHECK (public_id::text ~~ 'LAB-%'::text)`
- CHECK `lab_orders_reviewed_by_iff_reviewed`: `CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL))`
- FK `lab_orders_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `lab_orders_doctor_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, ordered_by) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_orders_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_orders_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_orders_ordered_by_fkey`: `FOREIGN KEY (ordered_by) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_orders_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `lab_orders_reviewed_by_fkey`: `FOREIGN KEY (reviewed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `lab_orders_test_id_fkey`: `FOREIGN KEY (test_id) REFERENCES lab_test_catalogue(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `lab_orders_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX lab_orders_critical_idx ON public.lab_orders USING btree (id) WHERE has_critical_result`
- `CREATE INDEX lab_orders_critical_unreviewed_idx ON public.lab_orders USING btree (requested_at) WHERE (has_critical_result AND (reviewed_at IS NULL))`
- `CREATE INDEX lab_orders_deleted_at_idx ON public.lab_orders USING btree (deleted_at)`
- `CREATE INDEX lab_orders_hospital_department_idx ON public.lab_orders USING btree (hospital_id, hospital_department_id)`
- `CREATE INDEX lab_orders_hospital_scope_idx ON public.lab_orders USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX lab_orders_ordered_by_idx ON public.lab_orders USING btree (ordered_by)`
- `CREATE INDEX lab_orders_patient_id_requested_at_idx ON public.lab_orders USING btree (patient_id, requested_at DESC)`
- `CREATE UNIQUE INDEX lab_orders_pkey ON public.lab_orders USING btree (id)`
- `CREATE UNIQUE INDEX lab_orders_public_id_key ON public.lab_orders USING btree (public_id)`
- `CREATE INDEX lab_orders_status_priority_idx ON public.lab_orders USING btree (status, priority)`

Triggers:

- `hospitalscope_lab_orders_trg`: `CREATE TRIGGER hospitalscope_lab_orders_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id, doctor_employment_id ON lab_orders FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id', 'doctor_employment_id')`
- `lab_orders_enforce_transition`: `CREATE TRIGGER lab_orders_enforce_transition BEFORE UPDATE OF status ON lab_orders FOR EACH ROW EXECUTE FUNCTION enforce_lab_order_transition()`
- `lab_orders_set_updated_at`: `CREATE TRIGGER lab_orders_set_updated_at BEFORE UPDATE ON lab_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_results`

A result item (DB §E5).  The reference range is **snapshotted** onto the row rather than read from `lab_analyte_specs` at display time. A range revised next year must not retroactively change whether last year's result was flagged abnormal — the flag is a clinical judgement made at the time, and `analyte_spec_id` is SET NULL precisely so the row survives a catalogue change.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 17 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `lab_order_id` | uuid | NOT NULL |  | FK → lab_orders, part of a UNIQUE key | ⚑ definition needed (owner) |
| `analyte_spec_id` | uuid | null |  | FK → lab_analyte_specs | ⚑ definition needed (owner) |
| `analyte` | character varying(80) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `value_text` | character varying(60) | NOT NULL |  |  | The value as reported — numeric string or categorical. |
| `value_numeric` | numeric(12,3) | null |  |  | Null for qualitative results. Charting and trending read this. |
| `unit` | character varying(20) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `ref_low` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `ref_high` | numeric(10,3) | null |  |  | ⚑ definition needed (owner) |
| `ref_text` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `flag` | lab_result_flag | NOT NULL | `'normal'::lab_result_flag` |  | ⚑ definition needed (owner) |
| `resulted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `verified_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `lab_results_numeric_flag_needs_value`: `CHECK ((flag = ANY (ARRAY['normal'::lab_result_flag, 'abnormal'::lab_result_flag])) OR value_numeric IS NOT NULL)`
- FK `lab_results_analyte_spec_id_fkey`: `FOREIGN KEY (analyte_spec_id) REFERENCES lab_analyte_specs(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `lab_results_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `lab_results_verified_by_fkey`: `FOREIGN KEY (verified_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `lab_results_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX lab_results_analyte_resulted_at_idx ON public.lab_results USING btree (analyte, resulted_at)`
- `CREATE INDEX lab_results_deleted_at_idx ON public.lab_results USING btree (deleted_at)`
- `CREATE UNIQUE INDEX lab_results_lab_order_id_analyte_key ON public.lab_results USING btree (lab_order_id, analyte)`
- `CREATE UNIQUE INDEX lab_results_pkey ON public.lab_results USING btree (id)`

Triggers:

- `lab_results_refresh_critical_flag`: `CREATE TRIGGER lab_results_refresh_critical_flag AFTER INSERT OR DELETE OR UPDATE ON lab_results FOR EACH ROW EXECUTE FUNCTION refresh_lab_order_critical_flag()`
- `lab_results_set_updated_at`: `CREATE TRIGGER lab_results_set_updated_at BEFORE UPDATE ON lab_results FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_specimens`

The specimen document (DB §E4) — 1:1 with the order.  `collected_by` is ADR-003 §4's historical-fact pattern: the FK may go null when an account is removed, and the name snapshot keeps the chain of custody readable. A specimen whose collector became blank is a compliance problem, not a cosmetic one.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 16 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `lab_order_id` | uuid | NOT NULL |  | FK → lab_orders, PK | ⚑ definition needed (owner) |
| `type` | lab_specimen_type | NOT NULL |  |  | ⚑ definition needed (owner) |
| `container` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `collection_site` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `collected_by` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `collected_by_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `collected_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `received_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `condition` | lab_specimen_condition | NOT NULL | `'Acceptable'::lab_specimen_condition` |  | ⚑ definition needed (owner) |
| `volume` | character varying(20) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `lab_specimens_received_after_collected`: `CHECK (received_at IS NULL OR received_at >= collected_at)`
- FK `lab_specimens_collected_by_id_fkey`: `FOREIGN KEY (collected_by_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `lab_specimens_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `lab_specimens_pkey`: `PRIMARY KEY (lab_order_id)`

Indexes:

- `CREATE UNIQUE INDEX lab_specimens_pkey ON public.lab_specimens USING btree (lab_order_id)`

Triggers:

- `lab_specimens_set_updated_at`: `CREATE TRIGGER lab_specimens_set_updated_at BEFORE UPDATE ON lab_specimens FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_test_catalogue`

Orderable test definitions (DB §E1).  The frontend's `TEST_CATALOGUE` carries a comment saying it is "replaced by the catalogue endpoint when the API lands"; this is the table behind that endpoint.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `code` | character varying(20) | NOT NULL |  | UNIQUE | LOINC. Unique because it is the interchange identifier — two rows with one code means an external result cannot be matched. |
| `category` | lab_test_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `specimen_type` | lab_specimen_type | NOT NULL |  |  | ⚑ definition needed (owner) |
| `container` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `lab_test_catalogue_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX lab_test_catalogue_code_key ON public.lab_test_catalogue USING btree (code)`
- `CREATE INDEX lab_test_catalogue_name_trgm_idx ON public.lab_test_catalogue USING gin (name gin_trgm_ops)`
- `CREATE UNIQUE INDEX lab_test_catalogue_pkey ON public.lab_test_catalogue USING btree (id)`

Triggers:

- `lab_test_catalogue_set_updated_at`: `CREATE TRIGGER lab_test_catalogue_set_updated_at BEFORE UPDATE ON lab_test_catalogue FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `lab_timeline_events`

The lab workflow timeline (DB §E7).  `actor` is NOT NULL here, unlike the record and appointment timelines: DB §E7 types it that way, and a lab step with no attributed actor breaks the chain of custody the specimen record exists to keep.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 18 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `lab_order_id` | uuid | NOT NULL |  | FK → lab_orders | ⚑ definition needed (owner) |
| `kind` | lab_timeline_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `actor` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `actor_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `detail` | character varying(300) | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `lab_timeline_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `lab_timeline_events_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `lab_timeline_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX lab_timeline_events_lab_order_id_occurred_at_idx ON public.lab_timeline_events USING btree (lab_order_id, occurred_at DESC)`
- `CREATE UNIQUE INDEX lab_timeline_events_pkey ON public.lab_timeline_events USING btree (id)`

### `legacy_clinical_entries`

One imported legacy clinical source row (D-12). Never current by itself.

Tenant class: **Internal/system** · Sensitivity: **PHI** · RLS: on, 1 policy

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `category` | character varying(30) | NOT NULL |  |  | allergy \| medication \| encounter_allergy \| encounter_medication — closed by CHECK. |
| `source_table` | character varying(63) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `source_column` | character varying(63) | NOT NULL | `'*'::character varying` | part of a UNIQUE key | ⚑ definition needed (owner) |
| `source_id` | uuid | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  |  | ⚑ definition needed (owner) |
| `source_hospital_id` | uuid | null |  |  | Copied verbatim (NULL for legacy rows). Not a tenant key; never guessed. |
| `source_status` | character varying(40) | null |  |  | ⚑ definition needed (owner) |
| `current_per_source` | boolean | NOT NULL |  |  | TRUE only when the source itself says the entry is current. |
| `verification_status` | character varying(30) | NOT NULL | `'unverified_legacy'::character varying` |  | unverified_legacy — closed by CHECK; further states are an owner decision. |
| `original` | jsonb | NOT NULL |  |  | ⚑ definition needed (owner) |
| `original_checksum` | character varying(32) | NOT NULL |  |  | md5(original::text) — enforced by CHECK. |
| `source_created_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `source_updated_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `source_deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `imported_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `import_batch` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `legacy_clinical_entries_category_check`: `CHECK (category::text = ANY (ARRAY['allergy'::character varying, 'medication'::character varying, 'encounter_allergy'::character varying, 'encounter_medication'::character varying]::text[]))`
- CHECK `legacy_clinical_entries_checksum_check`: `CHECK (original_checksum::text = md5(original::text))`
- CHECK `legacy_clinical_entries_verification_check`: `CHECK (verification_status::text = 'unverified_legacy'::text)`
- PK `legacy_clinical_entries_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX legacy_clinical_entries_patient_idx ON public.legacy_clinical_entries USING btree (patient_id, category)`
- `CREATE UNIQUE INDEX legacy_clinical_entries_pkey ON public.legacy_clinical_entries USING btree (id)`
- `CREATE UNIQUE INDEX legacy_clinical_entries_source_key ON public.legacy_clinical_entries USING btree (source_table, source_column, source_id)`

Triggers:

- `legacy_clinical_entries_append_only_trg`: `CREATE TRIGGER legacy_clinical_entries_append_only_trg BEFORE DELETE OR UPDATE ON legacy_clinical_entries FOR EACH ROW EXECUTE FUNCTION legacy_clinical_entries_append_only()`
- `legacy_clinical_entries_no_truncate_trg`: `CREATE TRIGGER legacy_clinical_entries_no_truncate_trg BEFORE TRUNCATE ON legacy_clinical_entries FOR EACH STATEMENT EXECUTE FUNCTION legacy_clinical_entries_append_only()`

### `legacy_record_decisions`

Who decided what about an older row that belongs to no hospital on the evidence. Written by three functions of the owner, and never changed.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 1 policy

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `source` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `row_key` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `decision` | character varying(20) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | ⚑ definition needed (owner) |
| `decided_by` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `decided_role` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `reason` | character varying(1000) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `decided_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `legacy_record_decisions_decision_check`: `CHECK ((decision::text = ANY (ARRAY['assigned'::character varying, 'withdrawn'::character varying]::text[])) AND hospital_id IS NOT NULL OR decision::text = 'left'::text AND hospital_id IS NULL)`
- CHECK `legacy_record_decisions_said_check`: `CHECK (btrim(decided_by::text) <> ''::text AND btrim(decided_role::text) <> ''::text AND btrim(reason::text) <> ''::text)`
- CHECK `legacy_record_decisions_source_check`: `CHECK (source::text = ANY (ARRAY['chronic_condition'::character varying, 'emergency_contact'::character varying, 'conversation'::character varying, 'medical_note'::character varying]::text[]))`
- FK `legacy_record_decisions_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `legacy_record_decisions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX legacy_record_decisions_pkey ON public.legacy_record_decisions USING btree (id)`
- `CREATE INDEX legacy_record_decisions_row_idx ON public.legacy_record_decisions USING btree (source, row_key, decided_at)`

Triggers:

- `legacy_record_decisions_append_only`: `CREATE TRIGGER legacy_record_decisions_append_only BEFORE DELETE OR UPDATE ON legacy_record_decisions FOR EACH ROW EXECUTE FUNCTION legacy_record_decisions_append_only()`

### `legal_holds`

A per-subject legal hold (ADR-058). Append-only history; placed and released only by `place_legal_hold` / `release_legal_hold` (signed system scope + active platform administrator). The unique index over the ACTIVE hold (with COALESCE(hospital_id, nil uuid)) lives in the migration.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `category` | character varying(60) | NOT NULL |  | FK → retention_policies | ⚑ definition needed (owner) |
| `subject_type` | character varying(10) | NOT NULL |  |  | hospital \| patient \| user — closed by CHECK. |
| `subject_id` | uuid | NOT NULL |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  |  | NULL only for a platform-scope hold (CHECK legal_holds_scope_check, migration 20261206160000). |
| `reason` | character varying(500) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `placed_by` | uuid | NOT NULL |  |  | ⚑ definition needed (owner) |
| `placed_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `released_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `released_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `release_reason` | character varying(500) | null |  |  | ⚑ definition needed (owner) |
| `scope` | character varying(10) | NOT NULL | `'hospital'::character varying` |  | hospital \| platform — hospital scope needs hospital_id, platform scope forbids it (CHECK). |

Constraints:

- CHECK `legal_holds_hospital_subject_check`: `CHECK (subject_type::text <> 'hospital'::text OR hospital_id = subject_id)`
- CHECK `legal_holds_reason_check`: `CHECK (length(btrim(reason::text)) >= 5)`
- CHECK `legal_holds_release_check`: `CHECK (released_at IS NULL AND released_by IS NULL AND release_reason IS NULL OR released_at IS NOT NULL AND released_by IS NOT NULL AND length(btrim(COALESCE(release_reason, ''::character varying)::text)) >= 5)`
- CHECK `legal_holds_releaser_differs_check`: `CHECK (released_by IS NULL OR released_by <> placed_by)`
- CHECK `legal_holds_scope_check`: `CHECK (scope::text = 'hospital'::text AND hospital_id IS NOT NULL OR scope::text = 'platform'::text AND hospital_id IS NULL AND (subject_type::text = ANY (ARRAY['patient'::character varying, 'user'::character varying]::text[])))`
- CHECK `legal_holds_subject_type_check`: `CHECK (subject_type::text = ANY (ARRAY['hospital'::character varying, 'patient'::character varying, 'user'::character varying]::text[]))`
- FK `legal_holds_category_fkey`: `FOREIGN KEY (category) REFERENCES retention_policies(category) ON DELETE RESTRICT`
- PK `legal_holds_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX legal_holds_active_key ON public.legal_holds USING btree (category, subject_type, subject_id, COALESCE(hospital_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE (released_at IS NULL)`
- `CREATE UNIQUE INDEX legal_holds_pkey ON public.legal_holds USING btree (id)`
- `CREATE INDEX legal_holds_subject_idx ON public.legal_holds USING btree (category, subject_type, subject_id)`

Triggers:

- `legal_holds_audit_trg`: `CREATE TRIGGER legal_holds_audit_trg AFTER INSERT OR UPDATE ON legal_holds FOR EACH ROW EXECUTE FUNCTION legal_holds_audit()`
- `legal_holds_guard_trg`: `CREATE TRIGGER legal_holds_guard_trg BEFORE DELETE OR UPDATE ON legal_holds FOR EACH ROW EXECUTE FUNCTION legal_holds_guard()`
- `legal_holds_no_truncate_trg`: `CREATE TRIGGER legal_holds_no_truncate_trg BEFORE TRUNCATE ON legal_holds FOR EACH STATEMENT EXECUTE FUNCTION retention_append_only()`

### `login_events`

Every sign-in attempt, successful or not (DB §A9).  `user_id` is nullable and SET NULL on delete — the history has to survive the account, or the trail of a compromised account disappears with the account. `attempted_email` is recorded separately for the same reason: a failure against an address that matches no user is exactly the event worth keeping, and it has no `user_id` to record.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `attempted_email` | citext | NOT NULL |  |  | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `device` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `ip_address` | inet | null |  |  | ⚑ definition needed (owner) |
| `location` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `result` | login_result | NOT NULL |  |  | ⚑ definition needed (owner) |
| `failure_code` | character varying(30) | null |  |  | One of the eight `MockAuthErrorCode` values when `result = failed`. A varchar rather than an enum: DB §6 files these under "auth error codes (API, not DB)", so they are the API's vocabulary, not a type. |
| `anomaly_flag` | character varying(40) | null |  |  | Auto-flags — impossible-travel, new-location, burst (UX §3.3, §3.9). |

Constraints:

- FK `login_events_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `login_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX login_events_pkey ON public.login_events USING btree (id)`
- `CREATE INDEX login_events_result_occurred_at_idx ON public.login_events USING btree (result, occurred_at DESC)`
- `CREATE INDEX login_events_user_id_occurred_at_idx ON public.login_events USING btree (user_id, occurred_at DESC)`

### `medical_records`

A clinical encounter (DB §D1).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → doctors | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `appointment_id` | uuid | null |  | FK → appointments | The encounter usually stems from an appointment, but not always — a walk-in has none, so this is nullable and SET NULL. |
| `visit_date` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `visit_type` | character varying(40) | NOT NULL |  |  | A varchar, not the `visit_types` FK the appointment uses. DB §D1 types it that way and the two vocabularies differ (records add Emergency and Telemedicine); the dictionary is followed per table rather than harmonized here, which would be a contract change. |
| `status` | record_status | NOT NULL | `'draft'::record_status` |  | ⚑ definition needed (owner) |
| `priority` | record_priority | NOT NULL | `'normal'::record_priority` |  | ⚑ definition needed (owner) |
| `chief_complaint` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `history_of_present_illness` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `physical_examination` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `follow_up_date` | date | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments, FK → hospital_departments, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |

Constraints:

- CHECK `medical_records_employment_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `medical_records_follow_up_after_visit`: `CHECK (follow_up_date IS NULL OR follow_up_date >= (visit_date AT TIME ZONE 'UTC'::text)::date)`
- CHECK `medical_records_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `medical_records_public_id_prefix`: `CHECK (public_id::text ~~ 'MR-%'::text)`
- FK `medical_records_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `medical_records_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `medical_records_doctor_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `medical_records_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `medical_records_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `medical_records_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `medical_records_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `medical_records_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX medical_records_appointment_id_idx ON public.medical_records USING btree (appointment_id)`
- `CREATE INDEX medical_records_deleted_at_idx ON public.medical_records USING btree (deleted_at)`
- `CREATE INDEX medical_records_doctor_id_status_idx ON public.medical_records USING btree (doctor_id, status)`
- `CREATE INDEX medical_records_hospital_department_idx ON public.medical_records USING btree (hospital_id, hospital_department_id)`
- `CREATE INDEX medical_records_hospital_scope_idx ON public.medical_records USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX medical_records_patient_id_visit_date_idx ON public.medical_records USING btree (patient_id, visit_date DESC)`
- `CREATE UNIQUE INDEX medical_records_pkey ON public.medical_records USING btree (id)`
- `CREATE UNIQUE INDEX medical_records_public_id_key ON public.medical_records USING btree (public_id)`
- `CREATE INDEX medical_records_status_priority_idx ON public.medical_records USING btree (status, priority)`

Triggers:

- `hospitalscope_encounters_trg`: `CREATE TRIGGER hospitalscope_encounters_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id, doctor_employment_id ON medical_records FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id', 'doctor_employment_id')`
- `medical_records_enforce_transition`: `CREATE TRIGGER medical_records_enforce_transition BEFORE UPDATE OF status ON medical_records FOR EACH ROW EXECUTE FUNCTION enforce_medical_record_transition()`
- `medical_records_scoped_link_trg`: `CREATE TRIGGER medical_records_scoped_link_trg BEFORE INSERT OR UPDATE OF appointment_id, hospital_id, hospital_medical_record_id ON medical_records FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`
- `medical_records_set_updated_at`: `CREATE TRIGGER medical_records_set_updated_at BEFORE UPDATE ON medical_records FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `medication_monographs`

Prescribing reference (ADR-010 group 9 — IN).  IN because "API §7.2 has no other data source" — the pharmacy database tab renders indications, contraindications, standard dosing and pregnancy category, and nothing else holds them.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `medication_id` | uuid | NOT NULL |  | FK → medications, PK | ⚑ definition needed (owner) |
| `indications` | text | null |  |  | ⚑ definition needed (owner) |
| `contraindications` | text | null |  |  | ⚑ definition needed (owner) |
| `standard_dosing` | text | null |  |  | ⚑ definition needed (owner) |
| `pregnancy_category` | character varying(1) | null |  |  | A, B, C, D or X. Free text would eventually hold "probably fine". |
| `warnings` | text | null |  |  | ⚑ definition needed (owner) |
| `side_effects` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `medication_monographs_pregnancy_category_check`: `CHECK (pregnancy_category IS NULL OR (pregnancy_category::text = ANY (ARRAY['A'::character varying, 'B'::character varying, 'C'::character varying, 'D'::character varying, 'X'::character varying]::text[])))`
- FK `medication_monographs_medication_id_fkey`: `FOREIGN KEY (medication_id) REFERENCES medications(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `medication_monographs_pkey`: `PRIMARY KEY (medication_id)`

Indexes:

- `CREATE UNIQUE INDEX medication_monographs_pkey ON public.medication_monographs USING btree (medication_id)`

Triggers:

- `medication_monographs_set_updated_at`: `CREATE TRIGGER medication_monographs_set_updated_at BEFORE UPDATE ON medication_monographs FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `medication_strengths`

Dispensable strengths (DB §F2).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `medication_id` | uuid | NOT NULL |  | FK → medications, part of a UNIQUE key | ⚑ definition needed (owner) |
| `strength` | character varying(30) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `position` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `medication_strengths_medication_id_fkey`: `FOREIGN KEY (medication_id) REFERENCES medications(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `medication_strengths_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX medication_strengths_medication_id_strength_key ON public.medication_strengths USING btree (medication_id, strength)`
- `CREATE UNIQUE INDEX medication_strengths_pkey ON public.medication_strengths USING btree (id)`

Triggers:

- `medication_strengths_set_updated_at`: `CREATE TRIGGER medication_strengths_set_updated_at BEFORE UPDATE ON medication_strengths FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `medications`

The medication formulary (DB §F1).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `generic_name` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `category` | medication_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `form` | medication_form | NOT NULL |  |  | ⚑ definition needed (owner) |
| `route` | medication_route | NOT NULL |  |  | ⚑ definition needed (owner) |
| `manufacturer` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `is_controlled` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `is_high_risk` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `interaction_note` | text | null |  |  | The single canned note the frontend synthesizes warnings from. Retained because DB §F1 specifies it, but it is *not* the safety source: ADR-010 group 8 brings in `drug_interactions` precisely because "the safety check degrades to one canned string per drug" without it. |
| `allergy_class` | character varying(60) | null |  |  | Matched against `patient_allergies.allergen` in the safety screen. API §7.7 gives an allergy conflict no override path, so this column is load-bearing rather than advisory. |
| `frequencies` | text[] | NOT NULL | `ARRAY[]::text[]` |  | ⚑ definition needed (owner) |
| `durations_days` | smallint[] | NOT NULL | `ARRAY[]::smallint[]` |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `medications_durations_positive`: `CHECK (durations_days IS NULL OR (0 < ALL (durations_days)))`
- PK `medications_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX medications_generic_name_trgm_idx ON public.medications USING gin (generic_name gin_trgm_ops)`
- `CREATE UNIQUE INDEX medications_name_generic_name_key ON public.medications USING btree (name, generic_name)`
- `CREATE INDEX medications_name_trgm_idx ON public.medications USING gin (name gin_trgm_ops)`
- `CREATE UNIQUE INDEX medications_pkey ON public.medications USING btree (id)`

Triggers:

- `medications_set_updated_at`: `CREATE TRIGGER medications_set_updated_at BEFORE UPDATE ON medications FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `message_attachments`

A file on a message (DB §G4).  `scanned_at` is the gate UX 2.8 describes: "attachments are scanned before download links activate". Null means not yet scanned, which the download path must not read as clean.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 6 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `message_id` | uuid | NOT NULL |  | FK → messages | ⚑ definition needed (owner) |
| `file_id` | uuid | NOT NULL |  | FK → files | ⚑ definition needed (owner) |
| `kind` | attachment_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_bytes` | bigint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `scanned_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `message_attachments_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `message_attachments_message_id_fkey`: `FOREIGN KEY (message_id) REFERENCES messages(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `message_attachments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX message_attachments_file_id_idx ON public.message_attachments USING btree (file_id)`
- `CREATE INDEX message_attachments_message_id_idx ON public.message_attachments USING btree (message_id)`
- `CREATE UNIQUE INDEX message_attachments_pkey ON public.message_attachments USING btree (id)`

Triggers:

- `message_attachments_file_owner_trg`: `CREATE TRIGGER message_attachments_file_owner_trg BEFORE INSERT OR UPDATE OF file_id, message_id ON message_attachments FOR EACH ROW EXECUTE FUNCTION validate_clinical_file_owner()`

### `message_flags`

Safety flags on a message (DB §S5, UX §3.6).  `excerpt` is deliberately bounded: UX §3.6 calls it "minimum-necessary context". A flag is reviewed by an administrator who has not been granted content access, so the excerpt is the *only* message content they see, and its size is the size of that disclosure.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 3 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `message_id` | uuid | NOT NULL |  | FK → messages | ⚑ definition needed (owner) |
| `category` | character varying(40) | NOT NULL |  |  | emergency_language \| harassment_abuse \| phi_wrong_channel \| prescription_solicitation — closed by CHECK. |
| `source` | character varying(10) | NOT NULL |  |  | auto \| user. |
| `flagged_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `excerpt` | character varying(300) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'open'::character varying` |  | open \| under_review \| resolved. |
| `resolution` | character varying(30) | null |  |  | dismissed \| warned \| escalated. |
| `resolution_note` | text | null |  |  | ⚑ definition needed (owner) |
| `resolved_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `resolved_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `message_flags_category_check`: `CHECK (category::text = ANY (ARRAY['emergency_language'::character varying, 'harassment_abuse'::character varying, 'phi_wrong_channel'::character varying, 'prescription_solicitation'::character varying]::text[]))`
- CHECK `message_flags_resolution_check`: `CHECK (resolution IS NULL OR (resolution::text = ANY (ARRAY['dismissed'::character varying, 'warned'::character varying, 'escalated'::character varying]::text[])))`
- CHECK `message_flags_resolution_complete`: `CHECK ((status::text = 'resolved'::text) = (resolution IS NOT NULL AND resolved_at IS NOT NULL))`
- CHECK `message_flags_source_check`: `CHECK (source::text = ANY (ARRAY['auto'::character varying, 'user'::character varying]::text[]))`
- CHECK `message_flags_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'under_review'::character varying, 'resolved'::character varying]::text[]))`
- FK `message_flags_flagged_by_fkey`: `FOREIGN KEY (flagged_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `message_flags_message_id_fkey`: `FOREIGN KEY (message_id) REFERENCES messages(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `message_flags_resolved_by_fkey`: `FOREIGN KEY (resolved_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `message_flags_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX message_flags_message_id_idx ON public.message_flags USING btree (message_id)`
- `CREATE UNIQUE INDEX message_flags_pkey ON public.message_flags USING btree (id)`
- `CREATE INDEX message_flags_status_created_at_idx ON public.message_flags USING btree (status, created_at)`

Triggers:

- `message_flags_set_updated_at`: `CREATE TRIGGER message_flags_set_updated_at BEFORE UPDATE ON message_flags FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `message_revisions`

The text a message had before an edit (UX §2.8: "full history is retained for audit"). One row per edit, written in the transaction of the edit.  **Insert-only, and read by no scope of the application:** there is no `updatedAt`, no `deletedAt`, no route, and no SELECT policy (migration 20261231110300). So write it without asking for the row back.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `message_id` | uuid | NOT NULL |  | FK → messages | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | The text as it was until `replaced_at`. |
| `replaced_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `replaced_by` | uuid | null |  | FK → users | The author, who alone may edit. SET NULL when the account is removed. |

Constraints:

- FK `message_revisions_message_id_fkey`: `FOREIGN KEY (message_id) REFERENCES messages(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `message_revisions_replaced_by_fkey`: `FOREIGN KEY (replaced_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `message_revisions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX message_revisions_message_id_replaced_at_idx ON public.message_revisions USING btree (message_id, replaced_at)`
- `CREATE UNIQUE INDEX message_revisions_pkey ON public.message_revisions USING btree (id)`

### `messages`

A message (DB §G3).  `edited_at` within five minutes of `sent_at` is UX 2.8's edit window. It is *not* a CHECK: the window is a policy the platform settings can change, and a constraint would make yesterday's messages illegal the moment an administrator widened it.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 8 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `conversation_id` | uuid | NOT NULL |  | FK → conversations | ⚑ definition needed (owner) |
| `author_id` | uuid | null |  | FK → users | Null for system messages, and SET NULL when an account is removed. |
| `kind` | message_kind | NOT NULL | `'text'::message_kind` |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `sent_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `status` | message_status | NOT NULL | `'sent'::message_status` |  | ⚑ definition needed (owner) |
| `edited_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `messages_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `messages_conversation_id_fkey`: `FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `messages_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX messages_author_id_sent_at_idx ON public.messages USING btree (author_id, sent_at)`
- `CREATE INDEX messages_body_trgm_idx ON public.messages USING gin (body gin_trgm_ops)`
- `CREATE INDEX messages_conversation_id_sent_at_idx ON public.messages USING btree (conversation_id, sent_at DESC)`
- `CREATE INDEX messages_deleted_at_idx ON public.messages USING btree (deleted_at)`
- `CREATE UNIQUE INDEX messages_pkey ON public.messages USING btree (id)`

Triggers:

- `messages_a_care_thread_guard`: `CREATE TRIGGER messages_a_care_thread_guard BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION messages_care_thread_guard()`
- `messages_set_updated_at`: `CREATE TRIGGER messages_set_updated_at BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `notification_deliveries`

Per-channel delivery attempts (ADR-010 group 7 — IN).  IN because RM M19.5 requires per-channel delivery tracking and ADM-05 already ships a `NotificationDelivery` type rendering per-party receipts — the UI exists and has nothing behind it.  One row per (notification, channel): "emailed but the SMS bounced" is the state the oversight drawer has to show, and a single status column on `notifications` cannot express it.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 6 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `notification_id` | uuid | NOT NULL |  | FK → notifications, part of a UNIQUE key | ⚑ definition needed (owner) |
| `channel` | notification_channel | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'pending'::character varying` |  | pending \| sending \| sent \| delivered \| failed \| skipped — closed by CHECK. `skipped` is a real outcome, not an absence: quiet hours and a per-category opt-out both suppress a channel deliberately, and a missing row would read as "never attempted". `sending` is the worker's claim (M19.5): the channel worker takes pending rows with FOR UPDATE SKIP LOCKED and moves them here in the same statement, so two instances cannot both send one email. It is deliberately not terminal — a row left in it by a crashed worker has an unknown outcome, which is what M30.1's retry policy acts on. |
| `attempts` | integer | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `last_attempt_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `delivered_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `error` | text | null |  |  | ⚑ definition needed (owner) |
| `provider_ref` | character varying(120) | null |  |  | The provider's own id, for reconciling against a delivery report. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `notification_deliveries_attempts_non_negative`: `CHECK (attempts >= 0)`
- CHECK `notification_deliveries_delivered_at_iff_delivered`: `CHECK ((status::text = 'delivered'::text) = (delivered_at IS NOT NULL))`
- CHECK `notification_deliveries_status_check`: `CHECK (status::text = ANY (ARRAY['pending'::character varying, 'sending'::character varying, 'sent'::character varying, 'delivered'::character varying, 'failed'::character varying, 'skipped'::character varying]::text[]))`
- FK `notification_deliveries_notification_id_fkey`: `FOREIGN KEY (notification_id) REFERENCES notifications(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `notification_deliveries_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX notification_deliveries_notification_id_channel_key ON public.notification_deliveries USING btree (notification_id, channel)`
- `CREATE UNIQUE INDEX notification_deliveries_pkey ON public.notification_deliveries USING btree (id)`
- `CREATE INDEX notification_deliveries_status_idx ON public.notification_deliveries USING btree (status)`

### `notification_preferences`

Per-user notification settings (DB §G7).  The eight category flags are the eight `notification_category` values. `cat_security` carries a CHECK forcing it true — DB §G7 requires it ("security cannot be disabled — enforced in UI ... must also be a DB CHECK"), and the reason it is a *database* rule is that a UI-only guarantee is one API client away from a user who never learns their password was changed.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `channel_email` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `channel_sms` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `channel_push` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `channel_desktop` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `channel_in_app` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `quiet_hours_enabled` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `quiet_from` | time(0) without time zone | NOT NULL | `'22:00:00'::time without time zone` |  | ⚑ definition needed (owner) |
| `quiet_to` | time(0) without time zone | NOT NULL | `'07:00:00'::time without time zone` |  | ⚑ definition needed (owner) |
| `cat_appointments` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_medical_records` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_laboratory` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_pharmacy` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_patients` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_ai` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_system` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `cat_security` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `notification_preferences_security_always_on`: `CHECK (cat_security = true)`
- FK `notification_preferences_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `notification_preferences_pkey`: `PRIMARY KEY (user_id)`

Indexes:

- `CREATE UNIQUE INDEX notification_preferences_pkey ON public.notification_preferences USING btree (user_id)`

Triggers:

- `notification_preferences_set_updated_at`: `CREATE TRIGGER notification_preferences_set_updated_at BEFORE UPDATE ON notification_preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `notifications`

The bell feed and notifications centre (DB §G6).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 7 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `recipient_id` | uuid | NOT NULL |  | FK → users, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category` | notification_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `priority` | notification_priority | NOT NULL | `'normal'::notification_priority` |  | ⚑ definition needed (owner) |
| `kind` | notification_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `sender` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `read_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `archived` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `favorite` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `pinned` | boolean | NOT NULL | `false` |  | Critical lab alerts stay pinned until acted on (UX 2.9). |
| `patient_id` | uuid | null |  | FK → hospital_medical_records, FK → patients | `NotificationRelated` deep links — all SET NULL, because a notification outlives the thing it announced. |
| `record_id` | uuid | null |  | FK → medical_records | ⚑ definition needed (owner) |
| `lab_order_id` | uuid | null |  | FK → lab_orders | ⚑ definition needed (owner) |
| `prescription_id` | uuid | null |  | FK → prescriptions | ⚑ definition needed (owner) |
| `appointment_id` | uuid | null |  | FK → appointments | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals, FK → hospital_medical_records | A notice of a hospital: with a patient's record there, or about no patient (D-065-03). |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `source_event_id` | uuid | null |  | FK → domain_events, part of a UNIQUE key (partial) | The outbox event this was made from (#335). NULL for rows written before the column existed. Set by the relay only, and never changed. |

Constraints:

- CHECK `notifications_hospital_scope_pair_check`: `CHECK ( CASE WHEN hospital_medical_record_id IS NULL THEN hospital_id IS NULL OR patient_id IS NULL ELSE hospital_id IS NOT NULL AND patient_id IS NOT NULL END)`
- FK `notifications_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `notifications_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `notifications_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `notifications_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `notifications_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `notifications_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `notifications_recipient_id_fkey`: `FOREIGN KEY (recipient_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `notifications_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `notifications_source_event_id_fkey`: `FOREIGN KEY (source_event_id) REFERENCES domain_events(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `notifications_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX notifications_hospital_scope_idx ON public.notifications USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX notifications_lab_order_idx ON public.notifications USING btree (lab_order_id) WHERE (lab_order_id IS NOT NULL)`
- `CREATE UNIQUE INDEX notifications_pkey ON public.notifications USING btree (id)`
- `CREATE INDEX notifications_recipient_id_created_at_idx ON public.notifications USING btree (recipient_id, created_at DESC)`
- `CREATE UNIQUE INDEX notifications_source_event_recipient_key ON public.notifications USING btree (source_event_id, recipient_id) WHERE (source_event_id IS NOT NULL)`
- `CREATE INDEX notifications_unread_idx ON public.notifications USING btree (recipient_id, created_at DESC) WHERE ((read_at IS NULL) AND (NOT archived))`

Triggers:

- `hospitalscope_notifications_trg`: `CREATE TRIGGER hospitalscope_notifications_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON notifications FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `notifications_keep_source_event_trg`: `CREATE TRIGGER notifications_keep_source_event_trg BEFORE UPDATE OF source_event_id ON notifications FOR EACH ROW EXECUTE FUNCTION notifications_keep_source_event()`
- `notifications_scoped_link_trg`: `CREATE TRIGGER notifications_scoped_link_trg BEFORE INSERT OR UPDATE OF record_id, lab_order_id, prescription_id, appointment_id, hospital_id, hospital_medical_record_id ON notifications FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`

### `otp_codes`

2FA one-time codes (DB §A11).  Hashed like everything else. `attempts` is the bounded-guess counter behind the `rate_limited` error code; ADR-007 PD-5 records that no source states a TTL for these rows, so nothing purges them yet.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `code_hash` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `channel` | character varying(10) | NOT NULL | `'app'::character varying` |  | app / sms / email. A varchar with a CHECK — DB §A11 types this column `varchar(10)` and §6 lists no enum for it. |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `consumed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `attempts` | integer | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `otp_codes_attempts_non_negative`: `CHECK (attempts >= 0)`
- CHECK `otp_codes_channel_check`: `CHECK (channel::text = ANY (ARRAY['app'::character varying, 'sms'::character varying, 'email'::character varying]::text[]))`
- CHECK `otp_codes_expires_after_creation`: `CHECK (expires_at > created_at)`
- FK `otp_codes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `otp_codes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX otp_codes_pkey ON public.otp_codes USING btree (id)`
- `CREATE INDEX otp_codes_user_id_expires_at_idx ON public.otp_codes USING btree (user_id, expires_at)`

### `ownership_assignments`

Evidence log for legacy ownership backfill (§2.14). Append-only: one row per row whose NULL hospital was set, naming the rule and evidence.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `table_name` | character varying(63) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `row_id` | uuid | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → hospitals | ⚑ definition needed (owner) |
| `evidence_rule` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `evidence` | jsonb | NOT NULL |  |  | ⚑ definition needed (owner) |
| `actor_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `assigned_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `ownership_assignments_table_name_check`: `CHECK (table_name::text ~ '^[a-z_][a-z0-9_]{0,62}$'::text)`
- FK `ownership_assignments_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `ownership_assignments_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `ownership_assignments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX ownership_assignments_pkey ON public.ownership_assignments USING btree (id)`
- `CREATE UNIQUE INDEX ownership_assignments_table_row_key ON public.ownership_assignments USING btree (table_name, row_id)`

Triggers:

- `ownership_assignments_append_only_trg`: `CREATE TRIGGER ownership_assignments_append_only_trg BEFORE DELETE OR UPDATE ON ownership_assignments FOR EACH ROW EXECUTE FUNCTION ownership_assignments_append_only()`

### `patient_access_grants`

Explicit patient access grants (ADR-010 group 2 — IN).  IN because API §4.11 exposes access-grant list/revoke/approve on admin patient governance, and UX §3.4's Permissions tab renders the grid.  Distinct from `patient_doctor_assignments`, which is the *care* relationship: that answers "is this doctor on the team", this answers "who was additionally granted what, by whom, and until when". A grant is revoked rather than deleted, because the record of a past grant is what explains a past access in the audit log.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 7 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients | ⚑ definition needed (owner) |
| `grantee_user_id` | uuid | null |  | FK → users | The grantee — a user, or a whole role. Exactly one of the two, by CHECK: a grant naming both is ambiguous about who it applies to, and one naming neither applies to nobody. |
| `grantee_role_id` | uuid | null |  | FK → roles | ⚑ definition needed (owner) |
| `scope` | character varying(30) | NOT NULL |  |  | view \| reveal_identity \| manage — closed by CHECK. |
| `reason` | text | NOT NULL |  |  | Why. Every grant on PHI carries a justification (UX §1.5.6). |
| `granted_by` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `granted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_access_grants_expires_after_granted`: `CHECK (expires_at IS NULL OR expires_at > granted_at)`
- CHECK `patient_access_grants_one_grantee`: `CHECK (num_nonnulls(grantee_user_id, grantee_role_id) = 1)`
- CHECK `patient_access_grants_revoked_by_iff_revoked`: `CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))`
- CHECK `patient_access_grants_scope_check`: `CHECK (scope::text = ANY (ARRAY['view'::character varying, 'reveal_identity'::character varying, 'manage'::character varying]::text[]))`
- FK `patient_access_grants_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_access_grants_grantee_role_id_fkey`: `FOREIGN KEY (grantee_role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_access_grants_grantee_user_id_fkey`: `FOREIGN KEY (grantee_user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_access_grants_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_access_grants_revoked_by_fkey`: `FOREIGN KEY (revoked_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_access_grants_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_access_grants_grantee_user_id_idx ON public.patient_access_grants USING btree (grantee_user_id)`
- `CREATE INDEX patient_access_grants_live_idx ON public.patient_access_grants USING btree (patient_id, grantee_user_id) WHERE (revoked_at IS NULL)`
- `CREATE INDEX patient_access_grants_patient_id_idx ON public.patient_access_grants USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_access_grants_pkey ON public.patient_access_grants USING btree (id)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON patient_access_grants FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `patient_access_grants_revoke_only`: `CREATE TRIGGER patient_access_grants_revoke_only BEFORE UPDATE ON patient_access_grants FOR EACH ROW EXECUTE FUNCTION patient_access_grants_revoke_only()`

### `patient_account_link_codes`

A one-time code a patient account presents at the hospital desk so staff can link it to that person's clinical record (ADR-048).  The code proves *possession of the account*; the in-person identity document check by staff proves *the person*. Neither alone links.  Only a SHA-256 digest is stored — the code itself is shown to the patient once and never persisted. Codes live 15 minutes, are single-use (`used_at`), and issuing a new code deletes every unused one of that account, so at most one live code exists per account (partial unique index below). Identity data, not hospital data: no `hospital_id`, no RLS policy — the same treatment as `sessions` and `otp_codes`.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, UNIQUE (partial) | ⚑ definition needed (owner) |
| `code_hash` | character(64) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `used_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_account_link_codes_code_hash_check`: `CHECK (code_hash ~ '^[0-9a-f]{64}$'::text)`
- CHECK `patient_account_link_codes_expiry_check`: `CHECK (expires_at > created_at AND expires_at <= (created_at + '01:00:00'::interval))`
- CHECK `patient_account_link_codes_used_check`: `CHECK (used_at IS NULL OR used_at >= created_at)`
- FK `patient_account_link_codes_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_account_link_codes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX patient_account_link_codes_code_hash_key ON public.patient_account_link_codes USING btree (code_hash)`
- `CREATE UNIQUE INDEX patient_account_link_codes_one_live_per_user_key ON public.patient_account_link_codes USING btree (user_id) WHERE (used_at IS NULL)`
- `CREATE UNIQUE INDEX patient_account_link_codes_pkey ON public.patient_account_link_codes USING btree (id)`
- `CREATE INDEX patient_account_link_codes_user_expires_idx ON public.patient_account_link_codes USING btree (user_id, expires_at)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON patient_account_link_codes FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `patient_account_link_codes_redeem_guard`: `CREATE TRIGGER patient_account_link_codes_redeem_guard BEFORE UPDATE ON patient_account_link_codes FOR EACH ROW EXECUTE FUNCTION patient_account_link_codes_redeem_guard()`

### `patient_allergies`

Allergies (DB §B4) — safety-critical.  UX §1.5.4: "Critical information cannot be missed." `allergen` is matched against `medications.allergy_class` in the prescription safety screen, and API §7.7 gives an allergy conflict **no override path**.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `allergen` | character varying(120) | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `severity` | allergy_severity | NOT NULL |  |  | ⚑ definition needed (owner) |
| `reaction` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `notes` | text | null |  |  | ⚑ definition needed (owner) |
| `recorded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_allergies_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_allergies_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_allergies_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_allergies_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_allergies_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_allergies_deleted_at_idx ON public.patient_allergies USING btree (deleted_at)`
- `CREATE INDEX patient_allergies_hospital_scope_idx ON public.patient_allergies USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE UNIQUE INDEX patient_allergies_hospital_unique ON public.patient_allergies USING btree (hospital_medical_record_id, allergen) WHERE ((hospital_medical_record_id IS NOT NULL) AND (deleted_at IS NULL))`
- `CREATE UNIQUE INDEX patient_allergies_legacy_unique ON public.patient_allergies USING btree (patient_id, allergen) WHERE ((hospital_medical_record_id IS NULL) AND (deleted_at IS NULL))`
- `CREATE INDEX patient_allergies_patient_id_idx ON public.patient_allergies USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_allergies_pkey ON public.patient_allergies USING btree (id)`

Triggers:

- `hospitalscope_patient_allergies_trg`: `CREATE TRIGGER hospitalscope_patient_allergies_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_allergies FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_allergies_set_updated_at`: `CREATE TRIGGER patient_allergies_set_updated_at BEFORE UPDATE ON patient_allergies FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_chronic_conditions`

Chronic conditions from before each hospital had its own (DB §B5). Not used any more: `HospitalMedicalRecordCondition` holds them. The rows stay, and only `system` reads them.

Tenant class: **Indirect** · Sensitivity: **PII/PHI** · RLS: on, 12 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `patient_id` | uuid | NOT NULL |  | FK → patients, PK | ⚑ definition needed (owner) |
| `condition_id` | uuid | NOT NULL |  | FK → chronic_conditions, PK | ⚑ definition needed (owner) |
| `diagnosed_on` | date | null |  |  | ⚑ definition needed (owner) |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `patient_chronic_conditions_condition_id_fkey`: `FOREIGN KEY (condition_id) REFERENCES chronic_conditions(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_chronic_conditions_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_chronic_conditions_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_chronic_conditions_pkey`: `PRIMARY KEY (patient_id, condition_id)`

Indexes:

- `CREATE INDEX patient_chronic_conditions_condition_id_idx ON public.patient_chronic_conditions USING btree (condition_id)`
- `CREATE UNIQUE INDEX patient_chronic_conditions_pkey ON public.patient_chronic_conditions USING btree (patient_id, condition_id)`

### `patient_clinical_alerts`

Fixed, non-dismissible banner content (DB §B12).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `severity` | alert_severity | NOT NULL |  |  | ⚑ definition needed (owner) |
| `message` | character varying(300) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `resolution_reason` | character varying(300) | null |  |  | Why the alert was resolved, when the resolver gave one (BR-DEC-003). Written when `active` goes false; kept if the alert is reactivated. |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_clinical_alerts_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_clinical_alerts_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_clinical_alerts_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_clinical_alerts_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_clinical_alerts_deleted_at_idx ON public.patient_clinical_alerts USING btree (deleted_at)`
- `CREATE INDEX patient_clinical_alerts_hospital_scope_idx ON public.patient_clinical_alerts USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_clinical_alerts_patient_id_idx ON public.patient_clinical_alerts USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_clinical_alerts_pkey ON public.patient_clinical_alerts USING btree (id)`

Triggers:

- `hospitalscope_patient_alerts_trg`: `CREATE TRIGGER hospitalscope_patient_alerts_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_clinical_alerts FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_clinical_alerts_set_updated_at`: `CREATE TRIGGER patient_clinical_alerts_set_updated_at BEFORE UPDATE ON patient_clinical_alerts FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_doctor_assignments`

The care relationship (DB §13.1, ADR-010 group 1 — IN).  The most consequential table in M5.6, and the one with no UI. ADR-010 scopes it in because RM M7.2's `PatientScopeService` and M37.3's RLS are "both unimplementable without it": API §0.4 makes every clinical route care-scoped, and a care relationship is what a scope predicate resolves against.  `revoked_at` rather than a delete, because "this doctor used to be on this patient's care team" is exactly what an audit review of a past PHI access needs to establish. A deleted row would make a legitimate historical access look unauthorized.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 9 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients, part of a UNIQUE key (partial), UNIQUE (partial) | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → doctors, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `role` | character varying(20) | NOT NULL | `'consulting'::character varying` |  | primary \| consulting — closed by CHECK; DB §13.1 names the values and §6's enum inventory does not carry them. |
| `assigned_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `granted_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments, FK → hospital_medical_records, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_doctor_assignments_employment_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `patient_doctor_assignments_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `patient_doctor_assignments_role_check`: `CHECK (role::text = ANY (ARRAY['primary'::character varying, 'consulting'::character varying]::text[]))`
- FK `patient_doctor_assignments_doctor_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_doctor_assignments_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_doctor_assignments_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `patient_doctor_assignments_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_doctor_assignments_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_doctor_assignments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_doctor_assignments_doctor_id_patient_id_idx ON public.patient_doctor_assignments USING btree (doctor_id, patient_id)`
- `CREATE INDEX patient_doctor_assignments_hospital_scope_idx ON public.patient_doctor_assignments USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_doctor_assignments_live_idx ON public.patient_doctor_assignments USING btree (doctor_id, patient_id) WHERE (revoked_at IS NULL)`
- `CREATE UNIQUE INDEX patient_doctor_assignments_one_live_legacy_pair ON public.patient_doctor_assignments USING btree (patient_id, doctor_id) WHERE ((revoked_at IS NULL) AND (hospital_id IS NULL))`
- `CREATE UNIQUE INDEX patient_doctor_assignments_one_live_legacy_primary ON public.patient_doctor_assignments USING btree (patient_id) WHERE (((role)::text = 'primary'::text) AND (revoked_at IS NULL) AND (hospital_id IS NULL))`
- `CREATE UNIQUE INDEX patient_doctor_assignments_one_live_per_hospital ON public.patient_doctor_assignments USING btree (patient_id, doctor_id, hospital_id) WHERE ((revoked_at IS NULL) AND (hospital_id IS NOT NULL))`
- `CREATE UNIQUE INDEX patient_doctor_assignments_one_live_primary_per_hospital ON public.patient_doctor_assignments USING btree (patient_id, hospital_id) WHERE (((role)::text = 'primary'::text) AND (revoked_at IS NULL) AND (hospital_id IS NOT NULL))`
- `CREATE INDEX patient_doctor_assignments_patient_id_idx ON public.patient_doctor_assignments USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_doctor_assignments_pkey ON public.patient_doctor_assignments USING btree (id)`

Triggers:

- `hospitalscope_patient_assignments_trg`: `CREATE TRIGGER hospitalscope_patient_assignments_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id, doctor_employment_id ON patient_doctor_assignments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id', 'doctor_employment_id')`
- `patient_doctor_assignments_only_ends`: `CREATE TRIGGER patient_doctor_assignments_only_ends BEFORE UPDATE ON patient_doctor_assignments FOR EACH ROW EXECUTE FUNCTION app_rls.assignment_only_ends()`

### `patient_documents`

Uploaded patient files (DB §B8).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category` | document_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_kb` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `file_id` | uuid | NOT NULL |  | FK → files | ⚑ definition needed (owner) |
| `uploaded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `uploaded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_documents_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `patient_documents_size_positive`: `CHECK (size_kb > 0)`
- FK `patient_documents_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_documents_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_documents_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_documents_uploaded_by_fkey`: `FOREIGN KEY (uploaded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_documents_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_documents_deleted_at_idx ON public.patient_documents USING btree (deleted_at)`
- `CREATE INDEX patient_documents_file_id_idx ON public.patient_documents USING btree (file_id)`
- `CREATE INDEX patient_documents_hospital_scope_idx ON public.patient_documents USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_documents_patient_id_idx ON public.patient_documents USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_documents_pkey ON public.patient_documents USING btree (id)`

Triggers:

- `hospitalscope_patient_documents_trg`: `CREATE TRIGGER hospitalscope_patient_documents_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_documents FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_documents_file_owner_trg`: `CREATE TRIGGER patient_documents_file_owner_trg BEFORE INSERT OR UPDATE OF file_id, hospital_id ON patient_documents FOR EACH ROW EXECUTE FUNCTION validate_clinical_file_owner()`
- `patient_documents_set_updated_at`: `CREATE TRIGGER patient_documents_set_updated_at BEFORE UPDATE ON patient_documents FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_emergency_contacts`

Emergency contacts (DB §B6). Each belongs to the hospital that recorded it (ADR-065); `hospitalId` is NULL on one from before that whose hospital is not known, and no hospital reads it. At most one primary per hospital, by partial unique.

Tenant class: **Direct** · Sensitivity: **PII/PHI** · RLS: on, 12 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients, UNIQUE (partial) | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `relationship` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `phone` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `is_primary` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `removal_reason` | character varying(300) | null |  |  | Why the contact was removed, when the remover gave one (BR-DEC-003). |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records, UNIQUE (partial) | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_emergency_contacts_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL))`
- FK `patient_emergency_contacts_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_emergency_contacts_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_emergency_contacts_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_emergency_contacts_deleted_at_idx ON public.patient_emergency_contacts USING btree (deleted_at)`
- `CREATE INDEX patient_emergency_contacts_hospital_scope_idx ON public.patient_emergency_contacts USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE UNIQUE INDEX patient_emergency_contacts_legacy_one_primary ON public.patient_emergency_contacts USING btree (patient_id) WHERE (is_primary AND (hospital_medical_record_id IS NULL) AND (deleted_at IS NULL))`
- `CREATE UNIQUE INDEX patient_emergency_contacts_one_primary ON public.patient_emergency_contacts USING btree (hospital_medical_record_id) WHERE (is_primary AND (hospital_medical_record_id IS NOT NULL) AND (deleted_at IS NULL))`
- `CREATE INDEX patient_emergency_contacts_patient_id_idx ON public.patient_emergency_contacts USING btree (patient_id)`
- `CREATE UNIQUE INDEX patient_emergency_contacts_pkey ON public.patient_emergency_contacts USING btree (id)`

Triggers:

- `hospitalscope_patient_emergency_contacts_trg`: `CREATE TRIGGER hospitalscope_patient_emergency_contacts_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_emergency_contacts FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_emergency_contacts_set_updated_at`: `CREATE TRIGGER patient_emergency_contacts_set_updated_at BEFORE UPDATE ON patient_emergency_contacts FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_insurance`

Insurance policies (DB §B7) — at most one active, by partial unique.

Tenant class: **Indirect** · Sensitivity: **PII/PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients, UNIQUE (partial), part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `provider_id` | uuid | NOT NULL |  | FK → insurance_providers | ⚑ definition needed (owner) |
| `policy_number` | character varying(60) | null |  | part of a UNIQUE key (partial) | PII (DB §10), in plain text: the old column, being replaced by `policy_number_enc`. NULL once the row is encrypted and cleared. The application writes nothing here; `npm run insurance:encrypt` empties it. |
| `plan` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `valid_until` | date | null |  |  | ⚑ definition needed (owner) |
| `is_active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `policy_number_enc` | bytea | null |  |  | The insurance number, envelope-encrypted and bound to this row and its patient (`shared/crypto/insurance-policy-number.ts`). Read before `policy_number`. A row has at least one of the two (`patient_insurance_policy_number_present`). |
| `policy_number_hash` | character varying(64) | null |  | part of a UNIQUE key (partial) | Keyed digest of patient and number, set together with `policy_number_enc`. Unique per patient so the same policy cannot be recorded twice and then expire on only one of the rows. |

Constraints:

- CHECK `patient_insurance_policy_number_hash_format`: `CHECK (policy_number_hash::text ~ '^[0-9a-f]{64}$'::text)`
- CHECK `patient_insurance_policy_number_present`: `CHECK (policy_number IS NOT NULL OR policy_number_enc IS NOT NULL)`
- CHECK `patient_insurance_policy_number_sealed_together`: `CHECK ((policy_number_enc IS NULL) = (policy_number_hash IS NULL))`
- FK `patient_insurance_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_insurance_provider_id_fkey`: `FOREIGN KEY (provider_id) REFERENCES insurance_providers(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `patient_insurance_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_insurance_deleted_at_idx ON public.patient_insurance USING btree (deleted_at)`
- `CREATE UNIQUE INDEX patient_insurance_one_active ON public.patient_insurance USING btree (patient_id) WHERE (is_active AND (deleted_at IS NULL))`
- `CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_hash_key ON public.patient_insurance USING btree (patient_id, policy_number_hash) WHERE (deleted_at IS NULL)`
- `CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_key ON public.patient_insurance USING btree (patient_id, policy_number) WHERE (deleted_at IS NULL)`
- `CREATE UNIQUE INDEX patient_insurance_pkey ON public.patient_insurance USING btree (id)`
- `CREATE INDEX patient_insurance_provider_id_idx ON public.patient_insurance USING btree (provider_id)`

Triggers:

- `patient_insurance_number_guard`: `CREATE TRIGGER patient_insurance_number_guard BEFORE UPDATE ON patient_insurance FOR EACH ROW WHEN (new.policy_number_enc IS DISTINCT FROM old.policy_number_enc OR new.policy_number_hash::text IS DISTINCT FROM old.policy_number_hash::text) EXECUTE FUNCTION patient_insurance_number_guard()`
- `patient_insurance_set_updated_at`: `CREATE TRIGGER patient_insurance_set_updated_at BEFORE UPDATE ON patient_insurance FOR EACH ROW WHEN ((to_jsonb(new.*) - ARRAY['policy_number'::text, 'policy_number_enc'::text, 'policy_number_hash'::text]) IS DISTINCT FROM (to_jsonb(old.*) - ARRAY['policy_number'::text, 'policy_number_enc'::text, 'policy_number_hash'::text]) OR new.policy_number IS NOT NULL AND new.policy_number::text IS DISTINCT FROM old.policy_number::text OR row_security_active('public.patient_insurance'::text) AND app_rls.scope() IS DISTINCT FROM 'system'::text) EXECUTE FUNCTION set_updated_at()`

### `patient_medical_history`

The medical-history timeline (DB §B10).

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `kind` | history_event_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `occurred_on` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `detail` | text | null |  |  | ⚑ definition needed (owner) |
| `facility` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `removal_reason` | character varying(300) | null |  |  | Why the event was removed — mandatory on removal (BR-DEC-003, DEC-003). Null on a live row and on rows removed before the requirement. |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_medical_history_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_medical_history_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_medical_history_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_medical_history_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_medical_history_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_medical_history_deleted_at_idx ON public.patient_medical_history USING btree (deleted_at)`
- `CREATE INDEX patient_medical_history_hospital_scope_idx ON public.patient_medical_history USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_medical_history_patient_id_occurred_on_idx ON public.patient_medical_history USING btree (patient_id, occurred_on DESC)`
- `CREATE UNIQUE INDEX patient_medical_history_pkey ON public.patient_medical_history USING btree (id)`

Triggers:

- `hospitalscope_patient_history_trg`: `CREATE TRIGGER hospitalscope_patient_history_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_medical_history FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_medical_history_set_updated_at`: `CREATE TRIGGER patient_medical_history_set_updated_at BEFORE UPDATE ON patient_medical_history FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_medications`

The current-medication list (DB §B13).  Rows are usually materialized from a prescription, but not always: external and self-reported medications exist with no Rx, which is why `prescription_id` is nullable. The safety screen reads this list, so a self-reported drug still participates in interaction checking.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `prescription_id` | uuid | null |  | FK → prescriptions | The FK was added by the M5.8 migration: `prescriptions` is DB §14.2 phase 10, so this column existed before its target did. |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `dosage` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `frequency` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `start_date` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `end_date` | date | null |  |  | ⚑ definition needed (owner) |
| `prescribed_by` | uuid | null |  | FK → doctors | ⚑ definition needed (owner) |
| `status` | medication_status | NOT NULL | `'active'::medication_status` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_medications_end_after_start`: `CHECK (end_date IS NULL OR end_date >= start_date)`
- CHECK `patient_medications_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_medications_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_medications_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_medications_prescribed_by_fkey`: `FOREIGN KEY (prescribed_by) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `patient_medications_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_medications_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_medications_deleted_at_idx ON public.patient_medications USING btree (deleted_at)`
- `CREATE INDEX patient_medications_hospital_scope_idx ON public.patient_medications USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_medications_patient_id_status_idx ON public.patient_medications USING btree (patient_id, status)`
- `CREATE UNIQUE INDEX patient_medications_pkey ON public.patient_medications USING btree (id)`
- `CREATE INDEX patient_medications_prescription_id_idx ON public.patient_medications USING btree (prescription_id)`

Triggers:

- `hospitalscope_patient_medications_trg`: `CREATE TRIGGER hospitalscope_patient_medications_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_medications FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_medications_scoped_link_trg`: `CREATE TRIGGER patient_medications_scoped_link_trg BEFORE INSERT OR UPDATE OF prescription_id, hospital_id, hospital_medical_record_id ON patient_medications FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`
- `patient_medications_set_updated_at`: `CREATE TRIGGER patient_medications_set_updated_at BEFORE UPDATE ON patient_medications FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_notes`

Clinical notes on the patient (DB §B9).  `signed` gates the record: an unsigned note appears in the Overview action queue and cannot be part of a final record. RESTRICT on the author, because an unattributable clinical note is not a note.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `author_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `authored_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `signed` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `signed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `ai_assisted` | boolean | NOT NULL | `false` |  | AI-draft provenance — "AI-assisted, reviewed by …" (UX 2.5). |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_notes_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_notes_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_notes_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_notes_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_notes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_notes_deleted_at_idx ON public.patient_notes USING btree (deleted_at)`
- `CREATE INDEX patient_notes_hospital_scope_idx ON public.patient_notes USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_notes_patient_id_authored_at_idx ON public.patient_notes USING btree (patient_id, authored_at DESC)`
- `CREATE UNIQUE INDEX patient_notes_pkey ON public.patient_notes USING btree (id)`

Triggers:

- `hospitalscope_patient_notes_trg`: `CREATE TRIGGER hospitalscope_patient_notes_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_notes FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_notes_set_updated_at`: `CREATE TRIGGER patient_notes_set_updated_at BEFORE UPDATE ON patient_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_studies`

Lab and imaging study placeholders (DB §B14).  Radiology has no module yet (ADR-010 group 10 — OUT), and this is its confirmed foothold: the Imaging tab renders these rows.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `lab_order_id` | uuid | null |  | FK → lab_orders | The FK was added by the M5.8 migration — see `patient_medications.prescription_id`. |
| `modality` | study_modality | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category_label` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `performed_on` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | study_status | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_studies_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- FK `patient_studies_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_studies_lab_order_id_fkey`: `FOREIGN KEY (lab_order_id) REFERENCES lab_orders(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `patient_studies_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `patient_studies_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_studies_deleted_at_idx ON public.patient_studies USING btree (deleted_at)`
- `CREATE INDEX patient_studies_hospital_scope_idx ON public.patient_studies USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_studies_lab_order_id_idx ON public.patient_studies USING btree (lab_order_id)`
- `CREATE INDEX patient_studies_patient_id_performed_on_idx ON public.patient_studies USING btree (patient_id, performed_on DESC)`
- `CREATE UNIQUE INDEX patient_studies_pkey ON public.patient_studies USING btree (id)`

Triggers:

- `hospitalscope_patient_studies_trg`: `CREATE TRIGGER hospitalscope_patient_studies_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_studies FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_studies_scoped_link_trg`: `CREATE TRIGGER patient_studies_scoped_link_trg BEFORE INSERT OR UPDATE OF lab_order_id, hospital_id, hospital_medical_record_id ON patient_studies FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`
- `patient_studies_set_updated_at`: `CREATE TRIGGER patient_studies_set_updated_at BEFORE UPDATE ON patient_studies FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patient_vital_signs`

Vital-sign snapshots (DB §B11, and §D3).  One physical table serves both the profile's "latest vitals" and the per-encounter capture: DB §D3 records that `VitalSigns` and `RecordVitalSigns` are the same shape, and sets `record_id` when the reading was taken during an encounter. A second table would be the same columns with a different name and two places to change a range.  **Blood pressure is two columns**, not the string `"128/82"` the frontend carries (DB §14.5-14). A single string cannot be range-checked and cannot be charted, and both are requirements here.  `bmi` is a **stored generated column** — Postgres computes it from weight and height on write. DB §14.5-6 says derived values should not be double-stored; a generated column is the form of storage that cannot disagree with its inputs.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `record_id` | uuid | null |  | FK → medical_records | The FK was added by the M5.7 migration: `medical_records` is DB §14.2 phase 9, so the column existed here before its target did. |
| `recorded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `blood_pressure_systolic` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `blood_pressure_diastolic` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `heart_rate_bpm` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `temperature_c` | numeric(4,1) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `respiratory_rate` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `oxygen_saturation` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `weight_kg` | numeric(5,2) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `height_cm` | numeric(5,1) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `bmi` | numeric(4,1) | null | `generated STORED: round((weight_kg / ((NULLIF(height_cm, (0)::numeric) / (100)::numeric) * (NULLIF(height_cm, (0)::numeric) / (100)::numeric))), 1)` |  | Generated by the database. The `dbgenerated` default is how the generation expression is declared to Prisma — without it the drift check reads the expression as a missing default and reports drift on every run (measured during M5.1; see ADR-023 §4). |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |

Constraints:

- CHECK `patient_vital_signs_diastolic_range`: `CHECK (blood_pressure_diastolic >= 20 AND blood_pressure_diastolic <= 200)`
- CHECK `patient_vital_signs_heart_rate_range`: `CHECK (heart_rate_bpm >= 20 AND heart_rate_bpm <= 300)`
- CHECK `patient_vital_signs_height_positive`: `CHECK (height_cm > 0::numeric)`
- CHECK `patient_vital_signs_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `patient_vital_signs_oxygen_saturation_range`: `CHECK (oxygen_saturation >= 0 AND oxygen_saturation <= 100)`
- CHECK `patient_vital_signs_respiratory_rate_range`: `CHECK (respiratory_rate >= 4 AND respiratory_rate <= 80)`
- CHECK `patient_vital_signs_systolic_range`: `CHECK (blood_pressure_systolic >= 40 AND blood_pressure_systolic <= 300)`
- CHECK `patient_vital_signs_temperature_range`: `CHECK (temperature_c >= 30::numeric AND temperature_c <= 45::numeric)`
- CHECK `patient_vital_signs_weight_positive`: `CHECK (weight_kg > 0::numeric)`
- FK `patient_vital_signs_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `patient_vital_signs_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `patient_vital_signs_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `patient_vital_signs_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patient_vital_signs_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patient_vital_signs_deleted_at_idx ON public.patient_vital_signs USING btree (deleted_at)`
- `CREATE INDEX patient_vital_signs_hospital_scope_idx ON public.patient_vital_signs USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX patient_vital_signs_patient_id_recorded_at_idx ON public.patient_vital_signs USING btree (patient_id, recorded_at DESC)`
- `CREATE UNIQUE INDEX patient_vital_signs_pkey ON public.patient_vital_signs USING btree (id)`
- `CREATE INDEX patient_vital_signs_record_id_idx ON public.patient_vital_signs USING btree (record_id)`

Triggers:

- `hospitalscope_patient_vitals_trg`: `CREATE TRIGGER hospitalscope_patient_vitals_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON patient_vital_signs FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id')`
- `patient_vital_signs_scoped_link_trg`: `CREATE TRIGGER patient_vital_signs_scoped_link_trg BEFORE INSERT OR UPDATE OF record_id, hospital_id, hospital_medical_record_id ON patient_vital_signs FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`
- `patient_vital_signs_set_updated_at`: `CREATE TRIGGER patient_vital_signs_set_updated_at BEFORE UPDATE ON patient_vital_signs FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `patients`

The patient master record (DB §B3).  **A clinical record, optionally linked to an account (ADR-030).** The record is still owned and created by clinicians, and still carries no credential row of its own — `user_credentials` hangs off `users`, not off this table. What ADR-030 adds is `user_id`: a link to the platform account of the person this record describes, when one exists.  ADR-018 §3 previously read "patients are records, not users" and is amended in that clause only, by owner decision of 2026-09-02. The rest of ADR-018 — single clinic, billing off, mobile readiness — stands.  `age`, `next_appointment` and `has_severe_allergy` are **not** columns. DB §14.5-6 lists them among the values the DTOs store alongside the source data; storing an age next to a date of birth guarantees the two disagree within a year.

Tenant class: **Indirect** · Sensitivity: **PII/PHI** · RLS: on, 10 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `mrn` | character varying(20) | NOT NULL |  | UNIQUE | The medical record number. Displayed to administrators as last-4 only (UX §1.5.6); the masking lives in the projection, not here — a masked value in the column would be unusable for lookup. |
| `full_name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `date_of_birth` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `gender` | gender | NOT NULL |  |  | ⚑ definition needed (owner) |
| `blood_type` | blood_type | NOT NULL |  |  | ⚑ definition needed (owner) |
| `phone` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `email` | citext | null |  |  | ⚑ definition needed (owner) |
| `address` | text | null |  |  | ⚑ definition needed (owner) |
| `photo_url` | text | null |  |  | ⚑ definition needed (owner) |
| `status` | patient_status | NOT NULL | `'active'::patient_status` |  | Not used any more: each hospital has its own in `HospitalPatientState`. These keep the last shared value, and the database refuses a hospital that writes them. |
| `risk_level` | risk_level | NOT NULL | `'not_assessed'::risk_level` |  | ⚑ definition needed (owner) |
| `medical_notes` | text | null |  |  | Not used any more, and always NULL: each hospital has its own note in `HospitalPatientState`. What was here is in `RetiredPatientNote`. |
| `last_visit_at` | timestamp(3) with time zone | null |  |  | A denormalized cache; the source of truth is appointments/records. Kept because the patient list sorts on it and the join would be a lateral over four fact tables. |
| `registered_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `assigned_doctor_id` | uuid | null |  | FK → doctors | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | The person is removed at every hospital. No hospital sets this: it removes a patient from its own list on the Hospital Medical Record. |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `user_id` | uuid | null |  | FK → users, UNIQUE | The platform account of the person this record describes (ADR-030 §1).  **Nullable, and that is the load-bearing choice.** A patient is registered at the front desk by a clinician and must be a complete, usable record before that person has ever downloaded an app — and for the many who never will. `NOT NULL` would make an account a precondition for receiving care, and would force a backfill that has to guess which account owns which record. That guess is the identity-proofing hazard ADR-030 §4 exists to avoid, so the column is nullable and there is no backfill at all.  **Unique**, because the mapping is one-to-at-most-one in both directions. Postgres permits unlimited NULLs under a unique constraint, so this one column says "every linked record is linked to a different account, and unlinked records are unconstrained" exactly.  `SET NULL`, never `CASCADE` (DB §7: PHI is never hard-deleted). If a `users` row were ever removed, the clinical record must survive it and revert to unlinked. `CASCADE` here would delete a person's entire medical history because their app account went away.  Note this is **not** `email`. `patients.email` above is a nullable, non-unique, clinician-typed *contact* field; `users.email` is the citext-unique login. The two are never joined implicitly — one typo or one shared family address would disclose a stranger's chart. |

Constraints:

- CHECK `patients_date_of_birth_past`: `CHECK (date_of_birth <= (now() AT TIME ZONE 'UTC'::text)::date)`
- CHECK `patients_public_id_prefix`: `CHECK (public_id::text ~~ 'PT-%'::text)`
- FK `patients_assigned_doctor_id_fkey`: `FOREIGN KEY (assigned_doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `patients_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `patients_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX patients_assigned_doctor_id_idx ON public.patients USING btree (assigned_doctor_id)`
- `CREATE INDEX patients_deleted_at_idx ON public.patients USING btree (deleted_at)`
- `CREATE INDEX patients_full_name_trgm_idx ON public.patients USING gin (full_name gin_trgm_ops)`
- `CREATE UNIQUE INDEX patients_mrn_key ON public.patients USING btree (mrn)`
- `CREATE INDEX patients_mrn_trgm_idx ON public.patients USING gin (mrn gin_trgm_ops)`
- `CREATE INDEX patients_phone_trgm_idx ON public.patients USING gin (phone gin_trgm_ops)`
- `CREATE UNIQUE INDEX patients_pkey ON public.patients USING btree (id)`
- `CREATE UNIQUE INDEX patients_public_id_key ON public.patients USING btree (public_id)`
- `CREATE INDEX patients_status_idx ON public.patients USING btree (status)`
- `CREATE UNIQUE INDEX patients_user_id_key ON public.patients USING btree (user_id)`

Triggers:

- `patients_a_shared_state_guard`: `CREATE TRIGGER patients_a_shared_state_guard BEFORE INSERT OR UPDATE OF status, risk_level, deleted_at, medical_notes ON patients FOR EACH ROW EXECUTE FUNCTION patients_shared_state_guard()`
- `patients_set_updated_at`: `CREATE TRIGGER patients_set_updated_at BEFORE UPDATE ON patients FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `permission_matrix_state`

The permission matrix's revision counter (RM M7.4, API §15.2–15.3).  ## Why the grid needs a row that is not part of the grid  The matrix *is* `role_permissions` — that join table is what every authorization decision resolves against, and a second denormalised copy of it would be a second thing to keep in step. What a set of rows cannot carry is an **aggregate identity**: "the matrix as it stood when this editor was opened" has nothing to compare against, so API §15.3's concurrent-edit 409 has nothing to detect.  This table is that identity and nothing else. One row, one counter, and the attribution columns a save needs.  ## Why not `platform_settings`  It was the obvious home — a keyed JSON value with `updated_by` and `updated_at` already on it — and it is the wrong one. DB §L1 names eleven slices and `platform_settings_key_check` enforces exactly those eleven, on purpose: the constraint's own comment says a twelfth key "would be a settings panel with nothing reading it, or a typo silently shadowing a real slice". A matrix revision is not a settings slice an administrator edits in a panel; it is authorization state. Widening that CHECK to fit it would have cost the constraint the property it exists for.  ## Why a singleton, enforced rather than assumed  There is one permission matrix. `id` is fixed at 1 by a CHECK, so a second row is not representable — without it, "the revision" becomes a query that can return two answers, and a compare-and-set against the wrong one silently overwrites somebody's save.  `revision` starts at 1, matching the frontend's `DEFAULT_PERMISSION_STATE.revision`, so a freshly seeded platform and an editor opened against it agree without a special case.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | smallint | NOT NULL | `1` | PK | Always 1 — the singleton guard (`permission_matrix_state_id_check`). |
| `revision` | integer | NOT NULL | `1` |  | Bumped on every successful save. A stale value in a `PUT` body is the 409 of API §15.3. |
| `updated_by` | uuid | null |  | FK → users | SET NULL, like every other attribution column here: who last changed the matrix outlives their account, and the row must not disappear with them. |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `permission_matrix_state_id_check`: `CHECK (id = 1)`
- CHECK `permission_matrix_state_revision_check`: `CHECK (revision >= 1)`
- FK `permission_matrix_state_updated_by_fkey`: `FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `permission_matrix_state_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX permission_matrix_state_pkey ON public.permission_matrix_state USING btree (id)`

### `permissions`

Fine-grained capability (DB §A2).  The 23 codes of the `Permission` union in `frontend/src/types/auth`, which states the rule this table has to keep true: "a capability that is not listed here cannot be referenced anywhere". The seed asserts the count, so a 23rd row cannot appear without the union growing too.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 3 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `code` | character varying(60) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `domain` | character varying(30) | NOT NULL |  |  | Matrix group (UX §3.9): Clinical data · Scheduling · Communication · Administration · Audit · AI assistant. |
| `description` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- PK `permissions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX permissions_code_key ON public.permissions USING btree (code)`
- `CREATE UNIQUE INDEX permissions_pkey ON public.permissions USING btree (id)`

Triggers:

- `permissions_set_updated_at`: `CREATE TRIGGER permissions_set_updated_at BEFORE UPDATE ON permissions FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
- `permissions_version_code_update`: `CREATE TRIGGER permissions_version_code_update AFTER UPDATE ON permissions REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_permission_code()`

### `platform_admin_grants`

Explicit Platform Admin scope (OD-07, multi-hospital §2.2). An `admin` account is a Platform Admin only while it holds an active row here; it is a Hospital Admin only while it holds one active `hospital_role_assignments` row for the `admin` role. Platform scope is never inferred from the absence of a hospital assignment, and an account holding both is ambiguous and receives no administrative scope. Migration 20261124110000_platform_admin_grants adds the exclusivity triggers.

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users, UNIQUE (partial) | ⚑ definition needed (owner) |
| `granted_by` | uuid | null |  | FK → users | NULL only for the bootstrap administrator (no actor exists yet). |
| `reason` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `granted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `revoked_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |

Constraints:

- CHECK `platform_admin_grants_not_self_check`: `CHECK (granted_by IS NULL OR granted_by <> user_id)`
- CHECK `platform_admin_grants_reason_check`: `CHECK (char_length(btrim(reason)) >= 12)`
- CHECK `platform_admin_grants_revocation_check`: `CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) OR revoked_at IS NOT NULL AND revoked_by IS NULL)`
- FK `platform_admin_grants_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `platform_admin_grants_revoked_by_fkey`: `FOREIGN KEY (revoked_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `platform_admin_grants_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `platform_admin_grants_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX platform_admin_grants_one_active_per_user_key ON public.platform_admin_grants USING btree (user_id) WHERE (revoked_at IS NULL)`
- `CREATE UNIQUE INDEX platform_admin_grants_pkey ON public.platform_admin_grants USING btree (id)`
- `CREATE INDEX platform_admin_grants_user_revoked_idx ON public.platform_admin_grants USING btree (user_id, revoked_at)`

Triggers:

- `platform_admin_grant_revocation_guard`: `CREATE CONSTRAINT TRIGGER platform_admin_grant_revocation_guard AFTER UPDATE OF revoked_at ON platform_admin_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (old.revoked_at IS NULL AND new.revoked_at IS NOT NULL) EXECUTE FUNCTION assert_platform_admin_survives()`
- `platform_admin_grants_exclusive`: `CREATE TRIGGER platform_admin_grants_exclusive BEFORE INSERT OR UPDATE ON platform_admin_grants FOR EACH ROW EXECUTE FUNCTION platform_admin_grants_exclusive()`
- `platform_admin_grants_no_delete`: `CREATE TRIGGER platform_admin_grants_no_delete BEFORE DELETE ON platform_admin_grants FOR EACH ROW EXECUTE FUNCTION platform_admin_grants_no_delete()`

### `platform_integrations`

A connected platform service (DB §L2).

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `description` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `connected` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `last_sync_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `config_enc` | bytea | null |  |  | Credentials as write-only secrets (DB §10) — encrypted at rest and never returned by the API. |
| `updated_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `platform_integrations_updated_by_fkey`: `FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `platform_integrations_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX platform_integrations_name_key ON public.platform_integrations USING btree (name)`
- `CREATE UNIQUE INDEX platform_integrations_pkey ON public.platform_integrations USING btree (id)`

Triggers:

- `platform_integrations_set_updated_at`: `CREATE TRIGGER platform_integrations_set_updated_at BEFORE UPDATE ON platform_integrations FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `platform_settings`

Platform configuration, one JSONB row per slice (DB §L1).  Eleven slices — general, organization, branding, localization, notifications, security, email, sms, backup, retention, privacy. DB §L1 recommends exactly this shape and gives the reason: "slices are read/written whole", because each form panel edits one. Eleven tables of scalar columns would make adding a field a migration; one keyed JSONB row makes it a schema change at the API, which is where the validation already lives (M24).

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `key` | character varying(30) | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `value` | jsonb | NOT NULL |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `platform_settings_key_check`: `CHECK (key::text = ANY (ARRAY['general'::character varying, 'organization'::character varying, 'branding'::character varying, 'localization'::character varying, 'notifications'::character varying, 'security'::character varying, 'email'::character varying, 'sms'::character varying, 'backup'::character varying, 'retention'::character varying, 'privacy'::character varying]::text[]))`
- CHECK `platform_settings_value_is_object`: `CHECK (jsonb_typeof(value) = 'object'::text)`
- FK `platform_settings_updated_by_fkey`: `FOREIGN KEY (updated_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `platform_settings_pkey`: `PRIMARY KEY (key)`

Indexes:

- `CREATE UNIQUE INDEX platform_settings_pkey ON public.platform_settings USING btree (key)`

Triggers:

- `platform_settings_set_updated_at`: `CREATE TRIGGER platform_settings_set_updated_at BEFORE UPDATE ON platform_settings FOR EACH ROW WHEN (NOT (old.updated_by IS NOT NULL AND new.updated_by IS NULL AND NOT new.value IS DISTINCT FROM old.value)) EXECUTE FUNCTION set_updated_at()`

### `policies`

A versioned clinic policy (DB §K11).

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `category` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `summary` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `version` | character varying(20) | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `author_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `body` | text | null |  |  | From `database/medora.dbml`. `body` and `effective_date` are NOT NULL there; they are optional here because no policy written through the API so far has either, and the API contract does not carry them yet (reconciliation §7). |
| `effective_date` | date | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals, part of a UNIQUE key (partial) | #261, D-261-02 (ADR-062): the hospital that owns this policy. NULL = legacy row with no recorded owner (never inferred, #17); set once, never changed. |

Constraints:

- FK `policies_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `policies_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `policies_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX policies_deleted_at_idx ON public.policies USING btree (deleted_at)`
- `CREATE UNIQUE INDEX policies_hospital_title_version_key ON public.policies USING btree (hospital_id, title, version) WHERE (hospital_id IS NOT NULL)`
- `CREATE UNIQUE INDEX policies_pkey ON public.policies USING btree (id)`
- `CREATE UNIQUE INDEX policies_title_version_key ON public.policies USING btree (title, version) WHERE (hospital_id IS NULL)`

Triggers:

- `hospitalscope_policy_trg`: `CREATE TRIGGER hospitalscope_policy_trg BEFORE UPDATE OF hospital_id ON policies FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`
- `policies_set_updated_at`: `CREATE TRIGGER policies_set_updated_at BEFORE UPDATE ON policies FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `prescription_history_entries`

The medication-history entries shown on the detail page (DB §F6).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 15 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `prescription_id` | uuid | NOT NULL |  | FK → prescriptions | ⚑ definition needed (owner) |
| `occurred_on` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `event` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `detail` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `prescription_history_entries_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `prescription_history_entries_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX prescription_history_entries_pkey ON public.prescription_history_entries USING btree (id)`
- `CREATE INDEX prescription_history_entries_prescription_id_occurred_on_idx ON public.prescription_history_entries USING btree (prescription_id, occurred_on DESC)`

### `prescription_notes`

Notes on a prescription (DB §F5).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `prescription_id` | uuid | NOT NULL |  | FK → prescriptions | ⚑ definition needed (owner) |
| `author_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `authored_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `prescription_notes_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescription_notes_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `prescription_notes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX prescription_notes_pkey ON public.prescription_notes USING btree (id)`
- `CREATE INDEX prescription_notes_prescription_id_authored_at_idx ON public.prescription_notes USING btree (prescription_id, authored_at DESC)`

Triggers:

- `prescription_notes_set_updated_at`: `CREATE TRIGGER prescription_notes_set_updated_at BEFORE UPDATE ON prescription_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `prescription_safety_warnings`

Safety-screen outcomes, persisted with the prescription (DB §F4).  The acknowledgment columns are the audit trail UX 2.7 requires: a severe interaction can only be passed with `{ acknowledgedWarningIds, reason }` (API §7.7), and the reason is what a later review reads. A CHECK ties the two together, so an acknowledgment with no reason is not representable.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 13 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `prescription_id` | uuid | NOT NULL |  | FK → prescriptions | ⚑ definition needed (owner) |
| `kind` | safety_warning_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `severity` | safety_warning_severity | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `detail` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `acknowledged_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `acknowledged_reason` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `acknowledged_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `found_against` | text[] | NOT NULL | `ARRAY[]::text[]` |  | What the check made at the signature found this warning against: recorded allergies or medicines. For a notice this can include an entry added after the check the doctor saw (#477, decision 8). Empty on a warning stored before migration 20261231110100, which did not keep it. |

Constraints:

- CHECK `prescription_safety_warnings_acknowledgment_complete`: `CHECK (acknowledged_by IS NULL AND acknowledged_reason IS NULL AND acknowledged_at IS NULL OR acknowledged_by IS NOT NULL AND acknowledged_reason IS NOT NULL AND acknowledged_at IS NOT NULL)`
- FK `prescription_safety_warnings_acknowledged_by_fkey`: `FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `prescription_safety_warnings_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `prescription_safety_warnings_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX prescription_safety_warnings_pkey ON public.prescription_safety_warnings USING btree (id)`
- `CREATE INDEX prescription_safety_warnings_prescription_id_idx ON public.prescription_safety_warnings USING btree (prescription_id)`

Triggers:

- `prescription_safety_warnings_set_updated_at`: `CREATE TRIGGER prescription_safety_warnings_set_updated_at BEFORE UPDATE ON prescription_safety_warnings FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `prescription_timeline_events`

The prescription lifecycle timeline (DB §F7).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 15 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `prescription_id` | uuid | NOT NULL |  | FK → prescriptions | ⚑ definition needed (owner) |
| `kind` | prescription_timeline_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `actor_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `actor_name` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `detail` | character varying(300) | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `prescription_timeline_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `prescription_timeline_events_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `prescription_timeline_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX prescription_timeline_events_pkey ON public.prescription_timeline_events USING btree (id)`
- `CREATE INDEX prescription_timeline_events_prescription_id_occurred_at_idx ON public.prescription_timeline_events USING btree (prescription_id, occurred_at DESC)`

### `prescriptions`

The prescription document (DB §F3, ADR-002).  **Defaults to `draft`, not to `pending-approval`.** DB §F3 predates ADR-002, which makes `draft` the creation state and explains why it is load-bearing: "A draft has not been prescribed: it does not appear in the patient's medication list, generates no notification, and produces no timeline `prescribed` event." It is the state that makes API §7.7's fail-closed rule expressible — a prescription whose safety check could not run **stays in draft**. Defaulting to `pending-approval` would mean a row that failed its safety check is already in the approval queue.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 11 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(20) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → hospital_medical_records, FK → patients | ⚑ definition needed (owner) |
| `medication_id` | uuid | NOT NULL |  | FK → medications | ⚑ definition needed (owner) |
| `prescribing_doctor_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → doctors | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | ⚑ definition needed (owner) |
| `record_id` | uuid | null |  | FK → medical_records | ⚑ definition needed (owner) |
| `strength` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `dosage` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `frequency` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `route` | medication_route | NOT NULL |  |  | ⚑ definition needed (owner) |
| `duration_days` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `quantity` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `instructions` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | prescription_status | NOT NULL | `'draft'::prescription_status` |  | ⚑ definition needed (owner) |
| `start_date` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `end_date` | date | NOT NULL |  |  | ⚑ definition needed (owner) |
| `refills_allowed` | smallint | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `refills_remaining` | smallint | NOT NULL | `0` |  | ⚑ definition needed (owner) |
| `refill_status` | refill_status | NOT NULL | `'none'::refill_status` |  | ⚑ definition needed (owner) |
| `signed_at` | timestamp(3) with time zone | null |  |  | Required before send (UX 2.7 "Sign & send"). A prescription with no signature has not been prescribed by anyone. |
| `discontinued_reason` | character varying(300) | null |  |  | Required when discontinued (P4) — enforced by CHECK. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → doctor_employments, FK → hospital_departments, FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | null |  | FK → doctor_employments | ⚑ definition needed (owner) |

Constraints:

- CHECK `prescriptions_discontinued_reason_required`: `CHECK (status <> 'discontinued'::prescription_status OR discontinued_reason IS NOT NULL)`
- CHECK `prescriptions_duration_positive`: `CHECK (duration_days > 0)`
- CHECK `prescriptions_employment_scope_check`: `CHECK ((hospital_id IS NULL) = (doctor_employment_id IS NULL))`
- CHECK `prescriptions_end_after_start`: `CHECK (end_date >= start_date)`
- CHECK `prescriptions_hospital_scope_pair_check`: `CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL) AND (hospital_id IS NULL OR patient_id IS NOT NULL))`
- CHECK `prescriptions_public_id_prefix`: `CHECK (public_id::text ~~ 'RX-%'::text)`
- CHECK `prescriptions_quantity_positive`: `CHECK (quantity > 0)`
- CHECK `prescriptions_refills_allowed_non_negative`: `CHECK (refills_allowed >= 0)`
- CHECK `prescriptions_refills_remaining_within_allowed`: `CHECK (refills_remaining >= 0 AND refills_remaining <= refills_allowed)`
- CHECK `prescriptions_signed_at_matches_status`: `CHECK ((status = 'draft'::prescription_status) = (signed_at IS NULL))`
- FK `prescriptions_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `prescriptions_doctor_employment_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id, prescribing_doctor_id) REFERENCES doctor_employments(id, hospital_id, doctor_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_hospital_medical_record_fkey`: `FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id) REFERENCES hospital_medical_records(id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_medication_id_fkey`: `FOREIGN KEY (medication_id) REFERENCES medications(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_prescribing_doctor_id_fkey`: `FOREIGN KEY (prescribing_doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `prescriptions_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `prescriptions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX prescriptions_deleted_at_idx ON public.prescriptions USING btree (deleted_at)`
- `CREATE INDEX prescriptions_hospital_department_idx ON public.prescriptions USING btree (hospital_id, hospital_department_id)`
- `CREATE INDEX prescriptions_hospital_scope_idx ON public.prescriptions USING btree (hospital_id, hospital_medical_record_id) WHERE (hospital_id IS NOT NULL)`
- `CREATE INDEX prescriptions_medication_id_idx ON public.prescriptions USING btree (medication_id)`
- `CREATE INDEX prescriptions_patient_id_status_idx ON public.prescriptions USING btree (patient_id, status)`
- `CREATE UNIQUE INDEX prescriptions_pkey ON public.prescriptions USING btree (id)`
- `CREATE INDEX prescriptions_prescribing_doctor_id_created_at_idx ON public.prescriptions USING btree (prescribing_doctor_id, created_at DESC)`
- `CREATE UNIQUE INDEX prescriptions_public_id_key ON public.prescriptions USING btree (public_id)`
- `CREATE INDEX prescriptions_status_end_date_idx ON public.prescriptions USING btree (status, end_date)`

Triggers:

- `hospitalscope_prescriptions_trg`: `CREATE TRIGGER hospitalscope_prescriptions_trg BEFORE UPDATE OF hospital_id, hospital_medical_record_id, doctor_employment_id ON prescriptions FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id', 'doctor_employment_id')`
- `prescriptions_enforce_transition`: `CREATE TRIGGER prescriptions_enforce_transition BEFORE UPDATE OF status ON prescriptions FOR EACH ROW EXECUTE FUNCTION enforce_prescription_transition()`
- `prescriptions_scoped_link_trg`: `CREATE TRIGGER prescriptions_scoped_link_trg BEFORE INSERT OR UPDATE OF record_id, hospital_id, hospital_medical_record_id ON prescriptions FOR EACH ROW EXECUTE FUNCTION validate_scoped_clinical_links()`
- `prescriptions_set_updated_at`: `CREATE TRIGGER prescriptions_set_updated_at BEFORE UPDATE ON prescriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `published_slots`

_⚑ definition needed (owner)_

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK, part of a UNIQUE key | ⚑ definition needed (owner) |
| `hospital_id` | uuid | NOT NULL |  | FK → doctor_employments, FK → hospitals, part of a UNIQUE key | ⚑ definition needed (owner) |
| `doctor_employment_id` | uuid | NOT NULL |  | FK → doctor_employments, part of a UNIQUE key | ⚑ definition needed (owner) |
| `starts_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `duration_minutes` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `withdrawn_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `published_slots_duration_check`: `CHECK (duration_minutes > 0)`
- FK `published_slots_employment_hospital_fkey`: `FOREIGN KEY (doctor_employment_id, hospital_id) REFERENCES doctor_employments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `published_slots_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `published_slots_pkey`: `PRIMARY KEY (id)`
- UNIQUE `published_slots_id_hospital_employment_key`: `UNIQUE (id, hospital_id, doctor_employment_id)`

Indexes:

- `CREATE INDEX published_slots_employment_starts_idx ON public.published_slots USING btree (doctor_employment_id, starts_at)`
- `CREATE INDEX published_slots_hospital_starts_idx ON public.published_slots USING btree (hospital_id, starts_at)`
- `CREATE UNIQUE INDEX published_slots_id_hospital_employment_key ON public.published_slots USING btree (id, hospital_id, doctor_employment_id)`
- `CREATE UNIQUE INDEX published_slots_pkey ON public.published_slots USING btree (id)`

Triggers:

- `hospitalscope_slot_trg`: `CREATE TRIGGER hospitalscope_slot_trg BEFORE UPDATE OF hospital_id, doctor_employment_id ON published_slots FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'doctor_employment_id')`
- `published_slots_active_employment_trg`: `CREATE TRIGGER published_slots_active_employment_trg BEFORE INSERT OR UPDATE OF doctor_employment_id, hospital_id ON published_slots FOR EACH ROW EXECUTE FUNCTION validate_active_published_slot()`

### `queue_entries`

The live consultation queue (DB §K8).  `waiting_minutes` is derived from `enqueued_at` and is not a column (DB §14.5-6) — a stored waiting time is wrong one minute after it is written.

Tenant class: **Direct** · Sensitivity: **PII/PHI** · RLS: on, 6 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `ticket` | character varying(10) | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `patient_id` | uuid | null |  | FK → patients | ⚑ definition needed (owner) |
| `patient_name` | character varying(120) | NOT NULL |  |  | The display name, kept even when `patient_id` is null: the mock stores only a name, and a walk-in may be queued before being matched to a record. |
| `reason` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `priority` | queue_priority | NOT NULL | `'routine'::queue_priority` |  | ⚑ definition needed (owner) |
| `enqueued_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `estimated_minutes` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `room_id` | uuid | null |  | FK → rooms | ⚑ definition needed (owner) |
| `delayed` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals, part of a UNIQUE key (partial) | Owning hospital (#21; migration 20261123130000). Nullable: legacy rows keep NULL until an approved mapping (#17). Immutable once assigned; a hospital-owned entry's room must belong to the same hospital (trigger). |
| `service_day` | date | null |  | part of a UNIQUE key (partial) | Hospital-local calendar day of `enqueued_at` (#275; migration 20261212110000). Set by trigger from hospitals.timezone and overwritten on every write: never supply it. NULL for legacy rows with no hospital, which keep the old global UTC-day rule under the SQL-only expression index `queue_entries_ticket_per_day_legacy`. |

Constraints:

- CHECK `queue_entries_estimated_minutes_non_negative`: `CHECK (estimated_minutes >= 0)`
- FK `queue_entries_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `queue_entries_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `queue_entries_room_id_fkey`: `FOREIGN KEY (room_id) REFERENCES rooms(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `queue_entries_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX queue_entries_deleted_at_idx ON public.queue_entries USING btree (deleted_at)`
- `CREATE INDEX queue_entries_enqueued_at_idx ON public.queue_entries USING btree (enqueued_at)`
- `CREATE INDEX queue_entries_hospital_enqueued_idx ON public.queue_entries USING btree (hospital_id, enqueued_at)`
- `CREATE UNIQUE INDEX queue_entries_pkey ON public.queue_entries USING btree (id)`
- `CREATE UNIQUE INDEX queue_entries_ticket_per_day ON public.queue_entries USING btree (hospital_id, ticket, service_day) WHERE ((deleted_at IS NULL) AND (hospital_id IS NOT NULL))`
- `CREATE UNIQUE INDEX queue_entries_ticket_per_day_legacy ON public.queue_entries USING btree (ticket, (((enqueued_at AT TIME ZONE 'UTC'::text))::date)) WHERE ((deleted_at IS NULL) AND (hospital_id IS NULL))`

Triggers:

- `hospitalscope_queue_entries_trg`: `CREATE TRIGGER hospitalscope_queue_entries_trg BEFORE UPDATE OF hospital_id ON queue_entries FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`
- `queue_entries_hospital_link_trg`: `CREATE TRIGGER queue_entries_hospital_link_trg BEFORE INSERT OR UPDATE OF hospital_id, room_id ON queue_entries FOR EACH ROW EXECUTE FUNCTION validate_queue_entry_hospital()`
- `queue_entries_service_day_trg`: `CREATE TRIGGER queue_entries_service_day_trg BEFORE INSERT OR UPDATE OF enqueued_at, hospital_id, service_day ON queue_entries FOR EACH ROW EXECUTE FUNCTION set_queue_entry_service_day()`
- `queue_entries_set_updated_at`: `CREATE TRIGGER queue_entries_set_updated_at BEFORE UPDATE ON queue_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_allergies`

Allergies as documented at the encounter (DB §D6).  A snapshot, deliberately not a join onto `patient_allergies` — see the file header. The record says what was known then.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records, part of a UNIQUE key | ⚑ definition needed (owner) |
| `allergen` | character varying(120) | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `severity` | allergy_severity | NOT NULL |  |  | ⚑ definition needed (owner) |
| `reaction` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `record_allergies_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_allergies_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX record_allergies_pkey ON public.record_allergies USING btree (id)`
- `CREATE UNIQUE INDEX record_allergies_record_id_allergen_key ON public.record_allergies USING btree (record_id, allergen)`

Triggers:

- `record_allergies_set_updated_at`: `CREATE TRIGGER record_allergies_set_updated_at BEFORE UPDATE ON record_allergies FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_attachments`

Files attached to the record (DB §D8).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records | ⚑ definition needed (owner) |
| `name` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `kind` | record_attachment_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `size_kb` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `file_id` | uuid | NOT NULL |  | FK → files | ⚑ definition needed (owner) |
| `uploaded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `uploaded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `record_attachments_size_positive`: `CHECK (size_kb > 0)`
- FK `record_attachments_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `record_attachments_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `record_attachments_uploaded_by_fkey`: `FOREIGN KEY (uploaded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `record_attachments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX record_attachments_file_id_idx ON public.record_attachments USING btree (file_id)`
- `CREATE UNIQUE INDEX record_attachments_pkey ON public.record_attachments USING btree (id)`
- `CREATE INDEX record_attachments_record_id_idx ON public.record_attachments USING btree (record_id)`

Triggers:

- `record_attachments_file_owner_trg`: `CREATE TRIGGER record_attachments_file_owner_trg BEFORE INSERT OR UPDATE OF file_id, record_id ON record_attachments FOR EACH ROW EXECUTE FUNCTION validate_clinical_file_owner()`
- `record_attachments_set_updated_at`: `CREATE TRIGGER record_attachments_set_updated_at BEFORE UPDATE ON record_attachments FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_diagnoses`

ICD-10 coded diagnoses (DB §D2).  At most one primary per record, by partial unique index — the constraint this milestone's verify step names. A record with two primary diagnoses has no answer to "what was this visit for", which every summary line and every analytics rollup asks.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records, UNIQUE (partial), part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `icd_code_id` | uuid | NOT NULL |  | FK → icd_codes, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `is_primary` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `recorded_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `recorded_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | Set when an edit replaces the record's diagnoses (#278): the row leaves active views but is never hard-deleted (clinical data retention policy). |

Constraints:

- FK `record_diagnoses_icd_code_id_fkey`: `FOREIGN KEY (icd_code_id) REFERENCES icd_codes(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `record_diagnoses_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `record_diagnoses_recorded_by_fkey`: `FOREIGN KEY (recorded_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `record_diagnoses_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX record_diagnoses_icd_code_id_idx ON public.record_diagnoses USING btree (icd_code_id)`
- `CREATE UNIQUE INDEX record_diagnoses_one_primary ON public.record_diagnoses USING btree (record_id) WHERE (is_primary AND (deleted_at IS NULL))`
- `CREATE UNIQUE INDEX record_diagnoses_pkey ON public.record_diagnoses USING btree (id)`
- `CREATE UNIQUE INDEX record_diagnoses_record_id_icd_code_id_key ON public.record_diagnoses USING btree (record_id, icd_code_id) WHERE (deleted_at IS NULL)`

### `record_issue_reports`

"Report an issue with this record" (DB §S6, UX 2.3 → admin queue 3.1).  The record itself is never edited in place to fix a dispute — it is a clinical document. The report is the parallel track, and it resolves independently of the record's own status.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 9 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records | ⚑ definition needed (owner) |
| `reported_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `description` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'open'::character varying` |  | open \| investigating \| resolved — closed by CHECK. |
| `resolved_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `resolved_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `record_issue_reports_resolved_at_iff_resolved`: `CHECK ((status::text = 'resolved'::text) = (resolved_at IS NOT NULL))`
- CHECK `record_issue_reports_status_check`: `CHECK (status::text = ANY (ARRAY['open'::character varying, 'investigating'::character varying, 'resolved'::character varying]::text[]))`
- FK `record_issue_reports_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `record_issue_reports_reported_by_fkey`: `FOREIGN KEY (reported_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `record_issue_reports_resolved_by_fkey`: `FOREIGN KEY (resolved_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `record_issue_reports_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX record_issue_reports_open_idx ON public.record_issue_reports USING btree (created_at) WHERE ((status)::text <> 'resolved'::text)`
- `CREATE UNIQUE INDEX record_issue_reports_pkey ON public.record_issue_reports USING btree (id)`
- `CREATE INDEX record_issue_reports_record_id_idx ON public.record_issue_reports USING btree (record_id)`
- `CREATE INDEX record_issue_reports_status_created_at_idx ON public.record_issue_reports USING btree (status, created_at)`

Triggers:

- `record_issue_reports_set_updated_at`: `CREATE TRIGGER record_issue_reports_set_updated_at BEFORE UPDATE ON record_issue_reports FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_medications`

Medications prescribed within the encounter (DB §D5).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `dosage` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `frequency` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `instructions` | text | null |  |  | ⚑ definition needed (owner) |
| `status` | medication_status | NOT NULL | `'active'::medication_status` |  | ⚑ definition needed (owner) |
| `prescription_id` | uuid | null |  | FK → prescriptions | The FK was added by the M5.8 migration — `prescriptions` is DB §14.2 phase 10. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `record_medications_prescription_id_fkey`: `FOREIGN KEY (prescription_id) REFERENCES prescriptions(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `record_medications_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_medications_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX record_medications_pkey ON public.record_medications USING btree (id)`
- `CREATE INDEX record_medications_prescription_id_idx ON public.record_medications USING btree (prescription_id)`
- `CREATE INDEX record_medications_record_id_idx ON public.record_medications USING btree (record_id)`

Triggers:

- `record_medications_set_updated_at`: `CREATE TRIGGER record_medications_set_updated_at BEFORE UPDATE ON record_medications FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_notes`

Clinical notes on the record (DB §D7).

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records | ⚑ definition needed (owner) |
| `author_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `authored_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `title` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `body` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `signed` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `signed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `ai_assisted` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `record_notes_signed_at_iff_signed`: `CHECK (signed = (signed_at IS NOT NULL))`
- FK `record_notes_author_id_fkey`: `FOREIGN KEY (author_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `record_notes_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_notes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX record_notes_author_id_signed_at_idx ON public.record_notes USING btree (author_id, signed_at)`
- `CREATE INDEX record_notes_author_unsigned_idx ON public.record_notes USING btree (author_id, authored_at) WHERE ((signed = false) AND (deleted_at IS NULL))`
- `CREATE UNIQUE INDEX record_notes_pkey ON public.record_notes USING btree (id)`
- `CREATE INDEX record_notes_record_id_authored_at_idx ON public.record_notes USING btree (record_id, authored_at DESC)`

Triggers:

- `record_notes_set_updated_at`: `CREATE TRIGGER record_notes_set_updated_at BEFORE UPDATE ON record_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_timeline_events`

The record's own timeline (DB §D9).  Same ADR-003 §4 treatment as `appointment_events`: FK plus a name snapshot, because this is a historical fact rather than current state.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 15 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records | ⚑ definition needed (owner) |
| `kind` | record_timeline_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `actor_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `actor_name` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `detail` | character varying(300) | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `record_timeline_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `record_timeline_events_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_timeline_events_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX record_timeline_events_pkey ON public.record_timeline_events USING btree (id)`
- `CREATE INDEX record_timeline_events_record_id_occurred_at_idx ON public.record_timeline_events USING btree (record_id, occurred_at DESC)`

### `record_treatment_plan_items`

The ordered treatment plan (DB §D4).  `treatmentPlan` is `readonly string[]` in the frontend, and order is meaningful — a plan is a sequence. `position` carries it explicitly rather than relying on insertion order, which no SQL guarantees.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 14 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `position` | smallint | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `text` | character varying(500) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `record_treatment_plan_items_position_non_negative`: `CHECK ("position" >= 0)`
- FK `record_treatment_plan_items_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_treatment_plan_items_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX record_treatment_plan_items_pkey ON public.record_treatment_plan_items USING btree (id)`
- `CREATE UNIQUE INDEX record_treatment_plan_items_record_id_position_key ON public.record_treatment_plan_items USING btree (record_id, "position") WHERE (deleted_at IS NULL)`

Triggers:

- `record_treatment_plan_items_set_updated_at`: `CREATE TRIGGER record_treatment_plan_items_set_updated_at BEFORE UPDATE ON record_treatment_plan_items FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `record_versions`

The before/after trail behind `GET /medical-records/{id}/versions` (API §6.8, RM M12.6).  Two consumers want the same thing from different directions: UX 1.5.3's version history on the record itself, and the logs diff viewer of API §14. Both render *what changed*, so that is what is stored — a diff, not a snapshot. A snapshot per update would copy the whole clinical document, children included, on every save; the diff is bounded by the size of the change.  **Insert-only.** There is no `updatedAt` and no `deletedAt`: a version row that can be edited is not a history, and one that can be deleted is worse than none, because it makes "nothing changed" and "the change was removed" indistinguishable.  `version` is per record and dense from 1, assigned inside the update's transaction. `@@unique([recordId, version])` is what makes two concurrent updates collide rather than silently share a number.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 15 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `record_id` | uuid | NOT NULL |  | FK → medical_records, part of a UNIQUE key | ⚑ definition needed (owner) |
| `version` | integer | NOT NULL |  | part of a UNIQUE key | ⚑ definition needed (owner) |
| `changed_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `changed_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `actor_name` | character varying(120) | null |  |  | The display name as it was (ADR-003 §4) — the FK may go null when an account is removed, and a rename must not rewrite history. |
| `changes` | jsonb | NOT NULL |  |  | `{ field: { before, after } }` plus a `children` key naming the collections that were replaced. Never the whole document. |
| `summary` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `reason` | character varying(300) | null |  |  | Why the edit was made, as the editor gave it (BR-DEC-004). Null on versions written before the column existed, and when none was given. |

Constraints:

- CHECK `record_versions_version_positive`: `CHECK (version > 0)`
- FK `record_versions_changed_by_fkey`: `FOREIGN KEY (changed_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `record_versions_record_id_fkey`: `FOREIGN KEY (record_id) REFERENCES medical_records(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `record_versions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX record_versions_pkey ON public.record_versions USING btree (id)`
- `CREATE INDEX record_versions_record_id_changed_at_idx ON public.record_versions USING btree (record_id, changed_at DESC)`
- `CREATE UNIQUE INDEX record_versions_record_id_version_key ON public.record_versions USING btree (record_id, version)`

### `report_exports`

A generated export artefact (ADR-010 group 15 — IN).  IN because API §12.5 is an async export producing a file and a notification, and RM M21.5 needs an addressable row to hand back.  `watermark_ref` is what makes a *content* export traceable: UX §3.6 watermarks disclosed content with a reference, and an export that leaves the building without one cannot be tied to the request that produced it.

Tenant class: **Indirect** · Sensitivity: **PHI** · RLS: on, 3 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `requested_by` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `category` | report_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `format` | export_format | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | character varying(20) | NOT NULL | `'queued'::character varying` |  | queued \| running \| ready \| failed — closed by CHECK. |
| `file_id` | uuid | null |  | FK → files | Null until the artefact exists. |
| `error` | text | null |  |  | ⚑ definition needed (owner) |
| `watermark_ref` | character varying(40) | null |  |  | ⚑ definition needed (owner) |
| `filters` | jsonb | NOT NULL | `'{}'::jsonb` |  | ⚑ definition needed (owner) |
| `requested_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `completed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | null |  |  | Exports of PHI do not live forever. |

Constraints:

- CHECK `report_exports_failed_has_error`: `CHECK (status::text <> 'failed'::text OR error IS NOT NULL)`
- CHECK `report_exports_ready_has_file`: `CHECK (status::text <> 'ready'::text OR file_id IS NOT NULL AND completed_at IS NOT NULL)`
- CHECK `report_exports_status_check`: `CHECK (status::text = ANY (ARRAY['queued'::character varying, 'running'::character varying, 'ready'::character varying, 'failed'::character varying]::text[]))`
- FK `report_exports_file_id_fkey`: `FOREIGN KEY (file_id) REFERENCES files(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `report_exports_requested_by_fkey`: `FOREIGN KEY (requested_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `report_exports_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX report_exports_pkey ON public.report_exports USING btree (id)`
- `CREATE INDEX report_exports_requested_by_requested_at_idx ON public.report_exports USING btree (requested_by, requested_at DESC)`
- `CREATE INDEX report_exports_status_idx ON public.report_exports USING btree (status)`

### `resources`

Consumable inventory with reorder alerts (DB §K5).  `status` is derivable from `quantity` vs `reorder_level`, and DB §K5 stores it anyway "for filter parity" — the admin list filters on the badge. It is trigger-maintained rather than written by callers (M5.10), which is the only way a stored derivation stays true.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `location` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `quantity` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `reorder_level` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | resource_status | NOT NULL | `'in-stock'::resource_status` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `department_id` | uuid | null |  | FK → departments | The owning department, from `database/medora.dbml`. Optional: DB §K5 has no such link, so every existing resource is unassigned. |
| `hospital_id` | uuid | null |  | FK → hospital_departments, FK → hospitals | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |

Constraints:

- CHECK `resources_hospital_department_scope_check`: `CHECK (hospital_department_id IS NULL OR hospital_id IS NOT NULL)`
- CHECK `resources_quantity_non_negative`: `CHECK (quantity >= 0)`
- CHECK `resources_reorder_level_non_negative`: `CHECK (reorder_level >= 0)`
- FK `resources_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `resources_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `resources_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `resources_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX resources_deleted_at_idx ON public.resources USING btree (deleted_at)`
- `CREATE INDEX resources_department_id_idx ON public.resources USING btree (department_id)`
- `CREATE INDEX resources_hospital_department_idx ON public.resources USING btree (hospital_id, hospital_department_id)`
- `CREATE UNIQUE INDEX resources_pkey ON public.resources USING btree (id)`

Triggers:

- `hospitalscope_resource_trg`: `CREATE TRIGGER hospitalscope_resource_trg BEFORE UPDATE OF hospital_id ON resources FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`
- `resources_refresh_status`: `CREATE TRIGGER resources_refresh_status BEFORE INSERT OR UPDATE OF quantity, reorder_level ON resources FOR EACH ROW EXECUTE FUNCTION refresh_resource_status()`
- `resources_set_updated_at`: `CREATE TRIGGER resources_set_updated_at BEFORE UPDATE ON resources FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `retention_evaluation_items`

The counts one evaluation produced, per source table and hospital.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | bigint | NOT NULL | `identity ALWAYS` | PK | ⚑ definition needed (owner) |
| `evaluation_id` | uuid | NOT NULL |  | FK → retention_evaluations | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  |  | ⚑ definition needed (owner) |
| `source_table` | character varying(63) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `total_count` | bigint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `held_count` | bigint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `candidate_count` | bigint | null |  |  | NULL while the policy is not approved (no period = no candidate set). |
| `oldest_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `retention_evaluation_items_counts_check`: `CHECK (total_count >= 0 AND held_count >= 0 AND held_count <= total_count AND (candidate_count IS NULL OR candidate_count >= 0 AND (candidate_count + held_count) <= total_count))`
- FK `retention_evaluation_items_evaluation_id_fkey`: `FOREIGN KEY (evaluation_id) REFERENCES retention_evaluations(id) ON DELETE RESTRICT`
- PK `retention_evaluation_items_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX retention_evaluation_items_eval_idx ON public.retention_evaluation_items USING btree (evaluation_id)`
- `CREATE UNIQUE INDEX retention_evaluation_items_pkey ON public.retention_evaluation_items USING btree (id)`

Triggers:

- `retention_evaluation_items_append_only_trg`: `CREATE TRIGGER retention_evaluation_items_append_only_trg BEFORE DELETE OR UPDATE ON retention_evaluation_items FOR EACH ROW EXECUTE FUNCTION retention_append_only()`
- `retention_evaluation_items_no_truncate_trg`: `CREATE TRIGGER retention_evaluation_items_no_truncate_trg BEFORE TRUNCATE ON retention_evaluation_items FOR EACH STATEMENT EXECUTE FUNCTION retention_append_only()`

### `retention_evaluations`

One dry-run of one category (ADR-058). Append-only; `mode` can only be 'dry_run'.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `category` | character varying(60) | NOT NULL |  | FK → retention_policies | ⚑ definition needed (owner) |
| `run_key` | character varying(100) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `mode` | character varying(10) | NOT NULL | `'dry_run'::character varying` |  | ⚑ definition needed (owner) |
| `scope` | character varying(10) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  |  | ⚑ definition needed (owner) |
| `actor_user_id` | uuid | null |  |  | ⚑ definition needed (owner) |
| `evaluated_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `as_of` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `policy_state` | character varying(10) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `policy_action` | character varying(20) | null |  |  | ⚑ definition needed (owner) |
| `policy_retention_days` | integer | null |  |  | ⚑ definition needed (owner) |
| `category_legal_hold` | boolean | NOT NULL |  |  | ⚑ definition needed (owner) |
| `cutoff` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `sources_evaluated` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |
| `sources_skipped` | integer | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `retention_evaluations_cutoff_check`: `CHECK (cutoff IS NULL OR policy_state::text = 'approved'::text)`
- CHECK `retention_evaluations_hospital_check`: `CHECK ((scope::text = 'hospital'::text) = (hospital_id IS NOT NULL))`
- CHECK `retention_evaluations_mode_check`: `CHECK (mode::text = 'dry_run'::text)`
- CHECK `retention_evaluations_scope_check`: `CHECK (scope::text = ANY (ARRAY['system'::character varying, 'hospital'::character varying]::text[]))`
- CHECK `retention_evaluations_state_check`: `CHECK (policy_state::text = ANY (ARRAY['unset'::character varying, 'retain'::character varying, 'approved'::character varying, 'external'::character varying]::text[]))`
- FK `retention_evaluations_category_fkey`: `FOREIGN KEY (category) REFERENCES retention_policies(category) ON DELETE RESTRICT`
- PK `retention_evaluations_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX retention_evaluations_category_idx ON public.retention_evaluations USING btree (category, evaluated_at DESC)`
- `CREATE UNIQUE INDEX retention_evaluations_pkey ON public.retention_evaluations USING btree (id)`
- `CREATE UNIQUE INDEX retention_evaluations_run_key ON public.retention_evaluations USING btree (category, run_key, COALESCE(hospital_id, '00000000-0000-0000-0000-000000000000'::uuid))`

Triggers:

- `retention_evaluations_append_only_trg`: `CREATE TRIGGER retention_evaluations_append_only_trg BEFORE DELETE OR UPDATE ON retention_evaluations FOR EACH ROW EXECUTE FUNCTION retention_append_only()`
- `retention_evaluations_no_truncate_trg`: `CREATE TRIGGER retention_evaluations_no_truncate_trg BEFORE TRUNCATE ON retention_evaluations FOR EACH STATEMENT EXECUTE FUNCTION retention_append_only()`

### `retention_policies`

A data category's retention policy (D-10). Nothing reads it yet.

Tenant class: **Global/reference** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `category` | character varying(60) | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `data_location` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `current_behaviour` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `action` | character varying(20) | null |  |  | retain \| archive \| anonymize \| delete — closed by CHECK; NULL = undecided. |
| `retention_days` | integer | null |  |  | NULL = requires owner approval. No period is chosen by the platform. |
| `legal_hold` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `approved_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `approved_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `notes` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `scope_kind` | character varying(10) | NOT NULL | `'tenant'::character varying` |  | tenant \| platform \| external — closed by CHECK (migration 20261206150000). |
| `app_action_allowed` | boolean | NOT NULL | `true` |  | false = held outside the application (backups): no application action exists. |

Constraints:

- CHECK `retention_policies_action_check`: `CHECK (action IS NULL OR (action::text = ANY (ARRAY['retain'::character varying, 'archive'::character varying, 'anonymize'::character varying, 'delete'::character varying]::text[])))`
- CHECK `retention_policies_destructive_requires_approval`: `CHECK (action IS NULL OR action::text = 'retain'::text OR retention_days IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL)`
- CHECK `retention_policies_external_no_action`: `CHECK (app_action_allowed OR action IS NULL OR action::text = 'retain'::text)`
- CHECK `retention_policies_legal_hold_check`: `CHECK (NOT legal_hold OR action IS NULL OR (action::text = ANY (ARRAY['retain'::character varying, 'archive'::character varying]::text[])))`
- CHECK `retention_policies_period_check`: `CHECK (retention_days IS NULL OR retention_days > 0)`
- CHECK `retention_policies_scope_kind_check`: `CHECK (scope_kind::text = ANY (ARRAY['tenant'::character varying, 'platform'::character varying, 'external'::character varying]::text[]))`
- PK `retention_policies_pkey`: `PRIMARY KEY (category)`

Indexes:

- `CREATE UNIQUE INDEX retention_policies_pkey ON public.retention_policies USING btree (category)`

### `retention_sources`

Where a category lives and how it is aged / tenant-scoped / subject-scoped (ADR-058). Read-only to the application: written by migrations.

Tenant class: **Global/reference** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `category` | character varying(60) | NOT NULL |  | FK → retention_policies, PK | ⚑ definition needed (owner) |
| `source_table` | character varying(63) | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `time_column` | character varying(63) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `hospital_column` | character varying(63) | null |  |  | ⚑ definition needed (owner) |
| `patient_column` | character varying(63) | null |  |  | ⚑ definition needed (owner) |
| `user_column` | character varying(63) | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `holds_enforced` | boolean | NOT NULL | `false` |  | true only where the deletion path honours legal holds (migration 20261206160000). |

Constraints:

- CHECK `retention_sources_names_check`: `CHECK (source_table::text ~ '^[a-z][a-z0-9_]*$'::text AND time_column::text ~ '^[a-z][a-z0-9_]*$'::text AND (hospital_column IS NULL OR hospital_column::text ~ '^[a-z][a-z0-9_]*$'::text) AND (patient_column IS NULL OR patient_column::text ~ '^[a-z][a-z0-9_]*$'::text) AND (user_column IS NULL OR user_column::text ~ '^[a-z][a-z0-9_]*$'::text))`
- FK `retention_sources_category_fkey`: `FOREIGN KEY (category) REFERENCES retention_policies(category) ON DELETE RESTRICT`
- PK `retention_sources_pkey`: `PRIMARY KEY (category, source_table)`

Indexes:

- `CREATE UNIQUE INDEX retention_sources_pkey ON public.retention_sources USING btree (category, source_table)`

### `retired_patient_notes`

`patients.medical_notes` as it was before each hospital had its own note. No context of the application reads it (docs/multi-hospital/LEGACY_RECORDS.md).

Tenant class: **Internal/system** · Sensitivity: **PHI** · RLS: on, 1 policy

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients, UNIQUE | ⚑ definition needed (owner) |
| `note` | text | NOT NULL |  |  | ⚑ definition needed (owner) |
| `hospital_medical_record_id` | uuid | null |  | FK → hospital_medical_records | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `retired_patient_notes_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `retired_patient_notes_record_fkey`: `FOREIGN KEY (hospital_medical_record_id) REFERENCES hospital_medical_records(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `retired_patient_notes_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX retired_patient_notes_patient_id_key ON public.retired_patient_notes USING btree (patient_id)`
- `CREATE UNIQUE INDEX retired_patient_notes_pkey ON public.retired_patient_notes USING btree (id)`

### `role_permissions`

The permission matrix (DB §A3) — "capabilities × roles as a switch grid".  CASCADE on both sides: a deleted custom role takes its grants with it, and the grant row has no meaning without either end. `granted_by` and `granted_at` are the attribution DB §7 requires of this group; matrix changes are additionally audit-logged from M28.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `role_id` | uuid | NOT NULL |  | FK → roles, PK | ⚑ definition needed (owner) |
| `permission_id` | uuid | NOT NULL |  | FK → permissions, PK | ⚑ definition needed (owner) |
| `granted_by` | uuid | null |  | FK → users | The FK itself was added by the M5.2 migration: `users` does not exist yet at DB §14.2 phase 2. |
| `granted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `role_permissions_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `role_permissions_permission_id_fkey`: `FOREIGN KEY (permission_id) REFERENCES permissions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `role_permissions_role_id_fkey`: `FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `role_permissions_pkey`: `PRIMARY KEY (role_id, permission_id)`

Indexes:

- `CREATE INDEX role_permissions_permission_id_idx ON public.role_permissions USING btree (permission_id)`
- `CREATE UNIQUE INDEX role_permissions_pkey ON public.role_permissions USING btree (role_id, permission_id)`

Triggers:

- `role_permissions_global_policy`: `CREATE TRIGGER role_permissions_global_policy BEFORE INSERT OR UPDATE ON role_permissions FOR EACH ROW EXECUTE FUNCTION role_permissions_within_global_policy()`
- `role_permissions_version_delete`: `CREATE TRIGGER role_permissions_version_delete AFTER DELETE ON role_permissions REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_role_permissions()`
- `role_permissions_version_insert`: `CREATE TRIGGER role_permissions_version_insert AFTER INSERT ON role_permissions REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_role_permissions()`
- `role_permissions_version_update`: `CREATE TRIGGER role_permissions_version_update AFTER UPDATE ON role_permissions REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_role_permissions()`

### `roles`

Coarse role — selects the route tree and shell (DB §A1).  `code` is a varchar, not an enum, and that is deliberate: UX §3.9 lets an administrator create a custom role from a base template, so the set is open. `is_system` is what protects the seeded five from deletion.

Tenant class: **Internal/system** · Sensitivity: **Reference** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `code` | character varying(30) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `label` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `base_role_id` | uuid | null |  | FK → roles | The template a custom role was derived from (UX §3.9). |
| `is_system` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | Custom roles are hospital-scoped (multi-hospital §2.8). System roles carry no hospital; the CHECK in migration 20261124100000 enforces it. |

Constraints:

- CHECK `roles_base_role_not_self`: `CHECK (base_role_id IS NULL OR base_role_id <> id)`
- CHECK `roles_system_has_no_hospital_check`: `CHECK (NOT is_system OR hospital_id IS NULL)`
- FK `roles_base_role_id_fkey`: `FOREIGN KEY (base_role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `roles_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `roles_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX roles_code_key ON public.roles USING btree (code)`
- `CREATE UNIQUE INDEX roles_pkey ON public.roles USING btree (id)`

Triggers:

- `roles_global_policy`: `CREATE TRIGGER roles_global_policy BEFORE INSERT OR UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION roles_within_global_policy()`
- `roles_set_updated_at`: `CREATE TRIGGER roles_set_updated_at BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `rooms`

A physical room (DB §K4).

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(80) | NOT NULL |  | part of a UNIQUE key (partial), UNIQUE (partial) | ⚑ definition needed (owner) |
| `kind` | room_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | room_status | NOT NULL | `'available'::room_status` |  | ⚑ definition needed (owner) |
| `capacity` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `note` | character varying(300) | null |  |  | ⚑ definition needed (owner) |
| `department_id` | uuid | NOT NULL |  | FK → departments | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_departments, FK → hospitals, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `hospital_department_id` | uuid | null |  | FK → hospital_departments | ⚑ definition needed (owner) |

Constraints:

- CHECK `rooms_capacity_positive`: `CHECK (capacity > 0)`
- CHECK `rooms_hospital_department_scope_check`: `CHECK (hospital_department_id IS NULL OR hospital_id IS NOT NULL)`
- FK `rooms_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `rooms_hospital_department_fkey`: `FOREIGN KEY (hospital_department_id, hospital_id) REFERENCES hospital_departments(id, hospital_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `rooms_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `rooms_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX rooms_deleted_at_idx ON public.rooms USING btree (deleted_at)`
- `CREATE INDEX rooms_department_id_idx ON public.rooms USING btree (department_id)`
- `CREATE INDEX rooms_hospital_department_idx ON public.rooms USING btree (hospital_id, hospital_department_id)`
- `CREATE UNIQUE INDEX rooms_hospital_name_key ON public.rooms USING btree (hospital_id, name) WHERE (hospital_id IS NOT NULL)`
- `CREATE UNIQUE INDEX rooms_legacy_name_key ON public.rooms USING btree (name) WHERE (hospital_id IS NULL)`
- `CREATE UNIQUE INDEX rooms_pkey ON public.rooms USING btree (id)`

Triggers:

- `hospitalscope_room_trg`: `CREATE TRIGGER hospitalscope_room_trg BEFORE UPDATE OF hospital_id ON rooms FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`
- `rooms_set_updated_at`: `CREATE TRIGGER rooms_set_updated_at BEFORE UPDATE ON rooms FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `satisfaction_surveys`

Post-visit satisfaction (DB §S7).  One survey per appointment — a unique FK, so a second submission is a conflict rather than a silently double-counted rating. This is the source of `doctors.rating_avg` (UX §3.2) and of the dashboard's satisfaction widget.

Tenant class: **Direct** · Sensitivity: **PHI** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `appointment_id` | uuid | NOT NULL |  | FK → appointments, UNIQUE | ⚑ definition needed (owner) |
| `patient_id` | uuid | NOT NULL |  | FK → patients | ⚑ definition needed (owner) |
| `doctor_id` | uuid | NOT NULL |  | FK → doctors | ⚑ definition needed (owner) |
| `rating` | smallint | NOT NULL |  |  | ⚑ definition needed (owner) |
| `comment` | text | null |  |  | ⚑ definition needed (owner) |
| `submitted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  |  | D-07 (migration 20261205122000): the rated appointment's hospital, derived by trigger on every write — never set by a writer. RLS reads it. |

Constraints:

- CHECK `satisfaction_surveys_rating_range`: `CHECK (rating >= 1 AND rating <= 5)`
- FK `satisfaction_surveys_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `satisfaction_surveys_doctor_id_fkey`: `FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `satisfaction_surveys_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `satisfaction_surveys_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX satisfaction_surveys_appointment_id_key ON public.satisfaction_surveys USING btree (appointment_id)`
- `CREATE INDEX satisfaction_surveys_doctor_id_submitted_at_idx ON public.satisfaction_surveys USING btree (doctor_id, submitted_at DESC)`
- `CREATE INDEX satisfaction_surveys_hospital_submitted_idx ON public.satisfaction_surveys USING btree (hospital_id, submitted_at DESC)`
- `CREATE INDEX satisfaction_surveys_patient_id_idx ON public.satisfaction_surveys USING btree (patient_id)`
- `CREATE UNIQUE INDEX satisfaction_surveys_pkey ON public.satisfaction_surveys USING btree (id)`

Triggers:

- `satisfaction_surveys_derive_hospital`: `CREATE TRIGGER satisfaction_surveys_derive_hospital BEFORE INSERT OR UPDATE ON satisfaction_surveys FOR EACH ROW EXECUTE FUNCTION satisfaction_surveys_derive_hospital()`

### `saved_reports`

A named filter snapshot (DB §I1).

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `owner_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category` | report_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `date_range` | date_range_key | NOT NULL | `'month'::date_range_key` |  | ⚑ definition needed (owner) |
| `favorite` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `filters` | jsonb | NOT NULL | `'{}'::jsonb` |  | The `ReportFilters` shape. `jsonb` because the filter set differs per category and is read whole. |
| `last_viewed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `saved_reports_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `saved_reports_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX saved_reports_owner_id_category_idx ON public.saved_reports USING btree (owner_id, category)`
- `CREATE UNIQUE INDEX saved_reports_pkey ON public.saved_reports USING btree (id)`

Triggers:

- `saved_reports_set_updated_at`: `CREATE TRIGGER saved_reports_set_updated_at BEFORE UPDATE ON saved_reports FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `scheduled_report_runs`

One execution of a scheduled report (DB §I3).

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `scheduled_report_id` | uuid | NOT NULL |  | FK → scheduled_reports | ⚑ definition needed (owner) |
| `ran_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | run_status | NOT NULL |  |  | ⚑ definition needed (owner) |
| `error` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `scheduled_report_runs_scheduled_report_id_fkey`: `FOREIGN KEY (scheduled_report_id) REFERENCES scheduled_reports(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `scheduled_report_runs_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX scheduled_report_runs_pkey ON public.scheduled_report_runs USING btree (id)`
- `CREATE INDEX scheduled_report_runs_scheduled_report_id_ran_at_idx ON public.scheduled_report_runs USING btree (scheduled_report_id, ran_at DESC)`

### `scheduled_reports`

A recurring emailed export (DB §I2).

Tenant class: **Internal/system** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `owner_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `category` | report_category | NOT NULL |  |  | ⚑ definition needed (owner) |
| `frequency` | schedule_frequency | NOT NULL |  |  | ⚑ definition needed (owner) |
| `format` | export_format | NOT NULL | `'pdf'::export_format` |  | ⚑ definition needed (owner) |
| `recipients` | text[] | NOT NULL |  |  | `text[]`, **not** `citext[]` as DB §I2 specifies — ADR-028.  Prisma 7.9.1 cannot read a citext array at all: `node-postgres` has no array parser registered for the citext OID, so it returns the unparsed literal `{a@b.com}` and the client's data mapper throws `TypeError: e.map is not a function`. A row inserted by raw SQL fails identically, so it is the read path — and `create()` fails too, because it reads the row back.  The case-insensitive comparison this column was typed for moves to a normalisation rule: recipients are stored lower-cased by the endpoint that writes them (M21.5). Every *scalar* `@db.Citext` in the schema is unaffected — the limitation is arrays only. |
| `status` | schedule_status | NOT NULL | `'active'::schedule_status` |  | ⚑ definition needed (owner) |
| `next_run_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `scheduled_reports_has_recipients`: `CHECK (COALESCE(array_length(recipients, 1), 0) > 0)`
- FK `scheduled_reports_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `scheduled_reports_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX scheduled_reports_owner_id_created_at_idx ON public.scheduled_reports USING btree (owner_id, created_at DESC)`
- `CREATE UNIQUE INDEX scheduled_reports_pkey ON public.scheduled_reports USING btree (id)`
- `CREATE INDEX scheduled_reports_status_next_run_at_idx ON public.scheduled_reports USING btree (status, next_run_at)`

Triggers:

- `scheduled_reports_set_updated_at`: `CREATE TRIGGER scheduled_reports_set_updated_at BEFORE UPDATE ON scheduled_reports FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `sessions`

An active session (DB §A7).  One row per refresh-token family. M6.3 rotates the token on every refresh and detects reuse; the stored value is a hash, so a database read cannot mint a session.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `refresh_token_hash` | text | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `remember_me` | boolean | NOT NULL | `false` |  | Chooses the TTL: 30 days vs 12 hours (API §1.2, ADR-007). |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `device` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `browser` | character varying(80) | null |  |  | ⚑ definition needed (owner) |
| `ip_address` | inet | null |  |  | `inet`, not text: it sorts and compares as an address, which the audit correlation in UX §3.7 needs. |
| `location` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `started_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `last_active_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `locked` | boolean | NOT NULL | `false` |  | The idle lock (`AuthStatus 'locked'`, the lock-screen route). A locked session is still a session — it is not revoked. |
| `revoked_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `previous_token_hash` | text | null |  | UNIQUE | The hash this row held before the most recent rotation (M6.3).  Null until the session is first refreshed. It exists because rotation alone cannot detect reuse: once `refresh_token_hash` is overwritten, a replayed old token matches no row and is indistinguishable from a random string. Keeping one generation back makes the canonical theft visible — an attacker refreshes with the stolen token, the real client then presents the one it still holds, and that presentation lands here rather than nowhere.  One generation and not a chain: the row *is* the family (see the model comment), so a chain would need a second table to hold what a single column already catches. ADR-026 records the trade — a token two or more rotations old goes undetected, which requires an attacker who kept an older token and never used it.  Unique for the same reason `refresh_token_hash` is: two sessions sharing a previous hash is not a state that should be reachable, and Postgres allows any number of NULLs under a unique index. |
| `rotated_at` | timestamp(3) with time zone | null |  |  | When the current `refresh_token_hash` was issued by a rotation (ADR-045). Null until the session is first refreshed, and cleared with `successor_token_ct` on revocation. It starts the 30-second grace window in which presenting `previous_token_hash`'s token re-delivers the successor instead of being treated as reuse. |
| `successor_token_ct` | bytea | null |  |  | The successor refresh token, envelope-encrypted (ADR-045).  The one bounded exception to "the database never holds the value that grants access" (`SecretService`): a rotation whose response is lost, or two tabs refreshing at once, must be able to receive the token the rotation already issued, or the retry is mistaken for theft. The plaintext binds the session id and the previous hash, so ciphertext moved to another row fails closed. Only honoured inside `REFRESH_GRACE_WINDOW_SECONDS` of `rotated_at`; overwritten by the next rotation and nulled on revocation. `bytea` for the reason `user_credentials.totp_secret_enc` is. |

Constraints:

- CHECK `sessions_expires_after_start`: `CHECK (expires_at > started_at)`
- FK `sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `sessions_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX sessions_expires_at_idx ON public.sessions USING btree (expires_at)`
- `CREATE UNIQUE INDEX sessions_pkey ON public.sessions USING btree (id)`
- `CREATE UNIQUE INDEX sessions_previous_token_hash_key ON public.sessions USING btree (previous_token_hash)`
- `CREATE UNIQUE INDEX sessions_refresh_token_hash_key ON public.sessions USING btree (refresh_token_hash)`
- `CREATE INDEX sessions_successor_rotated_at_idx ON public.sessions USING btree (rotated_at) WHERE (successor_token_ct IS NOT NULL)`
- `CREATE INDEX sessions_user_id_idx ON public.sessions USING btree (user_id)`
- `CREATE INDEX sessions_user_id_live_idx ON public.sessions USING btree (user_id) WHERE (revoked_at IS NULL)`

Triggers:

- `sessions_clear_revoked_successor`: `CREATE TRIGGER sessions_clear_revoked_successor BEFORE INSERT OR UPDATE ON sessions FOR EACH ROW WHEN (new.revoked_at IS NOT NULL AND (new.successor_token_ct IS NOT NULL OR new.rotated_at IS NOT NULL)) EXECUTE FUNCTION clear_revoked_session_successor()`

### `specialties`

Specialty taxonomy (ADR-010 group 4 — IN).  IN because API §3.4 filters doctors by specialty and API §5.10 requires reassignment to a **same-specialty** doctor — a rule free text cannot enforce. `parent_id` carries the subspecialties UX 2.11 asks the taxonomy select to show.

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(60) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `parent_id` | uuid | null |  | FK → specialties | ⚑ definition needed (owner) |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `specialties_parent_not_self`: `CHECK (parent_id IS NULL OR parent_id <> id)`
- FK `specialties_parent_id_fkey`: `FOREIGN KEY (parent_id) REFERENCES specialties(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `specialties_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX specialties_name_key ON public.specialties USING btree (name)`
- `CREATE UNIQUE INDEX specialties_pkey ON public.specialties USING btree (id)`

Triggers:

- `specialties_set_updated_at`: `CREATE TRIGGER specialties_set_updated_at BEFORE UPDATE ON specialties FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `staff_members`

The clinic staff roster (DB §K2).  `user_id` is nullable and SET NULL: DB §K2 notes staff "may or may not hold accounts". A nurse who never signs in is still on the rota, still assigned to a department, and still the person a specimen was collected by.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `role` | staff_role | NOT NULL |  |  | ⚑ definition needed (owner) |
| `title` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `department_id` | uuid | NOT NULL |  | FK → departments | ⚑ definition needed (owner) |
| `status` | presence_status | NOT NULL | `'off-duty'::presence_status` |  | ⚑ definition needed (owner) |
| `phone` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `email` | citext | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `working_hours` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `permissions` | text[] | NOT NULL | `ARRAY[]::text[]` |  | Display labels, not `permissions.code` values. DB §K2 types this `text[]` of labels; authorization runs off `user_permissions`, and conflating the two would put a second capability vocabulary next to the one `types/auth` says is the only one. |
| `avatar_url` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `staff_members_department_id_fkey`: `FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `staff_members_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `staff_members_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX staff_members_deleted_at_idx ON public.staff_members USING btree (deleted_at)`
- `CREATE INDEX staff_members_department_id_idx ON public.staff_members USING btree (department_id)`
- `CREATE UNIQUE INDEX staff_members_email_key ON public.staff_members USING btree (email)`
- `CREATE UNIQUE INDEX staff_members_pkey ON public.staff_members USING btree (id)`

Triggers:

- `staff_members_set_updated_at`: `CREATE TRIGGER staff_members_set_updated_at BEFORE UPDATE ON staff_members FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `staff_shift_assignments`

A shift kind and the days it covers (DB §K3).  `days` is a seven-element boolean array, index 0 = Monday, exactly as DB §K3 and §14.3 specify. Postgres cannot enforce the length in the column type — `boolean[7]` is accepted and then ignored — so a CHECK on `array_length` does it instead.

Tenant class: **Direct** · Sensitivity: **Operational** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `staff_id` | uuid | NOT NULL |  | FK → hospital_staff_affiliations, FK → staff_members, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `kind` | shift_kind | NOT NULL |  | part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `days` | boolean[] | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospital_staff_affiliations, part of a UNIQUE key (partial) | ⚑ definition needed (owner) |
| `hospital_staff_affiliation_id` | uuid | null |  | FK → hospital_staff_affiliations | ⚑ definition needed (owner) |

Constraints:

- CHECK `staff_shift_assignments_days_is_week`: `CHECK (array_length(days, 1) = 7)`
- CHECK `staff_shift_assignments_hospital_scope_check`: `CHECK ((hospital_id IS NULL) = (hospital_staff_affiliation_id IS NULL))`
- FK `staff_shift_assignments_affiliation_fkey`: `FOREIGN KEY (hospital_staff_affiliation_id, hospital_id, staff_id) REFERENCES hospital_staff_affiliations(id, hospital_id, staff_id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `staff_shift_assignments_staff_id_fkey`: `FOREIGN KEY (staff_id) REFERENCES staff_members(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `staff_shift_assignments_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX staff_shift_assignments_affiliation_idx ON public.staff_shift_assignments USING btree (hospital_staff_affiliation_id)`
- `CREATE INDEX staff_shift_assignments_deleted_at_idx ON public.staff_shift_assignments USING btree (deleted_at)`
- `CREATE UNIQUE INDEX staff_shift_assignments_hospital_unique ON public.staff_shift_assignments USING btree (staff_id, hospital_id, kind) WHERE (hospital_staff_affiliation_id IS NOT NULL)`
- `CREATE UNIQUE INDEX staff_shift_assignments_legacy_unique ON public.staff_shift_assignments USING btree (staff_id, kind) WHERE (hospital_staff_affiliation_id IS NULL)`
- `CREATE UNIQUE INDEX staff_shift_assignments_pkey ON public.staff_shift_assignments USING btree (id)`

Triggers:

- `hospitalscope_shift_trg`: `CREATE TRIGGER hospitalscope_shift_trg BEFORE UPDATE OF hospital_id, hospital_staff_affiliation_id ON staff_shift_assignments FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id', 'hospital_staff_affiliation_id')`
- `staff_shift_assignments_set_updated_at`: `CREATE TRIGGER staff_shift_assignments_set_updated_at BEFORE UPDATE ON staff_shift_assignments FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `trusted_devices`

A device the user has marked trusted (DB §A8).  `removed_at` rather than a delete: "Remove trusted device" is a security event, and the record of when a device stopped being trusted is worth more than the row it saves.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `name` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `platform` | device_platform | NOT NULL |  |  | ⚑ definition needed (owner) |
| `added_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `last_seen_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `is_current` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `removed_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `push_token` | character varying(1024) | null |  |  | The device's push registration (RM M41.2, mobile contract P5.8): the token a push provider addresses this device by. Optional — a device can be trusted without accepting push. Never returned by the API (a token is enough to send this device a notification); the view says only `pushEnabled`. One device holds a given token: registering it again moves it, so a handset passed to another user stops receiving the first user's notifications. |

Constraints:

- FK `trusted_devices_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `trusted_devices_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX trusted_devices_pkey ON public.trusted_devices USING btree (id)`
- `CREATE INDEX trusted_devices_push_token_idx ON public.trusted_devices USING btree (push_token)`
- `CREATE INDEX trusted_devices_user_id_idx ON public.trusted_devices USING btree (user_id)`

### `user_activity_log`

The user-facing activity feed (DB §A12).  Deliberately not `audit_events`. That table is the platform ledger, immutable and admin-read-only; this one is the subset a user sees about their own account in Settings → Activity. Keeping them separate means the feed can be paged and filtered without touching the ledger.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `occurred_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `kind` | activity_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `summary` | character varying(200) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `detail` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `user_activity_log_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_activity_log_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX user_activity_log_pkey ON public.user_activity_log USING btree (id)`
- `CREATE INDEX user_activity_log_user_id_occurred_at_idx ON public.user_activity_log USING btree (user_id, occurred_at DESC)`

### `user_credentials`

Password and second-factor material (DB §A6).  Keyed on `user_id` — one row per account, and the PK *is* the FK, so a second credential row for one user is not representable.  `failed_attempts` and `locked_until` live here rather than on `users` for the same reason the hash does: the lockout counter is written on every failed sign-in attempt, and a hot write column on the row every read joins to is a contention problem as well as a disclosure one.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `password_hash` | text | NOT NULL |  |  | Argon2id (MG §11.1). Never plaintext, never returned. |
| `password_updated_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `failed_attempts` | integer | NOT NULL | `0` |  | Counted against `security.loginAttemptLimit` (seeded 5). Reset on a successful sign-in, not on a schedule. |
| `locked_until` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `totp_secret_enc` | bytea | null |  |  | Encrypted at rest, app-layer envelope encryption (DB §10). `bytea` and not text: this is ciphertext, and storing it as text invites someone to log it. |
| `recovery_codes_enc` | bytea | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `totp_last_step` | integer | null |  |  | The 30-second time step of the last authenticator code this account used (#413): a code is accepted only for a later one. NULL until a code is used with the current secret. `totp-claim.ts` is the one writer. |

Constraints:

- CHECK `user_credentials_failed_attempts_non_negative`: `CHECK (failed_attempts >= 0)`
- CHECK `user_credentials_totp_last_step_non_negative`: `CHECK (totp_last_step >= 0)`
- FK `user_credentials_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_credentials_pkey`: `PRIMARY KEY (user_id)`

Indexes:

- `CREATE UNIQUE INDEX user_credentials_pkey ON public.user_credentials USING btree (user_id)`

Triggers:

- `user_credentials_set_updated_at`: `CREATE TRIGGER user_credentials_set_updated_at BEFORE UPDATE ON user_credentials FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `user_integrations`

A connected calendar or meeting provider (DB §J3).

Tenant class: **Global/reference** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `integration` | integration_id | NOT NULL |  | PK | ⚑ definition needed (owner) |
| `connected` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `connected_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `account_label` | character varying(120) | null |  |  | ⚑ definition needed (owner) |
| `oauth_tokens_enc` | bytea | null |  |  | Encrypted at rest, write-only in the UI (DB §10). |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- FK `user_integrations_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_integrations_pkey`: `PRIMARY KEY (user_id, integration)`

Indexes:

- `CREATE UNIQUE INDEX user_integrations_pkey ON public.user_integrations USING btree (user_id, integration)`

Triggers:

- `user_integrations_set_updated_at`: `CREATE TRIGGER user_integrations_set_updated_at BEFORE UPDATE ON user_integrations FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `user_interface_preferences`

Appearance and accessibility preferences (DB §J2).

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `theme` | character varying(10) | NOT NULL | `'system'::character varying` |  | ⚑ definition needed (owner) |
| `locale` | character varying(10) | NOT NULL | `'en'::character varying` |  | ⚑ definition needed (owner) |
| `sidebar_collapsed` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `density` | character varying(12) | NOT NULL | `'comfortable'::character varying` |  | ⚑ definition needed (owner) |
| `text_scale` | smallint | NOT NULL | `100` |  | ⚑ definition needed (owner) |
| `reduce_motion` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `high_contrast` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `focus_rings` | character varying(8) | NOT NULL | `'default'::character varying` |  | ⚑ definition needed (owner) |
| `keyboard_nav` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `user_interface_preferences_density_check`: `CHECK (density::text = ANY (ARRAY['comfortable'::character varying, 'compact'::character varying]::text[]))`
- CHECK `user_interface_preferences_focus_rings_check`: `CHECK (focus_rings::text = ANY (ARRAY['default'::character varying, 'high'::character varying]::text[]))`
- CHECK `user_interface_preferences_text_scale_range`: `CHECK (text_scale >= 90 AND text_scale <= 130)`
- CHECK `user_interface_preferences_theme_check`: `CHECK (theme::text = ANY (ARRAY['light'::character varying, 'dark'::character varying, 'system'::character varying]::text[]))`
- FK `user_interface_preferences_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_interface_preferences_pkey`: `PRIMARY KEY (user_id)`

Indexes:

- `CREATE UNIQUE INDEX user_interface_preferences_pkey ON public.user_interface_preferences USING btree (user_id)`

Triggers:

- `user_interface_preferences_set_updated_at`: `CREATE TRIGGER user_interface_preferences_set_updated_at BEFORE UPDATE ON user_interface_preferences FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `user_permissions`

Per-user capability overrides (DB §A5).  The role bundle is the baseline; this table is the exception list. `allowed` is a boolean rather than a presence flag because an override must be able to *remove* a capability the role grants, not only add one — a doctor who may not prescribe is a row with `allowed = false`, and there is no other way to express it.

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `permission_id` | uuid | NOT NULL |  | FK → permissions, PK | ⚑ definition needed (owner) |
| `allowed` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `granted_by` | uuid | null |  | FK → users | ⚑ definition needed (owner) |
| `granted_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- FK `user_permissions_granted_by_fkey`: `FOREIGN KEY (granted_by) REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `user_permissions_permission_id_fkey`: `FOREIGN KEY (permission_id) REFERENCES permissions(id) ON UPDATE CASCADE ON DELETE CASCADE`
- FK `user_permissions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_permissions_pkey`: `PRIMARY KEY (user_id, permission_id)`

Indexes:

- `CREATE INDEX user_permissions_permission_id_idx ON public.user_permissions USING btree (permission_id)`
- `CREATE UNIQUE INDEX user_permissions_pkey ON public.user_permissions USING btree (user_id, permission_id)`

Triggers:

- `user_permissions_version_delete`: `CREATE TRIGGER user_permissions_version_delete AFTER DELETE ON user_permissions REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_user_permissions()`
- `user_permissions_version_insert`: `CREATE TRIGGER user_permissions_version_insert AFTER INSERT ON user_permissions REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_user_permissions()`
- `user_permissions_version_update`: `CREATE TRIGGER user_permissions_version_update AFTER UPDATE ON user_permissions REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION bump_authz_version_user_permissions()`

### `user_settings`

The per-user settings document (DB §J1).

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `user_id` | uuid | NOT NULL |  | FK → users, PK | ⚑ definition needed (owner) |
| `privacy_data_sharing` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `privacy_analytics` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `privacy_cookies` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `privacy_ai_data_usage` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `landing_page` | landing_page | NOT NULL | `'overview'::landing_page` |  | ⚑ definition needed (owner) |
| `default_patient_tab` | patient_tab | NOT NULL | `'summary'::patient_tab` |  | ⚑ definition needed (owner) |
| `default_records_tab` | records_tab | NOT NULL | `'all'::records_tab` |  | ⚑ definition needed (owner) |
| `auto_save_drafts` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `date_format` | character varying(10) | NOT NULL | `'MM/DD/YYYY'::character varying` |  | ⚑ definition needed (owner) |
| `time_format` | character varying(3) | NOT NULL | `'12h'::character varying` |  | ⚑ definition needed (owner) |
| `timezone` | character varying(60) | NOT NULL | `'UTC'::character varying` |  | IANA. A varchar per DB §J1, validated by CHECK against the closed format sets but not against the tz database, which moves. |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `user_settings_date_format_check`: `CHECK (date_format::text = ANY (ARRAY['MM/DD/YYYY'::character varying, 'DD/MM/YYYY'::character varying, 'YYYY-MM-DD'::character varying]::text[]))`
- CHECK `user_settings_time_format_check`: `CHECK (time_format::text = ANY (ARRAY['12h'::character varying, '24h'::character varying]::text[]))`
- FK `user_settings_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `user_settings_pkey`: `PRIMARY KEY (user_id)`

Indexes:

- `CREATE UNIQUE INDEX user_settings_pkey ON public.user_settings USING btree (user_id)`

Triggers:

- `user_settings_set_updated_at`: `CREATE TRIGGER user_settings_set_updated_at BEFORE UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `users`

A platform account (DB §A4).  One row per sign-in identity. Clinical and professional detail lives on `doctors`; administrators get `admin_profiles`; a patient's clinical record is `patients`, linked through `patients.user_id` (ADR-030).  **A patient account is a `User` like any other**, which is the point of ADR-030 §5: it goes through the same M6 lifecycle — Argon2id, lockout, anti-enumeration timing, `login_events`, sessions, refresh rotation — because none of that inspects the role. It differs in one respect only: the `patient` role has no column in the permission matrix, so it resolves to **zero capabilities**, and every `@Can(...)` route in the platform therefore denies it without a line of code (ADR-030 §6).  The link is optional in both directions. A patient account with no `patients` row is the normal state immediately after registration — account creation and clinical-record claiming are separate problems (ADR-030 §4, RA-030.1).

Tenant class: **Global/reference** · Sensitivity: **PII** · RLS: on, 5 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `public_id` | character varying(40) | NOT NULL |  | UNIQUE | The client-facing id (`usr_…`). Distinct from the surrogate key so the value the frontend already shows survives a database rebuild. |
| `first_name` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `last_name` | character varying(60) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `display_name` | character varying(120) | NOT NULL |  |  | `SessionUser.name` — stored rather than derived, because "Dr. Amelia Chen" is not `firstName + ' ' + lastName`. |
| `email` | citext | NOT NULL |  | UNIQUE | citext: unique on the case-insensitive value, so `Doctor@…` and `doctor@…` cannot be two accounts, and the index is still usable. |
| `username` | character varying(30) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `phone` | character varying(30) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `role_id` | uuid | NOT NULL |  | FK → roles | ⚑ definition needed (owner) |
| `email_verified_at` | timestamp(3) with time zone | null |  |  | Null means unverified. M6.2 blocks login on it (`email_unverified`). |
| `two_factor_enabled` | boolean | NOT NULL | `false` |  | ⚑ definition needed (owner) |
| `status` | user_status | NOT NULL | `'active'::user_status` |  | ⚑ definition needed (owner) |
| `license_number` | character varying(40) | null |  |  | ⚑ definition needed (owner) |
| `terms_accepted_at` | timestamp(3) with time zone | NOT NULL |  |  | Consent timestamps, both required at signup (API §1.1). NOT NULL: an account with no recorded consent is a compliance gap, and a nullable column would let one exist. |
| `privacy_accepted_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `last_active_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `avatar_url` | text | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `authz_version` | integer | NOT NULL | `0` |  | Authorization freshness (ADR-046 rev.). Bumped in the same transaction as any change to this account's role, status, permission overrides, hospital membership or doctor lifecycle state. Part of the permission cache key, so a cached effective set can never outlive the change. |

Constraints:

- CHECK `users_public_id_prefix`: `CHECK (public_id::text ~~ 'usr\_%'::text)`
- CHECK `users_username_shape`: `CHECK (username IS NULL OR username::text ~ '^[A-Za-z0-9._-]{3,30}$'::text)`
- FK `users_role_id_fkey`: `FOREIGN KEY (role_id) REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- PK `users_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX users_deleted_at_idx ON public.users USING btree (deleted_at)`
- `CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email)`
- `CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)`
- `CREATE UNIQUE INDEX users_public_id_key ON public.users USING btree (public_id)`
- `CREATE INDEX users_role_id_idx ON public.users USING btree (role_id)`
- `CREATE INDEX users_status_idx ON public.users USING btree (status)`
- `CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username)`

Triggers:

- `a0_require_verified_tenant_context`: `CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR DELETE OR UPDATE ON users FOR EACH ROW EXECUTE FUNCTION require_verified_tenant_context()`
- `platform_admin_user_change_guard`: `CREATE CONSTRAINT TRIGGER platform_admin_user_change_guard AFTER UPDATE OF role_id, status, deleted_at ON users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (old.role_id IS DISTINCT FROM new.role_id OR old.status IS DISTINCT FROM new.status OR old.deleted_at IS DISTINCT FROM new.deleted_at) EXECUTE FUNCTION assert_platform_admin_survives()`
- `users_authz_version_guard`: `CREATE TRIGGER users_authz_version_guard BEFORE UPDATE OF role_id, authz_version ON users FOR EACH ROW EXECUTE FUNCTION users_authz_version_guard()`
- `users_privileged_columns_guard`: `CREATE TRIGGER users_privileged_columns_guard BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION users_privileged_columns_guard()`
- `users_role_change_revokes_sessions`: `CREATE TRIGGER users_role_change_revokes_sessions AFTER UPDATE OF role_id ON users FOR EACH ROW WHEN (old.role_id IS DISTINCT FROM new.role_id) EXECUTE FUNCTION users_role_change_revokes_sessions()`
- `users_set_updated_at`: `CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `verification_tokens`

Single-use tokens for email verification and password reset (DB §A10).  Only the hash is stored. The raw token exists in the emailed link and nowhere else, so a database disclosure cannot be replayed into an account takeover. `used_at` enforces single use; a resend inserts a new row rather than mutating this one, which keeps the history of how many were issued.

Tenant class: **Internal/system** · Sensitivity: **Secret** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `user_id` | uuid | NOT NULL |  | FK → users | ⚑ definition needed (owner) |
| `kind` | token_kind | NOT NULL |  |  | ⚑ definition needed (owner) |
| `token_hash` | text | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `expires_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `used_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `verification_tokens_expires_after_creation`: `CHECK (expires_at > created_at)`
- FK `verification_tokens_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE`
- PK `verification_tokens_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX verification_tokens_expires_at_idx ON public.verification_tokens USING btree (expires_at)`
- `CREATE UNIQUE INDEX verification_tokens_pkey ON public.verification_tokens USING btree (id)`
- `CREATE UNIQUE INDEX verification_tokens_token_hash_key ON public.verification_tokens USING btree (token_hash)`
- `CREATE INDEX verification_tokens_user_id_kind_idx ON public.verification_tokens USING btree (user_id, kind)`

### `visit_types`

Appointment visit types (DB §5) — `VISIT_TYPES` ∪ `RECORD_VISIT_TYPES`.  Eight rows. `appointments.visit_type_id` references this with RESTRICT (DB §9); `medical_records.visit_type` is a varchar by its own specification (DB §D1) and is left as the dictionary defines it.  `code`, `description`, `default_duration_min` and the 120-character `name` come from the Database branch's design (`database/medora.dbml`). `code` is nullable until every row has one: that design names codes for three of the eight types only (DATABASE_BRANCH_RECONCILIATION §7).

Tenant class: **Global/reference** · Sensitivity: **Reference** · RLS: on, 2 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `name` | character varying(120) | NOT NULL |  | UNIQUE | ⚑ definition needed (owner) |
| `position` | smallint | NOT NULL |  |  | Display order in the select; the frontend arrays are ordered lists. |
| `active` | boolean | NOT NULL | `true` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `code` | character varying(30) | null |  | UNIQUE | ⚑ definition needed (owner) |
| `default_duration_min` | smallint | null |  |  | ⚑ definition needed (owner) |
| `description` | text | null |  |  | ⚑ definition needed (owner) |

Constraints:

- CHECK `visit_types_default_duration_positive`: `CHECK (default_duration_min IS NULL OR default_duration_min > 0)`
- PK `visit_types_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE UNIQUE INDEX visit_types_code_key ON public.visit_types USING btree (code)`
- `CREATE UNIQUE INDEX visit_types_name_key ON public.visit_types USING btree (name)`
- `CREATE UNIQUE INDEX visit_types_pkey ON public.visit_types USING btree (id)`

Triggers:

- `visit_types_set_updated_at`: `CREATE TRIGGER visit_types_set_updated_at BEFORE UPDATE ON visit_types FOR EACH ROW EXECUTE FUNCTION set_updated_at()`

### `waiting_room_entries`

Checked-in patients by area (DB §K9).

Tenant class: **Direct** · Sensitivity: **PII/PHI** · RLS: on, 6 policies

| Column | Type | Null | Default | Keys | Meaning |
|---|---|---|---|---|---|
| `id` | uuid | NOT NULL | `gen_random_uuid()` | PK | ⚑ definition needed (owner) |
| `patient_id` | uuid | null |  | FK → patients | ⚑ definition needed (owner) |
| `appointment_id` | uuid | null |  | FK → appointments | ⚑ definition needed (owner) |
| `patient_name` | character varying(120) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `appointment_time` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `checked_in_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `area` | character varying(80) | NOT NULL |  |  | ⚑ definition needed (owner) |
| `status` | waiting_status | NOT NULL | `'waiting'::waiting_status` |  | ⚑ definition needed (owner) |
| `created_at` | timestamp(3) with time zone | NOT NULL | `CURRENT_TIMESTAMP` |  | ⚑ definition needed (owner) |
| `updated_at` | timestamp(3) with time zone | NOT NULL |  |  | ⚑ definition needed (owner) |
| `deleted_at` | timestamp(3) with time zone | null |  |  | ⚑ definition needed (owner) |
| `created_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `updated_by` | uuid | null |  |  | ⚑ definition needed (owner) |
| `hospital_id` | uuid | null |  | FK → hospitals | Owning hospital (#21; migration 20261123130000). Nullable: legacy rows keep NULL until an approved mapping (#17). Immutable once assigned; a hospital-owned entry's appointment must belong to the same hospital. |

Constraints:

- FK `waiting_room_entries_appointment_id_fkey`: `FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE SET NULL`
- FK `waiting_room_entries_hospital_id_fkey`: `FOREIGN KEY (hospital_id) REFERENCES hospitals(id) ON UPDATE CASCADE ON DELETE RESTRICT`
- FK `waiting_room_entries_patient_id_fkey`: `FOREIGN KEY (patient_id) REFERENCES patients(id) ON UPDATE CASCADE ON DELETE SET NULL`
- PK `waiting_room_entries_pkey`: `PRIMARY KEY (id)`

Indexes:

- `CREATE INDEX waiting_room_entries_deleted_at_idx ON public.waiting_room_entries USING btree (deleted_at)`
- `CREATE INDEX waiting_room_entries_hospital_status_idx ON public.waiting_room_entries USING btree (hospital_id, status, checked_in_at)`
- `CREATE UNIQUE INDEX waiting_room_entries_pkey ON public.waiting_room_entries USING btree (id)`
- `CREATE INDEX waiting_room_entries_status_checked_in_at_idx ON public.waiting_room_entries USING btree (status, checked_in_at)`

Triggers:

- `hospitalscope_waiting_room_entries_trg`: `CREATE TRIGGER hospitalscope_waiting_room_entries_trg BEFORE UPDATE OF hospital_id ON waiting_room_entries FOR EACH ROW EXECUTE FUNCTION prevent_tenant_scope_reassignment('hospital_id')`
- `waiting_room_entries_hospital_link_trg`: `CREATE TRIGGER waiting_room_entries_hospital_link_trg BEFORE INSERT OR UPDATE OF hospital_id, appointment_id ON waiting_room_entries FOR EACH ROW EXECUTE FUNCTION validate_waiting_room_entry_hospital()`
- `waiting_room_entries_mirror_check_in`: `CREATE TRIGGER waiting_room_entries_mirror_check_in AFTER INSERT OR DELETE OR UPDATE OF appointment_id, checked_in_at, deleted_at ON waiting_room_entries FOR EACH ROW EXECUTE FUNCTION mirror_appointment_check_in()`
- `waiting_room_entries_set_updated_at`: `CREATE TRIGGER waiting_room_entries_set_updated_at BEFORE UPDATE ON waiting_room_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at()`
