/**
 * Clinical write policies under the runtime role (#69, #85;
 * migration 20261204130000_rls_clinical_write_policies).
 *
 * Every assertion under test runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) over a `pg` pool, with the tenant context set transaction-locally
 * exactly as `TenantContextAdapter` sets it. Fixtures are written by the owner;
 * every probe runs in a transaction that is always rolled back, so one probe
 * never changes another's world.
 *
 * Outcomes are `ok` (statement ran, with its row count) or the SQLSTATE of the
 * refusal. RLS refuses an INSERT, and an UPDATE whose WITH CHECK fails, with
 * 42501; an UPDATE or DELETE whose USING fails matches no row (0 rows).
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';
import {
  CANCEL_REASON_CODES,
  PATIENT_CANCELLABLE,
  patientCancelledReason,
} from '../src/modules/appointments/services/patient-appointment.policy';
import type { TenantScope } from '../src/shared/database';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_rls_cw_e2e';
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
const staffB: Context = { scope: 'hospital', hospitalId: id.hospitalB, userId: id.requesterB };
const system: Context = { scope: 'system' };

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

const REFUSED_INSERT: Outcome = { code: '42501', rows: 0 };
/**
 * Four tables run a BEFORE INSERT trigger that reads another RLS-protected table (`files`, or
 * `doctor_employments` for appointments) under the caller's own RLS, ahead of the policy's WITH CHECK: a caller
 * that cannot read that row is refused there (23514). Either refusal is a refusal; their UPDATE and DELETE (no
 * such trigger) pin the policy itself, and the hospital-less appointment INSERT below reaches the policy.
 */
const TRIGGER_FIRST = new Set([
  'patient_documents',
  'record_attachments',
  'lab_attachments',
  'appointments',
]);
const refusedInsert = (table: string): string[] =>
  TRIGGER_FIRST.has(table) ? ['42501', '23514'] : ['42501'];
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

/**
 * Replaced by `hospital_medical_record_conditions` and kept for its history
 * only (20261231100000): no hospital reads or writes it any more.
 */
const RETIRED = new Set(['patient_chronic_conditions']);

/**
 * Who treats a patient is decided by the Hospital Admin, not by any member of
 * staff (ADR-065, 20261231100500). What the administrator may write is in
 * `rls-hospital-isolation.e2e-spec.ts`.
 */
const ADMIN_DECIDES = new Set(['patient_doctor_assignments']);

/**
 * Insert-only history, with the column that says what happened: no scope
 * changes an entry as the runtime role (20261231110400).
 */
const HISTORY: Readonly<Record<string, string>> = {
  record_versions: 'reason',
  record_timeline_events: 'detail',
  lab_timeline_events: 'detail',
  prescription_history_entries: 'detail',
  prescription_timeline_events: 'detail',
  appointment_events: 'reason',
};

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

function touch(table: Table, key?: Record<string, unknown>): { sql: string; params: unknown[] } {
  const w = where(table, key);
  const first = table.key[0] as string;
  return { sql: `UPDATE ${table.name} SET ${first} = ${first} WHERE ${w.sql}`, params: w.params };
}

function remove(table: Table, key?: Record<string, unknown>): { sql: string; params: unknown[] } {
  const w = where(table, key);
  return { sql: `DELETE FROM ${table.name} WHERE ${w.sql}`, params: w.params };
}

function select(table: Table): { sql: string; params: unknown[] } {
  const w = where(table);
  return { sql: `SELECT 1 FROM ${table.name} WHERE ${w.sql}`, params: w.params };
}

/** A role-side INSERT of a fresh row for hospital A's patient. */
function probeInsert(
  table: Table,
  patientId: string = id.patientA,
): { sql: string; params: unknown[] } {
  return insertSql(table.name, table.row('probe', patientId));
}

/**
 * The rows staff and system write: the same fixtures, except the Hospital Medical Record, which other
 * fixtures depend on; the spare patient's own record stands in for it.
 */
const staffPatient = (table: Table): string =>
  table.name === 'hospital_medical_records' ? id.patientSpare : id.patientA;
const staffKey = (table: Table): Record<string, unknown> =>
  table.name === 'hospital_medical_records'
    ? { id: id.hmrSpare }
    : (keyOf[table.name] as Record<string, unknown>);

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
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();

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

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  const patients = [id.patientA, id.patientA2, id.patientB, id.patientSpare];
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  // Children cascade from their parents; the parents and identity children go by patient.
  const last = 'hospital_medical_records';
  const ordered = [...TABLES].reverse().filter((t) => t.kind !== 'child' && t.name !== last);
  for (const table of [...ordered, byName(last)]) {
    await owner.query(`DELETE FROM ${table.name} WHERE patient_id = ANY($1::uuid[])`, [patients]);
  }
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
  await owner.end();
});

// ── The suite ────────────────────────────────────────────────────────────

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
});

describe('policy catalogue after the migration', () => {
  it('has no FOR ALL policy on the clinical or identity children, and the expected commands', async () => {
    const rows = await probe(
      {},
      async (query) =>
        (
          await query(
            // The PERMISSIVE policies: the RESTRICTIVE ones layered on top (write
            // guards, no hard delete, signed_tenant_context — D-01, WS4-H2) only take
            // access away and are asserted by their own specs.
            `SELECT tablename, string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) AS policies
             FROM pg_policies WHERE tablename = ANY($1::text[]) AND permissive = 'PERMISSIVE' GROUP BY tablename`,
            [TABLES.filter((t) => t.kind !== 'parent').map((t) => t.name)],
          )
        ).rows,
    );
    expect(rows).toHaveLength(22);
    for (const row of rows as { tablename: string; policies: string }[]) {
      const t = row.tablename;
      expect(row.policies, t).toBe(
        `${t}_delete:DELETE,${t}_insert:INSERT,${t}_read:SELECT,${t}_update:UPDATE`,
      );
    }
  });
});

