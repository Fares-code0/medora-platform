import { randomUUID } from 'node:crypto';

import { Logger as NestPinoLogger, PinoLogger } from 'nestjs-pino';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../src/generated/prisma/client';
import { type AuditEvent, TransactionalAuditWriter } from '../src/shared/audit';
import { EnvelopeService, sealPolicyNumber } from '../src/shared/crypto';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  grantPlatformAdmin,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  patientRegistrationBody,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';
import { nextCode } from './support/totp';

/**
 * #410 (OD-001) — the full insurance number leaves whole from two requests
 * only: a permitted doctor's reveal and the patient's own, after a password.
 * A doctor reaches the patient by the chart rule (DR-05: in standing at the
 * patient's hospital), which is why one holder below has no assignment.
 * Every other surface, log line and error is searched for it here. The number
 * on file is encrypted; a row the backfill has not reached is at the end.
 */
const API = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'INSR';
const PERMISSION = 'patients.insurance.view_full';
const NUMBER = 'ZXQ-7741-9982-3306';
const JUSTIFIED = { category: 'billing-dispute', reason: 'Insurer disputes the claim of this visit' };
const PART = '7741-9982';
const PROVIDER_CODE = 'e2e-insurance-reveal';

interface Session {
  readonly token: string;
  readonly userId: string;
  readonly publicId: string;
}

interface Destination {
  write(...args: unknown[]): unknown;
}

/** Where each application's pino writes, after serialisation and redaction. */
const logDestinations: Destination[] = [];

/** `PinoLogger.root` belongs to the application created last. */
function rememberLogDestination(): void {
  const root = PinoLogger.root as unknown as Record<symbol, Destination>;
  let owner: object | null = root;
  while (owner !== null) {
    const key = Object.getOwnPropertySymbols(owner).find((symbol) => symbol.description === 'pino.stream');
    if (key !== undefined) {
      logDestinations.push(root[key]!);
      return;
    }
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  throw new Error('pino destination not found');
}

let harness: AuthHarness;
let failing: AuthHarness;
let records: PatientRecord[] = [];
let insuranceId = '';
let sealed: ReturnType<typeof sealPolicyNumber>;
let admin: Session;
let holder: Session; // doctor at A, granted
let plain: Session; // doctor at A, not granted
let foreignHolder: Session; // doctor at B, granted
let reception: Session;
let patient: Session;
let uninsured: Session;
let unlinked: Session;

const as = (session: Session) => ({ Authorization: `Bearer ${session.token}` });
const call = (h: AuthHarness, method: 'get' | 'post' | 'put', path: string, session: Session) =>
  request(h.server)[method](`${API}${path}`).set(as(session));
const reveal = (session: Session, publicId: string, body: object = JUSTIFIED, h = harness) =>
  call(h, 'post', `/patients/${publicId}/insurance/reveal`, session).send(body);
const revealOwn = (session: Session, password = PASSWORD, h = harness) =>
  call(h, 'post', '/me/insurance/reveal', session).send({ password });
const currentCode = (secret: string): string =>
  new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate();

async function register(local: string, body = registrationBody, h = harness): Promise<string> {
  const email = testEmail(`insr-${local}`);
  await request(h.server).post(`${API}/auth/register`).send(body({ email }));
  await markVerified(h.prisma, email);
  return email;
}

async function session(email: string, token?: string, h = harness): Promise<Session> {
  const user = await h.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, publicId: true } });
  const accessToken =
    token ??
    dataOf<{ accessToken: string }>(
      await request(h.server).post(`${API}/auth/login`).send({ email, password: PASSWORD, rememberMe: false }),
    ).accessToken;
  return { token: accessToken, userId: user.id, publicId: user.publicId };
}

async function doctorAt(local: string, hospital: string): Promise<Session> {
  const email = await register(local);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, hospital));
  return session(email);
}

