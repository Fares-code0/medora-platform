/**
 * D-12 / owner decision 5 — legacy import VALIDATION and DRY RUN, on synthetic
 * data in a disposable database only (never a real source).
 *
 *  - every reason code of the rules catalogue is produced by at least one row,
 *    and each row gets exactly the disposition its codes imply;
 *  - the dry run (`buildReport`, the engine of `npm run legacy:dry-run`) makes
 *    ZERO persistent changes: row fingerprints of every table it reads and a
 *    catalogue fingerprint are identical before and after, no transaction id is
 *    assigned, and a write attempted in the same read-only mode is refused
 *    (25006). Negative control: the fingerprint DOES change after a real write;
 *  - the import copies only eligible rows, is idempotent, never writes the
 *    active allergy/medication tables, and never marks anything verified.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  assertAcknowledged,
  buildReport,
  type DryRunReport,
  parseArgs,
  renderMarkdown,
  RULES,
} from '../prisma/backfill/legacy-clinical/dry-run-report';
import {
  type ClinicalDb,
  type ClinicalWorld,
  dropClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';

const sql = (name: string): string =>
  readFileSync(join(__dirname, '../prisma/backfill/legacy-clinical', name), 'utf8');

let db: ClinicalDb;
let world: ClinicalWorld;
let owner: Client;
const tag = randomUUID().slice(0, 8);
const id = {
  p: '',
  deletedPatient: randomUUID(),
  dupA: randomUUID(),
  dupB: randomUUID(),
  orphan: randomUUID(),
  rec: randomUUID(),
  recDeleted: randomUUID(),
};
const row = (): string => randomUUID();
const a = {
  sev1: row(),
  sev2: row(),
  dupA: row(),
  dupB: row(),
  latexA: row(),
  latexB: row(),
  removed: row(),
  multi: row(),
  blank: row(),
  noReaction: row(),
  clean: row(),
  deletedPat: row(),
  orphan: row(),
  dupPatA: row(),
  dupPatB: row(),
  hospital: row(),
};
const m = {
  conflict: row(),
  ended: row(),
  status: row(),
  range: row(),
  noName: row(),
  noDose: row(),
  noFreq: row(),
  asaA: row(),
  asaB: row(),
  insA: row(),
  insB: row(),
  hospConflict: row(),
  hospStatus: row(),
};
const e = { allergy: row(), medication: row(), deletedParent: row() };

let patientIds: string[] = [];

/** md5 over every row of the tables the dry run reads, for the suite's patients only. */
async function rowFingerprint(): Promise<string> {
  const parts: string[] = [];
  for (const [table, column] of [
    ['patients', 'id'],
    ['patient_allergies', 'patient_id'],
    ['patient_medications', 'patient_id'],
    ['medical_records', 'patient_id'],
    ['prescriptions', 'patient_id'],
    ['legacy_clinical_entries', 'patient_id'],
  ] as const) {
    const result = await owner.query<{ f: string }>(
      `SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS f FROM ${table} t WHERE ${column} = ANY($1::uuid[])`,
      [patientIds],
    );
    parts.push(`${table}:${result.rows[0]?.f ?? ''}`);
  }
  const children = await owner.query<{ f: string }>(
    `SELECT md5(COALESCE(string_agg(t.x, '|' ORDER BY t.x), '')) AS f FROM (
       SELECT ra::text AS x FROM record_allergies ra JOIN medical_records r ON r.id = ra.record_id WHERE r.patient_id = ANY($1::uuid[])
       UNION ALL SELECT rm::text FROM record_medications rm JOIN medical_records r ON r.id = rm.record_id WHERE r.patient_id = ANY($1::uuid[])) t`,
    [patientIds],
  );
  return [...parts, `children:${children.rows[0]?.f ?? ''}`].join(',');
}

