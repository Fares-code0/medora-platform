/**
 * #273 — the report snapshot's figures are SQL aggregates, not rows counted in
 * TypeScript. This proves the rewrite changed HOW they are computed and not WHAT
 * they are: every rewritten method is compared, on deliberately awkward data,
 * with the row-based logic it replaced (kept below as the oracle, verbatim in
 * meaning): UTC day/hour edges, a month boundary, a soft-deleted appointment,
 * another doctor's and an out-of-window appointment, patients of each gender and
 * age band, a soft-deleted patient, and a soft-deleted message.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Demographics, SnapshotRepository, type Window } from '../src/modules/reports/repositories/snapshot.repository';
import type { ClinicalEmployment } from '../src/shared/authz';
import { asJob, type AuthHarness, clinicalStampFor, createAuthHarness, testEmail } from './support/auth-app';
import { destroyLabFixtures, seedDoctor, seedPatient } from './support/lab-fixture';

let harness: AuthHarness;
let repo: SnapshotRepository;
let me: ClinicalEmployment;
let myUserId = '';
let otherDoctorId = '';
const patients: { id: string; publicId: string }[] = [];
let conversationId = '';

// Fixed clock and windows: a 31-day window (daily buckets) and a 120-day window
// (monthly buckets) that crosses a month boundary.
const NOW = new Date('2026-06-20T12:00:00Z');
const SHORT: Window = { from: new Date('2026-05-25T00:00:00Z'), to: new Date('2026-06-25T00:00:00Z') };
const LONG: Window = { from: new Date('2026-03-01T00:00:00Z'), to: new Date('2026-06-29T00:00:00Z') };
const FILTERS: Demographics[] = [
  { gender: 'all', ageBand: 'all' },
  { gender: 'female', ageBand: 'all' },
  { gender: 'all', ageBand: '18-39' },
  { gender: 'male', ageBand: '65+' },
  { gender: 'all', ageBand: '0-17' },
];

// Times at the UTC edges the buckets depend on.
const TIMES = [
  '2026-05-25T00:00:00Z', // window start, Monday 00:00 UTC
  '2026-05-31T23:59:59Z', // Sunday 23:59 UTC (block 3)
  '2026-06-01T08:59:59Z', // Monday, block 0 edge
  '2026-06-01T09:00:00Z', // block 1 edge
  '2026-06-03T11:59:00Z',
  '2026-06-03T12:00:00Z', // block 2 edge
  '2026-06-05T16:59:00Z',
  '2026-06-05T17:00:00Z', // block 3 edge
  '2026-06-24T23:59:59Z', // last second of the short window
  '2026-06-25T00:00:00Z', // short window end (excluded), inside the long one
  '2026-03-31T22:30:00Z', // month boundary (UTC March)
  '2026-04-01T00:30:00Z',
];

beforeAll(async () => {
  harness = await createAuthHarness('report-aggregates-273');
  const token = await seedDoctor(harness, 'rpt-agg-me');
  const otherToken = await seedDoctor(harness, 'rpt-agg-other');
  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { email: testEmail('rpt-agg-me') } },
    select: { id: true, userId: true },
  });
  myUserId = doctor.userId ?? '';
  otherDoctorId = (
    await harness.prisma.doctor.findFirstOrThrow({ where: { user: { email: testEmail('rpt-agg-other') } }, select: { id: true } })
  ).id;

  // Five patients: female 30, male 70, female 10, male 45, and a female 25
  // who is soft-deleted after her appointments are booked.
  const profiles: { gender: 'FEMALE' | 'MALE'; dob: string }[] = [
    { gender: 'FEMALE', dob: '1996-03-02' },
    { gender: 'MALE', dob: '1956-01-15' },
    { gender: 'FEMALE', dob: '2016-06-21' }, // turns 10 the day after NOW: 9 at NOW
    { gender: 'MALE', dob: '1981-06-20' }, // turns 45 on NOW's date
    { gender: 'FEMALE', dob: '2001-02-02' },
  ];
  for (const profile of profiles) {
    const created = await seedPatient(harness, token);
    const row = await harness.prisma.patient.update({
      where: { publicId: created.id },
      data: { gender: profile.gender, dateOfBirth: new Date(`${profile.dob}T00:00:00Z`) },
      select: { id: true, publicId: true },
    });
    patients.push(row);
  }

  const visitType = await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } });
  let seq = 0;
  const book = async (doctorId: string, patientId: string, at: string, deleted = false) => {
    seq += 1;
    await harness.prisma.appointment.create({
      data: {
        ...(await clinicalStampFor(harness.prisma, doctorId, patientId)),
        publicId: `APT-AGG${String(seq).padStart(4, '0')}`,
        patientId,
        doctorId,
        visitTypeId: visitType.id,
        startsAt: new Date(at),
        status: 'COMPLETED',
        durationMin: 15,
        reason: 'Aggregates test',
        ...(deleted ? { deletedAt: new Date('2026-06-10T00:00:00Z') } : {}),
      },
    });
  };
  for (const [index, at] of TIMES.entries()) {
    await book(doctor.id, patients[index % patients.length]!.id, at);
    // The same patients again later: first-visit-per-patient must count each once.
    await book(doctor.id, patients[(index + 2) % patients.length]!.id, at);
  }
  await book(doctor.id, patients[0]!.id, '2026-06-02T10:00:00Z', true); // soft-deleted appointment
  await book(doctor.id, patients[1]!.id, '2026-02-01T10:00:00Z'); // outside both windows
  const otherPatient = await seedPatient(harness, otherToken);
  const otherRow = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: otherPatient.id }, select: { id: true } });
  patients.push({ id: otherRow.id, publicId: otherPatient.id });
  await book(otherDoctorId, otherRow.id, '2026-06-02T10:00:00Z'); // another doctor's book

  // Records of two visit types and prescriptions of two medicines, for the
  // same patients: inside both windows, in the long one only, outside both,
  // one removed, and another doctor's.
  const medications = await harness.prisma.medication.findMany({ take: 2, orderBy: { name: 'asc' }, select: { id: true, name: true } });
  const chart = async (doctorId: string, patientId: string, index: number, at: string, deleted = false) => {
    seq += 1;
    const stamp = await clinicalStampFor(harness.prisma, doctorId, patientId);
    const createdAt = new Date(at);
    const deletedAt = deleted ? new Date('2026-06-10T00:00:00Z') : null;
    await harness.prisma.medicalRecord.create({
      data: {
        ...stamp,
        publicId: `MR-AGG${String(seq).padStart(4, '0')}`,
        patientId,
        doctorId,
        visitDate: createdAt,
        visitType: ['Consultation', 'Follow-up'][index % 2]!,
        chiefComplaint: 'Aggregates test',
        historyOfPresentIllness: 'n/a',
        physicalExamination: 'n/a',
        createdAt,
        deletedAt,
      },
    });
    await harness.prisma.prescription.create({
      data: {
        ...stamp,
        publicId: `RX-AGG${String(seq).padStart(4, '0')}`,
        patientId,
        medicationId: medications[index % 2]!.id,
        prescribingDoctorId: doctorId,
        strength: '500 mg',
        dosage: '1 tablet',
        frequency: 'twice daily',
        route: 'ORAL',
        durationDays: 7,
        quantity: 14,
        instructions: 'After food.',
        startDate: createdAt,
        endDate: createdAt,
        createdAt,
        deletedAt,
      },
    });
  };
  for (const [index, patient] of patients.slice(0, 5).entries()) {
    await chart(doctor.id, patient.id, index, '2026-06-02T10:00:00Z');
    await chart(doctor.id, patient.id, index, '2026-06-24T23:59:59Z');
    await chart(doctor.id, patient.id, index + 1, '2026-04-10T10:00:00Z'); // the long window only
  }
  await chart(doctor.id, patients[0]!.id, 0, '2026-06-03T10:00:00Z', true); // removed
  await chart(doctor.id, patients[1]!.id, 1, '2026-02-01T10:00:00Z'); // outside both windows
  await chart(otherDoctorId, otherRow.id, 0, '2026-06-02T10:00:00Z'); // another doctor's

  // The fifth patient is removed from the hospital: the age chart no longer counts her.
  await harness.prisma.hospitalMedicalRecord.updateMany({ where: { patientId: patients[4]!.id }, data: { deletedAt: new Date('2026-06-15T00:00:00Z') } });

  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.id },
    select: { id: true, hospitalId: true },
  });
  me = { doctorId: doctor.id, doctorEmploymentId: employment.id, hospitalId: employment.hospitalId };

  // Messages by this user, one soft-deleted, at UTC weekday edges.
  const conversation = await harness.prisma.conversation.create({
    data: {
      topic: 'Aggregates test',
      staffHospitalId: employment.hospitalId,
      lastActivityAt: NOW,
      participants: { create: [{ userId: myUserId }] },
      messages: {
        create: [
          { authorId: myUserId, body: 'a', sentAt: new Date('2026-06-01T00:00:00Z') },
          { authorId: myUserId, body: 'b', sentAt: new Date('2026-06-07T23:59:59Z') },
          { authorId: myUserId, body: 'c', sentAt: new Date('2026-06-03T12:00:00Z') },
          { authorId: myUserId, body: 'gone', sentAt: new Date('2026-06-03T12:00:00Z'), deletedAt: new Date('2026-06-04T00:00:00Z') },
        ],
      },
    },
    select: { id: true },
  });
  conversationId = conversation.id;

  repo = asJob(harness.app.get(SnapshotRepository, { strict: false }));
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.message.deleteMany({ where: { conversationId } });
  await harness.prisma.conversationParticipant.deleteMany({ where: { conversationId } });
  await harness.prisma.conversation.deleteMany({ where: { id: conversationId } });
  await harness.prisma.appointment.deleteMany({ where: { publicId: { startsWith: 'APT-AGG' } } });
  await harness.prisma.prescription.deleteMany({ where: { publicId: { startsWith: 'RX-AGG' } } });
  await harness.prisma.hospitalMedicalRecord.updateMany({ where: { patientId: patients[4]?.id ?? '' }, data: { deletedAt: null } });
  await destroyLabFixtures(harness, patients.map((patient) => patient.publicId));
  await harness.reset();
  await harness.close();
});

/* ── The oracle: the row-based logic #273 replaced ─────────────────────── */

