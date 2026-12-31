import { randomUUID } from 'node:crypto';

import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import { PatientBookingRepository } from '../src/modules/appointments/repositories/patient-booking.repository';
import { mentionsConstraint } from '../src/modules/appointments/services/booking-errors';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import {
  createPatientRecords,
  destroyPatientRecords,
  type PatientRecord,
} from './support/patient-fixture';
import { retireOpenAppointments } from './support/open-appointments';
import { body as mailBody } from './support/smtp-sink';
import { nextCode } from './support/totp';

/**
 * Reschedule-request integrity and booking guards (#71, #72, #74, #76, #81).
 *
 *  - #71: every clinic-side move (doctor reschedule, admin reassign, doctor
 *    / admin / time-off cancel) supersedes a pending patient request in its
 *    own transaction (ADR-049), and approving a request whose appointment
 *    left the requested slot's book answers 409, never 500.
 *  - #74: reject after the appointment can no longer move supersedes (no
 *    "rejected" notice); a request whose slot started or was withdrawn is
 *    superseded before it is listed.
 *  - #72: withdrawing a published slot supersedes requests naming it.
 *  - #76: time off and off-grid bookings hide a slot; booking / approving a
 *    slot inside time off is 409 `slot_taken` (the request stays pending).
 *  - #81: a lock wait that gives up is 503; only the slot indexes and the
 *    doctor-overlap exclusion are `slot_taken`.
 *
 * Every doctor here is this file's own, so the row locks the lock-timeout
 * cases hold block nobody else.
 */
vi.setConfig({ testTimeout: 120_000 });

let harness: AuthHarness;

const PREFIX = '/api/v1';
const REGISTER = `${PREFIX}/auth/register`;
const LOGIN = `${PREFIX}/auth/login`;
const VERIFY = `${PREFIX}/auth/verify-email`;
const ME_APPOINTMENTS = `${PREFIX}/me/appointments`;
const STAFF = `${PREFIX}/appointments`;
const ADMIN = `${PREFIX}/admin/appointments`;
const AVAILABILITY = `${PREFIX}/me/availability`;
const TIME_OFF = `${PREFIX}/me/time-off`;
const PASSWORD = 'Medora123!';
const PATIENT_TAG = 'rri';
const SPECIALTY = 'E2E Integrity Medicine';

interface Session {
  readonly token: string;
  readonly userId: string;
}

interface Doctor {
  readonly token: string;
  readonly doctorId: string;
  readonly hospitalId: string;
  readonly employmentId: string;
}

interface RequestView {
  id: string;
  status: string;
}

let records: PatientRecord[];
let doctorA: Doctor;
let doctorB: Doctor;
let admin: string;
let weekIndex = 0;

/** 2028-03-06 is a Monday; each case takes its own week. */
function nextMonday(): (time: string) => Date {
  weekIndex += 1;
  const base = Date.parse('2028-03-06T00:00:00.000Z') + weekIndex * 7 * 86_400_000;
  return (time: string) => {
    const [h, m] = time.split(':').map(Number);
    return new Date(base + (h! * 60 + m!) * 60_000);
  };
}

function week(): unknown[] {
  const open = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => ({
    weekday,
    open: open.includes(weekday),
    windows: open.includes(weekday) ? [{ start: '09:00', end: '17:00' }] : [],
    breaks: [],
  }));
}

beforeAll(async () => {
  harness = await createAuthHarness('reschedule-request-integrity');
  records = await createPatientRecords(harness.prisma, PATIENT_TAG, 4);
  const hospitalId = await fixtureHospital(harness.prisma);
  doctorA = await seedDoctor('rri-a', hospitalId);
  doctorB = await seedDoctor('rri-b', hospitalId);
  admin = await seedAdmin('rri-admin');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, PATIENT_TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

// D1: five open future appointments per patient — each case starts clear.
beforeEach(async () => {
  await retireOpenAppointments(harness.prisma, records.map((record) => record.id));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function currentCode(secret: string): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate();
}

async function seedDoctor(local: string, hospitalId: string): Promise<Doctor> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await harness.prisma.doctor.update({ where: { id: doctorId }, data: { specialty: SPECIALTY } });
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId, endedAt: null },
    select: { id: true },
  });
  const token = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  await request(harness.server)
    .put(AVAILABILITY)
    .set('Authorization', `Bearer ${token}`)
    .send({ week: week(), defaultDurationMin: 30, bufferMin: 0 })
    .expect(200);
  return { token, doctorId, hospitalId, employmentId: employment.id };
}