describe('patient scope (#69): no write to the clinical tree', () => {
  const denied = TABLES.filter(
    (t) =>
      !['appointments', 'appointment_events', 'appointment_reschedule_proposals'].includes(t.name),
  );

  it.each(denied.map((t) => [t.name, t] as const))(
    '%s: INSERT refused, UPDATE and DELETE match no row',
    async (_name, table) => {
      const insert = probeInsert(table);
      const inserted = await attempt(patientCtx, insert.sql, insert.params);
      expect(refusedInsert(table.name)).toContain(inserted.code);
      expect(inserted.rows).toBe(0);
      const update = touch(table);
      expect(await attempt(patientCtx, update.sql, update.params)).toEqual(NO_ROWS);
      const del = remove(table);
      expect(await attempt(patientCtx, del.sql, del.params)).toEqual(NO_ROWS);
    },
  );

  it.each(denied.filter((t) => t.kind === 'parent').map((t) => [t.name, t] as const))(
    '%s: a row with no hospital cannot be written either',
    async (_name, table) => {
      if (
        ['hospital_medical_records', 'queue_entries', 'waiting_room_entries'].includes(table.name)
      )
        return;
      const row: Row = {
        ...table.row('probe', id.patientA),
        hospital_id: null,
        hospital_medical_record_id: null,
      };
      if ('doctor_employment_id' in row) row['doctor_employment_id'] = null;
      const insert = insertSql(table.name, row);
      const outcome = await attempt(patientCtx, insert.sql, insert.params);
      expect(outcome.code).toBe('42501');
    },
  );

  it('appointments: INSERT and DELETE refused; an UPDATE that is not a cancellation is refused', async () => {
    const table = byName('appointments');
    // A row with no hospital passes every trigger, so only the policy can refuse it.
    const bare: Row = {
      ...table.row('probe', id.patientA),
      hospital_id: null,
      hospital_medical_record_id: null,
      doctor_employment_id: null,
    };
    const insert = insertSql(table.name, bare);
    expect(await attempt(patientCtx, insert.sql, insert.params)).toEqual(REFUSED_INSERT);
    // A hospital row is refused too (by the employment trigger or the policy).
    const hospital = probeInsert(table);
    expect(['42501', '23514']).toContain(
      (await attempt(patientCtx, hospital.sql, hospital.params)).code,
    );
    const del = remove(table);
    expect(await attempt(patientCtx, del.sql, del.params)).toEqual(NO_ROWS);
    const update = touch(table);
    expect(await attempt(patientCtx, update.sql, update.params)).toEqual(REFUSED_INSERT);
  });

  it('appointment_events: only the CANCEL INSERT is admitted; no UPDATE or DELETE', async () => {
    const table = byName('appointment_events');
    const insert = probeInsert(table);
    expect(await attempt(patientCtx, insert.sql, insert.params)).toEqual(REFUSED_INSERT);
    expect(await attempt(patientCtx, touch(table).sql, touch(table).params)).toEqual(NO_ROWS);
    expect(await attempt(patientCtx, remove(table).sql, remove(table).params)).toEqual(NO_ROWS);
  });

  it('appointment_reschedule_proposals: no INSERT or DELETE; no UPDATE while the appointment is live', async () => {
    const table = byName('appointment_reschedule_proposals');
    const insert = probeInsert(table);
    expect(await attempt(patientCtx, insert.sql, insert.params)).toEqual(REFUSED_INSERT);
    expect(await attempt(patientCtx, remove(table).sql, remove(table).params)).toEqual(NO_ROWS);
    // #169 review L-b: the appointment is not cancelled, so the patient's
    // branch admits no proposal row at all, `expired` included. (After the
    // patient's own cancel, only `expired` is admitted: see the cancel tests.)
    expect(await attempt(patientCtx, touch(table).sql, touch(table).params)).toEqual(NO_ROWS);
    for (const status of ['expired', 'accepted', 'declined', 'pending']) {
      const w = where(table);
      expect(
        await attempt(
          patientCtx,
          `UPDATE appointment_reschedule_proposals SET status = '${status}' WHERE ${w.sql}`,
          w.params,
        ),
        status,
      ).toEqual(NO_ROWS);
    }
  });

  it('cannot rebind patients.user_id, or change any column of its own patient row', async () => {
    const statement = {
      sql: 'UPDATE patients SET user_id = $1 WHERE id = $2',
      params: [id.patientUser, id.patientA],
    };
    expect(await attempt(patientCtx, statement.sql, statement.params)).toEqual(NO_ROWS);
    expect(
      await attempt(patientCtx, 'UPDATE patients SET phone = $1 WHERE id = $2', [
        '+1 555 999 9999',
        id.patientA,
      ]),
    ).toEqual(NO_ROWS);
    expect(await attempt(patientCtx, 'DELETE FROM patients WHERE id = $1', [id.patientA])).toEqual(
      NO_ROWS,
    );
    const row = (
      await owner.query<{ user_id: string | null }>('SELECT user_id FROM patients WHERE id = $1', [
        id.patientA,
      ])
    ).rows[0];
    expect(row?.user_id).toBeNull();
  });

  // #84: patient_chronic_conditions is clinical history, denied to patient scope on read
  // (test/rls-patient-scope-read-deny.e2e-spec.ts).
  it.each(
    TABLES.filter((t) => t.kind === 'identity' && t.name !== 'patient_chronic_conditions').map(
      (t) => [t.name, t] as const,
    ),
  )(
    '%s: the patient still reads its own rows',
    async (_name, table) => {
      expect(await attempt(patientCtx, select(table).sql, select(table).params)).toEqual(ONE_ROW);
      // …and nobody else's.
      expect(await attempt(otherPatientCtx, select(table).sql, select(table).params)).toEqual(
        NO_ROWS,
      );
    },
  );
});

