/**
 * #84 (migration 20261208100000_patient_scope_clinical_read_deny): under scope
 * `patient` the database admits only what the approved patient features read.
 *
 * Every assertion under test runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) over a `pg` pool, with the signed tenant context set
 * transaction-locally exactly as `TenantContextAdapter` sets it. Fixtures are
 * written by the owner; every probe runs in a transaction that is always rolled
 * back. It runs in its own throwaway database (test/support/isolated-database.ts).
 *
 *  - every denied table and child: a patient-scope SELECT returns zero rows,
 *    UPDATE/DELETE ... RETURNING reveals nothing, while the system scope still
 *    sees the row (so zero is not vacuous);
 *  - the permissive `_read` path denies on its own: with every RESTRICTIVE
 *    `_deny_patient_scope` policy dropped (inside a rolled-back owner
 *    transaction) the patient still reads nothing;
 *  - the allowed tables: own rows visible, another patient's invisible;
 *  - NULL-hospital rows: lab_orders denied, appointments admitted (matches the
 *    application);
 *  - lab orders (#236, migration 20261231030200): the table is denied, and the
 *    view `patient_lab_order_status` gives the patient the status columns only;
 *  - `conversations_read` and `app_rls.clinical_visible` are unchanged;
 *  - the rollback file restores the previous catalog exactly, and re-applying
 *    the migration restores this one.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';
import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
// The suite runs in a throwaway database of its own (created in beforeAll):
// the "every RESTRICTIVE deny policy dropped" case and the rollback case run
// DDL (ACCESS EXCLUSIVE on 31+ tables) that, on the shared medora_test, can
// deadlock with other spec files' multi-table writes. Locks never cross
// databases. A deterministic up-front LOCK TABLE cannot fix that: LOCK takes
// its tables one by one, so it can still hold one while waiting for another
// that a concurrent writer holds and, in turn, waits to cross.
let isolated: IsolatedDatabase | undefined;
let OWNER_URL = SHARED_URL;
const ROLE = 'medora_rls_pd_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 10);

interface Context {
  readonly scope?: string;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}

interface Outcome {
  /** `ok`, or a SQLSTATE. */
  readonly code: string;
  readonly rows: number;
}

let owner: Client;
let pool: Pool;

const id = {
  hospitalA: randomUUID(),
  hospitalB: randomUUID(),
  patientA: randomUUID(),
  patientA2: randomUUID(),
  patientSpare: randomUUID(),
  patientB: randomUUID(),
  hmrA: randomUUID(),
  hmrA2: randomUUID(),
  hmrB: randomUUID(),
  hmrSpare: randomUUID(),
  docUser: randomUUID(),
  doctor: randomUUID(),
  employment: randomUUID(),
  patientUser: randomUUID(),
  patientUser2: randomUUID(),
  requesterB: randomUUID(),
  approverA: randomUUID(),
  file: [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()],
  provider: randomUUID(),
  cancelledApt: randomUUID(),
};
const ref: {
  visitType: string;
  medication: string;
  labTest: string;
  icd: string[];
  condition: string[];
} = { visitType: '', medication: '', labTest: '', icd: [], condition: [] };

const patientCtx: Context = { scope: 'patient', patientId: id.patientA, userId: id.patientUser };
const otherPatientCtx: Context = {
  scope: 'patient',
  patientId: id.patientA2,
  userId: id.patientUser2,
};
const staffA: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.docUser };

// ── Probes ───────────────────────────────────────────────────────────────

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

type Query = (
  sql: string,
  params?: unknown[],
) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;

/**
 * D-01: the application's signed context statement (test/support/context-key.ts),
 * as the adapter sends it. An empty context sends nothing (no context at all).
 */
async function setContext(
  run: (sql: string, params?: unknown[]) => Promise<unknown>,
  context: Context,
): Promise<void> {
  if (context.scope === undefined) return;
  const signed = contextStatement({
    scope: context.scope as TenantScope,
    hospitalId: context.hospitalId,
    userId: context.userId,
    patientId: context.patientId,
  });
  await run(signed.text, signed.values);
}

