/**
 * PR-68 deploy checks (#70): the two read-only operator scripts that guard the
 * production rollout of migrations 20261126100000 … 20261127120000, and the
 * manual repair the runbook gives for a mid-way failure of 20261126100000.
 * docs/multi-hospital/DATABASE_ROLES.md §5 ("The PR-68 order").
 *
 *  A. R-14 preflight (`prisma/roles/pr68-preapply-check.sql`), on a database
 *     migrated ONLY up to 20261125104000, i.e. before the unique index
 *     `appointments_one_live_booking_per_slot` exists: passes when clean,
 *     fails when two live appointments share a published_slot_id (including a
 *     `rescheduled` one, which the older index did not treat as live), and
 *     ignores cancelled / completed / no-show rows. Then the hazard the check
 *     prevents (the migration has no transaction and leaves a partial schema)
 *     and the documented manual repair are exercised.
 *  B. R-02 post-apply check (`prisma/roles/r02-postapply-check.sql`), on a
 *     database migrated with every committed migration and the runtime role
 *     provisioned: passes on the intended state; fails after the R-02
 *     rollback file, and on each single regression it asserts.
 *
 * Both databases are built with `pg`, one migration file per query (as
 * rls-patient-clinical-files.e2e-spec.ts does), so no `spawn npx` is needed.
 * Fixtures are inserted under `session_replication_role = replica`, which
 * needs a superuser owner (the disposable test server has one).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { withMigrationGate } from './support/cluster-role-window';

const BACKEND = join(__dirname, '..');
const MIGRATIONS = join(BACKEND, 'prisma/migrations');
const R14_LAST_BEFORE = '20261125104000_revoke_public_tenant_scope_guard';
const APPT_ACTIONS = '20261126100000_patient_appointment_actions';
const R02 = '20261127120000_r02_patient_clinical_files_deny';

const R14_SQL = readFileSync(join(BACKEND, 'prisma/roles/pr68-preapply-check.sql'), 'utf8');
const POSTAPPLY_SQL = readFileSync(join(BACKEND, 'prisma/roles/r02-postapply-check.sql'), 'utf8');
const R02_FORWARD_SQL = readFileSync(join(MIGRATIONS, R02, 'migration.sql'), 'utf8');
const R02_ROLLBACK_SQL = readFileSync(join(BACKEND, 'prisma/rollbacks', `${R02}.down.sql`), 'utf8');

/**
 * The repair DESIGN says to run after a mid-way failure of 20261126100000
 * (docs/multi-hospital/DATABASE_ROLES.md §5, step 7). The table first: its
 * foreign key depends on appointments_id_hospital_key, and its own indexes,
 * policies, trigger and constraints go with it.
 */
const APPT_ACTIONS_REPAIR_SQL = `
DROP TABLE IF EXISTS public.appointment_reschedule_requests;
DROP INDEX IF EXISTS public.appointments_one_live_booking_per_slot;
DROP INDEX IF EXISTS public.appointments_id_hospital_key;`;

const TAG = randomUUID().replaceAll('-', '').slice(0, 8);
const DB_PRE = `medora_test_pr68pre_${TAG}`;
const DB_FULL = `medora_test_pr68full_${TAG}`;
const RUNTIME = `medora_pr68rt_${TAG}`;

let sharedUrl = '';
let pre: Client;
let full: Client;
let ownerRole = '';
const notices: string[] = [];

function withDatabase(base: string, name: string): string {
  const url = new URL(base.replace(/\?.*$/, ''));
  url.pathname = `/${name}`;
  return url.toString();
}

