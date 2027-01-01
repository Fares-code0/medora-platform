-- migration-risk: reviewed
-- risk: replaces two partial unique indexes by narrower ones, which every existing row already satisfies; changes no row, column, policy or grant. The previous release works with them
-- lock-impact: ACCESS EXCLUSIVE on patient_emergency_contacts while two small partial indexes are built (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with a removed primary contact, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- One primary emergency contact for a patient at a hospital (#574). A removed
-- contact keeps its row, and keeps saying that it was the primary one. It was
-- still counted, so the patient could not be given another. Only the contacts
-- that are in force count now.
--
-- Rollback: prisma/rollbacks/20261231110200_emergency_contact_primary_replaced.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patient_emergency_contacts IN ACCESS EXCLUSIVE MODE;

DROP INDEX public.patient_emergency_contacts_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_one_primary
  ON public.patient_emergency_contacts (hospital_medical_record_id)
  WHERE is_primary AND hospital_medical_record_id IS NOT NULL AND deleted_at IS NULL;

DROP INDEX public.patient_emergency_contacts_legacy_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_legacy_one_primary
  ON public.patient_emergency_contacts (patient_id)
  WHERE is_primary AND hospital_medical_record_id IS NULL AND deleted_at IS NULL;

COMMIT;
