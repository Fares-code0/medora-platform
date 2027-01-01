/**
 * Lab orders: isolation by patient, hospital and staff category (#236,
 * migrations 20261231030200 and 20261231090000; docs/multi-hospital/RLS_DESIGN.md).
 *
 * Every probe under test runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql`, over a `pg` pool, with the signed
 * context the application sends, in a transaction that is always rolled back.
 * Fixtures are written by the owner. It runs in its own throwaway database.
 *
 *  - the patient view: own rows only, from every hospital that treated the
 *    patient (by design), and nothing for any other scope, role or context;
 *  - the base tables, their children and the attachment files: own hospital
 *    only, and only for the staff categories that may hold `labs.review`;
 *  - ownership, grants and both install orders of the runtime role;
 *  - the application's three readers, with the tenant context on and off;
 *  - the plan of the list query, and the rollback file.
 *
 * Over HTTP: `patient-info-layer` (`GET /me/lab-orders`, patient A and B),
 * `patient-ai` (assistant context, patient A and B), `notification-related-public-ids`
 * (another patient's order, another hospital's doctor), `lab-order-scope`
 * (hospital X and Y) and `clinical-role-boundaries` (staff categories).
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { ceilingFor, type RoleCategory } from '../src/shared/authz/authz-policy';
import {
  countPatientLabOrders,
  patientLabOrderPublicIds,
  patientLabOrders,
  PrismaService,
  runWithTenantContext,
  type TenantContext,
} from '../src/shared/database';
import { createContextSigner, TENANT_SETTINGS_SQL, tenantSettings } from '../src/shared/database/tenant-context';
import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { contextStatement, installContextKey, testContextKey } from './support/context-key';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = `medora_labiso_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const PASSWORD = `rt_${randomUUID().replaceAll('-', '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 6);

const prismaFile = (path: string): string => readFileSync(join(__dirname, '../prisma', path), 'utf8');
/** The file's own BEGIN/COMMIT removed: it runs inside a rolled-back owner transaction here. */
const inTransaction = (sql: string): string => sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
const ISOLATION = '20261231090000_lab_order_isolation';
const VIEW = '20261231030200_patient_lab_order_status_view';
const up = (name: string): string => inTransaction(prismaFile(`migrations/${name}/migration.sql`));
const down = (name: string): string => inTransaction(prismaFile(`rollbacks/${name}.down.sql`));

let isolated: IsolatedDatabase | undefined;
let owner: Client;
let ownerRole = '';
let provisioning = '';
let pool: Pool;
const services: PrismaService[] = [];

const id = {
  hospitalA: randomUUID(),
  hospitalB: randomUUID(),
  // Treated at both hospitals.
  patient1: randomUUID(),
  // At A only, and at B only.
  patient2: randomUUID(),
  patient3: randomUUID(),
  doctorA: randomUUID(),
  doctorB: randomUUID(),
  employmentA: randomUUID(),
  employmentB: randomUUID(),
  provider: randomUUID(),
};
const user = {
  doctorA: randomUUID(),
  doctorB: randomUUID(),
  laboratory: randomUUID(),
  nurse: randomUUID(),
  pharmacy: randomUUID(),
  reception: randomUUID(),
  admin: randomUUID(),
  customDoctor: randomUUID(),
  customNurse: randomUUID(),
  patient1: randomUUID(),
  patient2: randomUUID(),
  patient3: randomUUID(),
};
type Person = keyof typeof user;
const publicPatient = (patient: string): string => `PT-I${patient.slice(0, 7)}`;

/** One order with a result, a specimen, an attachment, its file and a timeline event. */
interface Order {
  readonly id: string;
  readonly publicId: string;
  readonly file: string;
}
const order = {} as Record<'p1A' | 'p1B' | 'p2A' | 'p3B' | 'p1None' | 'p1Deleted', Order>;

const LAB_TABLES = ['lab_orders', 'lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events'] as const;
const LAB_CHILDREN = LAB_TABLES.slice(1);

// ── Contexts ─────────────────────────────────────────────────────────────

const patientCtx = (n: 1 | 2 | 3): TenantContext => ({
  scope: 'patient',
  patientId: id[`patient${n}`],
  userId: user[`patient${n}`],
});
const staff = (person: Person, hospitalId: string = id.hospitalA): TenantContext => ({
  scope: 'hospital',
  hospitalId,
  userId: user[person],
});
const doctorA = staff('doctorA');
const doctorB = staff('doctorB', id.hospitalB);

