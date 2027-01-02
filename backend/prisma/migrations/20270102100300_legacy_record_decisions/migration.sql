-- migration-risk: reviewed
-- risk: adds one empty table, one view and three functions that only the owner can use; no existing row changes
-- lock-impact: SHARE ROW EXCLUSIVE on hospitals for the foreign key, without a scan (lock_timeout 5s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback and re-apply (test/post-563-migrations.e2e-spec.ts)
--
-- What becomes of the older rows that belong to no hospital on the evidence.
--
-- Chronic conditions, emergency contacts, conversations between colleagues and
-- medical notes from before each hospital had its own are kept, and shown to no
-- hospital, when the evidence does not say whose they are. A person decides.
--
-- `app_rls_private.legacy_records` has every such row once, with its state, so
-- that the numbers add up and none is forgotten. `assign_legacy_record` gives
-- one row to one hospital, and `leave_legacy_record` records that it was looked
-- at and belongs to none. `withdraw_legacy_conversation` takes back a
-- conversation that a person gave to the wrong hospital. All ask for a name, a
-- role and a reason, and write them to `legacy_record_decisions`, which is never changed afterwards. No role
-- of the application can use any of it. How: docs/multi-hospital/LEGACY_RECORDS.md.
--
-- Rollback: prisma/rollbacks/20270102100300_legacy_record_decisions.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.legacy_record_decisions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source varchar(30) NOT NULL,
  row_key varchar(80) NOT NULL,
  decision varchar(20) NOT NULL,
  hospital_id uuid,
  decided_by varchar(200) NOT NULL,
  decided_role varchar(120) NOT NULL,
  reason varchar(1000) NOT NULL,
  decided_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT legacy_record_decisions_pkey PRIMARY KEY (id),
  CONSTRAINT legacy_record_decisions_hospital_id_fkey FOREIGN KEY (hospital_id)
    REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT legacy_record_decisions_source_check
    CHECK (source IN ('chronic_condition', 'emergency_contact', 'conversation', 'medical_note')),
  CONSTRAINT legacy_record_decisions_decision_check
    CHECK ((decision IN ('assigned', 'withdrawn') AND hospital_id IS NOT NULL) OR (decision = 'left' AND hospital_id IS NULL)),
  CONSTRAINT legacy_record_decisions_said_check
    CHECK (btrim(decided_by) <> '' AND btrim(decided_role) <> '' AND btrim(reason) <> '')
);
CREATE INDEX legacy_record_decisions_row_idx ON public.legacy_record_decisions (source, row_key, decided_at);

ALTER TABLE public.legacy_record_decisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY signed_tenant_context ON public.legacy_record_decisions AS RESTRICTIVE
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);
-- No permissive policy: no context of the application reads or writes it.

CREATE FUNCTION public.legacy_record_decisions_append_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'a decision is followed by another one, never changed' USING ERRCODE = '42501';
END
$fn$;
REVOKE ALL ON FUNCTION public.legacy_record_decisions_append_only() FROM PUBLIC;
CREATE TRIGGER legacy_record_decisions_append_only BEFORE UPDATE OR DELETE ON public.legacy_record_decisions
  FOR EACH ROW EXECUTE FUNCTION public.legacy_record_decisions_append_only();

