/**
 * Clinical integrity constraints (WS-D):
 *  - WS4-H1 (20261205141000): the follow-up and date-of-birth CHECKs give the
 *    same answer under every session TimeZone (they are explicit UTC dates);
 *  - WS4-L1 (20261205142000): the exceptional-access approver CHECK is validated;
 *  - WS4-M4 (20261205143000): lab-order and medical-record status triggers
 *    accept exactly the transitions of the code machines;
 *  - WS4-M6 (20261205144000): a link between clinical rows must name the same
 *    patient, legacy (hospital-less) rows included — for new writes only.
 *
 * Negative control: on a database without these migrations the TimeZone,
 * transition and cross-patient cases below are accepted and the tests fail.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { labStatusMachine } from '../src/modules/labs/services/lab-status.machine';
import { recordStatusMachine } from '../src/modules/medical-records/services/record-status.machine';

import {
  type ClinicalDb,
  type ClinicalWorld,
  dropClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';

let db: ClinicalDb;
let world: ClinicalWorld;
const otherPatient = randomUUID();
const testId = randomUUID();
const visitType = randomUUID();
const createdRecords: string[] = [];
const createdLabOrders: string[] = [];
const createdAppointments: string[] = [];
let counter = 0;

const doctorId = (): string => world.doctors[0]?.id ?? '';
const next = (): string => `${world.tag}${(counter += 1).toString().padStart(4, '0')}`;

/** Runs `sql` on the owner connection under the session TimeZone `zone`. */
async function inZone<T>(zone: string, work: () => Promise<T>): Promise<T> {
  await db.owner.query(`SET TIME ZONE '${zone}'`);
  try {
    return await work();
  } finally {
    await db.owner.query('RESET TIME ZONE');
  }
}

async function insertRecord(input: {
  patientId?: string;
  visitDate?: string;
  followUp?: string | null;
  status?: string;
  appointmentId?: string | null;
}): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, follow_up_date, status,
                                  appointment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5::timestamptz, 'Consult', 'cc', 'hpi', 'pe', $6::date, $7::record_status, $8, now())`,
    [
      id,
      `MR-WSD${next()}`,
      input.patientId ?? world.patient,
      doctorId(),
      input.visitDate ?? '2026-11-28 10:00+00',
      input.followUp ?? null,
      input.status ?? 'draft',
      input.appointmentId ?? null,
    ],
  );
  createdRecords.push(id);
  return id;
}

async function insertAppointment(patientId: string): Promise<string> {
  const id = randomUUID();
  const offset = (counter += 1);
  await db.owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason, updated_at)
     VALUES ($1, $2, $3, $4, $5, now() + ($6::int * interval '1 day') + interval '500 days', 'probe', now())`,
    [id, `APT-WSD${world.tag}${offset}`, patientId, doctorId(), visitType, offset],
  );
  createdAppointments.push(id);
  return id;
}

async function insertLabOrder(status: string): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, status, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'indication', $6::lab_status, now())`,
    [id, `LAB-WSD${next()}`, world.patient, testId, doctorId(), status],
  );
  createdLabOrders.push(id);
  return id;
}

async function accepted(sql: string, params: unknown[]): Promise<boolean> {
  try {
    await db.owner.query(sql, params);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === '23514') return false;
    throw error;
  }
}

beforeAll(async () => {
  db = await openClinicalDb('ci');
  world = await seedClinicalWorld(db.owner, 1, [0]);
  await db.owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Other Probe', '1981-01-01', 'male', 'A+', '+1 555 000 0102', now())`,
    [otherPatient, `PT-WSDO${world.tag}`, `MRN-WSDO-${world.tag}`],
  );
  await db.owner.query(
    `INSERT INTO lab_test_catalogue (id, name, code, category, specimen_type, container, updated_at)
     VALUES ($1, $2, $3, 'Hematology', 'Whole blood', 'EDTA', now())`,
    [testId, `WSD CBC ${world.tag}`, `WSD${world.tag}`],
  );
  await db.owner.query(`INSERT INTO visit_types (id, name, position, updated_at) VALUES ($1, $2, 901, now())`, [
    visitType,
    `WSD visit ${world.tag}`,
  ]);
}, 60_000);

