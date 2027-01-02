import { ConsoleLogger, HttpStatus } from '@nestjs/common';
import { Logger as PinoNestLogger, PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppException } from '../src/common/errors/app.exception';
import { PatientService } from '../src/modules/patients/services/patient.service';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * No patient identifier in clear in an **error** log line (#55, ADR-061 §3
 * item 11: "Mask identifiers in logs (example: PT-****45)").
 *
 * `request-log-patient-id-masking.e2e-spec.ts` covers the access log's
 * path. This covers the other way a handle reaches the log store: the
 * exception filter's line for a 5xx, which carries the error's message and
 * stack — free text a service or a driver wrote, and the place a handle,
 * an email or a row value can hide.
 *
 * ## The logger is production's
 *
 * The harness does not call `app.useLogger`, so by default Nest's `Logger`
 * writes through its console logger and pino's hooks and serialisers never
 * see the filter's line. This suite installs the nestjs-pino logger exactly
 * as `main.ts` does, and captures at pino's destination — after
 * serialisation, redaction and the `logMethod` hook — so what is asserted
 * is what production would write. Nest's `Logger` is not mocked: its raw
 * arguments are the unmasked input, not output.
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const PASSWORD = 'Medora123!';
const PATIENT_NAME = 'Errlog Masked Patient';
const PATIENT_PHONE = '+20 100 555 0177';

const createdCharts: string[] = [];

async function seedDoctor(local: string): Promise<{ token: string; email: string }> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));

  const response = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD, rememberMe: false });

  return { token: dataOf<{ accessToken: string }>(response).accessToken, email };
}

async function createPatient(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({
      fullName: PATIENT_NAME,
      dateOfBirth: '1979-06-02',
      gender: 'female',
      bloodType: 'O+',
      phone: PATIENT_PHONE,
      allergies: [],
      chronicConditions: [],
    });

  expect(response.status).toBe(201);
  const publicId = dataOf<{ id: string }>(response).id;
  createdCharts.push(publicId);
  return publicId;
}

