import { Client } from 'pg';
import { z } from 'zod';

import {
  type DatabaseConnectionTls,
  databaseScriptConnection,
} from '../../src/config/database-tls';
import { assertScriptRedisTls } from '../../src/config/service-tls';
import type { Prisma } from '../../src/generated/prisma/client';

/**
 * The guards of `npm run db:seed:staging` (#494), in the order they run:
 *
 * 1. **Environment.** `APP_ENV` must be exactly `staging`. Unset, unknown and
 *    `production` refuse. `NODE_ENV` does not decide: the staging container
 *    runs the production image, so `NODE_ENV=production` with
 *    `APP_ENV=staging` is legitimate, and `NODE_ENV=production` alone refuses
 *    because `APP_ENV` is then unset.
 * 2. **TLS**, by the rule every script follows (#395, #341).
 * 3. **Confirmation.** The operator names the database as `host:port/name`,
 *    and it must be the one the DRIVER will connect to. node-postgres prefers
 *    the URL's `host`/`port` parameters and falls back to PGHOST/PGPORT, so
 *    the text of the URL is not evidence (#398).
 * 4. **The database itself** (`assertSyntheticDatabase`), inside the seed's
 *    transaction and before its first write: a wrong `DATABASE_URL` under
 *    `APP_ENV=staging` passes 1 to 3, and only the rows can say so.
 *
 * No message carries a connection string or an email address.
 */
export class StagingSeedRefused extends Error {
  override readonly name = 'StagingSeedRefused';
}

/** Every row the seed owns is recognisable by one of these, which the application never generates. */
export const STAGING_HOSPITAL_PREFIX = 'hosp_staging_';
export const STAGING_USER_PREFIX = 'usr_staging_';
export const STAGING_TESTER_PREFIX = `${STAGING_USER_PREFIX}t_`;
export const STAGING_MRN_PREFIX = 'STG-';

export interface StagingSeedArgs {
  readonly confirmDatabase: string | undefined;
  readonly testersFile: string | undefined;
  readonly acceptTesterRows: boolean;
  readonly removeTester: string | undefined;
}

export const STAGING_SEED_USAGE = [
  'Usage: npm run db:seed:staging -- --confirm-database <host>:<port>/<database> [options]',
  '  --testers-file <path>    one tester email address per line (# starts a comment)',
  '  --accept-tester-rows     continue although people have added records of their own since the first run',
  `  --remove-tester <id>     delete one tester account (${STAGING_TESTER_PREFIX}…) and its patient data; seeds nothing`,
].join('\n');

export function parseStagingSeedArgs(argv: readonly string[]): StagingSeedArgs {
  const values = new Map<string, string>();
  let acceptTesterRows = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? '';
    if (flag === '--accept-tester-rows') {
      acceptTesterRows = true;
    } else if (['--confirm-database', '--testers-file', '--remove-tester'].includes(flag)) {
      const value = argv[index + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new StagingSeedRefused(`${flag} needs a value.\n${STAGING_SEED_USAGE}`);
      }
      values.set(flag, value);
      index += 1;
    } else {
      // The argument is not echoed: it may be an address given to the wrong flag.
      throw new StagingSeedRefused(
        `Unknown argument at position ${String(index + 1)}.\n${STAGING_SEED_USAGE}`,
      );
    }
  }
  if (values.has('--remove-tester') && values.has('--testers-file')) {
    throw new StagingSeedRefused('--remove-tester and --testers-file cannot be used together.');
  }
  return {
    confirmDatabase: values.get('--confirm-database'),
    testersFile: values.get('--testers-file'),
    acceptTesterRows,
    removeTester: values.get('--remove-tester'),
  };
}

export interface StagingConnection {
  readonly connection: DatabaseConnectionTls;
  /** The database name the driver will ask for. */
  readonly database: string;
}

/** Guards 1 to 3. Opens no connection. */
export function assertStagingSeedTarget(
  env: NodeJS.ProcessEnv,
  confirmDatabase: string | undefined,
): StagingConnection {
  if (env['APP_ENV'] !== 'staging') {
    throw new StagingSeedRefused('Refusing the staging seed: APP_ENV must be exactly "staging".');
  }
  const url = env['DATABASE_URL'];
  if (url === undefined || url === '') {
    throw new StagingSeedRefused('Refusing the staging seed: DATABASE_URL is not set.');
  }
  const connection = databaseScriptConnection(env, url);
  // The seed writes nothing that is cached, so it opens no Redis connection. It still
  // refuses what the other seeds refuse, so they agree on which environment is acceptable.
  assertScriptRedisTls(env);

  if (confirmDatabase === undefined) {
    throw new StagingSeedRefused(
      `Refusing the staging seed: name the target with --confirm-database.\n${STAGING_SEED_USAGE}`,
    );
  }
  // Constructing a Client resolves the target and opens no connection.
  const target = new Client(connection);
  const database = target.database ?? '';
  if (confirmDatabase !== `${target.host}:${String(target.port)}/${database}`) {
    throw new StagingSeedRefused(
      'Refusing the staging seed: --confirm-database is not the database this command would connect to. ' +
        'Check DATABASE_URL (its host and port parameters win) and PGHOST/PGPORT.',
    );
  }
  return { connection, database };
}