afterAll(async () => {
  if (db === undefined) return;
  const owner = db.owner;
  await owner.query('DELETE FROM medical_records WHERE id = ANY($1::uuid[])', [createdRecords]);
  await owner.query('DELETE FROM lab_orders WHERE id = ANY($1::uuid[])', [createdLabOrders]);
  await owner.query('DELETE FROM appointment_events WHERE appointment_id = ANY($1::uuid[])', [createdAppointments]);
  await owner.query('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [createdAppointments]);
  await owner.query('DELETE FROM lab_test_catalogue WHERE id = $1', [testId]);
  await owner.query('DELETE FROM visit_types WHERE id = $1', [visitType]);
  await owner.query('DELETE FROM patients WHERE id = $1', [otherPatient]);
  if (world !== undefined) await dropClinicalWorld(owner, world);
  await db.close();
}, 120_000);

describe('WS4-H1 — date CHECKs do not depend on the session TimeZone', () => {
  it('states both rules in UTC and keeps them validated', async () => {
    const rows = await db.owner.query<{ conname: string; def: string; valid: boolean }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def, convalidated AS valid FROM pg_constraint
        WHERE conname IN ('medical_records_follow_up_after_visit', 'patients_date_of_birth_past') ORDER BY 1`,
    );
    expect(rows.rows).toHaveLength(2);
    for (const row of rows.rows) {
      expect(row.def).toContain("AT TIME ZONE 'UTC'");
      expect(row.valid).toBe(true);
    }
  });

  it('accepts a same-UTC-day follow-up for a late-evening UTC visit in every zone', async () => {
    // 23:30 UTC is already the next calendar day in Kiritimati (+14).
    for (const zone of ['UTC', 'Pacific/Kiritimati', 'Europe/Bucharest', 'America/Los_Angeles']) {
      await expect(
        inZone(zone, () => insertRecord({ visitDate: '2026-11-28 23:30+00', followUp: '2026-11-28' })),
      ).resolves.toBeDefined();
    }
  });

  it('rejects a follow-up before the UTC visit date in every zone', async () => {
    for (const zone of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
      await expect(
        inZone(zone, () => insertRecord({ visitDate: '2026-11-28 00:30+00', followUp: '2026-11-27' })),
      ).rejects.toMatchObject({ code: '23514', constraint: 'medical_records_follow_up_after_visit' });
    }
  });

  it('judges a date of birth against the UTC date in every zone', async () => {
    const insertBorn = async (dob: string): Promise<boolean> =>
      accepted(
        `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
         VALUES ($1, $2, $3, 'Newborn Probe', $4::date, 'female', 'O+', '+1 555 000 0103', now())`,
        [randomUUID(), `PT-WSDN${next()}`, `MN-${next()}`, dob],
      ).finally(async () => {
        await db.owner.query(`DELETE FROM patients WHERE public_id LIKE $1`, [`PT-WSDN${world.tag}%`]);
      });
    const today = (await db.owner.query<{ d: string }>(
      `SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`,
    )).rows[0]?.d ?? '';
    const tomorrow = (await db.owner.query<{ d: string }>(
      `SELECT to_char((now() AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD') AS d`,
    )).rows[0]?.d ?? '';
    for (const zone of ['Pacific/Kiritimati', 'America/Los_Angeles']) {
      expect(await inZone(zone, () => insertBorn(today))).toBe(true);
      expect(await inZone(zone, () => insertBorn(tomorrow))).toBe(false);
    }
  });
});

describe('WS4-L1 — the exceptional-access approver CHECK is validated', () => {
  it('is VALID', async () => {
    const row = await db.owner.query<{ valid: boolean }>(
      `SELECT convalidated AS valid FROM pg_constraint WHERE conname = 'exceptional_access_grants_exceptional_approved_check'`,
    );
    expect(row.rows[0]?.valid).toBe(true);
  });
});

describe('WS4-M4 — status triggers mirror the code machines exactly', () => {
  it('lab orders: every (from, to) pair is accepted iff labStatusMachine.can(from, to)', async () => {
    const statuses = labStatusMachine.statuses;
    for (const from of statuses) {
      for (const to of statuses) {
        if (from === to) continue;
        const id = await insertLabOrder(from.toLowerCase());
        const ok = await accepted(`UPDATE lab_orders SET status = $2::lab_status WHERE id = $1`, [id, to.toLowerCase()]);
        expect(ok, `${from} -> ${to}`).toBe(labStatusMachine.can(from, to));
      }
    }
  });

  it('medical records: every (from, to) pair is accepted iff recordStatusMachine.can(from, to)', async () => {
    const statuses = recordStatusMachine.statuses;
    for (const from of statuses) {
      for (const to of statuses) {
        if (from === to) continue;
        const id = await insertRecord({ status: from.toLowerCase() });
        const ok = await accepted(`UPDATE medical_records SET status = $2::record_status WHERE id = $1`, [
          id,
          to.toLowerCase(),
        ]);
        expect(ok, `${from} -> ${to}`).toBe(recordStatusMachine.can(from, to));
      }
    }
  });

  it('lets unrelated edits and same-status updates of a terminal row through', async () => {
    const lab = await insertLabOrder('completed');
    await expect(
      db.owner.query(`UPDATE lab_orders SET status = 'completed', clinical_indication = 'x' WHERE id = $1`, [lab]),
    ).resolves.toBeDefined();
    const record = await insertRecord({ status: 'archived' });
    await expect(
      db.owner.query(`UPDATE medical_records SET chief_complaint = 'y' WHERE id = $1`, [record]),
    ).resolves.toBeDefined();
  });
});

describe('WS4-M6 — links between clinical rows name the same patient, legacy rows included', () => {
  it('refuses a legacy encounter citing another patient’s legacy appointment', async () => {
    const theirs = await insertAppointment(otherPatient);
    await expect(insertRecord({ appointmentId: theirs })).rejects.toMatchObject({
      code: '23514',
      constraint: 'medical_records_appointment_scope_check',
    });
  });

  it('still accepts a legacy encounter citing the same patient’s legacy appointment', async () => {
    const own = await insertAppointment(world.patient);
    await expect(insertRecord({ appointmentId: own })).resolves.toBeDefined();
  });

  it('applies to new writes only: an existing mismatched row stays editable until its link is rewritten', async () => {
    const theirs = await insertAppointment(otherPatient);
    const own = await insertAppointment(world.patient);
    const record = await insertRecord({});
    // Simulate a row written before this migration (the trigger did not catch it then).
    await db.owner.query('BEGIN');
    await db.owner.query('SET LOCAL session_replication_role = replica');
    await db.owner.query('UPDATE medical_records SET appointment_id = $2 WHERE id = $1', [record, theirs]);
    await db.owner.query('COMMIT');

    await expect(
      db.owner.query(`UPDATE medical_records SET chief_complaint = 'edited' WHERE id = $1`, [record]),
    ).resolves.toBeDefined();
    await expect(
      db.owner.query('UPDATE medical_records SET appointment_id = $2 WHERE id = $1', [record, theirs]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      db.owner.query('UPDATE medical_records SET appointment_id = $2 WHERE id = $1', [record, own]),
    ).resolves.toBeDefined();
  });
});
