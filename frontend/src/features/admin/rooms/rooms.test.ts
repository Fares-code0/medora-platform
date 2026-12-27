import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { httpRoomsService, toRooms } from './rooms';

/** Rooms over HTTP: API section 18 (M23.2). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    name: 'Room 101',
    kind: 'lab',
    status: 'cleaning',
    capacity: 3,
    note: null,
    departmentId: 'cat1',
    hospitalDepartmentId: 'd1',
    ...overrides,
  };
}

describe('httpRoomsService', () => {
  it('sends ?hospitalId= only when a hospital is asked for (#260)', async () => {
    const api = stubApi({ 'GET /administration/rooms': () => envelope([]) });
    await httpRoomsService.list();
    await httpRoomsService.list({ hospitalId: 'h-1' });
    expect(api.requests.map((request) => request.query.get('hospitalId'))).toEqual([null, 'h-1']);
  });

  it('lists and reads a null note as empty', async () => {
    stubApi({ 'GET /administration/rooms': () => envelope([view()]) });
    expect((await httpRoomsService.list())[0]).toEqual({ ...view(), note: '' });
  });

  it('creates, patches and removes through the encoded id', async () => {
    const api = stubApi({
      'POST /administration/rooms': () => envelope(view({ id: 'new' })),
      'PATCH /administration/rooms/r%2F1': () => envelope(view({ status: 'occupied' })),
      'DELETE /administration/rooms/r%2F1': () => new Response(null, { status: 204 }),
    });
    const draft = {
      name: 'R',
      kind: 'lab' as const,
      status: 'available' as const,
      capacity: 2,
      note: '',
      hospitalDepartmentId: 'd1',
    };
    await httpRoomsService.create(draft);
    expect(api.requests[0]?.body).toEqual(draft);
    await httpRoomsService.update('r/1', { status: 'occupied' });
    expect(api.requests[1]?.body).toEqual({ status: 'occupied' });
    await expect(httpRoomsService.remove('r/1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies', () => {
    expect(() => toRooms({ data: {} })).toThrow();
    expect(() => toRooms(envelope([view({ kind: 'garage' })]))).toThrow();
    expect(() => toRooms(envelope([view({ capacity: 'x' })]))).toThrow();
  });
});
