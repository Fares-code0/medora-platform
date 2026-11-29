import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, errorBody } from './support/auth-app';
import {
  bookingDoctor,
  bookingPatient,
  bookSlot,
  type DoctorSession,
  futureAt,
  type PatientSession,
  publish,
  publishOne,
  PUBLISHED_SLOTS,
  useServer,
} from './support/booking-fixture';
import { AppException } from '../src/common/errors/app.exception';
import { translatePublishError } from '../src/modules/appointments/services/published-slot.service';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

/**
 * SLT-01 / SLT-02 — doctor-published slots (DR-10, OD-08;
 * `API_CONTRACT_CHANGES.md` §6).
 *
 * The doctor publishes and withdraws at the active hospital, derived from
 * the employment; the patient sees only published, unwithdrawn, unbooked,
 * future slots, and never working hours.
 */
let harness: AuthHarness;
let doctor: DoctorSession;
let other: DoctorSession;
let patient: PatientSession;
const PATIENT_TAG = 'pslot';

interface SlotView {
  id: string;
  startsAt: string;
  durationMin: number;
  status: string;
  appointmentId: string | null;
}

beforeAll(async () => {
  harness = await createAuthHarness('published-slots');
  useServer(harness);
  doctor = await bookingDoctor(harness, 'slot-doc');
  other = await bookingDoctor(harness, 'slot-other', 'pslotb');
  const [record] = await createPatientRecords(harness.prisma, PATIENT_TAG, 1);
  patient = await bookingPatient(harness, 'slot-patient', record!.id);
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await destroyPatientRecords(harness.prisma, PATIENT_TAG);
  await harness.close();
});

const list = (session: { token: string }, path: string): Promise<request.Response> =>
  request(harness.server)
    .get(path)
    .set('Authorization', `Bearer ${session.token}`)
    .then((response) => response);

const withdraw = (session: { token: string }, id: string): Promise<request.Response> =>
  request(harness.server)
    .delete(`${PUBLISHED_SLOTS}/${id}`)
    .set('Authorization', `Bearer ${session.token}`)
    .then((response) => response);

describe('POST /me/published-slots', () => {
  it('publishes at the active hospital, derived from the employment', async () => {
    const response = await publish(doctor, { startsAt: futureAt(30, '09:00'), durationMin: 30 });
    expect(response.status).toBe(201);

    const [slot] = dataOf<SlotView[]>(response);
    expect(slot).toMatchObject({ durationMin: 30, status: 'published', appointmentId: null });

    const row = await harness.prisma.publishedSlot.findUniqueOrThrow({
      where: { id: slot!.id },
      include: { employment: true },
    });
    expect(row.hospitalId).toBe(doctor.hospitalId);
    expect(row.employment.doctorId).toBe(doctor.doctorId);
    expect(row.employment.endedAt).toBeNull();
  });

  it('publishes a batch, all or nothing', async () => {
    const ok = await publish(doctor, [
      { startsAt: futureAt(31, '09:00'), durationMin: 20 },
      { startsAt: futureAt(31, '10:00'), durationMin: 20 },
    ]);
    expect(ok.status).toBe(201);
    expect(dataOf<SlotView[]>(ok)).toHaveLength(2);

    // The second item overlaps the first published one: nothing is written.
    const before = await harness.prisma.publishedSlot.count({
      where: { employment: { doctorId: doctor.doctorId } },
    });
    const refused = await publish(doctor, [
      { startsAt: futureAt(31, '12:00'), durationMin: 20 },
      { startsAt: futureAt(31, '09:10'), durationMin: 20 },
    ]);
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('slot_conflict');
    expect(
      await harness.prisma.publishedSlot.count({
        where: { employment: { doctorId: doctor.doctorId } },
      }),
    ).toBe(before);
  });

  it('refuses a client-supplied hospital or doctor (422)', async () => {
    const response = await publish(doctor, {
      startsAt: futureAt(32, '09:00'),
      durationMin: 30,
      hospitalId: other.hospitalId,
    });
    expect(response.status).toBe(422);
  });

  it('refuses a past slot and out-of-bounds durations (422)', async () => {
    const past = await publish(doctor, {
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
      durationMin: 30,
    });
    expect(past.status).toBe(422);
    expect(errorBody(past).fieldErrors?.['startsAt']).toBeDefined();

    for (const durationMin of [0, 4, 481]) {
      const response = await publish(doctor, { startsAt: futureAt(32, '11:00'), durationMin });
      expect(response.status, `durationMin ${String(durationMin)}`).toBe(422);
    }
  });

  it('refuses an overlap with one of the doctor’s own slots (409)', async () => {
    await publishOne(doctor, futureAt(33, '09:00'), 30);
    const response = await publish(doctor, { startsAt: futureAt(33, '09:15'), durationMin: 30 });
    expect(response.status).toBe(409);
    expect(errorBody(response).code).toBe('slot_conflict');

    // Back to back is not an overlap.
    expect(
      (await publish(doctor, { startsAt: futureAt(33, '09:30'), durationMin: 30 })).status,
    ).toBe(201);
  });

  it('refuses an overlap with a live appointment and with time off (409)', async () => {
    const booked = await publishOne(doctor, futureAt(34, '09:00'), 30);
    expect((await bookSlot(patient, { slotId: booked, reason: 'Check-up' })).status).toBe(201);
    // A second slot over the booked appointment's time is refused.
    const overAppointment = await publish(doctor, {
      startsAt: futureAt(34, '09:10'),
      durationMin: 10,
    });
    expect(overAppointment.status).toBe(409);
    expect(errorBody(overAppointment).code).toBe('slot_conflict');

    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: doctor.doctorId, endedAt: null },
    });
    await harness.prisma.doctorTimeOff.create({
      data: {
        doctorId: doctor.doctorId,
        hospitalId: employment.hospitalId,
        doctorEmploymentId: employment.id,
        startsAt: new Date(futureAt(35, '08:00')),
        endsAt: new Date(futureAt(35, '12:00')),
        kind: 'vacation',
        autoBehavior: 'block-new',
      },
    });
    const overTimeOff = await publish(doctor, { startsAt: futureAt(35, '10:00'), durationMin: 30 });
    expect(overTimeOff.status).toBe(409);
    expect(errorBody(overTimeOff).code).toBe('slot_conflict');
  });

  it('is not open to a patient (403)', async () => {
    const response = await publish(patient, { startsAt: futureAt(36, '09:00'), durationMin: 30 });
    expect(response.status).toBe(403);
  });

  it('requires authentication (401)', async () => {
    await request(harness.server)
      .post(PUBLISHED_SLOTS)
      .send({ startsAt: futureAt(36, '09:00'), durationMin: 30 })
      .expect(401);
  });
});

