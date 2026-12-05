-- D-10 (owner-approved scope: NON-DESTRUCTIVE only) — a retention configuration
-- that records, per data category, what happens today and what the owner has
-- (not yet) decided. This migration deletes, anonymises and archives nothing,
-- and no job reads this table yet. See
-- docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md.
--
-- Rules the table enforces so it cannot be used to sneak in destruction:
--   * `action` NULL = undecided. Today every category is undecided.
--   * `retention_days` NULL = "requires owner approval". No period is chosen here.
--   * any action other than 'retain' (archive / anonymize / delete) is accepted
--     only with a period AND an approver AND an approval time — so a
--     destructive policy cannot exist without a recorded approval;
--   * a category under legal hold cannot carry delete/anonymize at all.
--   * RLS: everyone may READ (jobs and the settings panel need to), nobody but
--     the owner/migrations may write — the runtime role has no write policy, so
--     a compromised app process cannot shorten a retention period.
BEGIN;

CREATE TABLE IF NOT EXISTS public.retention_policies (
  category          varchar(60)  NOT NULL,
  data_location     text         NOT NULL,
  current_behaviour text         NOT NULL,
  action            varchar(20),
  retention_days    integer,
  legal_hold        boolean      NOT NULL DEFAULT false,
  approved_by       uuid,
  approved_at       timestamptz(3),
  notes             text,
  created_at        timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT retention_policies_pkey PRIMARY KEY (category),
  CONSTRAINT retention_policies_action_check
    CHECK (action IS NULL OR action IN ('retain', 'archive', 'anonymize', 'delete')),
  CONSTRAINT retention_policies_period_check
    CHECK (retention_days IS NULL OR retention_days > 0),
  CONSTRAINT retention_policies_destructive_requires_approval
    CHECK (action IS NULL OR action = 'retain'
           OR (retention_days IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT retention_policies_legal_hold_check
    CHECK (NOT legal_hold OR action IS NULL OR action IN ('retain', 'archive'))
);

ALTER TABLE public.retention_policies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retention_policies_read ON public.retention_policies;
CREATE POLICY retention_policies_read ON public.retention_policies FOR SELECT USING (true);
REVOKE ALL ON TABLE public.retention_policies FROM PUBLIC;

-- The inventory (current behaviour verified against the code on 2026-11-28).
-- Every row: action NULL, retention_days NULL — the owner decides.
INSERT INTO public.retention_policies (category, data_location, current_behaviour) VALUES
  ('clinical_records', 'medical_records + record_* children, patient_allergies, patient_medications, patient_medical_history, patient_vital_signs, patient_notes, patient_documents, patient_studies, patient_clinical_alerts, hospital_medical_records, hospital_medical_record_conditions, patient_chronic_conditions',
   'Kept indefinitely; soft delete only (deleted_at). platform_settings retention.patientRecordYears exists but nothing enforces it; autoPurge defaults off.'),
  ('lab_orders', 'lab_orders + lab_results, lab_specimens, lab_attachments, lab_timeline_events',
   'Kept indefinitely; soft delete only.'),
  ('prescriptions', 'prescriptions + prescription_* children',
   'Kept indefinitely; pharmacy.prescription-expiry-sweep changes status to expired (no deletion).'),
  ('appointments', 'appointments, appointment_events, appointment_reschedule_proposals/requests, queue_entries, waiting_room_entries, satisfaction_surveys',
   'Kept indefinitely; soft delete only.'),
  ('legacy_clinical_provenance', 'legacy_clinical_entries',
   'Append-only by trigger; kept indefinitely (D-12).'),
  ('ai_conversations', 'ai_conversations, ai_messages',
   'Kept indefinitely; ai.usage-log-retention job is registered BLOCKED (nothing to purge without ADR-007 autoPurge). Patient-mode personal conversations are deleted when the patient account is unlinked (R-04).'),
  ('messages', 'conversations, messages, conversation_participants, conversation_shared_links, message_flags, communication_access_requests',
   'Kept indefinitely; platform_settings retention.messageDays exists but nothing enforces it.'),
  ('notifications', 'notifications, notification_deliveries',
   'Kept indefinitely.'),
  ('domain_events', 'domain_events (outbox)',
   'Kept indefinitely after delivery; payloads carry identifiers and some clinical labels (see proposal).'),
  ('audit_logs', 'audit_events (monthly partitions)',
   'audit.retention-sweep / npm run audit:retention drops whole partitions older than retention.auditLogDays (default 365), only via the audit maintenance role.'),
  ('idempotency_records', 'idempotency_records',
   'An expired record is deleted only when its key is claimed again (idempotency store); otherwise kept. Stores response bodies of replayable requests.'),
  ('sessions', 'sessions, trusted_devices',
   'Kept; revoked/expired rows are not deleted. auth.refresh-successor-sweep only clears the rotated successor token after 30 s.'),
  ('login_events', 'login_events, account security events',
   'Kept indefinitely.'),
  ('otp_codes', 'otp_codes, verification_tokens, admin_invitations, patient_account_link_codes',
   'Expire by expires_at (rows kept); unused patient account link codes are deleted when superseded or at unlink.'),
  ('files', 'files + object storage',
   'files.orphan-sweep removes stored OBJECTS whose row was soft-deleted; rows kept.'),
  ('reports', 'saved_reports, scheduled_reports, report_exports',
   'Kept until the owner deletes them (owner-initiated hard delete).')
ON CONFLICT (category) DO NOTHING;

COMMIT;