const emailSchema = z.string().email().max(254);

/** The addresses of a testers file, with their line numbers: messages name the line, never the address. */
export function parseTesterEmails(
  text: string,
): readonly { readonly line: number; readonly email: string }[] {
  const testers: { line: number; email: string }[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const email = raw.replace(/#.*$/, '').trim();
    if (email === '') continue;
    const line = index + 1;
    if (!emailSchema.safeParse(email).success) {
      throw new StagingSeedRefused(`Testers file, line ${String(line)}: not an email address.`);
    }
    if (seen.has(email.toLowerCase())) {
      throw new StagingSeedRefused(
        `Testers file, line ${String(line)}: the address is listed twice.`,
      );
    }
    seen.add(email.toLowerCase());
    testers.push({ line, email });
  }
  if (testers.length === 0) throw new StagingSeedRefused('The testers file lists no address.');
  return testers;
}

interface DatabaseFacts {
  readonly seeded: boolean;
  readonly hospitals: number;
  readonly patients: number;
  readonly users: number;
  readonly administrators: number;
  readonly staff: number;
}

/**
 * Guard 4. Counts what this seed did not create. Reference data and one
 * administrator (`admin:bootstrap`) are expected; any other hospital, patient,
 * account or staff member means the database may hold real people.
 *
 * On a database this seed has never written, that is always a refusal. After
 * the first run, testers legitimately register and add records through the
 * application, so the operator may continue with `--accept-tester-rows`; the
 * default is still to stop.
 *
 * Row-Level Security would hide rows and make every count zero, so a
 * connection it applies to (the application's runtime role) is refused.
 */
export async function assertSyntheticDatabase(
  tx: Prisma.TransactionClient,
  options: { readonly database: string; readonly acceptTesterRows: boolean },
): Promise<void> {
  // On its own: under Row-Level Security the counts below fail or lie.
  const [session] = await tx.$queryRaw<{ database: string; filtered: boolean }[]>`
    SELECT current_database()::text AS database, bool_or(row_security_active(t::regclass)) AS filtered
      FROM unnest(ARRAY['public.hospitals', 'public.patients', 'public.users', 'public.staff_members']) t`;
  if (session === undefined || session.database !== options.database) {
    throw new StagingSeedRefused(
      'Refusing the staging seed: the server connected this session to another database.',
    );
  }
  if (session.filtered) {
    throw new StagingSeedRefused(
      'Refusing the staging seed: Row-Level Security applies to this connection, so it cannot see what the database ' +
        'holds. Connect as the owner role, as for migrations.',
    );
  }

  const like = (prefix: string): string => `${prefix.replaceAll('_', '\\_')}%`;
  const [facts] = await tx.$queryRaw<DatabaseFacts[]>`
    SELECT EXISTS (SELECT 1 FROM hospitals WHERE public_id LIKE ${like(STAGING_HOSPITAL_PREFIX)}) AS seeded,
           (SELECT count(*) FROM hospitals WHERE public_id NOT LIKE ${like(STAGING_HOSPITAL_PREFIX)})::int AS hospitals,
           (SELECT count(*) FROM patients WHERE mrn NOT LIKE ${like(STAGING_MRN_PREFIX)})::int AS patients,
           (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id
             WHERE r.code <> 'admin' AND u.public_id NOT LIKE ${like(STAGING_USER_PREFIX)})::int AS users,
           (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'admin')::int AS administrators,
           (SELECT count(*) FROM staff_members)::int AS staff`;
  if (facts === undefined) throw new Error('The staging seed could not inspect the database.');

  const found = [
    ['hospitals', facts.hospitals],
    ['patients', facts.patients],
    ['accounts', facts.users],
    ['administrators beyond the first', Math.max(0, facts.administrators - 1)],
    ['staff members', facts.staff],
  ] as const;
  const foreign = found
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${what}: ${String(count)}`);
  if (foreign.length === 0) return;
  if (!facts.seeded) {
    throw new StagingSeedRefused(
      `Refusing the staging seed: the database holds data this seed did not create (${foreign.join(', ')}). ` +
        'The first run needs a database with reference data and at most the first administrator.',
    );
  }
  if (!options.acceptTesterRows) {
    throw new StagingSeedRefused(
      `Refusing the staging seed: records were added since the first run (${foreign.join(', ')}). ` +
        'If testers created all of them, rerun with --accept-tester-rows.',
    );
  }
}