/** md5 over the public/app_rls catalogue: relations, columns, indexes, triggers, policies, functions. */
async function catalogFingerprint(): Promise<string> {
  const result = await owner.query<{ f: string }>(`
    SELECT md5(string_agg(x, '|' ORDER BY x)) AS f FROM (
      SELECT 'rel:' || n.nspname || '.' || c.relname || ':' || c.relkind::text || ':' || c.relrowsecurity::text AS x
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'app_rls')
      UNION ALL SELECT 'col:' || attrelid::regclass::text || '.' || attname || ':' || atttypid::regtype::text || attnotnull::text
        FROM pg_attribute WHERE attrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AND attnum > 0 AND NOT attisdropped
      UNION ALL SELECT 'fn:' || p.oid::regprocedure::text || ':' || md5(p.prosrc) || p.prosecdef::text
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'app_rls')
      UNION ALL SELECT 'trg:' || tgrelid::regclass::text || '.' || tgname || ':' || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
      UNION ALL SELECT 'pol:' || polrelid::regclass::text || '.' || polname || ':' || md5(COALESCE(pg_get_expr(polqual, polrelid), '') || COALESCE(pg_get_expr(polwithcheck, polrelid), '')) FROM pg_policy
      UNION ALL SELECT 'idx:' || indexrelid::regclass::text || ':' || indisvalid::text FROM pg_index WHERE indrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
    ) s`);
  return result.rows[0]?.f ?? '';
}

interface Validated {
  source_id: string;
  disposition: string;
  reason_codes: string[];
}
async function validated(): Promise<Map<string, Validated>> {
  const result = await owner.query<Validated>(
    'SELECT source_id, disposition, reason_codes FROM legacy_clinical_validated_rows($1::uuid[])',
    [patientIds],
  );
  return new Map(result.rows.map((r) => [r.source_id, r]));
}

const allCodes = (report: DryRunReport): Set<string> =>
  new Set(
    [
      ...report.rejected.byCode,
      ...report.duplicates,
      ...report.missingPatientMappings,
      ...report.validationFailures,
      ...report.potentialConflicts,
      ...report.informational,
    ].map((s) => s.code),
  );