describe('patient scope (#69): the cancel transaction still works', () => {
  const apt = (): string => parentId['appointments'] as string;
  const cancelUpdate = `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'patient:other',
                               updated_by = $2, updated_at = now() WHERE id = $1 AND status = 'confirmed' AND starts_at > now()`;
  const cancelEvent = (
    actor: string | null,
    action = 'cancel',
    toStatus = 'cancelled',
    appointment = apt(),
  ) => ({
    sql: `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail)
          VALUES ($1, $2, 'confirmed', $3, $4, 'Patient', 'patient:other', '{"by":"patient","reasonCode":"other"}')`,
    params: [appointment, action, toStatus, actor],
  });

  /**
   * One statement run after the patient's own cancel UPDATE, as cancel() orders them, optionally as another
   * caller. (The refusals below must be the policy's term under test, not "the appointment is not cancelled".)
   */
  async function afterCancel(
    sql: string,
    params: unknown[],
    as: Context = patientCtx,
  ): Promise<Outcome> {
    return probe(patientCtx, async (query) => {
      const first = await query(cancelUpdate, [apt(), id.patientUser]);
      expect(first.rowCount).toBe(1);
      await setContext(query, as);
      try {
        const result = await query(sql, params);
        return { code: 'ok', rows: result.rowCount ?? 0 };
      } catch (error) {
        return { code: (error as { code?: string }).code ?? 'unknown', rows: 0 };
      }
    });
  }

  it('cancels, writes the CANCEL event, expires the pending proposal, and derives cancelled_by', async () => {
    const result = await probe(patientCtx, async (query) => {
      const updated = await query(cancelUpdate, [apt(), id.patientUser]);
      const event = cancelEvent(id.patientUser);
      const inserted = await query(event.sql, event.params);
      const proposals = await query(
        `UPDATE appointment_reschedule_proposals SET status = 'expired' WHERE appointment_id = $1 AND status = 'pending'`,
        [apt()],
      );
      const after = (
        await query(
          'SELECT status, cancelled_by::text, cancelled_at IS NOT NULL AS stamped FROM appointments WHERE id = $1',
          [apt()],
        )
      ).rows[0];
      return {
        updated: updated.rowCount,
        inserted: inserted.rowCount,
        proposals: proposals.rowCount,
        after,
      };
    });
    expect(result).toEqual({
      updated: 1,
      inserted: 1,
      proposals: 1,
      after: { status: 'cancelled', cancelled_by: id.patientUser, stamped: true },
    });
  });

  // #169 review L-a: every patient cancellation is attributed to the patient.
  // Scope `patient` always carries the patient's uuid user id, and cancel()
  // always writes it as `updated_by` and `actor_id` there.
  it('refuses an unattributed cancellation: no updater on the cancel, or no actor on its event', async () => {
    expect(
      await attempt(patientCtx, cancelUpdate.replace('updated_by = $2,', ''), [apt()]),
    ).toEqual(REFUSED_INSERT);
    const noActor = cancelEvent(null);
    expect(await afterCancel(noActor.sql, noActor.params)).toEqual(REFUSED_INSERT);
  });

  it('refuses a CANCEL event whose detail does not record the patient as the canceller', async () => {
    for (const detail of ['{"by":"clinic"}', '{}', 'null']) {
      const outcome = await afterCancel(
        `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail)
         VALUES ($1, 'cancel', 'confirmed', 'cancelled', $2, 'Dr X', 'Cancelled by the clinic', $3::jsonb)`,
        [apt(), id.patientUser, detail],
      );
      expect(outcome, detail).toEqual(REFUSED_INSERT);
    }
  });

  it('admits exactly one CANCEL event per cancellation', async () => {
    const result = await probe(patientCtx, async (query) => {
      await query(cancelUpdate, [apt(), id.patientUser]);
      const event = cancelEvent(id.patientUser);
      const first = await query(event.sql, event.params);
      let second = 'ok';
      try {
        await query('SAVEPOINT second_event');
        await query(event.sql, event.params);
      } catch (error) {
        second = (error as { code?: string }).code ?? 'unknown';
        await query('ROLLBACK TO SAVEPOINT second_event');
      }
      const count = (
        await query(
          `SELECT count(*)::int AS n FROM appointment_events WHERE appointment_id = $1 AND action = 'cancel'`,
          [apt()],
        )
      ).rows[0];
      return { first: first.rowCount, second, count };
    });
    expect(result).toEqual({ first: 1, second: '42501', count: { n: 1 } });
  });

  // #174: the policy's "no CANCEL event yet" probe reads the INSERT statement's snapshot, so neither a multi-row
  // statement nor two concurrent transactions see each other's rows. The unique index
  // `appointment_events_one_patient_cancel` (migration 20261204150000) is what refuses the second row.
  it('refuses two patient CANCEL events inserted by one multi-row statement', async () => {
    const outcome = await probe(patientCtx, async (query) => {
      await query(cancelUpdate, [apt(), id.patientUser]);
      try {
        await query(
          `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail)
           SELECT $1, 'cancel', 'confirmed', 'cancelled', $2, 'Patient', 'patient:other', '{"by":"patient","reasonCode":"other"}'
             FROM generate_series(1, 2)`,
          [apt(), id.patientUser],
        );
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code ?? 'unknown';
      }
    });
    expect(outcome).toBe('23505');
  });

  it('two concurrent patient-scope CANCEL event inserts commit exactly one row', async () => {
    // Committed on purpose (a race needs two transactions to see each other's commit), so on an appointment of
    // its own, already cancelled by the patient with no event yet, and deleted afterwards.
    const racedApt = randomUUID();
    await owner.query(
      `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason, status,
                                 cancelled_reason, updated_by, updated_at, hospital_id, hospital_medical_record_id,
                                 doctor_employment_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'rls race probe', 'cancelled', 'patient:other', $7, now(), $8, $9, $10)`,
      [
        racedApt,
        `APT-R${TAG}`,
        id.patientA,
        id.doctor,
        ref.visitType,
        future(33),
        id.patientUser,
        id.hospitalA,
        id.hmrA,
        id.employment,
      ],
    );
    const racers = new Pool({ connectionString: runtimeUrl(), max: 2 });
    const [a, b] = [await racers.connect(), await racers.connect()];
    try {
      for (const client of [a, b]) {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await setContext((sql, params) => client.query(sql, params), {
          scope: 'patient',
          userId: id.patientUser,
          patientId: id.patientA,
        });
      }
      const event = cancelEvent(id.patientUser, 'cancel', 'cancelled', racedApt);
      const settle = (work: Promise<unknown>): Promise<string> =>
        work.then(
          () => 'ok',
          (error: unknown) => (error as { code?: string }).code ?? 'unknown',
        );
      // A inserts and holds its transaction open; B's insert has passed the policy's probe (A's row is not
      // committed) and waits on A's index entry. A commits; B must then lose on the index, not commit a twin.
      const bPid = (await b.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const first = await settle(a.query(event.sql, event.params));
      const second = settle(b.query(event.sql, event.params));
      // Commit A only once B is provably blocked on A (a lock wait), so B's probe ran before A's commit.
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i += 1) {
        // pg_locks, not pg_stat_activity: its rows are visible to a non-superuser owner as well.
        const wait = await owner.query<{ w: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted) AS w',
          [bPid],
        );
        blocked = wait.rows[0]?.w === true;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(blocked).toBe(true);
      await a.query('COMMIT');
      const outcome = await second;
      await b.query(outcome === 'ok' ? 'COMMIT' : 'ROLLBACK');
      const count = await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM appointment_events WHERE appointment_id = $1 AND action = 'cancel'`,
        [racedApt],
      );
      expect({ first, second: outcome, rows: count.rows[0]?.n }).toEqual({
        first: 'ok',
        second: '23505',
        rows: 1,
      });
    } finally {
      for (const client of [a, b]) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      await racers.end();
      await owner.query('DELETE FROM appointments WHERE id = $1', [racedApt]);
    }
  });

  it('leaves staff CANCEL events outside the one-patient-cancel index', async () => {
    const index = await owner.query<{ pred: string; unique: boolean; valid: boolean }>(
      `SELECT pg_get_expr(i.indpred, i.indrelid) AS pred, i.indisunique AS unique, i.indisvalid AS valid
         FROM pg_index i WHERE i.indexrelid = 'public.appointment_events_one_patient_cancel'::regclass`,
    );
    expect(index.rows[0]).toEqual({
      pred: "((action = 'cancel'::appointment_action) AND ((detail ->> 'by'::text) = 'patient'::text))",
      unique: true,
      valid: true,
    });
    // Two staff CANCEL events on one appointment (no `by`, or `by` clinic) are not constrained by it.
    const outcome = await probe(staffA, async (query) => {
      for (const detail of [null, '{"by":"clinic"}']) {
        await query(
          `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail)
           VALUES ($1, 'cancel', 'confirmed', 'cancelled', $2, 'Dr', 'Clinic cancelled', $3::jsonb)`,
          [id.cancelledApt, id.docUser, detail],
        );
      }
      return (
        await query(
          `SELECT count(*)::int AS n FROM appointment_events WHERE appointment_id = $1 AND action = 'cancel'`,
          [id.cancelledApt],
        )
      ).rows[0];
    });
    expect(outcome).toEqual({ n: 2 });
  });

  // #174, owner decision L1: the patient's event carries an allowlisted set of fields and values
  // (migration 20261231030100_patient_cancel_event_shape).
  describe('the CANCEL event a patient writes has a fixed shape (#174, L1)', () => {
    const EM_DASH_NOTE = 'patient:other — Travelling\nBack next week';

    /** The patient's own cancel, then its event with one thing changed. */
    async function cancelWith(
      change: Partial<Record<'reason' | 'parentReason' | 'detail' | 'from' | 'name' | 'at', string | null>>,
    ): Promise<string> {
      const reason = change.reason === undefined ? 'patient:other' : change.reason;
      return probe(patientCtx, async (query) => {
        await query(
          `UPDATE appointments SET status = 'cancelled', cancelled_reason = $2, updated_by = $3, updated_at = now() WHERE id = $1`,
          [apt(), change.parentReason ?? reason ?? 'patient:other', id.patientUser],
        );
        try {
          await query(
            `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail, occurred_at)
             VALUES ($1, 'cancel', $2::appointment_status, 'cancelled', $3, $4, $5, $6::jsonb, now() + $7::interval)`,
            [
              apt(),
              change.from === undefined ? 'confirmed' : change.from,
              id.patientUser,
              change.name === undefined ? 'Patient' : change.name,
              reason,
              change.detail === undefined ? '{"by":"patient","reasonCode":"other"}' : change.detail,
              change.at ?? '0',
            ],
          );
          return 'ok';
        } catch (error) {
          return (error as { code?: string }).code ?? 'unknown';
        }
      });
    }

    it('accepts every reason code the application knows, with and without a note, and every cancellable status', async () => {
      for (const code of CANCEL_REASON_CODES) {
        const detail = JSON.stringify({ by: 'patient', reasonCode: code });
        for (const note of [undefined, 'My own words']) {
          expect(await cancelWith({ reason: patientCancelledReason(code, note), detail }), code).toBe('ok');
        }
      }
      expect(await cancelWith({ reason: EM_DASH_NOTE })).toBe('ok');
      for (const status of PATIENT_CANCELLABLE) {
        const wire = status.toLowerCase().replaceAll('_', '-');
        expect(await cancelWith({ from: wire }), wire).toBe('ok');
      }
      const name = (
        await owner.query<{ n: string | null }>('SELECT display_name AS n FROM users WHERE id = $1', [id.patientUser])
      ).rows[0]?.n;
      expect(name).toBeTruthy();
      expect(await cancelWith({ name: name! })).toBe('ok');
    });

    it.each([
      ['an extra detail key', { detail: '{"by":"patient","reasonCode":"other","comment":"free text"}' }],
      ['no reason code', { detail: '{"by":"patient"}' }],
      ['an unknown reason code', { reason: 'patient:bored', detail: '{"by":"patient","reasonCode":"bored"}' }],
      ['a code that is not a string', { detail: '{"by":"patient","reasonCode":["other"]}' }],
      ['a reason with another code', { reason: 'patient:cost' }],
      ['a reason that is free text', { reason: 'Cancelled by the clinic' }],
      ['free text glued to the code', { reason: 'patient:other because' }],
      ['no reason', { reason: null }],
      ['a reason that differs from the appointment’s', { reason: 'patient:other', parentReason: 'patient:other — x' }],
      ['a status it cannot be cancelled from', { from: 'completed' }],
      ['no previous status', { from: null }],
      ['somebody else’s name', { name: 'Dr X' }],
      ['no name', { name: null }],
      ['a time in the past', { at: '-1 day' }],
      ['a time in the future', { at: '1 day' }],
    ] as const)('refuses %s', async (_case, change) => {
      expect(await cancelWith(change)).toBe('42501');
    });
  });

  it('the no-second-event helper is not executable by PUBLIC and answers only for the caller’s own appointment', async () => {
    const acl = await owner.query<{ public_exec: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                       WHERE p.oid = 'app_rls.own_appointment_has_cancel_event(uuid)'::regprocedure
                         AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec`,
    );
    expect(acl.rows[0]?.public_exec).toBe(false);
    // Give the staff-cancelled appointment its staff CANCEL event: patient A (its patient) is told it has one,
    // another patient is told false, and the patient's own CANCEL event on it is refused.
    const staffEvent = await owner.query<{ id: string }>(
      `INSERT INTO appointment_events (appointment_id, action, from_status, to_status, actor_id, actor_name, reason, detail)
       VALUES ($1, 'cancel', 'confirmed', 'cancelled', $2, 'Dr', 'Clinic cancelled', '{"by":"clinic"}') RETURNING id`,
      [id.cancelledApt, id.docUser],
    );
    try {
      const ask = (context: Context) =>
        probe(context, (query) =>
          query('SELECT app_rls.own_appointment_has_cancel_event($1) AS has', [id.cancelledApt]),
        );
      expect({
        own: (await ask(patientCtx)).rows[0]?.has,
        other: (await ask(otherPatientCtx)).rows[0]?.has,
      }).toEqual({ own: true, other: false });
    } finally {
      await owner.query('DELETE FROM appointment_events WHERE id = $1', [staffEvent.rows[0]?.id]);
    }
  });

  it('refuses a CANCEL event while the appointment is not cancelled', async () => {
    const event = cancelEvent(id.patientUser);
    expect(await attempt(patientCtx, event.sql, event.params)).toEqual(REFUSED_INSERT);
  });

  it('refuses a CANCEL event with another actor, another action, another to_status, or on another patient’s appointment', async () => {
    const other = cancelEvent(id.docUser);
    expect(await afterCancel(other.sql, other.params)).toEqual(REFUSED_INSERT);
    for (const action of ['approve', 'reschedule', 'complete', 'created']) {
      const event = cancelEvent(id.patientUser, action);
      expect(await afterCancel(event.sql, event.params), action).toEqual(REFUSED_INSERT);
    }
    for (const toStatus of ['completed', 'confirmed', 'no-show']) {
      const event = cancelEvent(id.patientUser, 'cancel', toStatus);
      expect(await afterCancel(event.sql, event.params), toStatus).toEqual(REFUSED_INSERT);
    }
    const mine = cancelEvent(id.patientUser);
    expect(await afterCancel(mine.sql, mine.params, otherPatientCtx)).toEqual(REFUSED_INSERT);
    // A staff-cancelled appointment (no cancel by this patient) takes no patient CANCEL event either.
    const staffCancelled = cancelEvent(id.patientUser, 'cancel', 'cancelled', id.cancelledApt);
    expect(await attempt(patientCtx, staffCancelled.sql, staffCancelled.params)).toEqual(
      REFUSED_INSERT,
    );
  });

  it('refuses a first cancellation that names another user as updater or canceller', async () => {
    for (const set of [`updated_by = '${id.docUser}'`, `cancelled_by = '${id.docUser}'`]) {
      const outcome = await attempt(
        patientCtx,
        `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'x', ${set} WHERE id = $1`,
        [apt()],
      );
      expect(outcome, set).toEqual(REFUSED_INSERT);
    }
  });

  it('refuses re-cancelling an already (staff-)cancelled appointment or re-attributing it', async () => {
    const statements = [
      `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'rewritten' WHERE id = $1`,
      `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'Clinic cancelled', updated_by = '${id.patientUser}' WHERE id = $1`,
      `UPDATE appointments SET status = 'cancelled', cancelled_by = '${id.patientUser}' WHERE id = $1`,
      `UPDATE appointments SET status = 'cancelled', cancelled_by = '${id.docUser}', updated_by = '${id.docUser}' WHERE id = $1`,
      `UPDATE appointments SET notes = 'x' WHERE id = $1`,
    ];
    for (const sql of statements) {
      expect((await attempt(patientCtx, sql, [id.cancelledApt])).code, sql).toBe('42501');
    }
  });

  it('refuses a patient stamping themselves as canceller of a staff cancellation with no canceller', async () => {
    // Only the patient's own cancel (updated_by = their id, written by the
    // cancel UPDATE) may have cancelled_by stamped NULL -> their id.
    await owner.query('UPDATE appointments SET cancelled_by = NULL WHERE id = $1', [
      id.cancelledApt,
    ]);
    try {
      const outcome = await attempt(
        patientCtx,
        `UPDATE appointments SET cancelled_by = '${id.patientUser}' WHERE id = $1`,
        [id.cancelledApt],
      );
      expect(outcome.code).toBe('42501');
    } finally {
      await owner.query('UPDATE appointments SET cancelled_by = $2 WHERE id = $1', [
        id.cancelledApt,
        id.docUser,
      ]);
    }
  });

  it('refuses a proposal expiry that also changes anything but its status', async () => {
    const key = (): string => where(byName('appointment_reschedule_proposals')).params[0] as string;
    const changes = [
      `slot_1 = slot_1 + interval '1 day'`,
      `appointment_id = '${id.cancelledApt}'`,
      `proposed_by = '${id.docUser}'`,
      `chosen_slot = 1`,
    ];
    // After the patient's own cancel, as in cancel(): on a live appointment
    // the proposal is not even reachable (#169 review L-b).
    for (const set of changes) {
      const outcome = await afterCancel(
        `UPDATE appointment_reschedule_proposals SET status = 'expired', ${set} WHERE id = $1`,
        [key()],
      );
      expect(outcome.code, set).toBe('42501');
    }
    for (const status of ['accepted', 'declined', 'pending']) {
      const outcome = await afterCancel(
        `UPDATE appointment_reschedule_proposals SET status = '${status}' WHERE id = $1`,
        [key()],
      );
      expect(outcome.code, status).toBe('42501');
    }
    expect(
      await afterCancel(
        `UPDATE appointment_reschedule_proposals SET status = 'expired' WHERE id = $1`,
        [key()],
      ),
    ).toEqual(ONE_ROW);
  });

  it('refuses an appointment UPDATE to any other status', async () => {
    for (const status of [
      'scheduled',
      'confirmed',
      'pending',
      'completed',
      'rescheduled',
      'no-show',
      'awaiting-patient',
    ]) {
      const outcome = await attempt(
        patientCtx,
        `UPDATE appointments SET status = '${status}' WHERE id = $1`,
        [apt()],
      );
      // The policy refuses (42501); an impossible transition is refused earlier by its trigger (23514).
      expect(['42501', '23514'], status).toContain(outcome.code);
      expect(outcome.rows, status).toBe(0);
    }
  });

  it('refuses a change to any column but the cancellation columns, even alongside a cancellation', async () => {
    const changes: [string, string][] = [
      ['starts_at', `starts_at = starts_at + interval '1 day'`],
      ['reason', `reason = 'rewritten'`],
      ['notes', `notes = 'rewritten'`],
      ['department_id', `department_id = '${randomUUID()}'`],
      ['priority', `priority = 'urgent'`],
      ['deleted_at', `deleted_at = now()`],
      ['cancelled_at', `cancelled_at = now()`],
      ['ends_at', `ends_at = now()`],
      ['created_by', `created_by = '${id.docUser}'`],
      ['hospital_id', `hospital_id = '${id.hospitalB}'`],
      ['patient_id', `patient_id = '${id.patientA2}'`],
    ];
    for (const [column, set] of changes) {
      const alone = await attempt(patientCtx, `UPDATE appointments SET ${set} WHERE id = $1`, [
        apt(),
      ]);
      expect(alone.code, `${column} alone`).toBe('42501');
      const withCancel = await attempt(
        patientCtx,
        `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'x', ${set} WHERE id = $1`,
        [apt()],
      );
      // Either the guard trigger or the WITH CHECK refuses; nothing is written.
      expect(withCancel.code, `${column} with a cancellation`).toBe('42501');
    }
  });

  it('does not let a patient cancel another patient’s appointment', async () => {
    expect(await attempt(otherPatientCtx, cancelUpdate, [apt(), id.patientUser2])).toEqual(NO_ROWS);
  });

  it('only expires a pending proposal, only on the patient’s own appointment, and only once it is cancelled', async () => {
    const sql = `UPDATE appointment_reschedule_proposals SET status = 'expired' WHERE appointment_id = $1`;
    // One pending, one declined: only the pending one is touched.
    expect(await afterCancel(sql, [apt()])).toEqual(ONE_ROW);
    expect(await afterCancel(sql, [apt()], otherPatientCtx)).toEqual(NO_ROWS);
    // #169 review L-b: not while the appointment is live.
    expect(await attempt(patientCtx, sql, [apt()])).toEqual(NO_ROWS);
  });

  it('leaves staff cancellation (hospital scope) unchanged, including every column', async () => {
    const outcome = await attempt(
      staffA,
      `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'Clinic cancelled', notes = 'staff note',
              starts_at = starts_at + interval '1 day' WHERE id = $1`,
      [apt()],
    );
    expect(outcome).toEqual(ONE_ROW);
  });
});