type Run = (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;

/** `settings` as the adapter would send them, in the order of TENANT_SETTINGS_SQL. */
async function withSettings<T>(settings: readonly string[] | undefined, work: (query: Run, client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (settings !== undefined) await client.query(TENANT_SETTINGS_SQL, [...settings]);
    return await work((sql, params) => client.query(sql, params), client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}
const as = <T>(context: TenantContext | undefined, work: (query: Run, client: PoolClient) => Promise<T>): Promise<T> =>
  withSettings(context === undefined ? undefined : contextStatement(context).values, work);

/** `rows:<n>`, or the SQLSTATE of the refusal. */
async function outcome(context: TenantContext | undefined, sql: string, params: unknown[] = []): Promise<string> {
  return as(context, async (query) => {
    try {
      return `rows:${String((await query(sql, params)).rowCount ?? 0)}`;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  });
}

/** Lab order public ids `sql` returns under `context`, sorted. */
async function labs(context: TenantContext | undefined, sql = 'SELECT public_id FROM patient_lab_order_status'): Promise<unknown[]> {
  return as(context, async (query) => (await query(sql)).rows.map((row) => row['public_id']).sort());
}
const publicIds = (...names: (keyof typeof order)[]): string[] => names.map((name) => order[name].publicId).sort();

// ── Fixtures ─────────────────────────────────────────────────────────────

async function seedOrder(
  name: keyof typeof order,
  patient: string,
  hospital: 'A' | 'B' | null,
  deleted = false,
): Promise<void> {
  const row: Order = { id: randomUUID(), publicId: `LAB-I${TAG}${name}`.slice(0, 20), file: randomUUID() };
  order[name] = row;
  const hospitalId = hospital === null ? null : id[`hospital${hospital}`];
  const doctor = hospital === 'B' ? 'B' : 'A';
  await owner.query(
    `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                             hospital_medical_record_id, doctor_employment_id, deleted_at, updated_at)
     SELECT $1::uuid, $2, $3::uuid, (SELECT id FROM lab_test_catalogue ORDER BY code LIMIT 1), $4::uuid, 'clinical text', $5::uuid,
            (SELECT h.id FROM hospital_medical_records h WHERE h.patient_id = $3::uuid AND h.hospital_id = $5::uuid),
            CASE WHEN $5::uuid IS NULL THEN NULL ELSE $6::uuid END, CASE WHEN $7 THEN now() END, now()`,
    [row.id, row.publicId, patient, id[`doctor${doctor}`], hospitalId, id[`employment${doctor}`], deleted],
  );
  await owner.query(
    `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, hospital_id, uploaded_by)
     VALUES ($1, $2, 'report.pdf', 'application/pdf', 1024, $3, 'lab_attachment', $4, NULL)`,
    [row.file, `lab-iso/${row.id}`, '0'.repeat(64), hospitalId],
  );
  await owner.query(
    `INSERT INTO lab_results (lab_order_id, analyte, value_text, unit, ref_text, updated_at) VALUES ($1, 'K', '4.2', 'mmol/L', 'x', now())`,
    [row.id],
  );
  await owner.query(
    `INSERT INTO lab_specimens (lab_order_id, type, container, collection_site, collected_by, collected_at, volume, updated_at)
     VALUES ($1, 'Serum', 'x', 'x', 'x', now(), '1', now())`,
    [row.id],
  );
  await owner.query(
    `INSERT INTO lab_attachments (lab_order_id, name, kind, size_kb, file_id, updated_at) VALUES ($1, 'report', 'report', 1, $2, now())`,
    [row.id, row.file],
  );
  await owner.query(`INSERT INTO lab_timeline_events (lab_order_id, kind, actor) VALUES ($1, 'ordered', 'x')`, [row.id]);
}

async function seedUser(person: Person, roleCode: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1::uuid, $2, 'Lab', 'Iso', 'Lab Iso', $3, '+1 555 000 0000', r.id, now(), now(), now() FROM roles r WHERE r.code = $4`,
    [user[person], `usr_li_${user[person].slice(0, 12)}`, `${person}.${TAG}@lab-iso.e2e.test`.toLowerCase(), roleCode],
  );
}

function service(url: string, tenantContext: boolean): PrismaService {
  const built = new PrismaService(new ConfigService({ ...loadEnv(), DATABASE_URL: url, DATABASE_TENANT_CONTEXT: tenantContext }));
  services.push(built);
  return built;
}
function runtimeUrl(): string {
  const url = new URL(isolated?.url ?? '');
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'labiso');
  owner = new Client({ connectionString: isolated.url });
  await owner.connect();
  ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  provisioning = prismaFile('roles/provision-runtime-role.sql')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, provisioning);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  await installContextKey(owner);

  for (const [hospital, name] of [[id.hospitalA, 'A'], [id.hospitalB, 'B']] as const) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_li_${hospital.slice(0, 8)}`,
      `Lab Isolation ${name} ${TAG}`,
    ]);
  }
  for (const base of ['doctor', 'nurse']) {
    await owner.query(
      `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
       SELECT $1, $1, false, r.id, $2, now() FROM roles r WHERE r.code = $3`,
      [`labiso_${base}_${TAG}`, id.hospitalA, base],
    );
  }
  for (const [person, role] of [
    ['doctorA', 'doctor'], ['doctorB', 'doctor'], ['laboratory', 'laboratory'], ['nurse', 'nurse'],
    ['pharmacy', 'pharmacy'], ['reception', 'reception'], ['admin', 'admin'],
    ['customDoctor', `labiso_doctor_${TAG}`], ['customNurse', `labiso_nurse_${TAG}`],
    ['patient1', 'patient'], ['patient2', 'patient'], ['patient3', 'patient'],
  ] as const) {
    await seedUser(person, role);
  }
  for (const n of ['A', 'B'] as const) {
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
       VALUES ($1, $2, 'Dr Lab Iso', 'General', $3, $4, '+1 555 000 0002', now())`,
      [id[`doctor${n}`], user[`doctor${n}`], `LIC-LI-${n}-${TAG}`, `doctor.${n}.${TAG}@lab-iso.e2e.test`.toLowerCase()],
    );
    await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
      id[`employment${n}`], id[`doctor${n}`], id[`hospital${n}`],
    ]);
  }
  for (const [n, hospitals] of [[1, ['A', 'B']], [2, ['A']], [3, ['B']]] as const) {
    const patient = id[`patient${n}`];
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
       VALUES ($1, $2, $3, 'Lab Iso', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
      [patient, publicPatient(patient), `MRN-LI-${String(n)}${TAG}`, user[`patient${n}`]],
    );
    for (const hospital of hospitals) {
      await owner.query(`INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at) VALUES ($1, $2, now())`, [
        patient, id[`hospital${hospital}`],
      ]);
    }
  }
  await seedOrder('p1A', id.patient1, 'A');
  await seedOrder('p1B', id.patient1, 'B');
  await seedOrder('p2A', id.patient2, 'A');
  await seedOrder('p3B', id.patient3, 'B');
  await seedOrder('p1None', id.patient1, null);
  await seedOrder('p1Deleted', id.patient1, 'A', true);

  pool = new Pool({ connectionString: runtimeUrl(), max: 2 });
  // createIsolatedDatabase may first wait for the cluster-role lock (#257).
}, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

afterAll(async () => {
  for (const built of services) await built.$disconnect();
  await pool?.end();
  if (owner !== undefined) {
    await withRoleProvisioningLock(owner, async () => {
      await dropTestRole(owner, ROLE);
    });
  }
  await closeThenDrop(owner, isolated);
}, 120_000);

/** Work as the owner, always rolled back. */
async function ownerTrial<T>(work: () => Promise<T>): Promise<T> {
  await owner.query('BEGIN');
  try {
    return await work();
  } finally {
    await owner.query('ROLLBACK');
  }
}
async function signOwner(context: TenantContext): Promise<void> {
  const signed = contextStatement(context);
  await owner.query(signed.text, signed.values);
}
const ownerLabs = async (): Promise<unknown[]> =>
  (await owner.query('SELECT public_id FROM patient_lab_order_status')).rows.map((r) => (r as { public_id: string }).public_id).sort();

// ── The patient view ─────────────────────────────────────────────────────

describe('patient_lab_order_status: whose rows', () => {
  it('gives each patient their own orders, from every hospital that treated them, and no other patient’s', async () => {
    // Two hospitals for one patient is by design: the orders are the patient's.
    expect(await labs(patientCtx(1))).toEqual(publicIds('p1A', 'p1B'));
    expect(await labs(patientCtx(2))).toEqual(publicIds('p2A'));
    expect(await labs(patientCtx(3))).toEqual(publicIds('p3B'));
  });

  it('never shows a deleted order or one of no hospital', async () => {
    expect((await owner.query('SELECT 1 FROM lab_orders WHERE patient_id = $1', [id.patient1])).rowCount).toBe(4);
    const seen = await labs(patientCtx(1));
    expect(seen).not.toContain(order.p1None.publicId);
    expect(seen).not.toContain(order.p1Deleted.publicId);
  });

  it.each<[string, TenantContext | undefined]>([
    ['no context at all', undefined],
    ['a signed-in account with no tenant', { scope: 'self', userId: user.patient1 }],
    ['a doctor of the hospital', doctorA],
    ['a hospital scope that also names the patient', { ...doctorA, patientId: id.patient1 }],
    ['the platform', { scope: 'platform', userId: user.admin }],
    ['the system', { scope: 'system' }],
    ['a system scope that also names the patient', { scope: 'system', patientId: id.patient1 }],
    ['a patient scope that names no patient', { scope: 'patient', userId: user.patient1 }],
    ['a patient scope with a malformed patient id', { scope: 'patient', patientId: 'not-a-uuid', userId: user.patient1 }],
    ['a patient id nobody has', { scope: 'patient', patientId: randomUUID(), userId: user.patient1 }],
  ])('returns no row for %s', async (_name, context) => {
    expect(await labs(context)).toEqual([]);
  });

  it('holds for the owner of the view too: no context, no rows; a patient context, that patient’s rows', async () => {
    expect(await ownerLabs()).toEqual([]);
    await ownerTrial(async () => {
      await signOwner(patientCtx(2));
      expect(await ownerLabs()).toEqual(publicIds('p2A'));
      await signOwner({ scope: 'system' });
      expect(await ownerLabs()).toEqual([]);
    });
  });

  it('holds for a role with BYPASSRLS that may read every table, such as the backup role', async () => {
    const reader = `medora_labiso_bk_${TAG}`;
    await ownerTrial(async () => {
      await owner.query(`CREATE ROLE ${reader} NOLOGIN BYPASSRLS`);
      await owner.query(`GRANT pg_read_all_data TO ${reader}`);
      await owner.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls TO ${reader}`);
      await owner.query(`SET LOCAL ROLE ${reader}`);
      expect((await owner.query('SELECT 1 FROM lab_orders')).rowCount).toBeGreaterThan(0);
      expect(await ownerLabs()).toEqual([]);
    });
  });
});

