import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { countOpenFutureAppointments } from '../src/modules/appointments/repositories/appointment.repository';
import { MAX_OPEN_FUTURE_APPOINTMENTS } from '../src/modules/appointments/services/patient-appointment.policy';
import { isPoolExhausted, PrismaService, runAsSystem, runWithTenantContext } from '../src/shared/database';

import { type AuthHarness, createAuthHarness, dataOf, errorBody } from './support/auth-app';
import {
  bookingDoctor,
  bookingPatient,
  bookSlot,
  type DoctorSession,
  futureAt,
  type PatientSession,
  publishOne,
  useServer,
} from './support/booking-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * Issue #100 item 3 — the open-appointment count runs on the booking
 * transaction's OWN connection, under a `system` scope set for that one
 * statement and restored straight after.
 *
 * - the cap still counts across hospitals and refuses the sixth booking;
 * - the transaction's settings are the request's again after the count, and
 *   the count did not widen the next statement;
 * - with a pool of ONE connection the count succeeds, where a count on a
 *   second connection (the old shape) cannot.
 *
 * Runs in both modes: owner connection (tenant context off) and, under
 * `npm run test:e2e:runtime-role`, the restricted role with RLS enforced.
 */
vi.setConfig({ testTimeout: 120_000 });

let harness: AuthHarness;
let doctorA: DoctorSession; // hospital a
let doctorC: DoctorSession; // hospital b
let records: PatientRecord[];
let patient: PatientSession;
const TAG = 'xconn';
const MAX = MAX_OPEN_FUTURE_APPOINTMENTS;
let day = 60;

const runtimeUrl = ((): string | undefined => {
  const url = process.env['E2E_RUNTIME_DATABASE_URL'];
  if (url === undefined || url === '') return undefined;
  const owner = new URL(loadEnv().DATABASE_URL);
  const runtime = new URL(url);
  return runtime.host === owner.host && runtime.pathname === owner.pathname ? url : undefined;
})();

