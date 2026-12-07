import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { httpShiftsService, toShifts } from './shifts';

/** Shifts over HTTP: API section 18 (M23.3). The API has no PATCH. */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sh1',
    staffId: 's1',
    kind: 'on-call',
    days: [true, false, false, false, false, false, true],
    ...overrides,
  };
}

describe('httpShiftsService', () => {
  it('lists, creates and removes; the port has no update', async () => {
    const api = stubApi({
      'GET /administration/shifts': () => envelope([view()]),
      'POST /administration/shifts': () => envelope(view({ id: 'new' })),
      'DELETE /administration/shifts/sh%2F1': () => new Response(null, { status: 204 }),
    });
    expect((await httpShiftsService.list())[0]).toEqual(view());
    const draft = { staffId: 's1', kind: 'morning' as const, days: view().days };
    await httpShiftsService.create(draft);
    expect(api.requests[1]?.body).toEqual(draft);
    await expect(httpShiftsService.remove('sh/1')).resolves.toBeUndefined();
    expect('update' in httpShiftsService).toBe(false);
  });

  it('refuses a days array that is not seven booleans', () => {
    expect(() => toShifts(envelope([view({ days: [true] })]))).toThrow();
    expect(() => toShifts(envelope([view({ days: [1, 0, 0, 0, 0, 0, 0] })]))).toThrow();
    expect(() => toShifts(envelope([view({ kind: 'night' })]))).toThrow();
  });
});
