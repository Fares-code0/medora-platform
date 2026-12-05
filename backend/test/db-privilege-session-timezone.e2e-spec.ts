/**
 * Every application database session runs in UTC (prisma.service.ts
 * `SESSION_OPTIONS`; WS-G root-cause analysis).
 *
 * `@prisma/adapter-pg` sends a timestamptz as an offset-less UTC wall-clock
 * string, which PostgreSQL reads in the SESSION TimeZone. On a server whose
 * TimeZone is not UTC, a row written through the application was stored
 * shifted by the offset — invisible in JavaScript (the read shifts back) but
 * wrong in absolute time and in every comparison with now() made inside the
 * database (grant expiry, content grants, triggers, partition routing).
 *
 * The negative control is real on a non-UTC server (the disposable cluster
 * runs Europe/Bucharest): a PrismaPg adapter without the option stores the
 * instant shifted. On a UTC server both agree and the control is skipped.
 */

import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/shared/database';

const OWNER_URL = (process.env['DATABASE_URL'] ?? '').replace(/\?.*$/, '');
const INSTANT = new Date('2026-07-15T12:34:56.789Z'); // summer: the largest offset where DST applies

let raw: Client;
let serverTimeZone = 'UTC';
const created: string[] = [];

async function storedEpochMs(id: string): Promise<number> {
  const row = await raw.query<{ ms: string }>(
    'SELECT (extract(epoch FROM created_at) * 1000)::bigint::text AS ms FROM hospitals WHERE id = $1',
    [id],
  );
  return Number(row.rows[0]?.ms);
}

async function writeThrough(client: PrismaClient): Promise<string> {
  const id = randomUUID();
  created.push(id);
  await client.hospital.create({
    data: { id, publicId: `hsp_tz_${id.slice(0, 8)}`, name: `TZ probe ${id.slice(0, 8)}`, createdAt: INSTANT },
  });
  return id;
}

beforeAll(async () => {
  raw = new Client({ connectionString: OWNER_URL });
  await raw.connect();
  // The server's own default, before any role setting: a fresh superuser-free view.
  serverTimeZone = (await raw.query<{ tz: string }>("SELECT current_setting('TimeZone') AS tz")).rows[0]?.tz ?? 'UTC';
});

afterAll(async () => {
  if (created.length > 0) await raw.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [created]);
  await raw.end();
});

describe('application sessions run in UTC', () => {
  it('stores a timestamptz written through the application at its absolute instant', async () => {
    const prisma = new PrismaService(new ConfigService(loadEnv()));
    await prisma.$connect();
    try {
      const session = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
      expect(session[0]?.tz).toBe('UTC');
      const id = await writeThrough(prisma);
      expect(await storedEpochMs(id)).toBe(INSTANT.getTime());
    } finally {
      await prisma.$disconnect();
    }
  });

  it('negative control: without the option a non-UTC server shifts the instant', async (context) => {
    const offsetMs = Number(
      (
        await raw.query<{ s: string }>('SELECT extract(timezone FROM $1::timestamptz)::text AS s', [INSTANT.toISOString()])
      ).rows[0]?.s ?? '0',
    ) * 1000;
    if (offsetMs === 0) {
      context.skip(`server TimeZone ${serverTimeZone} is UTC on this date; the shift cannot be observed`);
      return;
    }
    const bare = new PrismaClient({ adapter: new PrismaPg({ connectionString: OWNER_URL }) });
    await bare.$connect();
    try {
      const id = await writeThrough(bare);
      expect(await storedEpochMs(id)).toBe(INSTANT.getTime() - offsetMs);
    } finally {
      await bare.$disconnect();
    }
  });
});
