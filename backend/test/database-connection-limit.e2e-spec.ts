/**
 * #57 — the server refuses a connection (SQLSTATE 53300).
 *
 * A runtime role with a CONNECTION LIMIT is how the database itself enforces a
 * connection budget. When the application's pools exceed it, PostgreSQL refuses
 * the login; the application must treat that like an exhausted pool (a
 * retryable 503, ADR-057), not as an unknown error (500).
 */
import { randomUUID } from 'node:crypto';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { isDatabaseBusy, PrismaService } from '../src/shared/database';
import { CONNECTION_FACTS_SQL, type ConnectionFacts, connectionFindings } from '../src/shared/database/boot-checks';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const LIMIT = 2;
const POOL = 4;
const role = `medora_limit_${randomUUID().slice(0, 8)}`;

let owner: Client;
let prisma: PrismaService;

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  await owner.query(`CREATE ROLE ${role} LOGIN PASSWORD 'limit' CONNECTION LIMIT ${String(LIMIT)}`);
  const url = new URL(OWNER_URL);
  url.username = role;
  url.password = 'limit';
  prisma = new PrismaService(
    new ConfigService({ ...loadEnv(), DATABASE_URL: url.toString(), DATABASE_POOL_MAX: POOL, DATABASE_TENANT_CONTEXT: false }),
  );
});

afterAll(async () => {
  await prisma?.$disconnect();
  await owner?.query(`DROP ROLE IF EXISTS ${role}`);
  await owner?.end();
});

const hold = () => prisma.$queryRawUnsafe('SELECT 1 AS held FROM pg_sleep(0.5)');

/** The failures when every connection of the pool is wanted at once. */
async function refusals(work: () => Promise<unknown>): Promise<unknown[]> {
  const settled = await Promise.allSettled(Array.from({ length: POOL }, work));
  return settled.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
}

describe('a role at its CONNECTION LIMIT', () => {
  it.each([
    ['a raw query', hold],
    ['an interactive transaction', () => prisma.$transaction(async (tx) => tx.$queryRawUnsafe('SELECT 1 AS held FROM pg_sleep(0.5)'))],
  ])('%s that gets no connection is "busy", not an unknown error', async (_case, work) => {
    const failures = await refusals(work);
    expect(failures.length).toBeGreaterThan(0);
    for (const failure of failures) {
      expect(String(failure)).toContain('too many connections for role');
      expect(isDatabaseBusy(failure)).toBe(true);
    }
  });

  it('is what the boot check warns about, read from the real catalog', async () => {
    const [facts] = await prisma.$queryRawUnsafe<ConnectionFacts[]>(CONNECTION_FACTS_SQL);
    expect(facts).toMatchObject({ roleLimit: LIMIT, databaseLimit: -1 });
    expect(facts?.reservedConnections).toBeGreaterThan(0);
    expect(connectionFindings(facts!, POOL).map((f) => f.message).join()).toContain(`exceeds the ${String(LIMIT)} connection(s)`);
    expect(connectionFindings(facts!, LIMIT)).toEqual([]);
  });
});