async function onServer<T>(work: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: sharedUrl.replace(/\?.*$/, '') });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/** Applies committed migrations whose folder name satisfies `include`, in order, one file per query. */
async function migrate(client: Client, include: (name: string) => boolean): Promise<void> {
  const names = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && include(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    try {
      await client.query(readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new Error(`Migration ${name} failed: ${(error as Error).message}`);
    }
  }
}

async function superuserOwner(client: Client): Promise<string> {
  const facts = await client.query<{ r: string; su: boolean }>(
    'SELECT current_user AS r, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su',
  );
  if (facts.rows[0]?.su !== true) throw new Error('Fixtures need a superuser owner (session_replication_role).');
  return facts.rows[0].r;
}

async function r14(): Promise<void> {
  notices.length = 0;
  await pre.query(R14_SQL);
}

async function postApply(): Promise<void> {
  notices.length = 0;
  await full.query(POSTAPPLY_SQL.replaceAll('__RUNTIME_ROLE__', RUNTIME));
}

let serial = 0;
/** Inserts one appointment bypassing every trigger and foreign key: only status and slot matter here. */
async function insertAppointment(status: string, slot: string | null): Promise<void> {
  serial += 1;
  await pre.query('SET LOCAL session_replication_role = replica');
  await pre.query(
    `INSERT INTO public.appointments
       (public_id, patient_id, doctor_id, visit_type_id, starts_at, ends_at, status, reason, cancelled_reason, updated_at, published_slot_id)
     VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
             '2031-01-01T09:00:00Z'::timestamptz + make_interval(hours => $2),
             '2031-01-01T09:30:00Z'::timestamptz + make_interval(hours => $2),
             $3::appointment_status, 'r14 fixture', 'r14 fixture', now(), $4)`,
    [`APT-${String(900000 + serial)}`, serial, status, slot],
  );
}

/** Runs `work` inside a transaction that is always rolled back. */
async function rolledBack(client: Client, work: () => Promise<void>): Promise<void> {
  await client.query('BEGIN');
  try {
    await work();
  } finally {
    await client.query('ROLLBACK');
  }
}

beforeAll(async () => {
  sharedUrl = process.env['DATABASE_URL'] ?? '';
  if (new URL(sharedUrl).pathname !== '/medora_test') {
    throw new Error('This spec only creates its databases next to the disposable medora_test.');
  }
  await onServer(async (admin) => {
    await admin.query(`CREATE DATABASE "${DB_PRE}"`);
    await admin.query(`CREATE DATABASE "${DB_FULL}"`);
  });

  // Gated (#257): these migrations, run while the H1 cluster-role window is
  // open would grant to its fixed-name role (support/cluster-role-window.ts).
  pre = new Client({ connectionString: withDatabase(sharedUrl, DB_PRE) });
  pre.on('notice', (n) => notices.push(n.message ?? ''));
  await pre.connect();
  ownerRole = await superuserOwner(pre);
  await withMigrationGate(sharedUrl, () => migrate(pre, (name) => name <= R14_LAST_BEFORE));

  full = new Client({ connectionString: withDatabase(sharedUrl, DB_FULL) });
  full.on('notice', (n) => notices.push(n.message ?? ''));
  await full.connect();
  await withMigrationGate(sharedUrl, () => migrate(full, () => true));
  await withRoleProvisioningLock(full, async () => {
    await applyRoleStatement(
      full,
      readFileSync(join(BACKEND, 'prisma/roles/provision-runtime-role.sql'), 'utf8')
        .replaceAll('__RUNTIME_ROLE__', RUNTIME)
        .replaceAll('__OWNER_ROLE__', ownerRole),
    );
  });
}, 600_000);

afterAll(async () => {
  await pre?.end().catch(() => undefined);
  await full?.end().catch(() => undefined);
  if (sharedUrl === '') return;
  await onServer(async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${DB_PRE}" WITH (FORCE)`);
    await admin.query(`DROP DATABASE IF EXISTS "${DB_FULL}" WITH (FORCE)`);
    await withRoleProvisioningLock(admin, async () => {
      await applyRoleStatement(admin, `DROP ROLE IF EXISTS ${RUNTIME}`);
    });
  });
}, 120_000);