describe('hospital and system scope: own-hospital writes are unchanged', () => {
  /** UPDATE, DELETE, then INSERT (after the delete no unique key can collide), in one rolled-back transaction. */
  async function writes(context: Context, table: Table): Promise<Outcome[]> {
    return probe(context, async (query) => {
      const outcomes: Outcome[] = [];
      const statements = [
        touch(table, staffKey(table)),
        remove(table, staffKey(table)),
        // The fixture survives the refused hard delete, so the new row must not
        // collide with it: the appointment a day later (overlap guard), the
        // record for a patient with none at hospital A yet (one per patient and hospital).
        table.name === 'appointments'
          ? insertSql(table.name, { ...table.row('probe', staffPatient(table)), starts_at: future(31) })
          : table.name === 'hospital_medical_records'
            ? probeInsert(table, id.patientB)
            : probeInsert(table, staffPatient(table)),
      ];
      for (const statement of statements) {
        try {
          const result = await query(statement.sql, statement.params);
          outcomes.push({ code: 'ok', rows: result.rowCount ?? 0 });
        } catch (error) {
          outcomes.push({ code: (error as { code?: string }).code ?? 'unknown', rows: 0 });
          throw error;
        }
      }
      return outcomes;
    });
  }

  /**
   * Clinical roots and their history carry a RESTRICTIVE `<table>_no_hard_delete`
   * policy (migration 20261205110100, WS4-H2): no scope, system included,
   * hard-deletes them as the runtime role, so the DELETE matches no row there.
   */
  const NO_HARD_DELETE = new Set([
    'medical_records', 'lab_orders', 'lab_results', 'prescriptions', 'appointments', 'hospital_medical_records',
    'patients', 'record_versions', 'appointment_events', 'lab_timeline_events', 'prescription_history_entries',
    'prescription_timeline_events', 'record_timeline_events',
    // #278 (20261213100000): a record edit soft-deletes its diagnoses and plan lines.
    'record_diagnoses', 'record_treatment_plan_items',
    // 20261231110400: the clinical rows that the application only retires.
    'patient_notes', 'patient_allergies', 'patient_medications', 'patient_medical_history', 'patient_vital_signs',
    'patient_clinical_alerts', 'patient_documents', 'patient_studies', 'hospital_medical_record_conditions',
    'record_notes', 'record_allergies', 'record_medications', 'record_attachments', 'lab_attachments',
    'prescription_notes',
  ]);
  const expectedWrites = (table: Table): Outcome[] => [
    table.name in HISTORY ? NO_ROWS : ONE_ROW,
    NO_HARD_DELETE.has(table.name) ? NO_ROWS : ONE_ROW,
    ONE_ROW,
  ];

  it.each(Object.entries(HISTORY))('%s: what an entry says cannot be changed, by staff or by a job', async (name, column) => {
    const entry = where(byName(name));
    for (const context of [staffA, system]) {
      expect(
        await attempt(context, `UPDATE ${name} SET ${column} = 'rewritten' WHERE ${entry.sql}`, entry.params),
      ).toEqual(NO_ROWS);
    }
  });

  it.each(['patient_notes', 'record_notes'])('%s: edited, signed and retired as before, and removed at no point', async (name) => {
    const note = where(byName(name));
    const statements: [string, number][] = [
      [`UPDATE ${name} SET body = 'edited' WHERE ${note.sql}`, 1],
      [`DELETE FROM ${name} WHERE ${note.sql}`, 0],
      [`UPDATE ${name} SET signed = true, signed_at = now() WHERE ${note.sql}`, 1],
      [`DELETE FROM ${name} WHERE ${note.sql}`, 0],
      [`UPDATE ${name} SET deleted_at = now() WHERE ${note.sql}`, 1],
    ];
    await probe(staffA, async (query) => {
      for (const [sql, rows] of statements) expect((await query(sql, note.params)).rowCount, sql).toBe(rows);
    });
  });

  it('a removed account leaves its entries without its name, as before', async () => {
    const actor = randomUUID();
    const entry = where(byName('record_timeline_events'));
    await seedUser(actor, 'history');
    try {
      await owner.query(`UPDATE record_timeline_events SET actor_id = '${actor}' WHERE ${entry.sql}`, entry.params);
      const left = await probe(system, async (query) => {
        expect((await query('DELETE FROM users WHERE id = $1', [actor])).rowCount).toBe(1);
        return (await query(`SELECT actor_id FROM record_timeline_events WHERE ${entry.sql}`, entry.params)).rows;
      });
      expect(left).toEqual([{ actor_id: null }]);
    } finally {
      await owner.query('DELETE FROM users WHERE id = $1', [actor]);
    }
  });

  it.each(
    TABLES.filter((t) => !RETIRED.has(t.name) && !ADMIN_DECIDES.has(t.name)).map(
      (t) => [t.name, t] as const,
    ),
  )('%s: hospital A staff can UPDATE, DELETE and INSERT', async (_name, table) => {
    expect(await writes(staffA, table)).toEqual(expectedWrites(table));
  });

  it.each(TABLES.filter((t) => ADMIN_DECIDES.has(t.name)).map((t) => [t.name, t] as const))(
    '%s: hospital A staff read it and write nothing',
    async (_name, table) => {
      const [read, update, del] = [select(table), touch(table), remove(table)];
      expect(await attempt(staffA, read.sql, read.params)).toEqual(ONE_ROW);
      expect(await attempt(staffA, update.sql, update.params)).toEqual(NO_ROWS);
      expect(await attempt(staffA, del.sql, del.params)).toEqual(NO_ROWS);
      const insert = probeInsert(table, staffPatient(table));
      expect(await attempt(staffA, insert.sql, insert.params)).toEqual(REFUSED_INSERT);
    },
  );

  it.each(TABLES.filter((t) => RETIRED.has(t.name)).map((t) => [t.name, t] as const))(
    '%s is retired: hospital A staff can neither read nor write it',
    async (_name, table) => {
      const [read, update, del] = [select(table), touch(table), remove(table)];
      expect(await attempt(system, read.sql, read.params)).toEqual(ONE_ROW);
      expect(await attempt(staffA, read.sql, read.params)).toEqual(NO_ROWS);
      expect(await attempt(staffA, update.sql, update.params)).toEqual(NO_ROWS);
      expect(await attempt(staffA, del.sql, del.params)).toEqual(NO_ROWS);
      const insert = probeInsert(table, staffPatient(table));
      expect(await attempt(staffA, insert.sql, insert.params)).toEqual(REFUSED_INSERT);
    },
  );

  it.each(TABLES.map((t) => [t.name, t] as const))(
    '%s: system can UPDATE, DELETE and INSERT',
    async (_name, table) => {
      expect(await writes(system, table)).toEqual(expectedWrites(table));
    },
  );

  it.each(TABLES.map((t) => [t.name, t] as const))(
    '%s: platform scope cannot write',
    async (_name, table) => {
      const platform: Context = { scope: 'platform', userId: id.approverA };
      const insert = probeInsert(table, staffPatient(table));
      const inserted = await attempt(platform, insert.sql, insert.params);
      expect(['42501', '23514']).toContain(inserted.code);
      expect(
        await attempt(
          platform,
          touch(table, staffKey(table)).sql,
          touch(table, staffKey(table)).params,
        ),
      ).toEqual(NO_ROWS);
      expect(
        await attempt(
          platform,
          remove(table, staffKey(table)).sql,
          remove(table, staffKey(table)).params,
        ),
      ).toEqual(NO_ROWS);
    },
  );

  // Migration 20261231080000: the trigger function runs with the writer's rights, so its row lock and its
  // UPDATE both have to pass the policies of `lab_orders`.
  it('two overlapping result writes by hospital A staff leave the critical flag right', async () => {
    const order = parentId['lab_orders'] as string;
    const writers = new Pool({ connectionString: runtimeUrl(), max: 2 });
    const [first, second] = [await writers.connect(), await writers.connect()];
    const write = (client: typeof first, analyte: string, flag: string) =>
      client.query(
        `INSERT INTO lab_results (lab_order_id, analyte, value_text, value_numeric, unit, ref_text, flag, updated_at)
         VALUES ($1, $2, '7.1', 7.1, 'mmol/L', '3.5-5.1', $3::lab_result_flag, now())`,
        [order, analyte, flag],
      );
    const flag = async () =>
      (await owner.query<{ f: boolean }>('SELECT has_critical_result AS f FROM lab_orders WHERE id = $1', [order])).rows[0]?.f;
    try {
      expect(await flag()).toBe(false);
      for (const client of [first, second]) {
        await client.query('BEGIN');
        await setContext((sql, params) => client.query(sql, params), staffA);
      }
      const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      await write(first, 'Overlap potassium', 'critical-high');
      const waiting = write(second, 'Overlap sodium', 'normal');
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i += 1) {
        const wait = await owner.query('SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted', [pid]);
        blocked = wait.rowCount !== 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(blocked).toBe(true);
      await first.query('COMMIT');
      await waiting;
      await second.query('COMMIT');
      expect(await flag()).toBe(true);
    } finally {
      for (const client of [first, second]) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      await writers.end();
      await owner.query(`DELETE FROM lab_results WHERE lab_order_id = $1 AND analyte LIKE 'Overlap %'`, [order]);
    }
  });

  it('hospital B, with no grant, neither sees nor writes hospital A’s rows', async () => {
    for (const table of TABLES.filter((t) => t.kind !== 'identity')) {
      expect(await attempt(staffB, select(table).sql, select(table).params), table.name).toEqual(
        NO_ROWS,
      );
      expect(await attempt(staffB, touch(table).sql, touch(table).params), table.name).toEqual(
        NO_ROWS,
      );
      expect(await attempt(staffB, remove(table).sql, remove(table).params), table.name).toEqual(
        NO_ROWS,
      );
      const insert = probeInsert(table, staffPatient(table));
      expect(['42501', '23514'], table.name).toContain(
        (await attempt(staffB, insert.sql, insert.params)).code,
      );
    }
  });
});