-- state:
--   placed     it is in the list of its hospital, `hospital_id`
--   recorded   a hospital has the same condition in its own list, recorded by itself
--   removed    it was removed before, and no screen would show it
--   left       somebody decided that it belongs to no hospital, and nothing was taken back since
--   no-record  the patient has a record at no hospital: no chart is missing it
--   waiting    somebody has to decide
CREATE VIEW app_rls_private.legacy_records AS
-- Every column is named in every part, so that a restored copy reads the same
-- (`restore-drill.sh` compares the two).
WITH rows AS (
  SELECT 'chronic_condition'::text AS source, c.patient_id::text || ':' || c.condition_id::text AS row_key,
         c.patient_id, c.recorded_by AS written_by, c.created_at, own.hospital_id,
         EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions h
                  WHERE h.patient_id = c.patient_id AND h.condition_id = c.condition_id) AS recorded, false AS removed
    FROM public.patient_chronic_conditions c
    LEFT JOIN LATERAL (
      SELECT h.hospital_id FROM public.hospital_medical_record_conditions h
       WHERE h.patient_id = c.patient_id AND h.condition_id = c.condition_id
         AND h.created_at = c.created_at AND h.recorded_by IS NOT DISTINCT FROM c.recorded_by
       ORDER BY h.hospital_id LIMIT 1) own ON true
  UNION ALL
  SELECT 'emergency_contact'::text AS source, c.id::text, c.patient_id, c.created_by, c.created_at, c.hospital_id, false AS recorded, c.deleted_at IS NOT NULL AS removed
    FROM public.patient_emergency_contacts c
  UNION ALL
  SELECT 'conversation'::text AS source, c.id::text, c.patient_id, NULL::uuid AS written_by, c.created_at, c.staff_hospital_id, false AS recorded, c.deleted_at IS NOT NULL AS removed
    FROM public.conversations c WHERE NOT c.with_patient
  UNION ALL
  SELECT 'medical_note'::text AS source, n.patient_id::text, n.patient_id, NULL::uuid AS written_by, n.created_at, m.hospital_id, false AS recorded, false AS removed
    FROM public.retired_patient_notes n
    LEFT JOIN public.hospital_medical_records m ON m.id = n.hospital_medical_record_id
)
SELECT r.source, r.row_key, r.patient_id, r.written_by, r.created_at, r.hospital_id,
       CASE WHEN r.hospital_id IS NOT NULL THEN 'placed'
            WHEN r.recorded THEN 'recorded'
            WHEN r.removed THEN 'removed'
            WHEN EXISTS (SELECT 1 FROM public.legacy_record_decisions d
                          WHERE d.source = r.source AND d.row_key = r.row_key AND d.decision = 'left'
                            AND NOT EXISTS (SELECT 1 FROM public.legacy_record_decisions w
                                             WHERE w.source = r.source AND w.row_key = r.row_key
                                               AND w.decision = 'withdrawn' AND w.decided_at >= d.decided_at)) THEN 'left'
            WHEN r.source <> 'conversation' AND NOT EXISTS (
                   SELECT 1 FROM public.hospital_medical_records m WHERE m.patient_id = r.patient_id) THEN 'no-record'
            ELSE 'waiting' END AS state
  FROM rows r;
REVOKE ALL ON app_rls_private.legacy_records FROM PUBLIC;

