/**
 * The patient's approximate position is used for one search and forgotten
 * (DSC-02, OD-10; patient app `docs/STORE_PRIVACY.md` §6).
 *
 * The patient app sends `near=lat,lng`, rounded to two decimals (≈1 km), to
 * `GET /patient/discovery/search` and nowhere else. These tests prove what
 * the server does with it by observing the real code, not by trusting the
 * comments that say so:
 *
 * - the real `DiscoveryRepository` runs against a recording database: every
 *   statement it issues is a read, and none of them carries the position;
 * - the real access-log configuration logs a real HTTP request: the line
 *   names the route, never the query string;
 * - the real exception filter logs a 5xx for that URL without the position;
 * - the service holds nothing between requests;
 * - only two request schemas in the API accept a coordinate at all.
 *
 * What the database, Redis and the audit tables hold after real requests is
 * proved end to end by `test/discovery-location-retention.e2e-spec.ts`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative, sep } from 'node:path';
import { Writable } from 'node:stream';

import { Logger } from '@nestjs/common';
import express from 'express';
import pinoHttp, { type Options } from 'pino-http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AllExceptionsFilter } from '../../../common/http/all-exceptions.filter';
import { buildLoggerOptions } from '../../../common/logging/logger.config';
import type { PrismaService } from '../../../shared/database';
import type { ProfilePhotoUrls } from '../../../shared/files';

import { DiscoveryRepository } from './discovery.repository';
import { discoverySearchSchema } from './discovery.schema';
import { DiscoveryService } from './discovery.service';

/** What the patient app sends: two decimals. Values no fixture below uses. */
const NEAR = '24.71,46.68';
const MARKERS = ['24.71', '46.68'] as const;

const containsPosition = (value: unknown): boolean => {
  const text = JSON.stringify(value) ?? '';
  return MARKERS.some((marker) => text.includes(marker));
};

const patient: AuthenticatedUser = {
  id: '11111111-1111-4111-8111-111111111111',
  publicId: 'usr_x',
  role: 'patient',
  permissions: [],
  sessionId: 's',
};

const decimal = (value: number) => ({ toNumber: () => value });

/** One active doctor at a hospital whose single location has coordinates. */
const DOCTOR_ROW = {
  id: '22222222-2222-4222-8222-222222222222',
  fullName: 'Dr Test',
  title: null,
  specialty: 'Cardiology',
  photoUrl: null,
  yearsOfExperience: 5,
  languages: ['en'],
  specialties: [],
  employments: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      department: null,
      hospital: {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Test Hospital',
        timezone: 'Asia/Riyadh',
        locations: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            name: 'Main',
            addressLine1: 'Street 1',
            addressLine2: null,
            city: 'Riyadh',
            region: null,
            countryCode: 'SA',
            latitude: decimal(24.8),
            longitude: decimal(46.6),
          },
        ],
      },
    },
  ],
};

/** Prisma operations that cannot change a row. */
const READ_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);

interface Statement {
  readonly model: string;
  readonly operation: string;
  readonly args: unknown;
}

/**
 * A `PrismaService` whose `db` records every statement: model, operation
 * and arguments. Answers come from `answers` ("model.operation"); a missing
 * answer is an empty list for `findMany` and `null` otherwise. `failOn`
 * makes one statement reject, as a dropped connection would.
 */
function recordingPrisma(answers: Record<string, unknown> = {}, failOn?: string) {
  const statements: Statement[] = [];
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, operation) => (args: unknown) => {
          const key = `${name}.${String(operation)}`;
          statements.push({ model: name, operation: String(operation), args });
          if (key === failOn) return Promise.reject(new Error('connection terminated'));
          if (key in answers) return Promise.resolve(answers[key]);
          return Promise.resolve(String(operation) === 'findMany' ? [] : null);
        },
      },
    );
  const db = new Proxy({}, { get: (_target, name) => model(String(name)) });
  // Anything on the client itself ($executeRaw, $transaction, …) is recorded
  // too, so a write that bypasses a model delegate cannot go unseen.
  const prisma = new Proxy(
    { db },
    {
      get: (target, name) =>
        name === 'db'
          ? target.db
          : (...args: unknown[]) => {
              statements.push({ model: '$client', operation: String(name), args });
              return Promise.resolve(null);
            },
    },
  );
  return { statements, prisma: prisma as unknown as PrismaService };
}

function discovery(answers: Record<string, unknown> = {}, failOn?: string) {
  const { statements, prisma } = recordingPrisma(
    { 'doctor.findMany': [DOCTOR_ROW], ...answers },
    failOn,
  );
  const photoRefs: unknown[] = [];
  const photos = {
    lookup: (refs: unknown) => {
      photoRefs.push(refs);
      return Promise.resolve(() => null);
    },
  };
  const service = new DiscoveryService(
    new DiscoveryRepository(prisma),
    photos as unknown as ProfilePhotoUrls,
  );
  return { service, statements, photoRefs };
}

