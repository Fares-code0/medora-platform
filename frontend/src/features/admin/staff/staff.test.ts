import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { httpStaffService, toStaffPage } from './staff';

/** Staff over HTTP: API section 18 (M23.2). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    name: 'Amira Khalil',
    role: 'nurse',
    title: 'Charge nurse',
    departmentId: 'd1',
    department: 'Cardiology',
    status: 'on-duty',
    phone: '+1 555 0101',
    email: 'amira@example.org',
    workingHours: '08:00 – 16:00',
    permissions: ['patients.read'],
    ...overrides,
  };
}

function pageBody(items: unknown[], page: number, totalPages: number) {
  return envelope({ items, page, pageSize: 100, totalItems: items.length, totalPages });
}

describe('httpStaffService', () => {
  it('lists one page with page and pageSize and maps the rows', async () => {
    const api = stubApi({ 'GET /administration/staff': () => pageBody([view()], 2, 3) });
    const result = await httpStaffService.list(2, 20);
    expect(api.requests[0]?.query.get('page')).toBe('2');
    expect(api.requests[0]?.query.get('pageSize')).toBe('20');
    expect(result.totalPages).toBe(3);
    expect(result.items[0]).toEqual(view());
  });

  it('reads every page for the pickers', async () => {
    const api = stubApi({
      'GET /administration/staff': (request) =>
        request.query.get('page') === '1'
          ? pageBody([view()], 1, 2)
          : pageBody([view({ id: 's2' })], 2, 2),
    });
    const rows = await httpStaffService.listAll();
    expect(rows.map((row) => row.id)).toEqual(['s1', 's2']);
    expect(api.requests.map((request) => request.query.get('pageSize'))).toEqual(['100', '100']);
  });

  it('creates with POST, patches by encoded id and removes with 204', async () => {
    const api = stubApi({
      'POST /administration/staff': () => envelope(view({ id: 'new' })),
      'PATCH /administration/staff/s%2F1': () => envelope(view({ status: 'on-leave' })),
      'DELETE /administration/staff/s%2F1': () => new Response(null, { status: 204 }),
    });
    const draft = {
      name: 'N',
      role: 'nurse' as const,
      title: 'T',
      departmentId: 'd1',
      status: 'off-duty' as const,
      phone: '1',
      email: 'n@example.org',
      workingHours: '9-5',
    };
    expect((await httpStaffService.create(draft)).id).toBe('new');
    expect(api.requests[0]?.body).toEqual(draft);
    expect((await httpStaffService.update('s/1', { status: 'on-leave' })).status).toBe('on-leave');
    expect(api.requests[1]?.body).toEqual({ status: 'on-leave' });
    await expect(httpStaffService.remove('s/1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies and unknown vocabulary', () => {
    expect(() => toStaffPage({ data: [view()] })).toThrow();
    expect(() => toStaffPage(pageBody([view({ role: 'janitor' })], 1, 1))).toThrow();
    expect(() => toStaffPage(pageBody([view({ permissions: 'x' })], 1, 1))).toThrow();
  });
});
