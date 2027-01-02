/**
 * Identity, login and account tables under Row-Level Security (D-02,
 * migration 20261205120000_identity_table_protection; audit F-02).
 *
 * Every assertion runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS) with
 * transaction-local context, exactly as the application runs; fixtures are
 * written by the owner, which RLS exempts. It proves behaviour:
 *  - no context reads and writes no identity row;
 *  - nobody but the account (or system) reads its password hash, tokens,
 *    one-time codes or sessions; a hospital administers only its own staff's
 *    sessions; platform administers every account;
 *  - a hospital sees its staff and patients, not another hospital's;
 *  - authorization columns change only under system / platform;
 *  - a role change still revokes every session (definer trigger);
 *  - the interim link-code redemption exposes live codes only.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TenantScope } from '../src/shared/database/tenant-context';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_db_identity_e2e';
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
  docUserA: id(),
  docUserA2: id(),
  docUserB: id(),
  patientUser: id(),
  platformAdmin: id(),
  stranger: id(),
  codeHolder: id(),
  patientUserB: id(),
  patientB: id(),
  hmrB: id(),
  doctorA: id(),
  doctorA2: id(),
  doctorB: id(),
  employmentA: id(),
  employmentA2: id(),
  employmentB: id(),
  patient: id(),
  hmr: id(),
  sessionA: id(),
  sessionB: id(),
  liveCode: id(),
  usedCode: id(),
  invitation: id(),
  customRoleB: id(),
};
const tag = ids.hospitalA.slice(0, 8);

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
    await client.query('ROLLBACK');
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
     SELECT $1, $2, 'Ident', 'Probe', 'Ident Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_idp_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@db-identity.e2e.test`, role],
  );
  await owner.query(`INSERT INTO user_credentials (user_id, password_hash, updated_at) VALUES ($1, $2, now())`, [
    userId,
    `$argon2id$probe-${local}`,
  ]);
}

const hospitalA = () => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.docUserA });
const hospitalB = () => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.docUserB });
const platform = () => ({ scope: 'platform', userId: ids.platformAdmin });
const patient = () => ({ scope: 'patient', patientId: ids.patient, userId: ids.patientUser });
const self = () => ({ scope: 'self', userId: ids.stranger });
const system = () => ({ scope: 'system' });
const none = () => ({});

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

  for (const [hospital, name] of [
    [ids.hospitalA, 'A'],
    [ids.hospitalB, 'B'],
  ] as const) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_idp_${hospital.slice(0, 8)}`,
      `Identity Hospital ${name} ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.docUserA, 'doca', 'doctor');
  await seedUser(ids.docUserA2, 'doca2', 'doctor');
  await seedUser(ids.docUserB, 'docb', 'doctor');
  await seedUser(ids.patientUser, 'pat', 'patient');
  await seedUser(ids.platformAdmin, 'padm', 'admin');
  await seedUser(ids.stranger, 'strng', 'doctor');
  await seedUser(ids.codeHolder, 'code', 'patient');
  await seedUser(ids.patientUserB, 'patb', 'patient');
  await owner.query(`INSERT INTO platform_admin_grants (user_id, reason) VALUES ($1, 'db-identity e2e')`, [ids.platformAdmin]);

  for (const [doctor, user, employment, hospital, n] of [
    [ids.doctorA, ids.docUserA, ids.employmentA, ids.hospitalA, 'a'],
    [ids.doctorA2, ids.docUserA2, ids.employmentA2, ids.hospitalA, 'a2'],
    [ids.doctorB, ids.docUserB, ids.employmentB, ids.hospitalB, 'b'],
  ] as const) {
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
       VALUES ($1, $2, 'Ident Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
      [doctor, user, `LIC-IDP-${n}-${tag}`, `doctor.${n}.${tag}@db-identity.e2e.test`],
    );
    await owner.query(
      `INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [employment, doctor, hospital],
    );
  }

  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
     VALUES ($1, $2, $3, 'Ident Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
    [ids.patient, `PT-IDP${tag}`, `MRN-IDP-${tag}`, ids.patientUser],
  );
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.hmr, ids.patient, ids.hospitalA],
  );
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
     VALUES ($1, $2, $3, 'Ident Patient B', '1981-01-01', 'male', 'A+', '+1 555 000 0003', $4, now())`,
    [ids.patientB, `PT-IDPB${tag}`, `MRN-IDPB-${tag}`, ids.patientUserB],
  );
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.hmrB, ids.patientB, ids.hospitalB],
  );

  for (const [session, user] of [
    [ids.sessionA, ids.docUserA2],
    [ids.sessionB, ids.docUserB],
  ] as const) {
    await owner.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [session, user, `rth-${session}`],
    );
  }
  await owner.query(
    `INSERT INTO verification_tokens (user_id, kind, token_hash, expires_at) VALUES ($1, 'password_reset', $2, now() + interval '1 hour')`,
    [ids.docUserB, `vt-${tag}`],
  );
  await owner.query(
    `INSERT INTO otp_codes (user_id, code_hash, expires_at) VALUES ($1, 'otp-hash', now() + interval '5 minutes')`,
    [ids.docUserB],
  );
  await owner.query(
    `INSERT INTO patient_account_link_codes (id, user_id, code_hash, expires_at) VALUES ($1, $2, $3, now() + interval '10 minutes')`,
    [ids.liveCode, ids.codeHolder, 'a'.repeat(56) + tag],
  );
  await owner.query(
    `INSERT INTO patient_account_link_codes (id, user_id, code_hash, created_at, expires_at, used_at)
     VALUES ($1, $2, $3, now() - interval '20 minutes', now() - interval '5 minutes', now() - interval '10 minutes')`,
    [ids.usedCode, ids.docUserB, 'b'.repeat(56) + tag],
  );
  await owner.query(
    `INSERT INTO admin_invitations (id, email, token_hash, role_id, expires_at)
     SELECT $1, $2, $3, r.id, now() + interval '1 day' FROM roles r WHERE r.code = 'admin'`,
    [ids.invitation, `invite.${tag}@db-identity.e2e.test`, `inv-${tag}`],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  const users = [...fixtureUsers(), ids.codeHolder, ids.patientUserB];
  await owner.query('DELETE FROM admin_invitations WHERE id = $1', [ids.invitation]);
  await owner.query('DELETE FROM roles WHERE hospital_id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = ANY($1::uuid[])', [[ids.hmr, ids.hmrB]]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [[ids.patient, ids.patientB]]);
  await owner.query('DELETE FROM doctor_employments WHERE id = ANY($1::uuid[])', [
    [ids.employmentA, ids.employmentA2, ids.employmentB],
  ]);
  await owner.query('DELETE FROM doctors WHERE id = ANY($1::uuid[])', [[ids.doctorA, ids.doctorA2, ids.doctorB]]);
  await owner.query('DELETE FROM login_events WHERE user_id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, async () => {
    await dropTestRole(owner, ROLE);
  });
  await owner.end();
});

const fixtureUsers = () => [ids.docUserA, ids.docUserA2, ids.docUserB, ids.patientUser, ids.platformAdmin, ids.stranger];

describe('no tenant context reads and writes nothing (fail closed)', () => {
  it('reads no account, credential, session, token, role or invitation', async () => {
    for (const table of ['users', 'user_credentials', 'sessions', 'verification_tokens', 'otp_codes',
      'patient_account_link_codes', 'roles', 'permissions', 'admin_invitations', 'login_events']) {
      expect(await rows(none(), `SELECT 1 FROM ${table}`), table).toBe(0);
    }
  });

  it('cannot promote an account, replace a hash or plant a session', async () => {
    expect(
      await rows(none(), `UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'admin') WHERE id = $1`, [ids.docUserB]),
    ).toBe(0);
    expect(await rows(none(), `UPDATE user_credentials SET password_hash = 'x' WHERE user_id = $1`, [ids.docUserB])).toBe(0);
    expect(
      await code(none(), `INSERT INTO sessions (user_id, refresh_token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
        ids.docUserB,
        `planted-${tag}`,
      ]),
    ).toBe('42501');
    expect(
      await code(none(), `INSERT INTO login_events (attempted_email, result) VALUES ('x@y.z', 'failed')`),
    ).toBe('42501');
  });
});

describe('secrets are the account’s own', () => {
  it('a hospital user reads only its own credential row', async () => {
    expect(await rows(hospitalA(), 'SELECT 1 FROM user_credentials WHERE user_id = ANY($1::uuid[])', [fixtureUsers()])).toBe(1);
    expect(await rows(hospitalA(), 'SELECT 1 FROM user_credentials WHERE user_id = $1', [ids.docUserB])).toBe(0);
    expect(await rows(hospitalA(), `UPDATE user_credentials SET password_hash = 'x' WHERE user_id = $1`, [ids.docUserA2])).toBe(0);
  });

  it('nobody else reads or moves the last used authenticator step (#413)', async () => {
    const move = 'UPDATE user_credentials SET totp_last_step = NULL WHERE user_id = $1';
    const read = 'SELECT totp_last_step FROM user_credentials WHERE user_id = $1';
    for (const [name, other] of Object.entries({ hospitalA: hospitalA(), patient: patient(), platform: platform(), self: self(), none: none() })) {
      expect(await rows(other, read, [ids.docUserB]), name).toBe(0);
      expect(await rows(other, move, [ids.docUserB]), name).toBe(0);
    }
    expect(await rows(hospitalB(), move, [ids.docUserB])).toBe(1);
    expect(await rows(system(), move, [ids.docUserB])).toBe(1);
  });

  it('platform administration does not read password hashes, tokens or codes', async () => {
    expect(await rows(platform(), 'SELECT 1 FROM user_credentials WHERE user_id = $1', [ids.docUserB])).toBe(0);
    expect(await rows(platform(), 'SELECT 1 FROM verification_tokens WHERE user_id = $1', [ids.docUserB])).toBe(0);
    expect(await rows(platform(), 'SELECT 1 FROM otp_codes WHERE user_id = $1', [ids.docUserB])).toBe(0);
  });

  it('another account’s token and one-time code are invisible; its own are not', async () => {
    expect(await rows(hospitalA(), 'SELECT 1 FROM verification_tokens WHERE user_id = $1', [ids.docUserB])).toBe(0);
    expect(await rows(hospitalA(), 'SELECT 1 FROM otp_codes WHERE user_id = $1', [ids.docUserB])).toBe(0);
    expect(await rows(hospitalB(), 'SELECT 1 FROM verification_tokens WHERE user_id = $1', [ids.docUserB])).toBe(1);
    expect(await rows(hospitalB(), 'SELECT 1 FROM otp_codes WHERE user_id = $1', [ids.docUserB])).toBe(1);
  });

  it('system (the pre-authentication flows) reads everything it needs', async () => {
    expect(await rows(system(), 'SELECT 1 FROM user_credentials WHERE user_id = ANY($1::uuid[])', [fixtureUsers()])).toBe(6);
    expect(await rows(system(), 'SELECT 1 FROM sessions WHERE id = ANY($1::uuid[])', [[ids.sessionA, ids.sessionB]])).toBe(2);
  });
});

describe('sessions are administered explicitly', () => {
  it('a hospital revokes its own staff member’s session, never another hospital’s', async () => {
    expect(await rows(hospitalA(), 'UPDATE sessions SET revoked_at = now() WHERE id = $1', [ids.sessionA])).toBe(1);
    expect(await rows(hospitalA(), 'UPDATE sessions SET revoked_at = now() WHERE id = $1', [ids.sessionB])).toBe(0);
    expect(await rows(hospitalA(), 'SELECT 1 FROM sessions WHERE id = $1', [ids.sessionB])).toBe(0);
  });

  it('platform counts and revokes any account’s sessions', async () => {
    expect(await rows(platform(), 'UPDATE sessions SET revoked_at = now() WHERE id = $1', [ids.sessionB])).toBe(1);
  });

  it('a role change revokes every session of the account (trigger runs as owner)', async () => {
    const live = await as(platform(), async (client) => {
      await client.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'nurse') WHERE id = $1`, [ids.docUserB]);
      return (await client.query('SELECT 1 FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [ids.docUserB])).rowCount;
    });
    expect(live).toBe(0);
  });
});

describe('a hospital cannot browse unrelated identity records', () => {
  it('hospital A sees its staff, its patient and the doctor directory — not hospital B’s patient or an unaffiliated account', async () => {
    const visible = await as(hospitalA(), async (client) =>
      (
        await client.query<{ id: string }>('SELECT id FROM users WHERE id = ANY($1::uuid[])', [
          [...fixtureUsers(), ids.patientUserB],
        ])
      ).rows.map((row) => row.id),
    );
    expect(visible.sort()).toEqual([ids.docUserA, ids.docUserA2, ids.docUserB, ids.patientUser, ids.platformAdmin].sort());
  });

  it('hospital B sees its own patient, hospital A does not', async () => {
    expect(await rows(hospitalB(), 'SELECT 1 FROM users WHERE id = $1', [ids.patientUserB])).toBe(1);
    expect(await rows(hospitalA(), 'SELECT 1 FROM users WHERE id = $1', [ids.patientUserB])).toBe(0);
  });

  it('a patient sees the staff of its hospitals, not another hospital’s', async () => {
    expect(await rows(patient(), 'SELECT 1 FROM users WHERE id = $1', [ids.docUserA])).toBe(1);
    expect(await rows(patient(), 'SELECT 1 FROM users WHERE id = $1', [ids.docUserB])).toBe(0);
  });

  it('an account with no tenant sees itself and Platform Administrators only', async () => {
    const visible = await as(self(), async (client) =>
      (await client.query<{ id: string }>('SELECT id FROM users WHERE id = ANY($1::uuid[])', [fixtureUsers()])).rows.map(
        (row) => row.id,
      ),
    );
    expect(visible.sort()).toEqual([ids.stranger, ids.platformAdmin].sort());
  });

  it('platform administration sees every account', async () => {
    expect(await rows(platform(), 'SELECT 1 FROM users WHERE id = ANY($1::uuid[])', [fixtureUsers()])).toBe(6);
  });
});

describe('authorization columns change only under explicit administration', () => {
  it('an account cannot change its own role, status or email', async () => {
    expect(
      await code(hospitalA(), `UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'admin') WHERE id = $1`, [ids.docUserA]),
    ).toBe('42501');
    expect(await code(hospitalA(), `UPDATE users SET status = 'active', email = 'x@y.z' WHERE id = $1`, [ids.docUserA])).toBe('42501');
  });

  it('an account edits its own profile', async () => {
    expect(await rows(hospitalA(), `UPDATE users SET phone = '+1 555 111 1111' WHERE id = $1`, [ids.docUserA])).toBe(1);
  });

  it('a hospital bumps its staff member’s authz version but cannot edit their profile', async () => {
    expect(await rows(hospitalA(), 'UPDATE users SET authz_version = authz_version + 1 WHERE id = $1', [ids.docUserA2])).toBe(1);
    expect(await code(hospitalA(), `UPDATE users SET display_name = 'Renamed' WHERE id = $1`, [ids.docUserA2])).toBe('42501');
    expect(await rows(hospitalA(), 'UPDATE users SET authz_version = authz_version + 1 WHERE id = $1', [ids.docUserB])).toBe(0);
  });

  it('platform administration changes a role', async () => {
    expect(
      await rows(platform(), `UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'nurse') WHERE id = $1`, [ids.docUserA2]),
    ).toBe(1);
  });

  it('only system creates or deletes an account', async () => {
    expect(
      await code(platform(), `INSERT INTO users (public_id, first_name, last_name, display_name, email, phone, role_id,
                                                terms_accepted_at, privacy_accepted_at, updated_at)
                              SELECT 'usr_idp_x', 'a', 'b', 'c', 'x.${tag}@db-identity.e2e.test', '1', id, now(), now(), now()
                                FROM roles WHERE code = 'admin'`),
    ).toBe('42501');
    expect(await rows(platform(), 'DELETE FROM users WHERE id = $1', [ids.stranger])).toBe(0);
  });
});

describe('the authorization model', () => {
  it('a hospital creates a custom role for itself only, and never edits a system role', async () => {
    expect(
      // A custom role derives from a staff/clinical role (global hospital policy, ADR-053).
      await code(hospitalA(), `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
                               SELECT $1, 'Custom', false, r.id, $2, now() FROM roles r WHERE r.code = 'reception'`,
        [`idp_a_${tag}`, ids.hospitalA]),
    ).toBe('ok');
    expect(
      await code(hospitalA(), `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
                               SELECT $1, 'Custom', false, r.id, $2, now() FROM roles r WHERE r.code = 'reception'`,
        [`idp_b_${tag}`, ids.hospitalB]),
    ).toBe('42501');
    expect(await rows(hospitalA(), `UPDATE roles SET label = 'Hijacked' WHERE code = 'doctor'`)).toBe(0);
    expect(
      await code(hospitalA(), `INSERT INTO role_permissions (role_id, permission_id)
                               SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'doctor' LIMIT 1`),
    ).toBe('42501');
  });

  it('per-account overrides and invitations belong to platform administration', async () => {
    expect(
      await code(hospitalA(), `INSERT INTO user_permissions (user_id, permission_id) SELECT $1, id FROM permissions LIMIT 1`, [
        ids.docUserA,
      ]),
    ).toBe('42501');
    expect(await rows(hospitalA(), 'SELECT 1 FROM admin_invitations WHERE id = $1', [ids.invitation])).toBe(0);
    expect(await rows(platform(), 'SELECT 1 FROM admin_invitations WHERE id = $1', [ids.invitation])).toBe(1);
  });
});

describe('patient account link codes (redeemed through definer functions, ADR-048)', () => {
  // Migration 20261205126000_patient_link_code_claim removed the interim
  // allowance: a hospital scope can no longer read link codes, nor see the
  // account behind a live one — reception redeems only through
  // app_rls.lock_patient_link_code / consume_patient_link_code.
  const liveHash = () => 'a'.repeat(56) + tag;

  it('a hospital cannot read, enumerate or edit link codes, nor see the account behind one', async () => {
    expect(await rows(hospitalB(), 'SELECT 1 FROM patient_account_link_codes WHERE id = $1', [ids.liveCode])).toBe(0);
    // Only the acting user's own codes (doctor B holds one) — never anyone else's.
    expect(await rows(hospitalB(), 'SELECT 1 FROM patient_account_link_codes WHERE user_id <> $1', [ids.docUserB])).toBe(0);
    expect(await rows(hospitalB(), 'SELECT 1 FROM users WHERE id = $1', [ids.codeHolder])).toBe(0);
    expect(await rows(hospitalB(), 'SELECT 1 FROM users WHERE id = $1', [ids.stranger])).toBe(0);
    expect(await rows(hospitalA(), 'UPDATE patient_account_link_codes SET used_at = now() WHERE id = $1', [ids.liveCode])).toBe(0);
    expect(await rows(hospitalA(), 'DELETE FROM patient_account_link_codes WHERE id = $1', [ids.liveCode])).toBe(0);
  });

  it('reception locks a code by its hash and consumes it once; nothing else may call the functions', async () => {
    const locked = await as(hospitalA(), (client) =>
      client.query<{ code_id: string; user_id: string; role_code: string | null }>(
        'SELECT code_id, user_id, role_code FROM app_rls.lock_patient_link_code($1)',
        [liveHash()],
      ),
    );
    expect(locked.rows).toEqual([expect.objectContaining({ code_id: ids.liveCode, user_id: ids.codeHolder })]);
    expect(
      (await as(hospitalA(), (client) => client.query('SELECT 1 FROM app_rls.lock_patient_link_code($1)', ['f'.repeat(64)])))
        .rowCount,
    ).toBe(0);
    // Patient, platform, no-context and user-less hospital scopes are refused.
    for (const context of [
      { scope: 'patient', patientId: ids.hospitalA, userId: ids.codeHolder },
      { scope: 'platform', userId: ids.docUserA },
      {},
      { scope: 'hospital', hospitalId: ids.hospitalA },
    ]) {
      expect(await code(context, 'SELECT * FROM app_rls.lock_patient_link_code($1)', [liveHash()])).toBe('42501');
      expect(await code(context, 'SELECT app_rls.consume_patient_link_code($1, now())', [ids.liveCode])).toBe('42501');
    }
    // Twice in one transaction: the first consumes, the second finds it used.
    const [first, second] = await as(hospitalA(), async (client) => {
      const consume = () =>
        client.query<{ ok: boolean }>('SELECT app_rls.consume_patient_link_code($1, now()) AS ok', [ids.liveCode]);
      return [(await consume()).rows[0]?.ok, (await consume()).rows[0]?.ok];
    });
    expect(first).toBe(true);
    expect(second).toBe(false);
  });
});