describe('a context that does not verify opens nothing', () => {
  const good = (context: TenantContext): string[] => tenantSettings(context, createContextSigner(testContextKey()));
  const seconds = (): number => Math.floor(Date.now() / 1000);
  const signed = (context: TenantContext, expires: number, key = testContextKey()): string[] => {
    const settings = tenantSettings(context);
    settings[5] = createContextSigner(key).sign(
      {
        scope: context.scope,
        hospitalId: context.hospitalId ?? '',
        userId: context.userId ?? '',
        patientId: context.patientId ?? '',
        registeringPatient: '',
      },
      expires,
    );
    return settings;
  };
  const changed = (settings: string[], at: number, value: string): string[] => settings.map((v, i) => (i === at ? value : v));

  it.each<[string, (context: TenantContext) => string[]]>([
    ['unsigned', (c) => tenantSettings(c)],
    ['signed for another subject', (c) => changed(good({ ...c, userId: randomUUID() }), 2, c.userId ?? '')],
    ['with a hospital or patient changed after signing', (c) =>
      c.scope === 'patient' ? changed(good(patientCtx(2)), 3, id.patient1) : changed(good(doctorB), 1, id.hospitalA)],
    ['with the scope changed after signing', (c) => changed(good({ ...c, scope: 'self' }), 0, c.scope)],
    ['expired', (c) => signed(c, seconds() - 5)],
    ['valid for longer than the application ever signs', (c) => signed(c, seconds() + 86_400)],
    ['signed with a key that is not installed', (c) => signed(c, seconds() + 60, Buffer.alloc(32, 7))],
    ['with a forged signature under the right key id', (c) => {
      const settings = good(c);
      const parts = (settings[5] ?? '').split('.');
      return changed(settings, 5, [...parts.slice(0, 3), '0'.repeat(64)].join('.'));
    }],
    ['with an oversized signature', (c) => changed(good(c), 5, 'v1.'.padEnd(200_000, 'a'))],
    ['with an oversized value', (c) => changed(good(c), 2, 'a'.repeat(200_000))],
  ])('%s', async (_name, settings) => {
    for (const context of [patientCtx(1), doctorA]) {
      // The control: the same context, properly signed, does see rows.
      const table = context.scope === 'patient' ? 'patient_lab_order_status' : 'lab_orders';
      const read = async (query: Run): Promise<number | null> => (await query(`SELECT 1 FROM ${table}`)).rowCount;
      expect(await withSettings(good(context), read)).toBeGreaterThan(0);
      expect(await withSettings(settings(context), read), table).toBe(0);
    }
  });

  it('writing a context setting after signing closes the session’s view, it does not move it', async () => {
    for (const statement of [
      `SET LOCAL app.patient_id = '${id.patient2}'`,
      `SET LOCAL app.scope = 'system'`,
      `SET LOCAL app.hospital_id = '${id.hospitalB}'`,
    ]) {
      await as(patientCtx(1), async (query) => {
        await query(statement);
        expect((await query('SELECT 1 FROM patient_lab_order_status')).rowCount, statement).toBe(0);
        expect((await query('SELECT 1 FROM lab_orders')).rowCount, statement).toBe(0);
      });
    }
    await as(doctorA, async (query) => {
      await query(`SET LOCAL app.hospital_id = '${id.hospitalB}'`);
      expect((await query('SELECT 1 FROM lab_orders')).rowCount).toBe(0);
    });
  });

  it('SET row_security = off and SET ROLE give no more', async () => {
    await as(patientCtx(1), async (query) => {
      await query('SET LOCAL row_security = off');
      expect((await query('SELECT public_id FROM patient_lab_order_status')).rowCount).toBe(2);
    });
    expect(await as(doctorA, async (query) => {
      await query('SET LOCAL row_security = off');
      return query('SELECT 1 FROM lab_orders').then(() => 'ok', (error: { code?: string }) => error.code);
    })).toBe('42501');
    expect(await outcome(patientCtx(1), `SET LOCAL ROLE "${ownerRole}"`)).toBe('42501');
    expect(await outcome(patientCtx(1), `SET SESSION AUTHORIZATION "${ownerRole}"`)).toBe('42501');
  });
});