beforeAll(async () => {
  db = await openClinicalDb('ld');
  owner = db.owner;
  world = await seedClinicalWorld(owner, 1, [0]);
  id.p = world.patient;
  const hospital = world.hospitals[0];
  const hmr = world.records[0];
  const doctor = world.doctors[0]?.id;
  await owner.query(`UPDATE patients SET full_name = $2 WHERE id = $1`, [
    id.p,
    `Probe Main ${tag}`,
  ]);
  const addPatient = async (patient: string, name: string, deleted: boolean): Promise<void> => {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at, deleted_at)
       VALUES ($1, $2, $3, $4, '1970-02-02', 'male', 'A+', '+1 555 000 0102', now(), $5)`,
      [
        patient,
        `PT-LD${patient.slice(0, 6)}`,
        `MRN-LD-${patient.slice(0, 8)}`,
        name,
        deleted ? new Date() : null,
      ],
    );
  };
  await addPatient(id.deletedPatient, `Probe Deleted ${tag}`, true);
  await addPatient(id.dupA, `Probe Twin ${tag}`, false);
  await addPatient(id.dupB, `probe  twin ${tag}`, false);
  patientIds = [id.p, id.deletedPatient, id.dupA, id.dupB, id.orphan];

  const allergy = async (
    rowId: string,
    patient: string,
    allergen: string,
    severity: string,
    reaction: string,
    deletedAt: string | null = null,
  ): Promise<void> => {
    await owner.query(
      `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, recorded_at, created_at, updated_at, deleted_at)
       VALUES ($1, $2, $3, $4, $5, '2019-03-01 08:00+00', '2019-03-01 08:00+00', '2019-03-01 08:00+00', $6)`,
      [rowId, patient, allergen, severity, reaction, deletedAt],
    );
  };
  await allergy(a.sev1, id.p, 'Penicillin', 'severe', 'Anaphylaxis');
  await allergy(a.dupA, id.p, 'Cephalexin', 'mild', 'Rash');
  await allergy(a.dupB, id.p, 'cephalexin ', 'mild', 'Rash');
  await allergy(a.latexA, id.p, 'Latex', 'mild', 'Rash');
  await allergy(a.latexB, id.p, 'LATEX', 'moderate', 'Rash');
  await allergy(a.removed, id.p, 'Sulfa', 'moderate', 'Hives', '2021-01-01 00:00+00');
  await allergy(a.multi, id.p, 'Peanut, tree nuts', 'severe', 'Swelling');
  await allergy(a.blank, id.p, '   ', 'mild', 'Rash');
  await allergy(a.noReaction, id.p, 'Dust', 'mild', '');
  await allergy(a.clean, id.p, 'Shellfish', 'moderate', 'Hives');
  await allergy(a.deletedPat, id.deletedPatient, 'Egg', 'mild', 'Rash');
  await allergy(a.dupPatA, id.dupA, 'Bee venom', 'severe', 'Anaphylaxis');
  await allergy(a.dupPatB, id.dupB, 'Bee venom', 'severe', 'Anaphylaxis');
  // Hospital-attributed allergy of the same patient: severity and reaction differ from Penicillin.
  await owner.query(
    `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, 'penicillin ', 'moderate', 'Itching', $3, $4, now())`,
    [a.hospital, id.p, hospital, hmr],
  );
  // An orphan: the FK would refuse it, so the owner (a superuser, as in CI) bypasses FK triggers for this one insert.
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await allergy(a.orphan, id.orphan, 'Orphan allergen', 'mild', 'Rash');
  await owner.query('COMMIT');

  const med = async (
    rowId: string,
    name: string,
    dosage: string,
    frequency: string,
    start: string,
    end: string | null,
    status: string,
  ): Promise<void> => {
    await owner.query(
      `INSERT INTO patient_medications (id, patient_id, name, dosage, frequency, start_date, end_date, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [rowId, id.p, name, dosage, frequency, start, end, status],
    );
  };
  await med(m.conflict, 'Metformin', '500 mg', 'twice daily', '2020-01-01', null, 'active');
  await med(
    m.ended,
    'Amoxicillin',
    '250 mg',
    'three times daily',
    '2019-06-01',
    '2019-06-10',
    'active',
  );
  await med(m.status, 'Ibuprofen', '200 mg', 'as needed', '2018-02-01', '2018-02-07', 'completed');
  await med(m.noName, '', '5 mg', 'daily', '2020-01-01', null, 'active');
  await med(m.noDose, 'Atenolol', '', 'daily', '2020-01-01', null, 'active');
  await med(m.noFreq, 'Lisinopril', '10 mg', ' ', '2020-01-01', null, 'active');
  await med(m.asaA, 'Aspirin', '75 mg', 'daily', '2020-01-01', '2020-12-31', 'active');
  await med(m.asaB, 'aspirin', '75 mg', 'daily', '2020-06-01', '2020-12-31', 'active');
  await med(m.insA, 'Insulin', '10 u', 'daily', '2015-01-01', '2015-02-01', 'completed');
  await med(m.insB, 'INSULIN', '20 u', 'daily', '2016-01-01', '2016-02-01', 'completed');
  await owner.query(
    `INSERT INTO patient_medications (id, patient_id, name, dosage, frequency, start_date, status, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, 'METFORMIN', '850 mg', 'twice daily', '2025-01-01', 'active', $3, $4, now()),
            ($5, $2, 'Ibuprofen', '200 mg', 'as needed', '2025-01-01', 'active', $3, $4, now())`,
    [m.hospConflict, id.p, hospital, hmr, m.hospStatus],
  );

  const record = async (recordId: string, deleted: boolean): Promise<void> => {
    await owner.query(
      `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                    history_of_present_illness, physical_examination, updated_at, deleted_at)
       VALUES ($1, $2, $3, $4, '2019-03-01 09:00+00', 'Consult', 'cc', 'hpi', 'pe', now(), $5)`,
      [recordId, `MR-LD${recordId.slice(0, 8)}`, id.p, doctor, deleted ? new Date() : null],
    );
  };
  await record(id.rec, false);
  await record(id.recDeleted, true);
  await owner.query(
    `INSERT INTO record_allergies (id, record_id, allergen, severity, reaction, updated_at) VALUES ($1, $2, 'Walnut', 'severe', 'Swelling', now())`,
    [e.allergy, id.rec],
  );
  await owner.query(
    `INSERT INTO record_medications (id, record_id, name, dosage, frequency, status, updated_at) VALUES ($1, $2, 'Salbutamol', '100 mcg', 'as needed', 'active', now())`,
    [e.medication, id.rec],
  );
  await owner.query(
    `INSERT INTO record_allergies (id, record_id, allergen, severity, reaction, updated_at) VALUES ($1, $2, 'Kiwi', 'mild', 'Rash', now())`,
    [e.deletedParent, id.recDeleted],
  );
}, 120_000);