describe('R-14 preflight before 20261126100000 (database migrated up to 20261125104000)', { timeout: 120_000 }, () => {
  const SLOT = randomUUID();

  it('is built before the index exists', async () => {
    const r = await pre.query<{ idx: string | null; tbl: string | null }>(
      `SELECT to_regclass('public.appointments_one_live_booking_per_slot')::text AS idx,
              to_regclass('public.appointment_reschedule_requests')::text AS tbl`,
    );
    expect(r.rows[0]).toEqual({ idx: null, tbl: null });
  });

  it('passes on a clean database and says so', async () => {
    await expect(r14()).resolves.toBeUndefined();
    expect(notices).toContain('PR-68 R-14 pre-apply check passed');
  });

  it('ignores non-live statuses, a null slot, and different slots', async () => {
    await rolledBack(pre, async () => {
      await insertAppointment('pending', SLOT);
      await insertAppointment('cancelled', SLOT);
      await insertAppointment('completed', SLOT);
      await insertAppointment('no-show', SLOT);
      await insertAppointment('pending', null);
      await insertAppointment('pending', null);
      await insertAppointment('pending', randomUUID());
      await expect(r14()).resolves.toBeUndefined();
    });
  });

  it('fails when two live appointments share a slot, naming the slot', async () => {
    await rolledBack(pre, async () => {
      // The older appointments_one_active_booking_per_slot index already forbids two non-rescheduled
      // live rows, so the only duplicate a pre-index database can hold is a live row plus a
      // `rescheduled` one: live for the new index, not for the old.
      await insertAppointment('scheduled', SLOT);
      await insertAppointment('rescheduled', SLOT);
      await expect(r14()).rejects.toThrow(new RegExp(`R-14 check failed.*${SLOT}.*2 live appointments`));
    });
  });

  it('counts every status outside cancelled/completed/no-show as live', async () => {
    for (const status of ['pending', 'confirmed', 'scheduled', 'awaiting-patient']) {
      await rolledBack(pre, async () => {
        const slot = randomUUID();
        await insertAppointment(status, slot);
        await insertAppointment('rescheduled', slot);
        await expect(r14()).rejects.toThrow(/R-14 check failed/);
      });
    }
  });

  it('is read-only', async () => {
    await rolledBack(pre, async () => {
      await insertAppointment('pending', SLOT);
      await insertAppointment('pending', randomUUID());
      const before = await pre.query<{ n: string }>('SELECT count(*)::text AS n FROM public.appointments');
      await r14();
      const after = await pre.query<{ n: string }>('SELECT count(*)::text AS n FROM public.appointments');
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    });
  });

  it('the hazard it prevents: with duplicates the migration fails; applied statement by statement it leaves a partial schema, and the documented repair restores the before-state', async () => {
    const duplicate = randomUUID();
    await pre.query('BEGIN');
    await insertAppointment('scheduled', duplicate);
    await insertAppointment('rescheduled', duplicate);
    await pre.query('COMMIT');
    await expect(r14()).rejects.toThrow(/R-14 check failed/);

    // The file has no BEGIN/COMMIT. Sent as ONE query, PostgreSQL runs it as an implicit transaction
    // and a failure leaves nothing behind (what `prisma migrate deploy` was observed to do: only the
    // failed `_prisma_migrations` row remains). Applied statement by statement (psql -f without
    // --single-transaction, or any client that splits the file), every statement commits on its own.
    const sql = readFileSync(join(MIGRATIONS, APPT_ACTIONS, 'migration.sql'), 'utf8');
    await expect(pre.query(sql)).rejects.toThrow(/appointments_one_live_booking_per_slot/);
    await pre.query('ROLLBACK').catch(() => undefined);
    const atomic = await pre.query<{ tbl: string | null }>(
      `SELECT to_regclass('public.appointment_reschedule_requests')::text AS tbl`,
    );
    expect(atomic.rows[0]?.tbl).toBeNull();

    const statements = sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
      .split(/;\s*\n/)
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    let failedAt = -1;
    for (const [i, statement] of statements.entries()) {
      try {
        await pre.query(statement);
      } catch {
        failedAt = i;
        break;
      }
    }
    expect(failedAt).toBeGreaterThan(0);
    const partial = await pre.query<{ tbl: string | null }>(
      `SELECT to_regclass('public.appointment_reschedule_requests')::text AS tbl`,
    );
    expect(partial.rows[0]?.tbl).toBe('appointment_reschedule_requests');

    await pre.query(APPT_ACTIONS_REPAIR_SQL);
    await pre.query(APPT_ACTIONS_REPAIR_SQL);
    const after = await pre.query<{ tbl: string | null; live: string | null; hosp: string | null }>(
      `SELECT to_regclass('public.appointment_reschedule_requests')::text AS tbl,
              to_regclass('public.appointments_one_live_booking_per_slot')::text AS live,
              to_regclass('public.appointments_id_hospital_key')::text AS hosp`,
    );
    expect(after.rows[0]).toEqual({ tbl: null, live: null, hosp: null });

    // Remove the duplicates (an operator decision in production), and the migration then applies.
    await pre.query('BEGIN');
    await pre.query('SET LOCAL session_replication_role = replica');
    await pre.query(`DELETE FROM public.appointments WHERE published_slot_id = $1 AND status = 'rescheduled'`, [duplicate]);
    await pre.query('COMMIT');
    await expect(r14()).resolves.toBeUndefined();
    await pre.query(readFileSync(join(MIGRATIONS, APPT_ACTIONS, 'migration.sql'), 'utf8'));
    const applied = await pre.query<{ live: string | null }>(
      `SELECT to_regclass('public.appointments_one_live_booking_per_slot')::text AS live`,
    );
    expect(applied.rows[0]?.live).not.toBeNull();
  });
});