beforeAll(async () => {
  harness = await createAuthHarness('appointment-open-cap-connection');
  useServer(harness);
  doctorA = await bookingDoctor(harness, 'capc-a', 'a');
  doctorC = await bookingDoctor(harness, 'capc-c', 'b');
  records = await createPatientRecords(harness.prisma, TAG, 2);
  patient = await bookingPatient(harness, 'capc-p1', records[0]!.id);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

function book(doctor: DoctorSession, hour: number): Promise<request.Response> {
  day += 1;
  return publishOne(doctor, futureAt(day, `${String(hour).padStart(2, '0')}:00`)).then((slotId) =>
    bookSlot(patient, { slotId, reason: 'Check-up' }),
  );
}

interface Settings {
  scope: string;
  hospital_id: string;
  user_id: string;
  patient_id: string;
}

const SETTINGS_SQL = `SELECT coalesce(current_setting('app.scope', true), '') AS scope,
  coalesce(current_setting('app.hospital_id', true), '') AS hospital_id,
  coalesce(current_setting('app.user_id', true), '') AS user_id,
  coalesce(current_setting('app.patient_id', true), '') AS patient_id`;

describe('the cap through the booking endpoint', () => {
  it('counts across hospitals and refuses the sixth with 409 appointment_limit_reached', async () => {
    for (let i = 0; i < MAX - 2; i += 1) {
      const response = await book(doctorA, 8 + i);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(dataOf<{ id: string }>(response).id).toBeTruthy();
    }
    for (let i = 0; i < 2; i += 1) {
      const response = await book(doctorC, 8 + i);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
    }

    for (const doctor of [doctorA, doctorC]) {
      const sixth = await book(doctor, 20);
      expect(sixth.status, JSON.stringify(sixth.body)).toBe(409);
      expect(errorBody(sixth).code).toBe('appointment_limit_reached');
    }
  });
});

describe('the count inside a transaction', () => {
  const hospitalScope = (): Parameters<typeof runWithTenantContext>[0] => ({
    scope: 'hospital',
    hospitalId: doctorA.hospitalId,
    userId: patient.userId,
    patientId: records[0]!.id,
  });

  it('counts every hospital, then leaves the transaction on the request scope', async () => {
    const prisma = harness.app.get(PrismaService);
    const owned = await harness.prisma.appointment.count({
      where: { patientId: records[0]!.id, deletedAt: null, startsAt: { gt: new Date() } },
    });
    expect(owned).toBe(MAX);

    const seen = await runWithTenantContext(hospitalScope(), () =>
      prisma.$transaction(async (tx) => {
        const before = (await tx.$queryRawUnsafe<Settings[]>(SETTINGS_SQL))[0]!;
        const count = await countOpenFutureAppointments(tx, records[0]!.id);
        const after = (await tx.$queryRawUnsafe<Settings[]>(SETTINGS_SQL))[0]!;
        // A statement AFTER the count must not see the widened scope.
        const inScope = await tx.appointment.count({ where: { patientId: records[0]!.id, deletedAt: null } });
        return { before, count, after, inScope };
      }),
    );

    expect(seen.count).toBe(MAX);
    expect(seen.after).toEqual(seen.before);
    if (runtimeUrl !== undefined) {
      expect(seen.before.scope).toBe('hospital');
      expect(seen.after).toEqual({
        scope: 'hospital',
        hospital_id: doctorA.hospitalId,
        user_id: patient.userId,
        patient_id: records[0]!.id,
      });
      // RLS on: the hospital scope still sees only its own hospital's rows.
      expect(seen.inScope).toBeLessThan(MAX);
    }
  });

  it('a failed count leaves the transaction usable on the request scope after a rollback to a savepoint', async () => {
    const prisma = harness.app.get(PrismaService);
    const result = await runWithTenantContext(hospitalScope(), () =>
      prisma.$transaction(async (tx) => {
        const before = (await tx.$queryRawUnsafe<Settings[]>(SETTINGS_SQL))[0]!;
        await tx.$executeRawUnsafe('SAVEPOINT s');
        // The failure aborts the transaction; the savepoint rollback (not the helper's restore, which
        // cannot run on an aborted transaction) is what puts the settings back. The helper's own
        // restore-on-error is covered by its unit tests.
        await expect(countOpenFutureAppointments(tx, 'not-a-uuid')).rejects.toThrow();
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT s');
        const after = (await tx.$queryRawUnsafe<Settings[]>(SETTINGS_SQL))[0]!;
        return { before, after };
      }),
    );
    expect(result.after).toEqual(result.before);
  });
});

describe('a client that is not in a transaction', () => {
  it('is refused instead of silently undercounting', async () => {
    const prisma = harness.app.get(PrismaService);
    await expect(countOpenFutureAppointments(prisma, records[0]!.id)).rejects.toThrow('needs an open transaction');
  });
});

describe('no second connection', () => {
  async function poolOfOne(): Promise<PrismaService> {
    const env = {
      ...loadEnv(),
      DATABASE_POOL_MAX: 1,
      DATABASE_CONNECTION_TIMEOUT_MS: 1_500,
      ...(runtimeUrl === undefined ? {} : { DATABASE_URL: runtimeUrl, DATABASE_TENANT_CONTEXT: true }),
    };
    const prisma = new PrismaService(new ConfigService(env));
    await prisma.$connect();
    return prisma;
  }

  it('counts on the transaction connection with a pool of one', async () => {
    const prisma = await poolOfOne();
    try {
      const count = await runWithTenantContext(
        { scope: 'hospital', hospitalId: doctorA.hospitalId, userId: patient.userId, patientId: records[0]!.id },
        () =>
          prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT 1`;
            return await countOpenFutureAppointments(tx, records[0]!.id);
          }),
      );
      expect(count).toBe(MAX);
    } finally {
      await prisma.$disconnect();
    }
  });

  it('control: a count on a second connection (the old shape) cannot be served by a pool of one', async () => {
    const prisma = await poolOfOne();
    try {
      const failure = await prisma
        .$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          return await runAsSystem(async () => await prisma.appointment.count({ where: { patientId: records[0]!.id } }));
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(isPoolExhausted(failure), String(failure)).toBe(true);
    } finally {
      await prisma.$disconnect();
    }
  });
});
