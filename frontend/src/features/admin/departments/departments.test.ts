import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { httpDepartmentsService, toDepartments } from './departments';

/** Departments over HTTP: API section 18 (M23.2). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    name: 'Cardiology',
    description: null,
    status: 'active',
    headStaffId: null,
    staffCount: 2,
    ...overrides,
  };
}

describe('httpDepartmentsService', () => {
  it('lists the bare array and reads a null description as empty', async () => {
    stubApi({ 'GET /administration/departments': () => envelope([view()]) });
    const rows = await httpDepartmentsService.list();
    expect(rows[0]).toEqual({ ...view(), description: '' });
  });

  it('creates, patches and removes through the encoded id', async () => {
    const api = stubApi({
      'POST /administration/departments': () => envelope(view({ id: 'new' })),
      'PATCH /administration/departments/d%2F1': () => envelope(view()),
      'DELETE /administration/departments/d%2F1': () => new Response(null, { status: 204 }),
    });
    const draft = { name: 'X', description: '', status: 'active' as const, headStaffId: null };
    await httpDepartmentsService.create(draft);
    expect(api.requests[0]?.body).toEqual(draft);
    await httpDepartmentsService.update('d/1', { headStaffId: null });
    expect(api.requests[1]?.body).toEqual({ headStaffId: null });
    await expect(httpDepartmentsService.remove('d/1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies', () => {
    expect(() => toDepartments({ data: { items: [] } })).toThrow();
    expect(() => toDepartments(envelope([view({ status: 'paused' })]))).toThrow();
    expect(() => toDepartments(envelope([view({ staffCount: '2' })]))).toThrow();
  });
});