interface Conflict {
  code: string;
  detail?: string;
  fieldErrors?: { reason?: string[]; slotIndex?: string[] };
}

const conflictOf = (response: request.Response): Conflict => errorBody(response);

describe('POST /me/published-slots — 409 reasons and slotIndex (#91)', () => {
  it('past_midnight: a slot running past the clinic midnight', async () => {
    const response = await publish(doctor, { startsAt: futureAt(50, '23:50'), durationMin: 30 });
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      detail: 'An appointment cannot run past midnight in the clinic timezone',
      fieldErrors: { reason: ['past_midnight'], slotIndex: ['0'] },
    });
  });

  it('time_off: a slot over the doctor’s time off, at the batch position', async () => {
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: doctor.doctorId, endedAt: null },
    });
    await harness.prisma.doctorTimeOff.create({
      data: {
        doctorId: doctor.doctorId,
        hospitalId: employment.hospitalId,
        doctorEmploymentId: employment.id,
        startsAt: new Date(futureAt(51, '08:00')),
        endsAt: new Date(futureAt(51, '12:00')),
        kind: 'vacation',
        autoBehavior: 'block-new',
      },
    });
    const response = await publish(doctor, [
      { startsAt: futureAt(51, '14:00'), durationMin: 30 },
      { startsAt: futureAt(51, '10:00'), durationMin: 30 },
    ]);
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      detail: 'Slot 2: The doctor is unavailable at that time',
      fieldErrors: { reason: ['time_off'], slotIndex: ['1'] },
    });
  });

  it('overlaps_appointment: a slot over a live appointment', async () => {
    const booked = await publishOne(doctor, futureAt(52, '09:00'), 30);
    expect((await bookSlot(patient, { slotId: booked, reason: 'Check-up' })).status).toBe(201);
    const response = await publish(doctor, { startsAt: futureAt(52, '09:10'), durationMin: 10 });
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      fieldErrors: { reason: ['overlaps_appointment'], slotIndex: ['0'] },
    });
  });

  it('overlaps_slot: a slot over one of the doctor’s own, at the batch position', async () => {
    await publishOne(doctor, futureAt(53, '09:00'), 30);
    const response = await publish(doctor, [
      { startsAt: futureAt(53, '15:00'), durationMin: 30 },
      { startsAt: futureAt(53, '16:00'), durationMin: 30 },
      { startsAt: futureAt(53, '09:15'), durationMin: 30 },
    ]);
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      detail: 'Slot 3: The slot overlaps one of your published slots',
      fieldErrors: { reason: ['overlaps_slot'], slotIndex: ['2'] },
    });
  });

  it('overlaps_in_batch: two slots of one request overlap (the later one is named)', async () => {
    const response = await publish(doctor, [
      { startsAt: futureAt(54, '11:00'), durationMin: 30 },
      { startsAt: futureAt(54, '09:00'), durationMin: 30 },
      { startsAt: futureAt(54, '09:15'), durationMin: 30 },
    ]);
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      detail: 'Two slots in the request overlap each other',
      fieldErrors: { reason: ['overlaps_in_batch'], slotIndex: ['2'] },
    });
  });

  it('employment_ended: its own code, not the generic conflict', () => {
    const error = translatePublishError(
      new Error('violates check constraint published_slots_active_employment_check'),
    ) as AppException;
    expect(error.getStatus()).toBe(409);
    expect(error.code).toBe('employment_ended');
    expect(error.fieldErrors).toEqual({ reason: ['employment_ended'] });
    expect(error.detail).toContain('no active employment');

    const unrelated = new Error('boom');
    expect(translatePublishError(unrelated)).toBe(unrelated);
  });

  it('422 field paths are 0-based, matching slotIndex', async () => {
    const response = await publish(doctor, [
      { startsAt: futureAt(55, '09:00'), durationMin: 30 },
      { startsAt: new Date(Date.now() - 3_600_000).toISOString(), durationMin: 30 },
    ]);
    expect(response.status).toBe(422);
    expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual(['1.startsAt']);
  });
});