/** A Hospital Admin of the fixture hospital, as `appointments-oversight` seeds one. */
async function seedAdmin(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const bootstrap = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  const secret = dataOf<{ secret: string }>(
    await request(harness.server)
      .post(`${PREFIX}/me/2fa/setup`)
      .set('Authorization', `Bearer ${bootstrap}`)
      .send({ password: PASSWORD }),
  ).secret;
  await request(harness.server)
    .post(`${PREFIX}/me/2fa/enable`)
    .set('Authorization', `Bearer ${bootstrap}`)
    .send({ code: currentCode(secret) });
  const adminRole = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: adminRole.id },
    select: { id: true },
  });
  await harness.prisma.hospitalRoleAssignment.create({
    data: {
      userId: user.id,
      hospitalId: await fixtureHospital(harness.prisma),
      roleId: adminRole.id,
    },
  });
  await harness.prisma.doctor.deleteMany({ where: { user: { email } } });
  const login = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(`${PREFIX}/auth/otp/verify`)
      .send({ otpToken: dataOf<{ otpToken: string }>(login).otpToken, code: nextCode(secret) }),
  ).accessToken;
}

/** A patient account linked to record `index`. */
async function patient(index: number): Promise<Session> {
  const email = testEmail(`rri-p${index}-${randomUUID().slice(0, 6)}`);
  await request(harness.server)
    .post(REGISTER)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(VERIFY)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD })
    .expect(200);
  const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
  await harness.prisma.patient.update({
    where: { id: records[index]!.id },
    data: { userId: row.id },
  });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: row.id };
}

async function publishSlot(doctor: Doctor, startsAt: Date, durationMinutes = 30): Promise<string> {
  const slot = await harness.prisma.publishedSlot.create({
    data: {
      hospitalId: doctor.hospitalId,
      doctorEmploymentId: doctor.employmentId,
      startsAt,
      durationMinutes,
    },
    select: { id: true },
  });
  return slot.id;
}

function book(session: Session, slotId: string) {
  return request(harness.server)
    .post(ME_APPOINTMENTS)
    .set('Authorization', `Bearer ${session.token}`)
    .set('Idempotency-Key', randomUUID())
    .send({ slotId, reason: 'Routine check' });
}

/** Books `slotId`, the doctor confirms; returns the `APT-…` reference. */
async function confirmed(
  session: Session,
  slotId: string,
  doctor: Doctor = doctorA,
): Promise<string> {
  const response = await book(session, slotId);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const reference = dataOf<{ id: string }>(response).id;
  const approved = await request(harness.server)
    .post(`${STAFF}/${reference}/approve`)
    .set('Authorization', `Bearer ${doctor.token}`);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return reference;
}

async function fileRequest(session: Session, reference: string, slotId: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${ME_APPOINTMENTS}/${reference}/reschedule-requests`)
    .set('Authorization', `Bearer ${session.token}`)
    .set('Idempotency-Key', randomUUID())
    .send({ slotId });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<RequestView>(response).id;
}

function approve(doctor: Doctor, requestId: string) {
  return request(harness.server)
    .post(`${STAFF}/reschedule-requests/${requestId}/approve`)
    .set('Authorization', `Bearer ${doctor.token}`);
}

function reject(doctor: Doctor, requestId: string) {
  return request(harness.server)
    .post(`${STAFF}/reschedule-requests/${requestId}/reject`)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({ reason: 'The doctor is away that morning' });
}

async function requestStatus(id: string): Promise<string> {
  return (await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } }))
    .status;
}

function appointmentRow(reference: string) {
  return harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: {
      id: true,
      status: true,
      startsAt: true,
      doctorId: true,
      doctorEmploymentId: true,
      publishedSlotId: true,
    },
  });
}

/** Puts a superseded request back to `pending` — the state a race (or older code) could leave. */
async function resurrect(id: string): Promise<void> {
  // A decided request never changes again (#86, `appointment_reschedule_requests_b_transition_guard`), so
  // this fixture switches that guard off for its one statement, as the owner.
  await harness.prisma.$transaction([
    harness.prisma.$executeRawUnsafe(
      'ALTER TABLE appointment_reschedule_requests DISABLE TRIGGER appointment_reschedule_requests_b_transition_guard',
    ),
    harness.prisma.appointmentRescheduleRequest.update({
      where: { id },
      data: { status: 'pending', decidedAt: null },
    }),
    harness.prisma.$executeRawUnsafe(
      'ALTER TABLE appointment_reschedule_requests ENABLE TRIGGER appointment_reschedule_requests_b_transition_guard',
    ),
  ]);
}

async function offered(session: Session, doctor: Doctor, from: Date, to: Date): Promise<string[]> {
  const response = await request(harness.server)
    .get(
      `${PREFIX}/patient/doctors/${doctor.doctorId}/slots?from=${from.toISOString()}&to=${to.toISOString()}`,
    )
    .set('Authorization', `Bearer ${session.token}`)
    .expect(200);
  return dataOf<{ id: string }[]>(response).map((slot) => slot.id);
}

async function blockTime(
  doctor: Doctor,
  from: Date,
  to: Date,
): Promise<{ id: string; impacted: number }> {
  const response = await request(harness.server)
    .post(TIME_OFF)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({
      from: from.toISOString(),
      to: to.toISOString(),
      kind: 'emergency-block',
      mode: 'block-new',
    });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const body = dataOf<{ timeOff: { id: string }; impacted: unknown[] }>(response);
  return { id: body.timeOff.id, impacted: body.impacted.length };
}

/** Records whether `expireProposals` ran inside a transaction (a `tx` argument). */
function watchSupersede(): { inTransaction: () => boolean } {
  const spy = vi.spyOn(AppointmentRepository.prototype, 'expireProposals');
  return {
    inTransaction: () =>
      spy.mock.calls.length > 0 && spy.mock.calls.every((call) => call[1] !== undefined),
  };
}

/**
 * Holds `doctors` row `doctorId` for `ms`, on a connection of its own —
 * `FOR UPDATE` by default, or `FOR NO KEY UPDATE`, the schedule lock itself
 * (which, unlike `FOR UPDATE`, does not block a foreign-key check).
 */
function holdDoctorLock(
  doctorId: string,
  ms: number,
  mode: 'update' | 'no-key-update' = 'update',
): { started: Promise<void>; done: Promise<void> } {
  let signal!: () => void;
  const started = new Promise<void>((resolve) => (signal = resolve));
  const done = harness.prisma.$transaction(
    async (tx) => {
      if (mode === 'update') {
        await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctorId}::uuid FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctorId}::uuid FOR NO KEY UPDATE`;
      }
      signal();
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    { maxWait: 5_000, timeout: ms + 10_000 },
  );
  return { started, done };
}

