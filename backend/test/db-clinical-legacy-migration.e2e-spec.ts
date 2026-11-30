/**
 * D-12 — legacy allergies and medications are preserved with provenance
 * (migration 20261128145000; operator scripts prisma/backfill/legacy-clinical/).
 *
 * On synthetic legacy data (hospital-less rows, written by the owner):
 *  - the dry run counts what would be imported, per category, and the
 *    duplicates/conflicts, without writing;
 *  - the import copies every legacy source row once (idempotent), keeps the
 *    original values, never guesses a hospital, and marks nothing current
 *    unless the source says so;
 *  - the verification reports source count = imported count and equal
 *    checksums, then detects a source edited after the import;
 *  - no source row is changed, the ledger is append-only, and the runtime
 *    role can neither read nor write it.
 *
 * The scripts run exactly as an operator runs them (read from disk), narrowed
 * to this suite's patient with `medora.legacy_patient_ids`.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type ClinicalDb,
  type ClinicalWorld,
  dropClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';

const script = (name: string): string =>
  readFileSync(join(__dirname, '../prisma/backfill/legacy-clinical', name), 'utf8');

let db: ClinicalDb;
let world: ClinicalWorld;
const recordId = randomUUID();
const ids = {
  penicillin: randomUUID(),
  latex: randomUUID(),
  removed: randomUUID(),
  scopedAllergy: randomUUID(),
  current: randomUUID(),
  ended: randomUUID(),
  completed: randomUUID(),
  scopedMedication: randomUUID(),
  encounterAllergy: randomUUID(),
  encounterMedication: randomUUID(),
};

interface Row {
  [key: string]: unknown;
}

/** Runs a multi-statement script; returns the result sets that have rows. */
async function run(name: string): Promise<Row[][]> {
  const results = (await db.owner.query(script(name))) as unknown as { command: string; rows: Row[] }[];
  return results.filter((result) => result.command === 'SELECT').map((result) => result.rows);
}

/** A checksum over every source row of this patient, to prove none changed. */
async function sourceFingerprint(): Promise<string> {
  const row = await db.owner.query<{ f: string }>(
    `SELECT md5(string_agg(t, '|' ORDER BY t)) AS f FROM (
       SELECT to_jsonb(a)::text AS t FROM patient_allergies a WHERE patient_id = $1
       UNION ALL SELECT to_jsonb(m)::text FROM patient_medications m WHERE patient_id = $1
       UNION ALL SELECT to_jsonb(ra)::text FROM record_allergies ra WHERE record_id = $2
       UNION ALL SELECT to_jsonb(rm)::text FROM record_medications rm WHERE record_id = $2) s`,
    [world.patient, recordId],
  );
  return row.rows[0]?.f ?? '';
}

