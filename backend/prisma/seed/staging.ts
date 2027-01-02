import { randomBytes } from 'node:crypto';

import type { Prisma, PrismaClient } from '../../src/generated/prisma/client';
import type { AppointmentStatus, Weekday } from '../../src/generated/prisma/enums';
import { addCivilDays, startOfCivilDate } from '../../src/modules/appointments/services/civil-day';
import { civilDate, civilMoment } from '../../src/modules/appointments/services/clinic-calendar';
import { findSlotConflict } from '../../src/modules/appointments/services/slot-conflict';
import {
  type AnalyteBounds,
  flagForNumeric,
  formatValue,
  referenceTextFor,
} from '../../src/modules/labs/services/result-grading';
import { isLockNotGranted } from '../../src/shared/database/prisma-errors';

import {
  assertSyntheticDatabase,
  STAGING_HOSPITAL_PREFIX,
  STAGING_MRN_PREFIX,
  STAGING_TESTER_PREFIX,
  STAGING_USER_PREFIX,
  StagingSeedRefused,
} from './staging-guard';

/**
 * Fictional data for a staging database (#494). `docs/STAGING_SEED.md` is the
 * runbook; `staging-guard.ts` decides whether it may run.
 *
 * - **One transaction**, under an advisory lock: a failure or a refusal
 *   leaves nothing, and two runs cannot interleave.
 * - **Create-only.** A hospital, doctor or patient that exists is left exactly
 *   as testers left it, with everything under it: children are written only
 *   together with a parent created in the same run. The one thing a rerun adds
 *   to existing rows is published slots.
 * - **No credential, no administrator.** No account has a password; the
 *   reset flow gives one to whoever reads the mailbox.
 */

const SLOT_WINDOW_DAYS = 14;
const SLOT_MINUTES = 30;
const SLOT_TIMES = ['09:00', '10:00', '11:00', '14:00', '15:00'] as const;
const LAB_TEST_CODE = '4548-4';
const WEEK: readonly Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const NOTE = 'Fictional staging data';

/** The appointments that occupy a doctor (`LIVE_STATUSES` of the appointment repository, which needs Nest). */
const LIVE: AppointmentStatus[] = [
  'SCHEDULED',
  'CONFIRMED',
  'PENDING',
  'RESCHEDULED',
  'AWAITING_PATIENT',
];

interface HospitalSeed {
  readonly key: string;
  readonly name: string;
  readonly timezone: string;
  readonly countryCode: string;
  readonly workingDays: readonly Weekday[];
  readonly doctors: readonly {
    readonly number: number;
    readonly lastName: string;
    /** A department and a specialty of this name are both reference data. */
    readonly field: string;
  }[];
  readonly patients: readonly {
    readonly number: number;
    readonly lastName: string;
    readonly gender: 'FEMALE' | 'MALE';
  }[];
}

const HOSPITALS: readonly HospitalSeed[] = [
  {
    key: 'north',
    name: 'Staging North Hospital (fictional)',
    timezone: 'Africa/Cairo',
    countryCode: 'EG',
    workingDays: ['SUN', 'MON', 'TUE', 'WED', 'THU'],
    doctors: [
      { number: 1, lastName: 'Alder', field: 'Internal Medicine' },
      { number: 2, lastName: 'Birch', field: 'Cardiology' },
    ],
    patients: [
      { number: 1, lastName: 'Amber', gender: 'FEMALE' },
      { number: 2, lastName: 'Basalt', gender: 'MALE' },
    ],
  },
  {
    key: 'south',
    name: 'Staging South Hospital (fictional)',
    timezone: 'Europe/London',
    countryCode: 'GB',
    workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    doctors: [
      { number: 3, lastName: 'Cedar', field: 'Endocrinology' },
      { number: 4, lastName: 'Dogwood', field: 'Neurology' },
    ],
    patients: [
      { number: 3, lastName: 'Coral', gender: 'FEMALE' },
      { number: 4, lastName: 'Dolomite', gender: 'MALE' },
    ],
  },
];

/** RFC 2606 reserves `.test`: no mail to it can leave the staging network. */
const PLACEHOLDER_TESTERS = ['tester-1@staging.medora.test', 'tester-2@staging.medora.test'];

export interface StagingSeedOptions {
  /** The database the operator confirmed. */
  readonly database: string;
  readonly now?: Date;
  readonly acceptTesterRows?: boolean;
  readonly testers?: readonly { readonly line: number; readonly email: string }[] | undefined;
}

export interface StagingSeedResult {
  readonly created: Readonly<
    Record<'hospitals' | 'doctors' | 'patients' | 'testers' | 'slots', number>
  >;
  /** Handles only, in the order given; an address is never returned. */
  readonly testers: readonly { readonly line: number | null; readonly account: string }[];
}

