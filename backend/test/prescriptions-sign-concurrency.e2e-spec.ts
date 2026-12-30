import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  INTERACTION_SOURCE,
  type InteractionSource,
  InteractionSourceUnavailable,
  PrismaInteractionSource,
} from '../src/modules/pharmacy/services/interaction-source';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * Two requests at the same moment cannot get past the safety screen (#476).
 *
 * The screen reads the patient's allergies and live prescriptions, and the
 * signature then writes. Two signatures that overlapped used to miss each
 * other, and both were accepted with no warning.
 *
 * The order is forced, not left to luck: the interaction source, which the
 * screen asks after it has read the chart, can be told to hold the next
 * request there until the test lets it go.
 */
const PASSWORD = 'Medora123!';
const PRESCRIPTIONS = '/api/v1/prescriptions';
const PATIENTS = '/api/v1/patients';
/** Long enough for a request that is not held up to have finished. */
const SETTLE_MS = 400;

interface Held {
  /** Resolves once a signature has read the chart and is waiting. */
  readonly reached: Promise<void>;
  release(outcome?: 'answer' | 'fail'): void;
}

let armed: { reached: () => void; outcome: Promise<'answer' | 'fail'> } | null = null;
let current: Held | null = null;

function holdNextScreen(): Held {
  let reached = (): void => undefined;
  let release: Held['release'] = () => undefined;
  const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
  const outcome = new Promise<'answer' | 'fail'>((resolve) => {
    release = (value = 'answer') => {
      resolve(value);
    };
  });
  armed = { reached, outcome };
  current = { reached: reachedPromise, release };
  return current;
}

const heldSource: InteractionSource = {
  async interactionsBetween(medicationId, partnerIds, tx) {
    const hold = armed;
    armed = null;
    if (hold !== null) {
      hold.reached();
      if ((await hold.outcome) === 'fail') throw new InteractionSourceUnavailable(new Error('test'));
    }
    return new PrismaInteractionSource(harness.prisma).interactionsBetween(medicationId, partnerIds, tx);
  },
};

let harness: AuthHarness;
let amoxilId = '';
let coumadinId = '';
const createdCharts: string[] = [];

interface Doctor {
  readonly token: string;
  readonly patientId: string;
}

async function doctorWithPatient(local: string): Promise<Doctor> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));
  const { accessToken: token } = dataOf<{ accessToken: string }>(
    await request(harness.server).post('/api/v1/auth/login').send({ email, password: PASSWORD, rememberMe: false }),
  );
  return { token, patientId: await newPatient(token) };
}

async function newPatient(token: string): Promise<string> {
  const response = await post(token, PATIENTS, {
    fullName: 'Layla Morsi',
    dateOfBirth: '1988-04-12',
    gender: 'female',
    bloodType: 'A+',
    phone: '+20 100 777 1234',
    allergies: [],
    chronicConditions: [],
  });
  expect(response.status).toBe(201);
  const { id } = dataOf<{ id: string }>(response);
  createdCharts.push(id);
  return id;
}

