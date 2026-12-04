import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NotificationRecipientRepository } from '../src/modules/notifications/repositories/notification-recipient.repository';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import {
  asJob,
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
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

type Resolver = {
  forAudience(
    audience: 'administrators',
    payload: Record<string, unknown>,
  ): Promise<readonly { userId: string }[]>;
};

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

afterAll(async () => {
  if (harness === undefined) return;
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