function chosen(demographics: Demographics) {
  const birth = band(demographics.ageBand);
  if (demographics.gender === 'all' && birth === null) return {};
  return {
    patient: {
      ...(demographics.gender === 'all' ? {} : { gender: demographics.gender.toUpperCase() as 'FEMALE' | 'MALE' }),
      ...(birth === null ? {} : { dateOfBirth: birth }),
    },
  };
}

async function rows(window: Window, demographics: Demographics) {
  return harness.prisma.appointment.findMany({
    where: {
      doctorId: me.doctorId,
      hospitalId: me.hospitalId,
      deletedAt: null,
      startsAt: { gte: window.from, lt: window.to },
      ...chosen(demographics),
    },
    select: { startsAt: true, patientId: true },
    orderBy: { startsAt: 'asc' },
  });
}

function band(ageBand: Demographics['ageBand']): { gt?: Date; lte?: Date } | null {
  const atAge = (years: number) => new Date(Date.UTC(NOW.getUTCFullYear() - years, NOW.getUTCMonth(), NOW.getUTCDate()));
  switch (ageBand) {
    case 'all':
      return null;
    case '0-17':
      return { gt: atAge(18) };
    case '18-39':
      return { gt: atAge(40), lte: atAge(18) };
    case '40-64':
      return { gt: atAge(65), lte: atAge(40) };
    case '65+':
      return { lte: atAge(65) };
  }
}

