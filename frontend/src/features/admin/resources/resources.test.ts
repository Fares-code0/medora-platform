import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { httpResourcesService, isCount, toResources } from './resources';

/** Resources over HTTP: API section 18 (M23.2). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'x1',
    name: 'Gauze',
    category: 'Consumables',
    location: 'Store A',
    quantity: 3,
    reorderLevel: 5,
    status: 'low',
    ...overrides,
  };
}

describe('httpResourcesService', () => {
  it('sends ?hospitalId= only when a hospital is asked for (#260)', async () => {
    const api = stubApi({ 'GET /administration/resources': () => envelope([]) });
    await httpResourcesService.list();
    await httpResourcesService.list({ hospitalId: 'h-1' });
    expect(api.requests.map((request) => request.query.get('hospitalId'))).toEqual([null, 'h-1']);
  });

  it('lists the bare array', async () => {
    stubApi({ 'GET /administration/resources': () => envelope([view()]) });
    expect((await httpResourcesService.list())[0]).toEqual(view());
  });

  it('creates and patches without ever sending a status', async () => {
    const api = stubApi({
      'POST /administration/resources': () => envelope(view({ id: 'new' })),
      'PATCH /administration/resources/x%2F1': () => envelope(view({ quantity: 4 })),
      'DELETE /administration/resources/x%2F1': () => new Response(null, { status: 204 }),
    });
    const draft = { name: 'G', category: 'C', location: 'L', quantity: 1, reorderLevel: 0 };
    await httpResourcesService.create(draft);
    expect(api.requests[0]?.body).toEqual(draft);
    await httpResourcesService.update('x/1', { quantity: 4 });
    expect(api.requests[1]?.body).toEqual({ quantity: 4 });
    await expect(httpResourcesService.remove('x/1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies and unknown stock status', () => {
    expect(() => toResources({ data: {} })).toThrow();
    expect(() => toResources(envelope([view({ status: 'plenty' })]))).toThrow();
  });

  it('accepts only whole numbers within the integer column', () => {
    expect(isCount(0)).toBe(true);
    expect(isCount(2_147_483_647)).toBe(true);
    expect(isCount(2_147_483_648)).toBe(false);
    expect(isCount(-1)).toBe(false);
    expect(isCount(1.5)).toBe(false);
  });
});