/** Everything handed to Nest's logger or the console while a test runs. */
function captureLogs(): { readonly lines: unknown[][] } {
  const lines: unknown[][] = [];
  const record = (...args: unknown[]) => {
    lines.push(args);
  };
  for (const method of ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const) {
    vi.spyOn(Logger.prototype, method).mockImplementation(record);
    vi.spyOn(Logger, method).mockImplementation(record);
  }
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation(record);
  }
  return { lines };
}

describe('the position is used for the current search only', () => {
  let logs: { readonly lines: unknown[][] };
  beforeEach(() => {
    logs = captureLogs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes a distance from it, through reads that never carry it', async () => {
    const { service, statements, photoRefs } = discovery();

    const page = await service.search(
      patient,
      discoverySearchSchema.parse({ near: NEAR, sort: 'distance' }),
    );

    // The position was used: there is a distance, ≈10 km.
    expect(page.items[0]?.distanceKm).toBeGreaterThan(5);
    expect(page.items[0]?.distanceKm).toBeLessThan(20);

    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((s) => !READ_OPERATIONS.has(s.operation))).toEqual([]);
    expect(statements.filter((s) => containsPosition(s.args))).toEqual([]);
    expect(containsPosition(photoRefs)).toBe(false);
    expect(logs.lines.filter((line) => containsPosition(line))).toEqual([]);
  });

  it('does not echo the position in the response', async () => {
    const { service } = discovery();

    const page = await service.search(patient, discoverySearchSchema.parse({ near: NEAR }));

    expect(page.items).toHaveLength(1);
    expect(containsPosition(page)).toBe(false);
  });

  it('keeps nothing for the next request', async () => {
    const { service } = discovery();

    await service.search(patient, discoverySearchSchema.parse({ near: NEAR, sort: 'distance' }));
    const next = await service.search(patient, discoverySearchSchema.parse({}));

    // Same service instance, no position sent: no distance anywhere.
    expect(next.items[0]?.distanceKm).toBeNull();
  });

  it('writes nothing and logs nothing of it for an insured patient', async () => {
    const { service, statements } = discovery({
      'patientInsurance.findFirst': { providerId: '66666666-6666-4666-8666-666666666666' },
      'hospitalInsuranceCoverage.findMany': [
        { hospitalId: '44444444-4444-4444-8444-444444444444' },
      ],
    });

    const page = await service.search(patient, discoverySearchSchema.parse({ near: NEAR }));

    expect(page.items[0]?.insurance).toEqual({ covered: true });
    expect(statements.filter((s) => !READ_OPERATIONS.has(s.operation))).toEqual([]);
    expect(statements.filter((s) => containsPosition(s.args))).toEqual([]);
    expect(logs.lines.filter((line) => containsPosition(line))).toEqual([]);
  });

  it('writes nothing when the search fails part-way', async () => {
    const { service, statements } = discovery({}, 'doctor.findMany');

    await expect(
      service.search(patient, discoverySearchSchema.parse({ near: NEAR, sort: 'distance' })),
    ).rejects.toThrow('connection terminated');

    expect(statements.filter((s) => !READ_OPERATIONS.has(s.operation))).toEqual([]);
    expect(statements.filter((s) => containsPosition(s.args))).toEqual([]);
    expect(logs.lines.filter((line) => containsPosition(line))).toEqual([]);
  });

  it('is refused for a non-patient before anything is read', async () => {
    const { service, statements } = discovery();

    await expect(
      service.search({ ...patient, role: 'doctor' }, discoverySearchSchema.parse({ near: NEAR })),
    ).rejects.toMatchObject({ status: 403 });
    expect(statements).toEqual([]);
  });
});

describe('the access log records the route, never the position', () => {
  /** Serves one request through the real pino-http configuration. */
  async function logRequest(url: string, status: number): Promise<Record<string, unknown>[]> {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString('utf8'));
        done();
      },
    });
    const app = express();
    app.use(pinoHttp(buildLoggerOptions({ appEnv: 'production' }).pinoHttp as Options, sink));
    app.get('/api/v1/patient/discovery/search', (_request, response) => {
      response.status(status).end('{}');
    });
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
      const { port } = server.address() as AddressInfo;
      await fetch(`http://127.0.0.1:${port}${url}`);
      // pino-http writes on the response's `finish`.
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it.each([
    ['a successful search', 200],
    ['a rejected position', 422],
    ['a failed search', 500],
  ])('for %s', async (_case, status) => {
    const lines = await logRequest(
      `/api/v1/patient/discovery/search?near=${NEAR}&sort=distance`,
      status,
    );

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(containsPosition(line)).toBe(false);
      expect(line['path']).toBe('/api/v1/patient/discovery/search');
    }
  });
});