function bucketByDay(times: readonly Date[], window: Window) {
  const days = Math.ceil((window.to.getTime() - window.from.getTime()) / 86_400_000);
  const byMonth = days > 62;
  const counts = new Map<string, number>();
  const key = (at: Date) => (byMonth ? at.toISOString().slice(0, 7) : at.toISOString().slice(0, 10));
  for (
    let cursor = new Date(window.from);
    cursor < window.to;
    cursor = byMonth ? new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1)) : new Date(cursor.getTime() + 86_400_000)
  ) {
    counts.set(key(cursor), 0);
  }
  for (const at of times) if (counts.has(key(at))) counts.set(key(at), (counts.get(key(at)) ?? 0) + 1);
  return [...counts.entries()].map(([label, value]) => ({ label, value }));
}

async function oracle(window: Window, demographics: Demographics) {
  const list = await rows(window, demographics);
  const weekday = new Array<number>(7).fill(0);
  const cells = Array.from({ length: 7 }, () => new Array<number>(4).fill(0));
  let max = 0;
  for (const row of list) {
    const day = (row.startsAt.getUTCDay() + 6) % 7;
    const hour = row.startsAt.getUTCHours();
    const block = hour < 9 ? 0 : hour < 12 ? 1 : hour < 17 ? 2 : 3;
    weekday[day]! += 1;
    cells[day]![block]! += 1;
    if (cells[day]![block]! > max) max = cells[day]![block]!;
  }
  const seen = new Set<string>();
  const firsts: Date[] = [];
  for (const row of list) {
    if (!seen.has(row.patientId)) {
      seen.add(row.patientId);
      firsts.push(row.startsAt);
    }
  }
  const live = await harness.prisma.patient.findMany({
    where: {
      id: { in: [...seen] },
      deletedAt: null,
      hospitalMedicalRecords: { some: { hospitalId: me.hospitalId, deletedAt: null } },
    },
    select: { dateOfBirth: true },
  });
  const ages = { '0-17': 0, '18-39': 0, '40-64': 0, '65+': 0 };
  for (const patient of live) {
    const age = Math.floor((NOW.getTime() - patient.dateOfBirth.getTime()) / (365.25 * 86_400_000));
    if (age < 18) ages['0-17'] += 1;
    else if (age < 40) ages['18-39'] += 1;
    else if (age < 65) ages['40-64'] += 1;
    else ages['65+'] += 1;
  }
  return {
    patientCount: seen.size,
    weekday,
    heatmap: { cells, max },
    appointmentTrend: bucketByDay(list.map((row) => row.startsAt), window),
    patientTrend: bucketByDay(firsts, window),
    ageDistribution: Object.entries(ages).map(([label, value]) => ({ label, value })),
    total: list.length,
  };
}

