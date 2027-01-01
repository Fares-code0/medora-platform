/**
 * Outbox isolation and table ownership (WS-B migrations 20261205122000–
 * 20261205125000): D-09 domain_events, D-07 satisfaction_surveys, D-08
 * patient_access_grants, audit findings F-09 (notification_deliveries) and
 * F-10 (first conversation participant).
 *
 * As the real restricted runtime role, with transaction-local context.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withoutClinicalContent } from '../src/shared/outbox/prisma-outbox';

import type { TenantScope } from '../src/shared/database/tenant-context';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_db_events_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;

interface Context {
  readonly scope?: string;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}

let owner: Client;
let pool: Pool;

const id = () => randomUUID();
const ids = {
  hospitalA: id(),
  hospitalB: id(),
  doctorUserA: id(),
  doctorUserA2: id(),
  doctorUserB: id(),
  patientUser: id(),
  doctorA: id(),
  employmentA: id(),
  doctorA2: id(),
  employmentA2: id(),
  patient: id(),
  hmrA: id(),
  visitType: id(),
  appointment: id(),
  appointment2: id(),
  survey: id(),
  notification: id(),
  conversation: id(),
  grant: id(),
};
const tag = ids.hospitalA.slice(0, 8);
const TOPIC = `test.db_events.${tag}`;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

async function as<T>(context: Context, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Signed, as the application sets it (D-01); an empty context sets nothing.
    if (context.scope !== undefined || context.userId !== undefined) {
      const signed = contextStatement({
        scope: (context.scope ?? '') as TenantScope,
        hospitalId: context.hospitalId,
        userId: context.userId,
        patientId: context.patientId,
      });
      await client.query(signed.text, signed.values);
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const rows = (context: Context, sql: string, params: unknown[] = []) =>
  as(context, async (client) => (await client.query(sql, params)).rowCount ?? 0);

async function code(context: Context, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await as(context, (client) => client.query(sql, params));
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'error';
  }
}

async function seedUser(userId: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Events', 'Probe', 'Events Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_dep_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@db-events.e2e.test`, role],
  );
}

const hospitalA = () => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA });
const hospitalB = () => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserB });

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await installContextKey(owner);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  for (const hospital of [ids.hospitalA, ids.hospitalB]) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_dep_${hospital.slice(0, 8)}`,
      `Events Hospital ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.doctorUserA, 'doca', 'doctor');
  await seedUser(ids.doctorUserA2, 'doca2', 'doctor');
  await seedUser(ids.doctorUserB, 'docb', 'doctor');
  await seedUser(ids.patientUser, 'pat', 'patient');
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Events Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
    [ids.doctorA, ids.doctorUserA, `LIC-DEP-${tag}`, `doctor.${tag}@db-events.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA,
    ids.doctorA,
    ids.hospitalA,
  ]);
  // The colleague works at hospital A too: only its current staff join its conversations.
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Events Colleague', 'GP', $3, $4, '+1 555 000 0003', now())`,
    [ids.doctorA2, ids.doctorUserA2, `LIC-DEP2-${tag}`, `doctor2.${tag}@db-events.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA2,
    ids.doctorA2,
    ids.hospitalA,
  ]);
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
     VALUES ($1, $2, $3, 'Events Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
    [ids.patient, `PT-DEP${tag}`, `MRN-DEP-${tag}`, ids.patientUser],
  );
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.hmrA, ids.patient, ids.hospitalA],
  );
  await owner.query(`INSERT INTO visit_types (id, name, position, updated_at) VALUES ($1, $2, 901, now())`, [
    ids.visitType,
    `Events visit ${tag}`,
  ]);
  for (const [appointment, n, days] of [
    [ids.appointment, '1', 401],
    [ids.appointment2, '2', 402],
  ] as const) {
    await owner.query(
      `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason,
                                 hospital_id, hospital_medical_record_id, doctor_employment_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $9), 'Events reason', $6, $7, $8, now())`,
      [appointment, `APT-DEP${n}${tag}`, ids.patient, ids.doctorA, ids.visitType, ids.hospitalA, ids.hmrA,
        ids.employmentA, days],
    );
  }
  // A writer that "forgets" or forges hospital_id: the trigger derives it.
  await owner.query(
    `INSERT INTO satisfaction_surveys (id, appointment_id, patient_id, doctor_id, rating, comment, hospital_id)
     VALUES ($1, $2, $3, $4, 4, 'The wait was long', $5)`,
    [ids.survey, ids.appointment, ids.patient, ids.doctorA, ids.hospitalB],
  );
  await owner.query(
    `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender)
     VALUES ($1, $2, 'Probe', 'Probe', 'system', 'update', 'test')`,
    [ids.notification, ids.doctorUserA],
  );
  await owner.query(`INSERT INTO conversations (id, staff_hospital_id, updated_at) VALUES ($1, $2, now())`, [
    ids.conversation,
    ids.hospitalA,
  ]);
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM domain_events WHERE topic LIKE $1', [`${TOPIC}%`]);
  await owner.query('DELETE FROM patient_access_grants WHERE patient_id = $1', [ids.patient]);
  await owner.query('DELETE FROM conversation_participants WHERE conversation_id = $1', [ids.conversation]);
  await owner.query('DELETE FROM conversations WHERE id = $1', [ids.conversation]);
  await owner.query('DELETE FROM notification_deliveries WHERE notification_id = $1', [ids.notification]);
  await owner.query('DELETE FROM notifications WHERE id = $1', [ids.notification]);
  await owner.query('DELETE FROM satisfaction_surveys WHERE appointment_id = ANY($1::uuid[])', [[ids.appointment, ids.appointment2]]);
  await owner.query('DELETE FROM appointment_events WHERE appointment_id = ANY($1::uuid[])', [[ids.appointment, ids.appointment2]]);
  await owner.query('DELETE FROM appointments WHERE id = ANY($1::uuid[])', [[ids.appointment, ids.appointment2]]);
  await owner.query('DELETE FROM visit_types WHERE id = $1', [ids.visitType]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = $1', [ids.hmrA]);
  await owner.query('DELETE FROM patients WHERE id = $1', [ids.patient]);
  await owner.query('DELETE FROM doctor_employments WHERE id = ANY($1::uuid[])', [[ids.employmentA, ids.employmentA2]]);
  await owner.query('DELETE FROM doctors WHERE id = ANY($1::uuid[])', [[ids.doctorA, ids.doctorA2]]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
    [ids.doctorUserA, ids.doctorUserA2, ids.doctorUserB, ids.patientUser],
  ]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, async () => {
    await dropTestRole(owner, ROLE);
  });
  await owner.end();
});

const publish = (context: Context, suffix: string, hospitalId: string | null = null) =>
  code(
    context,
    `INSERT INTO domain_events (topic, payload, dedupe_key, hospital_id) VALUES ($1, '{}'::jsonb, $1, $2)
     ON CONFLICT DO NOTHING`,
    [`${TOPIC}.${suffix}`, hospitalId],
  );

describe('domain_events: requests append, the relay (system) reads (D-09)', () => {
  it('a hospital appends; the event is attributed to that hospital', async () => {
    expect(await publish(hospitalA(), 'a')).toBe('ok');
    const stored = await owner.query<{ hospital_id: string | null }>('SELECT hospital_id FROM domain_events WHERE topic = $1', [
      `${TOPIC}.a`,
    ]);
    expect(stored.rows[0]?.hospital_id).toBe(ids.hospitalA);
    // A retried publish (same dedupe key) is a silent no-op, as `skipDuplicates` needs.
    expect(await publish(hospitalA(), 'a')).toBe('ok');
  });

  it('refuses an event a hospital attributes to another hospital, and any event with no context', async () => {
    expect(await publish(hospitalB(), 'forged', ids.hospitalA)).toBe('42501');
    expect(await publish({}, 'none')).toBe('42501');
  });

  it('a signed-in account without a tenant and a patient append unattributed events', async () => {
    expect(await publish({ scope: 'self', userId: ids.doctorUserA2 }, 'self')).toBe('ok');
    expect(await publish({ scope: 'patient', patientId: ids.patient, userId: ids.patientUser }, 'patient')).toBe('ok');
  });

  it('no request reads, re-routes or drops an event; system does', async () => {
    for (const context of [hospitalA(), hospitalB(), { scope: 'platform', userId: ids.doctorUserA2 }]) {
      expect(await rows(context, 'SELECT 1 FROM domain_events WHERE topic LIKE $1', [`${TOPIC}%`])).toBe(0);
      expect(await rows(context, `UPDATE domain_events SET status = 'delivered' WHERE topic LIKE $1`, [`${TOPIC}%`])).toBe(0);
      expect(await rows(context, 'DELETE FROM domain_events WHERE topic LIKE $1', [`${TOPIC}%`])).toBe(0);
    }
    expect(await rows({ scope: 'system' }, 'SELECT 1 FROM domain_events WHERE topic LIKE $1', [`${TOPIC}%`])).toBe(3);
  });

  it('the writer drops payload keys no consumer reads', () => {
    expect(
      withoutClinicalContent({ prescriptionId: 'RX-1', patientId: 'PT-1', medication: 'Warfarin', test: 'CBC', status: 'active' }),
    ).toEqual({ prescriptionId: 'RX-1', patientId: 'PT-1', status: 'active' });
  });
});

describe('satisfaction_surveys belong to the appointment’s hospital (D-07)', () => {
  it('derives hospital_id from the appointment, whatever the writer sent', async () => {
    const stored = await owner.query<{ hospital_id: string }>('SELECT hospital_id FROM satisfaction_surveys WHERE id = $1', [ids.survey]);
    expect(stored.rows[0]?.hospital_id).toBe(ids.hospitalA);
  });

  it('refuses a survey whose patient or doctor is not the appointment’s', async () => {
    await expect(
      owner.query(
        `INSERT INTO satisfaction_surveys (appointment_id, patient_id, doctor_id, rating)
         SELECT $1, $2, d.id, 5 FROM doctors d WHERE d.id <> $3 LIMIT 1`,
        [ids.appointment2, ids.patient, ids.doctorA],
      ),
    ).rejects.toThrow(/satisfaction_surveys: patient and doctor/);
  });

  it('only its hospital reads it; nobody writes outside system', async () => {
    expect(await rows(hospitalA(), 'SELECT 1 FROM satisfaction_surveys WHERE id = $1', [ids.survey])).toBe(1);
    expect(await rows(hospitalB(), 'SELECT 1 FROM satisfaction_surveys WHERE id = $1', [ids.survey])).toBe(0);
    expect(await rows({ scope: 'platform', userId: ids.doctorUserA2 }, 'SELECT 1 FROM satisfaction_surveys')).toBe(0);
    expect(await rows({ scope: 'patient', patientId: ids.patient, userId: ids.patientUser }, 'SELECT 1 FROM satisfaction_surveys')).toBe(0);
    expect(await rows({}, 'SELECT 1 FROM satisfaction_surveys')).toBe(0);
    expect(
      await code(hospitalA(), `INSERT INTO satisfaction_surveys (appointment_id, patient_id, doctor_id, rating) VALUES ($1, $2, $3, 5)`, [
        ids.appointment2,
        ids.patient,
        ids.doctorA,
      ]),
    ).toBe('42501');
    expect(await rows(hospitalA(), 'UPDATE satisfaction_surveys SET rating = 1 WHERE id = $1', [ids.survey])).toBe(0);
  });
});

describe('patient_access_grants (D-08)', () => {
  const insertGrant = (context: Context, granteeUserId: string, grantedBy: string) =>
    code(
      context,
      `INSERT INTO patient_access_grants (id, patient_id, grantee_user_id, scope, reason, granted_by, updated_at)
       VALUES ($1, $2, $3, 'view', 'Complaint investigation.', $4, now())`,
      [granteeUserId === ids.doctorUserA2 && grantedBy === ids.doctorUserA ? ids.grant : id(), ids.patient, granteeUserId, grantedBy],
    );

  it('the patient’s hospital grants, as itself, to someone else', async () => {
    expect(await insertGrant(hospitalA(), ids.doctorUserA2, ids.doctorUserA)).toBe('ok');
    expect(await insertGrant(hospitalA(), ids.doctorUserA, ids.doctorUserA)).toBe('42501');
    expect(await insertGrant(hospitalA(), ids.doctorUserB, ids.doctorUserA2)).toBe('42501');
    expect(await insertGrant(hospitalB(), ids.doctorUserA2, ids.doctorUserB)).toBe('42501');
  });

  it('is read by the patient’s hospital and the grantee only', async () => {
    expect(await rows(hospitalA(), 'SELECT 1 FROM patient_access_grants WHERE id = $1', [ids.grant])).toBe(1);
    expect(await rows({ scope: 'self', userId: ids.doctorUserA2 }, 'SELECT 1 FROM patient_access_grants WHERE id = $1', [ids.grant])).toBe(1);
    expect(await rows(hospitalB(), 'SELECT 1 FROM patient_access_grants WHERE id = $1', [ids.grant])).toBe(0);
    expect(await rows({ scope: 'platform', userId: ids.doctorUserB }, 'SELECT 1 FROM patient_access_grants')).toBe(0);
    expect(await rows({}, 'SELECT 1 FROM patient_access_grants')).toBe(0);
  });

  it('changes only by revocation, once, and is never deleted by a request', async () => {
    expect(await code(hospitalA(), `UPDATE patient_access_grants SET reason = 'Edited' WHERE id = $1`, [ids.grant])).toBe('42501');
    expect(
      await code(hospitalA(), 'UPDATE patient_access_grants SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [
        ids.grant,
        ids.doctorUserA2,
      ]),
    ).toBe('42501');
    expect(
      await rows(hospitalA(), 'UPDATE patient_access_grants SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [
        ids.grant,
        ids.doctorUserA,
      ]),
    ).toBe(1);
    expect(
      await code(hospitalA(), 'UPDATE patient_access_grants SET revoked_at = NULL, revoked_by = NULL WHERE id = $1', [ids.grant]),
    ).toBe('42501');
    expect(await rows(hospitalA(), 'DELETE FROM patient_access_grants WHERE id = $1', [ids.grant])).toBe(0);
  });
});

describe('notification_deliveries need system or the recipient (F-09)', () => {
  const deliver = (context: Context) =>
    code(context, `INSERT INTO notification_deliveries (notification_id, channel, updated_at) VALUES ($1, 'email', now())`, [
      ids.notification,
    ]);

  it('refuses a delivery row with no context or from someone else', async () => {
    expect(await deliver({})).toBe('42501');
    expect(await deliver(hospitalB())).toBe('42501');
  });

  it('accepts the dispatcher (system)', async () => {
    expect(await deliver({ scope: 'system' })).toBe('ok');
  });
});

describe('only the relay says which event a notification came from (#335)', () => {
  const event = randomUUID();
  const INSERT = `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender, source_event_id)
                  VALUES (gen_random_uuid(), $1, $2, 'b', 'system', 'update', 'Medora', $3)`;

  beforeAll(async () => {
    await owner.query(`INSERT INTO domain_events (id, topic, payload) VALUES ($1, $2, '{}')`, [event, `${TOPIC}.source`]);
  });
  afterAll(async () => {
    await owner.query('DELETE FROM notifications WHERE title = $1', [TOPIC]);
    await owner.query('DELETE FROM domain_events WHERE id = $1', [event]);
  });

  it('refuses any other scope that names one, so it cannot take the pair first', async () => {
    const row = [ids.doctorUserA, TOPIC, event];
    expect(await code(hospitalA(), INSERT, row)).toBe('42501');
    expect(await code({ scope: 'self', userId: ids.doctorUserA }, INSERT, row)).toBe('42501');
    // The same write without an event is still accepted.
    expect(await code(hospitalA(), INSERT, [ids.doctorUserA, TOPIC, null])).toBe('ok');
  });

  it('accepts system once per recipient, and the recipient cannot change it but can read the notice', async () => {
    const system = { scope: 'system' };
    const recipient = { scope: 'self', userId: ids.doctorUserA };
    expect(await code(system, INSERT, [ids.doctorUserA, TOPIC, event])).toBe('ok');
    expect(await code(system, INSERT, [ids.doctorUserA, TOPIC, event])).toBe('23505');
    const mine = 'WHERE recipient_id = $1 AND title = $2';
    expect(
      await code(recipient, `UPDATE notifications SET source_event_id = gen_random_uuid() ${mine}`, [ids.doctorUserA, TOPIC]),
    ).toBe('42501');
    expect(
      await rows(recipient, `UPDATE notifications SET read_at = now() ${mine} AND source_event_id IS NOT NULL`, [
        ids.doctorUserA,
        TOPIC,
      ]),
    ).toBe(1);
  });
});

describe('the first participant of an empty conversation is its creator (F-10)', () => {
  const join_ = (context: Context, userId: string) =>
    code(context, 'INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [ids.conversation, userId]);

  it('refuses adding someone else to a conversation that has no participants', async () => {
    expect(await join_(hospitalA(), ids.doctorUserB)).toBe('42501');
  });

  it('the creator joins first, then adds others', async () => {
    const result = await as(hospitalA(), async (client) => {
      await client.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [
        ids.conversation,
        ids.doctorUserA,
      ]);
      await client.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [
        ids.conversation,
        ids.doctorUserA2,
      ]);
      return 'ok';
    });
    expect(result).toBe('ok');
  });

  it('an outsider cannot join a conversation that has participants', async () => {
    expect(await join_(hospitalB(), ids.doctorUserB)).toBe('42501');
  });
});
