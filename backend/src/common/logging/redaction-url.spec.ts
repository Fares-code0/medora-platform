import express, { type Request } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { loggablePath, maskApiKeys, maskPatientIds } from './redaction';

/**
 * What `loggablePath` says about a request for `path`, read when the response
 * is finished, as the access log does. A real router, so a parameter arrives
 * decoded exactly as the application's own routes receive it.
 */
async function logged(path: string): Promise<string> {
  const app = express();
  let line = '';
  app.use((req: Request, res, next) => {
    res.on('finish', () => {
      line = loggablePath(req, res.statusCode);
    });
    next();
  });
  // As Nest mounts middleware for every path: two route layers of its own.
  for (const mount of ['/api/v1$', '/api/v1/*']) {
    app.all(mount, (_req, _res, next) => {
      next();
    });
  }
  for (const route of [
    '/api/v1/patients',
    '/api/v1/patients/:patientId',
    '/api/v1/patients/:patientId/files/:fileId',
    '/api/v1/patients/:patientId/links/:otherPatientId',
    '/api/v1/patients/:patientId/profile',
    '/api/v1/appointments/:appointmentId/reschedule',
    '/api/v1/medical-records/:id',
    '/api/v1/x/:id/revoke',
  ]) {
    app.get(route, (_req, res) => {
      res.end();
    });
  }
  await request(app).get(path);
  return line;
}

describe('loggablePath', () => {
  const UUID = '9f1c2e1a-7b7d-4c5e-9f5e-0c1d2e3f4a5b';

  it.each([
    ['/api/v1/patients?q=Mona%20Adel', '/api/v1/patients'],
    // #55, ADR-061 §3 item 11: the handle is masked, not logged in clear.
    ['/api/v1/patients/PT-1001/profile', '/api/v1/patients/PT-****01/profile'],
    ['/api/v1/patients/PT-1001?patientId=PT-1002', '/api/v1/patients/PT-****01'],
    ['/api/v1/patients/PT-1001/links/PT-2077', '/api/v1/patients/PT-****01/links/PT-****77'],
    // Identifiers of the platform's own making stay.
    ['/api/v1/appointments/APT-1001/reschedule', '/api/v1/appointments/APT-1001/reschedule'],
    ['/api/v1/appointments/A%50T-123456/reschedule', '/api/v1/appointments/APT-123456/reschedule'],
    ['/api/v1/medical-records/MR-10042', '/api/v1/medical-records/MR-10042'],
    ['/api/v1/medical-records/LAB-100429', '/api/v1/medical-records/LAB-100429'],
    ['/api/v1/medical-records/RX-200099', '/api/v1/medical-records/RX-200099'],
    [`/api/v1/patients/PT-1001/files/${UUID}`, `/api/v1/patients/PT-****01/files/${UUID}`],
    // #411: a platform API key pasted where an id belongs keeps its prefix only.
    [
      '/api/v1/x/mdra_live_0a1b2c.ab-CD_ef-12/revoke',
      '/api/v1/x/mdra_live_0a1b2c.[redacted]/revoke',
    ],
    [
      '/api/v1/x/mdra_live_0a1b2c%2Eab-CD_ef-12/revoke',
      '/api/v1/x/mdra_live_0a1b2c.[redacted]/revoke',
    ],
    [
      '/api/v1/x/mdra_live_0a1b2c%252Eab-CD_ef-12/revoke',
      '/api/v1/x/mdra_live_0a1b2c.[redacted]/revoke',
    ],
    // The route's own spelling, whatever the client's.
    ['/API/v1/Patients/PT-1001/', '/api/v1/patients/PT-****01'],
    // No route: nothing of what was asked for.
    ['/api/v1/nope/PT-1001/x', '<unmatched>'],
    ['/api/v1', '<unmatched>'],
    ['/', '<unmatched>'],
  ])('logs %s as %s', async (path, expected) => {
    expect(await logged(path)).toBe(expected);
  });

  it.each([
    ['an encoded character in the handle', 'PT-%37K2M9Q45'],
    ['an encoded prefix letter', '%50T-7K2M9Q45'],
    ['an encoded second prefix letter', 'P%54-7K2M9Q45'],
    ['an encoded hyphen', 'PT%2D7K2M9Q45'],
    ['lower case', 'pt-7k2m9q45'],
  ])(
    'masks a handle hidden by %s (the router decodes it to the same chart)',
    async (_case, handle) => {
      expect(await logged(`/api/v1/patients/${handle}/profile`)).toBe(
        '/api/v1/patients/PT-****45/profile',
      );
    },
  );

  it.each([
    ['a name', 'Zqname%20Xavier', 'Zqname'],
    ['a name in lower case, like a word of a route', 'zqnadia', 'zqnadia'],
    ['an email address', 'zqmail.x%40patients.test', 'zqmail'],
    ['a phone number', '%2B201005550142', '201005550142'],
    ['a record number', '0442-20', '0442'],
    ['a record number with a prefix', 'MR-0442-20', '0442'],
    ['an encoded slash', 'zqname%2Fprofile', 'zqname'],
    ['a name beside a handle', 'Zqname%20PT-7K2M9Q45', 'Zqname'],
    ['a name before a handle', 'x%2CPT-7K2M9Q45', '7K2M9Q'],
    ['a name beside a uuid', `Zqname%20${UUID}`, 'Zqname'],
    ['a name beside an API key', 'Zqname%20mdra_live_0a1b2c.ab-CD_ef-12', 'Zqname'],
    ['a line break after an identifier', `${UUID}%0AZqname`, 'Zqname'],
    ['a pattern for the replacement', '$%26$1%3ApatientId', '$'],
  ])('writes %s as the parameter it stands for', async (_case, value, typed) => {
    const line = await logged(`/api/v1/patients/${value}/profile`);
    expect(line).toBe('/api/v1/patients/:patientId/profile');
    expect(line).not.toContain(typed);
  });

  it('writes nothing of a path with an escape that cannot be decoded', async () => {
    expect(await logged('/api/v1/patients/PT-7K2M9Q45/files/zqname%E0%A4%A')).toBe(
      '<before routing>',
    );
    expect(await logged('/api/v1/x/mdra_live_0a1b2c.ab-CD_ef-12/revoke/%E0%A4%A')).toBe(
      '<before routing>',
    );
  });

  it.each([400, 413, 415, 500, 200])(
    'tells a request answered %i before routing from a path with no route',
    (status) => {
      expect(loggablePath({}, status)).toBe('<before routing>');
      // What the request holds while a middleware mounted for every path runs.
      expect(loggablePath({ route: { path: '/api/v1/*' }, params: { 0: 'zqname' } }, status)).toBe(
        '<before routing>',
      );
      expect(loggablePath({}, 404)).toBe('<unmatched>');
    },
  );
});