beforeAll(async () => {
  db = await openClinicalDb('lg');
  world = await seedClinicalWorld(db.owner, 1, [0]);
  const owner = db.owner;
  const hospital = world.hospitals[0];
  const hmr = world.records[0];
  const doctor = world.doctors[0]?.id;

  // Legacy (hospital-less) allergies: two on file, one soft-deleted.
  await owner.query(
    `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, notes, recorded_at, created_at, updated_at, deleted_at)
     VALUES ($1, $4, 'Penicillin', 'severe', 'Anaphylaxis', 'from paper chart', '2019-03-01 08:00+00', '2019-03-01 08:00+00', '2019-03-01 08:00+00', NULL),
            ($2, $4, 'Latex', 'mild', 'Rash', NULL, '2020-05-05 12:00+00', '2020-05-05 12:00+00', '2020-05-05 12:00+00', NULL),
            ($3, $4, 'Sulfa', 'moderate', 'Hives', NULL, '2018-01-01 00:00+00', '2018-01-01 00:00+00', '2021-01-01 00:00+00', '2021-01-01 00:00+00')`,
    [ids.penicillin, ids.latex, ids.removed, world.patient],
  );
  // The same allergen recorded at a hospital with a different severity (a conflict).
  await owner.query(
    `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, 'penicillin ', 'moderate', 'Rash', $3, $4, now())`,
    [ids.scopedAllergy, world.patient, hospital, hmr],
  );
  // Legacy medications: active and current, active but past its end date, completed.
  await owner.query(
    `INSERT INTO patient_medications (id, patient_id, name, dosage, frequency, start_date, end_date, status, updated_at)
     VALUES ($1, $4, 'Metformin', '500 mg', 'twice daily', '2020-01-01', NULL, 'active', now()),
            ($2, $4, 'Amoxicillin', '250 mg', 'three times daily', '2019-06-01', '2019-06-10', 'active', now()),
            ($3, $4, 'Ibuprofen', '200 mg', 'as needed', '2018-02-01', '2018-02-07', 'completed', now())`,
    [ids.current, ids.ended, ids.completed, world.patient],
  );
  // The same drug active at a hospital (a duplicate).
  await owner.query(
    `INSERT INTO patient_medications (id, patient_id, name, dosage, frequency, start_date, status, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, 'METFORMIN', '850 mg', 'twice daily', '2025-01-01', 'active', $3, $4, now())`,
    [ids.scopedMedication, world.patient, hospital, hmr],
  );
  // A legacy encounter with its allergy and medication snapshots.
  await owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, updated_at)
     VALUES ($1, $2, $3, $4, '2019-03-01 09:00+00', 'Consult', 'cc', 'hpi', 'pe', now())`,
    [recordId, `MR-WSDL${world.tag}`, world.patient, doctor],
  );
  await owner.query(
    `INSERT INTO record_allergies (id, record_id, allergen, severity, reaction, updated_at)
     VALUES ($1, $2, 'Peanut', 'severe', 'Swelling', now())`,
    [ids.encounterAllergy, recordId],
  );
  await owner.query(
    `INSERT INTO record_medications (id, record_id, name, dosage, frequency, status, updated_at)
     VALUES ($1, $2, 'Salbutamol', '100 mcg', 'as needed', 'active', now())`,
    [ids.encounterMedication, recordId],
  );

  await owner.query(`SET medora.legacy_patient_ids = '{${world.patient}}'`);
  await owner.query(`SET medora.legacy_import_batch = 'e2e-${world.tag}'`);
}, 60_000);

afterAll(async () => {
  if (db === undefined) return;
  const owner = db.owner;
  await owner.query('RESET medora.legacy_patient_ids');
  await owner.query('RESET medora.legacy_import_batch');
  // The ledger is append-only; a test cleanup is the documented operator path.
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query('DELETE FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]);
  await owner.query('COMMIT');
  await owner.query('DELETE FROM medical_records WHERE id = $1', [recordId]);
  await owner.query('DELETE FROM patient_allergies WHERE patient_id = $1', [world.patient]);
  await owner.query('DELETE FROM patient_medications WHERE patient_id = $1', [world.patient]);
  if (world !== undefined) await dropClinicalWorld(owner, world);
  await db.close();
}, 120_000);

describe('D-12 — legacy allergy and medication provenance', () => {
  let before = '';

  it('dry run: counts per category and the duplicates/conflicts, writing nothing', async () => {
    before = await sourceFingerprint();
    const [categories, findings] = await run('dry-run.sql');
    const by = new Map((categories ?? []).map((row) => [row['category'], row]));
    expect(by.get('allergy')).toMatchObject({ source_rows: '3', current_per_source: '2', soft_deleted: '1', to_import: '3' });
    expect(by.get('medication')).toMatchObject({ source_rows: '3', current_per_source: '1', to_import: '3' });
    expect(by.get('encounter_allergy')).toMatchObject({ source_rows: '1', current_per_source: '0' });
    expect(by.get('encounter_medication')).toMatchObject({ source_rows: '1', current_per_source: '0' });

    const finding = (prefix: string): Row | undefined =>
      (findings ?? []).find((row) => String(row['finding']).startsWith(prefix));
    expect(finding('allergy: legacy row also on a hospital list')).toMatchObject({ rows: '1', conflicting: '1' });
    expect(finding('medication: legacy active also active on a hospital list')).toMatchObject({ rows: '1', conflicting: '1' });
    expect(finding('medication: legacy status active but end_date passed')).toMatchObject({ rows: '1' });
    expect(finding('allergy: documented in a legacy encounter only')).toMatchObject({ rows: '1' });

    const ledger = await db.owner.query('SELECT 1 FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]);
    expect(ledger.rowCount).toBe(0);
  });

  it('import: one ledger row per legacy source row, classified conservatively, hospital never guessed', async () => {
    await run('import.sql');
    const rows = await db.owner.query<{
      source_id: string;
      category: string;
      current_per_source: boolean;
      verification_status: string;
      source_hospital_id: string | null;
      source_status: string;
      original: Record<string, unknown>;
      import_batch: string;
    }>('SELECT * FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]);
    expect(rows.rowCount).toBe(8);
    const of = new Map(rows.rows.map((row) => [row.source_id, row]));

    for (const row of rows.rows) {
      expect(row.verification_status).toBe('unverified_legacy');
      expect(row.source_hospital_id).toBeNull();
      expect(row.import_batch).toBe(`e2e-${world.tag}`);
    }
    expect(of.get(ids.penicillin)).toMatchObject({ category: 'allergy', current_per_source: true, source_status: 'on_file' });
    expect(of.get(ids.penicillin)?.original).toMatchObject({
      allergen: 'Penicillin',
      severity: 'severe',
      notes: 'from paper chart',
      recorded_at: '2019-03-01T08:00:00',
    });
    expect(of.get(ids.removed)).toMatchObject({ current_per_source: false, source_status: 'deleted' });
    expect(of.get(ids.current)).toMatchObject({ category: 'medication', current_per_source: true, source_status: 'active' });
    expect(of.get(ids.ended)).toMatchObject({ current_per_source: false, source_status: 'active' });
    expect(of.get(ids.completed)).toMatchObject({ current_per_source: false, source_status: 'completed' });
    expect(of.get(ids.encounterAllergy)).toMatchObject({ category: 'encounter_allergy', current_per_source: false });
    expect(of.get(ids.encounterMedication)).toMatchObject({ category: 'encounter_medication', current_per_source: false });
    // Attributed (hospital) rows are not legacy and are not imported.
    expect(of.has(ids.scopedAllergy)).toBe(false);
    expect(of.has(ids.scopedMedication)).toBe(false);

    // Idempotent: a second run adds nothing.
    await run('import.sql');
    const again = await db.owner.query('SELECT 1 FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]);
    expect(again.rowCount).toBe(8);

    // No source row was modified (updated_at included).
    expect(await sourceFingerprint()).toBe(before);
  });

  it('verify: source count = imported count and the checksums agree', async () => {
    const [report] = await run('verify.sql');
    expect(report).toHaveLength(4);
    const counts: Record<string, string> = { allergy: '3', medication: '3', encounter_allergy: '1', encounter_medication: '1' };
    for (const row of report ?? []) {
      expect(row, String(row['category'])).toMatchObject({
        source_rows: counts[String(row['category'])],
        imported_rows: counts[String(row['category'])],
        missing: '0',
        drifted: '0',
        ok: true,
      });
      expect(row['source_checksum']).toBe(row['imported_checksum']);
    }
  });

  it('verify: detects a source edited after the import, while the ledger keeps the original', async () => {
    await db.owner.query(`UPDATE patient_allergies SET reaction = 'Edited later' WHERE id = $1`, [ids.latex]);
    const [report] = await run('verify.sql');
    const allergy = (report ?? []).find((row) => row['category'] === 'allergy');
    expect(allergy).toMatchObject({ drifted: '1', ok: false });
    expect(allergy?.['source_checksum']).not.toBe(allergy?.['imported_checksum']);
    const kept = await db.owner.query<{ reaction: string }>(
      `SELECT original ->> 'reaction' AS reaction FROM legacy_clinical_entries WHERE source_id = $1`,
      [ids.latex],
    );
    expect(kept.rows[0]?.reaction).toBe('Rash');
  });

  it('keeps the ledger append-only and out of the runtime role’s reach', async () => {
    await expect(
      db.owner.query(`UPDATE legacy_clinical_entries SET source_status = 'x' WHERE patient_id = $1`, [world.patient]),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.owner.query('DELETE FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]),
    ).rejects.toThrow(/append-only/);

    for (const scope of ['system', 'hospital']) {
      const seen = await db.as({ scope, hospitalId: world.hospitals[0] ?? '' }, async (client) =>
        client.query('SELECT 1 FROM legacy_clinical_entries WHERE patient_id = $1', [world.patient]),
      );
      expect(seen.rowCount).toBe(0);
    }
    await expect(
      db.as({ scope: 'system' }, async (client) =>
        client.query(
          `INSERT INTO legacy_clinical_entries (category, source_table, source_id, patient_id, current_per_source,
                                                original, original_checksum, import_batch)
           VALUES ('allergy', 'patient_allergies', $1, $2, true, '{}'::jsonb, md5('{}'), 'forged')`,
          [randomUUID(), world.patient],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.as({ scope: 'system' }, async (client) => client.query('SELECT * FROM legacy_clinical_source_rows(NULL)')),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
