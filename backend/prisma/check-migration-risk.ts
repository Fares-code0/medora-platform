/**
 * `npm run db:migration-risk [-- --all]` (#116): the migration risk gate.
 *
 * Checks every migration newer than `BASELINE` against the runbook §8 rules
 * (`prisma/migration-risk.ts`) and exits 1 when a HIGH finding has no review
 * header. `--all` reports on every migration, grandfathered ones included,
 * and never fails: a calibration view. Reads files only; no database.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { assessMigration, BASELINE, gatedMigrations } from './migration-risk';

const dir = resolve('prisma/migrations');
const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--all');
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}. Usage: db:migration-risk [--all]`);
  process.exit(2);
}
const all = args.includes('--all');

const names = readdirSync(dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const targets = all ? names : gatedMigrations(names);

let failed = 0;
for (const name of targets) {
  const assessment = assessMigration(name, readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
  if (assessment.findings.length === 0) continue;
  const status = assessment.passes ? (assessment.reviewed ? 'REVIEWED' : 'OK (medium only)') : 'FAIL';
  console.log(`${status.padEnd(16)} ${name}`);
  for (const f of assessment.findings) console.log(`    ${f.severity.toUpperCase().padEnd(6)} ${f.rule}: ${f.detail}`);
  if (!assessment.passes) {
    console.log(`    missing review header line(s): ${assessment.missingReview.map((k) => `-- ${k}:`).join(', ')}`);
    console.log('    see backend/docs/MIGRATION_RISK_POLICY.md');
    if (!all) failed += 1;
  }
}

console.log(
  all
    ? `Calibration over ${String(targets.length)} migrations (report only).`
    : `Migration risk gate: ${String(targets.length)} migration(s) newer than ${BASELINE} checked; ${String(failed)} failing.`,
);
process.exit(failed > 0 ? 1 : 0);
