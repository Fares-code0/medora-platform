/**
 * Break-Glass owner-approved rules, in the database (ADR-059, Round 3). They
 * apply to the EMERGENCY Override only; Exceptional Access (kind EXCEPTIONAL,
 * ADR-047/ADR-053) is unchanged and has regression assertions below:
 * 20261206163000_break_glass_owner_rules and
 * 20261206164000_identity_user_no_grant_patient_account.
 *
 * Proves, as a real runtime role (NOSUPERUSER, NOBYPASSRLS, not the owner),
 * with signed tenant context:
 *
 *  - the 30-minute cap on an emergency window; no future-dated grant or
 *    approval; no extension (renewal is a new request);
 *  - a meaningful emergency reason (>= 12 non-whitespace characters);
 *  - emergency requester eligibility: a doctor in clinical standing only
 *    (reception, Hospital Admin, Platform Admin, nurse refused at insert; an
 *    emergency grant held by a non-doctor reads nothing; an approved
 *    Exceptional grant held by an administrator reads as before);
 *  - one patient, one hospital, explicit categories; auto-expiry at
 *    `expires_at` in the database; every grant state;
 *  - the post-event review: opened PENDING and due 24 h after the start by the
 *    database, closed once by a Hospital Admin who is not the requester and
 *    holds `logs.view`;
 *  - privacy: a grant or information-request requester (every state) never
 *    sees the patient's `users` row through it.
 *
 * Fixture rows are written as the owner (exempt from RLS and from the guard,
 * by design; the owner is still bound by CHECK constraints).
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { contextStatement } from './support/context-key';
import type { TenantScope } from '../src/shared/database/tenant-context';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_runtime_e2e_bgor';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;

interface Context {
  readonly scope?: string;
  readonly hospitalId?: string;
  readonly userId?: string;
}

let owner: Client;
let pool: Pool;
const tag = randomUUID().slice(0, 8);

const ids = {
  hospitalA: randomUUID(),
  hospitalB: randomUUID(),
  hospitalC: randomUUID(),
  patientP: randomUUID(),
  patientQ: randomUUID(),
  hmrPA: randomUUID(),
  hmrQA: randomUUID(),
  hmrPC: randomUUID(),
  allergyPA: randomUUID(),
  allergyQA: randomUUID(),
  allergyPC: randomUUID(),
  doctorUserB: randomUUID(),
  doctorRowB: randomUUID(),
  employmentB: randomUUID(),
  adminA: randomUUID(),
  adminANoLogs: randomUUID(),
  adminB: randomUUID(),
  platformAdmin: randomUUID(),
  receptionB: randomUUID(),
  nurseB: randomUUID(),
  patientUser: randomUUID(),
};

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
    const signed = contextStatement({
      scope: (context.scope ?? '') as TenantScope,
      hospitalId: context.hospitalId,
      userId: context.userId,
    });
    await client.query(signed.text, signed.values);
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

const ctx = {
  doctorB: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserB }),
  adminA: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.adminA }),
  adminANoLogs: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.adminANoLogs }),
  adminB: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.adminB }),
  platformAdmin: (): Context => ({ scope: 'platform', userId: ids.platformAdmin }),
  receptionB: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.receptionB }),
  nurseB: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.nurseB }),
  patientSelf: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.patientUser }),
};

/** Which probe rows a context can read (patient P / Q, hospitals A / C). */
async function visible(context: Context): Promise<string[]> {
  return as(context, async (client) => {
    const rows = await client.query<{ k: string }>(
      `SELECT 'allergyPA' AS k FROM patient_allergies WHERE id = $1
       UNION ALL SELECT 'allergyQA' FROM patient_allergies WHERE id = $2
       UNION ALL SELECT 'allergyPC' FROM patient_allergies WHERE id = $3
       UNION ALL SELECT 'patientP' FROM patients WHERE id = $4`,
      [ids.allergyPA, ids.allergyQA, ids.allergyPC, ids.patientP],
    );
    return rows.rows.map((row) => row.k).sort();
  });
}

/** Can the context read the patient's ACCOUNT (`users` row)? */
async function seesPatientAccount(context: Context): Promise<boolean> {
  return as(context, async (client) => {
    const rows = await client.query('SELECT id FROM users WHERE id = $1', [ids.patientUser]);
    return (rows.rowCount ?? 0) > 0;
  });
}

type GrantStatus = 'PENDING' | 'ACTIVE' | 'REJECTED' | 'REVOKED' | 'EXPIRED';

