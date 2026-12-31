import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NotificationRecipientRepository } from '../src/modules/notifications/repositories/notification-recipient.repository';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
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
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';
const TAG = 'NAA';
const RECORD = 'MR-TNAA1';
let lock: DeliveryWorkerLock | undefined;
let reopenedDoctorId = '';

type Resolver = {
  forAudience(
    audience: 'administrators',
    payload: Record<string, unknown>,
  ): Promise<readonly { userId: string }[]>;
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
  hospitalA = await makeHospital(harness, 'NAA A');
  hospitalB = await makeHospital(harness, 'NAA B');
  adminA = (await seedAdminToken(harness, 'naa-admin-a', { hospitalId: hospitalA })).userId;
  adminB = (await seedAdminToken(harness, 'naa-admin-b', { hospitalId: hospitalB })).userId;
  platform = (await seedAdminToken(harness, 'naa-platform', { platform: true })).userId;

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

const reopenedEvents = () => ({
  topic: 'doctor.verification_reopened',
  payload: { path: ['doctorId'], equals: reopenedDoctorId },
});

afterAll(async () => {
  if (harness === undefined) return;
  if (reopenedDoctorId !== '') await harness.prisma.domainEvent.deleteMany({ where: reopenedEvents() });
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
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', {
      issueId: 'issue-1',
      recordId: RECORD,
    });
    const users = targets.map((target) => target.userId);

    expect(users).toContain(adminA);
    expect(users).toContain(platform);
    expect(users).not.toContain(adminB);
  });

  it('keeps the platform-wide audience for an event with no hospital anchor', async () => {
    // e.g. `doctor.verification_reopened`: no record, no hospital — unchanged.
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', {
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