afterAll(async () => {
  if (db === undefined) return;
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query('DELETE FROM legacy_clinical_entries WHERE patient_id = ANY($1::uuid[])', [
    patientIds,
  ]);
  await owner.query('DELETE FROM patient_allergies WHERE patient_id = ANY($1::uuid[])', [
    patientIds,
  ]);
  await owner.query('DELETE FROM patient_medications WHERE patient_id = ANY($1::uuid[])', [
    patientIds,
  ]);
  await owner.query('DELETE FROM medical_records WHERE patient_id = ANY($1::uuid[])', [patientIds]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [
    [id.deletedPatient, id.dupA, id.dupB],
  ]);
  await owner.query('COMMIT');
  if (world !== undefined) await dropClinicalWorld(owner, world);
  await db.close();
}, 120_000);

describe('legacy import validation — reason codes on synthetic data', () => {
  it('assigns every code of the catalogue, and the right disposition to each row', async () => {
    const rows = await validated();
    const codes = (rowId: string): string[] => rows.get(rowId)?.reason_codes ?? ['<absent>'];
    const disposition = (rowId: string): string | undefined => rows.get(rowId)?.disposition;

    // rejected
    expect(codes(a.orphan)).toContain('PATIENT_MISSING');
    expect(codes(a.blank)).toContain('NAME_MISSING');
    expect(codes(m.noName)).toContain('NAME_MISSING');
    for (const r of [a.orphan, a.blank, m.noName]) expect(disposition(r), r).toBe('rejected');
    // held
    expect(codes(a.deletedPat)).toContain('PATIENT_SOFT_DELETED');
    expect(codes(e.deletedParent)).toContain('ENCOUNTER_RECORD_DELETED');
    expect(codes(a.multi)).toContain('NAME_MULTI_ITEM');
    expect(codes(a.noReaction)).toContain('REACTION_MISSING');
    expect(codes(m.noDose)).toContain('DOSAGE_MISSING');
    expect(codes(m.noFreq)).toContain('FREQUENCY_MISSING');
    for (const r of [a.deletedPat, e.deletedParent, a.multi, a.noReaction, m.noDose, m.noFreq])
      expect(disposition(r), r).toBe('held');
    // eligible, with warnings
    expect(codes(a.removed)).toContain('SOURCE_SOFT_DELETED');
    expect(codes(m.ended)).toContain('ACTIVE_BUT_ENDED');
    expect(codes(a.dupPatA)).toContain('PATIENT_POSSIBLE_DUPLICATE');
    expect(codes(a.dupPatB)).toContain('PATIENT_POSSIBLE_DUPLICATE');
    expect(codes(a.dupA)).toContain('DUPLICATE_LEGACY');
    expect(codes(a.dupB)).toContain('DUPLICATE_LEGACY');
    expect(codes(a.latexA)).toContain('DUPLICATE_LEGACY_CONFLICT');
    expect(codes(m.insA)).toContain('DUPLICATE_LEGACY_CONFLICT');
    expect(codes(a.sev1)).toEqual(
      expect.arrayContaining(['CONFLICT_ALLERGY_SEVERITY', 'CONFLICT_ALLERGY_REACTION']),
    );
    expect(codes(m.conflict)).toEqual(
      expect.arrayContaining(['CONFLICT_MED_DOSE_OR_FREQUENCY', 'OVERLAP_MED_PERIOD']),
    );
    expect(codes(m.status)).toContain('CONFLICT_MED_STATUS');
    expect(codes(m.asaA)).toEqual(
      expect.arrayContaining(['DUPLICATE_LEGACY', 'OVERLAP_MED_PERIOD']),
    );
    expect(codes(e.allergy)).toContain('ENCOUNTER_ONLY_ALLERGY');
    for (const r of [
      a.removed,
      m.ended,
      a.dupA,
      a.latexA,
      a.sev1,
      m.conflict,
      m.status,
      m.asaA,
      e.allergy,
      e.medication,
      a.clean,
      a.dupPatA,
    ]) {
      expect(disposition(r), r).toBe('eligible');
    }
    expect(codes(a.clean)).toEqual([]);
    // Hospital-attributed rows are not legacy source rows at all.
    expect(rows.has(a.hospital)).toBe(false);
    expect(rows.has(m.hospConflict)).toBe(false);
  });

  it('the report lists every catalogue code, with counts and ids but no clinical values', async () => {
    const report = await buildReport(owner, { patientIds, label: 'synthetic test data' });
    // DATE_RANGE_INVALID cannot occur while patient_medications_end_after_start holds; it is exercised separately below.
    expect(allCodes(report)).toEqual(
      new Set(RULES.map((r) => r.code).filter((code) => code !== 'DATE_RANGE_INVALID')),
    );
    expect(report.rejected.rows).toBe(3);
    expect(report.held.rows).toBe(6);
    expect(report.missingPatientMappings.map((s) => s.code).sort()).toEqual([
      'PATIENT_MISSING',
      'PATIENT_SOFT_DELETED',
    ]);
    const markdown = renderMarkdown(report);
    for (const heading of [
      '## 1. Eligible records',
      '## 2. Rejected records',
      '## 3. Duplicates',
      '## 4. Missing patient mappings',
      '## 5. Validation failures',
      '## 6. Potential conflicts',
    ]) {
      expect(markdown).toContain(heading);
    }
    const json = JSON.stringify(report);
    for (const secret of [
      'Penicillin',
      'Metformin',
      'Anaphylaxis',
      'Peanut',
      `Probe Main ${tag}`,
    ]) {
      expect(json).not.toContain(secret);
      expect(markdown).not.toContain(secret);
    }
    expect(report.safety).toEqual({
      transactionReadOnly: true,
      transactionIdAssigned: false,
      rolledBack: true,
    });
    // eligible + held + rejected = every legacy source row of the suite
    const total = report.eligible.reduce((sum, c) => sum + c.sourceRows, 0);
    expect(total).toBe((await validated()).size);
  });

  it('DATE_RANGE_INVALID: rejected when the CHECK that normally prevents it is absent (e.g. data restored from before it)', async () => {
    // One transaction: drop the constraint, insert the impossible row, validate, roll everything back.
    await owner.query('BEGIN');
    try {
      await owner.query("SET LOCAL lock_timeout = '10s'");
      await owner.query(
        'ALTER TABLE patient_medications DROP CONSTRAINT patient_medications_end_after_start',
      );
      const bad = row();
      await owner.query(
        `INSERT INTO patient_medications (id, patient_id, name, dosage, frequency, start_date, end_date, status, updated_at)
         VALUES ($1, $2, 'Warfarin', '5 mg', 'daily', '2020-05-10', '2020-05-01', 'active', now())`,
        [bad, id.p],
      );
      const found = await owner.query<{ disposition: string; reason_codes: string[] }>(
        'SELECT disposition, reason_codes FROM legacy_clinical_validated_rows($1::uuid[]) WHERE source_id = $2',
        [patientIds, bad],
      );
      expect(found.rows[0]?.disposition).toBe('rejected');
      expect(found.rows[0]?.reason_codes).toContain('DATE_RANGE_INVALID');
    } finally {
      await owner.query('ROLLBACK');
    }
    const restored = await owner.query(
      "SELECT 1 FROM pg_constraint WHERE conname = 'patient_medications_end_after_start'",
    );
    expect(restored.rowCount).toBe(1);
  });

  it('every condition the schema prevents is really prevented (so no code is needed for it)', async () => {
    const result = await owner.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      `SELECT table_name, column_name, is_nullable, data_type FROM information_schema.columns
        WHERE (table_name, column_name) IN (('patient_medications','status'),('patient_medications','start_date'),('patient_allergies','severity'),
              ('record_medications','status'),('patient_allergies','patient_id'),('patient_medications','patient_id'))`,
    );
    expect(result.rowCount).toBe(6);
    for (const column of result.rows)
      expect(column.is_nullable, `${column.table_name}.${column.column_name}`).toBe('NO');
    const types = new Map(
      result.rows.map((c) => [`${c.table_name}.${c.column_name}`, c.data_type]),
    );
    expect(types.get('patient_medications.start_date')).toBe('date');
    expect(types.get('patient_medications.status')).toBe('USER-DEFINED');
  });
});

