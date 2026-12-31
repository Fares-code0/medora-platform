/**
 * Database performance guards (WS-E, database performance review 2026-11-28).
 *
 * Measured numbers live in the review report; these tests pin the *shape*
 * that made them, so a refactor cannot silently bring the slow form back:
 *
 * 1. `appointments_hospital_starts_idx (hospital_id, starts_at)` exists, is
 *    valid, and is the index the planner picks for the hospital-wide
 *    date-window counts (`AppointmentRepository.adminSummary` /
 *    `.platformCounts`). Migration 20261205160000.
 * 2. AI thread lists never aggregate the whole `ai_messages` table. Prisma's
 *    `_count: { messages }` compiles to `LEFT JOIN (SELECT conversation_id,
 *    COUNT(*) FROM ai_messages WHERE 1=1 GROUP BY …)`, whose cost grows with
 *    every message ever written (455 ms under RLS for 25 threads on the
 *    review dataset). The repositories now count only the listed threads.
 * 3. The dashboard asks for the author's signed notes of the last month first.
 *    Without a start date the planner does not use
 *    `record_notes_author_id_signed_at_idx` for an author with many notes
 *    (migration 20261231030300).
 *
 * Runs on the owner connection (`DATABASE_URL`); it reads and EXPLAINs only.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PrismaClient } from '../src/generated/prisma/client';
import { AiConversationRepository } from '../src/modules/ai/repositories/ai-conversation.repository';
import { PatientAiConversationRepository } from '../src/modules/ai/repositories/patient-ai-conversation.repository';
import { DashboardRepository } from '../src/modules/dashboard/repositories/dashboard.repository';
import type { PrismaService } from '../src/shared/database';
import { withSoftDelete } from '../src/shared/database/soft-delete';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';

const connect = () =>
  new PrismaClient({
    adapter: new PrismaPg({ connectionString: OWNER_URL }),
    log: [{ emit: 'event', level: 'query' }] as const,
  });

let client: ReturnType<typeof connect>;
let prisma: PrismaService;
const statements: string[] = [];

beforeAll(async () => {
  client = connect();
  client.$on('query', (event: { query: string }) => statements.push(event.query));
  prisma = Object.assign(client, { db: withSoftDelete(client) }) as unknown as PrismaService;
  await client.$connect();
});

afterAll(async () => {
  await client.$disconnect();
});

describe('appointments (hospital_id, starts_at)', () => {
  it('exists, is valid, and has exactly those key columns', async () => {
    const rows = await client.$queryRawUnsafe<{ valid: boolean; def: string }[]>(
      `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i WHERE i.indexrelid = to_regclass('public.appointments_hospital_starts_idx')`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.valid).toBe(true);
    expect(rows[0]?.def).toMatch(/\(hospital_id, starts_at\)$/);
  });

  it('serves the hospital date-window count (on a database with a realistic book)', async (context) => {
    // The plan is only meaningful with enough rows for statistics to tell the
    // hospital-prefixed indexes apart; on a near-empty CI database every one
    // of them is estimated at one row and the choice is a tie. The review
    // dataset (scripts in the WS-E report) has 425k appointments.
    const [busiest] = await client.$queryRawUnsafe<{ hospital_id: string; n: number }[]>(
      `SELECT hospital_id::text, count(*)::int AS n FROM appointments
        WHERE hospital_id IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
    );
    if (busiest === undefined || busiest.n < 10_000) return context.skip();
    const plan = await client.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN SELECT count(*) FROM appointments
        WHERE hospital_id = '${busiest.hospital_id}'::uuid
          AND starts_at >= now() - interval '7 days' AND starts_at < now() AND deleted_at IS NULL`,
    );
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('appointments_hospital_starts_idx');
  });
});

describe('AI thread lists count only the listed threads', () => {
  const WHOLE_TABLE_AGGREGATE = /FROM "public"\."ai_messages" WHERE 1=1 GROUP BY/;
  const owner = '00000000-0000-4000-8000-00000000a1a1';

  it('doctor threads: no whole-table ai_messages aggregate, at most two statements', async () => {
    statements.length = 0;
    await new AiConversationRepository(prisma).list({ ownerId: owner, hospitalId: owner }, {});
    expect(statements.some((sql) => WHOLE_TABLE_AGGREGATE.test(sql))).toBe(false);
    expect(statements.length).toBeLessThanOrEqual(2);
  });

  it('patient threads: no whole-table ai_messages aggregate, at most two statements', async () => {
    statements.length = 0;
    await new PatientAiConversationRepository(prisma).list(owner);
    expect(statements.some((sql) => WHOLE_TABLE_AGGREGATE.test(sql))).toBe(false);
    expect(statements.length).toBeLessThanOrEqual(2);
  });
});

describe('the dashboard’s signed notes', () => {
  it('are asked for from a start date first, then without one', async () => {
    statements.length = 0;
    const nobody = '00000000-0000-4000-8000-00000000a1a2';
    await new DashboardRepository(prisma).recentActivity(nobody, nobody, 8);
    const notes = statements.filter((sql) => sql.includes('FROM "public"."record_notes"'));
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/"signed_at" >= \$\d/);
    expect(notes[1]).not.toMatch(/"signed_at" >=/);
  });
});