type Tx = Prisma.TransactionClient;

interface DoctorRow {
  readonly id: string;
  readonly userId: string;
  readonly fullName: string;
  readonly employmentId: string;
  readonly hospitalDepartmentId: string;
  readonly departmentId: string;
}

interface HospitalContext {
  readonly seed: HospitalSeed;
  readonly id: string;
  /** Doctors still employed here; a tester may have ended an employment. */
  readonly doctors: DoctorRow[];
}

/** Runs `work` alone, on a database proven to hold nothing but synthetic data. */
function guarded<T>(
  prisma: PrismaClient,
  options: { readonly database: string; readonly acceptTesterRows?: boolean },
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // The guard's raw counts must read the tables Prisma writes, whatever `search_path` the role or URL sets.
      await tx.$executeRaw`SET LOCAL search_path TO public, pg_temp`;
      // Likewise the clock: `options` in the URL replaces the session's UTC, and slots would move and double.
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('medora.seed.staging', 0))`;
      await assertSyntheticDatabase(tx, {
        database: options.database,
        acceptTesterRows: options.acceptTesterRows ?? false,
      });
      return work(tx);
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
}

export function seedStaging(
  prisma: PrismaClient,
  options: StagingSeedOptions,
): Promise<StagingSeedResult> {
  const now = options.now ?? new Date();
  return guarded(prisma, options, async (tx) => {
    const created = { hospitals: 0, doctors: 0, patients: 0, testers: 0, slots: 0 };
    const reference = await referenceRows(tx);
    const contexts: HospitalContext[] = [];

    for (const seed of HOSPITALS) {
      const hospital = await ensureHospital(tx, seed, reference);
      if (hospital.created) created.hospitals += 1;
      const context: HospitalContext = { seed, id: hospital.id, doctors: [] };
      for (const doctor of seed.doctors) {
        if (await ensureDoctor(tx, context, doctor, reference, now)) created.doctors += 1;
        const row = await employedDoctor(tx, context, doctor.number);
        if (row === null) continue;
        context.doctors.push(row);
        created.slots += await publishSlots(tx, context, row, now);
      }
      contexts.push(context);
    }

    for (const context of contexts) {
      for (const [index, patient] of context.seed.patients.entries()) {
        const mrn = `${STAGING_MRN_PREFIX}P-${String(patient.number).padStart(4, '0')}`;
        if ((await tx.patient.findUnique({ where: { mrn }, select: { id: true } })) !== null)
          continue;
        await createPatient(tx, context, reference, now, {
          mrn,
          fullName: `Fictional ${patient.lastName}`,
          gender: patient.gender,
          order: index,
          upcoming: true,
        });
        created.patients += 1;
      }
    }

    const firstRun = created.hospitals === HOSPITALS.length;
    const wanted =
      options.testers ??
      (firstRun ? PLACEHOLDER_TESTERS.map((email) => ({ line: null, email })) : []);
    const testers = await ensureTesters(tx, contexts, reference, now, wanted);
    created.testers = testers.created;
    return { created, testers: testers.accounts };
  });
}

/* ── Reference data (`db:seed:production`) ────────────────────────────── */

interface Reference {
  readonly roles: ReadonlyMap<string, string>;
  readonly departments: ReadonlyMap<string, string>;
  readonly specialties: ReadonlyMap<string, string>;
  readonly visitTypeId: string;
  readonly labTest: Prisma.LabTestCatalogueGetPayload<{ include: { analytes: true } }>;
}

async function referenceRows(tx: Tx): Promise<Reference> {
  const fields = HOSPITALS.flatMap((hospital) => hospital.doctors.map((doctor) => doctor.field));
  const roles = await tx.role.findMany({
    where: { code: { in: ['doctor', 'patient'] } },
    select: { id: true, code: true },
  });
  const departments = await tx.department.findMany({
    where: { name: { in: fields } },
    select: { id: true, name: true },
  });
  const specialties = await tx.specialty.findMany({
    where: { name: { in: fields } },
    select: { id: true, name: true },
  });
  const visitType = await tx.visitType.findUnique({
    where: { code: 'CONSULT' },
    select: { id: true },
  });
  const labTest = await tx.labTestCatalogue.findUnique({
    where: { code: LAB_TEST_CODE },
    include: { analytes: true },
  });
  if (
    roles.length !== 2 ||
    departments.length !== fields.length ||
    specialties.length !== fields.length ||
    visitType === null ||
    labTest === null
  ) {
    throw new StagingSeedRefused(
      'Reference data is missing: run `npm run db:seed:production` first.',
    );
  }
  return {
    roles: new Map(roles.map((row) => [row.code, row.id])),
    departments: new Map(departments.map((row) => [row.name, row.id])),
    specialties: new Map(specialties.map((row) => [row.name, row.id])),
    visitTypeId: visitType.id,
    labTest,
  };
}

function idOf(rows: ReadonlyMap<string, string>, key: string): string {
  const id = rows.get(key);
  if (id === undefined) throw new Error(`Missing reference row: ${key}`);
  return id;
}

/** A `time(0)` value, as Prisma represents one. */
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);

/* ── Hospitals and doctors ────────────────────────────────────────────── */

async function ensureHospital(
  tx: Tx,
  seed: HospitalSeed,
  reference: Reference,
): Promise<{ readonly id: string; readonly created: boolean }> {
  const publicId = `${STAGING_HOSPITAL_PREFIX}${seed.key}`;
  const existing = await tx.hospital.findUnique({ where: { publicId }, select: { id: true } });
  if (existing !== null) return { id: existing.id, created: false };

  const { id } = await tx.hospital.create({
    data: {
      publicId,
      name: seed.name,
      legalName: `${seed.name}, not a real institution`,
      timezone: seed.timezone,
      email: `${seed.key}@staging.medora.test`,
      phone: '+1-555-0100',
      locations: {
        create: {
          name: 'Main building',
          addressLine1: '1 Example Street',
          city: 'Exampleville',
          countryCode: seed.countryCode,
          timezone: seed.timezone,
        },
      },
      clinics: { create: { publicId: `clinic_staging_${seed.key}`, name: 'Outpatient clinic' } },
      departments: {
        create: seed.doctors.map(({ field }) => ({
          name: field,
          description: NOTE,
          catalogueDepartmentId: idOf(reference.departments, field),
        })),
      },
      workingDays: {
        create: WEEK.map((day) => ({
          day,
          open: seed.workingDays.includes(day),
          startTime: time('09:00'),
          endTime: time('17:00'),
        })),
      },
    },
    select: { id: true },
  });
  return { id, created: true };
}

const doctorAccount = (number: number): string => `${STAGING_USER_PREFIX}doctor_${String(number)}`;

async function ensureDoctor(
  tx: Tx,
  context: HospitalContext,
  seed: HospitalSeed['doctors'][number],
  reference: Reference,
  now: Date,
): Promise<boolean> {
  const publicId = doctorAccount(seed.number);
  if ((await tx.user.findUnique({ where: { publicId }, select: { id: true } })) !== null)
    return false;

  const email = `doctor-${String(seed.number)}@staging.medora.test`;
  const roleId = idOf(reference.roles, 'doctor');
  const departmentId = idOf(reference.departments, seed.field);
  const user = await tx.user.create({
    data: {
      publicId,
      firstName: 'Fictional',
      lastName: seed.lastName,
      displayName: `Dr. Fictional ${seed.lastName}`,
      email,
      phone: '+1-555-0110',
      roleId,
      emailVerifiedAt: now,
      termsAcceptedAt: now,
      privacyAcceptedAt: now,
    },
    select: { id: true },
  });
  const doctor = await tx.doctor.create({
    data: {
      userId: user.id,
      fullName: `Dr. Fictional ${seed.lastName}`,
      specialty: seed.field,
      licenseNumber: `STG-NOT-A-LICENSE-${String(seed.number)}`,
      contactEmail: email,
      contactPhone: '+1-555-0110',
      departmentId,
      biography: `${NOTE}. Not a real practitioner.`,
      verificationStatus: 'VERIFIED',
      verifiedAt: now,
      specialties: {
        create: { specialtyId: idOf(reference.specialties, seed.field), isPrimary: true },
      },
    },
    select: { id: true },
  });
  const department = await tx.hospitalDepartment.findFirstOrThrow({
    where: { hospitalId: context.id, catalogueDepartmentId: departmentId },
    select: { id: true },
  });
  const employment = await tx.doctorEmployment.create({
    data: { doctorId: doctor.id, hospitalId: context.id, hospitalDepartmentId: department.id },
    select: { id: true },
  });
  await tx.hospitalRoleAssignment.create({
    data: {
      userId: user.id,
      hospitalId: context.id,
      roleId,
      sourceDoctorEmploymentId: employment.id,
    },
  });
  await tx.doctorAvailability.createMany({
    data: context.seed.workingDays.flatMap((weekday) =>
      [
        { start: '09:00', end: '17:00', isBreak: false },
        { start: '12:00', end: '13:00', isBreak: true },
      ].map((window) => ({
        doctorId: doctor.id,
        hospitalId: context.id,
        doctorEmploymentId: employment.id,
        weekday,
        startTime: time(window.start),
        endTime: time(window.end),
        isBreak: window.isBreak,
      })),
    ),
  });
  return true;
}

/** The seeded doctor while still employed at the seeded hospital, else `null`: a rerun never undoes a staffing change. */
async function employedDoctor(
  tx: Tx,
  context: HospitalContext,
  number: number,
): Promise<DoctorRow | null> {
  const employment = await tx.doctorEmployment.findFirst({
    where: {
      hospitalId: context.id,
      endedAt: null,
      hospitalDepartmentId: { not: null },
      doctor: { is: { deletedAt: null, user: { is: { publicId: doctorAccount(number) } } } },
    },
    select: {
      id: true,
      hospitalDepartmentId: true,
      department: { select: { catalogueDepartmentId: true } },
      doctor: { select: { id: true, userId: true, fullName: true } },
    },
  });
  const departmentId = employment?.department?.catalogueDepartmentId;
  if (employment === null || employment.hospitalDepartmentId === null || departmentId == null)
    return null;
  return {
    ...employment.doctor,
    employmentId: employment.id,
    hospitalDepartmentId: employment.hospitalDepartmentId,
    departmentId,
  };
}

/* ── Published slots ──────────────────────────────────────────────────── */

/** `HH:MM` on a civil date in `timeZone`; a clock change between midnight and then is corrected. */
function atCivilTime(date: string, clock: string, timeZone: string): Date {
  const minutes = (value: string): number =>
    Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const guess = new Date(startOfCivilDate(date, timeZone).getTime() + minutes(clock) * 60_000);
  return new Date(
    guess.getTime() + (minutes(clock) - minutes(civilMoment(guess, timeZone).time)) * 60_000,
  );
}

/**
 * Fills the window [tomorrow, tomorrow + 14 days) of one doctor, by the rules
 * the publish route applies: inside the doctor's CURRENT working hours, clear of time
 * off, live appointments and the doctor's own live slots. A start time that
 * was ever published stays as it is, so a withdrawn slot does not come back
 * and a booked one is not touched. The second run of a day finds every start
 * time taken; a later day adds what the moved window exposes.
 */
async function publishSlots(
  tx: Tx,
  context: HospitalContext,
  doctor: DoctorRow,
  now: Date,
): Promise<number> {
  const { timezone: timeZone } = await tx.hospital.findUniqueOrThrow({
    where: { id: context.id },
    select: { timezone: true },
  });
  // The application's schedule lock (`withDoctorScheduleLock`), held until this transaction commits.
  await tx.$queryRaw`SELECT id::text FROM doctors WHERE id = ${doctor.id}::uuid FOR NO KEY UPDATE`;

  const today = civilDate(now, timeZone);
  const from = startOfCivilDate(addCivilDays(today, 1), timeZone);
  const to = startOfCivilDate(addCivilDays(today, 1 + SLOT_WINDOW_DAYS), timeZone);
  // Whatever reaches into the window started at most a civil day before it.
  const around = { gte: new Date(from.getTime() - 25 * 3_600_000), lt: to };

  const { bufferMin } = await tx.doctor.findUniqueOrThrow({
    where: { id: doctor.id },
    select: { bufferMin: true },
  });
  const windows = await tx.doctorAvailability.findMany({
    where: { doctorEmploymentId: doctor.employmentId },
  });
  const timeOff = await tx.doctorTimeOff.findMany({
    where: { doctorId: doctor.id, startsAt: { lt: to }, endsAt: { gt: from } },
    select: { startsAt: true, endsAt: true },
  });
  const booked = await tx.appointment.findMany({
    where: { doctorId: doctor.id, deletedAt: null, status: { in: LIVE }, startsAt: around },
    select: { publicId: true, startsAt: true, durationMin: true },
  });
  const slots = await tx.publishedSlot.findMany({
    where: { doctorEmploymentId: doctor.employmentId, startsAt: around },
    select: { startsAt: true, durationMinutes: true, withdrawnAt: true },
  });

  const known = new Set(slots.map((slot) => slot.startsAt.getTime()));
  const occupied = slots
    .filter((slot) => slot.withdrawnAt === null)
    .map((slot) => ({ publicId: '', startsAt: slot.startsAt, durationMin: slot.durationMinutes }));

  const wanted = Array.from({ length: SLOT_WINDOW_DAYS }, (_, day) => addCivilDays(today, 1 + day))
    .flatMap((date) => SLOT_TIMES.map((clock) => atCivilTime(date, clock, timeZone)))
    .filter(
      (startsAt) =>
        !known.has(startsAt.getTime()) &&
        findSlotConflict({
          candidate: { startsAt, durationMin: SLOT_MINUTES },
          timeZone,
          bufferMin,
          windows,
          timeOff,
          booked: [...booked, ...occupied],
        }) === null,
    );
  await tx.publishedSlot.createMany({
    data: wanted.map((startsAt) => ({
      hospitalId: context.id,
      doctorEmploymentId: doctor.employmentId,
      startsAt,
      durationMinutes: SLOT_MINUTES,
    })),
  });
  return wanted.length;
}

/* ── Patients ─────────────────────────────────────────────────────────── */

interface PatientSeed {
  readonly mrn: string;
  readonly fullName: string;
  readonly gender: 'FEMALE' | 'MALE';
  /** Spreads patients over the hospital's doctors and past days. */
  readonly order: number;
  /** Also books the doctor's first open slot. Not for testers, who book their own. */
  readonly upcoming: boolean;
  readonly userId?: string;
}

/** The next value of the sequence the application takes its `PT-`, `APT-` and `LAB-` handles from. */
async function nextHandle(tx: Tx, prefix: 'PT' | 'APT' | 'LAB'): Promise<string> {
  const sequence = {
    PT: 'patient_identity_seq',
    APT: 'appointment_reference_seq',
    LAB: 'lab_order_reference_seq',
  }[prefix];
  const rows = await tx.$queryRaw<
    { value: string }[]
  >`SELECT nextval(${sequence}::regclass)::text AS value`;
  return `${prefix}-${rows[0]?.value ?? ''}`;
}

/** A patient with a medical record, a care relationship, a past visit and a normal result at `context`. */
async function createPatient(
  tx: Tx,
  context: HospitalContext,
  reference: Reference,
  now: Date,
  seed: PatientSeed,
): Promise<void> {
  const doctor = context.doctors[seed.order % Math.max(1, context.doctors.length)];
  if (doctor === undefined) {
    throw new StagingSeedRefused(
      `${context.seed.name} has no seeded doctor in active employment, so no patient can be added there. ` +
        'Restore one through the application, or reset staging.',
    );
  }
  const timeZone = context.seed.timezone;
  const visitedAt = atCivilTime(pastWorkingDay(context.seed, now, seed.order), '10:00', timeZone);
  const minutesAfterVisit = (minutes: number): Date =>
    new Date(visitedAt.getTime() + minutes * 60_000);

  const patient = await tx.patient.create({
    data: {
      publicId: await nextHandle(tx, 'PT'),
      mrn: seed.mrn,
      fullName: seed.fullName,
      dateOfBirth: new Date('1990-01-01'),
      gender: seed.gender,
      bloodType: 'O_POSITIVE',
      phone: '+1-555-0120',
      address: '1 Example Street, Exampleville',
      registeredAt: visitedAt,
      lastVisitAt: visitedAt,
      assignedDoctorId: doctor.id,
      ...(seed.userId === undefined ? {} : { userId: seed.userId }),
    },
    select: { id: true },
  });
  const record = await tx.hospitalMedicalRecord.create({
    data: { patientId: patient.id, hospitalId: context.id },
    select: { id: true },
  });
  await tx.hospitalPatientState.updateMany({
    where: { hospitalMedicalRecordId: record.id },
    data: { medicalNotes: `${NOTE}. Not a real person.` },
  });
  const owned = {
    patientId: patient.id,
    hospitalId: context.id,
    hospitalMedicalRecordId: record.id,
    doctorEmploymentId: doctor.employmentId,
  };
  await tx.patientDoctorAssignment.create({
    data: { ...owned, doctorId: doctor.id, role: 'primary' },
  });

  const visit = {
    ...owned,
    doctorId: doctor.id,
    departmentId: doctor.departmentId,
    hospitalDepartmentId: doctor.hospitalDepartmentId,
    visitTypeId: reference.visitTypeId,
    durationMin: SLOT_MINUTES,
    reason: 'Fictional staging appointment',
  };
  await tx.appointment.create({
    data: {
      ...visit,
      publicId: await nextHandle(tx, 'APT'),
      startsAt: visitedAt,
      status: 'COMPLETED',
      completedAt: minutesAfterVisit(SLOT_MINUTES),
    },
  });

  await tx.labOrder.create({
    data: {
      ...owned,
      publicId: await nextHandle(tx, 'LAB'),
      testId: reference.labTest.id,
      departmentId: doctor.departmentId,
      hospitalDepartmentId: doctor.hospitalDepartmentId,
      orderedBy: doctor.id,
      clinicalIndication: NOTE,
      status: 'COMPLETED',
      requestedAt: visitedAt,
      collectedAt: minutesAfterVisit(30),
      completedAt: minutesAfterVisit(120),
      reviewedAt: minutesAfterVisit(150),
      reviewedBy: doctor.userId,
      specimen: {
        create: {
          type: reference.labTest.specimenType,
          container: reference.labTest.container,
          collectionSite: 'Fictional',
          collectedBy: 'Fictional laboratory',
          collectedAt: minutesAfterVisit(30),
          volume: '1 mL',
        },
      },
      results: {
        create: reference.labTest.analytes.map((spec) =>
          normalResult(spec, doctor, minutesAfterVisit(120)),
        ),
      },
      timeline: {
        create: [
          {
            kind: 'ORDERED' as const,
            occurredAt: visitedAt,
            actor: doctor.fullName,
            actorId: doctor.userId,
          },
          {
            kind: 'COLLECTED' as const,
            occurredAt: minutesAfterVisit(30),
            actor: 'Fictional laboratory',
          },
          {
            kind: 'RESULTED' as const,
            occurredAt: minutesAfterVisit(120),
            actor: 'Fictional laboratory',
          },
        ],
      },
    },
  });

  if (!seed.upcoming) return;
  const slot = await tx.publishedSlot.findFirst({
    where: {
      doctorEmploymentId: doctor.employmentId,
      withdrawnAt: null,
      startsAt: { gt: now },
      durationMinutes: SLOT_MINUTES,
      appointments: { none: {} },
    },
    orderBy: { startsAt: 'asc' },
    select: { id: true, startsAt: true },
  });
  if (slot === null) return;
  await tx.appointment.create({
    data: {
      ...visit,
      publicId: await nextHandle(tx, 'APT'),
      startsAt: slot.startsAt,
      status: 'CONFIRMED',
      publishedSlotId: slot.id,
    },
  });
}

/** The working day `order` + 1 working days before today. */
function pastWorkingDay(seed: HospitalSeed, now: Date, order: number): string {
  let date = civilDate(now, seed.timezone);
  let remaining = order + 1;
  while (remaining > 0) {
    date = addCivilDays(date, -1);
    // Noon UTC of the civil date: the weekday is the date's own.
    if (seed.workingDays.includes(civilMoment(new Date(`${date}T12:00:00Z`), 'UTC').weekday))
      remaining -= 1;
  }
  return date;
}

/** The middle of the catalogue's own reference range: neutral, and no clinical rule of its own. */
function normalResult(
  spec: Reference['labTest']['analytes'][number],
  doctor: DoctorRow,
  resultedAt: Date,
): Prisma.LabResultUncheckedCreateWithoutOrderInput {
  if (spec.refLow === null || spec.refHigh === null) {
    throw new StagingSeedRefused(
      `Laboratory test ${LAB_TEST_CODE} has no two-sided reference range.`,
    );
  }
  const bounds: AnalyteBounds = {
    refLow: spec.refLow.toNumber(),
    refHigh: spec.refHigh.toNumber(),
    criticalLow: spec.criticalLow?.toNumber() ?? null,
    criticalHigh: spec.criticalHigh?.toNumber() ?? null,
    decimals: spec.decimals ?? 0,
    qualitativeOptions: spec.qualitativeOptions,
  };
  const valueText = formatValue(
    (spec.refLow.toNumber() + spec.refHigh.toNumber()) / 2,
    bounds.decimals,
  );
  return {
    analyteSpecId: spec.id,
    analyte: spec.analyte,
    valueText,
    valueNumeric: valueText,
    unit: spec.unit,
    refLow: spec.refLow,
    refHigh: spec.refHigh,
    refText: referenceTextFor(bounds),
    flag: flagForNumeric(Number(valueText), bounds),
    resultedAt,
    verifiedBy: doctor.userId,
  };
}

/* ── Testers ──────────────────────────────────────────────────────────── */

/**
 * One patient account per address, linked to a patient record of its own.
 * Without a list, only the first run makes two placeholder accounts: a later
 * run that just adds slots must not invent testers, even if all were removed.
 *
 * The address is stored as verified. Nobody can sign in until a password is
 * set, and that takes a link sent to this address, which is the same proof.
 */
async function ensureTesters(
  tx: Tx,
  contexts: readonly HospitalContext[],
  reference: Reference,
  now: Date,
  wanted: readonly { readonly line: number | null; readonly email: string }[],
): Promise<{ readonly created: number; readonly accounts: StagingSeedResult['testers'] }> {
  const existing = await tx.user.count({
    where: { publicId: { startsWith: STAGING_TESTER_PREFIX } },
  });

  const accounts: { line: number | null; account: string }[] = [];
  let created = 0;
  for (const { line, email } of wanted) {
    const holder = await tx.user.findUnique({ where: { email }, select: { publicId: true } });
    if (holder !== null) {
      if (!holder.publicId.startsWith(STAGING_TESTER_PREFIX)) {
        throw new StagingSeedRefused(
          `Testers file, line ${String(line)}: the address already belongs to an account this seed did not create.`,
        );
      }
      accounts.push({ line, account: holder.publicId });
      continue;
    }

    const handle = randomBytes(6).toString('hex');
    const order = existing + created;
    const context = contexts[order % contexts.length];
    if (context === undefined) throw new Error('No staging hospital');
    const user = await tx.user.create({
      data: {
        publicId: `${STAGING_TESTER_PREFIX}${handle}`,
        firstName: 'Fictional',
        lastName: `Tester ${handle}`,
        displayName: `Fictional Tester ${handle}`,
        email,
        phone: '+1-555-0130',
        roleId: idOf(reference.roles, 'patient'),
        emailVerifiedAt: now,
        termsAcceptedAt: now,
        privacyAcceptedAt: now,
      },
      select: { id: true, publicId: true },
    });
    await createPatient(tx, context, reference, now, {
      mrn: `${STAGING_MRN_PREFIX}T-${handle}`,
      fullName: `Fictional Tester ${handle}`,
      gender: 'FEMALE',
      order: Math.floor(order / contexts.length),
      upcoming: false,
      userId: user.id,
    });
    accounts.push({ line, account: user.publicId });
    created += 1;
  }
  return { created, accounts };
}

/**
 * Deletes one tester account and its patient data, in one transaction and
 * under the same guards. Only an account and a record that both carry the
 * seed's markers qualify, and only the record made for that account: staff can
 * unlink and relink records, and another tester's must never be deleted.
 *
 * It bypasses no protection: a legal hold, an uploaded file or a row about
 * another patient that would go with the account refuses, and a row PostgreSQL
 * will not release (an access grant, an information request) fails the
 * transaction, which then changes nothing. The audit ledger and the event
 * outbox are left alone. Then only a full reset removes everything
 * (`docs/STAGING_SEED.md`).
 */
export function removeStagingTester(
  prisma: PrismaClient,
  options: {
    readonly database: string;
    readonly acceptTesterRows?: boolean;
    readonly account: string;
  },
): Promise<void> {
  return guarded(prisma, options, async (tx) => {
    const mrn = `${STAGING_MRN_PREFIX}T-${options.account.slice(STAGING_TESTER_PREFIX.length)}`;
    // Taken before anything is read, so no hold can be placed and no record relinked between
    // the checks and the deletes. One already under way is waited for.
    await tx.$executeRaw`LOCK TABLE retention_policies, legal_holds IN SHARE MODE`;
    await tx.$queryRaw`SELECT id FROM users WHERE public_id = ${options.account} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM patients WHERE mrn = ${mrn} FOR UPDATE`;

    const user = options.account.startsWith(STAGING_TESTER_PREFIX)
      ? await tx.user.findUnique({
          where: { publicId: options.account },
          select: { id: true, email: true, patient: { select: { mrn: true } } },
        })
      : null;
    if (user === null) throw new StagingSeedRefused('No tester account of this seed has that id.');
    if (user.patient !== null && user.patient.mrn !== mrn) {
      throw new StagingSeedRefused(
        'The account is linked to a patient record this seed did not create for it; nothing was deleted.',
      );
    }
    // Found by handle, not by link: staff may have unlinked it.
    const own = await tx.patient.findUnique({ where: { mrn }, select: { id: true, userId: true } });
    if (own !== null && own.userId !== null && own.userId !== user.id) {
      throw new StagingSeedRefused(
        "The tester's patient record is now linked to another account; nothing was deleted.",
      );
    }
    const patientId = own?.id;
    const subjects = patientId === undefined ? [user.id] : [user.id, patientId];
    // Attaching a file share-locks only its parent, so the parents are locked before files are counted.
    // NOWAIT: the application may hold one while it waits for the patient locked above.
    await tx.$queryRaw`SELECT id FROM lab_orders WHERE patient_id = ANY(${subjects}::uuid[]) FOR UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT id FROM medical_records WHERE patient_id = ANY(${subjects}::uuid[]) FOR UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT id FROM conversations WHERE patient_id = ANY(${subjects}::uuid[]) FOR UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT id FROM messages WHERE author_id = ${user.id}::uuid OR conversation_id IN
      (SELECT id FROM conversations WHERE patient_id = ANY(${subjects}::uuid[])) FOR UPDATE NOWAIT`;
    // `others`: every table a delete of the account reaches that can be about a patient. A doctor
    // profile counts as a whole: patient assignments and hospital schedules go with it. Invitations
    // the account sent are someone else's too.
    // `holds`: a hold on any retention category counts, because removal touches most of them. Any other
    // row with a hospital has a medical record there; queue and waiting-room entries need none.
    const [blockers] = await tx.$queryRaw<{ others: number; holds: number; files: number }[]>`
      SELECT ((SELECT count(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id
                WHERE m.author_id = ${user.id}::uuid AND NOT c.patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM conversation_participants p JOIN conversations c ON c.id = p.conversation_id
                  WHERE p.user_id = ${user.id}::uuid AND NOT c.patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM notifications WHERE recipient_id = ${user.id}::uuid AND NOT patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM ai_conversations WHERE owner_id = ${user.id}::uuid AND NOT patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM patient_access_grants WHERE grantee_user_id = ${user.id}::uuid AND NOT patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM admin_invitations WHERE invited_by = ${user.id}::uuid)
              + (SELECT count(*) FROM doctors WHERE user_id = ${user.id}::uuid))::int AS others,
             ((SELECT count(*) FROM retention_policies WHERE legal_hold)
              + (SELECT count(*) FROM legal_holds WHERE released_at IS NULL AND (subject_id = ANY(${subjects}::uuid[])
               OR subject_id IN (SELECT hospital_id FROM hospital_medical_records WHERE patient_id = ANY(${subjects}::uuid[])
                                 UNION SELECT hospital_id FROM queue_entries WHERE patient_id = ANY(${subjects}::uuid[])
                                 UNION SELECT hospital_id FROM waiting_room_entries WHERE patient_id = ANY(${subjects}::uuid[])))))::int AS holds,
             ((SELECT count(*) FROM files WHERE uploaded_by = ${user.id}::uuid)
              + (SELECT count(*) FROM patient_documents WHERE patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM record_attachments a JOIN medical_records r ON r.id = a.record_id WHERE r.patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM lab_attachments a JOIN lab_orders o ON o.id = a.lab_order_id WHERE o.patient_id = ANY(${subjects}::uuid[]))
              + (SELECT count(*) FROM message_attachments a JOIN messages m ON m.id = a.message_id
                   JOIN conversations c ON c.id = m.conversation_id
                  WHERE m.author_id = ${user.id}::uuid OR c.patient_id = ANY(${subjects}::uuid[])))::int AS files`;
    if (blockers === undefined || blockers.holds > 0) {
      throw new StagingSeedRefused(
        'The tester, a hospital holding their record, or a retention category is under a legal hold; nothing was deleted.',
      );
    }
    if (blockers.others > 0) {
      throw new StagingSeedRefused(
        'Removing the tester would also delete data about another patient, a doctor profile or invitations they sent; nothing was deleted. Reset staging instead.',
      );
    }
    if (blockers.files > 0) {
      throw new StagingSeedRefused(
        'The tester has uploaded files, whose content is in object storage; nothing was deleted. Reset staging instead.',
      );
    }

    if (patientId !== undefined) {
      const where = { patientId };
      // Children of the medical record first: it restricts its own deletion.
      await tx.aiConversation.deleteMany({ where });
      await tx.notification.deleteMany({ where });
      await tx.conversation.deleteMany({ where });
      await tx.queueEntry.deleteMany({ where });
      await tx.waitingRoomEntry.deleteMany({ where });
      await tx.patientVitalSign.deleteMany({ where });
      await tx.patientMedication.deleteMany({ where });
      await tx.patientStudy.deleteMany({ where });
      await tx.patientNote.deleteMany({ where });
      await tx.patientMedicalHistory.deleteMany({ where });
      await tx.patientClinicalAlert.deleteMany({ where });
      await tx.patientAllergy.deleteMany({ where });
      await tx.patientDoctorAssignment.deleteMany({ where });
      await tx.hospitalMedicalRecordCondition.deleteMany({ where });
      await tx.prescription.deleteMany({ where });
      await tx.medicalRecord.deleteMany({ where });
      await tx.labOrder.deleteMany({ where });
      await tx.appointment.deleteMany({ where });
      await tx.hospitalMedicalRecord.deleteMany({ where });
      await tx.patient.delete({ where: { id: patientId } });
    }
    await tx.message.deleteMany({ where: { authorId: user.id } });
    // Sign-in history outlives its user by design and keeps the address that was typed.
    await tx.loginEvent.deleteMany({
      where: { OR: [{ userId: user.id }, { attemptedEmail: user.email }] },
    });
    await tx.user.delete({ where: { id: user.id } });
  }).catch((error: unknown) => {
    if (!isLockNotGranted(error)) throw error;
    throw new StagingSeedRefused(
      "The tester's data is being changed right now; nothing was deleted. Try again.",
    );
  });
}
