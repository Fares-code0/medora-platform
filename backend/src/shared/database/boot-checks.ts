/**
 * Boot-time database readiness checks for **staging** (ADR-056).
 *
 * Production and staging share the runtime-role and signed-context checks
 * (`runtime-role.check.ts`). The checks here are staging-only: production's
 * boot behaviour is deliberately unchanged. Everything is a pure function
 * over facts the service reads, so the decisions are unit-testable without
 * a database. No function returns a connection string, a key or a value of
 * any setting other than the ones named in the messages.
 */

/** PostgreSQL 16 is the supported floor (`server_version_num`). */
export const MIN_SERVER_VERSION_NUM = 160_000;
/** PostgreSQL 19 is the dev/test/staging target (ADR-052 / PG19 plan). */
export const TARGET_SERVER_VERSION_NUM = 190_000;

export interface DatabaseFacts {
  /** `current_setting('server_version_num')::int`, e.g. 190000. */
  readonly serverVersionNum: number;
  /** The session `TimeZone` the pool opened with. */
  readonly timeZone: string;
}

export const DATABASE_FACTS_SQL = `
  SELECT current_setting('server_version_num')::int AS "serverVersionNum",
         current_setting('TimeZone') AS "timeZone"`;

export interface BootFinding {
  readonly level: 'refuse' | 'warn';
  readonly message: string;
}

/** Version and timezone expectations; `refuse` stops the boot. */
export function databaseFindings(facts: DatabaseFacts): BootFinding[] {
  const out: BootFinding[] = [];
  const major = Math.floor(facts.serverVersionNum / 10_000);
  if (facts.serverVersionNum < MIN_SERVER_VERSION_NUM) {
    out.push({ level: 'refuse', message: `PostgreSQL ${String(major)} is below the supported minimum (16)` });
  } else if (facts.serverVersionNum < TARGET_SERVER_VERSION_NUM) {
    out.push({
      level: 'warn',
      message: `PostgreSQL ${String(major)} is supported but below the staging target (19)`,
    });
  }
  // The pool pins TimeZone=UTC (SESSION_OPTIONS); anything else means a
  // pooler or role setting overrode it and every instant would be shifted.
  if (facts.timeZone.toUpperCase() !== 'UTC' && facts.timeZone !== 'Etc/UTC') {
    out.push({
      level: 'refuse',
      message: `the application session TimeZone is "${facts.timeZone}", not UTC — a role, database or pooler setting overrides the pinned startup option`,
    });
  }
  return out;
}

export interface MigrationFacts {
  /** `_prisma_migrations` exists. */
  readonly tablePresent: boolean;
  /** Rows started but never finished, and not marked rolled back. */
  readonly unfinished: number;
  /** Rows marked rolled back and not re-applied. */
  readonly rolledBack: number;
  readonly applied: number;
}

export const MIGRATION_FACTS_SQL = `
  SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS "tablePresent"`;

export const MIGRATION_COUNTS_SQL = `
  SELECT count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS unfinished,
         count(*) FILTER (WHERE rolled_back_at IS NOT NULL
                            AND NOT EXISTS (SELECT 1 FROM public._prisma_migrations n
                                             WHERE n.migration_name = m.migration_name
                                               AND n.finished_at IS NOT NULL))::int AS "rolledBack",
         count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS applied
    FROM public._prisma_migrations m`;

/**
 * A database whose last `migrate deploy` failed half-way (or that was never
 * migrated) is not ready. Whether *newer* migrations exist than the ones
 * applied cannot be known here — the image ships no `prisma/` — so pending
 * migrations are a deploy-pipeline check (`prisma migrate status`).
 */
export function migrationFindings(facts: MigrationFacts): BootFinding[] {
  if (!facts.tablePresent || facts.applied === 0) {
    return [{ level: 'refuse', message: 'no applied migrations were found (_prisma_migrations is missing or empty) — run prisma migrate deploy' }];
  }
  const out: BootFinding[] = [];
  if (facts.unfinished > 0) {
    out.push({ level: 'refuse', message: `${String(facts.unfinished)} migration(s) started and never finished — resolve with prisma migrate resolve` });
  }
  if (facts.rolledBack > 0) {
    out.push({ level: 'refuse', message: `${String(facts.rolledBack)} migration(s) are marked rolled back and not re-applied` });
  }
  return out;
}

// Demo credentials are NOT probed here: `users` and `user_credentials` are
// bound by Row-Level Security, so the runtime role (which staging now
// requires) sees zero rows with no tenant context and the probe would pass
// vacuously. The demo credential layer is development-only in the seed
// itself (`demoCredentialsPermitted`); an owner-side check belongs in the
// ops scripts (ADR-056, limitations).

/** Joins refusals into one secret-free message; undefined when nothing refuses. */
export function refusalMessage(findings: readonly BootFinding[]): string | undefined {
  const refusals = findings.filter((f) => f.level === 'refuse').map((f) => f.message);
  return refusals.length === 0 ? undefined : `Staging boot checks failed: ${refusals.join('; ')}`;
}