describe('legacy dry run — zero persistent changes', () => {
  it('leaves row and catalogue fingerprints identical, in every output format', async () => {
    const rowsBefore = await rowFingerprint();
    const catalogBefore = await catalogFingerprint();
    const xidBefore = await owner.query<{ x: string }>(
      'SELECT pg_current_xact_id_if_assigned()::text AS x',
    );
    expect(xidBefore.rows[0]?.x).toBeNull();

    const first = await buildReport(owner, { patientIds });
    renderMarkdown(first);
    const all = await buildReport(owner, {}); // every patient of the database, also read-only
    expect(all.safety.transactionIdAssigned).toBe(false);

    expect(await rowFingerprint()).toBe(rowsBefore);
    expect(await catalogFingerprint()).toBe(catalogBefore);
    const ledger = await owner.query(
      'SELECT 1 FROM legacy_clinical_entries WHERE patient_id = ANY($1::uuid[])',
      [patientIds],
    );
    expect(ledger.rowCount).toBe(0);
    // the connection is not left in a transaction
    const state = await owner.query<{ s: string }>('SELECT current_setting($1) AS s', [
      'transaction_read_only',
    ]);
    expect(state.rows[0]?.s).toBe('off');
  });

  it('negative controls: a write in a read-only transaction is refused (25006), and the fingerprint is sensitive to a real write', async () => {
    await owner.query('BEGIN READ ONLY');
    await expect(
      owner.query(
        `INSERT INTO legacy_clinical_entries (category, source_table, source_id, patient_id, current_per_source, original, original_checksum, import_batch)
                   VALUES ('allergy', 'patient_allergies', $1, $2, true, '{}'::jsonb, md5('{}'), 'x')`,
        [randomUUID(), id.p],
      ),
    ).rejects.toMatchObject({ code: '25006' });
    await owner.query('ROLLBACK');

    const before = await rowFingerprint();
    const catalogBefore = await catalogFingerprint();
    const probe = row();
    await owner.query(`UPDATE patient_allergies SET reaction = 'Rash ' WHERE id = $1`, [a.clean]);
    expect(await rowFingerprint()).not.toBe(before);
    await owner.query(`UPDATE patient_allergies SET reaction = 'Hives' WHERE id = $1`, [a.clean]);
    await owner.query('CREATE TABLE public.lid_probe (x int)');
    expect(await catalogFingerprint()).not.toBe(catalogBefore);
    await owner.query('DROP TABLE public.lid_probe');
    expect(await catalogFingerprint()).toBe(catalogBefore);
    expect(probe).toBeTruthy();
  });

  it('the report refuses to run without acknowledgement, and in production without an authorisation reference', () => {
    expect(() => assertAcknowledged({})).toThrow(/MEDORA_LEGACY_DRY_RUN=read-only/);
    expect(assertAcknowledged({ MEDORA_LEGACY_DRY_RUN: 'read-only' })).toBeNull();
    expect(() =>
      assertAcknowledged({ MEDORA_LEGACY_DRY_RUN: 'read-only', NODE_ENV: 'production' }),
    ).toThrow(/authorisation reference/);
    expect(
      assertAcknowledged({
        MEDORA_LEGACY_DRY_RUN: 'read-only',
        NODE_ENV: 'production',
        MEDORA_LEGACY_DRY_RUN_AUTHORIZED: 'OWNER-1',
      }),
    ).toBe('OWNER-1');
    expect(parseArgs(['--format', 'json', '--max-ids', '5'])).toMatchObject({
      format: 'json',
      maxIds: 5,
    });
    expect(() => parseArgs(['--patient-ids', 'not-a-uuid'])).toThrow(/not a uuid/);
    expect(() => parseArgs(['--format', 'xml'])).toThrow();
  });

  it('the scripts themselves contain no write statement outside the ledger insert', () => {
    expect(sql('dry-run.sql')).toMatch(/BEGIN READ ONLY;[\s\S]*ROLLBACK;/);
    expect(sql('verify.sql')).toMatch(/BEGIN READ ONLY;[\s\S]*ROLLBACK;/);
    const writes =
      sql('import.sql').match(/\b(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE)\s+[\w.]+/gi) ?? [];
    expect(writes).toEqual(['INSERT INTO public.legacy_clinical_entries']);
  });
});

