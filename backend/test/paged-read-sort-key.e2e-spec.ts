import { describe, expect, it, vi } from 'vitest';

import { DirectoryRepository } from '../src/modules/administration/repositories/directory.repository';
import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import { PatientAppointmentRepository } from '../src/modules/appointments/repositories/patient-appointment.repository';
import { PublishedSlotRepository } from '../src/modules/appointments/repositories/published-slot.repository';
import { AccountSecurityRepository } from '../src/modules/auth/repositories/account-security.repository';
import { AdminDoctorRepository } from '../src/modules/doctors/repositories/admin-doctor.repository';
import { PatientDoctorRepository } from '../src/modules/doctors/repositories/patient-doctor.repository';
import { LabOrderRepository } from '../src/modules/labs/repositories/lab-order.repository';
import { LabTestRepository } from '../src/modules/labs/repositories/lab-test.repository';
import { RecordRepository } from '../src/modules/medical-records/repositories/record.repository';
import { ConversationRepository } from '../src/modules/messaging/repositories/conversation.repository';
import { MessageRepository } from '../src/modules/messaging/repositories/message.repository';
import { OversightRepository } from '../src/modules/messaging/repositories/oversight.repository';
import { NotificationRepository } from '../src/modules/notifications/repositories/notification.repository';
import { PatientTabsRepository } from '../src/modules/patients/repositories/patient-tabs.repository';
import { PatientRepository } from '../src/modules/patients/repositories/patient.repository';
import { PrescriptionRepository } from '../src/modules/pharmacy/repositories/prescription.repository';
import { AccountRepository } from '../src/modules/users/repositories/account.repository';
import { PlatformUserRepository } from '../src/modules/users/repositories/platform-user.repository';
import type { CacheService } from '../src/shared/cache';
import type { PrismaService } from '../src/shared/database';
import type { OutboxPort } from '../src/shared/outbox';

/**
 * Every paged read ends its sort on a unique key (#538).
 *
 * The sort each repository really hands to Prisma is captured, for every
 * `sort` value it accepts, and its primary keys are pinned next to the last
 * one: a tie-breaker must not change what a list is sorted by. No database is
 * used. `stable-page-order.e2e-spec.ts` shows the effect on real pages.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const PAGE = { page: 2, pageSize: 20 } as const;
const CHART = { patientId: ID, hospitalId: ID, hospitalMedicalRecordId: ID };
const NULLS_LAST = { sort: 'desc', nulls: 'last' };

type Sort = Record<string, unknown>;

/** A Prisma stand-in that answers every read with nothing and keeps its `orderBy`. */
function recorder() {
  const sorts: unknown[] = [];
  const model = {
    findMany: vi.fn((args: { orderBy: unknown }) => {
      sorts.push(args.orderBy);
      return Promise.resolve([]);
    }),
    count: vi.fn(() => Promise.resolve(0)),
  };
  // Both forms of a transaction: a list of reads, or work on a client.
  const db: object = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === '$transaction'
          ? (work: Promise<unknown>[] | ((tx: object) => Promise<unknown>)) =>
              typeof work === 'function' ? work(db) : Promise.all(work)
          : name === '$queryRaw'
            ? () => Promise.resolve([])
            : model,
    },
  );
  const prisma = { db, $queryRaw: () => Promise.resolve([]) } as unknown as PrismaService;
  return { prisma, sorts };
}

const cache = {} as CacheService;
const outbox = {} as OutboxPort;

type Case = readonly [name: string, read: (prisma: PrismaService) => Promise<unknown>, primary: Sort[]];