describe('#71 — clinic moves supersede a pending request in their own transaction', () => {
  it('admin reassign supersedes it; approving afterwards is 409 and leaves the appointment unchanged', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('11:00')));
    const watch = watchSupersede();

    const reassigned = await request(harness.server)
      .post(`${ADMIN}/${reference}/reassign`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ doctorId: doctorB.doctorId, reason: 'Original doctor on emergency leave' });
    expect(reassigned.status, JSON.stringify(reassigned.body)).toBe(200);
    expect(await requestStatus(requestId)).toBe('superseded');
    expect(watch.inTransaction()).toBe(true);
    const before = await appointmentRow(reference);

    const first = await approve(doctorB, requestId);
    expect(first.status).toBe(409);

    // The race older code left open: the request still pending after the
    // reassign. Approval must refuse it as not movable — never reach the
    // phase-21 trigger and answer 500 — and supersede it.
    await resurrect(requestId);
    const raced = await approve(doctorB, requestId);
    expect(raced.status, JSON.stringify(raced.body)).toBe(409);
    expect(await requestStatus(requestId)).toBe('superseded');
    const after = await appointmentRow(reference);
    expect(after).toEqual(before);
    expect(after.doctorId).toBe(doctorB.doctorId);
    expect(after.status).toBe('CONFIRMED');
  });

  it('doctor reschedule supersedes it inside the move', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('11:00')));
    const watch = watchSupersede();

    const moved = await request(harness.server)
      .post(`${STAFF}/${reference}/reschedule`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ dateTime: at('14:00').toISOString(), reason: 'Doctor called into theatre' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await requestStatus(requestId)).toBe('superseded');
    expect(watch.inTransaction()).toBe(true);

    // The doctor's time stands: the older request cannot override it.
    expect((await approve(doctorA, requestId)).status).toBe(409);
    expect((await appointmentRow(reference)).startsAt.toISOString()).toBe(
      at('14:00').toISOString(),
    );
  });

  it('doctor cancel and admin cancel supersede it inside the transition', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const doctorCancelled = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const first = await fileRequest(me, doctorCancelled, await publishSlot(doctorA, at('11:00')));
    const adminCancelled = await confirmed(me, await publishSlot(doctorA, at('12:00')));
    const second = await fileRequest(me, adminCancelled, await publishSlot(doctorA, at('13:00')));
    const watch = watchSupersede();

    const byDoctor = await request(harness.server)
      .post(`${STAFF}/${doctorCancelled}/cancel`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ reason: 'Clinic closed' });
    expect(byDoctor.status, JSON.stringify(byDoctor.body)).toBe(200);
    const byAdmin = await request(harness.server)
      .post(`${ADMIN}/${adminCancelled}/cancel-administratively`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ category: 'clinic-closure', reason: 'Clinic closed for refurbishment' });
    expect(byAdmin.status, JSON.stringify(byAdmin.body)).toBe(200);

    expect(await requestStatus(first)).toBe('superseded');
    expect(await requestStatus(second)).toBe('superseded');
    expect(watch.inTransaction()).toBe(true);
  });

  it('a time-off cancel supersedes it inside the transition', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('15:00')));
    const block = await blockTime(doctorA, at('09:00'), at('11:00'));
    expect(block.impacted).toBe(1);
    const watch = watchSupersede();

    const resolved = await request(harness.server)
      .post(`${TIME_OFF}/${block.id}/resolve`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ action: 'cancel-apology', confirmedCount: 1 });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect((await appointmentRow(reference)).status).toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('superseded');
    expect(watch.inTransaction()).toBe(true);
  });
});