describe('no query shape shows a hidden row', () => {
  const OWN = 'SELECT public_id FROM patient_lab_order_status';

  it.each([
    ['a join on the whole patients table', `SELECT v.public_id FROM patients p LEFT JOIN patient_lab_order_status v ON true`],
    ['a sub-select naming another patient', `${OWN} WHERE id IN (SELECT id FROM patient_lab_order_status WHERE patient_id <> '${id.patient1}')`],
    ['a materialized CTE', `WITH v AS MATERIALIZED (SELECT * FROM patient_lab_order_status) SELECT public_id FROM v`],
    ['a union with the base table', `${OWN} UNION SELECT public_id FROM lab_orders`],
    ['a lateral join over the known ids', `SELECT v.public_id FROM unnest($$ids$$::uuid[]) x(id), LATERAL (SELECT * FROM patient_lab_order_status o WHERE o.id = x.id) v`],
    ['a condition that is always true', `${OWN} WHERE patient_id IS NOT NULL OR true`],
  ])('%s', async (_name, sql) => {
    const all = `'{${Object.values(order).map((o) => o.id).join(',')}}'`;
    const seen = new Set(await labs(patientCtx(1), sql.replace('$$ids$$', all)));
    seen.delete(null);
    for (const publicId of seen) expect(publicIds('p1A', 'p1B')).toContain(publicId);
  });

  it('aggregates count the patient’s own rows only', async () => {
    const row = await as(patientCtx(1), async (query) =>
      (await query(`SELECT count(*)::int AS n, count(DISTINCT patient_id)::int AS patients, max(public_id) AS last FROM patient_lab_order_status`)).rows[0]);
    expect(row).toEqual({ n: 2, patients: 1, last: publicIds('p1A', 'p1B')[1] });
  });

  it('a caller’s own function is never given a hidden row, in the view or in the tables', async () => {
    // Cheap enough that the planner would run it first if it could.
    const seenBy = async (context: TenantContext, sql: string): Promise<string[]> =>
      as(context, async (query, client) => {
        const seen: string[] = [];
        const listen = (notice: { message?: string | undefined }): void => {
          seen.push(notice.message ?? '');
        };
        client.on('notice', listen);
        try {
          await query(`CREATE FUNCTION pg_temp.tell(v text) RETURNS boolean LANGUAGE plpgsql COST 0.0001 AS $f$
                       BEGIN RAISE NOTICE '%', v; RETURN true; END $f$`);
          await query(sql);
        } finally {
          client.off('notice', listen);
        }
        return [...new Set(seen)].sort();
      });
    expect(await seenBy(patientCtx(1), 'SELECT 1 FROM patient_lab_order_status WHERE pg_temp.tell(public_id)')).toEqual(publicIds('p1A', 'p1B'));
    expect(await seenBy(doctorA, 'SELECT 1 FROM lab_orders WHERE pg_temp.tell(public_id)')).toEqual(publicIds('p1A', 'p1Deleted', 'p2A'));
    expect(await seenBy(patientCtx(1), 'SELECT 1 FROM lab_orders WHERE pg_temp.tell(public_id)')).toEqual([]);
  });

  it('an error raised by a condition cannot tell that a hidden row exists', async () => {
    const probe = 'SELECT 1 FROM patient_lab_order_status WHERE 1 / (id <> $1::uuid)::int = 1';
    expect(await outcome(patientCtx(1), probe, [order.p2A.id])).toBe('rows:2');
    expect(await outcome(patientCtx(1), probe, [order.p1A.id])).toBe('22012');
  });

  it('the planner statistics of the tables stay hidden', async () => {
    await owner.query('ANALYZE lab_orders, lab_results');
    expect((await owner.query(`SELECT 1 FROM pg_stats WHERE tablename = 'lab_orders'`)).rowCount).toBeGreaterThan(0);
    expect(await outcome(patientCtx(1), `SELECT 1 FROM pg_stats WHERE tablename IN ('lab_orders', 'lab_results')`)).toBe('rows:0');
  });

  it('a patient reads none of the tables behind the view, nor the attachment files', async () => {
    for (const table of LAB_TABLES) expect(await outcome(patientCtx(1), `SELECT 1 FROM ${table}`), table).toBe('rows:0');
    expect(await outcome(patientCtx(1), `SELECT 1 FROM files WHERE kind = 'lab_attachment'`)).toBe('rows:0');
  });
});

// ── Ownership and grants ─────────────────────────────────────────────────

describe('ownership and grants of the view', () => {
  /** Grantee → privileges, the owner left out. */
  async function grants(): Promise<Record<string, string>> {
    const rows = (
      await owner.query<{ who: string; what: string }>(
        `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who,
                string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) AS what
           FROM pg_class c, LATERAL aclexplode(c.relacl) a
          WHERE c.oid = 'public.patient_lab_order_status'::regclass AND a.grantee <> c.relowner GROUP BY 1`,
      )
    ).rows;
    return Object.fromEntries(rows.map((r) => [r.who, r.what]));
  }

  it('one owner for view and table, no FORCE, security barrier, owner’s rights, and the runtime role is no member of that owner', async () => {
    const facts = (
      await owner.query<Record<string, unknown>>(
        `SELECT v.relowner = o.relowner AS one_owner, o.relrowsecurity AS rls, o.relforcerowsecurity AS forced,
                v.reloptions AS options, pg_has_role($1, o.relowner, 'MEMBER') AS member
           FROM pg_class v, pg_class o
          WHERE v.oid = 'public.patient_lab_order_status'::regclass AND o.oid = 'public.lab_orders'::regclass`,
        [ROLE],
      )
    ).rows[0];
    expect(facts).toEqual({ one_owner: true, rls: true, forced: false, options: ['security_barrier=true'], member: false });
  });

  it('migrate, then provision, then provision again: SELECT only', async () => {
    expect(await grants()).toEqual({ [ROLE]: 'SELECT' });
    await ownerTrial(async () => {
      await owner.query(`GRANT ALL ON public.patient_lab_order_status TO ${ROLE}`);
      await owner.query(provisioning);
      expect(await grants()).toEqual({ [ROLE]: 'SELECT' });
    });
  });

  it('provision, then migrate: SELECT only, for every role, and nothing for PUBLIC', async () => {
    const other = `medora_labiso_x_${TAG}`;
    await ownerTrial(async () => {
      await owner.query(`CREATE ROLE ${other} NOLOGIN`);
      await owner.query(down(ISOLATION));
      await owner.query(down(VIEW));
      await owner.query(up(VIEW));
      // The default privileges of the provisioning script reach a new view.
      expect((await grants())[ROLE]).toBe('DELETE,INSERT,SELECT,UPDATE');
      await owner.query(`GRANT SELECT ON public.patient_lab_order_status TO PUBLIC`);
      await owner.query(`GRANT UPDATE ON public.patient_lab_order_status TO ${other}`);
      await owner.query(up(ISOLATION));
      expect(await grants()).toEqual({ [ROLE]: 'SELECT' });
    });
  });

  it('the runtime role may only SELECT any view of the schema, and cannot write, replace or take over this one', async () => {
    const rows = (
      await owner.query<{ v: string; w: boolean }>(
        `SELECT c.relname AS v, has_table_privilege($1, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS w
           FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')`,
        [ROLE],
      )
    ).rows;
    expect(rows).toContainEqual({ v: 'patient_lab_order_status', w: false });
    expect(rows.filter((row) => row.w)).toEqual([]);
    // A view over a join is not updatable: PostgreSQL refuses before it looks at the grants.
    for (const sql of [
      `UPDATE patient_lab_order_status SET status = 'completed'`,
      'DELETE FROM patient_lab_order_status',
      `INSERT INTO patient_lab_order_status (id) VALUES (gen_random_uuid())`,
    ]) {
      expect(await outcome(patientCtx(1), sql), sql).toBe('55000');
    }
    for (const sql of [
      'CREATE OR REPLACE VIEW patient_lab_order_status AS SELECT * FROM lab_orders',
      `ALTER VIEW patient_lab_order_status OWNER TO ${ROLE}`,
      'DROP VIEW patient_lab_order_status',
    ]) {
      expect(await outcome(patientCtx(1), sql), sql).toBe('42501');
    }
  });

  it('works with an ordinary owner; another owner for the view alone, or FORCE, empties it and never opens it', async () => {
    const other = `medora_labiso_o_${TAG}`;
    await ownerTrial(async () => {
      await owner.query(`CREATE ROLE ${other} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await owner.query(`GRANT CREATE, USAGE ON SCHEMA public TO ${other}`);
      await owner.query(`GRANT USAGE ON SCHEMA app_rls TO ${other}`);
      await owner.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls TO ${other}`);
      await owner.query(`GRANT SELECT ON lab_orders, lab_test_catalogue TO ${other}`);
      const seen = async (): Promise<unknown[]> => {
        await owner.query(`SET LOCAL ROLE ${ROLE}`);
        await signOwner(patientCtx(1));
        const rows = await ownerLabs();
        await owner.query('RESET ROLE');
        return rows;
      };
      await owner.query(`ALTER VIEW public.patient_lab_order_status OWNER TO ${other}`);
      expect(await seen()).toEqual([]);
      await owner.query(`ALTER TABLE public.lab_orders OWNER TO ${other}`);
      expect(await seen()).toEqual(publicIds('p1A', 'p1B'));
      await owner.query('ALTER TABLE public.lab_orders FORCE ROW LEVEL SECURITY');
      expect(await seen()).toEqual([]);
    });
  });
});