async function patientAccount(local: string, record?: PatientRecord): Promise<Session> {
  const own = await session(await register(local, patientRegistrationBody));
  if (record !== undefined) {
    await harness.prisma.patient.update({ where: { id: record.id }, data: { userId: own.userId } });
  }
  return own;
}

async function platformAdmin(): Promise<Session> {
  const email = await register('admin');
  const bootstrap = await session(email);
  const { secret } = dataOf<{ secret: string }>(
    await call(harness, 'post', '/me/2fa/setup', bootstrap).send({ password: PASSWORD }),
  );
  await call(harness, 'post', '/me/2fa/enable', bootstrap).send({ code: currentCode(secret) });
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
  await grantPlatformAdmin(harness.prisma, email);
  const { otpToken } = dataOf<{ otpToken: string }>(
    await request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD }),
  );
  const { accessToken } = dataOf<{ accessToken: string }>(
    await request(harness.server).post(`${API}/auth/otp/verify`).send({ otpToken, code: nextCode(secret) }),
  );
  return session(email, accessToken);
}

/** Through the real override route, which is how an administrator would do it. */
const grant = (user: Session) =>
  call(harness, 'put', `/users/${user.publicId}/permissions`, admin).send({ granted: [PERMISSION], revoked: [] });

const revealsBy = (actorId: string) =>
  harness.prisma.auditEvent.findMany({ where: { actorId, eventType: 'patient_insurance.reveal' } });

const plainText = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item));

/** Refuses the audit insert the way PostgreSQL would. */
class RefusedByPostgres extends TransactionalAuditWriter {
  override recordWithin(tx: Prisma.TransactionClient, event: AuditEvent): Promise<void> {
    return super.recordWithin(tx, { ...event, actor: { ...event.actor, sessionId: 'not-a-uuid' } });
  }
}

beforeAll(async () => {
  harness = await createAuthHarness('insurance-reveal');
  rememberLogDestination();
  failing = await createAuthHarness('insurance-reveal-fail', {
    overrides: [{ token: TransactionalAuditWriter, value: new RefusedByPostgres() }],
  });
  rememberLogDestination();
  // The production logger, so the log search reads what production writes.
  for (const each of [harness, failing]) each.app.useLogger(each.app.get(NestPinoLogger));

  records = await createPatientRecords(harness.prisma, TAG, 2);
  for (const record of records) {
    await recordPatientAt(harness.prisma, record.id, await fixtureHospital(harness.prisma, 'a'));
  }
  const provider = await harness.prisma.insuranceProvider.upsert({
    where: { code: PROVIDER_CODE },
    create: { code: PROVIDER_CODE, name: 'E2E Insurance Reveal' },
    update: {},
    select: { id: true },
  });
  insuranceId = randomUUID();
  const owner = { insuranceId, patientId: records[0]!.id };
  sealed = sealPolicyNumber(harness.app.get(EnvelopeService), owner, NUMBER);
  await harness.prisma.patientInsurance.create({
    data: { id: insuranceId, patientId: owner.patientId, providerId: provider.id, ...sealed, plan: 'Gold' },
  });

  admin = await platformAdmin();
  holder = await doctorAt('holder', 'a');
  plain = await doctorAt('plain', 'a');
  foreignHolder = await doctorAt('foreign', 'b');
  for (const doctor of [holder, foreignHolder]) {
    const granted = await grant(doctor);
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    expect(dataOf<{ effective: string[] }>(granted).effective).toContain(PERMISSION);
  }
  const receptionEmail = await register('reception');
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  await harness.prisma.user.update({ where: { email: receptionEmail }, data: { roleId: role.id } });
  await makeClinicalStaff(harness.prisma, receptionEmail, await fixtureHospital(harness.prisma, 'a'));
  reception = await session(receptionEmail);

  patient = await patientAccount('patient', records[0]);
  uninsured = await patientAccount('uninsured', records[1]);
  unlinked = await patientAccount('unlinked');
}, 120_000);

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await harness.prisma.patientInsurance.deleteMany({ where: { patientId: { in: records.map((r) => r.id) } } });
  await harness.prisma.insuranceProvider.deleteMany({ where: { code: PROVIDER_CODE } });
  await destroyPatientRecords(harness.prisma, TAG);
  await failing.reset();
  await failing.close();
  await harness.reset();
  await harness.close();
});