describe('M1 — a superseding cancel queues behind the doctor schedule lock', () => {
  // Approval locks the doctor, then the request, then the appointment; a
  // superseding cancel writes the appointment, then the request. Without
  // the doctor lock on the cancel side the two could deadlock (40P01).
  it('a doctor cancel waits for the doctor lock, then cancels and supersedes', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('11:00')));

    const lock = holdDoctorLock(doctorA.doctorId, 1_200, 'no-key-update');
    await lock.started;
    const cancel = request(harness.server)
      .post(`${STAFF}/${reference}/cancel`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ reason: 'Clinic closed' })
      .then((response) => response);

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await appointmentRow(reference)).status).not.toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('pending');

    await lock.done;
    const response = await cancel;
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect((await appointmentRow(reference)).status).toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('superseded');
  });

  it('a patient cancel waits for the doctor lock too, then cancels and supersedes (H1)', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('15:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('16:00')));

    const lock = holdDoctorLock(doctorA.doctorId, 1_200, 'no-key-update');
    await lock.started;
    const cancel = request(harness.server)
      .post(`${ME_APPOINTMENTS}/${reference}/cancel`)
      .set('Authorization', `Bearer ${me.token}`)
      .send({ reasonCode: 'schedule_conflict', note: 'Work trip' })
      .then((response) => response);

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await appointmentRow(reference)).status).not.toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('pending');

    await lock.done;
    const response = await cancel;
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect((await appointmentRow(reference)).status).toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('superseded');
  });

  it('an administrative cancel whose doctor lock times out answers 503 and writes nothing', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('12:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('13:00')));

    const lock = holdDoctorLock(doctorA.doctorId, 7_000, 'no-key-update');
    await lock.started;
    const response = await request(harness.server)
      .post(`${ADMIN}/${reference}/cancel-administratively`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ category: 'clinic-closure', reason: 'Clinic closed for refurbishment' });
    await lock.done;

    expect(response.status, JSON.stringify(response.body)).toBe(503);
    expect(errorBody(response).code).toBe('service_unavailable');
    expect((await appointmentRow(reference)).status).not.toBe('CANCELLED');
    expect(await requestStatus(requestId)).toBe('pending');
  }, 30_000);
});

describe('M-c — a busy schedule during time-off resolution', () => {
  it('skips the busy appointment with a reason instead of failing the whole resolution', async () => {
    const at = nextMonday();
    const me = await patient(1);
    const reference = await confirmed(me, await publishSlot(doctorA, at('08:00')));
    const block = await blockTime(doctorA, at('07:30'), at('08:45'));
    expect(block.impacted).toBe(1);

    // Held well past the 5 s lock timeout (LOW-3), so a slow request still
    // meets the lock rather than arriving after it is released.
    const lock = holdDoctorLock(doctorA.doctorId, 12_000, 'no-key-update');
    await lock.started;
    const resolved = await request(harness.server)
      .post(`${TIME_OFF}/${block.id}/resolve`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ action: 'cancel-apology', confirmedCount: 1 });
    await lock.done;

    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    const result = dataOf<{ resolved: string[]; skipped: { id: string; reason: string }[] }>(resolved);
    expect(result.resolved).toEqual([]);
    expect(result.skipped.map((row) => row.id)).toEqual([reference]);
    expect(result.skipped[0]?.reason).toContain('busy');
    expect((await appointmentRow(reference)).status).not.toBe('CANCELLED');
  }, 30_000);
});