/** Runs `work` on the runtime role under `context`, always rolled back. */
async function probe<T>(context: Context, work: (query: Query) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setContext((sql, params) => client.query(sql, params), context);
    return await work((sql, params) => client.query(sql, params));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** One statement: `ok` with its row count, or the SQLSTATE of the refusal. */
async function attempt(context: Context, sql: string, params: unknown[] = []): Promise<Outcome> {
  return probe(context, async (query) => {
    try {
      const result = await query(sql, params);
      return { code: 'ok', rows: result.rowCount ?? 0 };
    } catch (error) {
      return { code: (error as { code?: string }).code ?? 'unknown', rows: 0 };
    }
  });
}

const NO_ROWS: Outcome = { code: 'ok', rows: 0 };
const ONE_ROW: Outcome = { code: 'ok', rows: 1 };

// ── Table catalogue ──────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Kind = 'parent' | 'child' | 'identity';

interface Table {
  readonly name: string;
  readonly kind: Kind;
  /** A fresh row (`fixture` is written by the owner, `probe` by the role under test). */
  readonly row: (variant: 'fixture' | 'probe', patientId: string) => Row;
  /** The columns that identify one row (a fixture's key is recorded after the insert). */
  readonly key: readonly string[];
}

const now = (): Date => new Date();
const future = (days: number): Date => new Date(Date.now() + days * 86_400_000);
const n = (): number => 1 + Math.floor(Math.random() * 30_000);
const word = (): string => `${TAG}-${randomUUID().slice(0, 8)}`;

/** The hospital-scope columns of a row of hospital A for `patientId`. */
function scoped(patientId: string): Row {
  return {
    patient_id: patientId,
    hospital_id: id.hospitalA,
    hospital_medical_record_id: patientId === id.patientA ? id.hmrA : id.hmrA2,
  };
}
const employed = (): Row => ({ doctor_employment_id: id.employment });

const parentId: Record<string, string> = {};

const TABLES: readonly Table[] = [
  // ── Clinical parents ──
  {
    name: 'appointments',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      public_id: `APT-${word()}`.slice(0, 20),
      doctor_id: id.doctor,
      visit_type_id: ref.visitType,
      starts_at: future(30),
      reason: 'rls probe',
      status: 'confirmed',
      updated_at: now(),
      ...scoped(p),
      ...employed(),
    }),
  },
  {
    name: 'medical_records',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      public_id: `MR-${word()}`.slice(0, 20),
      doctor_id: id.doctor,
      visit_date: now(),
      visit_type: 'consult',
      chief_complaint: 'x',
      history_of_present_illness: 'x',
      physical_examination: 'x',
      updated_at: now(),
      ...scoped(p),
      ...employed(),
    }),
  },
  {
    name: 'lab_orders',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      public_id: `LAB-${word()}`.slice(0, 20),
      test_id: ref.labTest,
      ordered_by: id.doctor,
      clinical_indication: 'x',
      updated_at: now(),
      ...scoped(p),
      ...employed(),
    }),
  },
  {
    name: 'prescriptions',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      public_id: `RX-${word()}`.slice(0, 20),
      medication_id: ref.medication,
      prescribing_doctor_id: id.doctor,
      strength: '1mg',
      dosage: '1',
      frequency: 'daily',
      route: 'Oral',
      duration_days: 5,
      quantity: 5,
      instructions: 'x',
      start_date: '2026-01-01',
      end_date: '2026-01-06',
      updated_at: now(),
      ...scoped(p),
      ...employed(),
    }),
  },
  {
    // A revoked assignment sits outside both live-uniqueness indexes.
    name: 'patient_doctor_assignments',
    kind: 'parent',
    key: ['id'],
    row: (v, p) => ({
      doctor_id: id.doctor,
      role: 'consulting',
      ...(v === 'fixture' ? { revoked_at: now() } : {}),
      ...scoped(p),
      ...employed(),
    }),
  },
  {
    name: 'hospital_medical_record_conditions',
    kind: 'parent',
    key: ['id'],
    row: (v, p) => ({
      condition_id: v === 'fixture' ? ref.condition[0] : ref.condition[1],
      hospital_id: id.hospitalA,
      patient_id: p,
      hospital_medical_record_id: p === id.patientA ? id.hmrA : id.hmrA2,
    }),
  },
  {
    name: 'patient_allergies',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      allergen: word(),
      severity: 'mild',
      reaction: 'x',
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_clinical_alerts',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({ severity: 'warning', message: word(), updated_at: now(), ...scoped(p) }),
  },
  {
    name: 'patient_documents',
    kind: 'parent',
    key: ['id'],
    row: (v, p) => ({
      name: word(),
      category: 'report',
      size_kb: 1,
      file_id: v === 'fixture' ? id.file[0] : id.file[1],
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_medical_history',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      kind: 'diagnosis',
      title: word(),
      occurred_on: '2025-01-01',
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_medications',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      name: word(),
      dosage: '1',
      frequency: 'daily',
      start_date: '2026-01-01',
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_notes',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      author_id: id.docUser,
      title: word(),
      body: 'x',
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_studies',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      modality: 'lab',
      category_label: 'x',
      name: word(),
      performed_on: '2026-01-01',
      status: 'completed',
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    name: 'patient_vital_signs',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      blood_pressure_systolic: 120,
      blood_pressure_diastolic: 80,
      heart_rate_bpm: 70,
      temperature_c: 36.6,
      respiratory_rate: 16,
      oxygen_saturation: 98,
      weight_kg: 70,
      height_cm: 170,
      updated_at: now(),
      ...scoped(p),
    }),
  },
  {
    // The spare patient has no HMR, so a staff probe row does not collide on (patient, hospital).
    name: 'hospital_medical_records',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({ patient_id: p, hospital_id: id.hospitalA, updated_at: now() }),
  },
  {
    name: 'queue_entries',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      ticket: randomUUID().slice(0, 9),
      patient_name: 'x',
      reason: 'x',
      estimated_minutes: 5,
      updated_at: now(),
      patient_id: p,
      hospital_id: id.hospitalA,
    }),
  },
  {
    name: 'waiting_room_entries',
    kind: 'parent',
    key: ['id'],
    row: (_v, p) => ({
      patient_name: 'x',
      area: 'x',
      updated_at: now(),
      patient_id: p,
      hospital_id: id.hospitalA,
    }),
  },
  // ── Clinical children ──
  child('record_allergies', 'medical_records', 'record_id', () => ({
    allergen: word(),
    severity: 'mild',
    reaction: 'x',
    updated_at: now(),
  })),
  child('record_attachments', 'medical_records', 'record_id', (v) => ({
    name: word(),
    kind: 'imaging',
    size_kb: 1,
    file_id: v === 'fixture' ? id.file[2] : id.file[3],
    updated_at: now(),
  })),
  child('record_diagnoses', 'medical_records', 'record_id', (v) => ({
    icd_code_id: v === 'fixture' ? ref.icd[0] : ref.icd[1],
  })),
  child('record_issue_reports', 'medical_records', 'record_id', () => ({
    description: 'x',
    updated_at: now(),
  })),
  child('record_medications', 'medical_records', 'record_id', () => ({
    name: word(),
    dosage: '1',
    frequency: 'daily',
    updated_at: now(),
  })),
  child('record_notes', 'medical_records', 'record_id', () => ({
    author_id: id.docUser,
    title: word(),
    body: 'x',
    updated_at: now(),
  })),
  child('record_timeline_events', 'medical_records', 'record_id', () => ({ kind: 'created' })),
  child('record_treatment_plan_items', 'medical_records', 'record_id', () => ({
    position: n(),
    text: word(),
    updated_at: now(),
  })),
  child('record_versions', 'medical_records', 'record_id', () => ({ version: n(), changes: '{}' })),
  child('lab_results', 'lab_orders', 'lab_order_id', () => ({
    analyte: word(),
    value_text: '1',
    unit: 'x',
    ref_text: 'x',
    updated_at: now(),
  })),
  child('lab_specimens', 'lab_orders', 'lab_order_id', () => ({
    type: 'Serum',
    container: 'x',
    collection_site: 'x',
    collected_by: 'x',
    collected_at: now(),
    volume: '1',
    updated_at: now(),
  })),
  child('lab_attachments', 'lab_orders', 'lab_order_id', (v) => ({
    name: word(),
    kind: 'report',
    size_kb: 1,
    file_id: v === 'fixture' ? id.file[4] : id.file[0],
    updated_at: now(),
  })),
  child('lab_timeline_events', 'lab_orders', 'lab_order_id', () => ({
    kind: 'ordered',
    actor: 'x',
  })),
  child('prescription_history_entries', 'prescriptions', 'prescription_id', () => ({
    occurred_on: '2026-01-01',
    event: 'x',
  })),
  child('prescription_notes', 'prescriptions', 'prescription_id', () => ({
    author_id: id.docUser,
    body: 'x',
    updated_at: now(),
  })),
  child('prescription_safety_warnings', 'prescriptions', 'prescription_id', () => ({
    kind: 'interaction',
    severity: 'info',
    title: word(),
    detail: 'x',
    updated_at: now(),
  })),
  child('prescription_timeline_events', 'prescriptions', 'prescription_id', () => ({
    kind: 'prescribed',
  })),
  child('appointment_events', 'appointments', 'appointment_id', () => ({ action: 'created' })),
  child('appointment_reschedule_proposals', 'appointments', 'appointment_id', () => ({
    slot_1: future(40),
    updated_at: now(),
  })),
  // ── Identity children of `patients` ──
  {
    name: 'patient_emergency_contacts',
    kind: 'identity',
    key: ['id'],
    row: (_v, p) => ({
      ...scoped(p), // the hospital that recorded it (ADR-065)
      name: word(),
      relationship: 'x',
      phone: '+1 555 000 0000',
      updated_at: now(),
    }),
  },
  {
    // An inactive row sits outside the one-active-per-patient index.
    name: 'patient_insurance',
    kind: 'identity',
    key: ['id'],
    row: (_v, p) => ({
      patient_id: p,
      provider_id: id.provider,
      policy_number: word(),
      is_active: false,
      updated_at: now(),
    }),
  },
  {
    name: 'patient_chronic_conditions',
    kind: 'identity',
    key: ['patient_id', 'condition_id'],
    row: (v, p) => ({
      patient_id: p,
      condition_id: v === 'fixture' ? ref.condition[2] : ref.condition[3],
    }),
  },
];