describe('the 5xx log line records the route, never the position', () => {
  it('logs the failure without the query string', () => {
    const filter = new AllExceptionsFilter();
    const logged: unknown[] = [];
    let body: unknown;
    Object.defineProperty(filter, 'logger', {
      value: {
        error: (...args: unknown[]) => logged.push(args),
        warn: (...args: unknown[]) => logged.push(args),
        log: (...args: unknown[]) => logged.push(args),
      },
    });
    const response = {
      setHeader: () => undefined,
      status: () => response,
      json: (value: unknown) => {
        body = value;
      },
    };

    filter.catch(new Error('connection terminated'), {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({
          url: `/api/v1/patient/discovery/search?near=${NEAR}`,
          method: 'GET',
          headers: {},
          baseUrl: '',
          route: { path: '/api/v1/patient/discovery/search' },
          params: {},
        }),
      }),
    } as never);

    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).toContain('/api/v1/patient/discovery/search');
    expect(containsPosition(logged)).toBe(false);
    expect(containsPosition(body)).toBe(false);
  });
});

describe('validation accepts a position, and only a well-formed one', () => {
  it.each([
    ['two decimals, as the app sends', '24.71,46.68', { latitude: 24.71, longitude: 46.68 }],
    ['spaces after the comma', '-33.87, 151.21', { latitude: -33.87, longitude: 151.21 }],
    ['the origin', '0,0', { latitude: 0, longitude: 0 }],
    ['the north-east bound', '90,180', { latitude: 90, longitude: 180 }],
    ['the south-west bound', '-90,-180', { latitude: -90, longitude: -180 }],
  ])('accepts %s', (_case, near, parsed) => {
    expect(discoverySearchSchema.parse({ near }).near).toEqual(parsed);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['not numbers', 'abc,def'],
    ['one number', '24.71'],
    ['a trailing comma', '24.71,'],
    ['a leading comma', ',46.68'],
    ['three numbers', '24.71,46.68,10'],
    ['a semicolon', '24.71;46.68'],
    ['exponent notation', '1e1,2'],
    ['hexadecimal', '0x10,0'],
    ['NaN', 'NaN,NaN'],
    ['Infinity', 'Infinity,0'],
    ['four integer digits', '1234,0'],
    ['latitude above 90', '90.01,0'],
    ['latitude below -90', '-90.01,0'],
    ['longitude above 180', '0,180.01'],
    ['longitude below -180', '0,-180.01'],
    ['a repeated parameter', ['24.71,46.68', '21.49,39.19']],
    ['an object', { lat: 24.71, lng: 46.68 }],
  ])('rejects %s', (_case, near) => {
    expect(discoverySearchSchema.safeParse({ near }).success).toBe(false);
  });

  it('refuses a distance sort without a position', () => {
    expect(discoverySearchSchema.safeParse({ sort: 'distance' }).success).toBe(false);
  });

  it('drops any other spelling of a position instead of passing it on', () => {
    const parsed = discoverySearchSchema.parse({
      lat: '24.71',
      lng: '46.68',
      latitude: '24.71',
      longitude: '46.68',
      location: NEAR,
    });

    expect(containsPosition(parsed)).toBe(false);
  });
});

describe('no other request schema accepts a coordinate', () => {
  /**
   * Request validation lives in `*.schema.ts` files and `dto/` folders. A
   * coordinate-shaped key anywhere else in them would be a second way for a
   * patient's position to reach the server, and §6 of the patient app's
   * store privacy declaration would have to change with it.
   *
   * The two that exist:
   * - `near` — this endpoint, the patient's approximate position (parsed
   *   into `latitude`/`longitude` in the same file);
   * - `latitude`/`longitude` — an administrator setting where a HOSPITAL
   *   location is (`hospital-admin.schema.ts`): a building, not a person.
   */
  const ALLOWED: Record<string, readonly string[]> = {
    // `latitude`/`longitude` here are what `near` is parsed into.
    'modules/doctors/discovery/discovery.schema.ts': ['latitude', 'longitude', 'near'],
    'modules/hospitals/dto/hospital-admin.schema.ts': ['latitude', 'longitude'],
  };
  const COORDINATE_KEY =
    /\b(near|latitude|longitude|lat|lng|lon|coords|coordinates|geolocation|position)\??\s*:/g;
  const SRC = join(__dirname, '..', '..', '..');

  function requestSchemaFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return requestSchemaFiles(path);
      const rel = relative(SRC, path).split(sep).join('/');
      const isRequestSchema = rel.endsWith('.schema.ts') || rel.includes('/dto/');
      return isRequestSchema && !rel.endsWith('.spec.ts') && rel !== 'config/env.schema.ts'
        ? [rel]
        : [];
    });
  }

  it('finds them only where they are accounted for', () => {
    const found: Record<string, string[]> = {};
    for (const file of requestSchemaFiles(SRC)) {
      const source = readFileSync(join(SRC, file), 'utf8')
        // Comments are not fields.
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const keys = [...source.matchAll(COORDINATE_KEY)].map((match) => match[1] as string);
      if (keys.length > 0) found[file] = [...new Set(keys)].sort();
    }

    expect(found).toEqual(
      Object.fromEntries(Object.entries(ALLOWED).map(([file, keys]) => [file, [...keys].sort()])),
    );
  });
});
