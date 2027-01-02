import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NotificationRecipientRepository } from '../src/modules/notifications/repositories/notification-recipient.repository';
import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { BADGE_COUNTS, CacheService } from '../src/shared/cache';
import {
  asJob,
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { cleanupAdmins, makeHospital, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

/**
 * #56 / OD-07 — an administrator notification about one hospital's record
 * reaches that hospital's Hospital Admin(s) and the Platform Admins, never
 * another hospital's Hospital Admin.
 *
 * Before the fix `medical_record.issue_reported` used the platform-wide
 * `administrators` audience: every active admin of every hospital was told
 * about a record (by its `MR-…` reference) they could not open.
 */
let harness: AuthHarness;
let recipients: NotificationRecipientRepository;
let dispatch: NotificationDispatchService;
let delivery: NotificationDeliveryService;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';
let adminAToken = '';
let platformToken = '';
const TAG = 'NAA';
const RECORD = 'MR-TNAA1';
let lock: DeliveryWorkerLock | undefined;
let reopenedDoctorId = '';

type Resolver = {
  forAudience(
    audience: 'administrators',
    topic: string,
    payload: Record<string, unknown>,
  ): Promise<readonly { userId: string; hospitalId?: string }[]>;
};

// This file drains the outbox.
beforeAll(async () => {
  lock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

afterAll(async () => {
  await lock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('notification-admin-audience');
  recipients = asJob(harness.app.get(NotificationRecipientRepository));
  dispatch = asJob(harness.app.get(NotificationDispatchService));
  delivery = asJob(harness.app.get(NotificationDeliveryService));
  hospitalA = await makeHospital(harness, 'NAA A');
  hospitalB = await makeHospital(harness, 'NAA B');
  ({ userId: adminA, token: adminAToken } = await seedAdminToken(harness, 'naa-admin-a', { hospitalId: hospitalA }));
  adminB = (await seedAdminToken(harness, 'naa-admin-b', { hospitalId: hospitalB })).userId;
  ({ userId: platform, token: platformToken } = await seedAdminToken(harness, 'naa-platform', { platform: true }));

  // A real record at hospital A (L3): the audience is resolved from the row
  // itself, not from a mocked lookup.
  // A run killed before `afterAll` leaves the fixed reference behind.
  await harness.prisma.medicalRecord.deleteMany({ where: { publicId: RECORD } });
  const email = testEmail('naa-doctor');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalA);
  const [patient] = await createPatientRecords(harness.prisma, TAG, 1);
  await recordPatientAt(harness.prisma, patient!.id, hospitalA);
  const stamp = await clinicalStampFor(harness.prisma, doctorId, patient!.id);
  expect(stamp.hospitalId).toBe(hospitalA);
  await harness.prisma.medicalRecord.create({
    data: {
      ...stamp,
      publicId: RECORD,
      patientId: patient!.id,
      doctorId,
      visitDate: new Date(),
      visitType: 'Consultation',
      chiefComplaint: 'Fixture',
      historyOfPresentIllness: 'n/a',
      physicalExamination: 'n/a',
    },
  });
}, 120_000);

const issueEvents = { topic: 'medical_record.issue_reported', payload: { path: ['recordId'], equals: RECORD } };
const reopenedEvents = () => ({
  topic: 'doctor.verification_reopened',
  payload: { path: ['doctorId'], equals: reopenedDoctorId },
});

afterAll(async () => {
  if (harness === undefined) return;
  if (reopenedDoctorId !== '') await harness.prisma.domainEvent.deleteMany({ where: reopenedEvents() });
  await harness.prisma.domainEvent.deleteMany({ where: issueEvents });
  await harness.prisma.medicalRecord.deleteMany({ where: { publicId: RECORD } });
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('administrators for one hospital (OD-07)', () => {
  it("are that hospital's Hospital Admin and the Platform Admins, not another hospital's", async () => {
    const ids = await recipients.administratorsFor(hospitalA);
    expect(ids).toContain(adminA);
    expect(ids).toContain(platform);
    expect(ids).not.toContain(adminB);
  });

  it('are the Platform Admins only for a row with no hospital (legacy, #17)', async () => {
    const ids = await recipients.administratorsFor(null);
    expect(ids).toContain(platform);
    expect(ids).not.toContain(adminA);
    expect(ids).not.toContain(adminB);
  });
});

describe('the record-issue notification audience', () => {
  it("follows the record's hospital", async () => {
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', 'medical_record.issue_reported', {
      issueId: 'issue-1',
      recordId: RECORD,
    });
    const users = targets.map((target) => target.userId);

    expect(users).toContain(adminA);
    expect(users).toContain(platform);
    expect(users).not.toContain(adminB);
    // It is a notice of that hospital for who administers it. A Platform Admin
    // works at no hospital and could not read one that names it.
    expect(targets.find(({ userId }) => userId === adminA)?.hospitalId).toBe(hospitalA);
    expect(targets.find(({ userId }) => userId === platform)).not.toHaveProperty('hospitalId');
  });

  it('is read while its administrator is in office, and by a Platform Admin throughout', async () => {
    const { id: eventId } = await harness.prisma.domainEvent.create({
      data: {
        topic: issueEvents.topic,
        payload: { issueId: 'issue-2', recordId: RECORD },
        // The oldest event is claimed first, after any critical result. Other
        // files leave some of those behind: so a time limit, not a number of passes,
        // and one that leaves room for a second attempt (`OUTBOX_RETRY_DELAY_SECONDS`).
        createdAt: new Date(0),
      },
      select: { id: true },
    });
    const pending = { id: eventId, status: 'pending' };
    const giveUpAt = Date.now() + 45_000;
    while (Date.now() < giveUpAt && (await harness.prisma.domainEvent.count({ where: pending })) > 0) {
      const { claimed } = await dispatch.drain(1);
      if (claimed === 0) await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const notice = (recipientId: string) =>
      harness.prisma.notification.findFirstOrThrow({
        where: { recipientId, sourceEventId: eventId },
        select: { id: true, hospitalId: true, body: true },
      });
    const [hospitals, platforms] = [await notice(adminA), await notice(platform)];
    expect(hospitals).toMatchObject({ hospitalId: hospitalA, body: `Record ${RECORD}` });
    expect(platforms).toMatchObject({ hospitalId: null, body: `Record ${RECORD}` });

    const ask = async <T>(token: string, path: string) => {
      const response = await request(harness.server)
        .get(`/api/v1/notifications${path}`)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return dataOf<T>(response);
    };
    const shown = async (token: string) => ({
      feed: (await ask<{ items: { id: string }[] }>(token, '?pageSize=100')).items.map(({ id }) => id),
      unread: (await ask<{ notifications: number }>(token, '/badge-counts')).notifications,
    });
    const [before, platformBefore] = [await shown(adminAToken), await shown(platformToken)];
    expect(before.feed).toContain(hospitals.id);
    expect(platformBefore.feed).toContain(platforms.id);

    const office = { userId: adminA, hospitalId: hospitalA };
    await harness.prisma.hospitalRoleAssignment.updateMany({ where: office, data: { revokedAt: new Date() } });
    try {
      await harness.app.get(CacheService).invalidate(BADGE_COUNTS, [adminA]);
      const after = await shown(adminAToken);
      expect(after.feed).toEqual(before.feed.filter((id) => id !== hospitals.id));
      expect(after.unread).toBe(before.unread - 1);
      expect(await shown(platformToken)).toEqual(platformBefore);

      // Nor is an email sent that was still waiting. The Platform Admin's is.
      const email = (notificationId: string) =>
        harness.prisma.notificationDelivery.findFirstOrThrow({
          where: { notificationId, channel: 'EMAIL' },
          select: { status: true, error: true },
        });
      for (const { id } of [hospitals, platforms]) {
        for (let run = 0; run < 20 && (await email(id)).status === 'pending'; run += 1) await delivery.run();
      }
      expect(await email(hospitals.id)).toEqual({ status: 'skipped', error: 'left-hospital' });
      expect(await email(platforms.id)).toEqual({ status: 'sent', error: null });
    } finally {
      await harness.prisma.hospitalRoleAssignment.updateMany({ where: office, data: { revokedAt: null } });
    }
  }, 60_000);

  it('keeps the platform-wide audience for an event with no hospital anchor', async () => {
    // e.g. `doctor.verification_reopened`: no record, no hospital — unchanged.
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', 'medical_record.issue_reported', {
      doctorId: 'd-1',
    });
    const users = targets.map((target) => target.userId);

    expect(users).toEqual(expect.arrayContaining([adminA, adminB, platform]));
  });
});

describe('a doctor changes their licence number (API §3.2)', () => {
  it('records one event, and each administrator gets one notification for it', async () => {
    const email = testEmail('naa-licence');
    await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
    await markVerified(harness.prisma, email);
    // At a hospital, so the request runs in that hospital's scope, which does not see every administrator.
    reopenedDoctorId = (await makeClinicalDoctor(harness.prisma, email, hospitalA)).doctorId;
    const login = await request(harness.server)
      .post('/api/v1/auth/login')
      .send({ email, password: 'Medora123!', rememberMe: false });
    const changed = await request(harness.server)
      .patch('/api/v1/me/profile')
      .set('Authorization', `Bearer ${dataOf<{ accessToken: string }>(login).accessToken}`)
      .send({ licenseNumber: `REG-NAA-${String(Date.now())}` });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);

    const events = await harness.prisma.domainEvent.findMany({ where: reopenedEvents(), select: { id: true, payload: true } });
    expect(events).toEqual([{ id: expect.any(String) as string, payload: { doctorId: reopenedDoctorId } }]);
    while ((await dispatch.drain()).claimed > 0);
    for (const recipientId of [adminA, adminB, platform]) {
      expect(await harness.prisma.notification.count({ where: { recipientId, sourceEventId: events[0]!.id } })).toBe(1);
    }
  }, 60_000);
});
