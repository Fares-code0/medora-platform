import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

import { asJob, type AuthHarness, createAuthHarness, dataOf, fixtureHospital } from './support/auth-app';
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

/**
 * #480, owner decisions of 2026-12-28: quiet hours follow the hospital's
 * clock, and an email raised in them is queued until they end.
 *
 * The hospital is in Cairo, two or three hours ahead of UTC, and the window is
 * one hour either side of *now* there: in UTC the same window is not open, so
 * a server that read UTC would send at once and fail the first test.
 *
 * "Sent" is read from the row and from the SMTP server of the harness, which
 * stands for a relay. It says nothing about a real mailbox.
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'nqh';
const ZONE = 'Africa/Cairo';
const HOUR = 3_600_000;

let harness: AuthHarness;
let doctor: DoctorSession;
let doctorUserId = '';
let records: PatientRecord[];
let used = 0;
let deliveryLock: DeliveryWorkerLock | undefined;

/** The `time` column value of the wall clock in Cairo at `at`. */
function cairoTime(at: Date): Date {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(at)
    .split(':')
    .map(Number);
  return new Date(Date.UTC(1970, 0, 1, hour, minute));
}

async function quietNowInCairo(overrides: Record<string, boolean> = {}): Promise<void> {
  const now = Date.now();
  await harness.prisma.notificationPreference.create({
    data: {
      userId: doctorUserId,
      quietHoursEnabled: true,
      quietFrom: cairoTime(new Date(now - HOUR)),
      quietTo: cairoTime(new Date(now + HOUR)),
      ...overrides,
    },
  });
}

/** A booking, which the doctor is told about; returns the notice's deliveries. */
async function bookedNotice(): Promise<string> {
  const record = records[used]!;
  used += 1;
  const patient = await bookingPatient(harness, `nqh-p${String(used)}`, record.id);
  const slotId = await publishOne(doctor, futureAt(220 + used, '09:00'));
  const response = await bookSlot(patient, { slotId, reason: 'Check-up' });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const reference = dataOf<{ id: string }>(response).id;

  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
  const notice = await harness.prisma.notification.findFirstOrThrow({
    where: { recipientId: doctorUserId, appointment: { publicId: reference } },
    select: { id: true },
  });
  return notice.id;
}

/** A held email, written directly: these tests are about its release only. */
async function heldNotice(): Promise<string> {
  const { id } = await harness.prisma.notification.create({
    data: {
      recipientId: doctorUserId,
      title: 'Held probe',
      body: 'Reference APT-1',
      category: 'APPOINTMENTS',
      kind: 'UPDATE',
      sender: 'Medora',
      deliveries: { create: { channel: 'EMAIL', status: 'pending', error: 'quiet-hours' } },
    },
    select: { id: true },
  });
  return id;
}

const emailOf = (notificationId: string) =>
  harness.prisma.notificationDelivery.findFirstOrThrow({
    where: { notificationId, channel: 'EMAIL' },
    select: { status: true, error: true, attempts: true },
  });
const inbox = () => harness.sink.messages.filter((message) => message.recipients.includes(doctor.email));
const worker = () => asJob(harness.app.get(NotificationDeliveryService));
async function deliver(): Promise<void> {
  for (let round = 0; round < 60; round += 1) if ((await worker().run()).claimed === 0) break;
}
const HELD = { status: 'pending', error: 'quiet-hours', attempts: 0 };

beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('notification-quiet-hours');
  useServer(harness);
  const hospitalId = await fixtureHospital(harness.prisma, 'nqh');
  await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { timezone: ZONE } });
  doctor = await bookingDoctor(harness, 'nqh-doc', 'nqh');
  const user = await harness.prisma.user.findUniqueOrThrow({
    where: { email: doctor.email },
    select: { id: true },
  });
  doctorUserId = user.id;
  records = await createPatientRecords(harness.prisma, TAG, 4);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

beforeEach(async () => {
  await harness.prisma.notificationPreference.deleteMany({ where: { userId: doctorUserId } });
  harness.sink.clear();
});

describe('an ordinary notice raised in the hospital’s quiet hours', () => {
  it('is in the feed at once, its email waits, and goes out once after the window', async () => {
    await quietNowInCairo();
    const id = await bookedNotice();
    expect(await emailOf(id)).toEqual(HELD);

    await deliver();
    expect(await emailOf(id)).toEqual(HELD);
    expect(inbox()).toEqual([]);

    const later = await worker().releaseAfterQuietHours(new Date(Date.now() + 2 * HOUR));
    expect(later.released).toBeGreaterThanOrEqual(1);
    // Released is not sent: the row says so only after the relay accepted it.
    expect(await emailOf(id)).toEqual({ status: 'pending', error: null, attempts: 0 });
    expect(inbox()).toEqual([]);

    await deliver();
    await deliver();
    expect(await emailOf(id)).toEqual({ status: 'sent', error: null, attempts: 1 });
    expect(inbox()).toHaveLength(1);
  });

  it('is not sent in the morning when the person switched the category off meanwhile', async () => {
    await quietNowInCairo();
    const id = await bookedNotice();
    await harness.prisma.notificationPreference.update({
      where: { userId: doctorUserId },
      data: { catAppointments: false },
    });

    await deliver();
    expect(await emailOf(id)).toEqual({ status: 'skipped', error: 'category-off', attempts: 0 });
    expect(inbox()).toEqual([]);
  });

  it.each([
    ['ACTIVE', { status: 'pending', error: null }],
    ['LOCKED', { status: 'pending', error: null }],
    ['SUSPENDED', { status: 'skipped', error: 'account-inactive' }],
    ['INACTIVE', { status: 'skipped', error: 'account-inactive' }],
  ] as const)('held for an account that is now %s', async (status, expected) => {
    // No quiet hours any more, so the email is due.
    const id = await heldNotice();
    await harness.prisma.user.update({ where: { id: doctorUserId }, data: { status } });
    try {
      await worker().releaseAfterQuietHours();
      expect(await emailOf(id)).toMatchObject(expected);
    } finally {
      await harness.prisma.user.update({ where: { id: doctorUserId }, data: { status: 'ACTIVE' } });
      await harness.prisma.notification.delete({ where: { id } });
    }
  });

  it('is released when the person switches quiet hours off', async () => {
    await quietNowInCairo();
    const id = await bookedNotice();
    await harness.prisma.notificationPreference.update({
      where: { userId: doctorUserId },
      data: { quietHoursEnabled: false },
    });

    await deliver();
    expect(await emailOf(id)).toMatchObject({ status: 'sent' });
    expect(inbox()).toHaveLength(1);
  });

  it('is not held at all for someone without quiet hours', async () => {
    const id = await bookedNotice();
    expect(await emailOf(id)).toEqual({ status: 'pending', error: null, attempts: 0 });
  });
});
