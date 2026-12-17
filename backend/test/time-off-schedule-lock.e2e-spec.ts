import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AvailabilityRepository } from '../src/modules/doctors/repositories/availability.repository';
import { isLockNotGranted } from '../src/shared/database';
import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { defaultTestDatabaseUrl } from './support/test-database-guard';

/**
 * #76 (residual) — creating time off takes the doctor's schedule lock, the
 * `doctors` row lock patient booking and request approval take first.
 *
 * Without it a booking racing a brand-new block could land inside it: the
 * booking's time-off probe ran before the block committed. Holding the lock
 * from another connection must make the insert wait, and releasing it must
 * let the insert complete.
 */
let harness: AuthHarness;
let availability: AvailabilityRepository;
let doctorId = '';

const OWNER_URL = (process.env['DATABASE_URL'] ?? defaultTestDatabaseUrl()).replace(/\?.*$/, '');

beforeAll(async () => {
  harness = await createAuthHarness('time-off-schedule-lock');
  availability = asJob(harness.app.get(AvailabilityRepository));
  const email = testEmail('tosl-doctor');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email);
  doctorId = (
    await harness.prisma.doctor.findFirstOrThrow({ where: { user: { is: { email } } }, select: { id: true } })
  ).id;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.doctorTimeOff.deleteMany({ where: { doctorId } });
  await harness.reset();
  await harness.close();
});

describe('time off and the doctor schedule lock', () => {
  it('waits while the doctor row is locked, then inserts once the lock is released', async () => {
    const holder = new Client({ connectionString: OWNER_URL });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM doctors WHERE id = $1 FOR NO KEY UPDATE', [doctorId]);

      const startsAt = new Date(Date.now() + 7 * 24 * 3_600_000);
      let settled = false;
      const pending = availability
        .createTimeOff({
          doctorId,
          actorId: 'system',
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          kind: 'vacation',
          autoBehavior: 'block-new',
        })
        .finally(() => {
          settled = true;
        });

      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(settled).toBe(false);
      expect(await harness.prisma.doctorTimeOff.count({ where: { doctorId } })).toBe(0);

      await holder.query('COMMIT');
      const row = await pending;
      expect(row.startsAt.toISOString()).toBe(startsAt.toISOString());
      expect(await harness.prisma.doctorTimeOff.count({ where: { doctorId } })).toBe(1);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  });

  it('gives up after the lock timeout instead of hanging, and writes nothing (L1)', async () => {
    const holder = new Client({ connectionString: OWNER_URL });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM doctors WHERE id = $1 FOR NO KEY UPDATE', [doctorId]);
      const before = await harness.prisma.doctorTimeOff.count({ where: { doctorId } });

      const startsAt = new Date(Date.now() + 14 * 24 * 3_600_000);
      const outcome = await availability
        .createTimeOff({
          doctorId,
          actorId: 'system',
          startsAt,
          endsAt: new Date(startsAt.getTime() + 3_600_000),
          kind: 'vacation',
          autoBehavior: 'block-new',
        })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(isLockNotGranted(outcome)).toBe(true);
      expect(await harness.prisma.doctorTimeOff.count({ where: { doctorId } })).toBe(before);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  }, 30_000);
});