describe('POST /patients/:patientId/insurance/reveal', () => {
  it('is closed to every role until the permission is granted', async () => {
    for (const caller of [plain, reception, admin, patient]) {
      const refused = await reveal(caller, records[0]!.publicId);
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toContain(NUMBER);
      expect(await revealsBy(caller.userId)).toHaveLength(0);
    }
  });

  it('cannot be granted to reception or an administrator', async () => {
    for (const caller of [reception, admin]) {
      const granted = await grant(caller);
      if (granted.status === 200) {
        expect(dataOf<{ effective: string[] }>(granted).effective).not.toContain(PERMISSION);
      } else {
        expect(granted.status).toBeGreaterThanOrEqual(400);
      }
      expect((await reveal(caller, records[0]!.publicId)).status).not.toBe(200);
    }
  });

  it('gives a doctor who holds it and reaches the patient the number, uncached and recorded', async () => {
    const response = await reveal(holder, records[0]!.publicId);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(dataOf(response)).toEqual({ policyNumber: NUMBER, revealedAt: expect.any(String) as string });

    const rows = await revealsBy(holder.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'SECURITY',
      severity: 'WARNING',
      target: `patient:${records[0]!.publicId}`,
      hospitalId: await fixtureHospital(harness.prisma, 'a'),
    });
    const stored = plainText(rows[0]);
    expect(stored).toContain('billing-dispute');
    expect(stored).not.toContain(NUMBER);
    expect(stored).not.toContain(JUSTIFIED.reason);
  });

  it('refuses another hospital’s patient exactly as an unknown one', async () => {
    const elsewhere = await reveal(foreignHolder, records[0]!.publicId);
    const unknown = await reveal(foreignHolder, 'PT-TNOBODY');
    expect(elsewhere.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(errorBody(elsewhere)).toEqual(errorBody(unknown));
    expect(await revealsBy(foreignHolder.userId)).toHaveLength(0);
  });

  it('needs a purpose, and says when nothing is on file', async () => {
    for (const body of [{}, { category: 'billing-dispute', reason: 'short' }]) {
      expect((await reveal(holder, records[0]!.publicId, body)).status).toBe(422);
    }
    expect((await reveal(holder, records[1]!.publicId)).status).toBe(404);
  });
});

describe('POST /me/insurance/reveal', () => {
  it('gives the patient their own number after the password, every time', async () => {
    const wrong = await revealOwn(patient, 'Not-the-password1!');
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toContain(NUMBER);
    const missing = await call(harness, 'post', '/me/insurance/reveal', patient).send({});
    expect(missing.status).toBe(422);
    expect(await revealsBy(patient.userId)).toHaveLength(0);

    const right = await revealOwn(patient);
    expect(right.status, JSON.stringify(right.body)).toBe(200);
    expect(right.headers['cache-control']).toBe('no-store');
    expect(dataOf<{ policyNumber: string }>(right).policyNumber).toBe(NUMBER);
    expect(await revealsBy(patient.userId)).toHaveLength(1);

    // A step-up is not remembered for the next request.
    expect((await call(harness, 'post', '/me/insurance/reveal', patient).send({})).status).toBe(422);
  });

  it('answers only for the caller’s own record', async () => {
    expect(errorBody(await revealOwn(holder)).code).toBe('patient_only');
    const none = await revealOwn(uninsured);
    expect(none.status).toBe(404);
    const noRecord = await revealOwn(unlinked);
    expect(noRecord.status).toBe(409);
    expect(errorBody(noRecord).code).toBe('patient_not_linked');
    for (const response of [none, noRecord]) expect(JSON.stringify(response.body)).not.toContain(NUMBER);
  });
});

