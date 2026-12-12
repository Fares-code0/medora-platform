/**
 * Soft-delete-aware unique indexes (#271, database half of #278), migration
 * 20261212100000_soft_delete_partial_uniques.
 *
 * A soft-deleted row must stop blocking its own key, while two LIVE rows with
 * the same key are still refused (23505). Asserted per changed index, as the
 * restricted runtime role under the signed hospital context where RLS applies:
 *   patient_allergies_hospital_unique / patient_allergies_legacy_unique,
 *   patient_insurance_patient_id_policy_number_key / patient_insurance_one_active,
 *   record_treatment_plan_items_record_id_position_key.
 *
 * Negative control: before the migration the "again after removal" inserts
 * fail with 23505.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type ClinicalDb, type ClinicalWorld, dropClinicalWorld, openClinicalDb, seedClinicalWorld } from './db-clinical-support';

let db: ClinicalDb;
let world: ClinicalWorld;
let legacyPatient = '';
let record = '';
let provider = '';
const hospital = (): string => world.hospitals[0] ?? '';
const hmr = (): string => world.records[0] ?? '';
const ctx = () => ({ scope: 'hospital', hospitalId: hospital(), userId: world.users[0] ?? '' });

beforeAll(async () => {
  db = await openClinicalDb('sdu');
  world = await seedClinicalWorld(db.owner, 1, [0]);
  legacyPatient = randomUUID();
  await db.owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Legacy Probe', '1981-01-01', 'male', 'A+', '+1 555 000 0103', now())`,
    [legacyPatient, `PT-SDL${world.tag}`, `MRN-SDL-${world.tag}`],
  );
  record = randomUUID();
  await db.owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, status, hospital_id,
                                  hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, '2026-11-28 10:00+00', 'Consult', 'cc', 'hpi', 'pe', 'draft', $5, $6, $7, now())`,
    [record, `MR-SDU${world.tag}`, world.patient, world.doctors[0]?.id, hospital(), hmr(), world.doctors[0]?.employment],
  );
  provider = randomUUID();
  await db.owner.query(`INSERT INTO insurance_providers (id, name, updated_at) VALUES ($1, $2, now())`, [
    provider,
    `SDU Provider ${world.tag}`,
  ]);
});

afterAll(async () => {
  if (!db) return;
  await db.owner.query('DELETE FROM patient_allergies WHERE patient_id = ANY($1::uuid[])', [[world.patient, legacyPatient]]);
  await db.owner.query('DELETE FROM patient_insurance WHERE patient_id = ANY($1::uuid[])', [[world.patient, legacyPatient]]);
  await db.owner.query('DELETE FROM record_treatment_plan_items WHERE record_id = $1', [record]);
  await db.owner.query('DELETE FROM medical_records WHERE id = $1', [record]);
  await db.owner.query('DELETE FROM insurance_providers WHERE id = $1', [provider]);
  await db.owner.query('DELETE FROM patients WHERE id = $1', [legacyPatient]);
  await dropClinicalWorld(db.owner, world);
  await db.close();
});

/** Runs one statement as the runtime role in its own transaction; resolves to the SQLSTATE or 'ok'. */
async function attempt(sql: string, values: unknown[]): Promise<string> {
  try {
    await db.as(ctx(), (c) => c.query(sql, values));
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const insertHospitalAllergy = (id: string, allergen: string) =>
  attempt(
    `INSERT INTO patient_allergies (id, patient_id, hospital_id, hospital_medical_record_id, allergen, severity, reaction, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'severe', 'Anaphylaxis', now())`,
    [id, world.patient, hospital(), hmr(), allergen],
  );

const softDelete = async (table: string, id: string): Promise<void> => {
  await db.as(ctx(), (c) => c.query(`UPDATE ${table} SET deleted_at = now() WHERE id = $1`, [id]));
};

describe('patient_allergies_hospital_unique', () => {
  it('lets a removed allergen be recorded again, but refuses two live rows', async () => {
    const first = randomUUID();
    expect(await insertHospitalAllergy(first, 'Penicillin')).toBe('ok');
    expect(await insertHospitalAllergy(randomUUID(), 'Penicillin')).toBe('23505');
    await softDelete('patient_allergies', first);
    expect(await insertHospitalAllergy(randomUUID(), 'Penicillin')).toBe('ok');
    expect(await insertHospitalAllergy(randomUUID(), 'Penicillin')).toBe('23505');
  });

  it('allows several removed rows of one allergen alongside a live one', async () => {
    const a = randomUUID();
    const b = randomUUID();
    expect(await insertHospitalAllergy(a, 'Latex')).toBe('ok');
    await softDelete('patient_allergies', a);
    expect(await insertHospitalAllergy(b, 'Latex')).toBe('ok');
    await softDelete('patient_allergies', b);
    expect(await insertHospitalAllergy(randomUUID(), 'Latex')).toBe('ok');
  });

  it('lets an update restore a removed row only while no live row holds the allergen', async () => {
    const removed = randomUUID();
    expect(await insertHospitalAllergy(removed, 'Sulfa')).toBe('ok');
    await softDelete('patient_allergies', removed);
    expect(await insertHospitalAllergy(randomUUID(), 'Sulfa')).toBe('ok');
    expect(await attempt('UPDATE patient_allergies SET deleted_at = NULL WHERE id = $1', [removed])).toBe('23505');
  });
});

describe('patient_allergies_legacy_unique', () => {
  const insertLegacy = (id: string, allergen: string) =>
    db.owner
      .query(
        `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, updated_at)
         VALUES ($1, $2, $3, 'mild', 'Rash', now())`,
        [id, legacyPatient, allergen],
      )
      .then(() => 'ok')
      .catch((error: { code?: string }) => error.code ?? 'error');

  it('lets a removed legacy allergen be recorded again, but refuses two live rows', async () => {
    const first = randomUUID();
    expect(await insertLegacy(first, 'Codeine')).toBe('ok');
    expect(await insertLegacy(randomUUID(), 'Codeine')).toBe('23505');
    await db.owner.query('UPDATE patient_allergies SET deleted_at = now() WHERE id = $1', [first]);
    expect(await insertLegacy(randomUUID(), 'Codeine')).toBe('ok');
    expect(await insertLegacy(randomUUID(), 'Codeine')).toBe('23505');
  });
});

describe('patient_insurance uniques', () => {
  // Owner connection: patient_insurance is a global identity table written by
  // identity flows (RLS_DESIGN), not by the hospital-scope runtime path.
  const insertPolicy = (id: string, policy: string, active: boolean) =>
    db.owner
      .query(
        `INSERT INTO patient_insurance (id, patient_id, provider_id, policy_number, is_active, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [id, world.patient, provider, policy, active],
      )
      .then(() => 'ok')
      .catch((error: { code?: string }) => error.code ?? 'error');
  const remove = (id: string) => db.owner.query('UPDATE patient_insurance SET deleted_at = now() WHERE id = $1', [id]);

  it('patient_id_policy_number_key: a removed policy number can be recorded again', async () => {
    const first = randomUUID();
    expect(await insertPolicy(first, 'POL-1', false)).toBe('ok');
    expect(await insertPolicy(randomUUID(), 'POL-1', false)).toBe('23505');
    await remove(first);
    expect(await insertPolicy(randomUUID(), 'POL-1', false)).toBe('ok');
    expect(await insertPolicy(randomUUID(), 'POL-1', false)).toBe('23505');
  });

  it('one_active: a removed active policy does not block the next active one', async () => {
    const first = randomUUID();
    expect(await insertPolicy(first, 'POL-A', true)).toBe('ok');
    expect(await insertPolicy(randomUUID(), 'POL-B', true)).toBe('23505');
    await remove(first);
    expect(await insertPolicy(randomUUID(), 'POL-B', true)).toBe('ok');
    expect(await insertPolicy(randomUUID(), 'POL-C', true)).toBe('23505');
  });
});

describe('record_treatment_plan_items_record_id_position_key', () => {
  const insertItem = (id: string, position: number) =>
    attempt(
      `INSERT INTO record_treatment_plan_items (id, record_id, position, text, updated_at) VALUES ($1, $2, $3, 'step', now())`,
      [id, record, position],
    );

  it('lets a removed position be filled again, but refuses two live rows', async () => {
    const first = randomUUID();
    expect(await insertItem(first, 0)).toBe('ok');
    expect(await insertItem(randomUUID(), 0)).toBe('23505');
    await softDelete('record_treatment_plan_items', first);
    expect(await insertItem(randomUUID(), 0)).toBe('ok');
    expect(await insertItem(randomUUID(), 0)).toBe('23505');
  });
});

describe('index catalogue', () => {
  it('every changed index is partial on deleted_at IS NULL and keeps its name', async () => {
    const { rows } = await db.owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [
        [
          'patient_allergies_hospital_unique',
          'patient_allergies_legacy_unique',
          'patient_insurance_patient_id_policy_number_key',
          'patient_insurance_one_active',
          'record_treatment_plan_items_record_id_position_key',
        ],
      ],
    );
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.indexdef, row.indexname).toMatch(/UNIQUE.*WHERE .*deleted_at IS NULL/);
    }
  });
});