CREATE FUNCTION app_rls_private.assign_legacy_record(
  p_source text, p_key text, p_hospital uuid, p_decided_by text, p_role text, p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog SET row_security = off AS $fn$
DECLARE
  r record;
  v_record uuid;
  v_opened timestamptz;
  v_written timestamptz;
  v_outside bigint;
  v_others bigint;
BEGIN
  -- One at a time: the second finds the row placed.
  PERFORM pg_advisory_xact_lock(hashtext('legacy-record'), hashtext(p_source || ' ' || p_key));
  SELECT * INTO r FROM app_rls_private.legacy_records l WHERE l.source = p_source AND l.row_key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'there is no such row' USING ERRCODE = 'P0002'; END IF;
  IF r.state = 'placed' THEN
    RAISE EXCEPTION 'the row has its hospital, which does not change' USING ERRCODE = '55000';
  END IF;

  IF p_source = 'conversation' THEN
    -- About a patient: only a hospital that has the patient, now, may get it.
    -- Locked, so that the record is not closed between the check and the end.
    IF r.patient_id IS NOT NULL THEN
      SELECT m.created_at INTO v_opened FROM public.hospital_medical_records m
       WHERE m.patient_id = r.patient_id AND m.hospital_id = p_hospital AND m.deleted_at IS NULL FOR SHARE;
      IF v_opened IS NULL THEN
        RAISE EXCEPTION 'the conversation is about a patient who has no open record at that hospital' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM public.conversation_participants cp
          WHERE cp.conversation_id = p_key::uuid AND (
                EXISTS (SELECT 1 FROM public.doctors d JOIN public.doctor_employments e ON e.doctor_id = d.id
                         WHERE d.user_id = cp.user_id AND e.hospital_id = p_hospital)
             OR EXISTS (SELECT 1 FROM public.staff_members s JOIN public.hospital_staff_affiliations a ON a.staff_id = s.id
                         WHERE s.user_id = cp.user_id AND a.hospital_id = p_hospital)
             OR EXISTS (SELECT 1 FROM public.hospital_role_assignments h
                         WHERE h.user_id = cp.user_id AND h.hospital_id = p_hospital))) THEN
      RAISE EXCEPTION 'nobody in the conversation ever worked at that hospital' USING ERRCODE = '23514';
    END IF;
    -- Allowed, but the person who decides has to know it.
    SELECT count(*) INTO v_outside FROM public.conversation_participants cp
     WHERE cp.conversation_id = p_key::uuid
       AND NOT EXISTS (SELECT 1 FROM public.doctors d JOIN public.doctor_employments e ON e.doctor_id = d.id
                        WHERE d.user_id = cp.user_id AND e.hospital_id = p_hospital)
       AND NOT EXISTS (SELECT 1 FROM public.staff_members s JOIN public.hospital_staff_affiliations a ON a.staff_id = s.id
                        WHERE s.user_id = cp.user_id AND a.hospital_id = p_hospital)
       AND NOT EXISTS (SELECT 1 FROM public.hospital_role_assignments h
                        WHERE h.user_id = cp.user_id AND h.hospital_id = p_hospital);
    IF v_outside > 0 THEN
      RAISE WARNING '% of the people in the conversation never worked at that hospital and will not open it', v_outside;
    END IF;
    SELECT count(*) INTO v_others FROM public.hospital_medical_records m
     WHERE m.patient_id = r.patient_id AND m.hospital_id <> p_hospital;
    IF v_others > 0 THEN
      RAISE WARNING 'the patient of the conversation has a record at % other hospital(s) too', v_others;
    END IF;
    UPDATE public.conversations SET staff_hospital_id = p_hospital
     WHERE id = p_key::uuid AND NOT with_patient AND staff_hospital_id IS NULL;
  ELSE
    SELECT m.id, m.created_at INTO v_record, v_opened FROM public.hospital_medical_records m
     WHERE m.patient_id = r.patient_id AND m.hospital_id = p_hospital;
    IF v_record IS NULL THEN
      RAISE EXCEPTION 'the patient has no record at that hospital' USING ERRCODE = '23514';
    END IF;
    IF p_source = 'chronic_condition' THEN
      -- Refused by the unique index when that hospital has the condition already.
      INSERT INTO public.hospital_medical_record_conditions
        (hospital_medical_record_id, hospital_id, patient_id, condition_id, diagnosed_on, recorded_by, created_at)
      SELECT v_record, p_hospital, c.patient_id, c.condition_id, c.diagnosed_on, c.recorded_by, c.created_at
        FROM public.patient_chronic_conditions c WHERE c.patient_id::text || ':' || c.condition_id::text = p_key;
    ELSIF p_source = 'emergency_contact' THEN
      INSERT INTO public.ownership_assignments (table_name, row_id, hospital_id, evidence_rule, evidence)
      VALUES ('patient_emergency_contacts', p_key::uuid, p_hospital, 'a-person-decided',
              jsonb_build_object('decidedBy', p_decided_by, 'role', p_role));
      -- A hospital that named its own primary contact meanwhile keeps it.
      UPDATE public.patient_emergency_contacts c
         SET hospital_id = p_hospital, hospital_medical_record_id = v_record,
             is_primary = c.is_primary AND NOT EXISTS (
               SELECT 1 FROM public.patient_emergency_contacts o
                WHERE o.hospital_medical_record_id = v_record AND o.is_primary AND o.deleted_at IS NULL)
       WHERE c.id = p_key::uuid;
    ELSE
      -- After the hospital's own note, which stays as it is.
      UPDATE public.hospital_patient_states s
         SET medical_notes = concat_ws(E'\n\n', NULLIF(s.medical_notes, ''), n.note)
        FROM public.retired_patient_notes n
       WHERE n.patient_id = r.patient_id AND s.hospital_medical_record_id = v_record;
      UPDATE public.retired_patient_notes SET hospital_medical_record_id = v_record WHERE patient_id = r.patient_id;
    END IF;
  END IF;

  -- When a note was written is not known. It was not before the patient was there.
  v_written := CASE WHEN p_source = 'medical_note'
                    THEN (SELECT p.created_at FROM public.patients p WHERE p.id = r.patient_id) ELSE r.created_at END;
  IF v_opened > v_written + interval '5 seconds' THEN
    RAISE WARNING 'the record at that hospital was opened after the row was, or may have been, written: it does not prove that the row is this hospital''s';
  END IF;
  INSERT INTO public.legacy_record_decisions (source, row_key, decision, hospital_id, decided_by, decided_role, reason)
  VALUES (p_source, p_key, 'assigned', p_hospital, p_decided_by, p_role, p_reason);
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.assign_legacy_record(text, text, uuid, text, text, text) FROM PUBLIC;