describe('maskPatientIds (ADR-061 §3 item 11)', () => {
  it.each([
    // The owner's example.
    ['PT-7K2M9Q45', 'PT-****45'],
    // A path segment, mid-path and at the end.
    ['/api/v1/patients/PT-1042/notes', '/api/v1/patients/PT-****42/notes'],
    ['/api/v1/patients/PT-1042', '/api/v1/patients/PT-****42'],
    // A query parameter (when a caller masks a whole URL itself).
    ['/api/v1/search?patientId=PT-1042&x=1', '/api/v1/search?patientId=PT-****42&x=1'],
    // Several handles in one string.
    [
      '/api/v1/patients/PT-1042/links/PT-2077',
      '/api/v1/patients/PT-****42/links/PT-****77',
    ],
    // Case variants and the percent-encoded hyphen.
    ['/api/v1/patients/pt-1042', '/api/v1/patients/PT-****42'],
    ['/api/v1/patients/Pt-1042', '/api/v1/patients/PT-****42'],
    ['/api/v1/patients/PT%2D1042', '/api/v1/patients/PT-****42'],
    ['/api/v1/patients/pt%2d1042', '/api/v1/patients/PT-****42'],
    // Non-numeric bodies the database accepts (test and imported records).
    ['/api/v1/patients/PT-Tlogmask0/vitals', '/api/v1/patients/PT-****k0/vitals'],
    ['PT-SECRET-1', 'PT-****-1'],
    // Too short to keep two characters without keeping most of it.
    ['/api/v1/patients/PT-123', '/api/v1/patients/PT-****'],
    ['/api/v1/patients/PT-1', '/api/v1/patients/PT-****'],
  ])('masks %s as %s', (input, expected) => {
    expect(maskPatientIds(input)).toBe(expected);
  });

  it.each([
    // `APT-` contains `PT-`; an appointment handle is not a patient's.
    '/api/v1/appointments/APT-1042',
    '/api/v1/appointments/apt-1042/reschedule',
    '/api/v1/appointments/APT%2D1042',
    // Other handles and ids.
    '/api/v1/users/usr_01HZXK2M9Q45',
    '/api/v1/records/MR-1042',
    '/api/v1/labs/LAB-1042',
    '/api/v1/prescriptions/RX-1042',
    '/api/v1/patients/9f1c2e1a-7b7d-4c5e-9f5e-0c1d2e3f4a5b',
    // `PT` not followed by a hyphen is not a handle.
    '/api/v1/settings/PTO',
    '/api/v1/patients',
    '',
  ])('leaves %s untouched', (input) => {
    expect(maskPatientIds(input)).toBe(input);
  });

  it('never leaves the clear handle in its output', () => {
    const masked = maskPatientIds('/api/v1/patients/PT-7K2M9Q45/notes?x=PT-7K2M9Q45');
    expect(masked).not.toContain('7K2M9Q');
  });
});

describe('maskApiKeys run time', () => {
  const N = 64_000;
  const fill = (part: string) => part.repeat(Math.ceil(N / part.length)).slice(0, N);

  // Loose on purpose, as in `dead-letter-redaction.spec.ts`: it catches a run
  // time that grows faster than the text, not a slow machine.
  it.each([
    ['the start of a key', 'mdra_live_'],
    ['a prefix without a dot', 'mdra_live_0a1b2c'],
    ['a prefix with half an encoded dot', 'mdra_live_0a1b2c%2525'],
    ['whole keys', 'mdra_live_0a1b2c%252Eab-CD_ef-12 '],
    ['percent signs', '%25'],
    ['hexadecimal digits', '0a1b2c'],
  ])('is linear on 64,000 characters of %s', (_case, part) => {
    const text = fill(part);
    const started = performance.now();
    maskApiKeys(text);
    maskApiKeys(`mdra_live_0a1b2c${text}`);
    maskApiKeys(`mdra_live_0a1b2c%252E${text}`);

    expect(performance.now() - started).toBeLessThan(1000);
  });
});
