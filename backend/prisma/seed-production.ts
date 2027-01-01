import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';

import { describeCliFailure } from '../src/cli/cli-failure';
import { databaseScriptConnection } from '../src/config/database-tls';
import { assertScriptRedisTls } from '../src/config/service-tls';
import { PrismaClient } from '../src/generated/prisma/client';

import { describeBust, invalidateReferenceCache } from './seed/cache-bust';
import { seedProduction } from './seed/production';

/**
 * `npm run db:seed:production` — the reference data a production database
 * needs, and no demo data and no account (`seed/production.ts`).
 *
 * `npm run db:seed` still refuses `APP_ENV=production`, deliberately: it
 * carries the demo layer. This is the separate, explicit entry point for a
 * live database. Safe to rerun; it only creates what is missing.
 */

const connectionString = process.env['DATABASE_URL'];

if (connectionString === undefined || connectionString.length === 0) {
  throw new Error('DATABASE_URL is not set');
}

// The application's TLS policy (#395): refuses here, before connecting, when it is not met.
const tls = databaseScriptConnection(process.env, connectionString);
// And for the Redis connection of the cache invalidation, before any write (#341).
assertScriptRedisTls(process.env);
const prisma = new PrismaClient({ adapter: new PrismaPg({ ...tls, options: '-c TimeZone=UTC', application_name: 'medora-seed' }) });

let connected = false;

async function run(): Promise<void> {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`; // the first query is what opens the connection
  connected = true;
  const counts = await seedProduction(prisma);
  const summary = Object.entries(counts)
    .map(([table, count]) => `${table} ${String(count)}`)
    .join(' · ');
  console.info(`Production reference data in place — ${summary}. No account was created.`);

  // RM M31.1 — the reference caches, after the writes have committed.
  console.info(describeBust(await invalidateReferenceCache()));
}

run()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    // Before the connection there is no row to quote, and the operator needs the
    // TLS reason. After it, described: a database error can quote the row (#301).
    console.error('Production seed failed:', connected ? describeCliFailure(error) : error);
    await prisma.$disconnect();
    process.exit(1);
  });
