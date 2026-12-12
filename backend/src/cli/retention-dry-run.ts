import 'reflect-metadata';
// #301: a crash is reported through the ADR-061 redaction, then exit 1.
import '../common/logging/install-process-crash';

import { EnvValidationError, loadDotenvFile, loadEnv } from '../config/env';

import { openRetentionDryRun, runRetentionDryRunCommand } from './retention-dry-run.command';

/**
 * `npm run retention:dry-run` — the NON-DESTRUCTIVE retention report (ADR-058).
 * Fires no schedules; runs from the build like the other commands.
 */
process.env['JOBS_ENABLED'] = 'false';
loadDotenvFile();
loadEnv();

runRetentionDryRunCommand(process.argv.slice(2), openRetentionDryRun, {
  log: (line) => {
    console.log(line);
  },
  error: (line) => {
    console.error(line);
  },
}).then(
  (code) => {
    process.exit(code);
  },
  (error: unknown) => {
    console.error(error instanceof EnvValidationError || error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