/**
 * ADR-059 (20261206161000): controlled access reaches only the approved data
 * categories. The fixtures below grant every category; a table reads under
 * the grant only if a category names it (children follow their parent, and
 * the insurance follows `patients`, i.e. `identity`). Every other
 * clinical table is deny-by-default.
 */
const ALL_CATEGORIES = "ARRAY['identity','records','labs','prescriptions','allergies']";
const CATEGORY_OF: Readonly<Record<string, string>> = {
  hospital_medical_records: 'identity',
  medical_records: 'records',
  lab_orders: 'labs',
  prescriptions: 'prescriptions',
  patient_allergies: 'allergies',
};
function controlledCategory(table: Table): string | null {
  if (RETIRED.has(table.name)) return null;
  // Not the contacts: each hospital's are its own, and no grant opens them (ADR-065).
  if (table.name === 'patient_emergency_contacts') return null;
  if (table.kind === 'identity') return 'identity';
  const root = table.kind === 'child' ? table.name.replace(/_.*$/, '') : table.name;
  if (table.kind === 'child') {
    return { record: 'records', lab: 'labs', prescription: 'prescriptions' }[root] ?? null;
  }
  return CATEGORY_OF[root] ?? null;
}

describe.each([
  [
    'an ACTIVE exceptional-access grant',
    async (): Promise<string> => {
      const grant = randomUUID();
      await owner.query(
        `INSERT INTO exceptional_access_grants
           (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
            reason, status, requires_approval, approver_user_id, reauthenticated_at, duration_minutes,
            starts_at, expires_at, updated_at)
         VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ${ALL_CATEGORIES}, 'Emergency transfer of care',
                 'ACTIVE', true, $6, now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
        [grant, id.requesterB, id.hospitalA, id.patientA, id.hmrA, id.approverA],
      );
      return grant;
    },
    'exceptional_access_grants',
  ],
  [
    'an APPROVED information request',
    async (): Promise<string> => {
      const request = randomUUID();
      await owner.query(
        `INSERT INTO information_requests
           (id, requester_user_id, requester_hospital_id, target_hospital_id, patient_id,
            hospital_medical_record_id, requested_items, reason, status, approved_items, decided_by, decided_at,
            share_expires_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, ${ALL_CATEGORIES}, 'Continuity of care request', 'APPROVED', ${ALL_CATEGORIES},
                 $7, now(), now() + interval '1 day', now())`,
        [request, id.requesterB, id.hospitalB, id.hospitalA, id.patientA, id.hmrA, id.approverA],
      );
      return request;
    },
    'information_requests',
  ],
] as const)(
  'controlled access (#85): %s is read-only through the whole tree',
  (_label, grantAccess, grantTable) => {
    let granted = '';
    beforeAll(async () => {
      granted = await grantAccess();
    });
    afterAll(async () => {
      await owner.query(`DELETE FROM ${grantTable} WHERE id = $1`, [granted]);
    });

    it('is effective: hospital B reads hospital A’s patient', async () => {
      expect(await attempt(staffB, 'SELECT 1 FROM patients WHERE id = $1', [id.patientA])).toEqual(
        ONE_ROW,
      );
      expect(
        await attempt(staffB, 'SELECT 1 FROM hospital_medical_records WHERE id = $1', [id.hmrA]),
      ).toEqual(ONE_ROW);
    });

    it.each(TABLES.map((t) => [t.name, t] as const))(
      '%s: B reads A’s row only if a granted category names it; INSERT, UPDATE and DELETE are refused',
      async (_name, table) => {
        expect(await attempt(staffB, select(table).sql, select(table).params)).toEqual(
          controlledCategory(table) === null ? NO_ROWS : ONE_ROW,
        );
        const insert = probeInsert(table);
        const inserted = await attempt(staffB, insert.sql, insert.params);
        expect(refusedInsert(table.name), table.name).toContain(inserted.code);
        expect(await attempt(staffB, touch(table).sql, touch(table).params)).toEqual(NO_ROWS);
        expect(await attempt(staffB, remove(table).sql, remove(table).params)).toEqual(NO_ROWS);
      },
    );

    it('patients: B cannot update or delete the patient row', async () => {
      expect(
        await attempt(staffB, 'UPDATE patients SET phone = $1 WHERE id = $2', [
          '+1 555 999 9999',
          id.patientA,
        ]),
      ).toEqual(NO_ROWS);
      expect(await attempt(staffB, 'DELETE FROM patients WHERE id = $1', [id.patientA])).toEqual(
        NO_ROWS,
      );
    });

    it('A’s own staff still write while the grant is live', async () => {
      for (const table of TABLES.filter((t) => t.kind !== 'parent' && !RETIRED.has(t.name))) {
        expect(await attempt(staffA, touch(table).sql, touch(table).params), table.name).toEqual(
          table.name in HISTORY ? NO_ROWS : ONE_ROW,
        );
      }
    });
  },
);