function child(
  name: string,
  parent: string,
  fk: string,
  columns: (v: 'fixture' | 'probe') => Row,
): Table {
  return {
    // `lab_specimens` is keyed by its order (one specimen per order).
    name,
    kind: 'child',
    key: name === 'lab_specimens' ? ['lab_order_id'] : ['id'],
    row: (v) => ({ [fk]: parentId[parent], ...columns(v) }),
  };
}

const byName = (name: string): Table => TABLES.find((t) => t.name === name) as Table;

function insertSql(table: string, row: Row): { sql: string; params: unknown[] } {
  const columns = Object.keys(row);
  return {
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${i + 1}`).join(', ')})`,
    params: columns.map((c) => row[c]),
  };
}

/** The key of every fixture row, by table. */
const keyOf: Record<string, Record<string, unknown>> = {};
/** Patient A2's own fixture rows (the tables a patient may read). */
const keyOfA2: Record<string, Record<string, unknown>> = {};
/** Patient A's legacy rows with no hospital (#17), by table. */
const nullHospital: Record<string, string> = {};
let rescheduleRequestId = '';

function where(
  table: Table,
  override?: Record<string, unknown>,
): { sql: string; params: unknown[] } {
  const key = override ?? keyOf[table.name] ?? {};
  const columns = Object.keys(key);
  return {
    sql: columns.map((c, i) => `${c} = $${i + 1}`).join(' AND '),
    params: columns.map((c) => key[c]),
  };
}

function select(table: Table): { sql: string; params: unknown[] } {
  const w = where(table);
  return { sql: `SELECT 1 FROM ${table.name} WHERE ${w.sql}`, params: w.params };
}

// ── Setup ────────────────────────────────────────────────────────────────

async function seedUser(userId: string, local: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Rls', 'Write', 'Rls Write', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = 'doctor'`,
    [
      userId,
      `usr_w_${local}_${userId.slice(0, 8)}`.slice(0, 40),
      `${local}.${userId.slice(0, 8)}@rls-write.e2e.test`,
    ],
  );
}

async function firstId(table: string): Promise<string> {
  const row = (
    await owner.query<{ id: string }>(`SELECT id FROM ${table} ORDER BY created_at, id LIMIT 1`)
  ).rows[0];
  if (row === undefined) throw new Error(`the seeded reference table ${table} is empty`);
  return row.id;
}

