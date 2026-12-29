import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  NOTIFIES_PATIENT,
  RESOLUTION_TOPICS,
} from '../src/modules/appointments/services/time-off-resolution.service';
import { NOTIFICATION_RULES } from '../src/modules/notifications/services/notification-rules';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

import { asJob, type AuthHarness, createAuthHarness, dataOf } from './support/auth-app';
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
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * #449: what a time-off resolution says about notices, held against the
 * notifications the patient really has once the outbox has been drained.
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'ton';

let harness: AuthHarness;
let doctor: DoctorSession;
let records: PatientRecord[];
let used = 0;
let deliveryLock: DeliveryWorkerLock | undefined;

const as = (session: { token: string }) => ({ Authorization: `Bearer ${session.token}` });

interface Resolution {
  readonly resolved: string[];
  readonly skipped: unknown[];
  readonly notified: number;
  readonly withoutNotice: string[];
}

interface Booked {
  readonly patient: PatientSession;
  readonly reference: string;
  readonly startsAt: Date;
}

/** One request awaiting the doctor's decision, by a patient with an account. */
async function pendingRequest(): Promise<Booked> {
  const record = records[used]!;
  used += 1;
  const patient = await bookingPatient(harness, `ton-p${String(used)}`, record.id);
  const slotId = await publishOne(doctor, futureAt(150 + used, '09:00'));
  const booked = await bookSlot(patient, { slotId, reason: 'Check-up' });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  const reference = dataOf<{ id: string }>(booked).id;
  const { startsAt } = await harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: { startsAt: true },
  });
  return { patient, reference, startsAt };
}

async function resolveWith(action: string, one: Booked): Promise<Resolution> {
  const block = await request(harness.server)
    .post('/api/v1/me/time-off')
    .set(as(doctor))
    .send({
      from: new Date(one.startsAt.getTime() - 60_000).toISOString(),
      to: new Date(one.startsAt.getTime() + 60_000).toISOString(),
      kind: 'emergency-block',
      mode: 'block-new',
    });
  expect(block.status, JSON.stringify(block.body)).toBe(201);
  const response = await request(harness.server)
    .post(`/api/v1/me/time-off/${dataOf<{ timeOff: { id: string } }>(block).timeOff.id}/resolve`)
    .set(as(doctor))
    .send({ action, confirmedCount: 1, reason: 'Doctor unavailable' });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<Resolution>(response);
}

async function drain(): Promise<void> {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
}

const noticesOf = (one: Booked) =>
  harness.prisma.notification.findMany({
    where: { recipientId: one.patient.userId, appointment: { publicId: one.reference } },
    select: { title: true, readAt: true },
  });

beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('time-off-notices');
  useServer(harness);
  doctor = await bookingDoctor(harness, 'ton-a', 'a');
  records = await createPatientRecords(harness.prisma, TAG, 4);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

describe('what a time-off resolution claims about notices (#449)', () => {
  it.each(Object.entries(RESOLUTION_TOPICS))('%s → %s agrees with the notification rules', (action, topic) => {
    const tellsPatient = NOTIFICATION_RULES[topic]?.audiences.includes('patient') ?? false;
    expect(NOTIFIES_PATIENT[action as keyof typeof NOTIFIES_PATIENT]).toBe(tellsPatient);
  });

  it.each([
    ['handover', 'appointment.handover_requested'],
    ['reschedule-proposal', 'appointment.slots_requested'],
  ])('%s: the patient hears nothing, and the response says so', async (action, topic) => {
    const one = await pendingRequest();
    const result = await resolveWith(action, one);

    expect(result).toMatchObject({
      resolved: [one.reference],
      skipped: [],
      notified: 0,
      withoutNotice: [one.reference],
    });

    await drain();
    // The event was recorded and processed; it is no notice to anyone.
    const event = await harness.prisma.domainEvent.findFirstOrThrow({
      where: { topic, dedupeKey: { startsWith: `${topic}:${one.reference}:` } },
      select: { status: true },
    });
    expect(event.status).toBe('delivered');
    expect(await noticesOf(one)).toEqual([]);
  });

  it('cancel-apology: claims one queued notice, which the outbox then creates, still unread', async () => {
    const one = await pendingRequest();
    const result = await resolveWith('cancel-apology', one);

    expect(result).toMatchObject({ resolved: [one.reference], notified: 1, withoutNotice: [] });

    await drain();
    expect(await noticesOf(one)).toEqual([{ title: 'Appointment cancelled', readAt: null }]);
  });
});