describe('R-02 post-apply check (database migrated with every committed migration)', { timeout: 120_000 }, () => {
  it('passes on the intended state and says so', async () => {
    await expect(postApply()).resolves.toBeUndefined();
    expect(notices).toContain('R-02 post-apply checks passed');
  });

  it('is read-only', async () => {
    const snapshot = () =>
      full.query<{ s: string }>(
        `SELECT md5(string_agg(pg_get_expr(polqual, polrelid), '|' ORDER BY polname)) AS s
           FROM pg_policy WHERE polrelid = 'public.files'::regclass`,
      );
    const before = await snapshot();
    await postApply();
    expect((await snapshot()).rows[0]?.s).toBe(before.rows[0]?.s);
  });

  it('fails when PUBLIC can execute the helper', async () => {
    await rolledBack(full, async () => {
      await full.query('GRANT EXECUTE ON FUNCTION app_rls.file_denied_to_patient(uuid, text) TO PUBLIC');
      await expect(postApply()).rejects.toThrow(/post-apply check 2 failed: PUBLIC can execute/);
    });
  });

  it('fails when the helper is not SECURITY DEFINER', async () => {
    await rolledBack(full, async () => {
      await full.query('ALTER FUNCTION app_rls.file_denied_to_patient(uuid, text) SECURITY INVOKER');
      await expect(postApply()).rejects.toThrow(/post-apply check 2 failed: .* is not SECURITY DEFINER/);
    });
  });

  it('fails when the helper is missing', async () => {
    await rolledBack(full, async () => {
      await full.query('DROP FUNCTION app_rls.file_denied_to_patient(uuid, text)');
      await expect(postApply()).rejects.toThrow(/post-apply check 2 failed: .* does not exist/);
    });
  });

  it('fails when the runtime role lacks EXECUTE on the helper', async () => {
    await rolledBack(full, async () => {
      await full.query(`REVOKE EXECUTE ON FUNCTION app_rls.file_denied_to_patient(uuid, text) FROM ${RUNTIME}`);
      await expect(postApply()).rejects.toThrow(
        new RegExp(`post-apply check 3 failed: ${RUNTIME} lacks EXECUTE on app_rls.file_denied_to_patient\\(`),
      );
    });
  });

  it('fails when the runtime role lacks EXECUTE on the twin the policy actually calls', async () => {
    await rolledBack(full, async () => {
      await full.query(
        `REVOKE EXECUTE ON FUNCTION app_rls.file_denied_to_patient_ctx(text, uuid, uuid, text) FROM ${RUNTIME}`,
      );
      await expect(postApply()).rejects.toThrow(/post-apply check 3 failed: .* lacks EXECUTE on app_rls.file_denied_to_patient_ctx/);
    });
  });

  it('fails when files_read does not reference the helper at all', async () => {
    await rolledBack(full, async () => {
      await full.query('DROP POLICY files_read ON public.files');
      await full.query(`CREATE POLICY files_read ON public.files FOR SELECT USING (uploaded_by = app_rls.current_user_id())`);
      await expect(postApply()).rejects.toThrow(/post-apply check 1 failed: files_read does not reference file_denied_to_patient/);
    });
  });

  it('fails after the R-02 rollback file, and passes again once R-02 is re-applied', async () => {
    try {
      await full.query(R02_ROLLBACK_SQL);
      await expect(postApply()).rejects.toThrow(/post-apply check 1 failed: files_read still references file_of_current_patient/);
    } finally {
      await full.query('ROLLBACK').catch(() => undefined);
    }
    await full.query(R02_FORWARD_SQL);
    // The restored policy calls the plain helper (the pre-InitPlan form), which the check accepts.
    await expect(postApply()).resolves.toBeUndefined();
  });
});