describe('#74 — requests that can no longer resolve', () => {
  it('reject after the appointment left the reschedulable statuses supersedes: 409, no "rejected" event', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('11:00')));
    await request(harness.server)
      .post(`${STAFF}/${reference}/cancel`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ reason: 'Clinic closed' })
      .expect(200);
    await resurrect(requestId);

    const response = await reject(doctorA, requestId);
    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(await requestStatus(requestId)).toBe('superseded');
    const notices = await harness.prisma.domainEvent.count({
      where: {
        topic: 'appointment.reschedule_request.rejected',
        payload: { path: ['appointmentId'], equals: reference },
      },
    });
    expect(notices).toBe(0);
  });

  it('reject after the appointment started supersedes: 409, no "rejected" event', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const requestId = await fileRequest(me, reference, await publishSlot(doctorA, at('11:00')));
    // The appointment's time passes (moved into the past, off its slot).
    const row = await appointmentRow(reference);
    await harness.prisma.appointment.update({
      where: { id: row.id },
      data: { startsAt: new Date(Date.now() - 3_600_000), publishedSlotId: null },
    });

    const response = await reject(doctorA, requestId);
    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(await requestStatus(requestId)).toBe('superseded');
    expect(
      await harness.prisma.domainEvent.count({
        where: {
          topic: 'appointment.reschedule_request.rejected',
          payload: { path: ['appointmentId'], equals: reference },
        },
      }),
    ).toBe(0);
  });

  it('a request whose requested slot started or was withdrawn is superseded before it is listed', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const other = await patient(1);
    const startedRef = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const startedSlot = await publishSlot(doctorA, at('11:00'));
    const startedReq = await fileRequest(me, startedRef, startedSlot);
    const withdrawnRef = await confirmed(other, await publishSlot(doctorA, at('12:00')));
    const withdrawnSlot = await publishSlot(doctorA, at('13:00'));
    const withdrawnReq = await fileRequest(other, withdrawnRef, withdrawnSlot);

    await harness.prisma.publishedSlot.update({
      where: { id: startedSlot },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await harness.prisma.publishedSlot.update({
      where: { id: withdrawnSlot },
      data: { withdrawnAt: new Date() },
    });

    // The patient's own read hides the stale row (patient scope cannot
    // see published_slots: the slot facts come from a system lookup).
    const detail = await request(harness.server)
      .get(`${ME_APPOINTMENTS}/${startedRef}`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(
      dataOf<{ pendingRescheduleRequest: unknown }>(detail).pendingRescheduleRequest,
    ).toBeNull();
    // #83: the patient's read stores nothing either; the sweep owns the write.
    expect(await requestStatus(startedReq)).toBe('pending');
    expect(await requestStatus(withdrawnReq)).toBe('pending');

    const queue = await request(harness.server)
      .get(`${STAFF}/reschedule-requests?status=pending&pageSize=100`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .expect(200);
    expect(dataOf<{ items: RequestView[] }>(queue).items.map((r) => r.id)).not.toContain(withdrawnReq);
    // #83: the staff GET is a pure read — it hides the stale row from
    // `pending` but stores nothing; the sweep (and the explicit actions) own
    // the transition. See reschedule-request-patient-notices.e2e-spec.ts.
    expect(await requestStatus(withdrawnReq)).toBe('pending');
  });

  it("the staff list's stale write touches only the caller's own book", async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const slot = await publishSlot(doctorA, at('11:00'));
    const requestId = await fileRequest(me, reference, slot);
    await harness.prisma.publishedSlot.update({
      where: { id: slot },
      data: { withdrawnAt: new Date() },
    });

    await request(harness.server)
      .get(`${STAFF}/reschedule-requests?status=pending`)
      .set('Authorization', `Bearer ${doctorB.token}`)
      .expect(200);
    expect(await requestStatus(requestId)).toBe('pending');
  });

  it('does not offer reschedule when the appointment’s employment has ended', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const row = await appointmentRow(reference);
    const before = dataOf<{ availableActions: string[] }>(
      await request(harness.server)
        .get(`${ME_APPOINTMENTS}/${reference}`)
        .set('Authorization', `Bearer ${me.token}`),
    );
    expect(before.availableActions).toContain('reschedule');

    // A separate, short-lived doctor so ending the employment does not touch the shared ones.
    const leaver = await seedDoctor(`rri-leaver-${randomUUID().slice(0, 4)}`, doctorA.hospitalId);
    await harness.prisma.$executeRaw`
      UPDATE appointments SET doctor_id = ${leaver.doctorId}::uuid, doctor_employment_id = ${leaver.employmentId}::uuid,
             published_slot_id = NULL
       WHERE id = ${row.id}::uuid`;
    await harness.prisma.doctorEmployment.update({
      where: { id: leaver.employmentId },
      data: { endedAt: new Date() },
    });

    const after = dataOf<{ availableActions: string[] }>(
      await request(harness.server)
        .get(`${ME_APPOINTMENTS}/${reference}`)
        .set('Authorization', `Bearer ${me.token}`),
    );
    expect(after.availableActions).toEqual(['cancel']);
    const list = dataOf<{ items: { id: string; availableActions: string[] }[] }>(
      await request(harness.server).get(ME_APPOINTMENTS).set('Authorization', `Bearer ${me.token}`),
    );
    expect(list.items.find((item) => item.id === reference)?.availableActions).toEqual(['cancel']);
    const write = await request(harness.server)
      .post(`${ME_APPOINTMENTS}/${reference}/reschedule-requests`)
      .set('Authorization', `Bearer ${me.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: await publishSlot(doctorA, at('11:00')) });
    expect(write.status).toBe(409);
  });
});

describe('#72 — withdrawing a slot supersedes requests naming it', () => {
  it('supersedes in the withdrawal itself', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const slot = await publishSlot(doctorA, at('11:00'));
    const requestId = await fileRequest(me, reference, slot);

    const response = await request(harness.server)
      .delete(`${PREFIX}/me/published-slots/${slot}`)
      .set('Authorization', `Bearer ${doctorA.token}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await requestStatus(requestId)).toBe('superseded');
  });
});