/** Sent at once: supertest only sends a request when something awaits it. */
async function post(
  token: string,
  path: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<request.Response> {
  return await request(harness.server).post(path).set('Authorization', `Bearer ${token}`).set(headers).send(body);
}

async function draft(doctor: Doctor, medicationId: string, patientId = doctor.patientId): Promise<string> {
  const response = await post(doctor.token, PRESCRIPTIONS, {
    patientId,
    medicationId,
    strength: medicationId === amoxilId ? '500 mg' : '5 mg',
    dosage: medicationId === amoxilId ? '500 mg' : '5 mg',
    frequency: medicationId === amoxilId ? 'Twice daily' : 'Once daily',
    durationDays: 7,
    quantity: 7,
    refillsAllowed: 0,
    instructions: 'As directed.',
    startDate: '2026-09-14T00:00:00.000Z',
  });
  expect(response.status).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

const sign = (token: string, id: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  post(token, `${PRESCRIPTIONS}/${id}/sign`, body, headers);

/** True when the request has not been answered although it had the time. */
async function stillWaiting(answer: Promise<unknown>): Promise<boolean> {
  const waited = new Promise<'waited'>((resolve) => setTimeout(() => { resolve('waited'); }, SETTLE_MS));
  return (await Promise.race([answer, waited])) === 'waited';
}

/** What is stored for one prescription: a refused signature leaves none of it. */
async function stored(id: string) {
  const row = await harness.prisma.prescription.findFirstOrThrow({
    where: { publicId: id },
    select: { id: true, status: true },
  });
  const where = { prescriptionId: row.id };
  return {
    status: row.status,
    medications: await harness.prisma.patientMedication.count({ where }),
    events: await harness.prisma.prescriptionTimelineEvent.count({ where }),
    warnings: await harness.prisma.prescriptionSafetyWarning.count({ where }),
  };
}

const UNTOUCHED = { status: 'DRAFT', medications: 0, events: 0, warnings: 0 };

beforeAll(async () => {
  harness = await createAuthHarness('rx-sign-race', {
    overrides: [{ token: INTERACTION_SOURCE, value: heldSource }],
  });
  const byName = async (name: string): Promise<string> =>
    (await harness.prisma.medication.findFirstOrThrow({ where: { name }, select: { id: true } })).id;
  amoxilId = await byName('Amoxil');
  coumadinId = await byName('Coumadin');
}, 60_000);

afterEach(() => {
  // A failed test must not leave a request held, or the next one would wait.
  current?.release();
  armed = null;
  current = null;
});

afterAll(async () => {
  if (harness === undefined) return;
  const ofCharts = { patient: { publicId: { in: createdCharts } } };
  await harness.prisma.patientMedication.deleteMany({ where: ofCharts });
  await harness.prisma.prescription.deleteMany({ where: ofCharts });
  const charts = await harness.prisma.patient.findMany({
    where: { publicId: { in: createdCharts } },
    select: { id: true },
  });
  await purgeHospitalRecords(harness.prisma, charts.map((row) => row.id));
  await harness.prisma.patient.deleteMany({ where: { publicId: { in: createdCharts } } });
  await harness.reset();
  await harness.close();
});

describe('two signatures for one patient at the same moment', () => {
  it.each([
    ['the same drug', () => amoxilId, 'already'],
    ['two drugs with a critical interaction', () => coumadinId, 'Warfarin × Amoxicillin'],
  ])('warns the second about the first: %s', async (_what, firstDrug, warning) => {
    const doctor = await doctorWithPatient(`race-${firstDrug() === amoxilId ? 'dup' : 'int'}`);
    const first = await draft(doctor, firstDrug());
    const second = await draft(doctor, amoxilId);

    const held = holdNextScreen();
    const firstAnswer = sign(doctor.token, first);
    await held.reached;
    const secondAnswer = sign(doctor.token, second);

    expect(await stillWaiting(secondAnswer)).toBe(true);
    held.release();

    expect((await firstAnswer).status).toBe(200);
    const refused = await secondAnswer;
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('acknowledgment_required');
    expect(await stored(second)).toEqual(UNTOUCHED);

    // The doctor reviews what is there now, and can then sign.
    const check = await post(doctor.token, `${PRESCRIPTIONS}/safety-check`, {
      patientId: doctor.patientId,
      medicationId: amoxilId,
    });
    const { warnings } = dataOf<{ warnings: { id: string; title: string; detail: string }[] }>(check);
    expect(warnings.map((entry) => `${entry.title} ${entry.detail}`).join(' ')).toContain(warning);
    const signed = await sign(doctor.token, second, {
      acknowledgedWarningIds: warnings.map((entry) => entry.id),
      reason: 'Reviewed with the patient.',
    });
    expect(signed.status).toBe(200);
  });

  it('lets exactly one of twelve through, more than the connection pool holds', async () => {
    const doctor = await doctorWithPatient('race-many');
    const drafts: string[] = [];
    for (let count = 0; count < 12; count += 1) drafts.push(await draft(doctor, amoxilId));

    const answers = await Promise.all(drafts.map((id) => sign(doctor.token, id)));

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, ...Array<number>(11).fill(409)]);
    for (const [index, answer] of answers.entries()) {
      if (answer.status === 200) continue;
      expect(errorBody(answer).code).toBe('acknowledgment_required');
      expect(await stored(drafts[index] ?? '')).toEqual(UNTOUCHED);
    }
  });

  it('does not make another patient wait', async () => {
    const doctor = await doctorWithPatient('race-other');
    const other = await draft(doctor, amoxilId, await newPatient(doctor.token));
    const mine = await draft(doctor, amoxilId);

    const held = holdNextScreen();
    const mineAnswer = sign(doctor.token, mine);
    await held.reached;

    expect((await sign(doctor.token, other)).status).toBe(200);
    held.release();
    expect((await mineAnswer).status).toBe(200);
  });
});

describe('an allergy and a signature at the same moment', () => {
  it('records the allergy after the signature under way, never in the middle of it', async () => {
    const doctor = await doctorWithPatient('race-allergy');
    const first = await draft(doctor, amoxilId);
    const second = await draft(doctor, amoxilId);

    const held = holdNextScreen();
    const signature = sign(doctor.token, first);
    await held.reached;
    const allergy = post(doctor.token, `${PATIENTS}/${doctor.patientId}/allergies`, {
      allergen: 'Penicillin',
      severity: 'severe',
      reaction: 'Anaphylaxis',
    });

    // Before the fix it was saved here, and the signature then ignored it.
    expect(await stillWaiting(allergy)).toBe(true);
    held.release();
    expect((await signature).status).toBe(200);
    expect((await allergy).status).toBe(201);

    const refused = await sign(doctor.token, second);
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('allergy_conflict');
  });

  it('does the same when an allergy is renamed', async () => {
    const doctor = await doctorWithPatient('race-rename');
    const path = `${PATIENTS}/${doctor.patientId}/allergies`;
    const recorded = await post(doctor.token, path, { allergen: 'Latex', severity: 'severe', reaction: 'Rash' });
    const { id } = dataOf<{ id: string }>(recorded);
    const first = await draft(doctor, amoxilId);

    const held = holdNextScreen();
    const signature = sign(doctor.token, first);
    await held.reached;
    const rename = request(harness.server)
      .patch(`${path}/${id}`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ allergen: 'Penicillin' })
      .then((response) => response);

    expect(await stillWaiting(rename)).toBe(true);
    held.release();
    expect((await signature).status).toBe(200);
    expect((await rename).status).toBe(200);
  });
});

