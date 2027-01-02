/**
 * Synthetic hospital dataset for performance work (RM M32).
 *
 *   PERF_PASSWORD=… DATABASE_URL=postgresql://…/medora_perf_… \
 *     npx tsx perf/dataset/generate.ts --scale small|medium|large [--hospitals N]
 *
 * `--hospitals` (default 1) spreads the same doctors and patients over N
 * hospitals (#119). With 1 every count and its spread over the doctors is
 * what it was before the option existed (`compare/fingerprint.sql`).
 *
 * ## It refuses every database that is not a disposable benchmark one
 *
 * Three guards, all before the first write:
 *
 *  1. The database **name** must start with `medora_perf`. The test
 *     database (`medora_test`), a developer database and any production
 *     name fail here.
 *  2. `APP_ENV` must not be `production`.
 *  3. The database must hold **no user that is not synthetic**: every
 *     `users.email` must end in `@perf.medora.test`. A database with one
 *     real account in it is not a benchmark database, whatever its name.
 *
 * The schema must already be migrated and the reference data seeded
 * (`db:deploy` then `db:seed:production`) — this script writes facts, not
 * vocabularies, and reads the vocabularies the seed wrote.
 *
 * ## What it writes
 *
 * Nothing real: names from short fixed lists, phone numbers in a reserved
 * range, `@perf.medora.test` addresses. Deterministic for a given
 * `PERF_SEED`, so two runs at one scale produce the same dataset and two
 * benchmarks compare like with like. Distributions are skewed the way a
 * clinic's are rather than uniform (see `perf/README.md`).
 *
 * `--hospitals N` (default 1) spreads the same volumes over N hospitals. With
 * more than one, a small share of the patients is known at two of them. The
 * default writes exactly what it wrote before the option existed: every extra
 * draw comes from a sequence of its own.
 *
 * Accounts: `perf-doctor-NNN@perf.medora.test`, all with `PERF_PASSWORD`
 * (required; never defaulted, never logged), and one Platform Admin,
 * `perf-admin@perf.medora.test`, that the load suite pages the audit log
 * as. The ledger is administrator-only (the hospital-scoped ledger, T6),
 * and an administrator signs in only with a second factor (ADR-035 §7),
 * so the admin is enrolled in TOTP. Its key is derived from
 * `PERF_PASSWORD` (`perfTotpKey`), which k6 derives the same way: no
 * credential becomes a constant in the repository.
 */

import 'dotenv/config';

import { createHash } from 'node:crypto';

import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';

import type { ConfigService } from '../../src/config';
import { PrismaClient, type Prisma } from '../../src/generated/prisma/client';
import { EnvelopeService } from '../../src/shared/crypto/envelope.service';

type Scale = 'small' | 'medium' | 'large';

interface Volumes {
  readonly doctors: number;
  readonly patients: number;
  /** Mean appointments per patient. */
  readonly appointmentsPerPatient: number;
  readonly recordsPerPatient: number;
  readonly prescriptionsPerPatient: number;
  readonly labOrdersPerPatient: number;
  /** Mean notifications per doctor. */
  readonly notificationsPerDoctor: number;
  readonly conversations: number;
  readonly messagesPerConversation: number;
  readonly auditEvents: number;
}

export const SCALES: Readonly<Record<Scale, Volumes>> = {
  small: {
    doctors: 10,
    patients: 2_000,
    appointmentsPerPatient: 5,
    recordsPerPatient: 2,
    prescriptionsPerPatient: 1.5,
    labOrdersPerPatient: 1.5,
    notificationsPerDoctor: 2_000,
    conversations: 200,
    messagesPerConversation: 20,
    auditEvents: 20_000,
  },
  medium: {
    doctors: 40,
    patients: 20_000,
    appointmentsPerPatient: 6,
    recordsPerPatient: 2,
    prescriptionsPerPatient: 1.5,
    labOrdersPerPatient: 1.5,
    notificationsPerDoctor: 5_000,
    conversations: 2_000,
    messagesPerConversation: 20,
    auditEvents: 300_000,
  },
  large: {
    doctors: 120,
    patients: 100_000,
    appointmentsPerPatient: 6,
    recordsPerPatient: 2,
    prescriptionsPerPatient: 1.5,
    labOrdersPerPatient: 1.5,
    notificationsPerDoctor: 8_000,
    conversations: 8_000,
    messagesPerConversation: 25,
    auditEvents: 1_500_000,
  },
};