describe('legacy import — eligible rows only, idempotent, never touches the active lists', () => {
  it('imports exactly the eligible rows, once, and marks nothing verified or newly current', async () => {
    const before = await rowFingerprint();
    const sourceOnly = async (): Promise<string> =>
      (
        await owner.query<{ f: string }>(
          `SELECT md5(string_agg(t.x, '|' ORDER BY t.x)) AS f FROM (
             SELECT a::text AS x FROM patient_allergies a WHERE patient_id = ANY($1::uuid[])
             UNION ALL SELECT m::text FROM patient_medications m WHERE patient_id = ANY($1::uuid[])
             UNION ALL SELECT ra::text FROM record_allergies ra JOIN medical_records r ON r.id = ra.record_id WHERE r.patient_id = ANY($1::uuid[])
             UNION ALL SELECT rm::text FROM record_medications rm JOIN medical_records r ON r.id = rm.record_id WHERE r.patient_id = ANY($1::uuid[])) t`,
          [patientIds],
        )
      ).rows[0]?.f ?? '';
    const sourceBefore = await sourceOnly();
    expect(before).not.toBe('');

    // Disposable database only: the operator script, narrowed to this suite's patients.
    await owner.query(`SET medora.legacy_patient_ids = '{${patientIds.join(',')}}'`);
    await owner.query(`SET medora.legacy_import_batch = 'e2e-ld-${tag}'`);
    await owner.query(sql('import.sql'));
    await owner.query(sql('import.sql')); // idempotent
    await owner.query('RESET medora.legacy_patient_ids');
    await owner.query('RESET medora.legacy_import_batch');

    const rows = await validated();
    const eligible = [...rows.values()]
      .filter((r) => r.disposition === 'eligible')
      .map((r) => r.source_id)
      .sort();
    const ledger = await owner.query<{
      source_id: string;
      verification_status: string;
      current_per_source: boolean;
      source_hospital_id: string | null;
    }>(
      'SELECT source_id, verification_status, current_per_source, source_hospital_id FROM legacy_clinical_entries WHERE patient_id = ANY($1::uuid[])',
      [patientIds],
    );
    expect(ledger.rows.map((r) => r.source_id).sort()).toEqual(eligible);
    expect(eligible.length).toBeGreaterThan(10);
    for (const r of ledger.rows) {
      expect(r.verification_status).toBe('unverified_legacy');
      expect(r.source_hospital_id).toBeNull();
    }
    const byId = new Map(ledger.rows.map((r) => [r.source_id, r]));
    expect(byId.get(m.ended)?.current_per_source).toBe(false); // active-but-ended is NOT current
    expect(byId.get(a.removed)?.current_per_source).toBe(false);
    expect(byId.get(e.allergy)?.current_per_source).toBe(false);
    for (const held of [a.multi, a.blank, a.orphan, a.deletedPat, m.noDose])
      expect(byId.has(held), held).toBe(false);

    // The active allergy/medication tables and every other source row are byte-identical.
    expect(await sourceOnly()).toBe(sourceBefore);
  });

  it('verify reports the held/rejected rows as excluded, not missing', async () => {
    await owner.query(`SET medora.legacy_patient_ids = '{${patientIds.join(',')}}'`);
    const results = (await owner.query(sql('verify.sql'))) as unknown as {
      command: string;
      rows: Record<string, unknown>[];
    }[];
    await owner.query('RESET medora.legacy_patient_ids');
    const report = results.find((r) => r.command === 'SELECT')?.rows ?? [];
    expect(report.every((r) => r['ok'] === true && r['missing'] === '0')).toBe(true);
    expect(report.reduce((sum, r) => sum + Number(r['excluded_by_rule']), 0)).toBe(9);
  });
});
