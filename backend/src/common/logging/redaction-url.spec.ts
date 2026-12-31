import { describe, expect, it } from 'vitest';

import { loggableUrl, maskApiKeys, maskPatientIds } from './redaction';

describe('loggableUrl', () => {
  it.each([
    ['/api/v1/patients?q=Mona%20Adel', '/api/v1/patients'],
    // #55, ADR-061 §3 item 11: the handle is masked, not logged in clear.
    ['/api/v1/patients/PT-1001/profile', '/api/v1/patients/PT-****01/profile'],
    ['/api/v1/patients/PT-1001?patientId=PT-1002', '/api/v1/patients/PT-****01'],
    ['/api/v1/search?q=a?b', '/api/v1/search'],
    ['/api/v1/appointments/APT-1001', '/api/v1/appointments/APT-1001'],
    // #411: a platform API key pasted where an id belongs keeps its prefix only.
    ['/api/v1/x/mdra_live_0a1b2c.ab-CD_ef-12/revoke', '/api/v1/x/mdra_live_0a1b2c.[redacted]/revoke'],
    ['', ''],
  ])('logs %s as %s', (url, expected) => {
    expect(loggableUrl(url)).toBe(expected);
  });

  it.each([
    ['an encoded character in the handle', '/api/v1/patients/PT-%37K2M9Q45'],
    ['an encoded prefix letter', '/api/v1/patients/%50T-7K2M9Q45'],
    ['an encoded second prefix letter', '/api/v1/patients/P%54-7K2M9Q45'],
    ['an encoded delimiter before the handle', '/api/v1/patients/x%2CPT-7K2M9Q45'],
    ['an encoded hyphen', '/api/v1/patients/PT%2D7K2M9Q45'],
  ])('masks a handle hidden by %s (the router decodes it to the same chart)', (_case, url) => {
    const logged = loggableUrl(url) ?? '';
    expect(logged).toContain('PT-****45');
    expect(logged).not.toMatch(/7K2M9Q/);
  });

  it('masks a plain handle when the path carries a malformed escape it cannot decode', () => {
    expect(loggableUrl('/api/v1/patients/PT-7K2M9Q45/files/%E0%A4%A')).toBe(
      '/api/v1/patients/PT-****45/files/%E0%A4%A',
    );
  });

  // #411: `.` as it can arrive in a URL, in a path that decodes and in one that does not.
  it.each([
    ['plain', '.'],
    ['encoded', '%2E'],
    ['encoded in lower case', '%2e'],
    ['encoded twice', '%252E'],
  ])('keeps only the prefix of a platform API key with its dot %s', (_case, dot) => {
    const path = `/api/v1/x/mdra_live_0a1b2c${dot}ab-CD_ef-12/revoke`;
    const masked = '/api/v1/x/mdra_live_0a1b2c.[redacted]/revoke';

    expect(loggableUrl(path)).toBe(masked);
    expect(loggableUrl(`${path}/%E0%A4%A`)).toBe(`${masked}/%E0%A4%A`);
  });

  it('leaves an encoded appointment handle alone', () => {
    expect(loggableUrl('/api/v1/appointments/A%50T-123456')).toBe('/api/v1/appointments/APT-123456');
  });

  it('passes an absent URL through as absent', () => {
    expect(loggableUrl(undefined)).toBeUndefined();
  });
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