const BATCH = 5_000;
const DAY = 24 * 60 * 60 * 1_000;
/** With several hospitals: the share of patients who also have a record at a second one. */
const SHARED_PATIENTS = 0.05;
/** The share of a shared patient's activity that happens at the second hospital. */
const SECOND_HOSPITAL_ACTIVITY = 0.3;
const EMAIL_DOMAIN = 'perf.medora.test';

/**
 * The perf admin's TOTP key: the first 20 bytes of
 * SHA-256(`medora-perf-totp:` + PERF_PASSWORD). `perf/k6/medora.js`
 * derives the same bytes to answer the sign-in challenge.
 */
function perfTotpKey(password: string): Buffer {
  return createHash('sha256').update(`medora-perf-totp:${password}`).digest().subarray(0, 20);
}

/** RFC 4648 base32, unpadded — the form the TOTP service stores. */
function base32(bytes: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is required`);
  return value;
}

const FIRST = [
  'Amira',
  'Omar',
  'Layla',
  'Karim',
  'Nour',
  'Youssef',
  'Salma',
  'Hassan',
  'Mona',
  'Tarek',
  'Dina',
  'Ali',
  'Rana',
  'Fadi',
  'Hala',
  'Sami',
];
const LAST = [
  'Haddad',
  'Mansour',
  'Khalil',
  'Saleh',
  'Nasser',
  'Farouk',
  'Aziz',
  'Rahman',
  'Darwish',
  'Hamdan',
  'Ibrahim',
  'Zaki',
];
const SPECIALTIES = [
  'Cardiology',
  'Internal Medicine',
  'Pediatrics',
  'Neurology',
  'Dermatology',
  'Orthopedics',
  'Endocrinology',
];
const COMPLAINTS = [
  'Headache for two weeks',
  'Chest pain on exertion',
  'Persistent cough',
  'Lower back pain',
  'Fatigue and weight loss',
  'Rash on forearms',
  'Follow-up of hypertension',
  'Shortness of breath',
];

/** Mulberry32 — small, fast, and the same sequence for the same seed. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * `--hospitals N`. At least two doctors each: a second doctor on a chart and
 * the other side of a conversation are always colleagues.
 */
function hospitalsArgument(scale: Scale): number {
  const at = process.argv.indexOf('--hospitals');
  if (at === -1) return 1;
  const value = process.argv[at + 1] ?? '';
  const most = Math.floor(SCALES[scale].doctors / 2);
  if (!/^[1-9]\d*$/.test(value) || Number(value) > most) {
    throw new Error(`--hospitals must be 1 to ${String(most)} at scale "${scale}"`);
  }
  return Number(value);
}

function main(): Promise<void> {
  const scale = (process.argv[process.argv.indexOf('--scale') + 1] ?? 'small') as Scale;
  if (!(scale in SCALES)) throw new Error(`Unknown scale "${scale}" — small, medium or large`);
  const hospitalCount = hospitalsArgument(scale);

  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is not set');
  const password = process.env['PERF_PASSWORD'];
  if (password === undefined || password.length < 12) {
    throw new Error('PERF_PASSWORD must be set (12+ characters); it is never defaulted');
  }

  const database = new URL(url).pathname.replace(/^\//, '');
  if (!database.startsWith('medora_perf')) {
    throw new Error(`Refusing database "${database}": the name must start with "medora_perf"`);
  }
  if (process.env['APP_ENV'] === 'production') throw new Error('Refusing APP_ENV=production');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  return generate(prisma, scale, hospitalCount, password).finally(() => prisma.$disconnect());
}

async function generate(
  prisma: PrismaClient,
  scale: Scale,
  hospitalCount: number,
  password: string,
): Promise<void> {
  const real = await prisma.user.count({
    where: { NOT: { email: { endsWith: `@${EMAIL_DOMAIN}` } } },
  });
  if (real > 0) {
    throw new Error(`Refusing: the database holds ${String(real)} non-synthetic user(s)`);
  }
  if ((await prisma.user.count()) > 0) {
    throw new Error('Refusing: synthetic data is already present — drop and recreate the database');
  }

  const v = SCALES[scale];
  const seed = Number(process.env['PERF_SEED'] ?? 32);
  const random = rng(seed);
  /** Only for what a second hospital adds, so `random` draws the same whatever N is. */
  const sharedRandom = rng(seed + 1);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  /**
   * An index in [0, n) skewed toward the front — log-uniform, so index i
   * is chosen with weight ≈ 1/(i+1): a few doctors carry long lists.
   */
  const skewed = (n: number): number => Math.min(n - 1, Math.floor(n ** random()) - 1);
  const now = Date.now();
  const started = Date.now();
  const log = (what: string, count: number) =>
    console.info(
      `${what.padEnd(22)} ${String(count).padStart(9)}  (${String(Math.round((Date.now() - started) / 1000))} s)`,
    );

  const [doctorRole, adminRole, visitTypes, medications, labTests, departments] = await Promise.all(
    [
      prisma.role.findUniqueOrThrow({ where: { code: 'doctor' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'admin' } }),
      prisma.visitType.findMany({ select: { id: true, name: true } }),
      prisma.medication.findMany({
        select: {
          id: true,
          route: true,
          strengths: { select: { strength: true }, orderBy: { position: 'asc' } },
        },
      }),
      prisma.labTestCatalogue.findMany({ select: { id: true } }),
      prisma.department.findMany({ select: { id: true, name: true } }),
    ],
  );
  if (visitTypes.length === 0 || medications.length === 0 || labTests.length === 0) {
    throw new Error('Reference data missing — run `npm run db:seed:production` first');
  }

  // ── Doctors ────────────────────────────────────────────────────────
  const passwordHash = await hash(password);
  const doctorUsers: Prisma.UserCreateManyInput[] = [];
  for (let i = 1; i <= v.doctors; i += 1) {
    const n = String(i).padStart(3, '0');
    const first = pick(FIRST);
    const last = pick(LAST);
    doctorUsers.push({
      publicId: `usr_perf_${n}`,
      firstName: first,
      lastName: last,
      displayName: `Dr. ${first} ${last}`,
      email: `perf-doctor-${n}@${EMAIL_DOMAIN}`,
      phone: `+20 100 000 ${n.padStart(4, '0')}`,
      roleId: doctorRole.id,
      termsAcceptedAt: new Date(now - 400 * DAY),
      privacyAcceptedAt: new Date(now - 400 * DAY),
      emailVerifiedAt: new Date(now - 400 * DAY),
    });
  }
  await prisma.user.createMany({ data: doctorUsers });
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
    select: { id: true, publicId: true, displayName: true },
    orderBy: { publicId: 'asc' },
  });
  await prisma.userCredential.createMany({
    data: users.map((user) => ({ userId: user.id, passwordHash })),
  });
  await prisma.doctor.createMany({
    data: users.map((user, index) => ({
      userId: user.id,
      fullName: user.displayName,
      specialty: SPECIALTIES[index % SPECIALTIES.length] as string,
      licenseNumber: `PERF-LIC-${String(index + 1).padStart(5, '0')}`,
      contactEmail: `perf-doctor-${String(index + 1).padStart(3, '0')}@${EMAIL_DOMAIN}`,
      contactPhone: `+20 100 000 ${String(index + 1).padStart(4, '0')}`,
      departmentId: (departments[index % departments.length] as { id: string }).id,
    })),
  });
  const doctors = await prisma.doctor.findMany({
    select: { id: true, userId: true },
    orderBy: { licenseNumber: 'asc' },
  });
  log('doctors', doctors.length);

  // ── The auditor: a Platform Admin with a TOTP factor ───────────────
  // Created after the doctors, so the doctor queries above never see it.
  const admin = await prisma.user.create({
    data: {
      publicId: 'usr_perf_admin',
      firstName: 'Perf',
      lastName: 'Auditor',
      displayName: 'Perf Auditor',
      email: `perf-admin@${EMAIL_DOMAIN}`,
      phone: '+20 100 000 9999',
      roleId: adminRole.id,
      twoFactorEnabled: true,
      termsAcceptedAt: new Date(now - 400 * DAY),
      privacyAcceptedAt: new Date(now - 400 * DAY),
      emailVerifiedAt: new Date(now - 400 * DAY),
    },
    select: { id: true },
  });
  const envelope = new EnvelopeService({
    env: { DATA_ENCRYPTION_KEY: requiredEnv('DATA_ENCRYPTION_KEY') },
  } as unknown as ConfigService);
  await prisma.userCredential.create({
    data: {
      userId: admin.id,
      passwordHash,
      totpSecretEnc: envelope.encrypt(base32(perfTotpKey(password))),
    },
  });
  await prisma.platformAdminGrant.create({
    data: { userId: admin.id, reason: 'Synthetic performance dataset: the audit-log reader' },
  });
  log('platform admin', 1);

  // ── Hospitals and employments (multi-hospital model) ────────────────
  // A doctor reaches clinical routes only with clinical standing: verified,
  // actively practising, and an active employment at a hospital (owner
  // decision #18; L6). Without it every route the k6 suite reads answers
  // 403 `clinical_standing_required`. The data below is attributed to that
  // hospital, through each patient's Hospital Medical Record (DR-05), as the
  // application itself writes it.
  const hospitals: { id: string }[] = [];
  for (let h = 1; h <= hospitalCount; h += 1) {
    hospitals.push(
      await prisma.hospital.create({
        data:
          h === 1
            ? { publicId: 'hsp_perf', name: 'Perf Synthetic Hospital' }
            : {
                publicId: `hsp_perf_${String(h)}`,
                name: `Perf Synthetic Hospital ${String(h)}`,
              },
        select: { id: true },
      }),
    );
  }
  // Doctors take turns, each with one active employment.
  const colleaguesAt = new Map(
    hospitals.map((hospital, h) => [
      hospital.id,
      doctors.filter((_, index) => index % hospitals.length === h),
    ]),
  );
  const hospitalOf = new Map(
    [...colleaguesAt].flatMap(([hospitalId, staff]) =>
      staff.map((doctor) => [doctor.id, hospitalId] as const),
    ),
  );
  const colleaguesOf = (doctorId: string) =>
    colleaguesAt.get(hospitalOf.get(doctorId) as string) as typeof doctors;
  if (hospitals.length > 1) log('hospitals', hospitals.length);
  await prisma.doctor.updateMany({
    where: { id: { in: doctors.map((doctor) => doctor.id) } },
    data: { verificationStatus: 'VERIFIED', practiceStatus: 'ACTIVE' },
  });
  await prisma.doctorEmployment.createMany({
    data: doctors.map((doctor) => ({
      doctorId: doctor.id,
      hospitalId: hospitalOf.get(doctor.id) as string,
    })),
  });
  const employmentOf = new Map(
    (await prisma.doctorEmployment.findMany({ select: { id: true, doctorId: true } })).map(
      (employment) => [employment.doctorId, employment.id],
    ),
  );

  // ── Patients and their care relationships ──────────────────────────
  const mrns = new Set<string>();
  const patientRows: Prisma.PatientCreateManyInput[] = [];
  for (let i = 0; i < v.patients; i += 1) {
    let mrn: string;
    do {
      const digits = String(Math.floor(random() * 1_000_000)).padStart(6, '0');
      mrn = `${digits.slice(0, 4)}-${digits.slice(4)}`;
    } while (mrns.has(mrn));
    mrns.add(mrn);
    const age = Math.floor(random() ** 0.8 * 92);
    patientRows.push({
      publicId: `PT-${String(100_000 + i)}`,
      mrn,
      fullName: `${pick(FIRST)} ${pick(LAST)} ${pick(LAST)}`,
      dateOfBirth: new Date(now - (age * 365 + Math.floor(random() * 365)) * DAY),
      gender: random() < 0.5 ? 'FEMALE' : 'MALE',
      bloodType: pick([
        'A_POSITIVE',
        'A_NEGATIVE',
        'B_POSITIVE',
        'O_POSITIVE',
        'O_NEGATIVE',
        'AB_POSITIVE',
      ] as const),
      phone: `+20 109 ${String(100 + (i % 900))} ${String(1000 + (i % 9000))}`,
      status: pick([
        'ACTIVE',
        'ACTIVE',
        'ACTIVE',
        'UNDER_TREATMENT',
        'FOLLOW_UP',
        'DISCHARGED',
        'CRITICAL',
      ] as const),
      riskLevel: pick(['LOW', 'LOW', 'MEDIUM', 'MEDIUM', 'HIGH', 'CRITICAL'] as const),
      registeredAt: new Date(now - Math.floor(random() * 3 * 365) * DAY),
    });
  }
  for (let i = 0; i < patientRows.length; i += BATCH) {
    await prisma.patient.createMany({ data: patientRows.slice(i, i + BATCH) });
  }
  const patients = await prisma.patient.findMany({
    select: { id: true },
    orderBy: { publicId: 'asc' },
  });
  log('patients', patients.length);

  // A patient's primary doctor is skewed: a few doctors carry large lists.
  // The patient's hospital is that doctor's, so hospitals differ in size too.
  const primaryOf = patients.map(
    () => doctors[skewed(doctors.length)] as { id: string; userId: string },
  );
  // A shared patient's primary doctor at the second hospital.
  const secondOf = primaryOf.map((primary) => {
    if (hospitals.length === 1 || sharedRandom() >= SHARED_PATIENTS) return undefined;
    const home = hospitalOf.get(primary.id);
    const elsewhere = doctors.filter((doctor) => hospitalOf.get(doctor.id) !== home);
    return elsewhere[Math.floor(sharedRandom() * elsewhere.length)];
  });
  /** The doctor of one visit, order or prescription of patient `index`. */
  const attending = (index: number): { id: string; userId: string } => {
    const second = secondOf[index];
    return second !== undefined && sharedRandom() < SECOND_HOSPITAL_ACTIVITY
      ? second
      : (primaryOf[index] as { id: string; userId: string });
  };

  const care: { patientId: string; doctorId: string; role?: string }[] = [];
  patients.forEach((patient, index) => {
    const primary = primaryOf[index] as { id: string };
    care.push({ patientId: patient.id, doctorId: primary.id, role: 'primary' });
    if (random() < 0.15) {
      const other = pick(colleaguesOf(primary.id));
      if (other.id !== primary.id) care.push({ patientId: patient.id, doctorId: other.id });
    }
    const second = secondOf[index];
    if (second !== undefined)
      care.push({ patientId: patient.id, doctorId: second.id, role: 'primary' });
  });
  // One record per patient and hospital. A shared patient's second primary
  // doctor gives them a second record, which is what the hospital policies
  // have to keep apart.
  const recordKey = (patientId: string, hospitalId: string) => `${patientId}|${hospitalId}`;
  const records = new Map(
    care.map(({ patientId, doctorId }) => {
      const hospitalId = hospitalOf.get(doctorId) as string;
      return [recordKey(patientId, hospitalId), { patientId, hospitalId }];
    }),
  );
  const hospitalRecords = [...records.values()];
  for (let i = 0; i < hospitalRecords.length; i += BATCH) {
    await prisma.hospitalMedicalRecord.createMany({ data: hospitalRecords.slice(i, i + BATCH) });
  }
  log('hospital records', hospitalRecords.length);
  const recordOf = new Map(
    (
      await prisma.hospitalMedicalRecord.findMany({
        select: { id: true, patientId: true, hospitalId: true },
      })
    ).map((record) => [recordKey(record.patientId, record.hospitalId), record.id]),
  );
  /** The hospital columns of a clinical row: the patient's record there, the doctor's employment. */
  const at = (patientId: string, doctorId: string) => {
    const hospitalId = hospitalOf.get(doctorId) as string;
    return {
      hospitalId,
      hospitalMedicalRecordId: recordOf.get(recordKey(patientId, hospitalId)) as string,
      doctorEmploymentId: employmentOf.get(doctorId) as string,
    };
  };
  const assignments: Prisma.PatientDoctorAssignmentCreateManyInput[] = care.map((row) => ({
    ...row,
    ...at(row.patientId, row.doctorId),
  }));
  for (let i = 0; i < assignments.length; i += BATCH) {
    await prisma.patientDoctorAssignment.createMany({ data: assignments.slice(i, i + BATCH) });
  }
  log('assignments', assignments.length);

  // ── Appointments: two years back, sixty days ahead ─────────────────
  let appointmentCount = 0;
  let apt = 0;
  let batch: Prisma.AppointmentCreateManyInput[] = [];
  // `appointments_no_overlap` (migration 20261113100000) refuses two live
  // appointments (scheduled, confirmed, pending, …) of one doctor that
  // overlap. Random half-hour starts with up to 45-minute visits, skewed
  // onto a few doctors, collide within a few hundred rows, so every nightly
  // run failed here before k6 started. A live appointment that would
  // overlap moves to the doctor's next free half-hour start, from 08:00 to
  // 16:30, rolling over to the next day. Past (completed, no-show,
  // cancelled) rows are outside the constraint and keep their random slot,
  // like real history. Row counts and status mix are unchanged.
  const HALF_HOUR = 30 * 60 * 1_000;
  const FIRST_START = 8 * 60 * 60 * 1_000;
  const LAST_START = 16.5 * 60 * 60 * 1_000;
  const liveBusy = new Map<string, [number, number][]>();
  const bookLive = (doctorId: string, wanted: number, minutes: number): Date => {
    let start = wanted;
    for (;;) {
      const dayStart = Math.floor(start / DAY) * DAY;
      if (start - dayStart > LAST_START) {
        start = dayStart + DAY + FIRST_START;
        continue;
      }
      const end = start + minutes * 60 * 1_000;
      const key = `${doctorId}|${String(dayStart)}`;
      const busy = liveBusy.get(key) ?? [];
      if (!busy.some(([from, to]) => start < to && from < end)) {
        busy.push([start, end]);
        liveBusy.set(key, busy);
        return new Date(start);
      }
      start += HALF_HOUR;
    }
  };
  for (const [index, patient] of patients.entries()) {
    const count = Math.round(-Math.log(1 - random()) * v.appointmentsPerPatient);
    for (let k = 0; k < count; k += 1) {
      const day = Math.floor(random() * 790) - 730;
      let startsAt = new Date(
        Math.floor((now + day * DAY) / DAY) * DAY +
          (8 + Math.floor(random() * 18) / 2) * 60 * 60 * 1_000,
      );
      const past = startsAt.getTime() < now;
      const roll = random();
      const status = past
        ? roll < 0.72
          ? 'COMPLETED'
          : roll < 0.82
            ? 'NO_SHOW'
            : 'CANCELLED'
        : roll < 0.45
          ? 'SCHEDULED'
          : roll < 0.8
            ? 'CONFIRMED'
            : 'PENDING';
      const doctorId = attending(index).id;
      // Drawn in the same order as before, so the seeded sequence is kept.
      const visitTypeId = pick(visitTypes).id;
      const durationMin = pick([15, 20, 30, 30, 45]);
      if (!past) startsAt = bookLive(doctorId, startsAt.getTime(), durationMin);
      batch.push({
        publicId: `APT-${String(1_000_000 + apt++)}`,
        patientId: patient.id,
        doctorId,
        ...at(patient.id, doctorId),
        visitTypeId,
        startsAt,
        durationMin,
        status,
        priority: pick(['NORMAL', 'NORMAL', 'NORMAL', 'HIGH', 'URGENT', 'LOW'] as const),
        reason: pick(COMPLAINTS),
        ...(status === 'CANCELLED'
          ? { cancelledReason: 'Patient request', cancelledAt: startsAt }
          : {}),
        ...(status === 'COMPLETED' ? { completedAt: startsAt } : {}),
      });
      if (batch.length === BATCH) {
        await prisma.appointment.createMany({ data: batch });
        appointmentCount += batch.length;
        batch = [];
      }
    }
  }
  await prisma.appointment.createMany({ data: batch });
  appointmentCount += batch.length;
  log('appointments', appointmentCount);

  // ── Records, prescriptions, lab orders ─────────────────────────────
  const recordRows: Prisma.MedicalRecordCreateManyInput[] = [];
  const rxRows: Prisma.PrescriptionCreateManyInput[] = [];
  const labRows: Prisma.LabOrderCreateManyInput[] = [];
  const poisson = (mean: number) => Math.round(-Math.log(1 - random()) * mean);
  patients.forEach((patient, index) => {
    for (let k = poisson(v.recordsPerPatient); k > 0; k -= 1) {
      const doctor = attending(index);
      const visitDate = new Date(now - Math.floor(random() * 700) * DAY);
      recordRows.push({
        publicId: `MR-${String(1_000_000 + recordRows.length)}`,
        patientId: patient.id,
        doctorId: doctor.id,
        ...at(patient.id, doctor.id),
        visitDate,
        visitType: pick(visitTypes).name,
        chiefComplaint: pick(COMPLAINTS),
        historyOfPresentIllness: 'Synthetic history for performance testing.',
        physicalExamination: 'Synthetic examination for performance testing.',
        status: pick([
          'ACTIVE',
          'COMPLETED',
          'COMPLETED',
          'COMPLETED',
          'DRAFT',
          'ARCHIVED',
        ] as const),
        priority: pick(['NORMAL', 'NORMAL', 'NORMAL', 'HIGH', 'LOW', 'CRITICAL'] as const),
      });
    }
    for (let k = poisson(v.prescriptionsPerPatient); k > 0; k -= 1) {
      const doctor = attending(index);
      const medication = pick(medications);
      const start = new Date(now - Math.floor(random() * 600) * DAY);
      const days = pick([7, 10, 14, 30, 90]);
      const signed = random() > 0.08;
      const end = new Date(start.getTime() + days * DAY);
      rxRows.push({
        publicId: `RX-${String(1_000_000 + rxRows.length)}`,
        patientId: patient.id,
        medicationId: medication.id,
        prescribingDoctorId: doctor.id,
        ...at(patient.id, doctor.id),
        strength: medication.strengths[0]?.strength ?? '500 mg',
        dosage: '1 tablet',
        frequency: 'Twice daily',
        route: medication.route,
        durationDays: days,
        quantity: days * 2,
        instructions: 'Synthetic instructions.',
        startDate: start,
        endDate: end,
        status: !signed ? 'DRAFT' : end.getTime() < now ? 'COMPLETED' : 'ACTIVE',
        ...(signed ? { signedAt: start } : {}),
      });
    }
    for (let k = poisson(v.labOrdersPerPatient); k > 0; k -= 1) {
      const doctor = attending(index);
      const requestedAt = new Date(now - Math.floor(random() * 500) * DAY);
      labRows.push({
        publicId: `LAB-${String(1_000_000 + labRows.length)}`,
        patientId: patient.id,
        testId: pick(labTests).id,
        orderedBy: doctor.id,
        ...at(patient.id, doctor.id),
        clinicalIndication: 'Synthetic indication.',
        priority: pick(['ROUTINE', 'ROUTINE', 'ROUTINE', 'URGENT', 'STAT'] as const),
        status:
          requestedAt.getTime() < now - 3 * DAY
            ? 'COMPLETED'
            : pick(['ORDERED', 'COLLECTED', 'PROCESSING'] as const),
        requestedAt,
      });
    }
  });
  for (const [label, rows, write] of [
    ['medical records', recordRows, (data: never[]) => prisma.medicalRecord.createMany({ data })],
    ['prescriptions', rxRows, (data: never[]) => prisma.prescription.createMany({ data })],
    ['lab orders', labRows, (data: never[]) => prisma.labOrder.createMany({ data })],
  ] as const) {
    for (let i = 0; i < rows.length; i += BATCH) await write(rows.slice(i, i + BATCH) as never[]);
    log(label, rows.length);
  }

  // ── Notifications: skewed per doctor, most already read ────────────
  let notificationCount = 0;
  for (const [index, doctor] of doctors.entries()) {
    const total = Math.round(v.notificationsPerDoctor * (index < doctors.length / 5 ? 2.5 : 0.6));
    for (let i = 0; i < total; i += BATCH) {
      const rows: Prisma.NotificationCreateManyInput[] = [];
      for (let j = i; j < Math.min(total, i + BATCH); j += 1) {
        const createdAt = new Date(now - Math.floor(random() * 180 * DAY));
        const read = random() < 0.85;
        rows.push({
          recipientId: doctor.userId,
          title: pick([
            'Appointment request',
            'Critical lab result released',
            'Appointment confirmed',
            'New message',
          ]),
          body: 'Open Medora for details.',
          category: pick(['APPOINTMENTS', 'LABORATORY', 'MEDICAL_RECORDS', 'SYSTEM'] as const),
          priority: random() < 0.03 ? 'CRITICAL' : 'NORMAL',
          kind: pick(['UPDATE', 'ALERT', 'REMINDER'] as const),
          sender: 'Medora',
          createdAt,
          ...(read ? { readAt: createdAt } : {}),
          archived: read && random() < 0.3,
        });
      }
      await prisma.notification.createMany({ data: rows });
      notificationCount += rows.length;
    }
  }
  log('notifications', notificationCount);

  // ── Conversations between doctors ──────────────────────────────────
  // Staff talk within one hospital: both doctors work there and the thread
  // names it, or nobody can open it (migration 20261231100100). The random
  // numbers keep their order, so with one hospital the data is the same as
  // the one an older version's generator writes (`compare/`).
  const lastActivity = Array.from(
    { length: v.conversations },
    () => new Date(now - Math.floor(random() * 90) * DAY),
  );
  const participants: Prisma.ConversationParticipantCreateManyInput[] = [];
  const pairs: { conversationId: string; authors: string[] }[] = [];
  for (const [i, lastActivityAt] of lastActivity.entries()) {
    const a = doctors[skewed(doctors.length)] as (typeof doctors)[number];
    const staffHospitalId = hospitalOf.get(a.id) as string;
    const colleagues = colleaguesOf(a.id);
    let b = pick(colleagues);
    if (b.userId === a.userId)
      b = colleagues[(colleagues.indexOf(b) + 1) % colleagues.length] as typeof b;
    const { id: conversationId } = await prisma.conversation.create({
      data: { kind: 'DIRECT', topic: `Case review ${String(i)}`, lastActivityAt, staffHospitalId },
      select: { id: true },
    });
    const authors = [a.userId, b.userId];
    for (const userId of authors)
      participants.push({ conversationId, userId, unreadCount: Math.floor(random() * 3) });
    pairs.push({ conversationId, authors });
  }
  await prisma.conversationParticipant.createMany({ data: participants });
  const messages: Prisma.MessageCreateManyInput[] = [];
  for (const { conversationId, authors } of pairs) {
    for (let k = poisson(v.messagesPerConversation); k > 0; k -= 1) {
      messages.push({
        conversationId,
        authorId: pick(authors),
        body: 'Synthetic clinical discussion for performance testing.',
        sentAt: new Date(now - Math.floor(random() * 90 * DAY)),
        status: 'READ',
      });
    }
  }
  for (let i = 0; i < messages.length; i += BATCH) {
    await prisma.message.createMany({ data: messages.slice(i, i + BATCH) });
  }
  log('conversations', pairs.length);
  log('messages', messages.length);

  // ── Audit events: the last sixty days ──────────────────────────────
  const actions = [
    'patient.view',
    'medical_record.view',
    'appointment.approve',
    'prescription.sign',
    'lab_order.review',
    'auth.login',
  ];
  for (let i = 0; i < v.auditEvents; i += BATCH) {
    const rows: Prisma.AuditEventCreateManyInput[] = [];
    for (let j = i; j < Math.min(v.auditEvents, i + BATCH); j += 1) {
      const actor = doctors[skewed(doctors.length)] as (typeof doctors)[number];
      const action = pick(actions);
      rows.push({
        occurredAt: new Date(now - Math.floor(random() * 60 * DAY)),
        actorId: actor.userId,
        actorRole: 'doctor',
        category: action.startsWith('auth.') ? 'AUTHENTICATION' : 'USER_ACTION',
        eventType: action,
        severity: 'INFO',
        summary: `Synthetic ${action}`,
        target: `${action.split('.')[0] ?? 'entity'}:synthetic`,
        // As the application attributes them: a sign-in has no hospital yet.
        // The single-hospital dataset never had this column filled, and keeps it so.
        ...(hospitals.length > 1 && !action.startsWith('auth.')
          ? { hospitalId: hospitalOf.get(actor.id) as string }
          : {}),
      });
    }
    await prisma.auditEvent.createMany({ data: rows });
  }
  log('audit events', v.auditEvents);

  await prisma.$executeRawUnsafe('ANALYZE');
  console.info(`Synthetic dataset "${scale}" complete — ANALYZE run.`);
}

main().catch((error: unknown) => {
  console.error('Dataset generation failed:', error);
  process.exit(1);
});
