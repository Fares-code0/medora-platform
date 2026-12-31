/**
 * Patient-scope post-apply check (#235 for #84, #85, #86): the read-only
 * operator script `prisma/roles/patient-scope-postapply-check.sql`.
 * docs/multi-hospital/DATABASE_ROLES.md §5.
 *
 * It runs against a database migrated with every committed migration and a
 * runtime role provisioned from `provision-runtime-role.sql`:
 *  - it passes on the intended state and says so;
 *  - it fails with a specific message after each rollback file of the three
 *    issues is applied, and on each single hand-made regression it asserts.
 *
 * Every regression runs in an owner transaction that is ALWAYS rolled back
 * (BEGIN … ROLLBACK, as rls-patient-scope-read-deny.e2e-spec.ts does for its
 * rollback-exactness test), so the database is untouched; the last case proves
 * the script passes again afterwards. The DDL takes ACCESS EXCLUSIVE locks on
 * many tables, so on the shared `medora_test` the suite runs in a throwaway
 * database of its own (test/support/isolated-database.ts). Any other
 * DATABASE_URL (a dedicated, fully migrated local database) is used directly.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const BACKEND = join(__dirname, '..');
const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = `medora_psc_${randomUUID().replaceAll('-', '').slice(0, 8)}`;

const SCRIPT = readFileSync(join(BACKEND, 'prisma/roles/patient-scope-postapply-check.sql'), 'utf8').replaceAll(
  '__RUNTIME_ROLE__',
  ROLE,
);
const rollback = (name: string): string =>
  readFileSync(join(BACKEND, 'prisma/rollbacks', `${name}.down.sql`), 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');

const ROLLBACK_85_WRITE = rollback('20261204130000_rls_clinical_write_policies');
const ROLLBACK_85_CANCEL = rollback('20261204140000_rls_patient_cancel_attribution');
const ROLLBACK_84 = rollback('20261208100000_patient_scope_clinical_read_deny');
const ROLLBACK_86 = rollback('20261208110000_reschedule_request_patient_guards');

let isolated: IsolatedDatabase | undefined;
let owner: Client;
const notices: string[] = [];

/** Runs `setup` in a transaction that is always rolled back, then the script in the same transaction. */
async function afterBreaking(setup: string): Promise<Error | undefined> {
  await owner.query('BEGIN');
  try {
    await owner.query("SET LOCAL lock_timeout = '20s'");
    await owner.query(setup);
    await owner.query(SCRIPT);
    return undefined;
  } catch (error) {
    return error as Error;
  } finally {
    await owner.query('ROLLBACK');
  }
}

async function expectFailure(setup: string, message: RegExp): Promise<void> {
  const error = await afterBreaking(setup);
  expect(error, 'the script should have failed').toBeDefined();
  expect(error?.message).toMatch(message);
}

beforeAll(async () => {
  let url = SHARED_URL;
  if (new URL(SHARED_URL).pathname === '/medora_test') {
    isolated = await createIsolatedDatabase(SHARED_URL, 'psapply');
    url = isolated.url;
  }
  owner = new Client({ connectionString: url.replace(/\?.*$/, '') });
  owner.on('notice', (n) => notices.push(n.message ?? ''));
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await applyRoleStatement(
      owner,
      readFileSync(join(BACKEND, 'prisma/roles/provision-runtime-role.sql'), 'utf8')
        .replaceAll('__RUNTIME_ROLE__', ROLE)
        .replaceAll('__OWNER_ROLE__', ownerRole),
    );
  });
}, 600_000);

afterAll(async () => {
  if (owner !== undefined) {
    await withRoleProvisioningLock(owner, async () => {
      await dropTestRole(owner, ROLE);
    });
  }
  await closeThenDrop(owner, isolated);
}, 120_000);