-- Takes back what a person decided, never what the evidence did. The
-- conversation is then shown to no hospital and waits again; both decisions stay.
CREATE FUNCTION app_rls_private.withdraw_legacy_conversation(p_key text, p_decided_by text, p_role text, p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog SET row_security = off AS $fn$
DECLARE
  v_hospital uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('legacy-record'), hashtext('conversation ' || p_key));
  SELECT l.hospital_id INTO v_hospital FROM app_rls_private.legacy_records l
   WHERE l.source = 'conversation' AND l.row_key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'there is no such row' USING ERRCODE = 'P0002'; END IF;
  IF v_hospital IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.legacy_record_decisions d
                     WHERE d.source = 'conversation' AND d.row_key = p_key AND d.decision = 'assigned' AND d.hospital_id = v_hospital) THEN
    RAISE EXCEPTION 'only a conversation that a person gave to a hospital can be taken back' USING ERRCODE = '55000';
  END IF;
  -- The trigger that keeps a hospital from being changed is off for this one
  -- statement. Only the owner of the table can do that, and the lock keeps
  -- everybody else from changing a conversation until the end of the transaction.
  ALTER TABLE public.conversations DISABLE TRIGGER staffscope_conversations_trg;
  UPDATE public.conversations SET staff_hospital_id = NULL WHERE id = p_key::uuid AND NOT with_patient;
  ALTER TABLE public.conversations ENABLE TRIGGER staffscope_conversations_trg;
  INSERT INTO public.legacy_record_decisions (source, row_key, decision, hospital_id, decided_by, decided_role, reason)
  VALUES ('conversation', p_key, 'withdrawn', v_hospital, p_decided_by, p_role, p_reason);
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.withdraw_legacy_conversation(text, text, text, text) FROM PUBLIC;

CREATE FUNCTION app_rls_private.leave_legacy_record(p_source text, p_key text, p_decided_by text, p_role text, p_reason text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog SET row_security = off AS $fn$
DECLARE
  v_state text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('legacy-record'), hashtext(p_source || ' ' || p_key));
  SELECT l.state INTO v_state FROM app_rls_private.legacy_records l WHERE l.source = p_source AND l.row_key = p_key;
  IF v_state IS NULL THEN RAISE EXCEPTION 'there is no such row' USING ERRCODE = 'P0002'; END IF;
  IF v_state <> 'waiting' THEN
    RAISE EXCEPTION 'only a row that waits for a decision can be left, and this one is: %', v_state USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.legacy_record_decisions (source, row_key, decision, decided_by, decided_role, reason)
  VALUES (p_source, p_key, 'left', p_decided_by, p_role, p_reason);
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.leave_legacy_record(text, text, text, text, text) FROM PUBLIC;

-- Deployed by another role than the owner of the tables: the new objects are
-- the owner's all the same.
DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.patients'::regclass);
BEGIN
  IF o <> current_user::regrole THEN
    EXECUTE format('ALTER TABLE public.legacy_record_decisions OWNER TO %s', o);
    EXECUTE format('ALTER VIEW app_rls_private.legacy_records OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION public.legacy_record_decisions_append_only() OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION app_rls_private.assign_legacy_record(text, text, uuid, text, text, text) OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION app_rls_private.withdraw_legacy_conversation(text, text, text, text) OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION app_rls_private.leave_legacy_record(text, text, text, text, text) OWNER TO %s', o);
  END IF;
END
$owner$;

COMMIT;
