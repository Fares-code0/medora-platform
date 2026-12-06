/**
 * Break-Glass / controlled access in the database (ADR-059, owner decision 3).
 *
 * Proves, as a real runtime role (NOSUPERUSER, NOBYPASSRLS, not the owner),
 * with signed tenant context:
 *
 *  - 20261206161000: a live grant / approved information request reaches
 *    only its approved categories; uncategorised clinical tables are deny by
 *    default; nothing crosses patient or hospital; only the requester (the
 *    signed context user) benefits; pending, expired and revoked grants give
 *    nothing.
 *  - 20261206162000: the lifecycle guard refuses renewal/extension, category
 *    widening, kind conversion (ordinary → emergency), an ACTIVE Exceptional
 *    grant without approval, misattributed inserts and decisions, decisions by
 *    a non-admin, a second decision or review, un-revoking, and DELETE — while
 *    the application's own paths (emergency start, admin approval, requester
 *    revoke, admin review) still work.
 *
 * Fixture rows are written as the owner (exempt from RLS and from the guard,
 * by design).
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
const ROLE = 'medora_runtime_e2e_bgi';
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
  requesterB: randomUUID(),
  otherB: randomUUID(),
  staffA: randomUUID(),
  adminA: randomUUID(),
  adminB: randomUUID(),
  suspendedAdminA: randomUUID(),
  doctorB: randomUUID(),
  employmentB: randomUUID(),
  allergyPA: randomUUID(),
  allergyQA: randomUUID(),
  allergyPC: randomUUID(),
  notePA: randomUUID(),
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

const requester: Context = { scope: 'hospital', hospitalId: '', userId: '' };
const ctx = {
  requester: (): Context => ({ ...requester, hospitalId: ids.hospitalB, userId: ids.requesterB }),
  other: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.otherB }),
  staffA: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.staffA }),
  adminA: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.adminA }),
  adminB: (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.adminB }),
  suspendedAdminA: (): Context => ({
    scope: 'hospital',
    hospitalId: ids.hospitalA,
    userId: ids.suspendedAdminA,
  }),
  system: (): Context => ({ scope: 'system' }),
};

/** Which of the probe rows a context can read. */
async function visible(context: Context): Promise<string[]> {
  return as(context, async (client) => {
    const rows = await client.query<{ k: string }>(
      `SELECT 'allergyPA' AS k FROM patient_allergies WHERE id = $1
       UNION ALL SELECT 'allergyQA' FROM patient_allergies WHERE id = $2
       UNION ALL SELECT 'allergyPC' FROM patient_allergies WHERE id = $3
       UNION ALL SELECT 'notePA' FROM patient_notes WHERE id = $4
       UNION ALL SELECT 'hmrPA' FROM hospital_medical_records WHERE id = $5
       UNION ALL SELECT 'patientP' FROM patients WHERE id = $6`,
      [ids.allergyPA, ids.allergyQA, ids.allergyPC, ids.notePA, ids.hmrPA, ids.patientP],
    );
    return rows.rows.map((row) => row.k).sort();
  });
}

