import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
 * No public patient handle in clear in the request log (#55, ADR-061 §3
 * item 11, owner, 2026-12-10: "Mask identifiers in logs (example:
 * PT-****45)").
 *
 * The unit spec (`redaction-url.spec.ts`) proves the mask; this proves it
 * is what the running application actually writes. A doctor reads a chart
 * by its `PT-…` handle on several clinical routes — in the case the router
 * issued, lower case, percent-encoded, and one that 404s — and every line
 * the process logs meanwhile is scanned.
 *
 * The second test is about everything else a client can put in a path: a name,
 * an email address, a phone or record number. The line names the route that
 * answered and none of it.
 *
 * ## How the log is captured
 *
 * The access log is pino-http's, and pino does not write through
 * `process.stdout.write`: it writes to its own destination (a SonicBoom on
 * fd 1). So the capture wraps that destination's `write`, reached through
 * `PinoLogger.root` — the logger nestjs-pino hands pino-http — and the
 * `pino.stream` symbol on it. Per-request child loggers inherit the same
 * destination, so every access-log line passes through it. Nest's own
 * `Logger` and the two process streams are captured as well, for the
 * exception filter and anything else that logs.
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const PASSWORD = 'Medora123!';

const createdCharts: string[] = [];

async function seedDoctor(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));

  const response = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD, rememberMe: false });

  return dataOf<{ accessToken: string }>(response).accessToken;
}