async function clearCharts(): Promise<void> {
  if (harness === undefined || createdCharts.length === 0) return;
  const charts = await harness.prisma.patient.findMany({
    where: { publicId: { in: createdCharts } },
    select: { id: true },
  });
  await purgeHospitalRecords(
    harness.prisma,
    charts.map((row) => row.id),
  );
  await harness.prisma.patient.deleteMany({ where: { publicId: { in: createdCharts } } });
  createdCharts.length = 0;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** pino's destination, behind the `pino.stream` symbol on the root logger. */
function pinoDestination(): { write: (chunk: unknown) => unknown } {
  const root = PinoLogger.root as unknown as Record<symbol, unknown>;
  let symbol: symbol | undefined;
  for (let owner: object | null = root; owner !== null && symbol === undefined; ) {
    symbol = Object.getOwnPropertySymbols(owner).find(
      (candidate) => candidate.description === 'pino.stream',
    );
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  if (symbol === undefined) throw new Error('pino destination not found on PinoLogger.root');
  return root[symbol] as { write: (chunk: unknown) => unknown };
}

/** Captures every line pino writes, and both process streams. */
function captureLogs(): string[] {
  const captured: string[] = [];

  const destination = pinoDestination();
  const write = destination.write.bind(destination);
  vi.spyOn(destination, 'write').mockImplementation((chunk: unknown) => {
    captured.push(text(chunk));
    return write(chunk);
  });
  for (const stream of [process.stdout, process.stderr]) {
    const streamWrite = stream.write.bind(stream);
    vi.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      captured.push(text(chunk));
      return (streamWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    });
  }

  return captured;
}

/** The filter's line for this request: an error-level line naming the cause. */
function filterLine(captured: readonly string[]): Record<string, unknown> {
  const lines = captured
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.includes('Unhandled exception'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(lines).toHaveLength(1);
  return lines[0] ?? {};
}

function maskedForm(publicId: string): string {
  return `PT-****${publicId.slice(-2)}`;
}

/** No handle in clear in any case or encoding, nor the patient's contact details. */
function expectNoClearIdentifiers(log: string, handles: readonly string[], emails: readonly string[]): void {
  for (const handle of handles) {
    expect(log).not.toContain(handle);
    expect(log).not.toContain(handle.toLowerCase());
  }
  for (const email of emails) expect(log).not.toContain(email);
  expect(log).not.toContain(PATIENT_NAME);
  expect(log).not.toContain(PATIENT_PHONE);
  expect(log).not.toMatch(/(?<![A-Za-z0-9_])pt(?:-|%2d)(?!\*{4})/i);
}

beforeAll(async () => {
  harness = await createAuthHarness('errlog-mask');
  // As `main.ts` does: every Nest `Logger` writes through pino from here on.
  harness.app.useLogger(harness.app.get(PinoNestLogger));
}, 60_000);

beforeEach(async () => {
  await clearCharts();
  await harness.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  harness.app.useLogger(new ConsoleLogger());
  await clearCharts();
  await harness.reset();
  await harness.close();
});

describe('error log patient-identifier masking (#55, ADR-061 §3 item 11)', () => {
  it('masks a handle and an email that an unhandled error’s message carries', async () => {
    const { token, email } = await seedDoctor('errlogplain');
    const publicId = await createPatient(token);
    expect(publicId).toMatch(/^PT-[A-Za-z0-9_-]{4,}$/);

    vi.spyOn(PatientService.prototype, 'profile').mockRejectedValue(
      new Error(`Profile bundle failed for ${publicId} (requested by ${email})`),
    );
    const captured = captureLogs();

    const response = await request(harness.server)
      .get(`${PATIENTS}/${publicId}/profile`)
      .set('Authorization', `Bearer ${token}`);

    // The response contract is unchanged: generic message, a ref, no cause.
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ message: 'Internal server error', code: 'internal_error' });

    const line = filterLine(captured);
    // Still diagnosable: class, masked message, frames, masked path, method.
    expect(line).toMatchObject({
      err: {
        type: 'Error',
        message: `Profile bundle failed for ${maskedForm(publicId)} (requested by [email])`,
      },
      path: `${PATIENTS}/${maskedForm(publicId)}/profile`,
      method: 'GET',
    });
    expect((line.err as { stack?: string }).stack).toContain('error-log-phi-masking.e2e-spec.ts');

    expectNoClearIdentifiers(captured.join('\n'), [publicId], [email]);
  });

  it('names the route of a failed request, and nothing a client typed into the path', async () => {
    const { token } = await seedDoctor('errlogtyped');
    vi.spyOn(PatientService.prototype, 'profile').mockRejectedValue(
      new Error('Profile bundle failed'),
    );
    const captured = captureLogs();

    const response = await request(harness.server)
      .get(`${PATIENTS}/Zqname%20Xavier/profile?q=Zqquery`)
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(500);
    expect(captured.join('\n')).not.toMatch(/Zqname|Xavier|Zqquery/);

    // Written while the request ran: it carries the request's own fields too.
    const line = filterLine(captured);
    expect(line).toMatchObject({
      path: `${PATIENTS}/:patientId/profile`,
      method: 'GET',
      correlationId: response.headers['x-correlation-id'],
    });
    expect(line.req).toEqual({ id: response.headers['x-correlation-id'], method: 'GET' });
    // The access line of the same request says where it failed as well.
    const access = captured
      .flatMap((chunk) => chunk.split('\n'))
      .filter((entry) => entry.includes('"responseTime"'));
    expect(access).toHaveLength(1);
    expect(JSON.parse(access[0]!)).toMatchObject({
      level: 50,
      path: `${PATIENTS}/:patientId/profile`,
      res: { statusCode: 500 },
    });
  });

  it('masks a 5xx AppException’s logged message without changing its response body', async () => {
    const { token } = await seedDoctor('errlogapp');
    const publicId = await createPatient(token);
    const message = `Chart ${publicId} is temporarily unavailable`;

    vi.spyOn(PatientService.prototype, 'profile').mockRejectedValue(
      new AppException(HttpStatus.SERVICE_UNAVAILABLE, { message, code: 'service_unavailable' }),
    );
    const captured = captureLogs();

    const response = await request(harness.server)
      .get(`${PATIENTS}/${publicId}/profile`)
      .set('Authorization', `Bearer ${token}`);

    // The client's own envelope is exactly what the service threw.
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ message, code: 'service_unavailable' });

    const line = filterLine(captured);
    expect((line.err as { message?: string }).message).toBe(
      `Chart ${maskedForm(publicId)} is temporarily unavailable`,
    );
    expect(line.err).toMatchObject({ errorCode: 'service_unavailable' });

    expectNoClearIdentifiers(captured.join('\n'), [publicId], []);
  });

  it('withholds the row a real Prisma unique violation carries (another chart’s handle)', async () => {
    const { token } = await seedDoctor('errlogprisma');
    const publicId = await createPatient(token);
    const otherId = await createPatient(token);

    // A real driver error, raised by the database: moving one chart onto the
    // other's handle violates `public_id`'s unique index, and Postgres's
    // DETAIL line — `Key (public_id)=(PT-…) already exists.` — rides on it.
    vi.spyOn(PatientService.prototype, 'profile').mockImplementation(async () => {
      await harness.prisma.patient.update({ where: { publicId }, data: { publicId: otherId } });
      throw new Error('unreachable: the update must have failed');
    });
    const captured = captureLogs();

    const response = await request(harness.server)
      .get(`${PATIENTS}/${publicId}/profile`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ message: 'Internal server error', code: 'internal_error' });

    const line = filterLine(captured);
    expect(line.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2002' });
    expect(line.err).not.toHaveProperty('message');
    expect(line.err).not.toHaveProperty('meta');

    expectNoClearIdentifiers(captured.join('\n'), [publicId, otherId], []);
  });
});