describe('patient-scope post-apply check', { timeout: 120_000 }, () => {
  it('passes on a database migrated to main and says so', async () => {
    notices.length = 0;
    await expect(owner.query(SCRIPT)).resolves.toBeDefined();
    expect(notices).toContain('patient-scope post-apply checks passed (#84 #85 #86)');
  });

  describe('#86', () => {
    it('fails after the #86 rollback (insert policy term, triggers and functions gone)', async () => {
      await expectFailure(
        ROLLBACK_86,
        /check 9 failed \(#86\): appointment_reschedule_requests_insert lacks the patient-scope term/,
      );
    });

    it('fails when the transition guard trigger is disabled', async () => {
      await expectFailure(
        'ALTER TABLE public.appointment_reschedule_requests DISABLE TRIGGER appointment_reschedule_requests_b_transition_guard',
        /check 10 failed \(#86\): BEFORE UPDATE row trigger appointment_reschedule_requests_b_transition_guard .* missing, disabled/,
      );
    });

    it('fails when PUBLIC can execute a guard function', async () => {
      await expectFailure(
        'GRANT EXECUTE ON FUNCTION app_rls.appointment_reschedule_requests_patient_guard() TO PUBLIC',
        /check 10 failed \(#86\): PUBLIC can execute app_rls\.appointment_reschedule_requests_patient_guard\(\)/,
      );
    });

    it('fails when a guard function becomes SECURITY DEFINER', async () => {
      await expectFailure(
        'ALTER FUNCTION app_rls.appointment_reschedule_requests_transition_guard() SECURITY DEFINER',
        /check 10 failed \(#86\): app_rls\.appointment_reschedule_requests_transition_guard\(\) is SECURITY DEFINER/,
      );
    });

    it('fails when a guard function loses its pinned search_path', async () => {
      await expectFailure(
        'ALTER FUNCTION app_rls.appointment_reschedule_requests_patient_guard() RESET search_path',
        /check 10 failed \(#86\): app_rls\.appointment_reschedule_requests_patient_guard\(\) does not pin search_path/,
      );
    });
  });

  describe('#84', () => {
    it('fails after the #84 rollback (patient arms back on the parents)', async () => {
      await expectFailure(ROLLBACK_84, /check 5 failed \(#84\): medical_records_read still has a patient arm/);
    });

    it('fails when a lab child read policy no longer excludes patient scope', async () => {
      await expectFailure(
        `ALTER POLICY lab_results_read ON public.lab_results
           USING (EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_results.lab_order_id))`,
        /check 6 failed \(#84\): lab_results_read does not exclude scope patient/,
      );
    });

    it.each([
      [
        'lab_orders_read admits a patient again',
        `ALTER POLICY lab_orders_read ON public.lab_orders
           USING ((SELECT app_rls.scope()) = 'patient' AND patient_id = (SELECT app_rls.current_patient_id()))`,
        /check 6 failed \(#236\): lab_orders_read is missing or still has a patient arm/,
      ],
      [
        'the lab_orders deny policy is gone',
        'DROP POLICY lab_orders_deny_patient_scope ON public.lab_orders',
        /check 6 failed \(#236\): lab_orders_deny_patient_scope is missing/,
      ],
      [
        'the patient view is no security barrier',
        'ALTER VIEW public.patient_lab_order_status RESET (security_barrier)',
        /check 6 failed \(#236\): patient_lab_order_status is not a security barrier/,
      ],
      [
        'the patient view has a clinical column',
        `DO $$ BEGIN EXECUTE replace(
           'CREATE OR REPLACE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS '
             || pg_get_viewdef('public.patient_lab_order_status'::regclass),
           't.specimen_type', 't.specimen_type, o.interpretation'); END $$`,
        /check 6 failed \(#236\): patient_lab_order_status has other columns/,
      ],
      [
        'the patient view shows every patient',
        `CREATE OR REPLACE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS
           SELECT o.id, o.public_id, o.patient_id, o.hospital_id, o.status, o.requested_at, o.collected_at,
                  o.completed_at, t.name AS test_name, t.category AS test_category, t.specimen_type
             FROM public.lab_orders o JOIN public.lab_test_catalogue t ON t.id = o.test_id`,
        /check 6 failed \(#236\): patient_lab_order_status is not limited to the signed patient/,
      ],
      [
        'the lab isolation migration is rolled back',
        readFileSync(join(BACKEND, 'prisma/rollbacks/20261231090000_lab_order_isolation.down.sql'), 'utf8')
          .replace(/^(BEGIN|COMMIT);$/gm, ''),
        /check 6 failed \(#236\): patient_lab_order_status has a second way in/,
      ],
      [
        'the view and the table have different owners',
        `ALTER VIEW public.patient_lab_order_status OWNER TO ${ROLE}`,
        /check 6 failed \(#236\): patient_lab_order_status and lab_orders must have one owner/,
      ],
      [
        'lab_orders is forced under Row-Level Security',
        'ALTER TABLE public.lab_orders FORCE ROW LEVEL SECURITY',
        /check 6 failed \(#236\): patient_lab_order_status and lab_orders must have one owner/,
      ],
      ...(['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events', 'files'] as const).map(
        (table) =>
          [
            `Row-Level Security is off on ${table}`,
            `ALTER TABLE public.${table} DISABLE ROW LEVEL SECURITY`,
            new RegExp(`check 6 failed \\(#236\\): Row-Level Security is off on: ${table}$`),
          ] as const,
      ),
      [
        'the runtime role is a member of the owner',
        `DO $$ BEGIN EXECUTE format('GRANT %I TO ${ROLE}', current_user); END $$`,
        /check 6 failed \(#236\): \w+ is a member of the owner of lab_orders/,
      ],
      [
        'the runtime role holds more than SELECT on the view',
        `GRANT UPDATE ON public.patient_lab_order_status TO ${ROLE}`,
        /check 6 failed \(#236\): patient_lab_order_status is granted more than SELECT to named roles: \w+ UPDATE/,
      ],
      [
        'PUBLIC may read the view',
        'GRANT SELECT ON public.patient_lab_order_status TO PUBLIC',
        /check 6 failed \(#236\): patient_lab_order_status is granted more than SELECT to named roles: PUBLIC SELECT/,
      ],
      [
        'the runtime role cannot read the view',
        `REVOKE SELECT ON public.patient_lab_order_status FROM ${ROLE}`,
        /check 6 failed \(#236\): \w+ cannot read patient_lab_order_status/,
      ],
      [
        'another view reads a lab table',
        'CREATE VIEW public.lab_probe AS SELECT id FROM public.lab_results',
        /check 6 failed \(#236\): another view reads lab data: lab_probe/,
      ],
      [
        'an executable SECURITY DEFINER function reads a lab table',
        `CREATE FUNCTION public.lab_probe() RETURNS bigint LANGUAGE sql SECURITY DEFINER
           AS 'SELECT count(*) FROM public.lab_orders'`,
        /check 6 failed \(#236\): \w+ may execute a SECURITY DEFINER function that reads lab data: lab_probe\(\)/,
      ],
      [
        'the staff-category policy of lab_orders is gone',
        'DROP POLICY lab_orders_staff_category ON public.lab_orders',
        /check 6 failed \(#236\): staff-category policy missing or changed: lab_orders\.lab_orders_staff_category$/,
      ],
      [
        'the staff-category policy of the attachment files is gone',
        'DROP POLICY files_lab_attachment_category ON public.files',
        /check 6 failed \(#236\): staff-category policy missing or changed: files\.files_lab_attachment_category$/,
      ],
      [
        'the staff-category policy of lab_orders is always true',
        `ALTER POLICY lab_orders_staff_category ON public.lab_orders
           USING (true OR (SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()))))`,
        /check 6 failed \(#236\): staff-category policy missing or changed: lab_orders\.lab_orders_staff_category$/,
      ],
      [
        'the staff-category policy of the attachment files is always true',
        `ALTER POLICY files_lab_attachment_category ON public.files
           USING (true OR (SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()))))`,
        /check 6 failed \(#236\): staff-category policy missing or changed: files\.files_lab_attachment_category$/,
      ],
      [
        'a staff-category policy applies to one role only',
        `ALTER POLICY lab_orders_staff_category ON public.lab_orders TO pg_monitor`,
        /check 6 failed \(#236\): staff-category policy missing or changed: lab_orders\.lab_orders_staff_category$/,
      ],
      [
        'a write policy of a lab child table is gone',
        'DROP POLICY lab_specimens_staff_category_update ON public.lab_specimens',
        /check 6 failed \(#236\): staff-category policy missing or changed: lab_specimens\.lab_specimens_staff_category_update$/,
      ],
      [
        'lab_actor_ctx always says yes',
        `CREATE OR REPLACE FUNCTION app_rls.lab_actor_ctx(ctx_scope text, ctx_user uuid) RETURNS boolean
           LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS 'SELECT true'`,
        /check 6 failed \(#236\): app_rls\.lab_actor_ctx is missing or not the function of 20261231090000/,
      ],
      [
        'the patient view runs with the caller’s rights',
        'ALTER VIEW public.patient_lab_order_status SET (security_invoker = true)',
        /check 6 failed \(#236\): patient_lab_order_status is a security_invoker view/,
      ],
      [
        'the patient view keeps its words but not its rule',
        `DO $$ BEGIN EXECUTE 'CREATE OR REPLACE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS '
           || replace(pg_get_viewdef('public.patient_lab_order_status'::regclass), 'o.deleted_at IS NULL', 'o.id IS NOT NULL'); END $$`,
        /check 6 failed \(#236\): patient_lab_order_status is not the view of 20261231090000/,
      ],
      [
        'PUBLIC may execute the staff-category function',
        'GRANT EXECUTE ON FUNCTION app_rls.lab_actor_ctx(text, uuid) TO PUBLIC',
        /check 6 failed \(#236\): EXECUTE on app_rls\.lab_actor_ctx/,
      ],
    ] as const)('fails when %s (#236)', async (_name, sql, message) => {
      await expectFailure(sql, message);
    });

    it('fails when the emergency-contact read is denied to the patient', async () => {
      await expectFailure(
        `CREATE POLICY patient_emergency_contacts_deny_patient_scope ON public.patient_emergency_contacts
           AS RESTRICTIVE FOR ALL USING ((SELECT app_rls.scope()) IS DISTINCT FROM 'patient')`,
        /check 8 failed \(#84\): patient_emergency_contacts has a deny_patient_scope policy/,
      );
    });

    it('fails when the emergency-contact read stops following the caller\'s own patients row', async () => {
      await expectFailure(
        'ALTER POLICY patient_emergency_contacts_read ON public.patient_emergency_contacts USING (true)',
        /check 8 failed \(#84\): patient_emergency_contacts_read is not/,
      );
    });
  });

  describe('#85', () => {
    it('fails after the #85 cancel-attribution rollback', async () => {
      await expectFailure(
        ROLLBACK_85_CANCEL,
        /check 4 failed \(#85\): appointments_update does not pin updated_by to the caller/,
      );
    });

    it('fails after the #85 write-policy rollback', async () => {
      // Applied on top of the cancel-attribution rollback it restores, in order, the pre-#85 catalog.
      const error = await afterBreaking(`${ROLLBACK_85_CANCEL}\n${ROLLBACK_85_WRITE}`);
      expect(error, 'the script should have failed').toBeDefined();
      expect(error?.message).toMatch(/patient-scope post-apply check [123] failed \(#85\)/);
    });

    it('fails when a RESTRICTIVE deny policy is dropped', async () => {
      await expectFailure(
        'DROP POLICY medical_records_deny_patient_scope ON public.medical_records',
        /check 3 failed \(#85\): RESTRICTIVE FOR ALL policy medical_records_deny_patient_scope does not exist on public\.medical_records/,
      );
    });

    it('fails when a deny policy stops denying patient scope', async () => {
      await expectFailure(
        'ALTER POLICY lab_results_deny_patient_scope ON public.lab_results USING (true)',
        /check 3 failed \(#85\): lab_results_deny_patient_scope no longer denies scope patient/,
      );
    });

    it('fails when a clinical write policy gains a patient arm', async () => {
      await expectFailure(
        `ALTER POLICY medical_records_insert ON public.medical_records
           WITH CHECK (patient_id = (SELECT app_rls.current_patient_id())
                       OR app_rls.clinical_staff_writable(hospital_id, patient_id))`,
        /check 2 failed \(#85\): write policy with a patient-scope path: medical_records\.medical_records_insert/,
      );
    });

    it('fails when a child keeps a PERMISSIVE FOR ALL policy', async () => {
      await expectFailure(
        'CREATE POLICY record_notes_via_medical_records ON public.record_notes FOR ALL USING (true)',
        /check 2 failed \(#85\): PERMISSIVE FOR ALL policy still on a clinical table: record_notes\.record_notes_via_medical_records/,
      );
    });

    it('fails when the runtime role cannot execute the helper the policies call', async () => {
      await expectFailure(
        `REVOKE EXECUTE ON FUNCTION app_rls.clinical_staff_writable_ctx(text, uuid, uuid, uuid) FROM ${ROLE}`,
        new RegExp(`check 1 failed \\(#85\\): ${ROLE} lacks EXECUTE on app_rls\\.clinical_staff_writable_ctx`),
      );
    });

    it('fails when the cancel-event helper is executable by PUBLIC', async () => {
      await expectFailure(
        'GRANT EXECUTE ON FUNCTION app_rls.own_appointment_has_cancel_event(uuid) TO PUBLIC',
        /check 4 failed \(#85\): PUBLIC can execute app_rls\.own_appointment_has_cancel_event\(uuid\)/,
      );
    });

    it('fails when the appointments cancel guard trigger is disabled', async () => {
      await expectFailure(
        'ALTER TABLE public.appointments DISABLE TRIGGER appointments_a_patient_cancel_guard',
        /check 4 failed \(#85\): BEFORE UPDATE row trigger appointments_a_patient_cancel_guard on public\.appointments is missing or disabled/,
      );
    });
  });

  describe('migration history', () => {
    it('fails when a migration is marked rolled back in _prisma_migrations', async () => {
      await expectFailure(
        "UPDATE public._prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261208110000_reschedule_request_patient_guards'",
        /check 0 failed: migration 20261208110000_reschedule_request_patient_guards is not recorded as applied and finished/,
      );
    });
  });

  it('leaves the database untouched: it passes again after every regression above', async () => {
    notices.length = 0;
    await expect(owner.query(SCRIPT)).resolves.toBeDefined();
    expect(notices).toContain('patient-scope post-apply checks passed (#84 #85 #86)');
  });
});