/** A grant written as the owner (fixtures only), requester doctor B by default. */
async function ownerGrant(options: {
  kind?: 'EXCEPTIONAL' | 'EMERGENCY';
  categories?: string[];
  status?: GrantStatus;
  window?: 'live' | 'expired' | 'none' | 'old-emergency' | undefined;
  requesterId?: string;
  hospital?: string;
  hmr?: string;
  duration?: number;
}): Promise<string> {
  const id = randomUUID();
  const kind = options.kind ?? 'EXCEPTIONAL';
  const status = options.status ?? 'ACTIVE';
  const window = options.window ?? (status === 'PENDING' || status === 'REJECTED' ? 'none' : 'live');
  const base = Date.now();
  const starts =
    window === 'none'
      ? null
      : new Date(window === 'live' ? base - 60_000 : window === 'old-emergency' ? base - 25 * 3_600_000 : base - 600_000);
  const expires =
    starts === null
      ? null
      : new Date(
          window === 'live'
            ? starts.getTime() + 29 * 60_000
            : window === 'old-emergency'
              ? starts.getTime() + 30 * 60_000
              : base - 1_000,
        );
  const decided = kind === 'EXCEPTIONAL' && status !== 'PENDING';
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
        reason, status, requires_approval, approver_user_id, decided_at, reauthenticated_at, duration_minutes,
        starts_at, expires_at, revoked_at, revoked_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::varchar[], 'Emergency transfer of care', $8, $9, $10, $11, now(), $16,
             $12::timestamptz, $13::timestamptz, $14, $15, now())`,
    [
      id,
      kind,
      options.requesterId ?? ids.doctorUserB,
      options.hospital ?? ids.hospitalA,
      ids.patientP,
      options.hmr ?? ids.hmrPA,
      options.categories ?? ['allergies'],
      status,
      kind === 'EXCEPTIONAL',
      decided ? ids.adminA : null,
      decided ? new Date(base - 60_000) : null,
      starts,
      expires,
      status === 'REVOKED' ? new Date() : null,
      status === 'REVOKED' ? (options.requesterId ?? ids.doctorUserB) : null,
      options.duration ?? 30,
    ],
  );
  return id;
}

/** Runtime-role INSERT of a grant (the application's createGrant). */
function insertGrant(
  client: PoolClient,
  values: {
    requesterId: string;
    kind?: string;
    status?: string;
    minutes?: number;
    windowMinutes?: number;
    startsIn?: string;
    reason?: string;
    categories?: string[];
    reviewStatus?: string | null;
  },
) {
  const kind = values.kind ?? 'EMERGENCY';
  const status = values.status ?? (kind === 'EMERGENCY' ? 'ACTIVE' : 'PENDING');
  const minutes = values.minutes ?? 30;
  return client.query(
    `INSERT INTO exceptional_access_grants
       (kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status,
        requires_approval, reauthenticated_at, duration_minutes, starts_at, expires_at, review_status, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::varchar[], $7, $8::text, $9, now(), $10::int,
             CASE WHEN $8::text = 'ACTIVE' THEN now() + $11::interval END,
             CASE WHEN $8::text = 'ACTIVE' THEN now() + $11::interval + make_interval(mins => $12::int) END,
             $13::varchar, now())
     RETURNING id, review_status, review_due_at, starts_at`,
    [
      kind,
      values.requesterId,
      ids.hospitalA,
      ids.patientP,
      ids.hmrPA,
      values.categories ?? ['allergies'],
      values.reason ?? 'Unconscious patient, emergency',
      status,
      kind === 'EXCEPTIONAL',
      minutes,
      values.startsIn ?? '0 seconds',
      values.windowMinutes ?? minutes,
      values.reviewStatus ?? null,
    ],
  );
}

async function seedUser(id: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Bgor', 'Probe', 'Bgor Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [id, `usr_bgor_${local}_${id.slice(0, 8)}`, `${local}.${id.slice(0, 8)}@bgor.e2e.test`, role],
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

  for (const [id, name] of [
    [ids.hospitalA, 'A'],
    [ids.hospitalB, 'B'],
    [ids.hospitalC, 'C'],
  ] as const) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      id,
      `hsp_bgor_${id.slice(0, 8)}`,
      `BGOR Hospital ${name} ${id.slice(0, 8)}`,
    ]);
  }

  await seedUser(ids.doctorUserB, 'docb', 'doctor');
  await seedUser(ids.adminA, 'adma', 'admin');
  await seedUser(ids.adminANoLogs, 'admn', 'admin');
  await seedUser(ids.adminB, 'admb', 'admin');
  await seedUser(ids.platformAdmin, 'plat', 'admin');
  await seedUser(ids.receptionB, 'recb', 'reception');
  await seedUser(ids.nurseB, 'nurb', 'nurse');
  await seedUser(ids.patientUser, 'pat', 'patient');

  for (const [user, hospital] of [
    [ids.adminA, ids.hospitalA],
    [ids.adminANoLogs, ids.hospitalA],
    [ids.adminB, ids.hospitalB],
  ] as const) {
    await owner.query(
      `INSERT INTO hospital_role_assignments (user_id, hospital_id, role_id)
       SELECT $1, $2, r.id FROM roles r WHERE r.code = 'admin'`,
      [user, hospital],
    );
  }
  // An admin whose `logs.view` has been removed by a per-user override.
  await owner.query(
    `INSERT INTO user_permissions (user_id, permission_id, allowed)
     SELECT $1, p.id, false FROM permissions p WHERE p.code = 'logs.view'`,
    [ids.adminANoLogs],
  );
  await owner.query(`INSERT INTO platform_admin_grants (user_id, reason) VALUES ($1, 'bgor e2e probe')`, [
    ids.platformAdmin,
  ]);

  // The requester is a doctor in clinical standing at hospital B.
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone,
                          verification_status, updated_at)
     VALUES ($1, $2, 'Bgor Doctor', 'GP', $3, $4, '+1 555 000 0002', 'verified', now())`,
    [ids.doctorRowB, ids.doctorUserB, `LIC-BGOR-${tag}`, `doctor.${tag}@bgor.e2e.test`],
  );
  await owner.query(
    `INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.employmentB, ids.doctorRowB, ids.hospitalB],
  );

  // Patient P has an account (and records at A and C); patient Q is at A only.
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
     VALUES ($1, $2, $3, 'Bgor Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
    [ids.patientP, `PT-BGORP${tag.slice(0, 5)}`, `MRN-BGOR-P${tag}`, ids.patientUser],
  );
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Bgor Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
    [ids.patientQ, `PT-BGORQ${tag.slice(0, 5)}`, `MRN-BGOR-Q${tag}`],
  );
  for (const [id, patient, hospital] of [
    [ids.hmrPA, ids.patientP, ids.hospitalA],
    [ids.hmrQA, ids.patientQ, ids.hospitalA],
    [ids.hmrPC, ids.patientP, ids.hospitalC],
  ] as const) {
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [id, patient, hospital],
    );
  }
  for (const [id, patient, hospital, hmr] of [
    [ids.allergyPA, ids.patientP, ids.hospitalA, ids.hmrPA],
    [ids.allergyQA, ids.patientQ, ids.hospitalA, ids.hmrQA],
    [ids.allergyPC, ids.patientP, ids.hospitalC, ids.hmrPC],
  ] as const) {
    await owner.query(
      `INSERT INTO patient_allergies (id, patient_id, hospital_id, hospital_medical_record_id, allergen, severity, reaction, updated_at)
       VALUES ($1, $2, $3, $4, 'Penicillin', 'severe', 'Anaphylaxis', now())`,
      [id, patient, hospital, hmr],
    );
  }

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  const patients = [ids.patientP, ids.patientQ];
  const users = [
    ids.doctorUserB,
    ids.adminA,
    ids.adminANoLogs,
    ids.adminB,
    ids.platformAdmin,
    ids.receptionB,
    ids.nurseB,
    ids.patientUser,
  ];
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM patient_allergies WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM hospital_medical_records WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM hospital_role_assignments WHERE user_id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentB]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [ids.doctorRowB]);
  await owner.query('DELETE FROM user_permissions WHERE user_id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB, ids.hospitalC]]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

const clearGrants = async (): Promise<void> => {
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = ANY($1::uuid[])', [
    [ids.patientP, ids.patientQ],
  ]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = ANY($1::uuid[])', [
    [ids.patientP, ids.patientQ],
  ]);
};

describe('the 30-minute cap (Emergency Override), no future-dated or extended grant', () => {
  it('an Emergency Override may be requested for at most 30 minutes (database CHECK); Exceptional Access keeps 1..1440', async () => {
    await clearGrants();
    for (const minutes of [31, 1440]) {
      await expect(
        as(ctx.doctorB(), (client) =>
          insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EMERGENCY', status: 'PENDING', minutes }),
        ),
      ).rejects.toThrow(/an Emergency Override lasts 1 to 30 minutes/);
    }
    const ok = await as(ctx.doctorB(), (client) =>
      insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EMERGENCY', minutes: 30 }),
    );
    expect(ok.rowCount).toBe(1);
    // Exceptional Access: unchanged bounds
    for (const minutes of [31, 60, 1440]) {
      const exceptional = await as(ctx.doctorB(), (client) =>
        insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL', minutes }),
      );
      expect(exceptional.rowCount, String(minutes)).toBe(1);
    }
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL', minutes: 1441 })),
    ).rejects.toThrow(/exceptional_access_grants_duration_check/);
  });

  it('an Emergency Override window never exceeds 30 minutes, nor its requested duration', async () => {
    await clearGrants();
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, minutes: 30, windowMinutes: 31 })),
    ).rejects.toThrow(/exceeds the requested duration/);
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, minutes: 10, windowMinutes: 11 })),
    ).rejects.toThrow(/exceeds the requested duration/);
  });

  it('an Exceptional approval window never exceeds the requested duration and starts now (unchanged; not capped at 30)', async () => {
    await clearGrants();
    const pending = await ownerGrant({ status: 'PENDING', duration: 60 });
    const approve = (windowMinutes: number, startsIn = '0 seconds', decidedIn = '0 seconds') =>
      as(ctx.adminA(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants
              SET status = 'ACTIVE', approver_user_id = $2, decided_at = now() + $5::interval,
                  starts_at = now() + $4::interval,
                  expires_at = now() + $4::interval + make_interval(mins => $3::int), updated_at = now()
            WHERE id = $1`,
          [pending, ids.adminA, windowMinutes, startsIn, decidedIn],
        ),
      );
    await expect(approve(61)).rejects.toThrow(/exceeds the requested duration/);
    // Future-dated approval or window: refused.
    await expect(approve(30, '1 hour')).rejects.toThrow(/start now/);
    await expect(approve(30, '0 seconds', '1 hour')).rejects.toThrow(/start now/);
    expect((await approve(45)).rowCount).toBe(1);
  });

  it('no dormant grant: an Emergency Override cannot start in the future', async () => {
    await clearGrants();
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, startsIn: '1 hour' })),
    ).rejects.toThrow(/starts now/);
  });

  it('no extension: expires_at never moves later, nor is cleared; renewal is a new request', async () => {
    await clearGrants();
    const live = await ownerGrant({ kind: 'EMERGENCY' });
    const update = (context: Context, set: string) =>
      as(context, (client) =>
        client.query(`UPDATE exceptional_access_grants SET ${set}, updated_at = now() WHERE id = $1`, [live]),
      );
    for (const context of [ctx.doctorB(), ctx.adminA()]) {
      await expect(update(context, `expires_at = expires_at + interval '1 minute'`)).rejects.toThrow(
        /never extended or renewed/,
      );
      await expect(update(context, `expires_at = NULL`)).rejects.toThrow(/never extended or renewed/);
      await expect(update(context, `starts_at = starts_at - interval '1 hour'`)).rejects.toThrow(/start of a window is final/);
      await expect(update(context, `duration_minutes = 20`)).rejects.toThrow(/immutable/);
    }
    // Shortening is allowed (it only narrows); a fresh request is the renewal.
    expect((await update(ctx.doctorB(), `expires_at = expires_at - interval '1 minute'`)).rowCount).toBe(1);
    const renewal = await as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB }));
    expect(renewal.rowCount).toBe(1);
  });
});

