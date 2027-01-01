import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
  seedWorkingHours,
  useServer,
  type WorkingWindow,
} from './support/booking-fixture';
import { AppException } from '../src/common/errors/app.exception';
import { addCivilDays, startOfCivilDate } from '../src/modules/appointments/services/civil-day';
import { civilDate } from '../src/modules/appointments/services/clinic-calendar';
import { translatePublishError } from '../src/modules/appointments/services/published-slot.service';
import { TransactionalAuditWriter } from '../src/shared/audit';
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

/** The first UTC date (`YYYY-MM-DD`) at least `minDays` ahead falling on UTC weekday `weekday` (0 = Sunday). */
function utcDateOn(weekday: number, minDays: number): string {
  const day = new Date(Date.now() + minDays * 86_400_000);
  while (day.getUTCDay() !== weekday) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
/** 09:00-17:00 with a 12:00-13:00 break, every day. */
const OFFICE: readonly WorkingWindow[] = DAYS.flatMap((weekday) => [
  { weekday, start: '09:00', end: '17:00' },
  { weekday, start: '12:00', end: '13:00', isBreak: true },
]);

describe('POST /me/published-slots — working hours (D5)', () => {
  let worker: DoctorSession;

  beforeAll(async () => {
    worker = await bookingDoctor(harness, 'slot-hours', 'pslotw');
    await seedWorkingHours(harness, worker.doctorId, OFFICE);
  });

  const at = (date: string, time: string): string => `${date}T${time}:00.000Z`;

  it('publishes inside the window, ending exactly at the end of it', async () => {
    const date = utcDateOn(2, 60);
    expect((await publish(worker, { startsAt: at(date, '09:00'), durationMin: 30 })).status).toBe(201);
    expect((await publish(worker, { startsAt: at(date, '16:30'), durationMin: 30 })).status).toBe(201);
    // Touching the break at both ends is fine.
    expect((await publish(worker, { startsAt: at(date, '11:30'), durationMin: 30 })).status).toBe(201);
    expect((await publish(worker, { startsAt: at(date, '13:00'), durationMin: 30 })).status).toBe(201);
  });

  it.each([
    ['before the start', '08:30', 30],
    ['after the end', '16:45', 30],
    ['starting after the end', '18:00', 30],
    ['in a break', '12:15', 30],
    ['across the start of a break', '11:45', 30],
  ])('outside_working_hours: %s', async (_name, time, durationMin) => {
    const response = await publish(worker, { startsAt: at(utcDateOn(3, 61), time), durationMin });
    expect(response.status).toBe(409);
    expect(conflictOf(response)).toMatchObject({
      code: 'slot_conflict',
      fieldErrors: { reason: ['outside_working_hours'], slotIndex: ['0'] },
    });
  });

  it('names the offending slot of a batch and writes nothing', async () => {
    const date = utcDateOn(4, 62);
    const before = await harness.prisma.publishedSlot.count({
      where: { employment: { doctorId: worker.doctorId } },
    });
    const response = await publish(worker, [
      { startsAt: at(date, '09:00'), durationMin: 30 },
      { startsAt: at(date, '10:00'), durationMin: 30 },
      { startsAt: at(date, '17:30'), durationMin: 30 },
    ]);
    expect(response.status).toBe(409);
    expect(conflictOf(response).fieldErrors).toEqual({
      reason: ['outside_working_hours'],
      slotIndex: ['2'],
    });
    expect(
      await harness.prisma.publishedSlot.count({ where: { employment: { doctorId: worker.doctorId } } }),
    ).toBe(before);
  });

  it('past_midnight stays its own reason (not outside_working_hours)', async () => {
    const date = utcDateOn(5, 63);
    await seedWorkingHours(harness, worker.doctorId, DAYS.map((weekday) => ({ weekday, start: '00:00', end: '23:59' })));
    const response = await publish(worker, { startsAt: at(date, '23:45'), durationMin: 30 });
    expect(conflictOf(response).fieldErrors?.reason).toEqual(['past_midnight']);
    await seedWorkingHours(harness, worker.doctorId, OFFICE);
  });

  it('a doctor with no working hours has no working window: every slot is refused', async () => {
    const empty = await bookingDoctor(harness, 'slot-nohours', 'pslotw');
    await seedWorkingHours(harness, empty.doctorId, []);
    const response = await publish(empty, { startsAt: at(utcDateOn(2, 64), '10:00'), durationMin: 30 });
    expect(response.status).toBe(409);
    expect(conflictOf(response).fieldErrors?.reason).toEqual(['outside_working_hours']);
  });

  it('ignores legacy grid rows that belong to no employment', async () => {
    const legacy = await bookingDoctor(harness, 'slot-legacy', 'pslotw');
    await harness.prisma.doctorAvailability.deleteMany({ where: { doctorId: legacy.doctorId } });
    await harness.prisma.doctorAvailability.createMany({
      data: DAYS.map((weekday) => ({
        doctorId: legacy.doctorId,
        weekday,
        startTime: new Date('1970-01-01T00:00:00.000Z'),
        endTime: new Date('1970-01-01T23:59:00.000Z'),
      })),
    });
    const response = await publish(legacy, { startsAt: at(utcDateOn(2, 65), '10:00'), durationMin: 30 });
    expect(response.status).toBe(409);
    expect(conflictOf(response).fieldErrors?.reason).toEqual(['outside_working_hours']);
  });
});

describe('POST /me/published-slots — the hospital zone decides (D5, D8)', () => {
  let tokyo: DoctorSession;

  beforeAll(async () => {
    tokyo = await bookingDoctor(harness, 'slot-tokyo', 'pslottokyo');
    await harness.prisma.hospital.update({
      where: { id: tokyo.hospitalId },
      data: { timezone: 'Asia/Tokyo' },
    });
    // Monday only (Tokyo, UTC+9): an early shift 00:00-08:00 and 20:00-23:59.
    await seedWorkingHours(harness, tokyo.doctorId, [
      { weekday: 'MON', start: '00:00', end: '08:00' },
      { weekday: 'MON', start: '20:00', end: '23:59' },
    ]);
  });

  const at = (date: string, time: string): string => `${date}T${time}:00.000Z`;

  it('reads the weekday and clock in the hospital zone: Sunday evening UTC is Monday in Tokyo', async () => {
    const sunday = utcDateOn(0, 70);
    // 16:00Z Sunday = 01:00 Monday JST: inside Monday 00:00-08:00.
    const ok = await publish(tokyo, { startsAt: at(sunday, '16:00'), durationMin: 30 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    // 12:00Z Sunday = 21:00 Sunday JST; Sunday has no hours (UTC would say Sunday too,
    // but 21:00 is the point: it is not Monday).
    const closed = await publish(tokyo, { startsAt: at(sunday, '12:00'), durationMin: 30 });
    expect(conflictOf(closed).fieldErrors?.reason).toEqual(['outside_working_hours']);
    // Monday 00:30Z = 09:30 Monday JST: after the early shift, though a UTC reading
    // (Monday 00:30) would be inside it.
    const monday = utcDateOn(1, 71);
    const late = await publish(tokyo, { startsAt: at(monday, '00:30'), durationMin: 30 });
    expect(late.status).toBe(409);
    expect(conflictOf(late).fieldErrors?.reason).toEqual(['outside_working_hours']);
  });

  it('past_midnight uses the hospital midnight, not UTC', async () => {
    const monday = utcDateOn(1, 72);
    // 14:50Z = 23:50 JST: crosses Tokyo midnight though nowhere near UTC midnight.
    const response = await publish(tokyo, { startsAt: at(monday, '14:50'), durationMin: 30 });
    expect(response.status).toBe(409);
    expect(conflictOf(response).fieldErrors?.reason).toEqual(['past_midnight']);
  });
});

describe('POST /me/published-slots — the 90-day limit (ADR-061 §2 item 3, #72)', () => {
  /** `days` calendar days after today in `timeZone`, as `YYYY-MM-DD`. */
  const localDate = (timeZone: string, days: number): string =>
    addCivilDays(civilDate(new Date(), timeZone), days);

  // Honolulu (UTC-10) and Kiritimati (UTC+14) are never on the same date, so
  // at least one of them is on another date than the server at any moment.
  it.each(['Pacific/Honolulu', 'Pacific/Kiritimati'])(
    'allows the last minute of day 90 and refuses day 91 in %s',
    async (timeZone) => {
      const key = `pslothz${timeZone.slice(8, 11).toLowerCase()}`;
      const far = await bookingDoctor(harness, `slot-${key}`, key);
      await harness.prisma.hospital.update({ where: { id: far.hospitalId }, data: { timezone: timeZone } });
      const day91 = startOfCivilDate(localDate(timeZone, 91), timeZone).getTime();

      const last = await publish(far, {
        startsAt: new Date(day91 - 6 * 60_000).toISOString(),
        durationMin: 5,
      });
      expect(last.status, JSON.stringify(last.body)).toBe(201);

      const over = await publish(far, { startsAt: new Date(day91).toISOString(), durationMin: 5 });
      expect(over.status).toBe(422);
      expect(errorBody(over)).toMatchObject({
        code: 'beyond_publishing_horizon',
        fieldErrors: { startsAt: ['A slot can be published at most 90 days ahead'] },
      });
    },
  );

  it('names the offending slots of a batch, 0-based, and writes nothing', async () => {
    const before = await harness.prisma.publishedSlot.count({
      where: { employment: { doctorId: doctor.doctorId } },
    });
    const response = await publish(doctor, [
      { startsAt: futureAt(80, '09:00'), durationMin: 30 },
      { startsAt: futureAt(120, '09:00'), durationMin: 30 },
    ]);
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('beyond_publishing_horizon');
    expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual(['1.startsAt']);
    expect(
      await harness.prisma.publishedSlot.count({ where: { employment: { doctorId: doctor.doctorId } } }),
    ).toBe(before);
  });

  it('leaves a slot already published further ahead listed and withdrawable', async () => {
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: doctor.doctorId, endedAt: null },
    });
    const old = await harness.prisma.publishedSlot.create({
      data: {
        hospitalId: employment.hospitalId,
        doctorEmploymentId: employment.id,
        startsAt: new Date(futureAt(150, '09:00')),
        durationMinutes: 30,
      },
    });
    const listed = await list(doctor, `${PUBLISHED_SLOTS}?from=${futureAt(149, '00:00')}`);
    expect(dataOf<{ items: SlotView[] }>(listed).items.map((item) => item.id)).toEqual([old.id]);
    expect((await withdraw(doctor, old.id)).status).toBe(200);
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

describe('GET /me/published-slots?status= (#72)', () => {
  it('returns exactly the slots shown with that status, and counts only those', async () => {
    const [free, booked, gone] = await Promise.all(
      ['09:00', '10:00', '11:00'].map((time) => publishOne(doctor, futureAt(45, time))),
    );
    expect((await bookSlot(patient, { slotId: booked!, reason: 'Check-up' })).status).toBe(201);
    expect((await withdraw(doctor, gone!)).status).toBe(200);
    const past = await harness.prisma.publishedSlot.create({
      data: {
        hospitalId: doctor.hospitalId,
        doctorEmploymentId: (
          await harness.prisma.publishedSlot.findUniqueOrThrow({ where: { id: free! } })
        ).doctorEmploymentId,
        startsAt: new Date(Date.now() - 3 * 86_400_000),
        durationMinutes: 30,
      },
      select: { id: true },
    });

    const expected = { published: free, booked, withdrawn: gone, past: past.id };
    const all = Object.values(expected);
    for (const [status, id] of Object.entries(expected)) {
      const page = dataOf<{ items: SlotView[]; totalItems: number }>(
        await list(doctor, `${PUBLISHED_SLOTS}?status=${status}&pageSize=100`),
      );
      expect(page.items.map((item) => item.id).filter((item) => all.includes(item)), status).toEqual([id]);
      expect(new Set(page.items.map((item) => item.status)), status).toEqual(new Set([status]));
      expect(page.totalItems, status).toBe(page.items.length);
    }

    // The window still applies beside the status.
    const window = `from=${futureAt(45, '00:00')}&to=${futureAt(46, '00:00')}`;
    expect(
      dataOf<{ items: SlotView[] }>(await list(doctor, `${PUBLISHED_SLOTS}?status=past&${window}`)).items,
    ).toEqual([]);
  });

  it('refuses an unknown status (422)', async () => {
    expect((await list(doctor, `${PUBLISHED_SLOTS}?status=open`)).status).toBe(422);
  });
});

describe('a doctor of another hospital (#72)', () => {
  it('cannot see or withdraw this hospital’s slot, and publishes only at their own', async () => {
    expect(other.hospitalId).not.toBe(doctor.hospitalId);
    const ours = await publishOne(doctor, futureAt(46, '09:00'));

    const refused = await withdraw(other, ours);
    expect(refused.status).toBe(404);
    expect(errorBody(refused).message).toBe(errorBody(await withdraw(other, randomUUID())).message);
    const page = dataOf<{ items: SlotView[] }>(await list(other, `${PUBLISHED_SLOTS}?pageSize=100`));
    expect(page.items.map((item) => item.id)).not.toContain(ours);

    const theirs = await publishOne(other, futureAt(46, '09:00'));
    const row = await harness.prisma.publishedSlot.findUniqueOrThrow({
      where: { id: theirs },
      include: { employment: true },
    });
    expect(row).toMatchObject({ hospitalId: other.hospitalId, employment: { doctorId: other.doctorId } });
    expect(
      (await harness.prisma.publishedSlot.findUniqueOrThrow({ where: { id: ours } })).withdrawnAt,
    ).toBeNull();
  });
});

describe('the audit event commits with the change (#72)', () => {
  const eventsOf = (id: string): Promise<{ eventType: string; actorId: string | null; hospitalId: string | null }[]> =>
    harness.prisma.auditEvent.findMany({
      where: { target: { contains: id } },
      select: { eventType: true, actorId: true, hospitalId: true },
      orderBy: { occurredAt: 'asc' },
    });

  it('writes one event per slot published, and one for a withdrawal sent twice', async () => {
    const response = await publish(doctor, [
      { startsAt: futureAt(47, '09:00'), durationMin: 30 },
      { startsAt: futureAt(47, '10:00'), durationMin: 30 },
    ]);
    expect(response.status).toBe(201);
    const [first, second] = dataOf<SlotView[]>(response);
    await withdraw(doctor, first!.id);
    await withdraw(doctor, first!.id);

    const { userId } = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctor.doctorId },
      select: { userId: true },
    });
    const at = { actorId: userId, hospitalId: doctor.hospitalId };
    expect(await eventsOf(first!.id)).toEqual([
      { eventType: 'published_slot.publish', ...at },
      { eventType: 'published_slot.withdraw', ...at },
    ]);
    expect(await eventsOf(second!.id)).toEqual([{ eventType: 'published_slot.publish', ...at }]);
  });

  it('publishes and withdraws nothing when the event cannot be written (503)', async () => {
    const kept = await publishOne(doctor, futureAt(48, '09:00'));
    const count = (): Promise<number> =>
      harness.prisma.publishedSlot.count({ where: { employment: { doctorId: doctor.doctorId } } });
    const before = await count();

    const writer = harness.app.get(TransactionalAuditWriter);
    const original = writer.recordWithin.bind(writer);
    // Not a UUID: PostgreSQL itself refuses the row.
    const spy = vi
      .spyOn(writer, 'recordWithin')
      .mockImplementation((tx, event) =>
        original(tx, { ...event, actor: { ...event.actor, userId: 'not-a-uuid' } }),
      );
    try {
      const refused = await publish(doctor, { startsAt: futureAt(48, '10:00'), durationMin: 30 });
      expect(refused.status).toBe(503);
      expect((await withdraw(doctor, kept)).status).toBe(503);
    } finally {
      spy.mockRestore();
    }

    expect(await count()).toBe(before);
    expect(
      (await harness.prisma.publishedSlot.findUniqueOrThrow({ where: { id: kept } })).withdrawnAt,
    ).toBeNull();
  });
});