async function ownerInsert(table: Table, row: Row): Promise<Record<string, unknown>> {
  const statement = insertSql(table.name, row);
  const returning = table.key.join(', ');
  try {
    const result = await owner.query(`${statement.sql} RETURNING ${returning}`, statement.params);
    return result.rows[0] as Record<string, unknown>;
  } catch (error) {
    throw new Error(`fixture for ${table.name}: ${(error as Error).message}`);
  }
}

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'rlsdeny');
  OWNER_URL = isolated.url;
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const identity = await owner.query<{ db: string }>('SELECT current_database() AS db');
  if (identity.rows[0]?.db !== isolated.name) {
    throw new Error('Refusing to run: not connected to the isolated database.');
  }

  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(
    join(__dirname, '../prisma/roles/provision-runtime-role.sql'),
    'utf8',
  )
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  // D-01: the database enforces signed context, as production does.
  await installContextKey(owner);

  ref.visitType = await firstId('visit_types');
  ref.medication = await firstId('medications');
  ref.labTest = await firstId('lab_test_catalogue');
  ref.icd = (
    await owner.query<{ id: string }>('SELECT id FROM icd_codes ORDER BY code LIMIT 2')
  ).rows.map((r) => r.id);
  ref.condition = (
    await owner.query<{ id: string }>('SELECT id FROM chronic_conditions ORDER BY name LIMIT 4')
  ).rows.map((r) => r.id);
  if (ref.icd.length < 2 || ref.condition.length < 4)
    throw new Error('seeded reference data is missing');

  for (const [hospital, name] of [
    [id.hospitalA, 'A'],
    [id.hospitalB, 'B'],
  ] as const) {
    await owner.query(
      `INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`,
      [
        hospital,
        `hsp_w_${hospital.slice(0, 8)}`,
        `RLS Write Hospital ${name} ${hospital.slice(0, 8)}`,
      ],
    );
  }
  for (const [user, local] of [
    [id.docUser, 'doc'],
    [id.patientUser, 'pat'],
    [id.patientUser2, 'pat2'],
    [id.requesterB, 'reqb'],
    [id.approverA, 'appa'],
  ] as const) {
    await seedUser(user, local);
  }
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Dr Rls Write', 'General', $3, $4, '+1 555 000 0002', now())`,
    [id.doctor, id.docUser, `LIC-W-${TAG}`, `doctor.${TAG}@rls-write.e2e.test`],
  );
  await owner.query(
    `INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [id.employment, id.doctor, id.hospitalA],
  );
  for (const [patient, hospital, record, mrn] of [
    [id.patientA, id.hospitalA, id.hmrA, 'A'],
    [id.patientA2, id.hospitalA, id.hmrA2, 'A2'],
    [id.patientB, id.hospitalB, id.hmrB, 'B'],
    [id.patientSpare, null, null, 'S'],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       VALUES ($1, $2, $3, 'Rls Write Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
      [patient, `PT-W${patient.slice(0, 7)}`, `MRN-W-${mrn}${patient.slice(0, 6)}`],
    );
    if (hospital !== null) {
      await owner.query(
        `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
        [record, patient, hospital],
      );
    }
  }
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [id.hmrSpare, id.patientSpare, id.hospitalA],
  );
  await owner.query(
    `INSERT INTO insurance_providers (id, name, updated_at) VALUES ($1, $2, now())`,
    [id.provider, `RLS Write ${TAG}`],
  );
  for (const [index, file] of id.file.entries()) {
    await owner.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, hospital_id)
       VALUES ($1, $2, 'probe.pdf', 'application/pdf', 1024, $3, 'patient_document', $4)`,
      [file, `rls-write/${TAG}/${index}`, '0'.repeat(64), id.hospitalA],
    );
  }

  // One fixture row per table, for patient A at hospital A (parents first).
  for (const table of TABLES) {
    // Patient A's Hospital Medical Record at hospital A already exists (above).
    const key =
      table.name === 'hospital_medical_records'
        ? { id: id.hmrA }
        : await ownerInsert(table, table.row('fixture', id.patientA));
    keyOf[table.name] = key;
    if (table.kind === 'parent') parentId[table.name] = key['id'] as string;
  }
  // A staff-cancelled appointment of patient A (a doctor is recorded as canceller).
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason, status,
                               cancelled_reason, cancelled_by, updated_at, hospital_id, hospital_medical_record_id,
                               doctor_employment_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'rls probe', 'cancelled', 'Clinic cancelled', $7, now(), $8, $9, $10)`,
    [
      id.cancelledApt,
      `APT-C${TAG}`,
      id.patientA,
      id.doctor,
      ref.visitType,
      future(31),
      id.docUser,
      id.hospitalA,
      id.hmrA,
      id.employment,
    ],
  );
  // A second pending proposal's sibling, already declined (never `pending → expired`).
  await owner.query(
    `INSERT INTO appointment_reschedule_proposals (appointment_id, slot_1, status, updated_at) VALUES ($1, $2, 'declined', now())`,
    [parentId['appointments'], future(41)],
  );

  // ── #84 extra fixtures ──
  // Patient A2's own rows on the tables a patient may read.
  for (const name of ['appointments', 'lab_orders', 'patient_insurance']) {
    const row: Row = byName(name).row('fixture', id.patientA2);
    // The doctor cannot hold two appointments at once (appointments_no_overlap).
    if (name === 'appointments') row['starts_at'] = future(61);
    keyOfA2[name] = await ownerInsert(byName(name), row);
  }
  // Legacy rows of patient A with no hospital (#17).
  const bareAppointment: Row = {
    ...byName('appointments').row('fixture', id.patientA),
    starts_at: future(62),
    hospital_id: null,
    hospital_medical_record_id: null,
    doctor_employment_id: null,
  };
  nullHospital['appointments'] = (await ownerInsert(byName('appointments'), bareAppointment))['id'] as string;
  const bareLab: Row = {
    ...byName('lab_orders').row('fixture', id.patientA),
    hospital_id: null,
    hospital_medical_record_id: null,
    doctor_employment_id: null,
  };
  nullHospital['lab_orders'] = (await ownerInsert(byName('lab_orders'), bareLab))['id'] as string;
  // A reschedule request on patient A's appointment.
  const slot = (
    await owner.query<{ id: string }>(
      `INSERT INTO published_slots (hospital_id, doctor_employment_id, starts_at, duration_minutes)
       VALUES ($1, $2, $3, 30) RETURNING id`,
      [id.hospitalA, id.employment, future(50)],
    )
  ).rows[0] as { id: string };
  rescheduleRequestId = (
    await owner.query<{ id: string }>(
      `INSERT INTO appointment_reschedule_requests (appointment_id, hospital_id, doctor_employment_id, requested_slot_id, updated_at)
       VALUES ($1, $2, $3, $4, now()) RETURNING id`,
      [parentId['appointments'], id.hospitalA, id.employment, slot.id],
    )
  ).rows[0]?.id as string;

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
  // createIsolatedDatabase may first wait for the cluster-role lock (#257).
}, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) {
    await closeThenDrop(undefined, isolated);
    return;
  }
  const patients = [id.patientA, id.patientA2, id.patientB, id.patientSpare];
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM appointment_reschedule_requests WHERE hospital_id = $1', [id.hospitalA]);
  // Children cascade from their parents; the parents and identity children go by patient.
  const last = 'hospital_medical_records';
  const ordered = [...TABLES].reverse().filter((t) => t.kind !== 'child' && t.name !== last);
  for (const table of [...ordered, byName(last)]) {
    await owner.query(`DELETE FROM ${table.name} WHERE patient_id = ANY($1::uuid[])`, [patients]);
  }
  await owner.query('DELETE FROM published_slots WHERE hospital_id = $1', [id.hospitalA]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM files WHERE id = ANY($1::uuid[])', [id.file]);
  await owner.query('DELETE FROM insurance_providers WHERE id = $1', [id.provider]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [id.employment]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [id.doctor]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
    [id.docUser, id.patientUser, id.patientUser2, id.requesterB, id.approverA],
  ]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [
    [id.hospitalA, id.hospitalB],
  ]);
  await withRoleProvisioningLock(owner, async () => {
    await dropTestRole(owner, ROLE);
  });
  await closeThenDrop(owner, isolated);
});