describe('legacy emergency rows are never stuck (revoke, expire and review always work)', () => {
  /**
   * A legacy Emergency Override: 60-minute window and a reason that has only 7
   * non-whitespace characters. Written as the OWNER, which is exempt from the
   * guard (as from RLS) — the realistic route for a row written before this
   * migration existed (migrations, seeds and operator tooling run as the
   * owner). An 8-character reason is not possible: the original 20261124100000
   * CHECK (btrim(reason) >= 12) has bound every row since the table was created.
   * The new emergency rules live in the guard trigger precisely so that such a
   * row remains revocable, expirable and reviewable.
   */
  async function legacyEmergency(startedMinutesAgo = 10): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO exceptional_access_grants
         (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason,
          status, requires_approval, reauthenticated_at, duration_minutes, starts_at, expires_at, updated_at)
       VALUES ($1, 'EMERGENCY', $2, $3, $4, $5, ARRAY['allergies']::varchar[], 'a b c d e f g', 'ACTIVE', false,
               now() - make_interval(mins => $6::int), 60, now() - make_interval(mins => $6::int),
               now() - make_interval(mins => $6::int) + interval '60 minutes', now())`,
      [id, ids.doctorUserB, ids.hospitalA, ids.patientP, ids.hmrPA, startedMinutesAgo],
    );
    return id;
  }
  const update = (context: Context, id: string, set: string) =>
    as(context, (client) =>
      client.query(`UPDATE exceptional_access_grants SET ${set}, updated_at = now() WHERE id = $1`, [id]),
    );

  it('the legacy row exists as described and carries an open review', async () => {
    await clearGrants();
    const id = await legacyEmergency();
    const row = await owner.query<{ minutes: number; review_status: string }>(
      `SELECT (extract(epoch FROM expires_at - starts_at) / 60)::int AS minutes, review_status
         FROM exceptional_access_grants WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({ minutes: 60, review_status: 'PENDING' });
  });

  it('the hospital admin revokes it and then reviews it', async () => {
    await clearGrants();
    const id = await legacyEmergency();
    const revoked = await update(
      ctx.adminA(),
      id,
      `status = 'REVOKED', revoked_at = now(), revoked_by = '${ids.adminA}'`,
    );
    expect(revoked.rowCount).toBe(1);
    const reviewed = await update(
      ctx.adminA(),
      id,
      `reviewed_by = '${ids.adminA}', reviewed_at = now(), review_outcome = 'JUSTIFIED', review_note = 'ok', review_status = 'REVIEWED'`,
    );
    expect(reviewed.rowCount).toBe(1);
    const state = await owner.query<{ status: string; review_status: string }>(
      `SELECT status, review_status FROM exceptional_access_grants WHERE id = $1`,
      [id],
    );
    expect(state.rows[0]).toEqual({ status: 'REVOKED', review_status: 'REVIEWED' });
  });

  it('it reads while within 30 minutes of its start and stops after that, though its stored window is 60 minutes', async () => {
    await clearGrants();
    await legacyEmergency(10);
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    await clearGrants();
    await legacyEmergency(29);
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    await clearGrants();
    await legacyEmergency(31);
    expect(await visible(ctx.doctorB())).toEqual([]);
    // an Exceptional grant keeps its window (no 30-minute read cap)
    await clearGrants();
    await ownerGrant({ duration: 60 });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
  });

  it('it can be marked EXPIRED only after its stored end, and the requester can revoke it any time', async () => {
    await clearGrants();
    const live = await legacyEmergency();
    await expect(update(ctx.adminA(), live, `status = 'EXPIRED'`)).rejects.toThrow(/expires only after expires_at/);
    const expired = await legacyEmergency(70);
    expect((await update(ctx.adminA(), expired, `status = 'EXPIRED'`)).rowCount).toBe(1);
    const revoked = await legacyEmergency();
    const requesterRevoke = await update(
      ctx.doctorB(),
      revoked,
      `status = 'REVOKED', revoked_at = now(), revoked_by = '${ids.doctorUserB}'`,
    );
    expect(requesterRevoke.rowCount).toBe(1);
  });

  it('extending its window is still refused, as is changing its reason, duration or categories', async () => {
    await clearGrants();
    const id = await legacyEmergency();
    await expect(update(ctx.adminA(), id, `expires_at = expires_at + interval '1 minute'`)).rejects.toThrow(
      /never extended or renewed/,
    );
    await expect(update(ctx.doctorB(), id, `expires_at = NULL`)).rejects.toThrow(/never extended or renewed/);
    await expect(update(ctx.adminA(), id, `reason = 'a perfectly long and meaningful reason'`)).rejects.toThrow(
      /immutable/,
    );
    await expect(update(ctx.adminA(), id, `duration_minutes = 30`)).rejects.toThrow(/immutable/);
    await expect(
      update(ctx.adminA(), id, `categories = ARRAY['allergies','labs']::varchar[]`),
    ).rejects.toThrow(/categories may only narrow/);
    // shortening remains allowed
    expect((await update(ctx.adminA(), id, `expires_at = expires_at - interval '1 minute'`)).rowCount).toBe(1);
  });

  it('a new Emergency Override still cannot be written with a 60-minute window or a short reason', async () => {
    await expect(
      as(ctx.doctorB(), (client) =>
        insertGrant(client, { requesterId: ids.doctorUserB, minutes: 30, windowMinutes: 60 }),
      ),
    ).rejects.toThrow(/exceeds the requested duration/);
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, reason: 'a b c d e f g' })),
    ).rejects.toThrow(/non-whitespace characters/);
  });
});

