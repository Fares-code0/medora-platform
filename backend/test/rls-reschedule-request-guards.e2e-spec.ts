/**
 * appointment_reschedule_requests under the runtime role (#86;
 * migration 20261208110000_reschedule_request_patient_guards).
 *
 * Every assertion runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS) over a
 * `pg` pool, with the signed tenant context set transaction-locally as
 * `TenantContextAdapter` sets it. Fixtures are written by the owner; every probe
 * runs in a transaction that is always rolled back.
 *
 * Outcomes are `ok` (with the row count) or the SQLSTATE of the refusal: RLS
 * refuses an INSERT with 42501, and the patient trigger an UPDATE with 42501;
 * the all-scope transition guard refuses with 55000.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { RESCHEDULE_REQUEST_EXPIRED_REASON } from '../src/modules/appointments/services/patient-appointment.policy';
import type { TenantScope } from '../src/shared/database';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_rls_rrg_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 10);

interface Context {
  readonly scope: string;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}
interface Outcome {
  readonly code: string;
  readonly rows: number;
}

let owner: Client;
let pool: Pool;

const id = {
  hospital: randomUUID(),
  patient: randomUUID(),
  otherPatient: randomUUID(),
  hmr: randomUUID(),
  otherHmr: randomUUID(),
  patientUser: randomUUID(),
  otherUser: randomUUID(),
  docUser: randomUUID(),
  doctor: randomUUID(),
  employment: randomUUID(),
  apt: randomUUID(),
  apt2: randomUUID(),
  otherApt: randomUUID(),
  slot: randomUUID(),
  slot2: randomUUID(),
  // One pending request per appointment (one-pending index), plus decided ones.
  pending: randomUUID(),
  approved: randomUUID(),
  rejected: randomUUID(),
  withdrawn: randomUUID(),
  superseded: randomUUID(),
};
let visitType = '';

const patientCtx: Context = { scope: 'patient', patientId: id.patient, userId: id.patientUser };
const otherPatientCtx: Context = {
  scope: 'patient',
  patientId: id.otherPatient,
  userId: id.otherUser,
};
const staff: Context = { scope: 'hospital', hospitalId: id.hospital, userId: id.docUser };
const system: Context = { scope: 'system' };

const future = (days: number): Date => new Date(Date.now() + days * 86_400_000);

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

type Query = (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;

async function probe<T>(context: Context, work: (query: Query) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const signed = contextStatement({
      scope: context.scope as TenantScope,
      hospitalId: context.hospitalId,
      userId: context.userId,
      patientId: context.patientId,
    });
    await client.query(signed.text, signed.values);
    return await work((sql, params) => client.query(sql, params));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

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

const OK1: Outcome = { code: 'ok', rows: 1 };
const REFUSED: Outcome = { code: '42501', rows: 0 };

/** A role-side INSERT of a request on `apt` (the fixtures hold the pending one; probes roll back). */
function insertRequest(
  extra: Record<string, unknown> = {},
  appointment: string = id.apt2,
  slot: string = id.slot,
): { sql: string; params: unknown[] } {
  const row: Record<string, unknown> = {
    appointment_id: appointment,
    hospital_id: id.hospital,
    doctor_employment_id: id.employment,
    requested_slot_id: slot,
    updated_at: new Date(),
    ...extra,
  };
  const cols = Object.keys(row);
  return {
    sql: `INSERT INTO appointment_reschedule_requests (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    params: Object.values(row),
  };
}

async function seedUser(userId: string, local: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Rls', 'Rrg', 'Rls Rrg', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = 'doctor'`,
    [userId, `usr_r_${local}_${userId.slice(0, 8)}`.slice(0, 40), `${local}.${userId.slice(0, 8)}@rls-rrg.e2e.test`],
  );
}

