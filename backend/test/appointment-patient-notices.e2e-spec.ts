import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  bookingDoctor,
  bookingPatient,
  bookSlot,
  type DoctorSession,
  futureAt,
  publishOne,
  useServer,
} from './support/booking-fixture';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';
import { body as mailBody, header } from './support/smtp-sink';
import { nextCode } from './support/totp';

/**
 * #449: what a patient really receives when staff act on their appointment,
 * followed from the request to the mail relay. The staff screens describe
 * exactly this, so a change here means changing their words too
 * (`oversight.cancel.notice`, `appointments.dialog.patientNotice`,
 * `timeOff.resolution.cancel.description` in the web catalogue).
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'apn';
const PASSWORD = 'Medora123!';
/** Staff text: it must reach no notification and no email. */
const REASON = 'Staff reason that no patient is sent';

let harness: AuthHarness;
let doctor: DoctorSession;
let receiving: DoctorSession;
let admin = '';
let records: PatientRecord[];
let used = 0;
let deliveryLock: DeliveryWorkerLock | undefined;

const post = (token: string, path: string, body: object) =>
  request(harness.server).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body);

/** A Hospital Admin of the fixture hospital, signed in with a second factor. */
async function hospitalAdmin(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const login = () =>
    request(harness.server).post('/api/v1/auth/login').send({ email, password: PASSWORD, rememberMe: false });
  const bootstrap = dataOf<{ accessToken: string }>(await login()).accessToken;
  const { secret } = dataOf<{ secret: string }>(await post(bootstrap, '/me/2fa/setup', { password: PASSWORD }));
  const code = () =>
    new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate();
  await post(bootstrap, '/me/2fa/enable', { code: code() });

  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const user = await harness.prisma.user.update({ where: { email }, data: { roleId: role.id }, select: { id: true } });
  await harness.prisma.hospitalRoleAssignment.create({
    data: { userId: user.id, hospitalId: await fixtureHospital(harness.prisma, 'a'), roleId: role.id },
  });
  await harness.prisma.doctor.deleteMany({ where: { user: { email } } });

  const { otpToken } = dataOf<{ otpToken: string }>(await login());
  return dataOf<{ accessToken: string }>(
    await request(harness.server).post('/api/v1/auth/otp/verify').send({ otpToken, code: nextCode(secret) }),
  ).accessToken;
}

interface Booked {
  readonly reference: string;
  readonly patientId: string;
  readonly userId: string;
  readonly email: string;
}

async function pendingRequest(): Promise<Booked> {
  const patientId = records[used]!.id;
  used += 1;
  const local = `${TAG}-p${String(used)}`;
  const patient = await bookingPatient(harness, local, patientId);
  const slotId = await publishOne(doctor, futureAt(20 + used, '09:00'));
  const booked = await bookSlot(patient, { slotId, reason: 'Check-up' });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  return { reference: dataOf<{ id: string }>(booked).id, patientId, userId: patient.userId, email: testEmail(local) };
}

/** Everything the outbox and the channel worker have to do. */
async function deliverAll(): Promise<void> {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
  const delivery = asJob(harness.app.get(NotificationDeliveryService));
  for (let round = 0; round < 60; round += 1) if ((await delivery.run()).claimed === 0) break;
}

const noticesOf = (one: Booked) =>
  harness.prisma.notification.findMany({
    where: { appointment: { publicId: one.reference }, recipientId: one.userId },
    select: { title: true, body: true, deliveries: { select: { channel: true, status: true, error: true } } },
  });

const mailTo = (one: Booked) => harness.sink.messages.filter((mail) => mail.recipients.includes(one.email));

const ACTIONS: Readonly<Record<string, { readonly title: string; readonly run: (reference: string) => request.Test }>> = {
  'the doctor declines the request': {
    title: 'Appointment request declined',
    run: (reference) =>
      post(doctor.token, `/appointments/${reference}/reject`, { reasonCategory: 'other', reason: REASON }),
  },
  'the doctor cancels': {
    title: 'Appointment cancelled',
    run: (reference) => post(doctor.token, `/appointments/${reference}/cancel`, { reason: REASON }),
  },
  'an administrator cancels': {
    title: 'Appointment cancelled by the clinic',
    run: (reference) =>
      post(admin, `/admin/appointments/${reference}/cancel-administratively`, {
        category: 'clinic-closure',
        reason: REASON,
      }),
  },
  'an administrator sends a reminder': {
    title: 'Reminder: your appointment needs attention',
    run: (reference) => post(admin, `/admin/appointments/${reference}/nudge`, { message: REASON }),
  },
  'an administrator reassigns': {
    title: 'Appointment reassigned',
    run: (reference) =>
      post(admin, `/admin/appointments/${reference}/reassign`, { doctorId: receiving.doctorId, reason: REASON }),
  },
};

beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('appointment-patient-notices');
  useServer(harness);
  doctor = await bookingDoctor(harness, 'apn-from', 'a');
  receiving = await bookingDoctor(harness, 'apn-to', 'a');
  await harness.prisma.doctor.updateMany({
    where: { id: { in: [doctor.doctorId, receiving.doctorId] } },
    data: { specialty: 'Cardiology' },
  });
  admin = await hospitalAdmin('apn-admin');
  records = await createPatientRecords(harness.prisma, TAG, Object.keys(ACTIONS).length * 2);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

describe.each(Object.entries(ACTIONS))('when %s', (_what, { title, run }) => {
  it('a patient with an account gets one in-app notice and one email, neither with the reason', async () => {
    const one = await pendingRequest();
    const response = await run(one.reference);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    // The answer comes before any notice exists: it cannot vouch for one.
    expect((await noticesOf(one)).filter((notice) => notice.title === title)).toEqual([]);

    await deliverAll();

    const mine = (await noticesOf(one)).filter((notice) => notice.title === title);
    expect(mine).toHaveLength(1);
    // The reference, and the time where the event carries it. Nothing else.
    expect(mine[0]?.body).toMatch(new RegExp(`^Appointment ${one.reference}( · Scheduled for \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d \\S+)?$`));
    const byChannel = Object.fromEntries(
      (mine[0]?.deliveries ?? []).map(({ channel, status, error }) => [channel, [status.toLowerCase(), error]]),
    );
    expect(byChannel).toEqual({
      IN_APP: ['delivered', null],
      EMAIL: ['sent', null],
      SMS: ['skipped', 'channel-off'],
      PUSH: ['skipped', 'no-provider'],
      DESKTOP: ['skipped', 'channel-off'],
    });

    const mail = mailTo(one).filter((message) => header(message, 'Subject') === title);
    expect(mail).toHaveLength(1);
    expect(mailBody(mail[0]!)).toContain(one.reference);
    expect(mailTo(one).some((message) => message.raw.includes(REASON))).toBe(false);
  });

  it('a patient without an account gets nothing, though the action succeeds', async () => {
    const one = await pendingRequest();
    await deliverAll();
    await harness.prisma.patient.update({ where: { id: one.patientId }, data: { userId: null } });
    harness.sink.clear();

    const response = await run(one.reference);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    await deliverAll();

    expect(await harness.prisma.notification.count({ where: { patientId: one.patientId, title, recipientId: one.userId } })).toBe(0);
    expect(mailTo(one)).toEqual([]);
  });
});
