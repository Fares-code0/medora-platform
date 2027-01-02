import { describe, expect, it } from 'vitest';

import { isNotConnected } from '@/api/http';
import { writeOutcomeUnknown } from '@/api/write-refusal';

import {
  EMPTY_HOSPITAL_FORM,
  demoHospitalsService,
  hospitalCreateBody,
  hospitalListParams,
  hospitalToForm,
  hospitalUpdateBody,
  reasonError,
  toHospital,
  toHospitalAdmin,
  validateHospitalForm,
} from './hospitals';

const ROW = {
  id: 'h-1',
  publicId: 'hsp_1',
  name: 'Nile General',
  legalName: null,
  status: 'ACTIVE',
  timezone: 'Africa/Cairo',
  phone: null,
  email: null,
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
};

describe('toHospital (#121)', () => {
  it('reads the API row', () => {
    expect(toHospital(ROW)).toEqual(ROW);
  });

  it('keeps an unknown status as null rather than failing', () => {
    expect(toHospital({ ...ROW, status: 'ARCHIVED' }).status).toBeNull();
  });

  it('rejects a row missing a required field', () => {
    expect(() => toHospital({ ...ROW, name: undefined })).toThrow();
    expect(() => toHospital({ ...ROW, status: 3 })).toThrow();
  });
});

describe('hospitalListParams (#121)', () => {
  it('sends page and the default page size, and leaves out blank search and "all"', () => {
    expect(hospitalListParams({ page: 2, q: '   ' })).toEqual({ page: 2, pageSize: 20 });
  });

  it('trims the search, caps it at the API limit, and passes the status', () => {
    expect(hospitalListParams({ page: 1, q: '  nile ', status: 'SUSPENDED' })).toEqual({
      page: 1,
      pageSize: 20,
      q: 'nile',
      status: 'SUSPENDED',
    });
    const long = hospitalListParams({ page: 1, q: 'x'.repeat(200) });
    expect(String(long['q'])).toHaveLength(120);
  });
});

describe('demo build (#121)', () => {
  it('says "not connected" instead of inventing hospitals, and offers no writes', async () => {
    expect(demoHospitalsService.writable).toBe(false);
    await expect(demoHospitalsService.list({ page: 1 })).rejects.toSatisfy(isNotConnected);
    await expect(demoHospitalsService.get('h-1')).rejects.toSatisfy(isNotConnected);
    await expect(demoHospitalsService.create({ name: 'X Hospital' }, 'key')).rejects.toSatisfy(
      isNotConnected,
    );
    await expect(demoHospitalsService.assignAdmin('h-1', 'usr_1', 'a reason long enough')).rejects.toSatisfy(
      isNotConnected,
    );
  });
});

describe('hospital request bodies (#121)', () => {
  const FULL = { ...ROW, legalName: 'Nile LLC', phone: '+20 1', email: 'desk@nile.test' };

  it('leaves blank optional fields out of a create, trimmed, email lower-cased', () => {
    expect(
      hospitalCreateBody({ ...EMPTY_HOSPITAL_FORM, name: '  Sinai  ', email: ' A@B.test ' }),
    ).toEqual({ name: 'Sinai', email: 'a@b.test' });
  });

  it('sends nothing when nothing changed: the API refuses {}', () => {
    expect(hospitalUpdateBody(toHospital(FULL), hospitalToForm(toHospital(FULL)))).toEqual({});
  });

  it('sends only changed fields, and null to clear an optional one (never "")', () => {
    const form = { ...hospitalToForm(toHospital(FULL)), name: 'Nile Central', phone: '  ' };
    expect(hospitalUpdateBody(toHospital(FULL), form)).toEqual({ name: 'Nile Central', phone: null });
  });

  it('does not send a cleared field that was already empty', () => {
    const hospital = toHospital(ROW);
    expect(hospitalUpdateBody(hospital, { ...hospitalToForm(hospital), legalName: ' ' })).toEqual({});
  });

  it('never clears the time zone on an edit: the API cannot', () => {
    const hospital = toHospital(ROW);
    expect(hospitalUpdateBody(hospital, { ...hospitalToForm(hospital), timezone: '' })).toEqual({});
    expect(
      validateHospitalForm({ ...hospitalToForm(hospital), timezone: '' }, { timezoneRequired: true }),
    ).toEqual({ timezone: 'admin.hospitals.form.error.timezoneRequired' });
  });
});

