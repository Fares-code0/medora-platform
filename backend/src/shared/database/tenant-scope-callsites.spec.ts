/**
 * Who may choose an RLS scope (audit F-15).
 *
 * The tenant context is derived from the server's own records of the
 * authenticated caller (`TenantContextResolver`), never from request input.
 * `system` scope — which every policy admits — is selected only by code, at
 * the call sites listed here, each a trusted lookup of the caller's own
 * staffing or a platform job. A new call site fails this test until it is
 * reviewed and added: untrusted data cannot reach a `system` scope by a
 * path nobody looked at.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, expectTypeOf, it } from 'vitest';

import type { PrismaService } from './prisma.service';

const SRC = resolve(__dirname, '../..');

const REVIEWED: Readonly<Record<string, string>> = {
  'shared/database/system-scope-statement.ts':
    "D1's open-future-appointment COUNT only (issue #100 item 3): swaps the CALLER'S transaction to a literal `system` scope for the one callback and restores the four previous settings straight after (finally); no argument chooses the scope",
  'shared/authz/hospital-context.service.ts': "the caller's own employment / admin assignment",
  'shared/authz/patient-scope.service.ts': "DR-05: the doctor's own employment and the patient's records",
  'shared/authz/permission-resolver.service.ts': "the caller's own standing",
  'shared/authz/phi-read-audit.interceptor.ts': "the reader's own tenant, for audit attribution",
  'shared/authz/tenant-context.resolver.ts': "the caller's own staffing, deciding the request context",
  // WS-B (identity Row-Level Security, F-02, uncommitted at the time of
  // writing): pre-authentication flows that read credentials before any
  // caller exists. Review at integration.
  'modules/auth/services/admin-bootstrap.service.ts': 'pre-authentication: first-administrator bootstrap',
  'modules/auth/services/admin-invitation.service.ts': 'pre-authentication: invitation acceptance / activation',
  'modules/auth/services/email-verification.service.ts': 'pre-authentication: email verification token',
  'modules/auth/services/login.service.ts': 'pre-authentication: credential check',
  'modules/platform-settings/services/api-key.service.ts':
    'pre-authentication: API-key lookup by prefix (api_keys is platform/system-only under D-02)',
  'modules/auth/services/password-recovery.service.ts': 'pre-authentication: password reset token',
  'modules/auth/services/refresh.service.ts': 'pre-authentication: refresh-token rotation',
  'modules/auth/services/registration.service.ts': 'pre-authentication: self-registration',
  'modules/auth/services/session.service.ts': 'session rows of the token holder',
  'modules/auth/services/sign-in-enrolment.service.ts':
    'pre-authentication: staff two-factor enrolment after the password check (#404)',
  'modules/auth/services/staff-two-factor.policy.ts':
    'audit row at start-up naming the configured start date; no request and no PHI (#404)',
  'modules/auth/services/step-up.service.ts': 'pre-authentication: second factor',
  'shared/jobs/job-runner.service.ts': 'platform maintenance jobs (no request, no caller input)',
  'shared/crypto/envelope-reencryption.service.ts':
    'key rotation, operator command only (`npm run crypto:reencrypt`; no route, no caller input beyond a mode and a page size): it must read every envelope of every hospital and account, or it would report a rotation finished that is not; it writes back the same values under another key',
  'shared/crypto/reencryption.lock.ts':
    'the write connection of that command, one dedicated session outside the Prisma pool: takes the same signed `system` context inside the transaction of each write, after checking the backend, so it ends with that write',
  'shared/crypto/index.ts': 'exports that lock to the two operator commands above and below; calls nothing',
  'shared/crypto/crypto.module.ts': 'provides that lock to them; calls nothing',
  'shared/database/patient-lab-order-status.ts':
    "#236: reads of the patient's lab-order view; the context `withContextOr` sets when DATABASE_TENANT_CONTEXT is off is one patient's, resolved from the session, and its type admits no other scope",
  'modules/patients/services/insurance-encryption.service.ts':
    '#410, operator command only (`npm run insurance:encrypt`; no route, no caller input beyond two flags and a page size): encrypts the insurance number of every row; returns counts and row ids, never a number',
  'cli/retention-dry-run.command.ts':
    "D-07 / ADR-058 retention DRY RUN, CLI only (`npm run retention:dry-run`; no HTTP route, no request, no caller input beyond a category name and run key): runs the SECURITY DEFINER `retention_dry_run` / `retention_dry_run_rows` under an explicit signed system scope so every hospital is counted. It reads only counts, timestamps and policy state (never a row's content), modifies no source or business row, has no execute mode (`retention_evaluations.mode` CHECK = 'dry_run'), and its only write is one append-only evaluation record; `--preview` writes nothing at all",
  'modules/patients/services/patient.service.ts': "the masked directory's reach, from the caller's tenant",
  'modules/patients/services/patient-account-link.service.ts':
    "account linking's reach (ADR-048): the caller's own hospital, from their staffing; the unlink transaction (R-04), keyed on the reached record and its account, deletes the account's personal AI threads",
  'modules/patients/repositories/patient-account-link.repository.ts':
    "D4: a yes/no on whether a patient ALREADY FOUND under the caller's own scope has a genuine clinical relationship at the caller's hospital (from their staffing); returns a boolean only",
  'modules/hospitals/repositories/patient-hospital.repository.ts':
    'the patient-facing hospital directory: active hospitals and their organisational names only (no PHI)',
  'modules/appointments/repositories/patient-booking.repository.ts':
    "patient booking (ADR-049): published slots and their doctor's employment (organisational rows, filtered to the slot or doctor named), a yes/no on whether a slot is held, the booked doctor's live appointment times across hospitals for the buffer check (times only), and the caller's own insurance against the hospital's coverage; the booking write itself runs in the slot's hospital scope; and D7's reschedule-request sweep (a platform job: lapsed or stale pending requests, compare-and-set on status)",
  'modules/appointments/services/appointment-oversight.service.ts': "the overseer's own hospital, from their staffing",
  'modules/appointments/repositories/appointment.repository.ts':
    "the scheduling conflict check's occupancy of one doctor across their hospitals: time off and live appointments in a window, times only (no reference to a row the caller cannot see); and (via `withSystemScopeStatement`, on the caller's own transaction) D1's open-future-appointment COUNT for one patient across hospitals (a number only), under the patient's advisory lock",
  'modules/appointments/services/hospital-timezone.ts':
    "D8: hospitals' IANA timezone and name (organisational, no PHI) for hospital ids taken from rows the caller already reaches, or for the authenticated doctor's own current employment",
  'modules/appointments/services/reschedule-request.service.ts':
    "D6: a reception caller's own hospital desk, resolved from their own staffing (TenantContextResolver)",
  'modules/doctors/repositories/availability.repository.ts':
    "D8: the authenticated doctor's own current employment's hospital timezone (no PHI)",
  // ADR-053 (D9): platform_settings, job_dead_letters and job_schedule_leases
  // now have Row-Level Security, so their readers choose `system` explicitly.
  'modules/appointments/services/clinic-timezone.ts':
    'ADR-053: the platform default timezone from platform_settings (platform configuration, no PHI), read by jobs with no request scope too',
  'shared/platform-policy/prisma-platform-policy.source.ts':
    'ADR-053: platform policy from platform_settings (platform configuration, no PHI), read on unauthenticated paths too (login, the maintenance guard)',
  'shared/jobs/prisma-dead-letter.store.ts':
    'ADR-053: job_dead_letters is platform operations data (no hospital data); a job runner records failures, a Platform Admin request already authorized by the route guard lists and replays',
  'shared/jobs/prisma-schedule-lease.store.ts':
    "ADR-053: job_schedule_leases is platform operations data (no hospital data): the scheduler's own lease rows",
  'modules/medical-records/repositories/record-issue.repository.ts':
    "ADR-053: the Hospital Admin record-issue queue reads record REFERENCE fields only (never content), every statement confined by an explicit record.hospitalId equal to the caller's own hospital, derived server-side (hospitalOf), never from the request",
  'modules/medical-records/services/record-issue.service.ts': "the reviewer's own hospital, from their staffing",
  'modules/administration/services/operations.service.ts': "the operator's own hospital, from their staffing",
  'modules/pharmacy/repositories/safety.repository.ts':
    "the safety screen's legacy (unattributed) allergies and prescriptions of a patient the prescriber already reaches (H2)",
  'modules/doctors/repositories/patient-doctor.repository.ts':
    "the patient-facing directory's public profile projection, filtered to doctors holding an active employment (L6)",
  'modules/doctors/repositories/admin-doctor.repository.ts': 'per-doctor counts only (patients, appointments) for the doctor directory',
  'modules/controlled-access/services/controlled-access.service.ts':
    'whether the target hospital holds the record a grant or request names (ids only), and its admins to notify',
  'modules/doctors/discovery/discovery.repository.ts':
    "authenticated patient discovery across hospitals: public columns only, and a published slot's occupancy as existence only (DSC-01)",
  'modules/messaging/repositories/conversation.repository.ts':
    "the caller's own staff affiliation, deciding which hospital a new thread belongs to (MSG-01)",
  'modules/messaging/repositories/care-team.repository.ts':
    'the live care team of a patient the caller was already resolved to or reached, and whether a care thread still has both parties; ids and public profile names only (#203)',
  'modules/hospitals/repositories/hospital-staffing.repository.ts':
    "revoking a departing user's own grants and requests inside the authorized staffing transaction, ending their care assignments at the hospital they leave, and clearing their unread counts; narrows access only (XH-03, #203, ADR-065)",
  'modules/patients/repositories/patient.repository.ts':
    'ending the care assignments, and clearing the unread counts of the care threads, of a patient removed in the same authorized transaction; returns only the ids of the participants (#203, ADR-065)',
  'modules/patients/repositories/treating-doctor.repository.ts':
    "for one patient at the caller's hospital: whether a critical laboratory result was ever there, which is not answered to the caller; ending an assignment that a past employment left behind, in the transaction that makes the doctor's new one as the caller; and clearing one doctor's unread counts of the care threads, in the transaction that ended the assignment as the caller; returns nothing else (ADR-065)",
};

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return entry === 'generated' ? [] : sources(path);
    return entry.endsWith('.ts') && !entry.endsWith('.spec.ts') ? [path] : [];
  });
}

const rel = (path: string): string => relative(SRC, path).split('\\').join('/');

/** Comments removed, so prose about the settings is not mistaken for code. */
function code(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

/** The module that defines the context, its barrel, and the boot probe (a signed `self` context, no data). */
const DEFINITIONS = new Set([
  'shared/database/tenant-context.ts',
  'shared/database/index.ts',
  'shared/database/prisma.service.ts',
  'shared/database/tenant-context.adapter.ts',
]);

/**
 * F-12: any *reference* to a scope-choosing function — a call, an import
 * (aliased or not), a re-export, a function value passed around — not only
 * the call syntax `runAsSystem(`.
 */
const SCOPE_CHOOSERS =
  /\b(runAsSystem|runAsSystemUntil|runAsSystemWithin|runWithTenantContext|setTenantContext|withSystemScopeStatement|systemTransactionStatement|withContextOr|ReencryptionLock)\b/;

/**
 * F-12: a context setting named in code. Only the context module writes
 * them (signed, D-01); the patient repository names the registration marker
 * in the one statement the adapter re-signs.
 */
const CONTEXT_SETTING = /['"`]app\.(scope|hospital_id|user_id|patient_id|registering_patient|ctx_sig)\b/;
const CONTEXT_SETTING_ALLOWED: Readonly<Record<string, string>> = {
  'shared/database/tenant-context.ts': 'defines and signs the context settings',
  'modules/patients/repositories/patient.repository.ts':
    'the registration marker (migration 20261124141000), re-signed by the adapter (F-08)',
  'shared/database/system-scope-statement.ts':
    "withSystemScopeStatement's literal `system` switch and its restore (issue #100 item 3); the adapter recognises exactly these two statements and replaces them with a signed context (system, then the transaction's opening context), D-01",
};
/** Setting any `app.*` setting by SQL, however it is quoted or built. */
const SETS_APP_SETTING = /set_config\s*\(\s*['"`]\s*app\.|\bSET\s+(LOCAL\s+|SESSION\s+)?"?app\./i;
const SETS_APP_SETTING_ALLOWED = [
  'modules/patients/repositories/patient.repository.ts',
  'shared/database/system-scope-statement.ts',
  'shared/database/tenant-context.ts',
];

/** The signing machinery stays inside the database module. */
const SIGNING = /\b(createContextSigner|contextSignature|contextSettingsOf|TENANT_SETTINGS_SQL|tenantSettings|contextForStatement)\b/;

describe('RLS scope selection (F-15, F-12)', () => {
  it('recognises every way of selecting a scope, raw SQL included', () => {
    for (const text of [
      'runAsSystem(() => x)',
      'runWithTenantContext(ctx, work)',
      'setTenantContext(ctx)',
      'withSystemScopeStatement(tx, () => x)',
      'systemTransactionStatement(env)',
      'prisma.withContextOr(context, work)',
      'constructor(private readonly lock: ReencryptionLock) {}',
      "SELECT set_config('app.scope', 'system', true)",
      'SELECT set_config("app.scope", $1, true)',
      "SET LOCAL app.scope = 'system'",
      'set app.scope to system',
    ]) {
      expect(SCOPE_CHOOSERS.test(text) || SETS_APP_SETTING.test(text), text).toBe(true);
    }
    expect(SETS_APP_SETTING.test("SELECT current_setting('app.scope', true)")).toBe(false);
  });

  it('chooses `system` or an explicit context only at reviewed call sites', () => {
    const found = sources(SRC)
      .filter((path) => !DEFINITIONS.has(rel(path)))
      .filter((path) => SCOPE_CHOOSERS.test(code(path)))
      .map(rel)
      .sort();

    expect(found).toEqual(Object.keys(REVIEWED).sort());
  });

  // Checked by `npm run typecheck`: a wider type makes this file fail to compile.
  it('lets withContextOr be given one patient and no other scope (#236)', () => {
    type Given = Awaited<ReturnType<Parameters<PrismaService['withContextOr']>[0]>>;
    expectTypeOf<Given>().toEqualTypeOf<{ readonly scope: 'patient'; readonly patientId: string } | undefined>();
  });

  it('names a tenant context setting only where the context is defined (F-12)', () => {
    const found = sources(SRC)
      .filter((path) => CONTEXT_SETTING.test(code(path)))
      .map(rel)
      .sort();

    expect(found).toEqual(Object.keys(CONTEXT_SETTING_ALLOWED).sort());
  });

  it('never sets an app.* setting from SQL outside the context module (F-12)', () => {
    const found = sources(SRC)
      .filter((path) => SETS_APP_SETTING.test(code(path)))
      .map(rel)
      .sort();

    expect(found).toEqual([...SETS_APP_SETTING_ALLOWED].sort());
  });

  it('keeps the context signing machinery inside shared/database (D-01)', () => {
    const found = sources(SRC)
      .filter((path) => !rel(path).startsWith('shared/database/'))
      .filter((path) => SIGNING.test(code(path)))
      .map(rel);

    expect(found).toEqual([]);
  });

  it('never builds a tenant context from request headers, query or body', () => {
    for (const path of sources(SRC)) {
      const text = readFileSync(path, 'utf8');
      if (!/\b(setTenantContext|runWithTenantContext)\(/.test(text)) continue;
      expect(text, path).not.toMatch(/req(uest)?\.(headers|query|body|params)\b[^;]*(scope|hospital)/i);
    }
  });

  // Negative controls: what the old call-syntax check let through (F-12).
  it.each([
    ["import { runAsSystem as asSystem } from '../database';", SCOPE_CHOOSERS],
    ['const f = runAsSystem; await f(() => work());', SCOPE_CHOOSERS],
    ["await tx.$executeRaw`SELECT set_config('app.scope', 'system', true)`;", CONTEXT_SETTING],
    ["await tx.$executeRawUnsafe(\"SELECT set_config( 'app.' || 'scope', 'system', true)\");", SETS_APP_SETTING],
    ['await tx.$executeRawUnsafe("SET LOCAL app.hospital_id = \'x\'");', SETS_APP_SETTING],
  ])('catches %s', (source, pattern) => {
    expect(pattern.test(source)).toBe(true);
  });
});
