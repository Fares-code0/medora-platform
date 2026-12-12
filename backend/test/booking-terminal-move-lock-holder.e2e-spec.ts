import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PatientBookingRepository } from '../src/modules/appointments/repositories/patient-booking.repository';
import { HospitalTimezoneResolver } from '../src/modules/appointments/services/hospital-timezone';

import { type AuthHarness, createAuthHarness, dataOf, recordPatientAt } from './support/auth-app';
import { bookingDoctor, type DoctorSession, futureAt, useServer } from './support/booking-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * #281 — a staff terminal move (cancel, reject, complete, no-show) runs under
 * the appointment's doctor schedule lock (`underAppointmentDoctorLock`, M1)
 * and publishes its outbox event inside it. The event's hospital zone was
 * already resolved before the lock; reading it again from inside the lock
 * (`notificationTimezone`, a fresh pooled connection) is the holder-starves-
 * on-its-own-waiters pattern #281 removed from booking and #317 from staff
 * reschedule. The spy proves no such second read happens.
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'btml';
let harness: AuthHarness;
let doctor: DoctorSession;
let records: PatientRecord[];

beforeAll(async () => {
  harness = await createAuthHarness('booking-terminal-move-lock-holder');
  useServer(harness);
  doctor = await bookingDoctor(harness, 'btml-doc');
  records = await createPatientRecords(harness.prisma, TAG, 1);
  await recordPatientAt(harness.prisma, records[0]!.id, doctor.hospitalId);
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

describe('staff cancel under the doctor lock reads no zone it already has', () => {
  it('publishes appointment.cancelled with the zone resolved before the lock, on no second connection', async () => {
    const booked = await request(harness.server)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({
        patientId: records[0]!.publicId,
        dateTime: futureAt(74, '10:00'),
        visitType: 'Consultation',
        reason: 'Follow-up review',
      });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const appointmentId = dataOf<{ id: string }>(booked).id;

    const lookup = vi.spyOn(harness.app.get(PatientBookingRepository), 'notificationTimezone');

    const cancelled = await request(harness.server)
      .post(`/api/v1/appointments/${appointmentId}/cancel`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ reason: 'Doctor unavailable' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(lookup).not.toHaveBeenCalled();

    const expected = (await harness.app.get(HospitalTimezoneResolver).forHospital(doctor.hospitalId)).timeZone;
    const events = await harness.prisma.domainEvent.findMany({
      where: {
        topic: 'appointment.cancelled',
        dedupeKey: { startsWith: `appointment.cancelled:${appointmentId}:` },
      },
      select: { payload: true },
    });
    expect(events.map((event) => (event.payload as { timezone?: string }).timezone)).toEqual([expected]);
    expect(
      await harness.prisma.appointment.count({ where: { publicId: appointmentId, status: 'CANCELLED' } }),
    ).toBe(1);
  });
});