// ── The suite ────────────────────────────────────────────────────────────

/** Tables a patient legitimately reads (own rows only). */
const ALLOWED = new Set([
  'appointments',
  'appointment_events',
  'appointment_reschedule_proposals',
  'patient_insurance',
]);
/** Not named by #84 either way: unchanged, reported to the owner. */
const UNCHANGED = new Set(['patient_emergency_contacts']);
const DENIED = TABLES.filter((t) => !ALLOWED.has(t.name) && !UNCHANGED.has(t.name));

const MIGRATION = '20261208100000_patient_scope_clinical_read_deny';
const MIGRATION_SQL = readFileSync(
  join(__dirname, '../prisma/migrations', MIGRATION, 'migration.sql'),
  'utf8',
);
const ROLLBACK_SQL = readFileSync(
  join(__dirname, '../prisma/rollbacks', `${MIGRATION}.down.sql`),
  'utf8',
);

/** The later migrations on the same tables, newest first: hospital isolation, then `lab_orders` (#236). */
const LATER_ROLLBACK_SQL = [
  '20270102100400_removal_keeps_critical_results',
  '20270102100300_legacy_record_decisions',
  '20270102100200_staff_conversation_patient_care',
  '20270102100100_assessed_risk_and_hospital_notes',
  '20261231100100_staff_conversation_hospital',
  '20261231100000_hospital_patient_isolation',
  '20261231090000_lab_order_isolation',
  '20261231030200_patient_lab_order_status_view',
].map((name) => readFileSync(join(__dirname, '../prisma/rollbacks', `${name}.down.sql`), 'utf8'));

/** The same file inside one rolled-back owner transaction: its own BEGIN/COMMIT removed. */
const withoutTransaction = (sql: string): string =>
  sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');

describe('the role under test is a real enforcement boundary', () => {
  it('is not a superuser, does not bypass RLS, and owns no table', async () => {
    const role = await probe(
      {},
      async (query) =>
        (
          await query(
            `SELECT r.rolsuper, r.rolbypassrls,
                  (SELECT count(*) FROM pg_tables WHERE tableowner = current_user)::text AS owned
             FROM pg_roles r WHERE r.rolname = current_user`,
          )
        ).rows[0],
    );
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, owned: '0' });
  });

  it('has a fixture row for every table', () => {
    expect(TABLES).toHaveLength(39);
    for (const table of TABLES) expect(keyOf[table.name], table.name).toBeDefined();
  });

  it('covers every table of the issue (31 denied + chronic conditions and the HMR) and lab_orders (#236)', () => {
    // 15 parents + 9 record_* + 4 prescription_* + 4 lab_* children + patient_chronic_conditions + lab_orders
    expect(DENIED).toHaveLength(34);
  });
});

