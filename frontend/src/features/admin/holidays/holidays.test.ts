import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpHolidaysService, isCalendarDay, toHolidays } from './holidays';

/** Holidays over HTTP: API section 18 (M23.3). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'h1',
    name: 'Founders Day',
    date: '2026-12-25',
    kind: 'public',
    recurring: true,
    ...overrides,
  };
}

describe('httpHolidaysService', () => {
  it('lists and maps the bare array', async () => {
    stubApi({ 'GET /administration/holidays': () => envelope([view(), view({ id: 'h2' })]) });
    const rows = await httpHolidaysService.list();
    expect(rows.map((row) => row.id)).toEqual(['h1', 'h2']);
    expect(rows[0]).toEqual(view());
  });

  it('creates with POST and sends exactly the draft', async () => {
    const api = stubApi({ 'POST /administration/holidays': () => envelope(view({ id: 'new' })) });
    const draft = { name: 'X', date: '2026-01-02', kind: 'clinic' as const, recurring: false };
    const row = await httpHolidaysService.create(draft);
    expect(api.requests[0]?.method).toBe('POST');
    expect(api.requests[0]?.body).toEqual(draft);
    expect(row.id).toBe('new');
  });

  it('deletes by encoded id and accepts the 204', async () => {
    const api = stubApi({
      'DELETE /administration/holidays/h%2F1': () => new Response(null, { status: 204 }),
    });
    await expect(httpHolidaysService.remove('h/1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies', async () => {
    stubApi({ 'GET /administration/holidays': () => [view()] });
    await expect(httpHolidaysService.list()).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
    vi.unstubAllGlobals();

    stubApi({ 'GET /administration/holidays': () => envelope({ items: [] }) });
    await expect(httpHolidaysService.list()).rejects.toMatchObject({
      code: 'malformed_response',
    });

    expect(() => toHolidays(envelope([view({ kind: 'bank' })]))).toThrow();
    expect(() => toHolidays(envelope([view({ recurring: 'yes' })]))).toThrow();
    expect(() => toHolidays(envelope([view({ date: '25/12/2026' })]))).toThrow();
    expect(() => toHolidays(envelope([view({ name: undefined })]))).toThrow();
  });

  it('surfaces the server refusals as normalized errors', async () => {
    stubApi({
      'GET /administration/holidays': () => json({ code: 'forbidden' }, 403),
      'POST /administration/holidays': () => json({ code: 'conflict', detail: 'Exists' }, 409),
      'DELETE /administration/holidays/h1': () => json({ code: 'not_found' }, 404),
    });
    await expect(httpHolidaysService.list()).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      httpHolidaysService.create({
        name: 'X',
        date: '2026-01-02',
        kind: 'clinic',
        recurring: false,
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    await expect(httpHolidaysService.remove('h1')).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('isCalendarDay', () => {
  it('accepts real days only', () => {
    expect(isCalendarDay('2026-12-25')).toBe(true);
    expect(isCalendarDay('2026-02-30')).toBe(false);
    expect(isCalendarDay('25/12/2026')).toBe(false);
    expect(isCalendarDay('')).toBe(false);
  });
});