/** The records chart and the medication chart, counted from their rows. */
async function chartOracle(window: Window, demographics: Demographics) {
  const where = {
    hospitalId: me.hospitalId,
    deletedAt: null,
    createdAt: { gte: window.from, lt: window.to },
    ...chosen(demographics),
  };
  const records = await harness.prisma.medicalRecord.findMany({
    where: { ...where, doctorId: me.doctorId },
    select: { visitType: true },
  });
  const prescriptions = await harness.prisma.prescription.findMany({
    where: { ...where, prescribingDoctorId: me.doctorId },
    select: { medication: { select: { name: true } } },
  });
  return {
    records: countByLabel(records.map((row) => row.visitType)),
    medications: countByLabel(prescriptions.map((row) => row.medication.name)),
  };
}

function countByLabel(labels: readonly string[]) {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return byLabel([...counts.entries()].map(([label, value]) => ({ label, value })));
}

/** Both charts sort by count; equal counts have no order of their own. */
function byLabel<T extends { readonly label: string }>(points: readonly T[]): T[] {
  return [...points].sort((a, b) => a.label.localeCompare(b.label));
}

/* ── The comparison ─────────────────────────────────────────────────── */

describe('report snapshot aggregates equal the row-based logic they replaced (#273)', () => {
  for (const [name, window] of [['31-day window (days)', SHORT], ['120-day window (months)', LONG]] as const) {
    for (const demographics of FILTERS) {
      it(`${name}, ${demographics.gender} / ${demographics.ageBand}`, async () => {
        const expected = await oracle(window, demographics);
        expect(await repo.patientCount(me, window, demographics, NOW)).toBe(expected.patientCount);
        expect(await repo.appointmentsByWeekday(me, window, demographics, NOW)).toEqual(expected.weekday);
        expect(await repo.activityHeatmap(me, window, demographics, NOW)).toEqual(expected.heatmap);
        expect(await repo.appointmentTrend(me, window, demographics, NOW)).toEqual(expected.appointmentTrend);
        expect(await repo.patientTrend(me, window, demographics, NOW)).toEqual(expected.patientTrend);
        expect(await repo.ageDistribution(me, window, demographics, NOW)).toEqual(expected.ageDistribution);
        // The unchanged count agrees with the aggregates.
        expect(await repo.appointmentCount(me, window, demographics, NOW)).toBe(expected.total);
      });

      it(`${name}, ${demographics.gender} / ${demographics.ageBand}: the records and medication charts`, async () => {
        const expected = await chartOracle(window, demographics);
        expect(byLabel(await repo.recordsByType(me, window, demographics, NOW))).toEqual(expected.records);
        expect(byLabel(await repo.prescriptionsByMedication(me, window, demographics, NOW, 8))).toEqual(expected.medications);
      });
    }
  }

  it('the fixture exercises what it claims (non-trivial expectations)', async () => {
    const all = await oracle(SHORT, { gender: 'all', ageBand: 'all' });
    expect(all.total).toBeGreaterThan(10);
    expect(all.heatmap.cells.flat().filter((n) => n > 0).length).toBeGreaterThan(4);
    expect(all.patientCount).toBeGreaterThan(1);
    // The soft-deleted patient had appointments but is not in the age chart.
    expect(all.ageDistribution.reduce((sum, entry) => sum + entry.value, 0)).toBe(all.patientCount - 1);
    // The chosen group changes the records and medication charts: ten rows of
    // two kinds for everyone, two rows of one kind for the only man over 65.
    const everyone = await chartOracle(SHORT, { gender: 'all', ageBand: 'all' });
    const oneMan = await chartOracle(SHORT, { gender: 'male', ageBand: '65+' });
    for (const chart of ['records', 'medications'] as const) {
      expect(everyone[chart].map((point) => point.value).sort()).toEqual([4, 6]);
      expect(oneMan[chart].map((point) => point.value)).toEqual([2]);
    }
    const long = await oracle(LONG, { gender: 'all', ageBand: 'all' });
    expect(long.appointmentTrend.map((point) => point.label)).toEqual(['2026-03', '2026-04', '2026-05', '2026-06']);
  });

  it('the four age bands count every patient once, on the birthday that moves one between bands too', async () => {
    const { id } = patients[0]!;
    const { dateOfBirth } = await harness.prisma.patient.findUniqueOrThrow({ where: { id }, select: { dateOfBirth: true } });
    const counts = async () => {
      const inBand = (ageBand: Demographics['ageBand']) => repo.patientCount(me, SHORT, { gender: 'all', ageBand }, NOW);
      return [await inBand('0-17'), await inBand('18-39'), await inBand('40-64'), await inBand('65+')];
    };
    const everyone = await repo.patientCount(me, SHORT, { gender: 'all', ageBand: 'all' }, NOW);
    try {
      for (const [birthday, index] of [['2008-06-20', 1], ['1986-06-20', 2], ['1961-06-20', 3]] as const) {
        await harness.prisma.patient.update({ where: { id }, data: { dateOfBirth: new Date(`${birthday}T00:00:00Z`) } });
        const onTheDay = await counts();
        expect(onTheDay.reduce((sum, n) => sum + n, 0), birthday).toBe(everyone);

        // A day younger, the same patient is one band down.
        await harness.prisma.patient.update({
          where: { id },
          data: { dateOfBirth: new Date(new Date(`${birthday}T00:00:00Z`).getTime() + 86_400_000) },
        });
        const dayBefore = await counts();
        expect(dayBefore[index], birthday).toBe(onTheDay[index]! - 1);
        expect(dayBefore[index - 1], birthday).toBe(onTheDay[index - 1]! + 1);
      }
    } finally {
      await harness.prisma.patient.update({ where: { id }, data: { dateOfBirth } });
    }
  });

  it('messages per weekday: UTC days, the removed message not counted', async () => {
    const window: Window = { from: new Date('2026-06-01T00:00:00Z'), to: new Date('2026-06-08T00:00:00Z') };
    // Mon 00:00 -> Mon; Sun 23:59:59 -> Sun; Wed 12:00 -> Wed; the deleted one is ignored.
    expect(await repo.messagesByWeekday(myUserId, me, window)).toEqual([1, 0, 1, 0, 0, 0, 1]);
  });
});
