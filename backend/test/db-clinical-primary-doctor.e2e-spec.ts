/**
 * D-11 — a patient's primary doctor is per hospital (migrations
 * 20261205140000 expand, 20261205140100 contract).
 *
 * Database level, as a real restricted runtime role with tenant context:
 *  - one live primary per (patient, hospital); another hospital's primary is
 *    independent; a revoked primary is history and may be replaced;
 *  - each hospital sees only its own primary, and cannot stamp another's;
 *  - legacy (hospital-less) rows keep the old one-live-primary rule among
 *    themselves and stay invisible to every hospital.
 *
 * Negative control: against a database without these migrations the
 * "second hospital may have its own primary" case fails on
 * `patient_doctor_assignments_one_live_primary`.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type ClinicalDb,
  type ClinicalWorld,
  dropClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';

let db: ClinicalDb;
let world: ClinicalWorld;

const hospital = (index: number): string => world.hospitals[index] ?? '';
const record = (index: number): string => world.records[index] ?? '';
const doctor = (index: number) => world.doctors[index] ?? { id: '', employment: '', hospital: '' };

/**
 * As `system`: who may write a primary assignment as themselves is another
 * question (ADR-065, `rls-hospital-isolation`). Here it is how many there can be.
 */
async function assignPrimary(
  at: number,
  doctorIndex: number,
): Promise<string> {
  const id = randomUUID();
  const d = doctor(doctorIndex);
  await db.as({ scope: 'system' }, async (client) => {
    await client.query(
      `INSERT INTO patient_doctor_assignments
         (id, patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
       VALUES ($1, $2, $3, 'primary', $4, $5, $6)`,
      [id, world.patient, d.id, hospital(at), record(at), d.employment],
    );
  });
  return id;
}

beforeAll(async () => {
  db = await openClinicalDb('pd');
  // Hospitals 0 and 1; doctors 0, 2 and 3 work at hospital 0, doctor 1 at hospital 1.
  world = await seedClinicalWorld(db.owner, 2, [0, 1, 0, 0]);
}, 60_000);

afterAll(async () => {
  if (db === undefined) return;
  if (world !== undefined) await dropClinicalWorld(db.owner, world);
  await db.close();
}, 120_000);

describe('D-11 — one live primary doctor per patient per hospital', () => {
  it('has replaced the global index with the per-hospital and legacy ones', async () => {
    const rows = await db.owner.query<{ name: string; predicate: string; def: string }>(
      `SELECT c.relname AS name, pg_get_expr(i.indpred, i.indrelid) AS predicate, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid = 'public.patient_doctor_assignments'::regclass AND i.indisunique`,
    );
    const byName = new Map(rows.rows.map((row) => [row.name, row]));
    expect(byName.has('patient_doctor_assignments_one_live_primary')).toBe(false);
    expect(byName.get('patient_doctor_assignments_one_live_primary_per_hospital')?.def).toContain(
      '(patient_id, hospital_id)',
    );
    expect(byName.get('patient_doctor_assignments_one_live_primary_per_hospital')?.predicate).toContain(
      'hospital_id IS NOT NULL',
    );
    expect(byName.get('patient_doctor_assignments_one_live_legacy_primary')?.predicate).toContain(
      'hospital_id IS NULL',
    );
  });

  it('lets each hospital hold its own live primary for the same patient', async () => {
    await assignPrimary(0, 0);
    // Under the old global index this second primary was refused.
    await expect(assignPrimary(1, 1)).resolves.toBeDefined();
  });

  it('refuses a second live primary at the same hospital', async () => {
    await expect(assignPrimary(0, 2)).rejects.toMatchObject({
      code: '23505',
      constraint: 'patient_doctor_assignments_one_live_primary_per_hospital',
    });
  });

  it('shows each hospital only its own primary', async () => {
    const seen = async (index: number): Promise<string[]> =>
      db.as({ scope: 'hospital', hospitalId: hospital(index) }, async (client) =>
        (
          await client.query<{ doctor_id: string }>(
            `SELECT doctor_id FROM patient_doctor_assignments
              WHERE patient_id = $1 AND role = 'primary' AND revoked_at IS NULL`,
            [world.patient],
          )
        ).rows.map((row) => row.doctor_id),
      );
    expect(await seen(0)).toEqual([doctor(0).id]);
    expect(await seen(1)).toEqual([doctor(1).id]);
  });

  it('refuses to stamp a primary assignment with another hospital (tenant isolation)', async () => {
    // Hospital 0 writing a row that claims hospital 1 — doctor 1 is employed there.
    await expect(
      db.as({ scope: 'hospital', hospitalId: hospital(0) }, async (client) => {
        await client.query(
          `INSERT INTO patient_doctor_assignments
             (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
           VALUES ($1, $2, 'consulting', $3, $4, $5)`,
          [world.patient, doctor(1).id, hospital(1), record(1), doctor(1).employment],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps a revoked primary as history and allows its replacement', async () => {
    await db.as({ scope: 'system' }, async (client) => {
      await client.query(
        `UPDATE patient_doctor_assignments SET revoked_at = now()
          WHERE patient_id = $1 AND hospital_id = $2 AND role = 'primary' AND revoked_at IS NULL`,
        [world.patient, hospital(0)],
      );
    });
    await expect(assignPrimary(0, 2)).resolves.toBeDefined();

    const history = await db.owner.query<{ doctor_id: string; live: boolean }>(
      `SELECT doctor_id, revoked_at IS NULL AS live FROM patient_doctor_assignments
        WHERE patient_id = $1 AND hospital_id = $2 ORDER BY assigned_at, revoked_at NULLS LAST`,
      [world.patient, hospital(0)],
    );
    expect(history.rows).toEqual([
      { doctor_id: doctor(0).id, live: false },
      { doctor_id: doctor(2).id, live: true },
    ]);
    // Hospital 1's primary was untouched by hospital 0's change.
    const other = await db.owner.query(
      `SELECT 1 FROM patient_doctor_assignments
        WHERE patient_id = $1 AND hospital_id = $2 AND role = 'primary' AND revoked_at IS NULL`,
      [world.patient, hospital(1)],
    );
    expect(other.rowCount).toBe(1);
  });

  it('keeps one live legacy primary per patient, invisible to every hospital', async () => {
    await db.owner.query(
      `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role) VALUES ($1, $2, 'primary')`,
      [world.patient, doctor(0).id],
    );
    await expect(
      db.owner.query(
        `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role) VALUES ($1, $2, 'primary')`,
        // Doctor 3 holds no live assignment, so only the legacy-primary rule can refuse it.
        [world.patient, doctor(3).id],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'patient_doctor_assignments_one_live_legacy_primary' });

    for (const index of [0, 1]) {
      const legacy = await db.as({ scope: 'hospital', hospitalId: hospital(index) }, async (client) =>
        client.query('SELECT 1 FROM patient_doctor_assignments WHERE patient_id = $1 AND hospital_id IS NULL', [
          world.patient,
        ]),
      );
      expect(legacy.rowCount).toBe(0);
    }
  });
});