describe('#76 — time off and off-grid bookings', () => {
  it('time off hides the slot, booking it is 409 slot_taken, and approving it is 409 with the request pending', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const other = await patient(1);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const target = await publishSlot(doctorA, at('15:00'));
    const free = await publishSlot(doctorA, at('16:00'));
    const requestId = await fileRequest(me, reference, target);
    const bookable = await publishSlot(doctorA, at('15:30'));

    await blockTime(doctorA, at('14:50'), at('15:45'));

    const slots = await offered(other, doctorA, at('09:00'), at('17:00'));
    expect(slots).not.toContain(target);
    expect(slots).not.toContain(bookable);
    expect(slots).toContain(free);

    const booking = await book(other, bookable);
    expect(booking.status, JSON.stringify(booking.body)).toBe(409);
    expect(errorBody(booking).code).toBe('slot_taken');

    const approval = await approve(doctorA, requestId);
    expect(approval.status, JSON.stringify(approval.body)).toBe(409);
    expect(errorBody(approval).code).toBe('slot_taken');
    expect(await requestStatus(requestId)).toBe('pending');
    expect((await appointmentRow(reference)).startsAt.toISOString()).toBe(
      at('10:00').toISOString(),
    );
  });

  it('a slot overlapped by an off-grid booking of the doctor is not listed', async () => {
    const at = nextMonday();
    const me = await patient(2);
    const overlapped = await publishSlot(doctorA, at('11:00'));
    const clear = await publishSlot(doctorA, at('12:00'));
    await recordPatientAt(harness.prisma, records[2]!.id, doctorA.hospitalId);

    const offGrid = await request(harness.server)
      .post(STAFF)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({
        patientId: records[2]!.publicId,
        dateTime: at('11:15').toISOString(),
        visitType: 'Consultation',
        reason: 'Follow-up',
      });
    expect(offGrid.status, JSON.stringify(offGrid.body)).toBe(201);

    const slots = await offered(me, doctorA, at('09:00'), at('17:00'));
    expect(slots).not.toContain(overlapped);
    expect(slots).toContain(clear);
  });

});

/**
 * The doctor's buffer (ADR-005 §4 rule 4) at booking time, not only when
 * slots are published (owner decision, 2026-11-29). An existing live
 * appointment — an off-grid one included — is widened by the doctor's
 * configured `bufferMin` on both sides; a slot that meets the widened
 * interval is neither listed nor bookable, nor approvable as a reschedule.
 */
