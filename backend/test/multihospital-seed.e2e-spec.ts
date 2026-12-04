import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigModule } from '../src/config';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { DatabaseModule, PrismaService } from '../src/shared/database';
import {
  LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS,
  MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS,
  seedMultiHospital,
} from '../prisma/seed/multihospital';

/**
 * The multi-hospital seed's appointments carry canonical `APT-<digits>`
 * handles (the clients refuse anything else), the rows' relationships are
 * intact, and re-running the seed — including on a database seeded with the
 * legacy `APT-MH-…` ids — never duplicates an appointment.
 *
 * Every case runs the seed on a transaction that is always rolled back, so
 * the shared test database never holds the multi-hospital rows. Needs
 * `seedDemo` to have run (the fictional patients are its rows).
 */
class Rollback extends Error {}

const CLIENT_APPOINTMENT_ID = /^APT-\d{1,12}$/;
const canonicalIds = Object.values(MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS);
const legacyIds = Object.values(LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS);

describe('seedMultiHospital appointment ids', () => {
  let prisma: PrismaService;
  const saved = {
    appEnv: process.env['APP_ENV'],
    disposable: process.env['MEDORA_DISPOSABLE_DB'],
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, DatabaseModule],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    // The seed's own guard: development + disposable marker + loopback medora_test.
    process.env['APP_ENV'] = 'development';
    process.env['MEDORA_DISPOSABLE_DB'] = 'true';
  });

  afterAll(async () => {
    if (saved.appEnv === undefined) delete process.env['APP_ENV'];
    else process.env['APP_ENV'] = saved.appEnv;
    if (saved.disposable === undefined) delete process.env['MEDORA_DISPOSABLE_DB'];
    else process.env['MEDORA_DISPOSABLE_DB'] = saved.disposable;
    await prisma.$disconnect();
  });

  async function inRolledBackTransaction(
    body: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await expect(
      prisma.$transaction(
        async (tx) => {
          await body(tx);
          throw new Rollback();
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBeInstanceOf(Rollback);
  }

  const seed = (tx: Prisma.TransactionClient): Promise<Record<string, number>> =>
    seedMultiHospital(tx as unknown as PrismaClient);

  it('seeds canonical, unique ids with intact relationships', async () => {
    await inRolledBackTransaction(async (tx) => {
      await seed(tx);
      const rows = await tx.appointment.findMany({
        where: { publicId: { in: canonicalIds } },
        include: {
          publishedSlot: true,
          hospitalMedicalRecord: true,
          hospitalDepartment: true,
          doctorEmployment: true,
        },
      });
      expect(rows.map((row) => row.publicId).sort()).toEqual([...canonicalIds].sort());
      expect(new Set(rows.map((row) => row.hospitalId)).size).toBe(rows.length);
      for (const row of rows) {
        expect(row.publicId).toMatch(CLIENT_APPOINTMENT_ID);
        expect(row.hospitalDepartment?.hospitalId).toBe(row.hospitalId);
        expect(row.doctorEmployment?.hospitalId).toBe(row.hospitalId);
        expect(row.publishedSlot?.id).toBe(row.publishedSlotId);
        expect(row.hospitalMedicalRecord?.patientId).toBe(row.patientId);
      }
      expect(await tx.appointment.count({ where: { publicId: { startsWith: 'APT-MH' } } })).toBe(0);
    });
  });

  it('is idempotent on re-run', async () => {
    await inRolledBackTransaction(async (tx) => {
      await seed(tx);
      const second = await seed(tx);
      expect(second['appointments']).toBe(0);
      expect(await tx.appointment.count({ where: { publicId: { in: canonicalIds } } })).toBe(2);
    });
  });

  it('renames rows seeded with the legacy ids in place instead of duplicating', async () => {
    await inRolledBackTransaction(async (tx) => {
      await seed(tx);
      const before = await tx.appointment.findMany({
        where: { publicId: { in: canonicalIds } },
        select: { id: true, publicId: true },
      });
      // Put the database back in the pre-change state.
      await tx.appointment.update({
        where: { publicId: MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS.northstar },
        data: { publicId: LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS.northstar },
      });
      await tx.appointment.update({
        where: { publicId: MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS.harborview },
        data: { publicId: LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS.harborview },
      });
      expect(legacyIds.every((id) => !CLIENT_APPOINTMENT_ID.test(id))).toBe(true);

      const rerun = await seed(tx);
      expect(rerun['appointments']).toBe(0);
      const after = await tx.appointment.findMany({
        where: { publicId: { in: [...canonicalIds, ...legacyIds] } },
        select: { id: true, publicId: true },
      });
      expect(after.map((r) => r.publicId).sort()).toEqual([...canonicalIds].sort());
      expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    });
  });
});