describe('failure and repetition', () => {
  it('rolls back a signature that fails, and the one waiting goes on', async () => {
    const doctor = await doctorWithPatient('race-fail');
    const first = await draft(doctor, amoxilId);
    const second = await draft(doctor, amoxilId);

    const held = holdNextScreen();
    const firstAnswer = sign(doctor.token, first);
    await held.reached;
    const secondAnswer = sign(doctor.token, second);
    expect(await stillWaiting(secondAnswer)).toBe(true);
    held.release('fail');

    const failed = await firstAnswer;
    expect(failed.status).toBe(409);
    expect(errorBody(failed).code).toBe('safety_check_unavailable');
    expect(await stored(first)).toEqual(UNTOUCHED);
    expect((await secondAnswer).status).toBe(200);

    // The failed one is judged again, against what was signed meanwhile.
    expect(errorBody(await sign(doctor.token, first)).code).toBe('acknowledgment_required');
  });

  it('answers a retryable 503 when the turn never comes, and writes nothing', async () => {
    const doctor = await doctorWithPatient('race-timeout');
    const id = await draft(doctor, amoxilId);
    const { id: patientId } = await harness.prisma.patient.findFirstOrThrow({
      where: { publicId: doctor.patientId },
      select: { id: true },
    });

    const busy = await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(hashtextextended('medora:patient-prescribing:' || ${patientId}::text, 0))::text`;
        return await sign(doctor.token, id);
      },
      { timeout: 15_000 },
    );

    expect(busy.status).toBe(503);
    expect(errorBody(busy).code).toBe('service_unavailable');
    expect(busy.headers['retry-after']).toBe('2');
    expect(await stored(id)).toEqual(UNTOUCHED);

    expect((await sign(doctor.token, id)).status).toBe(200);
  }, 20_000);

  it('signs one draft once, however often it is sent', async () => {
    const doctor = await doctorWithPatient('race-same');
    const id = await draft(doctor, amoxilId);

    const answers = await Promise.all([1, 2, 3, 4].map(() => sign(doctor.token, id)));

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await stored(id)).toMatchObject({ status: 'ACTIVE', medications: 1, events: 1 });
  });

  it('signs once for one Idempotency-Key, and a later repeat gets the first answer', async () => {
    const doctor = await doctorWithPatient('race-key');
    const id = await draft(doctor, amoxilId);
    const key = { 'Idempotency-Key': `rx-race-${id}` };

    const held = holdNextScreen();
    const original = sign(doctor.token, id, {}, key);
    await held.reached;
    const duplicate = await sign(doctor.token, id, {}, key);
    held.release();

    expect(duplicate.status).toBe(409);
    expect(errorBody(duplicate).code).toBe('idempotency_request_in_progress');
    const signed = await original;
    expect(signed.status).toBe(200);
    const repeated = await sign(doctor.token, id, {}, key);
    expect(repeated.status).toBe(200);
    expect(dataOf<{ id: string }>(repeated)).toEqual(dataOf<{ id: string }>(signed));
    expect(await stored(id)).toMatchObject({ status: 'ACTIVE', medications: 1, events: 1 });
  });
});