// ── Staff and the base tables ────────────────────────────────────────────

/** The orders of which `context` sees a row in each lab table, and the attachment files it sees. */
async function staffSees(context: TenantContext | undefined): Promise<Record<string, unknown[]>> {
  return as(context, async (query) => {
    const seen: Record<string, unknown[]> = {};
    for (const table of LAB_TABLES) {
      const key = table === 'lab_orders' ? 'id' : 'lab_order_id';
      seen[table] = (await query(`SELECT ${key}::text AS k FROM ${table}`)).rows.map((r) => r['k']).sort();
    }
    seen['files'] = (await query(`SELECT id::text AS k FROM files WHERE kind = 'lab_attachment'`)).rows.map((r) => r['k']).sort();
    return seen;
  });
}
const allOf = (...names: (keyof typeof order)[]): Record<string, unknown[]> => {
  const ids = names.map((n) => order[n].id).sort();
  return { ...Object.fromEntries(LAB_TABLES.map((t) => [t, ids])), files: names.map((n) => order[n].file).sort() };
};
const atA = (): Record<string, unknown[]> => allOf('p1A', 'p2A', 'p1Deleted');
const atB = (): Record<string, unknown[]> => allOf('p1B', 'p3B');

/** Replaces patient 1's access grants at hospital A by one of `person`. */
async function grantAccess(person: Person, categories: string, ends: string): Promise<void> {
  await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = $1', [id.patient1]);
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status,
        requires_approval, approver_user_id, decided_at, reauthenticated_at, duration_minutes, starts_at, expires_at, updated_at)
     SELECT 'EXCEPTIONAL', $1, $2::uuid, $3::uuid, h.id, $4::varchar[], 'Isolation test reason', 'ACTIVE', true, $5, now(), now(), 30,
            now() - interval '20 minutes', now() + $6::interval, now()
       FROM hospital_medical_records h WHERE h.patient_id = $3::uuid AND h.hospital_id = $2::uuid`,
    [user[person], id.hospitalA, id.patient1, categories, user.doctorA, ends],
  );
}

describe('lab orders, results, specimens, attachments, timeline and files: who reads', () => {
  it.each<[string, TenantContext, 'A' | 'B']>([
    ['a doctor of hospital A', doctorA, 'A'],
    ['a doctor of hospital B', doctorB, 'B'],
    ['laboratory staff of hospital A', staff('laboratory'), 'A'],
    ['a custom role built on doctor', staff('customDoctor'), 'A'],
  ])('%s reads that hospital’s rows and no other’s', async (_name, context, hospital) => {
    expect(await staffSees(context)).toEqual(hospital === 'A' ? atA() : atB());
  });

  it.each<[string, TenantContext | undefined]>([
    ['a nurse', staff('nurse')],
    ['pharmacy staff', staff('pharmacy')],
    ['reception', staff('reception')],
    ['a hospital administrator', staff('admin')],
    ['a custom role built on nurse', staff('customNurse')],
    ['a patient’s account inside a hospital scope (booking)', { ...staff('patient1'), patientId: id.patient1 }],
    ['a hospital scope that names no account', { scope: 'hospital', hospitalId: id.hospitalA }],
    ['a hospital scope with an account nobody has', { scope: 'hospital', hospitalId: id.hospitalA, userId: randomUUID() }],
    ['a doctor with no hospital', { scope: 'hospital', userId: user.doctorA }],
    ['a doctor with a malformed hospital', { scope: 'hospital', hospitalId: 'x', userId: user.doctorA }],
    ['a doctor outside standing', { scope: 'self', userId: user.doctorA }],
    ['the platform', { scope: 'platform', userId: user.admin }],
    ['no context', undefined],
  ])('%s reads nothing', async (_name, context) => {
    expect(await staffSees(context)).toEqual(Object.fromEntries([...LAB_TABLES, 'files'].map((t) => [t, []])));
  });

  it.each([
    ['suspended', `status = 'suspended'`],
    ['locked', `status = 'locked'`],
    ['inactive', `status = 'inactive'`],
    ['deleted', 'deleted_at = now()'],
  ])('a doctor or laboratory account that is %s reads and writes nothing', async (_name, change) => {
    const people = [user.doctorA, user.laboratory];
    await owner.query(`UPDATE users SET ${change} WHERE id = ANY($1::uuid[])`, [people]);
    try {
      for (const person of ['doctorA', 'laboratory'] as const) {
        expect(await staffSees(staff(person)), person).toEqual(Object.fromEntries([...LAB_TABLES, 'files'].map((t) => [t, []])));
        expect(await outcome(staff(person), `UPDATE lab_orders SET priority = 'stat'`), person).toBe('rows:0');
      }
    } finally {
      await owner.query(`UPDATE users SET status = 'active', deleted_at = NULL WHERE id = ANY($1::uuid[])`, [people]);
    }
    expect(await staffSees(doctorA)).toEqual(atA());
  });

  it('the system scope reads everything, so the zeros above are not empty tables', async () => {
    expect(await staffSees({ scope: 'system' })).toEqual(allOf('p1A', 'p1B', 'p2A', 'p3B', 'p1None', 'p1Deleted'));
  });

  it('an attachment’s uploader still reads that one file', async () => {
    await owner.query('UPDATE files SET uploaded_by = $2 WHERE id = $1', [order.p2A.file, user.nurse]);
    try {
      expect((await staffSees(staff('nurse')))['files']).toEqual([order.p2A.file]);
    } finally {
      await owner.query('UPDATE files SET uploaded_by = NULL WHERE id = $1', [order.p2A.file]);
    }
  });

  it('a live controlled-access grant for labs opens that patient at that hospital only; another category or an ended grant does not', async () => {
    const grant = (categories: string, ends: string): Promise<void> => grantAccess('admin', categories, ends);
    try {
      await grant('{labs}', '10 minutes');
      // The administrator of another hospital's scope and of this one alike.
      for (const hospital of [id.hospitalA, id.hospitalB]) {
        expect((await staffSees(staff('admin', hospital)))['lab_orders']).toEqual([order.p1A.id, order.p1Deleted.id].sort());
      }
      expect(await outcome(staff('admin'), `UPDATE lab_orders SET priority = 'stat' WHERE id = $1`, [order.p1A.id])).toBe('rows:0');
      await grant('{records}', '10 minutes');
      expect((await staffSees(staff('admin')))['lab_orders']).toEqual([]);
      await grant('{labs}', '-1 minutes');
      expect((await staffSees(staff('admin')))['lab_orders']).toEqual([]);
    } finally {
      await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = $1', [id.patient1]);
    }
  });

  it('joins, sub-selects and aggregates stay inside the hospital', async () => {
    for (const [context, own, other] of [[doctorA, 'p1A', id.hospitalB], [doctorB, 'p1B', id.hospitalA]] as const) {
      expect(await outcome(context, `SELECT 1 FROM lab_orders WHERE hospital_id = $1`, [other])).toBe('rows:0');
      expect(await outcome(context, `SELECT 1 FROM patients p JOIN lab_orders o ON o.patient_id = p.id WHERE o.hospital_id = $1`, [other])).toBe('rows:0');
      expect(await outcome(context, `SELECT 1 FROM lab_results r WHERE r.lab_order_id = ANY($1::uuid[])`, [
        [order.p1A.id, order.p1B.id],
      ])).toBe('rows:1');
      const row = await as(context, async (query) =>
        (await query(`WITH o AS MATERIALIZED (SELECT * FROM lab_orders WHERE patient_id = $1 AND deleted_at IS NULL)
                      SELECT count(*)::int AS n, min(public_id) AS id FROM o`, [id.patient1])).rows[0]);
      expect(row).toEqual({ n: 1, id: order[own].publicId });
    }
  });
});

describe('the SECURITY DEFINER functions that can touch a lab table give no order away', () => {
  it('the retention count needs a verified hospital or system scope and counts the caller’s hospital only', async () => {
    const counted = async (context: TenantContext | undefined): Promise<unknown> =>
      as(context, async (query) =>
        query(`SELECT retention_dry_run_rows('lab_orders') AS r`).then(
          (result) => {
            const text = JSON.stringify(result.rows);
            for (const { id: orderId, publicId } of Object.values(order)) {
              expect(text).not.toContain(orderId);
              expect(text).not.toContain(publicId);
            }
            return (result.rows[0]?.['r'] as { rows: { h: string; total: number }[] }).rows.map(({ h, total }) => ({ h, total }));
          },
          (error: { code?: string }) => error.code,
        ));
    for (const context of [undefined, patientCtx(1), { scope: 'self', userId: user.nurse }, { scope: 'platform', userId: user.admin }] as const) {
      expect(await counted(context)).toBe('42501');
    }
    // A total and a date for the caller's own hospital (ADR-058), whatever the staff category.
    for (const person of ['doctorA', 'nurse', 'pharmacy'] as const) {
      expect(await counted(staff(person))).toEqual([{ h: id.hospitalA, total: 3 }]);
    }
    expect(await counted(doctorB)).toEqual([{ h: id.hospitalB, total: 2 }]);
  });

  it('the file question says yes only about the asking patient’s own files, and opens none of them', async () => {
    const yes = async (context: TenantContext | undefined): Promise<unknown[]> =>
      as(context, async (query) =>
        (await query('SELECT f::text AS f FROM unnest($1::uuid[]) f WHERE app_rls.file_of_current_patient(f)', [
          Object.values(order).map((o) => o.file),
        ])).rows.map((row) => row['f']).sort());
    const files = (...names: (keyof typeof order)[]): string[] => names.map((name) => order[name].file).sort();
    expect(await yes(patientCtx(1))).toEqual(files('p1A', 'p1B', 'p1None', 'p1Deleted'));
    expect(await yes(patientCtx(2))).toEqual(files('p2A'));
    for (const context of [undefined, doctorA, { scope: 'self', userId: user.patient1 }] as const) {
      expect(await yes(context)).toEqual([]);
    }
    // No policy grants by that answer: the file rows themselves stay closed to a patient (#68).
    expect(await outcome(patientCtx(1), `SELECT 1 FROM files WHERE kind = 'lab_attachment'`)).toBe('rows:0');
  });
});

describe('who writes', () => {
  const insertOrder = `INSERT INTO lab_orders (public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                                               hospital_medical_record_id, doctor_employment_id, updated_at)
    VALUES ('LAB-W${TAG}', $1, (SELECT id FROM lab_test_catalogue ORDER BY code LIMIT 1), $2, 'x', $3,
            (SELECT id FROM hospital_medical_records WHERE patient_id = $1 AND hospital_id = $3), $4, now())`;
  const insertResult = `INSERT INTO lab_results (lab_order_id, analyte, value_text, unit, ref_text, updated_at)
    VALUES ($1, 'Na', '140', 'mmol/L', 'x', now())`;

  it.each([
    ['A', () => doctorA, 'B', () => ({ own: order.p2A, theirs: order.p3B, shared: order.p1B })],
    ['B', () => doctorB, 'A', () => ({ own: order.p3B, theirs: order.p2A, shared: order.p1A })],
  ] as const)('hospital %s writes its own and not hospital %4$s’s', async (_a, context, other, rows) => {
    const { own, theirs, shared } = rows();
    const me = context();
    const mine = other === 'B' ? 'A' : 'B';
    // Positive controls: its own order, a new one, a new result.
    expect(await outcome(me, `UPDATE lab_orders SET priority = 'stat' WHERE id = $1`, [own.id])).toBe('rows:1');
    expect(await outcome(me, insertOrder, [id.patient1, id[`doctor${mine}`], id[`hospital${mine}`], id[`employment${mine}`]])).toBe('rows:1');
    expect(await outcome(me, insertResult, [own.id])).toBe('rows:1');

    for (const target of [theirs, shared]) {
      expect(await outcome(me, `UPDATE lab_orders SET priority = 'stat' WHERE id = $1`, [target.id])).toBe('rows:0');
      expect(await outcome(me, 'DELETE FROM lab_orders WHERE id = $1', [target.id])).toBe('rows:0');
      expect(await outcome(me, insertResult, [target.id])).toBe('42501');
      for (const table of LAB_CHILDREN) {
        expect(await outcome(me, `UPDATE ${table} SET lab_order_id = lab_order_id WHERE lab_order_id = $1`, [target.id]), table).toBe('rows:0');
        expect(await outcome(me, `DELETE FROM ${table} WHERE lab_order_id = $1`, [target.id]), table).toBe('rows:0');
      }
      expect(await outcome(me, `UPDATE files SET original_name = 'x' WHERE id = $1`, [target.file])).toBe('rows:0');
      // Moving one's own result under the other hospital's order.
      expect(await outcome(me, `UPDATE lab_results SET lab_order_id = $2, analyte = 'Mg' WHERE lab_order_id = $1`, [own.id, target.id])).toBe('42501');
    }
    // An order written for the other hospital, and one's own order moved there.
    expect(await outcome(me, insertOrder, [id.patient1, id[`doctor${other}`], id[`hospital${other}`], id[`employment${other}`]])).toBe('42501');
    expect(await outcome(me, 'UPDATE lab_orders SET hospital_id = $2 WHERE id = $1', [own.id, id[`hospital${other}`]])).toMatch(/^(42501|23514)$/);
    // Not even its own order can be deleted for good.
    expect(await outcome(me, 'DELETE FROM lab_orders WHERE id = $1', [own.id])).toBe('rows:0');
  });

  it.each<[string, () => TenantContext | undefined]>([
    ['a nurse', () => staff('nurse')],
    ['pharmacy staff', () => staff('pharmacy')],
    ['reception', () => staff('reception')],
    ['a hospital administrator', () => staff('admin')],
    ['a patient', () => patientCtx(1)],
    ['a hospital scope that names no account', () => ({ scope: 'hospital', hospitalId: id.hospitalA })],
    ['no context', () => undefined],
  ])('%s writes nothing', async (_name, context) => {
    const me = context();
    expect(await outcome(me, `UPDATE lab_orders SET priority = 'stat'`)).toBe('rows:0');
    expect(await outcome(me, 'DELETE FROM lab_orders')).toBe('rows:0');
    expect(await outcome(me, insertOrder, [id.patient1, id.doctorA, id.hospitalA, id.employmentA])).not.toMatch(/^rows/);
    expect(await outcome(me, insertResult, [order.p1A.id])).toBe('42501');
    expect(await outcome(me, `UPDATE files SET original_name = 'x' WHERE kind = 'lab_attachment'`)).toBe('rows:0');
  });
});

describe('an access grant for labs reads and never writes', () => {
  const statements = (target: Order): [string, string][] => [
    ['order update', `UPDATE lab_orders SET priority = 'stat' WHERE id = '${target.id}'`],
    ['result insert', `INSERT INTO lab_results (lab_order_id, analyte, value_text, unit, ref_text, updated_at)
                       VALUES ('${target.id}', 'Na', '140', 'mmol/L', 'x', now())`],
    ['result update', `UPDATE lab_results SET updated_at = now() WHERE lab_order_id = '${target.id}'`],
    ['specimen update', `UPDATE lab_specimens SET volume = '2' WHERE lab_order_id = '${target.id}'`],
    ['specimen delete', `DELETE FROM lab_specimens WHERE lab_order_id = '${target.id}'`],
    ['attachment insert', `INSERT INTO lab_attachments (lab_order_id, name, kind, size_kb, file_id, updated_at)
                           VALUES ('${target.id}', 'second', 'report', 1, '${target.file}', now())`],
    ['attachment update', `UPDATE lab_attachments SET name = 'renamed' WHERE lab_order_id = '${target.id}'`],
    ['attachment delete', `DELETE FROM lab_attachments WHERE lab_order_id = '${target.id}'`],
    ['timeline insert', `INSERT INTO lab_timeline_events (lab_order_id, kind, actor) VALUES ('${target.id}', 'collected', 'x')`],
    ['timeline update', `UPDATE lab_timeline_events SET actor = 'y' WHERE lab_order_id = '${target.id}'`],
  ];
  const run = async (context: TenantContext): Promise<Record<string, string>> => {
    const results: Record<string, string> = {};
    for (const [name, sql] of statements(order.p1A)) results[name] = await outcome(context, sql);
    return results;
  };

  it.each(['nurse', 'pharmacy', 'reception', 'admin', 'doctorB'] as const)('%s with a grant', async (person) => {
    try {
      await grantAccess(person, '{labs}', '10 minutes');
      // Their own upload, so that only the policy can refuse the attachment.
      await owner.query('UPDATE files SET uploaded_by = $2 WHERE id = $1', [order.p1A.file, user[person]]);
      const context = staff(person, person === 'doctorB' ? id.hospitalB : id.hospitalA);
      // The control: the grant does show the order and what hangs on it.
      const seen = await staffSees(context);
      for (const table of LAB_TABLES) expect(seen[table], table).toContain(order.p1A.id);
      const { 'attachment insert': attachment, ...others } = await run(context);
      for (const [name, result] of Object.entries(others)) expect(result, name).toMatch(/^(rows:0|42501)$/);
      // At B the file itself, held by A, is closed to them first (20261231100100): the attach trigger refuses.
      expect(attachment).toBe(person === 'doctorB' ? '23514' : '42501');
    } finally {
      await owner.query('UPDATE files SET uploaded_by = NULL WHERE id = $1', [order.p1A.file]);
      await owner.query('DELETE FROM exceptional_access_grants WHERE patient_id = $1', [id.patient1]);
    }
  });

  it.each(['doctorA', 'laboratory', 'customDoctor'] as const)('the control: %s of the hospital writes with the same statements', async (person) => {
    // An attachment is retired and not removed, and the timeline is not rewritten (20261231110400).
    const kept = ['attachment delete', 'timeline update'];
    for (const [name, result] of Object.entries(await run(staff(person)))) {
      expect(result, name).toBe(kept.includes(name) ? 'rows:0' : 'rows:1');
    }
  });
});

describe('the staff categories are the application’s', () => {
  it('app_rls.lab_actor_ctx admits exactly the categories whose ceiling holds labs.review', async () => {
    const people: Record<RoleCategory, Person> = {
      admin: 'admin', doctor: 'doctorA', nurse: 'nurse', reception: 'reception', laboratory: 'laboratory',
      pharmacy: 'pharmacy', patient: 'patient1',
    };
    const systemRoles = (await owner.query<{ code: string }>('SELECT code FROM roles WHERE is_system ORDER BY code')).rows;
    expect(systemRoles.map((r) => r.code)).toEqual(Object.keys(people).sort());
    for (const [category, person] of Object.entries(people) as [RoleCategory, Person][]) {
      const row = (await owner.query<{ ok: boolean }>(`SELECT app_rls.lab_actor_ctx('hospital', $1) AS ok`, [user[person]])).rows[0];
      expect(row?.ok, category).toBe(ceilingFor(category).has('labs.review'));
    }
  });
});

// ── The application's readers ────────────────────────────────────────────

describe('the application reads the view', () => {
  it('says so at start when it runs without the tenant context and the database refuses its patient context (development)', async () => {
    const warnings = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const start = async (key: string | undefined, broken = false): Promise<string[]> => {
      warnings.mockClear();
      const db = new PrismaService(
        new ConfigService({ ...loadEnv(), DATABASE_URL: isolated?.url ?? '', DATABASE_TENANT_CONTEXT: false, DATABASE_CONTEXT_KEY: key }),
      );
      if (broken) vi.spyOn(db, 'withContextOr').mockRejectedValue(new Error('driver text'));
      try {
        await db.onModuleInit();
      } finally {
        await db.$disconnect();
      }
      return warnings.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('lab orders'));
    };
    try {
      const other = Buffer.alloc(32, 9).toString('base64');
      for (const key of [undefined, other]) {
        const lines = await start(key);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('DATABASE_CONTEXT_KEY');
        expect(lines[0]).not.toContain(other);
        expect(lines[0]).not.toContain(testContextKey().toString('base64'));
      }
      expect(await start(testContextKey().toString('base64'))).toEqual([]);

      // A failing check does not stop the start and repeats no driver text.
      const failed = await start(undefined, true);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatch(/^Could not check/);
      expect(failed[0]).not.toContain('driver text');

      // No key installed, as in a plain development database: nothing to say.
      await owner.query('DELETE FROM app_rls_private.context_key');
      expect(await start(undefined)).toEqual([]);
    } finally {
      await installContextKey(owner);
      warnings.mockRestore();
    }
  });

  const page = { skip: 0, take: 50 };
  const orderIds = (): string[] => Object.values(order).map((o) => o.id);

  it('as the owner with the tenant context off (development): the named patient’s rows only', async () => {
    const db = service(isolated?.url ?? '', false);
    for (const [n, expected] of [[1, publicIds('p1A', 'p1B')], [2, publicIds('p2A')]] as const) {
      const patient = publicPatient(id[`patient${n}`]);
      expect((await patientLabOrders(db, patient, page)).map((r) => r.publicId).sort()).toEqual(expected);
      expect(await countPatientLabOrders(db, patient)).toBe(expected.length);
      expect([...(await patientLabOrderPublicIds(db, user[`patient${n}`], orderIds())).values()].sort()).toEqual(expected);
    }
    expect(await patientLabOrders(db, 'PT-NOBODY', page)).toEqual([]);
    expect((await patientLabOrderPublicIds(db, user.doctorA, orderIds())).size).toBe(0);
  });

  it('as the runtime role: the request’s own context decides, whichever patient the code names', async () => {
    const db = service(runtimeUrl(), true);
    const read = async (context: TenantContext, n: 1 | 2): Promise<unknown[]> =>
      runWithTenantContext(context, async () => [
        (await patientLabOrders(db, publicPatient(id[`patient${n}`]), page)).map((r) => r.publicId).sort(),
        await countPatientLabOrders(db, publicPatient(id[`patient${n}`])),
        [...(await patientLabOrderPublicIds(db, user[`patient${n}`], orderIds())).values()].sort(),
      ]);
    expect(await read(patientCtx(1), 1)).toEqual([publicIds('p1A', 'p1B'), 2, publicIds('p1A', 'p1B')]);
    expect(await read(patientCtx(2), 1)).toEqual([[], 0, []]);
    expect(await read(doctorA, 1)).toEqual([[], 0, []]);
    expect(await read({ scope: 'system' }, 1)).toEqual([[], 0, []]);
  });

  it('the notification lookup filters by the recipient itself, not only through the view', async () => {
    // A patient's own scope, asked with another account's id: the application's condition alone refuses.
    const db = service(runtimeUrl(), true);
    const rows = await runWithTenantContext(patientCtx(1), () => patientLabOrderPublicIds(db, user.patient2, orderIds()));
    expect(rows.size).toBe(0);
  });
});

describe('the rule needs a signed context, so production needs an installed key', () => {
  it('refuses to start on a database without the key, and starts once it is installed', async () => {
    const boot = async (): Promise<string> => {
      const db = new PrismaService(
        new ConfigService({ ...loadEnv(), DATABASE_URL: runtimeUrl(), DATABASE_TENANT_CONTEXT: true, APP_ENV: 'production' }),
      );
      try {
        await db.onModuleInit();
        return 'started';
      } catch (error) {
        return (error as Error).message;
      } finally {
        await db.$disconnect();
      }
    };
    expect(await boot()).toBe('started');
    await owner.query('DELETE FROM app_rls_private.context_key');
    try {
      expect(await boot()).toMatch(/Tenant context signing: the database does not enforce/);
    } finally {
      await installContextKey(owner);
    }
    expect(await boot()).toBe('started');
  });
});

// ── Speed ────────────────────────────────────────────────────────────────

describe('the list query on a few thousand orders', () => {
  it('reads the patient’s rows by index', async () => {
    await owner.query(
      `INSERT INTO patients (public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       SELECT 'PT-Z${TAG}' || g, 'MRN-Z${TAG}' || g, 'Bulk', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now() FROM generate_series(1, 99) g`,
    );
    await owner.query(
      `INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at)
       SELECT id, $1, now() FROM patients WHERE public_id LIKE 'PT-Z${TAG}%'`,
      [id.hospitalA],
    );
    await owner.query(
      `INSERT INTO lab_orders (public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                               hospital_medical_record_id, doctor_employment_id, requested_at, updated_at)
       SELECT 'LAB-Z${TAG}' || row_number() OVER (), h.patient_id, (SELECT id FROM lab_test_catalogue ORDER BY code LIMIT 1),
              $2, 'x', h.hospital_id, h.id, $3, now() - g * interval '1 hour', now()
         FROM hospital_medical_records h, generate_series(1, 50) g WHERE h.hospital_id = $1`,
      [id.hospitalA, id.doctorA, id.employmentA],
    );
    await owner.query('ANALYZE lab_orders, patients');
    const plan = await as(patientCtx(1), async (query) =>
      (await query(
        `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF)
         SELECT public_id, requested_at FROM patient_lab_order_status
          WHERE patient_id = (SELECT id FROM patients WHERE public_id = $1 AND deleted_at IS NULL)
          ORDER BY requested_at DESC, public_id DESC LIMIT 20`,
        [publicPatient(id.patient1)],
      )).rows.map((r) => String(r['QUERY PLAN'])).join('\n'));
    expect(plan).toContain('lab_orders_patient_id_requested_at_idx');
    expect(plan).not.toMatch(/Seq Scan on lab_orders/);
  });
});

// ── Rollback ─────────────────────────────────────────────────────────────

describe('rollback and re-apply', () => {
  /** Everything the migration could change: views with options, owner and grants, policies, functions. */
  async function snapshot(withGrants: boolean): Promise<string[]> {
    return (
      await owner.query<{ line: string }>(
        `SELECT line FROM (
           SELECT 'VIEW|' || c.relname || '|' || pg_get_viewdef(c.oid) || '|' || coalesce(c.reloptions::text, '') || '|' || c.relowner::regrole
                  || '|' || coalesce(obj_description(c.oid), '') || CASE WHEN $1 THEN '|' || coalesce(c.relacl::text, '') ELSE '' END
             FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
           UNION ALL
           SELECT 'POLICY|' || tablename || '.' || policyname || '|' || permissive || '|' || cmd || '|' || roles::text || '|'
                  || coalesce(qual, '<null>') || '|' || coalesce(with_check, '<null>') FROM pg_policies WHERE schemaname = 'public'
           UNION ALL
           SELECT 'FUNC|' || pg_get_functiondef(p.oid) || '|' || coalesce(p.proacl::text, '') FROM pg_proc p
            WHERE p.pronamespace IN ('app_rls'::regnamespace, 'public'::regnamespace) AND p.prokind = 'f'
         ) x(line) ORDER BY 1`,
        [withGrants],
      )
    ).rows.map((r) => r.line);
  }

  it('the rollback returns the state 20261231030200 left, and re-applying returns this one', async () => {
    await ownerTrial(async () => {
      const applied = await snapshot(true);
      await owner.query(down(ISOLATION));
      const rolledBack = await snapshot(false);
      // The reference: the earlier migration, run again from its own rollback.
      await owner.query(down(VIEW));
      await owner.query(up(VIEW));
      expect(rolledBack).toEqual(await snapshot(false));
      await owner.query(up(ISOLATION));
      expect(await snapshot(true)).toEqual(applied);
    });
  });

  it('both rules under test really go away with it, so they are this migration’s', async () => {
    await ownerTrial(async () => {
      await owner.query(down(ISOLATION));
      expect((await ownerLabs()).length).toBeGreaterThan(0);
      await owner.query(`SET LOCAL ROLE ${ROLE}`);
      await signOwner(staff('pharmacy'));
      expect((await owner.query('SELECT 1 FROM lab_orders')).rowCount).toBeGreaterThan(0);
    });
  });
});
