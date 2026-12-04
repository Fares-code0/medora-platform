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

import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../..');

const REVIEWED: Readonly<Record<string, string>> = {
  'shared/database/system-scope-statement.ts':
    "D1's open-future-appointment COUNT only (issue #100 item 3): swaps the CALLER'S transaction to a literal `system` scope for the one callback and restores the four previous settings straight after (finally); no argument chooses the scope",
  'shared/authz/hospital-context.service.ts': "the caller's own employment / admin assignment",
  'shared/authz/patient-scope.service.ts': "DR-05: the doctor's own employment and the patient's records",
  'shared/authz/permission-resolver.service.ts': "the caller's own standing",
  'shared/authz/phi-read-audit.interceptor.ts': "the reader's own tenant, for audit attribution",
  'shared/authz/tenant-context.resolver.ts': "the caller's own staffing, deciding the request context",
  'shared/jobs/job-runner.service.ts': 'platform maintenance jobs (no request, no caller input)',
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
  'modules/hospitals/repositories/hospital-staffing.repository.ts':
    "revoking a departing user's own grants and requests inside the authorized staffing transaction; narrows access only (XH-03)",
};

/**
 * A raw write of `app.scope` is a scope selection too — and one the
 * helper-name pattern below would not see — so it is matched as well.
 */
const SELECTS_SCOPE =
  /\b(runAsSystem|runWithTenantContext|setTenantContext|withSystemScopeStatement)\(|set_config\(\s*['"]app\.scope['"]|\bSET\s+(LOCAL\s+)?app\.scope\b/i;

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return entry === 'generated' ? [] : sources(path);
    return entry.endsWith('.ts') && !entry.endsWith('.spec.ts') ? [path] : [];
  });
}

describe('RLS scope selection (F-15)', () => {
  it('recognises every way of selecting a scope, raw SQL included', () => {
    for (const text of [
      'runAsSystem(() => x)',
      'runWithTenantContext(ctx, work)',
      'setTenantContext(ctx)',
      'withSystemScopeStatement(tx, () => x)',
      "SELECT set_config('app.scope', 'system', true)",
      'SELECT set_config("app.scope", $1, true)',
      "SET LOCAL app.scope = 'system'",
      'set app.scope to system',
    ]) {
      expect(SELECTS_SCOPE.test(text), text).toBe(true);
    }
    for (const text of ["SELECT current_setting('app.scope', true)", "set_config('app.hospital_id', $1, true)"]) {
      expect(SELECTS_SCOPE.test(text), text).toBe(false);
    }
  });

  it('chooses `system` or an explicit context only at reviewed call sites', () => {
    const found = sources(SRC)
      .filter((path) => !path.endsWith('shared/database/tenant-context.ts') && !path.endsWith('shared/database/index.ts'))
      .filter((path) => SELECTS_SCOPE.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path).split('\\').join('/'))
      .sort();

    expect(found).toEqual(Object.keys(REVIEWED).sort());
  });

  it('never builds a tenant context from request headers, query or body', () => {
    for (const path of sources(SRC)) {
      const text = readFileSync(path, 'utf8');
      if (!/\b(setTenantContext|runWithTenantContext)\(/.test(text)) continue;
      expect(text, path).not.toMatch(/req(uest)?\.(headers|query|body|params)\b[^;]*(scope|hospital)/i);
    }
  });
});