describe('when the reveal cannot be recorded', () => {
  it('returns 503 and not the number, to staff and to the patient', async () => {
    for (const response of [
      await reveal(holder, records[0]!.publicId, JUSTIFIED, failing),
      await revealOwn(patient, PASSWORD, failing),
    ]) {
      expect(response.status, JSON.stringify(response.body)).toBe(503);
      expect(errorBody(response).code).toBe('audit_unavailable');
      expect(JSON.stringify(response.body)).not.toContain(NUMBER);
    }
  });
});

function captureLogs(): string[] {
  const lines: string[] = [];
  for (const target of [...logDestinations, process.stdout, process.stderr] as Destination[]) {
    const write = target.write.bind(target);
    vi.spyOn(target, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      lines.push(chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : String(chunk));
      return write(chunk, ...rest);
    });
  }
  return lines;
}

/** Every other answer that could carry the number, for the row as it is stored now. */
async function sweepResponses(): Promise<void> {
  const id = records[0]!.publicId;
  const paths: readonly [Session, string, number][] = [
    [holder, `/patients/${id}`, 200],
    [holder, '/patients?pageSize=100', 200],
    [holder, '/patients/export', 200],
    // The number is no search key. A doctor finds nobody; the masked directory refuses the term.
    [holder, `/patients?q=${PART}`, 200],
    [reception, `/patients?q=${PART}`, 422],
    // A part of the number, because a search answer repeats the caller's own term.
    [holder, `/search?q=${PART}`, 200],
    [reception, '/patients?pageSize=100', 200],
    [reception, `/search?q=${PART}`, 403],
    [patient, '/me/insurance', 200],
    [patient, '/me/profile', 200],
    [patient, '/notifications?pageSize=100', 200],
    [holder, '/notifications?pageSize=100', 200],
    [admin, `/audit-events?q=patient_insurance`, 200],
    [plain, `/patients/${id}/insurance/reveal`, 404],
  ];
  for (const [caller, path, status] of paths) {
    const response = await call(harness, 'get', path, caller);
    expect(response.status, `${path} ${response.text}`).toBe(status);
    expect(response.text, path).not.toContain(NUMBER);
    // Nor the stored form of it, under either name.
    for (const stored of [sealed.policyNumberHash, 'policyNumberEnc', 'policyNumberHash', 'policy_number_']) {
      expect(response.text, path).not.toContain(stored);
    }
    // The number is not searchable: a part of it finds nobody.
    if (path.includes(PART)) expect(response.text, path).not.toContain(id);
    if (path.startsWith('/audit')) expect(response.text).toContain('patient_insurance.reveal');
  }
  const masked = dataOf<{ insurance: { policyNumberLast4: string } }>(await call(harness, 'get', '/me/insurance', patient));
  expect(masked.insurance.policyNumberLast4).toBe(NUMBER.slice(-4));
}

/** The rows other features store, and the insurance row itself once it is encrypted. */
async function sweepTables(encrypted: boolean): Promise<void> {
  // A key on the request is not honoured: a stored replay would keep the number.
  await reveal(holder, records[0]!.publicId).set('Idempotency-Key', 'insurance-reveal-1');
  const tables = await harness.prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND (table_name LIKE 'notification%' OR table_name LIKE 'idempotency%' OR table_name LIKE 'outbox%'
            OR table_name IN ('audit_events', 'patient_insurance'))`;
  expect(tables.length).toBeGreaterThanOrEqual(4);
  expect(tables.map((each) => each.table_name)).toContain('patient_insurance');
  for (const { table_name: table } of tables) {
    if (table === 'patient_insurance' && !encrypted) continue;
    const [row] = await harness.prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM "${table}" t WHERE t::text LIKE $1`,
      `%${NUMBER}%`,
    );
    expect(Number(row?.n), table).toBe(0);
  }
}

