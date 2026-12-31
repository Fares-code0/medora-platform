import 'reflect-metadata';
// #301: a crash is reported through the ADR-061 redaction, then exit 1.
import '../common/logging/install-process-crash';

import { maskLoggedText } from '../common/logging/redaction';
import { loadDotenvFile, loadEnv } from '../config/env';

import { openAuditRetention, parseRetentionArgs, runAuditRetentionCommand } from './audit-retention.command';
import { describeCliFailure, finishCli } from './cli-failure';

/**
 * `npm run audit:retention` — audit partition retention under the audit
 * maintenance role (security remediation H1).
 *
 * The application runtime role may not drop audit partitions: the drop
 * function refuses it (migration 20261125100000) and the in-app sweep only
 * keeps future months ready, reporting expired months as `deferred`. This
 * operator-scheduled command is the legitimate retention path. It connects
 * with `AUDIT_MAINTENANCE_DATABASE_URL` — a login in the
 * `medora_audit_maintenance` group (prisma/roles/provision-audit-
 * maintenance-role.sql) — never with the application's DATABASE_URL, boots
 * only `AuditRetentionCliModule` (no session, user or clinical module), and
 * refuses to run unless the database itself says that connection is
 * entitled. The window is the administrator's `retention.auditLogDays`.
 *
 * Runs from the **build** (`node dist/cli/audit-retention.js`), as the other
 * commands do: Nest's injector needs the decorator metadata `tsc` emits.
 */
// Fires no schedules; keeps the production jobs-topology guard (#138) from
// refusing this command under a production shell environment.
process.env['JOBS_ENABLED'] = 'false';
// ADR-057: this process kind in pg_stat_activity (before the env is read).
process.env['DATABASE_APPLICATION_NAME'] = 'medora-audit-retention';
loadDotenvFile();
loadEnv();

// `npm run audit:retention -- --dry-run` (#118): reports, changes nothing.
let options: ReturnType<typeof parseRetentionArgs>;
try {
  options = parseRetentionArgs(process.argv.slice(2));
} catch (error) {
  // The usage line as written, masked: it quotes what the operator typed.
  console.error(error instanceof Error ? maskLoggedText(error.message) : describeCliFailure(error));
  process.exit(1);
}

void finishCli(
  runAuditRetentionCommand(
    process.env['AUDIT_MAINTENANCE_DATABASE_URL'],
    openAuditRetention,
    {
      log: (line) => {
        console.log(line);
      },
      error: (line) => {
        console.error(line);
      },
    },
    new Date(),
    options,
  ),
);