describe('shortening is a privilege (grants and information requests)', () => {
  // Hospital-scope users of the target hospital who are neither the requester
  // nor its Hospital Admin (the FOR ALL tenant policy reaches the row for them).
  const reception = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.receptionB });
  const nurse = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.nurseB });
  const grantUpdate = (context: Context, id: string, set: string) =>
    as(context, (client) =>
      client.query(`UPDATE exceptional_access_grants SET ${set}, updated_at = now() WHERE id = $1`, [id]),
    );
  const NARROWS = /only the requester or the hospital's admin narrows or shortens/;

  it('reception and another hospital user cannot expire early, shorten or narrow an ACTIVE grant', async () => {
    await clearGrants();
    const id = await ownerGrant({ categories: ['allergies', 'labs'] });
    for (const context of [reception(), nurse()]) {
      await expect(grantUpdate(context, id, `status = 'EXPIRED'`)).rejects.toThrow(NARROWS);
      await expect(grantUpdate(context, id, `expires_at = expires_at - interval '1 minute'`)).rejects.toThrow(NARROWS);
      await expect(grantUpdate(context, id, `categories = ARRAY['allergies']::varchar[]`)).rejects.toThrow(NARROWS);
    }
  });

  it('nor narrow a PENDING Exceptional request, nor pre-set a window on it', async () => {
    await clearGrants();
    const id = await ownerGrant({ status: 'PENDING', categories: ['allergies', 'labs'] });
    for (const context of [reception(), nurse()]) {
      await expect(grantUpdate(context, id, `categories = ARRAY['allergies']::varchar[]`)).rejects.toThrow(NARROWS);
    }
    const window = `starts_at = now(), expires_at = now() + interval '10 minutes'`;
    for (const context of [reception(), nurse(), ctx.adminA(), ctx.doctorB()]) {
      await expect(grantUpdate(context, id, window)).rejects.toThrow(/a window is set only by an approval/);
    }
    // the approval still works
    const approved = await grantUpdate(
      ctx.adminA(),
      id,
      `status = 'ACTIVE', approver_user_id = '${ids.adminA}', decided_at = now(), ${window}`,
    );
    expect(approved.rowCount).toBe(1);
  });

  it('the requester and the hospital admin may shorten and narrow', async () => {
    await clearGrants();
    const id = await ownerGrant({ categories: ['allergies', 'labs', 'identity'] });
    expect((await grantUpdate(ctx.doctorB(), id, `expires_at = expires_at - interval '1 minute'`)).rowCount).toBe(1);
    expect((await grantUpdate(ctx.doctorB(), id, `categories = ARRAY['allergies','labs']::varchar[]`)).rowCount).toBe(1);
    expect((await grantUpdate(ctx.adminA(), id, `expires_at = expires_at - interval '1 minute'`)).rowCount).toBe(1);
    expect((await grantUpdate(ctx.adminA(), id, `categories = ARRAY['allergies']::varchar[]`)).rowCount).toBe(1);
  });

  it('EXPIRED is only the passing of expires_at: refused early for everyone, allowed after it for the requester or the admin only', async () => {
    await clearGrants();
    const live = await ownerGrant({});
    for (const context of [ctx.doctorB(), ctx.adminA()]) {
      await expect(grantUpdate(context, live, `status = 'EXPIRED'`)).rejects.toThrow(/expires only after expires_at/);
    }
    const past = await ownerGrant({ window: 'expired' });
    await expect(grantUpdate(reception(), past, `status = 'EXPIRED'`)).rejects.toThrow(NARROWS);
    expect((await grantUpdate(ctx.adminA(), past, `status = 'EXPIRED'`)).rowCount).toBe(1);
    const past2 = await ownerGrant({ window: 'expired' });
    expect((await grantUpdate(ctx.doctorB(), past2, `status = 'EXPIRED'`)).rowCount).toBe(1);
  });

  async function ownerInfoRequest(shareEnd: string): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO information_requests
         (id, requester_user_id, requester_hospital_id, target_hospital_id, patient_id, hospital_medical_record_id,
          requested_items, reason, status, approved_items, decided_by, decided_at, share_expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY['allergies','labs']::varchar[], 'Continuity of care request', 'APPROVED',
               ARRAY['allergies','labs']::varchar[], $7, now(), now() + $8::interval, now())`,
      [id, ids.doctorUserB, ids.hospitalB, ids.hospitalA, ids.patientP, ids.hmrPA, ids.adminA, shareEnd],
    );
    return id;
  }
  const requestUpdate = (context: Context, id: string, set: string) =>
    as(context, (client) =>
      client.query(`UPDATE information_requests SET ${set}, updated_at = now() WHERE id = $1`, [id]),
    );
  const SHARE = /only the requester or the owning hospital's admin narrows or shortens/;

  it('information requests: reception and another user cannot expire early, shorten or narrow; the requester and admin can', async () => {
    await clearGrants();
    const id = await ownerInfoRequest('1 day');
    for (const context of [reception(), nurse()]) {
      await expect(requestUpdate(context, id, `status = 'EXPIRED'`)).rejects.toThrow(SHARE);
      await expect(requestUpdate(context, id, `share_expires_at = share_expires_at - interval '1 hour'`)).rejects.toThrow(SHARE);
      await expect(requestUpdate(context, id, `approved_items = ARRAY['allergies']::varchar[]`)).rejects.toThrow(SHARE);
    }
    expect((await requestUpdate(ctx.doctorB(), id, `share_expires_at = share_expires_at - interval '1 hour'`)).rowCount).toBe(1);
    expect((await requestUpdate(ctx.adminA(), id, `approved_items = ARRAY['allergies']::varchar[]`)).rowCount).toBe(1);
    // early EXPIRED is refused for everyone; after the end, requester/admin only
    await expect(requestUpdate(ctx.adminA(), id, `status = 'EXPIRED'`)).rejects.toThrow(/expires only after share_expires_at/);
    const past = await ownerInfoRequest('-1 second');
    await expect(requestUpdate(reception(), past, `status = 'EXPIRED'`)).rejects.toThrow(SHARE);
    expect((await requestUpdate(ctx.adminA(), past, `status = 'EXPIRED'`)).rowCount).toBe(1);
  });
});

describe('a meaningful emergency reason ignores Unicode spaces and zero-width characters', () => {
  const ZW = String.fromCharCode(0x200b, 0x200c, 0x200d, 0x2060, 0xfeff);
  const SPACES = String.fromCharCode(0xa0, 0x2003, 0x3000, 0x85, 0x2028);
  const attempt = (reason: string) =>
    as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, reason }));

  it('refuses padding with zero-width characters or Unicode spaces', async () => {
    await clearGrants();
    for (const reason of [
      'abcdef' + ZW.repeat(6),
      'abcdef' + SPACES.repeat(6),
      'abcdef' + ZW + SPACES + 'xyz',
    ]) {
      await expect(attempt(reason)).rejects.toThrow(/non-whitespace characters/);
    }
    expect((await attempt('abcdef' + ZW + SPACES + 'ghijkl')).rowCount).toBe(1);
  });
});

describe('a meaningful reason', () => {
  it('an Emergency Override needs at least 12 non-whitespace characters (database CHECK); Exceptional Access keeps 12 trimmed characters', async () => {
    await clearGrants();
    const exceptional = await as(ctx.doctorB(), (client) =>
      insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL', reason: 'a b c d e f g h i j k' }),
    );
    expect(exceptional.rowCount).toBe(1);
    await expect(
      as(ctx.doctorB(), (client) =>
        insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL', reason: '   short   ' }),
      ),
    ).rejects.toThrow(/exceptional_access_grants_reason_check/);
    for (const reason of ['a b c d e f g h i j k', '            ', '\t\n  \t\n  \t\n  \t\n  x', '   short   ']) {
      await expect(
        as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, reason })),
      ).rejects.toThrow(/non-whitespace characters|exceptional_access_grants_reason_check/);
    }
    const ok = await as(ctx.doctorB(), (client) =>
      insertGrant(client, { requesterId: ids.doctorUserB, reason: ' Unconscious,  no history ' }),
    );
    expect(ok.rowCount).toBe(1);
  });
});

describe('requester eligibility: a doctor in clinical standing only', () => {
  it('a doctor may open an Emergency Override and an Exceptional request (no second approval for the emergency)', async () => {
    await clearGrants();
    const emergency = await as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB }));
    expect(emergency.rowCount).toBe(1);
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    const exceptional = await as(ctx.doctorB(), (client) =>
      insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL' }),
    );
    expect(exceptional.rowCount).toBe(1);
  });

  it.each([
    ['reception', 'receptionB'],
    ['a Hospital Admin', 'adminB'],
    ['a Platform Admin', 'platformAdmin'],
    ['a nurse', 'nurseB'],
  ] as const)('%s can never open an Emergency Override', async (_label, who) => {
    await clearGrants();
    const context = ctx[who]();
    const requesterId = context.userId ?? '';
    await expect(
      as(context, (client) => insertGrant(client, { requesterId, kind: 'EMERGENCY' })),
    ).rejects.toThrow(/not eligible for EMERGENCY access/);
  });

  it('Exceptional Access eligibility is unchanged: a Hospital Admin (own hospital) and a Platform Admin may ask; reception and a nurse may not', async () => {
    await clearGrants();
    const exceptional = (context: Context) =>
      as(context, (client) =>
        insertGrant(client, { requesterId: context.userId ?? '', kind: 'EXCEPTIONAL' }),
      );
    expect((await exceptional(ctx.adminA())).rowCount).toBe(1);
    expect((await exceptional(ctx.platformAdmin())).rowCount).toBe(1);
    // a Hospital Admin of another hospital, reception and a nurse
    for (const context of [ctx.adminB(), ctx.receptionB(), ctx.nurseB()]) {
      await expect(exceptional(context)).rejects.toThrow(/not eligible for EXCEPTIONAL access/);
    }
  });

  it('an Emergency grant that exists for a non-doctor (owner-written fixture) reads nothing; an approved Exceptional grant held by an administrator reads as before', async () => {
    for (const [who, context] of [
      [ids.receptionB, ctx.receptionB()],
      [ids.adminB, ctx.adminB()],
      [ids.nurseB, ctx.nurseB()],
    ] as const) {
      await clearGrants();
      await ownerGrant({ requesterId: who, kind: 'EMERGENCY' });
      expect(await visible(context)).toEqual([]);
    }
    // Control: the same Emergency grant for the doctor reads.
    await clearGrants();
    await ownerGrant({ requesterId: ids.doctorUserB, kind: 'EMERGENCY' });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    // Exceptional Access is unchanged: an approved grant held by a Hospital Admin reads.
    await clearGrants();
    await ownerGrant({ requesterId: ids.adminB });
    expect(await visible(ctx.adminB())).toEqual(['allergyPA']);
  });

  it('a doctor who is no longer in clinical standing loses an Emergency grant at once', async () => {
    await clearGrants();
    await ownerGrant({ requesterId: ids.doctorUserB, kind: 'EMERGENCY' });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    await owner.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [ids.doctorUserB]);
    try {
      expect(await visible(ctx.doctorB())).toEqual([]);
    } finally {
      await owner.query(`UPDATE users SET status = 'active' WHERE id = $1`, [ids.doctorUserB]);
    }
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
  });
});

describe('scope: one patient, one hospital, explicit categories, every grant state', () => {
  it('a live grant reaches only its patient, hospital and categories', async () => {
    await clearGrants();
    await ownerGrant({ categories: ['allergies'] });
    // not patient Q at the same hospital, not patient P at hospital C
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    await clearGrants();
    await ownerGrant({ categories: ['labs'] });
    expect(await visible(ctx.doctorB())).toEqual([]);
    await clearGrants();
    await ownerGrant({ categories: ['identity'] });
    expect(await visible(ctx.doctorB())).toEqual(['patientP']);
  });

  it('cross-hospital: a grant for hospital A gives nothing at hospital C', async () => {
    await clearGrants();
    await ownerGrant({ categories: ['identity', 'allergies'] });
    expect(await visible(ctx.doctorB())).not.toContain('allergyPC');
    expect(await visible(ctx.doctorB())).not.toContain('allergyQA');
    // a grant for the hospital-C record gives hospital C, not A
    await clearGrants();
    await ownerGrant({ categories: ['allergies'], hospital: ids.hospitalC, hmr: ids.hmrPC });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPC']);
  });

  it('pending, rejected, revoked and expired grants give nothing; the live one does', async () => {
    for (const [status, window] of [
      ['PENDING', undefined],
      ['REJECTED', undefined],
      ['REVOKED', undefined],
      ['EXPIRED', 'expired'],
      ['ACTIVE', 'expired'],
    ] as const) {
      await clearGrants();
      await ownerGrant({ status, window });
      expect(await visible(ctx.doctorB()), `${status}/${window ?? 'default'}`).toEqual([]);
    }
    await clearGrants();
    await ownerGrant({ status: 'ACTIVE' });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
  });

  it('auto-expiry: access ends at expires_at in the database, with the row still ACTIVE', async () => {
    await clearGrants();
    const id = await ownerGrant({ status: 'ACTIVE' });
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    // Time travel: the window closes one second ago (shortening, as the owner).
    await owner.query(`UPDATE exceptional_access_grants SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
    const state = await owner.query<{ status: string }>(`SELECT status FROM exceptional_access_grants WHERE id = $1`, [id]);
    expect(state.rows[0]?.status).toBe('ACTIVE');
    expect(await visible(ctx.doctorB())).toEqual([]);
    // Real clock: a window that closes in two seconds.
    await clearGrants();
    const short = await ownerGrant({ status: 'ACTIVE' });
    await owner.query(`UPDATE exceptional_access_grants SET expires_at = now() + interval '2 seconds' WHERE id = $1`, [short]);
    expect(await visible(ctx.doctorB())).toEqual(['allergyPA']);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await visible(ctx.doctorB())).toEqual([]);
  });

  it('only the requester benefits: another user at the requester’s hospital gains nothing', async () => {
    await clearGrants();
    await ownerGrant({ categories: ['identity', 'allergies'] });
    expect(await visible(ctx.adminB())).toEqual([]);
    expect(await visible(ctx.receptionB())).toEqual([]);
  });
});