describe('the number appears nowhere else', () => {
  it('not in a list, a detail, an export, a search, a notification or an error', sweepResponses);

  it('not in the logs of a reveal that succeeds, is refused or fails', async () => {
    const lines = captureLogs();
    expect((await reveal(holder, records[0]!.publicId)).status).toBe(200);
    expect((await revealOwn(patient)).status).toBe(200);
    expect((await reveal(plain, records[0]!.publicId)).status).toBe(403);
    expect((await revealOwn(patient, 'Not-the-password1!')).status).toBe(401);
    expect((await reveal(holder, records[0]!.publicId, JUSTIFIED, failing)).status).toBe(503);

    const log = lines.join('\n');
    // Not vacuous: each of the five requests left a line of its own.
    for (const status of [200, 401, 403, 503]) {
      expect(
        lines.filter((line) => line.includes('/insurance/reveal') && line.includes(`"statusCode":${String(status)}`)).length,
        String(status),
      ).toBeGreaterThanOrEqual(status === 200 ? 2 : 1);
    }
    expect(log).not.toContain(NUMBER);
    expect(log).not.toContain(JUSTIFIED.reason);
  });

  it('not in the insurance row, a stored notification, audit row or idempotency record', () => sweepTables(true));
});

describe('a number that cannot be opened', () => {
  it('is an error that names no number, records no reveal, and is not replaced by the plain column', async () => {
    const PLAIN = 'PLN-5550-1212-8844';
    const elsewhere = { insuranceId: randomUUID(), patientId: records[1]!.id };
    const copied = sealPolicyNumber(harness.app.get(EnvelopeService), elsewhere, NUMBER);
    const store = (data: Prisma.PatientInsuranceUpdateInput) =>
      harness.prisma.patientInsurance.update({ where: { id: insuranceId }, data });
    const [byStaff, byPatient] = [await revealsBy(holder.userId), await revealsBy(patient.userId)];
    try {
      // Another row's ciphertext, next to a plain number that differs.
      await store({ ...copied, policyNumber: PLAIN });
      const lines = captureLogs();
      for (const response of [
        await reveal(holder, records[0]!.publicId),
        await revealOwn(patient),
        await call(harness, 'get', '/me/insurance', patient),
      ]) {
        expect(response.status, JSON.stringify(response.body)).toBe(500);
        expect(errorBody(response).message).toBe('The insurance number on file cannot be read');
        for (const number of [NUMBER, PLAIN]) {
          expect(response.text).not.toContain(number);
          expect(response.text).not.toContain(number.slice(-4));
        }
      }
      const log = lines.join('\n');
      expect(log).toContain(insuranceId);
      expect(log).not.toContain(NUMBER);
      expect(log).not.toContain(PLAIN);
      expect(await revealsBy(holder.userId)).toHaveLength(byStaff.length);
      expect(await revealsBy(patient.userId)).toHaveLength(byPatient.length);
    } finally {
      await store({ ...sealed, policyNumber: null });
    }
  });
});

describe('a row that is not encrypted yet', () => {
  it('answers exactly as an encrypted one', async () => {
    const encrypted = await call(harness, 'get', '/me/insurance', patient);
    await harness.prisma.patientInsurance.update({
      where: { id: insuranceId },
      data: { policyNumber: NUMBER, policyNumberEnc: null, policyNumberHash: null },
    });
    const masked = await call(harness, 'get', '/me/insurance', patient);
    expect(dataOf(masked)).toEqual(dataOf(encrypted));
    expect(masked.text).not.toContain(NUMBER);
    for (const response of [await reveal(holder, records[0]!.publicId), await revealOwn(patient)]) {
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(dataOf<{ policyNumber: string }>(response).policyNumber).toBe(NUMBER);
    }
  });

  // The state of every row until an operator has run the backfill.
  it('shows and stores the number nowhere else either', async () => {
    await sweepResponses();
    await sweepTables(false);
  });
});