const CASES: readonly Case[] = [
  ['chart history', (p) => new PatientTabsRepository(p).history(CHART, 2, 20), [{ occurredOn: 'desc' }]],
  ['chart notes', (p) => new PatientTabsRepository(p).notes(CHART, 2, 20), [{ authoredAt: 'desc' }]],
  ['chart vitals', (p) => new PatientTabsRepository(p).vitals(CHART, 2, 20), [{ recordedAt: 'desc' }]],
  [
    'chart medications',
    (p) => new PatientTabsRepository(p).medications(CHART, 2, 20),
    [{ status: 'asc' }, { startDate: 'desc' }],
  ],
  ['chart documents', (p) => new PatientTabsRepository(p).documents(CHART, 2, 20), [{ uploadedAt: 'desc' }]],
  ['chart appointments', (p) => new PatientTabsRepository(p).appointments(CHART, 2, 20), [{ startsAt: 'desc' }]],
  ...(
    [
      ['name:asc', { fullName: 'asc' }],
      ['name:desc', { fullName: 'desc' }],
      ['lastVisit:desc', { lastVisitAt: NULLS_LAST }],
      ['lastVisit:asc', { lastVisitAt: { sort: 'asc', nulls: 'last' } }],
      ['registered:desc', { registeredAt: 'desc' }],
    ] as const
  ).map(
    ([sort, primary]): Case => [
      `patients ${sort}`,
      (p) => new PatientRepository(p).list({ doctorId: ID, hospitalId: ID }, { ...PAGE, sort }),
      [primary],
    ],
  ),
  ...(['asc', 'desc'] as const).flatMap((direction): Case[] => [
    [
      `medical records ${direction}`,
      (p) =>
        new RecordRepository(p, cache).list(
          { doctorId: ID, hospitalId: ID },
          { ...PAGE, sort: `visitDate:${direction}` },
        ),
      [{ visitDate: direction }],
    ],
    [
      `own appointments ${direction}`,
      (p) => new PatientAppointmentRepository(p).listOwn('PT-1', { ...PAGE, sort: `startsAt:${direction}` }),
      [{ startsAt: direction }],
    ],
    [
      `doctor's book ${direction}`,
      (p) =>
        new AppointmentRepository(p, outbox).list(ID, {
          ...PAGE,
          sort: `startsAt:${direction}`,
          paginate: true,
        }),
      [{ startsAt: direction }],
    ],
    [
      `appointment oversight ${direction}`,
      (p) =>
        new AppointmentRepository(p, outbox).oversightList({
          ...PAGE,
          hospitalId: ID,
          sort: `startsAt:${direction}`,
        }),
      [{ startsAt: direction }],
    ],
    [
      `prescriptions ${direction}`,
      (p) => new PrescriptionRepository(p).list(ID, { ...PAGE, sort: `createdAt:${direction}` }),
      [{ createdAt: direction }],
    ],
  ]),
  [
    'published slots',
    (p) =>
      new PublishedSlotRepository(p, outbox).listOwn({
        ...PAGE,
        doctorId: ID,
        hospitalId: ID,
        from: undefined,
        to: undefined,
        status: undefined,
        now: new Date(),
      }),
    [{ startsAt: 'asc' }],
  ],
  ['staff', (p) => new DirectoryRepository(p).listStaff(2, 20), [{ name: 'asc' }]],
  ['own activity', (p) => new AccountRepository(p).activity(ID, PAGE), [{ occurredAt: 'desc' }]],
  ['platform users', (p) => new PlatformUserRepository(p).list(PAGE), [{ createdAt: 'desc' }]],
  ['login history', (p) => new AccountSecurityRepository(p).loginHistory(ID, 2, 20), [{ occurredAt: 'desc' }]],
  ...(
    [
      ['name:asc', { fullName: 'asc' }],
      ['name:desc', { fullName: 'desc' }],
      ['joined:asc', { createdAt: 'asc' }],
      ['joined:desc', { createdAt: 'desc' }],
      ['rating:desc', { ratingAvg: NULLS_LAST }],
    ] as const
  ).map(
    ([sort, primary]): Case => [
      `administered doctors ${sort}`,
      (p) => new AdminDoctorRepository(p).list({ ...PAGE, sort }),
      [primary],
    ],
  ),
  ...(
    [
      ['name:asc', { fullName: 'asc' }],
      ['name:desc', { fullName: 'desc' }],
      ['rating:desc', { ratingAvg: NULLS_LAST }],
    ] as const
  ).map(
    ([sort, primary]): Case => [
      `doctor search ${sort}`,
      (p) => new PatientDoctorRepository(p).search({ ...PAGE, sort }),
      [primary],
    ],
  ),
  [
    'notifications',
    (p) => new NotificationRepository(p, cache).feed(ID, { ...PAGE, status: 'active' }),
    [{ pinned: 'desc' }, { createdAt: 'desc' }],
  ],
  ['a thread', (p) => new MessageRepository(p, cache).thread(ID, { before: ID, pageSize: 20 }), [{ sentAt: 'desc' }]],
  ['message search', (p) => new MessageRepository(p, cache).search({ userId: ID, hospitalId: ID, careHospitalId: null }, 'q', 2, 20), [{ sentAt: 'desc' }]],
  ['overseen conversations', (p) => new OversightRepository(p).listConversations(2, 20, { userId: ID, hospitalId: ID, careHospitalId: null }), [{ lastActivityAt: 'desc' }]],
  ['message flags', (p) => new OversightRepository(p).listFlags(undefined, 2, 20), [{ createdAt: 'desc' }]],
  ['lab tests', (p) => new LabTestRepository(p).list(PAGE), [{ category: 'asc' }, { name: 'asc' }]],
  ...(
    [
      ['requestedAt:asc', [{ requestedAt: 'asc' }]],
      ['requestedAt:desc', [{ requestedAt: 'desc' }]],
      ['priority:desc', [{ priority: 'desc' }, { requestedAt: 'asc' }]],
    ] as const
  ).map(
    ([sort, primary]): Case => [
      `lab orders ${sort}`,
      (p) => new LabOrderRepository(p).list({ doctorId: ID, hospitalId: ID }, { ...PAGE, sort }),
      [...primary],
    ],
  ),
];

describe('paged reads end their sort on a unique key (#538)', () => {
  it.each(CASES)('%s', async (_name, read, primary) => {
    const { prisma, sorts } = recorder();
    await read(prisma);
    expect(sorts).toEqual([[...primary, { id: 'asc' }]]);
  });

  it("the caller's conversations, whose rows are unique by conversation", async () => {
    // This page is one SQL statement, so its text is what is captured.
    const statements: string[] = [];
    const $queryRaw = vi.fn((strings: TemplateStringsArray) => {
      statements.push(strings.join('?').replace(/\s+/g, ' '));
      return Promise.resolve([{ ids: [], totalItems: 0 }]);
    });
    const prisma = { $queryRaw } as unknown as PrismaService;
    await new ConversationRepository(prisma, cache).list({ userId: ID, hospitalId: ID, careHospitalId: null }, { ...PAGE, folder: 'inbox' });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('SELECT c.id, p.pinned, c.last_activity_at');
    expect(statements[0]).toContain('ORDER BY pinned DESC, last_activity_at DESC, id LIMIT ? OFFSET ?');
  });
});