describe('patient scope: the denied tables and their children', () => {
  const NO_ROWS_AT_ALL = '0';

  it.each(DENIED.map((t) => [t.name, t] as const))(
    '%s: a patient reads nothing, and UPDATE/DELETE ... RETURNING reveal nothing',
    async (_name, table) => {
      const sel = select(table);
      // The row exists and a non-patient scope reads it, so a zero below is not vacuous.
      expect(await attempt({ scope: 'system' }, sel.sql, sel.params)).toEqual(ONE_ROW);
      expect(await attempt(patientCtx, sel.sql, sel.params)).toEqual(NO_ROWS);

      const w = where(table);
      const first = table.key[0] as string;
      expect(
        await attempt(
          patientCtx,
          `UPDATE ${table.name} SET ${first} = ${first} WHERE ${w.sql} RETURNING *`,
          w.params,
        ),
      ).toEqual(NO_ROWS);
      expect(
        await attempt(patientCtx, `DELETE FROM ${table.name} WHERE ${w.sql} RETURNING *`, w.params),
      ).toEqual(NO_ROWS);
      // Whatever the predicate: the whole table is empty for the patient.
      const all = await probe(patientCtx, async (query) => query(`SELECT count(*)::text AS n FROM ${table.name}`));
      expect(all.rows[0]?.['n']).toBe(NO_ROWS_AT_ALL);
      // The patient's attempts changed nothing (the row is still there for the owner).
      const still = await owner.query(`SELECT 1 FROM ${table.name} WHERE ${w.sql}`, w.params);
      expect(still.rowCount).toBe(1);
    },
  );

  it('the other patient reads nothing either', async () => {
    for (const table of DENIED) {
      const all = await probe(otherPatientCtx, async (query) =>
        query(`SELECT count(*)::text AS n FROM ${table.name}`),
      );
      expect(all.rows[0]?.['n'], table.name).toBe(NO_ROWS_AT_ALL);
    }
  });

  it('hospital scope still reads the rows (hospital_medical_records, its chronic conditions, lab children)', async () => {
    for (const name of ['hospital_medical_records', 'hospital_medical_record_conditions', 'lab_results', 'medical_records', 'patient_allergies']) {
      const table = byName(name);
      const sel = select(table);
      expect(await attempt(staffA, sel.sql, sel.params), name).toEqual(ONE_ROW);
    }
    // The shared list the hospital's own one replaced: no hospital reads it (20261231100000).
    const shared = select(byName('patient_chronic_conditions'));
    expect(await attempt(staffA, shared.sql, shared.params)).toEqual(NO_ROWS);
  });

  it('the permissive _read path denies on its own: with every RESTRICTIVE deny policy dropped, a patient still reads nothing', async () => {
    await owner.query('BEGIN');
    try {
      const denies = (
        await owner.query<{ tablename: string; policyname: string }>(
          `SELECT tablename, policyname FROM pg_policies
            WHERE schemaname = 'public' AND policyname LIKE '%\\_deny\\_patient\\_scope'`,
        )
      ).rows;
      expect(denies.length).toBeGreaterThanOrEqual(31);
      for (const d of denies) await owner.query(`DROP POLICY ${d.policyname} ON public.${d.tablename}`);
      await owner.query(`SET LOCAL ROLE ${ROLE}`);
      const signed = contextStatement({ scope: 'patient', patientId: id.patientA, userId: id.patientUser });
      await owner.query(signed.text, signed.values);
      const leaks: string[] = [];
      for (const table of DENIED) {
        const n = (await owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table.name}`)).rows[0]?.n;
        if (n !== '0') leaks.push(`${table.name}=${n}`);
      }
      expect(leaks).toEqual([]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('the _read policies of the 15 parents carry no patient arm; the lab children and chronic conditions deny it explicitly', async () => {
    const rows = (
      await owner.query<{ tablename: string; qual: string }>(
        `SELECT tablename, qual FROM pg_policies WHERE schemaname = 'public' AND policyname = tablename || '_read'`,
      )
    ).rows;
    const qual = (t: string): string => rows.find((r) => r.tablename === t)?.qual ?? '';
    for (const t of DENIED.filter((x) => x.kind === 'parent')) {
      expect(qual(t.name), t.name).not.toMatch(/current_patient_id|'patient'/);
      expect(qual(t.name), t.name).toMatch(/WHEN 'system'::text THEN true/);
      expect(qual(t.name), t.name).toMatch(/WHEN 'hospital'::text THEN/);
    }
    for (const t of ['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events', 'patient_chronic_conditions']) {
      expect(qual(t), t).toMatch(/IS DISTINCT FROM 'patient'::text/);
    }
  });
});

describe('patient scope: the allowed tables (own rows only)', () => {
  it.each(['appointments', 'appointment_events', 'appointment_reschedule_proposals', 'patient_insurance'].map(
    (n) => [n, byName(n)] as const,
  ))('%s: own rows visible, another patient never', async (_name, table) => {
    const sel = select(table);
    expect(await attempt(patientCtx, sel.sql, sel.params)).toEqual(ONE_ROW);
    expect(await attempt(otherPatientCtx, sel.sql, sel.params)).toEqual(NO_ROWS);
  });

  it('appointment_reschedule_requests: own request visible, another patient never', async () => {
    const sql = 'SELECT 1 FROM appointment_reschedule_requests WHERE id = $1';
    expect(await attempt(patientCtx, sql, [rescheduleRequestId])).toEqual(ONE_ROW);
    expect(await attempt(otherPatientCtx, sql, [rescheduleRequestId])).toEqual(NO_ROWS);
  });

  it('patients: a patient sees exactly their own row', async () => {
    const own = await probe(patientCtx, async (query) => query('SELECT id FROM patients'));
    expect(own.rows.map((r) => r['id'])).toEqual([id.patientA]);
    const other = await probe(otherPatientCtx, async (query) => query('SELECT id FROM patients'));
    expect(other.rows.map((r) => r['id'])).toEqual([id.patientA2]);
  });

  it('patient A2 reads its own appointments and insurance, and not patient A’s', async () => {
    for (const name of ['appointments', 'patient_insurance']) {
      const mine = await probe(otherPatientCtx, async (query) =>
        query(`SELECT id FROM ${name} WHERE patient_id = $1`, [id.patientA2]),
      );
      expect(mine.rows.map((r) => r['id']), name).toEqual([keyOfA2[name]?.['id']]);
      const theirs = await probe(otherPatientCtx, async (query) =>
        query(`SELECT id FROM ${name} WHERE patient_id = $1`, [id.patientA]),
      );
      expect(theirs.rowCount, name).toBe(0);
    }
  });

  it('patient_emergency_contacts is not named by #84 and is unchanged: the patient still reads its own', async () => {
    const table = byName('patient_emergency_contacts');
    expect(await attempt(patientCtx, select(table).sql, select(table).params)).toEqual(ONE_ROW);
    expect(await attempt(otherPatientCtx, select(table).sql, select(table).params)).toEqual(NO_ROWS);
  });
});

describe('patient scope: rows with hospital_id IS NULL (#17)', () => {
  it('lab_orders: denied at the database, as the application already excludes them', async () => {
    const sql = 'SELECT 1 FROM lab_orders WHERE id = $1';
    const id0 = nullHospital['lab_orders'];
    expect(await attempt({ scope: 'system' }, sql, [id0])).toEqual(ONE_ROW);
    expect(await attempt(patientCtx, sql, [id0])).toEqual(NO_ROWS);
    expect(
      await attempt(patientCtx, 'UPDATE lab_orders SET id = id WHERE id = $1 RETURNING *', [id0]),
    ).toEqual(NO_ROWS);
    // Nor through the view, where the same patient's order with a hospital is visible.
    const view = 'SELECT 1 FROM patient_lab_order_status WHERE id = $1';
    expect(await attempt(patientCtx, view, [id0])).toEqual(NO_ROWS);
    expect(await attempt(patientCtx, view, [parentId['lab_orders']])).toEqual(ONE_ROW);
    // Hospital scope never saw NULL-hospital rows.
    expect(await attempt(staffA, sql, [id0])).toEqual(NO_ROWS);
  });

  it('appointments: still admitted (GET /me/appointments, detail, cancel and the AI context return them today)', async () => {
    const sql = 'SELECT 1 FROM appointments WHERE id = $1';
    const id0 = nullHospital['appointments'];
    expect(await attempt(patientCtx, sql, [id0])).toEqual(ONE_ROW);
    expect(await attempt(otherPatientCtx, sql, [id0])).toEqual(NO_ROWS);
    expect(await attempt(staffA, sql, [id0])).toEqual(NO_ROWS);
  });
});

describe('patient scope: lab orders through patient_lab_order_status only (#236)', () => {
  const ids = async (context: Context): Promise<unknown[]> =>
    (await probe(context, async (query) => query('SELECT id FROM patient_lab_order_status'))).rows.map((r) => r['id']);

  it('has the approved columns and no other', async () => {
    const rows = (
      await owner.query<{ c: string }>(
        `SELECT column_name AS c FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'patient_lab_order_status' ORDER BY ordinal_position`,
      )
    ).rows;
    expect(rows.map((r) => r.c)).toEqual([
      'id', 'public_id', 'patient_id', 'hospital_id', 'status', 'requested_at', 'collected_at', 'completed_at',
      'test_name', 'test_category', 'specimen_type',
    ]);
  });

  it('gives each patient their own orders and nobody else’s', async () => {
    expect(await ids(patientCtx)).toEqual([parentId['lab_orders']]);
    expect(await ids(otherPatientCtx)).toEqual([keyOfA2['lab_orders']?.['id']]);
  });

  it('leaves out a deleted order', async () => {
    await owner.query('UPDATE lab_orders SET deleted_at = now() WHERE id = $1', [parentId['lab_orders']]);
    try {
      expect(await ids(patientCtx)).toEqual([]);
    } finally {
      await owner.query('UPDATE lab_orders SET deleted_at = NULL WHERE id = $1', [parentId['lab_orders']]);
    }
  });

  it.each([
    ['no context', {}],
    ['a hospital', { scope: 'hospital', hospitalId: id.hospitalA, userId: id.docUser }],
    ['the system', { scope: 'system' }],
    ['a user with no patient record', { scope: 'self', userId: id.patientUser }],
    ['a patient scope that names no patient', { scope: 'patient', userId: id.patientUser }],
  ] as [string, Context][])('is empty for %s', async (_name, context) => {
    expect(await ids(context)).toEqual([]);
  });

  it('is empty when the signed context was changed after signing', async () => {
    const seen = await probe(otherPatientCtx, async (query) => {
      await query(`SELECT set_config('app.patient_id', $1, true)`, [id.patientA]);
      return query('SELECT id FROM patient_lab_order_status');
    });
    expect(seen.rows).toEqual([]);
  });

  it('shows a caller’s own condition no hidden row', async () => {
    // Without security_barrier the condition could run first and raise on another patient's order.
    const other = (keyOfA2['lab_orders'] as { id: string }).id;
    expect(
      await attempt(patientCtx, `SELECT 1 FROM patient_lab_order_status WHERE 1 / (id <> $1::uuid)::int = 1`, [other]),
    ).toEqual(ONE_ROW);
  });

  it('cannot be written to', async () => {
    for (const sql of [
      `UPDATE patient_lab_order_status SET status = 'completed'`,
      'DELETE FROM patient_lab_order_status',
    ]) {
      expect((await attempt(patientCtx, sql)).code, sql).not.toBe('ok');
    }
  });
});

describe('what the migration must not touch', () => {
  it('conversations_read still admits a patient on their own thread (the other consumer of the patient arm)', async () => {
    const q = (
      await owner.query<{ qual: string }>(
        `SELECT qual FROM pg_policies WHERE schemaname = 'public' AND policyname = 'conversations_read'`,
      )
    ).rows[0]?.qual;
    expect(q).toMatch(/WHEN 'patient'::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\)/);
  });

  it('app_rls.clinical_visible keeps its patient branch (it is not redefined)', async () => {
    const def = (
      await owner.query<{ d: string }>(
        `SELECT pg_get_functiondef('app_rls.clinical_visible(uuid, uuid)'::regprocedure) AS d`,
      )
    ).rows[0]?.d;
    expect(def).toMatch(/WHEN 'patient'\s+THEN p_patient = app_rls\.current_patient_id\(\)/);
  });

  it('the 31 RESTRICTIVE _deny_patient_scope policies are kept', async () => {
    const n = (
      await owner.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM pg_policies
          WHERE schemaname = 'public' AND policyname LIKE '%\\_deny\\_patient\\_scope' AND permissive = 'RESTRICTIVE'`,
      )
    ).rows[0]?.n;
    expect(Number(n)).toBeGreaterThanOrEqual(31);
  });
});