async function seedAppointment(apt: string, patient: string, hmr: string, label: string, days: number): Promise<void> {
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason, status,
                               updated_at, hospital_id, hospital_medical_record_id, doctor_employment_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'rrg probe', 'confirmed', now(), $7, $8, $9)`,
    [apt, `APT-${label}${TAG}`.slice(0, 20), patient, id.doctor, visitType, future(days), id.hospital, hmr, id.employment],
  );
}

async function seedRequest(requestId: string, appointment: string, status: string, extra: Record<string, unknown> = {}): Promise<void> {
  const decided = status === 'pending' ? null : new Date();
  const row: Record<string, unknown> = {
    id: requestId,
    appointment_id: appointment,
    hospital_id: id.hospital,
    doctor_employment_id: id.employment,
    requested_slot_id: id.slot,
    status,
    decided_at: decided,
    updated_at: new Date(),
    ...(status === 'rejected' ? { decision_reason: 'no capacity' } : {}),
    ...extra,
  };
  const cols = Object.keys(row);
  await owner.query(
    `INSERT INTO appointment_reschedule_requests (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  await installContextKey(owner);

  visitType =
    (await owner.query<{ id: string }>('SELECT id FROM visit_types ORDER BY created_at, id LIMIT 1')).rows[0]?.id ?? '';
  if (visitType === '') throw new Error('seeded visit_types is empty');

  await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
    id.hospital,
    `hsp_r_${id.hospital.slice(0, 8)}`,
    `RLS Rrg Hospital ${id.hospital.slice(0, 8)}`,
  ]);
  for (const [user, local] of [
    [id.docUser, 'doc'],
    [id.patientUser, 'pat'],
    [id.otherUser, 'oth'],
  ] as const) {
    await seedUser(user, local);
  }
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Dr Rls Rrg', 'General', $3, $4, '+1 555 000 0002', now())`,
    [id.doctor, id.docUser, `LIC-R-${TAG}`, `doctor.${TAG}@rls-rrg.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    id.employment,
    id.doctor,
    id.hospital,
  ]);
  for (const [patient, record, mrn] of [
    [id.patient, id.hmr, 'P'],
    [id.otherPatient, id.otherHmr, 'O'],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       VALUES ($1, $2, $3, 'Rls Rrg Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
      [patient, `PT-R${patient.slice(0, 7)}`, `MRN-R-${mrn}${patient.slice(0, 6)}`],
    );
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [record, patient, id.hospital],
    );
  }
  for (const slot of [id.slot, id.slot2]) {
    await owner.query(
      `INSERT INTO published_slots (id, hospital_id, doctor_employment_id, starts_at, duration_minutes)
       VALUES ($1, $2, $3, $4, 30)`,
      [slot, id.hospital, id.employment, future(slot === id.slot ? 40 : 41)],
    );
  }
  await seedAppointment(id.apt, id.patient, id.hmr, 'A', 30);
  await seedAppointment(id.apt2, id.patient, id.hmr, 'B', 32);
  await seedAppointment(id.otherApt, id.otherPatient, id.otherHmr, 'O', 34);
  // The patient's pending request, and decided ones (on appointment 2, one at a time they cannot be pending).
  await seedRequest(id.pending, id.apt, 'pending');
  await seedRequest(id.approved, id.apt2, 'approved', { decided_by: id.docUser, requested_by: id.patientUser });
  await seedRequest(id.rejected, id.apt2, 'rejected', { decided_by: id.docUser });
  await seedRequest(id.withdrawn, id.apt2, 'withdrawn');
  await seedRequest(id.superseded, id.apt2, 'superseded', { decision_reason: 'expired' });

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM appointment_reschedule_requests WHERE hospital_id = $1', [id.hospital]);
  await owner.query('DELETE FROM appointments WHERE hospital_id = $1', [id.hospital]);
  await owner.query('DELETE FROM published_slots WHERE hospital_id = $1', [id.hospital]);
  await owner.query('DELETE FROM hospital_medical_records WHERE hospital_id = $1', [id.hospital]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [[id.patient, id.otherPatient]]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [id.employment]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [id.doctor]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[id.docUser, id.patientUser, id.otherUser]]);
  await owner.query('DELETE FROM hospitals WHERE id = $1', [id.hospital]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

const update = (set: string, requestId: string = id.pending): { sql: string; params: unknown[] } => ({
  sql: `UPDATE appointment_reschedule_requests SET ${set}, updated_at = now() WHERE id = $1`,
  params: [requestId],
});
async function patientUpdate(set: string, requestId: string = id.pending, ctx: Context = patientCtx): Promise<Outcome> {
  const u = update(set, requestId);
  return attempt(ctx, u.sql, u.params);
}

describe('patient-scope INSERT (#86)', () => {
  it('admits the application create: pending, no decision fields, own user as requester', async () => {
    const own = insertRequest({ requested_by: id.patientUser });
    expect(await attempt(patientCtx, own.sql, own.params)).toEqual(OK1);
    const anonymous = insertRequest();
    expect(await attempt(patientCtx, anonymous.sql, anonymous.params)).toEqual(OK1);
  });

  it.each([
    ['approved', { status: 'approved', decided_at: new Date() }],
    ['rejected', { status: 'rejected', decided_at: new Date(), decision_reason: 'x' }],
    ['withdrawn', { status: 'withdrawn', decided_at: new Date() }],
    ['superseded', { status: 'superseded', decided_at: new Date() }],
    ['pending with decided_by', { decided_by: id.docUser }],
    ['pending with decision_reason', { decision_reason: 'forged' }],
    ['pending with decided_at (also the CHECK)', { decided_at: new Date() }],
    ['requested_by another user', { requested_by: id.otherUser }],
  ])('refuses %s', async (_label, extra) => {
    const i = insertRequest(extra);
    const out = await attempt(patientCtx, i.sql, i.params);
    expect(out.code).not.toBe('ok');
    expect(['42501', '23514']).toContain(out.code);
  });

  it('still refuses another patient’s appointment', async () => {
    const i = insertRequest({}, id.otherApt);
    expect(await attempt(patientCtx, i.sql, i.params)).toEqual(REFUSED);
  });

  it('leaves hospital and system scope unrestricted by the patient term', async () => {
    const decided = insertRequest({ status: 'rejected', decided_at: new Date(), decision_reason: 'x', decided_by: id.docUser });
    expect(await attempt(staff, decided.sql, decided.params)).toEqual(OK1);
    expect(await attempt(system, decided.sql, decided.params)).toEqual(OK1);
  });
});

describe('patient-scope UPDATE (#86)', () => {
  it('admits withdraw and supersede (and the lazy expiry reason)', async () => {
    expect(await patientUpdate(`status = 'withdrawn', decided_at = now()`)).toEqual(OK1);
    expect(await patientUpdate(`status = 'superseded', decided_at = now()`)).toEqual(OK1);
    expect(await patientUpdate(`status = 'superseded', decision_reason = 'expired', decided_at = now()`)).toEqual(OK1);
  });

  it.each([
    ['approve', `status = 'approved', decided_at = now()`],
    ['reject', `status = 'rejected', decided_at = now(), decision_reason = 'x'`],
    ['withdraw with decided_by', `status = 'withdrawn', decided_at = now(), decided_by = '${id.docUser}'`],
    ['withdraw with a decision_reason', `status = 'withdrawn', decided_at = now(), decision_reason = 'forged'`],
    ['supersede with a custom reason', `status = 'superseded', decided_at = now(), decision_reason = 'forged'`],
    ['re-point the appointment', `appointment_id = '${id.apt2}'`],
    ['move the slot', `requested_slot_id = '${id.slot2}'`],
    ['change requested_by', `requested_by = '${id.otherUser}'`],
    ['change the note', `note = 'edited'`],
    ['set decided_by on a pending row', `decided_by = '${id.docUser}'`],
    ['set a reason on a pending row', `decision_reason = 'forged'`],
    ['withdraw and move the slot', `status = 'withdrawn', decided_at = now(), requested_slot_id = '${id.slot2}'`],
  ])('refuses %s', async (_label, set) => {
    const out = await patientUpdate(set);
    expect(out.code).not.toBe('ok');
    expect(['42501', '23514']).toContain(out.code);
  });

  it.each([
    ['approved', 'approved'],
    ['rejected', 'rejected'],
    ['withdrawn', 'withdrawn'],
    ['superseded', 'superseded'],
  ])('refuses any change to a %s request', async (_label, key) => {
    const target = id[key as keyof typeof id];
    expect((await patientUpdate(`status = 'withdrawn', decided_at = now()`, target)).code).toBe('42501');
    expect((await patientUpdate(`note = 'x'`, target)).code).toBe('42501');
  });

  it('matches no row of another patient', async () => {
    expect(await patientUpdate(`status = 'withdrawn', decided_at = now()`, id.pending, otherPatientCtx)).toEqual({
      code: 'ok',
      rows: 0,
    });
  });
});

describe('hospital and system scope behave as before (#86)', () => {
  it('staff approve: the request and the appointment move together', async () => {
    await probe(staff, async (query) => {
      expect(
        (
          await query(
            `UPDATE appointment_reschedule_requests SET status = 'approved', decided_at = now(), decided_by = $2, updated_at = now()
              WHERE id = $1 AND status = 'pending'`,
            [id.pending, id.docUser],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await query(
            `UPDATE appointments SET published_slot_id = s.id, starts_at = s.starts_at, duration_min = s.duration_minutes, updated_at = now()
               FROM published_slots s WHERE appointments.id = $1 AND s.id = $2`,
            [id.apt, id.slot],
          )
        ).rowCount,
      ).toBe(1);
    });
  });

  it('staff approve of a non-pending request matches nothing (the application WHERE) and the row cannot change', async () => {
    expect(
      await attempt(staff, `UPDATE appointment_reschedule_requests SET status = 'approved', decided_at = now(), updated_at = now() WHERE id = $1 AND status = 'pending'`, [id.rejected]),
    ).toEqual({ code: 'ok', rows: 0 });
    expect(
      (await attempt(staff, `UPDATE appointment_reschedule_requests SET status = 'approved', decided_at = now(), updated_at = now() WHERE id = $1`, [id.rejected])).code,
    ).toBe('55000');
  });

  it('staff reject with its reason, and system supersede, succeed', async () => {
    expect(
      await attempt(staff, `UPDATE appointment_reschedule_requests SET status = 'rejected', decision_reason = 'no capacity', decided_at = now(), decided_by = $2, updated_at = now() WHERE id = $1`, [id.pending, id.docUser]),
    ).toEqual(OK1);
    expect(
      await attempt(system, `UPDATE appointment_reschedule_requests SET status = 'superseded', decision_reason = 'expired', decided_at = now(), updated_at = now() WHERE id = $1`, [id.pending]),
    ).toEqual(OK1);
  });
});

describe('the all-scope terminal-state guard (#86)', () => {
  it.each(['approved', 'rejected', 'withdrawn', 'superseded'])('a %s request never changes again, in any scope', async (status) => {
    const target = id[status as keyof typeof id];
    for (const ctx of [staff, system]) {
      expect((await attempt(ctx, `UPDATE appointment_reschedule_requests SET status = 'pending', decided_at = NULL, updated_at = now() WHERE id = $1`, [target])).code).toBe('55000');
      expect((await attempt(ctx, `UPDATE appointment_reschedule_requests SET note = 'x' WHERE id = $1`, [target])).code).toBe('55000');
      expect((await attempt(ctx, `UPDATE appointment_reschedule_requests SET decision_reason = 'x' WHERE id = $1`, [target])).code).toBe('55000');
    }
  });

  it('admits an updated_at touch and the ON DELETE SET NULL of its users', async () => {
    expect(await attempt(system, `UPDATE appointment_reschedule_requests SET updated_at = now() WHERE id = $1`, [id.approved])).toEqual(OK1);
    // The referential action itself, run by the owner on a disposable user, proves the guard lets it through
    // on a decided row that names the user as requester and decider.
    const spare = randomUUID();
    await seedUser(spare, 'spr');
    await owner.query('ALTER TABLE appointment_reschedule_requests DISABLE TRIGGER appointment_reschedule_requests_b_transition_guard');
    try {
      await owner.query('UPDATE appointment_reschedule_requests SET requested_by = $2, decided_by = $2 WHERE id = $1', [id.approved, spare]);
    } finally {
      await owner.query('ALTER TABLE appointment_reschedule_requests ENABLE TRIGGER appointment_reschedule_requests_b_transition_guard');
    }
    await owner.query('DELETE FROM users WHERE id = $1', [spare]);
    const row = (await owner.query<{ requested_by: string | null; decided_by: string | null }>('SELECT requested_by, decided_by FROM appointment_reschedule_requests WHERE id = $1', [id.approved])).rows[0];
    expect(row?.requested_by).toBeNull();
    expect(row?.decided_by).toBeNull();
  });
});

describe('referential SET NULL under patient scope (#86)', () => {
  it('lets a user deletion null requested_by on a pending row, while a direct patient statement still cannot', async () => {
    const spare = randomUUID();
    await seedUser(spare, 'sp2');
    await owner.query('UPDATE appointment_reschedule_requests SET requested_by = $2 WHERE id = $1', [id.pending, spare]);
    try {
      expect((await patientUpdate(`requested_by = NULL`)).code).toBe('42501');
      await owner.query('BEGIN');
      try {
        const signed = contextStatement({ scope: 'patient', userId: id.patientUser, patientId: id.patient });
        await owner.query(signed.text, signed.values);
        await owner.query('DELETE FROM users WHERE id = $1', [spare]);
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
      }
      const row = (await owner.query<{ requested_by: string | null }>('SELECT requested_by FROM appointment_reschedule_requests WHERE id = $1', [id.pending])).rows[0];
      expect(row?.requested_by).toBeNull();
    } finally {
      await owner.query('DELETE FROM users WHERE id = $1', [spare]);
    }
  });
});

describe('the application constant behind the patient guard', () => {
  it('RESCHEDULE_REQUEST_EXPIRED_REASON is the literal the trigger admits', () => {
    expect(RESCHEDULE_REQUEST_EXPIRED_REASON).toBe('expired');
  });
});

describe('the two guards are installed', () => {
  it('names them', async () => {
    const triggers = (
      await owner.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.appointment_reschedule_requests'::regclass AND NOT tgisinternal ORDER BY 1`,
      )
    ).rows.map((r) => r.tgname);
    expect(triggers).toEqual(
      expect.arrayContaining([
        'appointment_reschedule_requests_a_patient_guard',
        'appointment_reschedule_requests_b_transition_guard',
      ]),
    );
  });
});