describe('buffer: publish and GET /me/availability read the same source (#91 item 5)', () => {
  it('the buffer GET /me/availability reports is the one publish enforces', async () => {
    const buffered = await bookingDoctor(harness, 'slot-buffer', 'pslotc');
    await harness.prisma.doctor.update({ where: { id: buffered.doctorId }, data: { bufferMin: 15 } });

    const grid = await list(buffered, '/api/v1/me/availability');
    expect(grid.status).toBe(200);
    expect(dataOf<{ bufferMin: number }>(grid).bufferMin).toBe(15);

    await publishOne(buffered, futureAt(56, '09:00'), 30);
    // 10 minutes after the first ends: inside the 15-minute buffer.
    const inside = await publish(buffered, { startsAt: futureAt(56, '09:40'), durationMin: 30 });
    expect(inside.status).toBe(409);
    expect(conflictOf(inside).fieldErrors?.reason).toEqual(['overlaps_slot']);
    // Exactly the buffer after it ends.
    expect(
      (await publish(buffered, { startsAt: futureAt(56, '09:45'), durationMin: 30 })).status,
    ).toBe(201);
  });
});

describe('GET /me/published-slots', () => {
  it('lists only the caller’s own slots, with status', async () => {
    const mine = await publishOne(doctor, futureAt(40, '09:00'));
    const theirs = await publishOne(other, futureAt(40, '09:00'));

    const response = await list(
      doctor,
      `${PUBLISHED_SLOTS}?from=${futureAt(40, '00:00')}&to=${futureAt(41, '00:00')}`,
    );
    expect(response.status).toBe(200);
    const page = dataOf<{ items: SlotView[]; totalItems: number }>(response);
    const ids = page.items.map((item) => item.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(theirs);
    expect(page.items.find((item) => item.id === mine)?.status).toBe('published');
  });

  it('refuses a patient (403)', async () => {
    expect((await list(patient, PUBLISHED_SLOTS)).status).toBe(403);
  });
});

describe('DELETE /me/published-slots/:id', () => {
  it('withdraws an own unbooked slot, idempotently', async () => {
    const id = await publishOne(doctor, futureAt(42, '09:00'));

    const first = await withdraw(doctor, id);
    expect(first.status).toBe(200);
    expect(dataOf<SlotView>(first).status).toBe('withdrawn');

    const again = await withdraw(doctor, id);
    expect(again.status).toBe(200);
    expect(dataOf<SlotView>(again).status).toBe('withdrawn');
  });

  it('answers another doctor’s slot and an unknown id with the same 404', async () => {
    const theirs = await publishOne(other, futureAt(42, '11:00'));

    const foreign = await withdraw(doctor, theirs);
    const unknown = await withdraw(doctor, randomUUID());
    const garbage = await withdraw(doctor, 'not-a-uuid');
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(garbage.status).toBe(404);
    expect(errorBody(foreign).message).toBe(errorBody(unknown).message);

    const row = await harness.prisma.publishedSlot.findUniqueOrThrow({ where: { id: theirs } });
    expect(row.withdrawnAt).toBeNull();
  });

  it('refuses to withdraw a booked slot (409)', async () => {
    const id = await publishOne(doctor, futureAt(43, '09:00'));
    expect((await bookSlot(patient, { slotId: id, reason: 'Check-up' })).status).toBe(201);

    const response = await withdraw(doctor, id);
    expect(response.status).toBe(409);
    expect(errorBody(response).code).toBe('slot_booked');

    const page = dataOf<{ items: SlotView[] }>(
      await list(
        doctor,
        `${PUBLISHED_SLOTS}?from=${futureAt(43, '00:00')}&to=${futureAt(44, '00:00')}`,
      ),
    );
    const view = page.items.find((item) => item.id === id);
    expect(view?.status).toBe('booked');
    expect(view?.appointmentId).toMatch(/^APT-/);
  });

  it('is not open to a patient (403)', async () => {
    const id = await publishOne(doctor, futureAt(42, '13:00'));
    expect((await withdraw(patient, id)).status).toBe(403);
  });
});

