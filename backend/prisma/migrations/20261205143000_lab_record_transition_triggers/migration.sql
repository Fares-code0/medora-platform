-- WS4-M4 — database backstops for the lab-order and medical-record state
-- machines, mirroring EXACTLY the transition tables in code:
--   src/modules/labs/services/lab-status.machine.ts
--     ORDERED → COLLECTED | CANCELLED
--     COLLECTED → PROCESSING | CANCELLED
--     PROCESSING → COMPLETED | CANCELLED
--     COMPLETED, CANCELLED: terminal
--   src/modules/medical-records/services/record-status.machine.ts
--     DRAFT → ACTIVE → COMPLETED → ARCHIVED (ARCHIVED terminal)
-- Same shape as enforce_appointment_transition / enforce_prescription_transition
-- (M5.10): a trigger is the backstop, the code machine is the primary rule.
--
-- Rejects no existing row: it fires only on a future UPDATE that changes
-- `status`; a no-op (same status) update passes. INSERT is not constrained
-- (rows may be created in any status, as today). No role is exempt inside the
-- application; an operator data repair can run as a superuser with
-- `SET LOCAL session_replication_role = replica`, which skips ordinary triggers
-- (a runtime role cannot do that). A test in test/db-clinical-integrity
-- compares these tables with the code machines so they cannot drift silently.
BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_lab_order_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'illegal lab order transition: % is terminal (attempted %)', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (
       (OLD.status = 'ordered'    AND NEW.status IN ('collected', 'cancelled'))
    OR (OLD.status = 'collected'  AND NEW.status IN ('processing', 'cancelled'))
    OR (OLD.status = 'processing' AND NEW.status IN ('completed', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'illegal lab order transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION public.enforce_medical_record_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD.status = 'draft'     AND NEW.status = 'active')
    OR (OLD.status = 'active'    AND NEW.status = 'completed')
    OR (OLD.status = 'completed' AND NEW.status = 'archived')
  ) THEN
    RAISE EXCEPTION 'illegal medical record transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.enforce_lab_order_transition() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enforce_medical_record_transition() FROM PUBLIC;

DROP TRIGGER IF EXISTS lab_orders_enforce_transition ON public.lab_orders;
CREATE TRIGGER lab_orders_enforce_transition
  BEFORE UPDATE OF status ON public.lab_orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_lab_order_transition();

DROP TRIGGER IF EXISTS medical_records_enforce_transition ON public.medical_records;
CREATE TRIGGER medical_records_enforce_transition
  BEFORE UPDATE OF status ON public.medical_records
  FOR EACH ROW EXECUTE FUNCTION public.enforce_medical_record_transition();

COMMIT;