describe('booking buffer — enforced at booking and approval', () => {
  async function withBuffer<T>(minutes: number, work: () => Promise<T>): Promise<T> {
    const { bufferMin: original } = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctorA.doctorId },
      select: { bufferMin: true },
    });
    await harness.prisma.doctor.update({ where: { id: doctorA.doctorId }, data: { bufferMin: minutes } });
    try {
      return await work();
    } finally {
      await harness.prisma.doctor.update({
        where: { id: doctorA.doctorId },
        data: { bufferMin: original },
      });
    }
  }

  async function offGridAt(recordIndex: number, startsAt: Date): Promise<void> {
    await recordPatientAt(harness.prisma, records[recordIndex]!.id, doctorA.hospitalId);
    const response = await request(harness.server)
      .post(STAFF)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({
        patientId: records[recordIndex]!.publicId,
        dateTime: startsAt.toISOString(),
        visitType: 'Consultation',
        reason: 'Follow-up',
      });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
  }

  it('a slot an off-grid booking comes within the buffer of is not listed, and booking it is 409', async () => {
    const at = nextMonday();
    const me = await patient(3);
    const near = await publishSlot(doctorA, at('14:00'));
    await offGridAt(2, at('13:25')); // 30 min: ends 13:55, five minutes before the slot

    await withBuffer(10, async () => {
      expect(await offered(me, doctorA, at('09:00'), at('17:00'))).not.toContain(near);
      const booking = await book(me, near);
      expect(booking.status, JSON.stringify(booking.body)).toBe(409);
      expect(errorBody(booking).code).toBe('slot_taken');
    });
  });

  it('a slot cleared by exactly the buffer is listed and bookable', async () => {
    const at = nextMonday();
    const me = await patient(3);
    const clear = await publishSlot(doctorA, at('14:00'));
    await offGridAt(2, at('13:20')); // ends 13:50: exactly 10 minutes before

    await withBuffer(10, async () => {
      expect(await offered(me, doctorA, at('09:00'), at('17:00'))).toContain(clear);
      const booking = await book(me, clear);
      expect(booking.status, JSON.stringify(booking.body)).toBe(201);
    });
  });

  it('with a zero buffer a back-to-back slot stays bookable', async () => {
    const at = nextMonday();
    const me = await patient(3);
    const adjacent = await publishSlot(doctorA, at('14:00'));
    await offGridAt(2, at('13:30')); // ends exactly at 14:00

    await withBuffer(0, async () => {
      expect(await offered(me, doctorA, at('09:00'), at('17:00'))).toContain(adjacent);
      expect((await book(me, adjacent)).status).toBe(201);
    });
  });

  it('approving a reschedule request onto a slot inside the buffer is 409 and leaves the request pending', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorA, at('10:00')));
    const target = await publishSlot(doctorA, at('14:00'));
    const requestId = await fileRequest(me, reference, target);
    await offGridAt(2, at('13:25'));

    await withBuffer(10, async () => {
      const approval = await approve(doctorA, requestId);
      expect(approval.status, JSON.stringify(approval.body)).toBe(409);
      expect(errorBody(approval).code).toBe('slot_taken');
    });
    expect(await requestStatus(requestId)).toBe('pending');
    expect((await appointmentRow(reference)).startsAt.toISOString()).toBe(at('10:00').toISOString());
  });

  it('two concurrent bookings of slots inside each other’s buffer: exactly one wins', async () => {
    const at = nextMonday();
    const one = await patient(0);
    const two = await patient(1);
    // Published back to back under a zero buffer, then the doctor sets one.
    const first = await publishSlot(doctorA, at('10:00'));
    const second = await publishSlot(doctorA, at('10:30'));

    await withBuffer(10, async () => {
      const [a, b] = await Promise.all([book(one, first), book(two, second)]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const loser = a.status === 409 ? a : b;
      expect(errorBody(loser).code).toBe('slot_taken');
      const left = await offered(one, doctorA, at('09:00'), at('17:00'));
      expect(left).not.toContain(first);
      expect(left).not.toContain(second);
    });
  });
});

/**
 * Review MEDIUM 1–2: the doctor's appointments at a hospital the caller's
 * scope cannot see still occupy the doctor. After a transfer the doctor keeps
 * a live appointment at the hospital they left; at the new hospital neither a
 * patient booking nor the doctor's own booking may land inside its buffer
 * (or on it), and the refusal is a 409 that names nothing it cannot see.
 * Meaningful under the restricted runtime role (`test:e2e:runtime-role`),
 * where RLS confines each request to its hospital.
 */
describe("booking buffer — the doctor's appointments at another hospital", () => {
  it('after a transfer, a slot inside the buffer of an appointment at the old hospital is refused, and so is a doctor-side clash with it', async () => {
    const at = nextMonday();
    const moving = await seedDoctor(`rri-move-${randomUUID().slice(0, 6)}`, doctorA.hospitalId);

    // A live appointment at the old hospital, 13:25–13:55.
    await recordPatientAt(harness.prisma, records[2]!.id, moving.hospitalId);
    const kept = await request(harness.server)
      .post(STAFF)
      .set('Authorization', `Bearer ${moving.token}`)
      .send({
        patientId: records[2]!.publicId,
        dateTime: at('13:25').toISOString(),
        visitType: 'Consultation',
        reason: 'Follow-up',
      });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);

    // Transferred: the old employment ends, a new one starts elsewhere.
    const elsewhere = await fixtureHospital(harness.prisma, `rri_move_${randomUUID().slice(0, 6)}`);
    await harness.prisma.doctorEmployment.update({
      where: { id: moving.employmentId },
      data: { endedAt: new Date() },
    });
    const employment = await harness.prisma.doctorEmployment.create({
      data: { doctorId: moving.doctorId, hospitalId: elsewhere },
      select: { id: true },
    });
    await harness.prisma.doctor.update({
      where: { id: moving.doctorId },
      data: { bufferMin: 10 },
    });
    const user = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: moving.doctorId },
      select: { userId: true, user: { select: { email: true } } },
    });
    await harness.prisma.user.update({
      where: { id: user.userId },
      data: { authzVersion: { increment: 1 } },
    });
    const token = dataOf<{ accessToken: string }>(
      await request(harness.server)
        .post(LOGIN)
        .send({ email: user.user.email, password: PASSWORD, rememberMe: false }),
    ).accessToken;
    await request(harness.server)
      .put(AVAILABILITY)
      .set('Authorization', `Bearer ${token}`)
      .send({ week: week(), defaultDurationMin: 30, bufferMin: 10 })
      .expect(200);
    const moved: Doctor = { token, doctorId: moving.doctorId, hospitalId: elsewhere, employmentId: employment.id };

    // A patient booking 14:00 at the new hospital: five minutes after the
    // kept appointment ends, inside the 10-minute buffer.
    const me = await patient(3);
    const near = await publishSlot(moved, at('14:00'));
    expect(await offered(me, moved, at('09:00'), at('17:00'))).not.toContain(near);
    const booking = await book(me, near);
    expect(booking.status, JSON.stringify(booking.body)).toBe(409);
    expect(errorBody(booking).code).toBe('slot_taken');

    // The doctor's own off-grid booking on top of the kept appointment:
    // a 409, never a 500, and it does not name the appointment it cannot see.
    await recordPatientAt(harness.prisma, records[3]!.id, elsewhere);
    const clash = await request(harness.server)
      .post(STAFF)
      .set('Authorization', `Bearer ${token}`)
      .send({
        patientId: records[3]!.publicId,
        dateTime: at('13:30').toISOString(),
        visitType: 'Consultation',
        reason: 'Follow-up',
      });
    expect(clash.status, JSON.stringify(clash.body)).toBe(409);
    expect(errorBody(clash).code).toBe('slot_conflict');
    // Under the runtime role (RLS on) the old hospital's appointment is not
    // the caller's to see, so its reference must not appear; the owner role
    // bypasses RLS and legitimately sees it.
    // Rule 4 fired (the overlapping-appointment rule), not grid or time off.
    if ((process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '') {
      expect(JSON.stringify(clash.body)).not.toMatch(/APT-/);
      expect(JSON.stringify(clash.body)).toContain('The slot overlaps another appointment of the doctor');
    } else {
      expect(JSON.stringify(clash.body)).toMatch(/The slot overlaps appointment APT-/);
    }
  }, 30_000);
});