describe('rollback and re-apply', () => {
  async function snapshot(): Promise<string> {
    const rows = (
      await owner.query<{ line: string }>(
        `SELECT translate(line, E'\n', ' ') AS line FROM (
         SELECT 'POLICY|' || schemaname || '.' || tablename || '.' || policyname || '|' || permissive || '|' || cmd
                || '|' || roles::text || '|' || coalesce(qual, '<null>') || '|' || coalesce(with_check, '<null>')
           FROM pg_policies WHERE schemaname = 'public'
         UNION ALL
         SELECT 'FUNC|' || p.oid::regprocedure::text || '|' || pg_get_functiondef(p.oid) || '|' || coalesce(p.proacl::text, '')
           FROM pg_proc p WHERE pronamespace IN ('app_rls'::regnamespace, 'public'::regnamespace) AND prokind = 'f'
         ) x(line) ORDER BY 1`,
      )
    ).rows;
    return rows.map((r) => r.line).join('\n');
  }

  it('the rollback restores the previous catalog exactly; re-applying restores this one (rolled-back owner transaction)', async () => {
    await owner.query('BEGIN');
    try {
      // For this transaction only, the hospitals agree about every patient:
      // those rollbacks refuse where they do not
      // (hospital-isolation-migrations.e2e-spec.ts); here the catalog counts.
      await owner.query('DELETE FROM conversations WHERE NOT with_patient');
      for (const list of ['hospital_medical_record_conditions', 'patient_chronic_conditions']) {
        await owner.query(`DELETE FROM ${list} WHERE patient_id <> $1`, [id.patientA]);
      }
      await owner.query(
        `INSERT INTO hospital_medical_record_conditions (hospital_medical_record_id, hospital_id, patient_id, condition_id)
         SELECT h.id, h.hospital_id, h.patient_id, o.condition_id
           FROM hospital_medical_records h JOIN patient_chronic_conditions o USING (patient_id) ON CONFLICT DO NOTHING`,
      );
      await owner.query('UPDATE hospital_medical_records SET deleted_at = NULL WHERE deleted_at IS NOT NULL');
      await owner.query("UPDATE hospital_patient_states SET status = 'active', risk_level = 'low'");
      await owner.query("UPDATE patients SET risk_level = 'low'");
      // Migrations roll back newest first: #236 replaced the lab_orders policy this one wrote.
      for (const later of LATER_ROLLBACK_SQL) await owner.query(withoutTransaction(later));
      const applied = await snapshot();
      await owner.query(withoutTransaction(ROLLBACK_SQL));
      const rolledBack = await snapshot();
      expect(rolledBack).not.toEqual(applied);
      // Only policies differ: 15 parents + 4 lab children + chronic conditions + lab_orders.
      const changed = applied
        .split('\n')
        .filter((line) => !rolledBack.split('\n').includes(line))
        .filter((line) => line.startsWith('POLICY|'));
      expect(changed).toHaveLength(21);
      expect(applied.split('\n').filter((l) => l.startsWith('FUNC|'))).toEqual(
        rolledBack.split('\n').filter((l) => l.startsWith('FUNC|')),
      );
      // The previous state really lets a patient read the HMR, chronic conditions and NULL-hospital lab orders.
      // The rollback files switch it off for their own checks, for the rest of their transaction.
      await owner.query('SET LOCAL row_security = on');
      await owner.query(`SET LOCAL ROLE ${ROLE}`);
      const signed = contextStatement({ scope: 'patient', patientId: id.patientA, userId: id.patientUser });
      await owner.query(signed.text, signed.values);
      const before = await owner.query<{ hmr: string; chronic: string }>(
        'SELECT (SELECT count(*) FROM hospital_medical_records)::text AS hmr, (SELECT count(*) FROM patient_chronic_conditions)::text AS chronic',
      );
      expect(Number(before.rows[0]?.hmr)).toBeGreaterThan(0);
      expect(Number(before.rows[0]?.chronic)).toBeGreaterThan(0);
      await owner.query('RESET ROLE');
      await owner.query(withoutTransaction(MIGRATION_SQL));
      expect(await snapshot()).toEqual(applied);
      // Idempotent: a second run changes nothing.
      await owner.query(withoutTransaction(MIGRATION_SQL));
      expect(await snapshot()).toEqual(applied);
    } finally {
      await owner.query('ROLLBACK');
    }
  }, 60_000);
});
