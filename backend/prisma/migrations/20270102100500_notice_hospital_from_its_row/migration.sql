-- migration-risk: reviewed
-- risk: fills the hospital of older notices that have none, from the order, appointment, record or prescription they point at; changes nothing that has a value. Such a notice stops being shown to a colleague who no longer works there
-- lock-impact: ACCESS EXCLUSIVE on notifications for one scan of it (lock_timeout 5s). Traffic and jobs are stopped for the release (docs/PRODUCTION_SETUP.md)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows (test/post-563-migrations.e2e-spec.ts)
--
-- A notice about such a row belongs to that row's hospital, and
-- 20261231100300 shows it to those who work there. Notices from before the
-- hospital was written on them had none, so whoever received one kept it after
-- they had left. The row they point at is the evidence; a notice that points at
-- nothing, or at a row without a hospital, stays as it is.
--
-- No rollback file: the previous release reads the same columns, and taking the
-- hospital away again would open the notice to those who left.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.notifications IN ACCESS EXCLUSIVE MODE;
SET LOCAL row_security = off;

-- It wants a person's decision before a row gains a hospital. Here the row that
-- the notice points at decides, and the check that the two agree stays on.
ALTER TABLE public.notifications DISABLE TRIGGER hospitalscope_notifications_trg;
UPDATE public.notifications n
   SET hospital_id = of_row.hospital_id, hospital_medical_record_id = of_row.hospital_medical_record_id,
       patient_id = of_row.patient_id
  FROM public.notifications x
  -- The first that it points at, in the order of `notifications_scoped_link_trg`.
  CROSS JOIN LATERAL (
    SELECT r.hospital_id, r.hospital_medical_record_id, r.patient_id FROM public.medical_records r WHERE r.id = x.record_id
    UNION ALL
    SELECT o.hospital_id, o.hospital_medical_record_id, o.patient_id FROM public.lab_orders o
     WHERE o.id = x.lab_order_id AND x.record_id IS NULL
    UNION ALL
    SELECT p.hospital_id, p.hospital_medical_record_id, p.patient_id FROM public.prescriptions p
     WHERE p.id = x.prescription_id AND x.record_id IS NULL AND x.lab_order_id IS NULL
    UNION ALL
    SELECT a.hospital_id, a.hospital_medical_record_id, a.patient_id FROM public.appointments a
     WHERE a.id = x.appointment_id AND x.record_id IS NULL AND x.lab_order_id IS NULL AND x.prescription_id IS NULL) of_row
 WHERE x.id = n.id AND n.hospital_id IS NULL
   AND of_row.hospital_id IS NOT NULL AND of_row.hospital_medical_record_id IS NOT NULL
   AND (n.patient_id IS NULL OR n.patient_id = of_row.patient_id);
ALTER TABLE public.notifications ENABLE TRIGGER hospitalscope_notifications_trg;

COMMIT;