describe('validateHospitalForm (#121)', () => {
  it("applies the API's rules before sending", () => {
    expect(
      validateHospitalForm(
        { name: 'N', legalName: '', timezone: 'Mars/Base', phone: '1'.repeat(31), email: 'no-at' },
        { timezoneRequired: false },
      ),
    ).toEqual({
      name: 'admin.hospitals.form.error.nameShort',
      timezone: 'admin.hospitals.form.error.timezone',
      phone: 'admin.hospitals.form.error.tooLong',
      email: 'admin.hospitals.form.error.email',
    });
    expect(
      validateHospitalForm({ ...EMPTY_HOSPITAL_FORM, name: 'Nile' }, { timezoneRequired: false }),
    ).toEqual({});
  });
});

describe('reasonError (#121)', () => {
  it('requires 12–500 characters after trimming, as the API does', () => {
    expect(reasonError('   ')).toBe('admin.hospitals.reason.required');
    expect(reasonError('  eleven ch  ')).toBe('admin.hospitals.reason.tooShort');
    expect(reasonError('exactly twelve')).toBeUndefined();
    expect(reasonError('x'.repeat(501))).toBe('admin.hospitals.reason.tooLong');
  });
});

describe('toHospitalAdmin (#121)', () => {
  it('reads a roster row, keeping the usr_ handle the revoke route takes', () => {
    expect(
      toHospitalAdmin({
        userId: 'usr_sara',
        displayName: 'Sara Haddad',
        role: 'admin',
        startedAt: '2026-11-02T08:00:00.000Z',
        revokedAt: null,
        active: true,
      }),
    ).toEqual({
      userId: 'usr_sara',
      displayName: 'Sara Haddad',
      startedAt: '2026-11-02T08:00:00.000Z',
      revokedAt: null,
      active: true,
    });
  });
});

describe('writeOutcomeUnknown (#121 post-merge)', () => {
  const api = (fields: Record<string, unknown>) =>
    Object.assign(new Error('API error'), fields);

  it('is unknown when the write may have been applied', () => {
    expect(writeOutcomeUnknown(api({ kind: 'network' }))).toBe(true);
    expect(
      writeOutcomeUnknown(api({ kind: 'server', code: 'malformed_response', ref: 'hospital' })),
    ).toBe(true);
    expect(writeOutcomeUnknown(api({ kind: 'server', ref: 'HTTP-502' }))).toBe(true);
    expect(writeOutcomeUnknown(api({ kind: 'server', ref: 'HTTP-504' }))).toBe(true);
    // A bare status is a proxy's or the platform's answer, never the API's own.
    expect(writeOutcomeUnknown(api({ kind: 'server', ref: 'HTTP-500' }))).toBe(true);
    expect(writeOutcomeUnknown(api({ kind: 'server', ref: 'HTTP-503' }))).toBe(true);
    // A body read that broke mid-way escapes as a plain error.
    expect(writeOutcomeUnknown(new TypeError('network error'))).toBe(true);
  });

  it('is known for a refusal or a failure the API itself answered', () => {
    // The API's own 5xx carries its correlation ref.
    expect(writeOutcomeUnknown(api({ kind: 'server', ref: 'ERR-7F3A' }))).toBe(false);
    expect(
      writeOutcomeUnknown(api({ kind: 'server', code: 'not_connected', ref: 'hospitals' })),
    ).toBe(false);
    for (const kind of ['validation', 'auth', 'forbidden', 'not_found', 'conflict', 'rate_limited']) {
      expect(writeOutcomeUnknown(api({ kind, detail: 'x', fieldErrors: {}, retryAfterSeconds: 0 }))).toBe(
        false,
      );
    }
  });
});