async function createPatient(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({
      fullName: 'Log Masked Patient',
      dateOfBirth: '1981-03-14',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 100 555 0142',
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

/** Starts capturing every log line; returns the buffer it fills. */
function captureLogs(): string[] {
  const captured: string[] = [];

  const destination = pinoDestination();
  const write = destination.write.bind(destination);
  vi.spyOn(destination, 'write').mockImplementation((chunk: unknown) => {
    captured.push(text(chunk));
    return write(chunk);
  });

  for (const method of ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const) {
    vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => {
      captured.push(args.map(text).join(' '));
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    const streamWrite = stream.write.bind(stream);
    vi.spyOn(stream, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      captured.push(text(chunk));
      return (streamWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    });
  }

  return captured;
}

/** What `maskPatientIds` should leave of a handle, for the positive check. */
function maskedForm(publicId: string): string {
  return `PT-****${publicId.slice(-2)}`;
}

beforeAll(async () => {
  harness = await createAuthHarness('log-mask');
}, 60_000);

beforeEach(async () => {
  await clearCharts();
  await harness.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await clearCharts();
  await harness.reset();
  await harness.close();
});

describe('request log patient-id masking (#55, ADR-061 §3 item 11)', () => {
  it('writes no PT- handle in clear for clinical routes, only the masked form', async () => {
    const token = await seedDoctor('logmasker');
    const publicId = await createPatient(token);
    // The sequence handle is long enough that the mask keeps two characters.
    expect(publicId).toMatch(/^PT-[A-Za-z0-9_-]{4,}$/);
    const body = publicId.slice(3);

    const captured = captureLogs();

    const reads = [
      `${PATIENTS}/${publicId}`,
      `${PATIENTS}/${publicId}/profile`,
      `${PATIENTS}/${publicId}/notes`,
      `${PATIENTS}/${publicId}/vitals`,
      `${PATIENTS}/${publicId}/allergies?patientId=${publicId}`,
    ];
    for (const path of reads) {
      const response = await request(harness.server)
        .get(path)
        .set('Authorization', `Bearer ${token}`);
      expect(response.status, path).toBe(200);
    }

    // Variants the scan must also keep out: lower case, the encoded hyphen,
    // and a chart that does not exist (the 404 path).
    for (const path of [
      `${PATIENTS}/${publicId.toLowerCase()}/notes`,
      `${PATIENTS}/PT%2D${body}/notes`,
      `${PATIENTS}/PT-9X8Y7Z65/notes`,
    ]) {
      await request(harness.server).get(path).set('Authorization', `Bearer ${token}`);
    }

    const log = captured.join('\n');

    // The scan covered real access-log lines, and they carry the masked path.
    expect(log).toContain(`${PATIENTS}/${maskedForm(publicId)}/notes`);
    expect(log).toContain(`${PATIENTS}/PT-****65/notes`);

    // No handle in clear: not the chart's, in any case or encoding, and not
    // the missing one's.
    for (const clear of [publicId, publicId.toLowerCase(), `PT%2D${body}`, 'PT-9X8Y7Z65']) {
      expect(log).not.toContain(clear);
    }
    // And, generically, no `PT-` (or `pt-`) handle that is not masked.
    // Appointment handles (`APT-…`) are excluded by the same boundary the
    // mask uses.
    expect(log).not.toMatch(/(?<![A-Za-z0-9_])pt(?:-|%2d)(?!\*{4})/i);
  });

  /** The access-log lines among what was captured, as raw text. */
  function accessLines(captured: readonly string[]): string[] {
    return captured
      .flatMap((chunk) => chunk.split('\n'))
      .filter((line) => line.startsWith('{') && line.includes('"responseTime"'));
  }

  /**
   * The log without what the logger itself puts on a line: the time, the
   * process, the server and random ids. Any of these can hold four typed digits
   * by chance: `"time":1798838070442` contains `0442`. Nothing typed below is a
   * uuid, so leaving those out hides none of it.
   */
  function withoutOwnValues(log: string): string {
    return log
      .replace(/"(time|pid|responseTime)":\d+/gi, '"$1":0')
      .replace(/"hostname":"[^"]*"/gi, '"hostname":""')
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<uuid>');
  }

  it('writes the route and nothing a client typed into the path, one line per request', async () => {
    const token = await seedDoctor('logtyped');
    // What must not be found again, and the ways it is sent.
    const typed: [hidden: string[], sent: string[]][] = [
      [
        ['Zqname', 'Xavier'],
        ['Zqname%20Xavier', '%5Aqname+Xavier', 'PT-1001%20Zqname'],
      ],
      [['zqnadia'], ['zqnadia', 'zqnadia%2Fprofile']],
      [
        ['zqmail', 'patients.test'],
        ['zqmail.x@patients.test', 'zqmail.x%40patients.test'],
      ],
      [['0442'], ['0442-20', 'MR-0442-20']],
      [['201005550142'], ['%2B201005550142', '+201005550142']],
    ];
    const captured = captureLogs();

    const expected: { id: string; method: string; path: string; status: number }[] = [];
    const ask = async (method: 'get' | 'delete', url: string, path: string) => {
      const response = await request(harness.server)[method](url).set('Authorization', `Bearer ${token}`);
      const id = String(response.headers['x-correlation-id']);
      expected.push({ id, method: method.toUpperCase(), path, status: response.status });
    };
    for (const value of typed.flatMap(([, sent]) => sent)) {
      await ask('get', `${PATIENTS}/${value}`, `${PATIENTS}/:patientId`);
      await ask(
        'get',
        `/API/v1/Patients/${value}/notes?q=${value}`,
        `${PATIENTS}/:patientId/notes`,
      );
      await ask(
        'get',
        `/api/v1/conversations/${value}/messages`,
        '/api/v1/conversations/:conversationId/messages',
      );
      // No such route, and no such method on the route.
      await ask('get', `/api/v1/nope/${value}/x`, '<unmatched>');
      await ask('delete', `${PATIENTS}/${value}/notes`, '<unmatched>');
    }
    // Nor is the bare prefix a route.
    await ask('get', '/api/v1', '<unmatched>');
    // Identifiers of the platform's own making stay, to search the log by.
    const conversationId = randomUUID();
    await ask(
      'get',
      `/api/v1/conversations/${conversationId}/messages`,
      `/api/v1/conversations/${conversationId}/messages`,
    );
    await ask('get', '/api/v1/appointments/APT-1001', '/api/v1/appointments/APT-1001');
    // Refused before a route is looked for: an escape that cannot be decoded, a
    // body that is too large, is not JSON, or has an unknown encoding.
    const refused = [await request(harness.server).get(`${PATIENTS}/zqnadia%E0%A4%A/notes`).expect(400)];
    const post = () =>
      request(harness.server)
        .post(`${PATIENTS}/Zqname%20Xavier/notes?q=Zqname`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json');
    refused.push(
      await post()
        .send(JSON.stringify({ body: 'a'.repeat(2_000_000) }))
        .expect(413),
      await post().send('{"body": ').expect(400),
      await post().set('Content-Encoding', 'zqunknown').send('{}').expect(415),
    );

    // In no line, in no case and no encoding.
    const log = captured.join('\n').toLowerCase();
    const written = withoutOwnValues(log);
    for (const hidden of typed.flatMap(([words]) => words)) {
      expect(written).not.toContain(hidden.toLowerCase());
      // A typed value is still found in every other part of a line.
      const leak = `{"time":1798838070442,"req":{"id":"${randomUUID()}"},"path":"/x/${hidden}"}`;
      expect(withoutOwnValues(leak)).toContain(hidden);
    }

    // The lines compared below are those of `expected` alone.
    for (const { headers } of refused) {
      expect(headers['x-correlation-id']).toBeDefined();
      expect(log).not.toContain(headers['x-correlation-id']);
    }

    const lines = accessLines(captured);
    expect(lines).toHaveLength(expected.length);
    for (const [index, { id, method, path, status }] of expected.entries()) {
      const line = lines[index]!;
      expect(JSON.parse(line)).toMatchObject({
        req: { id, method },
        res: { statusCode: status },
        path,
        responseTime: expect.any(Number) as number,
      });
      expect(line.split('"path":')).toHaveLength(2);
      expect(line).not.toContain('"url"');
    }
  });
});