describe('post-event review (ADR-059)', () => {
  const read = async (id: string) =>
    (
      await owner.query<{
        review_status: string | null;
        review_due_at: Date | null;
        starts_at: Date | null;
        reviewed_by: string | null;
        reviewed_at: Date | null;
      }>(
        `SELECT review_status, review_due_at, starts_at, reviewed_by, reviewed_at FROM exceptional_access_grants WHERE id = $1`,
        [id],
      )
    ).rows[0];

  const review = (context: Context, id: string, reviewer: string, extra = ``) =>
    as(context, (client) =>
      client.query(
        `UPDATE exceptional_access_grants
            SET reviewed_by = $2, reviewed_at = now(), review_outcome = 'JUSTIFIED', review_note = 'ok',
                review_status = 'REVIEWED'${extra}, updated_at = now()
          WHERE id = $1`,
        [id, reviewer],
      ),
    );

  it('an Emergency Override opens PENDING, due 24 hours after it starts; the database sets it, not the caller', async () => {
    await clearGrants();
    const created = await as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB }));
    const row = created.rows[0] as { id: string };
    const state = await read(row.id);
    expect(state?.review_status).toBe('PENDING');
    const due = (state?.review_due_at?.getTime() ?? 0) - (state?.starts_at?.getTime() ?? 0);
    expect(due).toBe(24 * 3_600_000);
    await expect(
      as(ctx.doctorB(), (client) => insertGrant(client, { requesterId: ids.doctorUserB, reviewStatus: 'REVIEWED' })),
    ).rejects.toThrow(/carries no decision, revocation or review/);
    // Exceptional Access has no emergency review.
    const exceptional = await as(ctx.doctorB(), (client) =>
      insertGrant(client, { requesterId: ids.doctorUserB, kind: 'EXCEPTIONAL' }),
    );
    expect((await read((exceptional.rows[0] as { id: string }).id))?.review_status).toBeNull();
  });

  it('the due time never moves; a review cannot be closed or opened out of band', async () => {
    await clearGrants();
    const id = await ownerGrant({ kind: 'EMERGENCY' });
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(`UPDATE exceptional_access_grants SET review_due_at = review_due_at + interval '1 day' WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/immutable/);
    // REVIEWED without a reviewer / outcome is refused
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(`UPDATE exceptional_access_grants SET review_status = 'REVIEWED' WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/review closes a pending Emergency Override review|review_check/);
  });

  it('a Hospital Admin holding logs.view records the review once; it is final', async () => {
    await clearGrants();
    // post-event: the window has passed
    const id = await ownerGrant({ kind: 'EMERGENCY', window: 'expired' });
    expect((await review(ctx.adminA(), id, ids.adminA)).rowCount).toBe(1);
    const state = await read(id);
    expect(state?.review_status).toBe('REVIEWED');
    expect(state?.reviewed_by).toBe(ids.adminA);
    expect(state?.reviewed_at).not.toBeNull();
    await expect(review(ctx.adminA(), id, ids.adminA)).rejects.toThrow(/review is final/);
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(`UPDATE exceptional_access_grants SET review_status = 'PENDING', updated_at = now() WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/review is final/);
  });

  it('a review is after the event: refused while the override is live or still pending; allowed once revoked, expired or past its end', async () => {
    await clearGrants();
    const live = await ownerGrant({ kind: 'EMERGENCY' });
    await expect(review(ctx.adminA(), live, ids.adminA)).rejects.toThrow(/reviewed after the event/);
    const pending = await ownerGrant({ kind: 'EMERGENCY', status: 'PENDING' });
    await expect(review(ctx.adminA(), pending, ids.adminA)).rejects.toThrow(/reviewed after the event/);
    // revoking the live override ends the event
    expect(
      (
        await as(ctx.adminA(), (client) =>
          client.query(
            `UPDATE exceptional_access_grants SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, updated_at = now() WHERE id = $1`,
            [live, ids.adminA],
          ),
        )
      ).rowCount,
    ).toBe(1);
    expect((await review(ctx.adminA(), live, ids.adminA)).rowCount).toBe(1);
    // past its end
    const over = await ownerGrant({ kind: 'EMERGENCY', window: 'expired' });
    expect((await review(ctx.adminA(), over, ids.adminA)).rowCount).toBe(1);
  });

  it('a late review is still recorded (overdue = PENDING past review_due_at)', async () => {
    await clearGrants();
    const id = await ownerGrant({ kind: 'EMERGENCY', window: 'old-emergency' });
    const before = await read(id);
    expect((before?.review_due_at?.getTime() ?? Infinity) < Date.now()).toBe(true);
    expect(before?.review_status).toBe('PENDING');
    expect((await review(ctx.adminA(), id, ids.adminA)).rowCount).toBe(1);
    expect((await read(id))?.review_status).toBe('REVIEWED');
  });

  it('guards: not the requester, not another hospital’s admin, not an admin without logs.view, not as someone else', async () => {
    await clearGrants();
    const id = await ownerGrant({ kind: 'EMERGENCY', window: 'expired' });
    // an admin lacking the audit permission
    await expect(review(ctx.adminANoLogs(), id, ids.adminANoLogs)).rejects.toThrow(/holding logs\.view/);
    // another hospital's admin: the row is not theirs to see, so nothing is updated
    expect((await review(ctx.adminB(), id, ids.adminB)).rowCount).toBe(0);
    // the requester themselves (a doctor, not an admin)
    await expect(review(ctx.doctorB(), id, ids.doctorUserB)).rejects.toThrow(/cannot review their own|holding logs\.view/);
    // attributing the review to another admin
    await expect(review(ctx.adminA(), id, ids.adminANoLogs)).rejects.toThrow(/holding logs\.view/);
    // reception: the row is invisible, nothing is updated
    expect((await review(ctx.receptionB(), id, ids.receptionB)).rowCount).toBe(0);
    expect((await read(id))?.review_status).toBe('PENDING');
    // reviewer = requester is also a CHECK, even for the owner
    await expect(
      owner.query(
        `UPDATE exceptional_access_grants SET reviewed_by = requester_user_id, reviewed_at = now(),
                review_outcome = 'JUSTIFIED', review_status = 'REVIEWED' WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/exceptional_access_grants_reviewer_check/);
  });
});