describe('#81 — error mapping on book and approve', () => {
  it('a booking whose doctor lock times out answers 503 service_unavailable, not 500', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const slot = await publishSlot(doctorB, at('10:00'));
    const lock = holdDoctorLock(doctorB.doctorId, 7_000);
    await lock.started;

    const response = await book(me, slot);
    await lock.done;
    expect(response.status, JSON.stringify(response.body)).toBe(503);
    expect(errorBody(response).code).toBe('service_unavailable');
    expect(await harness.prisma.appointment.count({ where: { publishedSlotId: slot } })).toBe(0);
  });

  it('an approval whose doctor lock times out answers 503 and leaves the request pending', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const reference = await confirmed(me, await publishSlot(doctorB, at('10:00')), doctorB);
    const requestId = await fileRequest(me, reference, await publishSlot(doctorB, at('11:00')));
    const lock = holdDoctorLock(doctorB.doctorId, 7_000);
    await lock.started;

    const response = await approve(doctorB, requestId);
    await lock.done;
    expect(response.status, JSON.stringify(response.body)).toBe(503);
    expect(errorBody(response).code).toBe('service_unavailable');
    expect(await requestStatus(requestId)).toBe('pending');
  });

  it('a unique violation that is not a slot index is not answered slot_taken', async () => {
    const at = nextMonday();
    const me = await patient(0);
    // A genuine P2002 from the database, on `hospitals_public_id_key`.
    const duplicate = await harness.prisma.hospital
      .create({ data: { publicId: 'hsp_e2e_fixture', name: 'Duplicate' } })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(duplicate).not.toBeNull();
    expect(mentionsConstraint(duplicate, ['hospitals_public_id_key'])).toBe(true);
    vi.spyOn(PatientBookingRepository.prototype, 'book').mockRejectedValueOnce(duplicate);

    const response = await book(me, await publishSlot(doctorA, at('10:00')));
    // Only that it is not mistaken for a slot conflict: how an unrelated
    // database error is answered is the global filter's business, not #81's.
    expect(response.status).not.toBe(409);
    expect(errorBody(response).code).not.toBe('slot_taken');
  });

  it('the doctor-overlap exclusion (as across hospitals) answers 409 slot_taken, not 500', async () => {
    const at = nextMonday();
    const me = await patient(0);
    const other = await patient(1);
    const first = await publishSlot(doctorA, at('10:00'));
    const overlapping = await publishSlot(doctorA, at('10:15'));
    await confirmed(me, first);

    // Under the runtime role the booking scope cannot see the doctor's
    // appointment at another hospital, so the application probe passes and
    // only `appointments_no_overlap` stands. Reproduced here by skipping
    // the probe: the insert then meets the real constraint (23P01).
    vi.spyOn(
      PatientBookingRepository.prototype as unknown as { assertSlotFree: () => Promise<void> },
      'assertSlotFree',
    ).mockResolvedValue(undefined);

    const response = await book(other, overlapping);
    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('slot_taken');
    expect(
      await harness.prisma.appointment.count({ where: { publishedSlotId: overlapping } }),
    ).toBe(0);
  });
});