async function grant(options: {
  kind?: 'EXCEPTIONAL' | 'EMERGENCY';
  categories: string[];
  status?: string;
  window?: 'live' | 'expired' | 'none';
  requesterId?: string;
  hmr?: string;
  hospital?: string;
}): Promise<string> {
  const grantId = randomUUID();
  const kind = options.kind ?? 'EXCEPTIONAL';
  const status = options.status ?? 'ACTIVE';
  const window = options.window ?? (status === 'PENDING' ? 'none' : 'live');
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
        reason, status, requires_approval, approver_user_id, decided_at, reauthenticated_at, duration_minutes,
        starts_at, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::varchar[], 'Emergency transfer of care', $8, $9, $10, $11, now(), 30,
             $12::timestamptz, $13::timestamptz, now())`,
    [
      grantId,
      kind,
      options.requesterId ?? ids.requesterB,
      options.hospital ?? ids.hospitalA,
      ids.patientP,
      options.hmr ?? ids.hmrPA,
      options.categories,
      status,
      kind === 'EXCEPTIONAL',
      kind === 'EXCEPTIONAL' && status !== 'PENDING' ? ids.adminA : null,
      kind === 'EXCEPTIONAL' && status !== 'PENDING' ? new Date() : null,
      window === 'none'
        ? null
        : window === 'live'
          ? new Date(Date.now() - 60_000)
          : new Date(Date.now() - 120_000),
      window === 'none'
        ? null
        : window === 'live'
          ? new Date(Date.now() + 28 * 60_000)
          : new Date(Date.now() - 1_000),
    ],
  );
  return grantId;
}

async function seedUser(id: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Bgi', 'Probe', 'Bgi Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [id, `usr_bgi_${local}_${id.slice(0, 8)}`, `${local}.${id.slice(0, 8)}@bgi.e2e.test`, role],
  );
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

  for (const [id, name] of [
    [ids.hospitalA, 'A'],
    [ids.hospitalB, 'B'],
    [ids.hospitalC, 'C'],
  ] as const) {
    await owner.query(
      `INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`,
      [id, `hsp_bgi_${id.slice(0, 8)}`, `BGI Hospital ${name} ${id.slice(0, 8)}`],
    );
  }
  for (const [id, key] of [
    [ids.patientP, 'P'],
    [ids.patientQ, 'Q'],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       VALUES ($1, $2, $3, 'Bgi Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
      [id, `PT-BGI${key}${tag.slice(0, 5)}`, `MRN-BGI-${key}${tag}`],
    );
  }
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
  await seedUser(ids.requesterB, 'reqb', 'doctor');
  await seedUser(ids.otherB, 'othb', 'doctor');
  await seedUser(ids.staffA, 'stfa', 'doctor');
  await seedUser(ids.adminA, 'adma', 'admin');
  await seedUser(ids.adminB, 'admb', 'admin');
  await seedUser(ids.suspendedAdminA, 'susa', 'admin');
  for (const [user, hospital] of [
    [ids.adminA, ids.hospitalA],
    [ids.adminB, ids.hospitalB],
    [ids.suspendedAdminA, ids.hospitalA],
  ] as const) {
    await owner.query(
      `INSERT INTO hospital_role_assignments (user_id, hospital_id, role_id)
       SELECT $1, $2, r.id FROM roles r WHERE r.code = 'admin'`,
      [user, hospital],
    );
  }
  await owner.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [ids.suspendedAdminA]);
  // The requester is a doctor in clinical standing at hospital B (verified, employed there).
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone,
                          verification_status, updated_at)
     VALUES ($1, $2, 'Bgi Doctor', 'GP', $3, $4, '+1 555 000 0002', 'verified', now())`,
    [ids.doctorB, ids.requesterB, `LIC-BGI-${tag}`, `doctor.${tag}@bgi.e2e.test`],
  );
  await owner.query(
    `INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.employmentB, ids.doctorB, ids.hospitalB],
  );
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
  await owner.query(
    `INSERT INTO patient_notes (id, patient_id, hospital_id, hospital_medical_record_id, author_id, title, body, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'Note', 'Uncategorised clinical note', now())`,
    [ids.notePA, ids.patientP, ids.hospitalA, ids.hmrPA, ids.staffA],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  const patients = [ids.patientP, ids.patientQ];
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM patient_notes WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM patient_allergies WHERE patient_id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM hospital_medical_records WHERE patient_id = ANY($1::uuid[])', [
    patients,
  ]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [patients]);
  await owner.query('DELETE FROM hospital_role_assignments WHERE user_id = ANY($1::uuid[])', [
    [ids.adminA, ids.adminB, ids.suspendedAdminA],
  ]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentB]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [ids.doctorB]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
    [ids.requesterB, ids.otherB, ids.staffA, ids.adminA, ids.adminB, ids.suspendedAdminA],
  ]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [
    [ids.hospitalA, ids.hospitalB, ids.hospitalC],
  ]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

const clearGrants = async (): Promise<void> => {
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = $1', [ids.patientP]);
  await owner.query('DELETE FROM information_requests WHERE patient_id = $1', [ids.patientP]);
};

describe('category-scoped controlled access (20261206161000)', () => {
  it('baseline: hospital B sees nothing of patient P at hospital A without a grant', async () => {
    await clearGrants();
    expect(await visible(ctx.requester())).toEqual([]);
    // positive control: hospital A's own staff see everything of A
    expect(await visible(ctx.staffA())).toEqual([
      'allergyPA',
      'allergyQA',
      'hmrPA',
      'notePA',
      'patientP',
    ]);
  });

  it('an `allergies` grant reveals P’s allergy at A only: no identity, no uncategorised note, no other patient, no other hospital', async () => {
    await clearGrants();
    await grant({ categories: ['allergies'] });
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });

  it('identity is its own category: it reveals the record envelope and the patient row', async () => {
    await clearGrants();
    await grant({ categories: ['identity', 'allergies'] });
    expect(await visible(ctx.requester())).toEqual(['allergyPA', 'hmrPA', 'patientP']);
  });

  it('every category granted still leaves uncategorised tables (patient_notes) deny-by-default', async () => {
    await clearGrants();
    await grant({ categories: ['identity', 'records', 'labs', 'prescriptions', 'allergies'] });
    expect(await visible(ctx.requester())).toEqual(['allergyPA', 'hmrPA', 'patientP']);
  });

  it('wrong category: a `labs` grant reveals no allergy', async () => {
    await clearGrants();
    await grant({ categories: ['labs'] });
    expect(await visible(ctx.requester())).toEqual([]);
  });

  it('attribution: another user at the requester’s hospital gains nothing from the grant', async () => {
    await clearGrants();
    await grant({ categories: ['identity', 'allergies'] });
    expect(await visible(ctx.other())).toEqual([]);
  });

  it('a pending, an expired and a revoked grant give nothing', async () => {
    await clearGrants();
    await grant({ categories: ['allergies'], status: 'PENDING' });
    await grant({ categories: ['allergies'], window: 'expired' });
    const revoked = await grant({ categories: ['allergies'] });
    await owner.query(
      `UPDATE exceptional_access_grants SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`,
      [revoked, ids.requesterB],
    );
    expect(await visible(ctx.requester())).toEqual([]);
  });

  it('an Emergency Override is category-scoped the same way', async () => {
    await clearGrants();
    await grant({ kind: 'EMERGENCY', categories: ['allergies'] });
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });

  it('an approved information request is category-scoped on approved_items', async () => {
    await clearGrants();
    const request = randomUUID();
    await owner.query(
      `INSERT INTO information_requests
         (id, requester_user_id, requester_hospital_id, target_hospital_id, patient_id, hospital_medical_record_id,
          requested_items, reason, status, approved_items, decided_by, decided_at, share_expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY['labs','allergies'], 'Continuity of care request', 'APPROVED',
               ARRAY['labs'], $7, now(), now() + interval '1 day', now())`,
      [request, ids.requesterB, ids.hospitalB, ids.hospitalA, ids.patientP, ids.hmrPA, ids.adminA],
    );
    expect(await visible(ctx.requester())).toEqual([]);
    await owner.query(
      `UPDATE information_requests SET approved_items = ARRAY['allergies'] WHERE id = $1`,
      [request],
    );
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });

  it('the catalog: no policy uses the uncategorised helper; five read policies carry their category', async () => {
    const legacy = await owner.query(
      `SELECT tablename FROM pg_policies WHERE schemaname = 'public'
          AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'has_controlled_access'`,
    );
    expect(legacy.rows).toEqual([]);
    const scoped = await owner.query<{ t: string; c: string }>(
      `SELECT tablename AS t, substring(qual from 'has_controlled_category_access_ctx\\(.*''(\\w+)''::text\\)') AS c
         FROM pg_policies WHERE schemaname = 'public' AND qual ~ 'has_controlled_category_access_ctx'
          AND policyname = tablename || '_read' ORDER BY 1`,
    );
    expect(scoped.rows).toEqual([
      { t: 'hospital_medical_records', c: 'identity' },
      { t: 'lab_orders', c: 'labs' },
      { t: 'medical_records', c: 'records' },
      { t: 'patient_allergies', c: 'allergies' },
      { t: 'prescriptions', c: 'prescriptions' },
    ]);
    // Any other policy that admits rows through controlled access (e.g. the
    // clinical-actor restriction of ADR-053, when deployed) uses its table's category.
    const expected: Record<string, string> = Object.fromEntries(
      scoped.rows.map((row) => [row.t, row.c]),
    );
    const others = await owner.query<{ t: string; c: string }>(
      `SELECT tablename AS t, substring(qual from 'has_controlled_category_access_ctx\\(.*''(\\w+)''::text\\)') AS c
         FROM pg_policies WHERE schemaname = 'public' AND qual ~ 'has_controlled_category_access_ctx'
          AND policyname <> tablename || '_read'`,
    );
    for (const row of others.rows) expect(row.c, row.t).toBe(expected[row.t]);
  });

  it('a Hospital Admin holding an approved grant reads only its category (the exceptional path survives any clinical-actor restriction)', async () => {
    await clearGrants();
    await grant({ categories: ['allergies'], requesterId: ids.adminB });
    expect(await visible(ctx.adminB())).toEqual(['allergyPA']);
    // control: the doctor in standing holding the same approved grant reads too
    await clearGrants();
    await grant({ categories: ['allergies'], requesterId: ids.requesterB });
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });

  it('Round 3: an EMERGENCY grant held by a non-doctor reads nothing; an approved EXCEPTIONAL one is unchanged', async () => {
    await clearGrants();
    await grant({ kind: 'EMERGENCY', categories: ['allergies'], requesterId: ids.adminB });
    expect(await visible(ctx.adminB())).toEqual([]);
    await clearGrants();
    await grant({ kind: 'EMERGENCY', categories: ['allergies'], requesterId: ids.requesterB });
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });
});

describe('the grant lifecycle guard (20261206162000)', () => {
  const insertGrant = (
    client: PoolClient,
    values: {
      requesterId: string;
      kind: string;
      status: string;
      approver?: string | null;
      minutes?: number;
      startsIn?: string;
      reauthenticatedAt?: string;
      categories?: string[];
    },
  ) =>
    client.query(
      `INSERT INTO exceptional_access_grants
         (kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status,
          requires_approval, approver_user_id, reauthenticated_at, duration_minutes, starts_at, expires_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $12::varchar[], 'Unconscious patient, emergency', $6::text, $7, $8::uuid,
               coalesce($10::timestamptz, now()), 30,
               CASE WHEN $6::text = 'ACTIVE' THEN now() + $11::interval END,
               CASE WHEN $6::text = 'ACTIVE' THEN now() + $11::interval + make_interval(mins => $9::int) END, now())
       RETURNING id`,
      [
        values.kind,
        values.requesterId,
        ids.hospitalA,
        ids.patientP,
        ids.hmrPA,
        values.status,
        values.kind === 'EXCEPTIONAL',
        values.approver ?? null,
        values.minutes ?? 30,
        values.reauthenticatedAt ?? null,
        values.startsIn ?? '0 seconds',
        values.categories ?? ['allergies'],
      ],
    );

  it('the application’s paths still work: an Emergency Override starts ACTIVE as its requester, and reads', async () => {
    await clearGrants();
    const created = await as(ctx.requester(), (client) =>
      insertGrant(client, { requesterId: ids.requesterB, kind: 'EMERGENCY', status: 'ACTIVE' }),
    );
    expect(created.rowCount).toBe(1);
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
  });

  it('refuses an insert attributed to another user (attribution)', async () => {
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, { requesterId: ids.otherB, kind: 'EMERGENCY', status: 'ACTIVE' }),
      ),
    ).rejects.toThrow(/the requester must be the acting user/);
  });

  it('refuses an ACTIVE Exceptional grant at insert (no approval bypass), even naming an approver', async () => {
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EXCEPTIONAL',
          status: 'ACTIVE',
          approver: ids.adminA,
        }),
      ),
    ).rejects.toThrow(/new grant carries no decision|Exceptional Access waits for approval/);
  });

  it('refuses an emergency window longer than the requested duration', async () => {
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EMERGENCY',
          status: 'ACTIVE',
          minutes: 31,
        }),
      ),
    ).rejects.toThrow(/exceeds the requested duration/);
  });

  it('no dormant grant: an Emergency Override starting in the future is refused (server clock)', async () => {
    await clearGrants();
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EMERGENCY',
          status: 'ACTIVE',
          startsIn: '1 year',
        }),
      ),
    ).rejects.toThrow(/starts now \(no dormant grant\)/);
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EMERGENCY',
          status: 'ACTIVE',
          startsIn: '-1 day',
        }),
      ),
    ).rejects.toThrow(/starts now \(no dormant grant\)/);
  });

  it('re-authentication must be current: a stale reauthenticated_at is refused', async () => {
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EMERGENCY',
          status: 'ACTIVE',
          reauthenticatedAt: '2000-01-01T00:00:00Z',
        }),
      ),
    ).rejects.toThrow(/re-authentication must be current/);
  });

  it('eligibility mirrors the API: no Emergency Override by a doctor out of standing, an admin, or a patient', async () => {
    const emergencyAs = (context: Context, requesterId: string) =>
      as(context, (client) =>
        insertGrant(client, { requesterId, kind: 'EMERGENCY', status: 'ACTIVE' }),
      );
    // a doctor-role account with no verified doctor record / employment (no clinical standing)
    await expect(emergencyAs(ctx.other(), ids.otherB)).rejects.toThrow(
      /not eligible for EMERGENCY/,
    );
    // a Hospital Admin
    await expect(emergencyAs(ctx.adminB(), ids.adminB)).rejects.toThrow(
      /not eligible for EMERGENCY/,
    );
    // the requesting doctor, but under a context other than its own hospital
    await expect(
      emergencyAs(
        { scope: 'hospital', hospitalId: ids.hospitalC, userId: ids.requesterB },
        ids.requesterB,
      ),
    ).rejects.toThrow(/not eligible for EMERGENCY/);
    // patient scope writes no grant row at all
    await expect(
      emergencyAs({ scope: 'patient', userId: ids.requesterB }, ids.requesterB),
    ).rejects.toThrow(/not eligible|row-level security/);
    // a Hospital Admin may ask for EXCEPTIONAL (pending) only at its own hospital, as the API allows
    await expect(
      as(ctx.adminB(), (client) =>
        insertGrant(client, { requesterId: ids.adminB, kind: 'EXCEPTIONAL', status: 'PENDING' }),
      ),
    ).rejects.toThrow(/not eligible for EXCEPTIONAL/);
  });

  it('categories: never NULL, never outside the API vocabulary', async () => {
    await clearGrants();
    await expect(
      as(ctx.requester(), (client) =>
        insertGrant(client, {
          requesterId: ids.requesterB,
          kind: 'EMERGENCY',
          status: 'ACTIVE',
          categories: ['bogus'],
        }),
      ),
    ).rejects.toThrow(/categories_vocabulary_check/);
    const live = await grant({ kind: 'EMERGENCY', categories: ['allergies'] });
    await expect(
      as(ctx.requester(), (client) =>
        client.query('UPDATE exceptional_access_grants SET categories = NULL WHERE id = $1', [
          live,
        ]),
      ),
    ).rejects.toThrow(/categories may only narrow|categories_vocabulary_check/);
  });

  it('renewal denied: the requester cannot extend a live grant, nor reopen an expired one', async () => {
    await clearGrants();
    const live = await grant({ kind: 'EMERGENCY', categories: ['allergies'] });
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET expires_at = expires_at + interval '1 day' WHERE id = $1`,
          [live],
        ),
      ),
    ).rejects.toThrow(/never extended or renewed/);
    const expired = await grant({
      kind: 'EMERGENCY',
      categories: ['allergies'],
      window: 'expired',
    });
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET expires_at = now() + interval '10 minutes' WHERE id = $1`,
          [expired],
        ),
      ),
    ).rejects.toThrow(/never extended or renewed/);
    // Shortening (ending early) is allowed.
    const shortened = await as(ctx.requester(), (client) =>
      client.query(
        `UPDATE exceptional_access_grants SET expires_at = now() + interval '1 minute' WHERE id = $1`,
        [live],
      ),
    );
    expect(shortened.rowCount).toBe(1);
  });

  it('refuses widening categories and converting kind (ordinary → emergency)', async () => {
    await clearGrants();
    const pending = await grant({ categories: ['allergies'], status: 'PENDING' });
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET categories = ARRAY['allergies','labs'] WHERE id = $1`,
          [pending],
        ),
      ),
    ).rejects.toThrow(/categories may only narrow/);
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET kind = 'EMERGENCY', requires_approval = false WHERE id = $1`,
          [pending],
        ),
      ),
    ).rejects.toThrow(/immutable/);
  });

  it('a decision is the hospital’s own admin’s, as themselves, once', async () => {
    await clearGrants();
    const pending = await grant({ categories: ['allergies'], status: 'PENDING' });
    const approve = (context: Context, approver: string) =>
      as(context, (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET status = 'ACTIVE', approver_user_id = $2, decided_at = now(),
                  starts_at = now(), expires_at = now() + interval '30 minutes' WHERE id = $1`,
          [pending, approver],
        ),
      );
    // the requester cannot approve, naming someone else
    await expect(approve(ctx.requester(), ids.adminA)).rejects.toThrow(
      /only the hospital's own Hospital Admin decides/,
    );
    // hospital A's non-admin staff cannot approve
    await expect(approve(ctx.staffA(), ids.staffA)).rejects.toThrow(
      /only the hospital's own Hospital Admin decides/,
    );
    // the window may not exceed the requested duration
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET status = 'ACTIVE', approver_user_id = $2, decided_at = now(),
                  starts_at = now(), expires_at = now() + interval '31 minutes' WHERE id = $1`,
          [pending, ids.adminA],
        ),
      ),
    ).rejects.toThrow(/exceeds the requested duration/);
    // a suspended admin (assignment still unrevoked) cannot approve
    await expect(approve(ctx.suspendedAdminA(), ids.suspendedAdminA)).rejects.toThrow(
      /only the hospital's own Hospital Admin decides/,
    );
    // an approval cannot be dated ahead (dormant grant)
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET status = 'ACTIVE', approver_user_id = $2, decided_at = now(),
                  starts_at = now() + interval '5 years', expires_at = now() + interval '5 years 20 minutes'
            WHERE id = $1`,
          [pending, ids.adminA],
        ),
      ),
    ).rejects.toThrow(/an approved window, start now/);
    expect((await approve(ctx.adminA(), ids.adminA)).rowCount).toBe(1);
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
    await expect(
      as(ctx.adminA(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET decision_note = 'changed' WHERE id = $1`,
          [pending],
        ),
      ),
    ).rejects.toThrow(/a decision is final/);
  });

  it('revocation: by the requester as themselves, final; never deleted', async () => {
    await clearGrants();
    const live = await grant({ kind: 'EMERGENCY', categories: ['allergies'] });
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`,
          [live, ids.adminA],
        ),
      ),
    ).rejects.toThrow(/only the requester or the hospital's admin revokes/);
    const revoked = await as(ctx.requester(), (client) =>
      client.query(
        `UPDATE exceptional_access_grants SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`,
        [live, ids.requesterB],
      ),
    );
    expect(revoked.rowCount).toBe(1);
    expect(await visible(ctx.requester())).toEqual([]);
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET status = 'ACTIVE', revoked_at = NULL, revoked_by = NULL WHERE id = $1`,
          [live],
        ),
      ),
    ).rejects.toThrow(/not a grant transition|revocation is final/);
    await expect(
      as(ctx.requester(), (client) =>
        client.query('DELETE FROM exceptional_access_grants WHERE id = $1', [live]),
      ),
    ).rejects.toThrow(/never deleted/);
  });

  it('retrospective review: an Emergency Override, by the hospital’s admin, once; with its note', async () => {
    await clearGrants();
    // a post-event review: the override's window has passed
    const emergency = await grant({ kind: 'EMERGENCY', categories: ['allergies'], window: 'expired' });
    const exceptional = await grant({ categories: ['allergies'] });
    const review = (context: Context, id: string, reviewer: string) =>
      as(context, (client) =>
        client.query(
          `UPDATE exceptional_access_grants SET reviewed_by = $2, reviewed_at = now(), review_outcome = 'JUSTIFIED',
                  review_note = 'Emergency confirmed', review_status = 'REVIEWED' WHERE id = $1`,
          [id, reviewer],
        ),
      );
    await expect(review(ctx.staffA(), emergency, ids.staffA)).rejects.toThrow(
      /only the hospital's own Hospital Admin holding logs.view reviews/,
    );
    await expect(review(ctx.adminA(), exceptional, ids.adminA)).rejects.toThrow(
      /a review closes a pending Emergency Override review/,
    );
    expect((await review(ctx.adminA(), emergency, ids.adminA)).rowCount).toBe(1);
    await expect(review(ctx.adminA(), emergency, ids.adminA)).rejects.toThrow(/a review is final/);
    const stored = await owner.query<{ n: string }>(
      'SELECT review_note AS n FROM exceptional_access_grants WHERE id = $1',
      [emergency],
    );
    expect(stored.rows[0]?.n).toBe('Emergency confirmed');
  });

  it('system scope (staffing revocation) still revokes another user’s grant', async () => {
    await clearGrants();
    const live = await grant({ kind: 'EMERGENCY', categories: ['allergies'] });
    const revoked = await as(ctx.system(), (client) =>
      client.query(
        `UPDATE exceptional_access_grants SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1`,
        [live, ids.adminA],
      ),
    );
    expect(revoked.rowCount).toBe(1);
  });
});

describe('the information-request lifecycle guard (20261206162000)', () => {
  it('a request is created PENDING by its requester; decided once by the owning admin; never extended', async () => {
    await clearGrants();
    const insert = (
      status: string,
      requesterId: string,
      requesterHospital: string = ids.hospitalB,
    ) =>
      as(ctx.requester(), (client) =>
        client.query<{ id: string }>(
          `INSERT INTO information_requests
             (requester_user_id, requester_hospital_id, target_hospital_id, patient_id, hospital_medical_record_id,
              requested_items, reason, status, approved_items, share_expires_at, decided_by, decided_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, ARRAY['allergies'], 'Continuity of care request', $6::text,
                   CASE WHEN $6::text = 'APPROVED' THEN ARRAY['allergies'] ELSE ARRAY[]::varchar[] END,
                   CASE WHEN $6::text = 'APPROVED' THEN now() + interval '1 day' END,
                   CASE WHEN $6::text = 'APPROVED' THEN $7::uuid END,
                   CASE WHEN $6::text = 'APPROVED' THEN now() END, now())
           RETURNING id`,
          [
            requesterId,
            requesterHospital,
            ids.hospitalA,
            ids.patientP,
            ids.hmrPA,
            status,
            ids.adminA,
          ],
        ),
      );
    await expect(insert('APPROVED', ids.requesterB)).rejects.toThrow(/created PENDING, undecided/);
    await expect(insert('PENDING', ids.otherB)).rejects.toThrow(
      /the requester must be the acting user/,
    );
    // the requesting hospital is the acting context's, never another
    await expect(insert('PENDING', ids.requesterB, ids.hospitalC)).rejects.toThrow(
      /the requesting hospital is the acting context's/,
    );
    const id = (await insert('PENDING', ids.requesterB)).rows[0]?.id ?? '';

    const approve = (context: Context, decider: string) =>
      as(context, (client) =>
        client.query(
          `UPDATE information_requests SET status = 'APPROVED', approved_items = ARRAY['allergies'], decided_by = $2,
                  decided_at = now(), share_expires_at = now() + interval '1 day' WHERE id = $1`,
          [id, decider],
        ),
      );
    await expect(approve(ctx.staffA(), ids.staffA)).rejects.toThrow(
      /only the owning hospital's Hospital Admin decides/,
    );
    expect((await approve(ctx.adminA(), ids.adminA)).rowCount).toBe(1);
    expect(await visible(ctx.requester())).toEqual(['allergyPA']);
    await expect(
      as(ctx.requester(), (client) =>
        client.query(
          `UPDATE information_requests SET share_expires_at = share_expires_at + interval '1 day' WHERE id = $1`,
          [id],
        ),
      ),
    ).rejects.toThrow(/never extended or renewed/);
    await expect(
      as(ctx.requester(), (client) =>
        client.query('DELETE FROM information_requests WHERE id = $1', [id]),
      ),
    ).rejects.toThrow(/never deleted/);
  });
});