describe('privacy: a grant never shows the requester the patient’s account (20261206164000)', () => {
  it('no grant, no account: the baseline and the positive controls', async () => {
    await clearGrants();
    expect(await seesPatientAccount(ctx.doctorB())).toBe(false);
    // the function still serves its other clauses: the patient sees itself ...
    expect(await seesPatientAccount(ctx.patientSelf())).toBe(true);
    // ... and a Hospital Admin of a hospital holding the patient's record sees the account
    expect(await seesPatientAccount(ctx.adminA())).toBe(true);
  });

  it.each([
    ['pending', { status: 'PENDING' as const }],
    ['approved (live)', { status: 'ACTIVE' as const }],
    ['approved Emergency Override (live)', { status: 'ACTIVE' as const, kind: 'EMERGENCY' as const }],
    ['rejected', { status: 'REJECTED' as const }],
    ['revoked', { status: 'REVOKED' as const }],
    ['expired', { status: 'ACTIVE' as const, window: 'expired' as const }],
  ])('a %s grant does not reveal the patient’s users row to its requester', async (_label, options) => {
    await clearGrants();
    await ownerGrant({ categories: ['identity', 'allergies'], ...options });
    expect(await seesPatientAccount(ctx.doctorB())).toBe(false);
  });

  it.each([
    ['pending', 'PENDING'],
    ['approved (live)', 'APPROVED'],
    ['rejected', 'REJECTED'],
    ['expired', 'EXPIRED'],
  ] as const)('a %s information request does not reveal the patient’s users row to its requester', async (_label, status) => {
    await clearGrants();
    const decided = status !== 'PENDING';
    await owner.query(
      `INSERT INTO information_requests
         (requester_user_id, requester_hospital_id, target_hospital_id, patient_id, hospital_medical_record_id,
          requested_items, reason, status, approved_items, decided_by, decided_at, share_expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, ARRAY['allergies']::varchar[], 'Continuity of care request', $6,
               $7::varchar[], $8, $9, $10, now())`,
      [
        ids.doctorUserB,
        ids.hospitalB,
        ids.hospitalA,
        ids.patientP,
        ids.hmrPA,
        status,
        status === 'APPROVED' || status === 'EXPIRED' ? ['allergies'] : [],
        decided ? ids.adminA : null,
        decided ? new Date() : null,
        status === 'APPROVED' ? new Date(Date.now() + 86_400_000) : status === 'EXPIRED' ? new Date(Date.now() - 1000) : null,
      ],
    );
    expect(await seesPatientAccount(ctx.doctorB())).toBe(false);
    // the owning hospital's admin still sees the patient's account through its own clause
    expect(await seesPatientAccount(ctx.adminA())).toBe(true);
  });

  it('the grant still shows the requester the staff who decided it, and the hospital the requester', async () => {
    await clearGrants();
    await ownerGrant({ status: 'ACTIVE' });
    const staff = await as(ctx.doctorB(), (client) => client.query('SELECT id FROM users WHERE id = $1', [ids.adminA]));
    expect(staff.rowCount).toBe(1);
    const requester = await as(ctx.adminA(), (client) => client.query('SELECT id FROM users WHERE id = $1', [ids.doctorUserB]));
    expect(requester.rowCount).toBe(1);
  });
});
