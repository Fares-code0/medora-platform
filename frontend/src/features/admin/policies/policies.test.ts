import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpPoliciesService, toPolicies } from './policies';

/** Policies over HTTP: API section 18 (M23.5). */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The row's version, and the tag the server gives it (`optimistic-concurrency.ts`). */
const AT = '2026-12-01T08:00:00.000Z';
const TAG = 'W/"1796112000000"';

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    title: 'Hand hygiene',
    category: 'Infection control',
    summary: 'Wash hands.',
    version: '3',
    updatedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('httpPoliciesService', () => {
  it('lists and maps the bare array', async () => {
    stubApi({ 'GET /administration/policies': () => envelope([view(), view({ id: 'p2' })]) });
    const rows = await httpPoliciesService.list();
    expect(rows.map((row) => row.id)).toEqual(['p1', 'p2']);
    expect(rows[0]).toEqual(view());
  });

  it('creates with POST and sends exactly the draft, no version', async () => {
    const api = stubApi({ 'POST /administration/policies': () => envelope(view({ id: 'new' })) });
    const draft = { title: 'T', category: 'C', summary: 'S' };
    const row = await httpPoliciesService.create(draft);
    expect(api.requests[0]?.body).toEqual(draft);
    expect(row.id).toBe('new');
  });

  it('patches only the named fields, with the id encoded in the path', async () => {
    const api = stubApi({
      'PATCH /administration/policies/p%2F1': () => envelope(view({ title: 'New' })),
    });
    const row = await httpPoliciesService.update('p/1', { title: 'New' }, AT);
    expect(api.unmatched).toEqual([]);
    expect(api.requests[0]?.headers['If-Match']).toBe(TAG);
    expect(api.requests[0]?.body).toEqual({ title: 'New' });
    expect(row.title).toBe('New');
  });

  it('deletes by id and accepts the 204', async () => {
    const api = stubApi({
      'DELETE /administration/policies/p1': () => new Response(null, { status: 204 }),
    });
    await expect(httpPoliciesService.remove('p1')).resolves.toBeUndefined();
    expect(api.unmatched).toEqual([]);
  });

  it('refuses malformed bodies', async () => {
    stubApi({ 'GET /administration/policies': () => [view()] });
    await expect(httpPoliciesService.list()).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
    vi.unstubAllGlobals();

    stubApi({ 'GET /administration/policies': () => envelope({ items: [] }) });
    await expect(httpPoliciesService.list()).rejects.toMatchObject({
      code: 'malformed_response',
    });

    expect(() => toPolicies(envelope([view({ version: 3 })]))).toThrow();
    expect(() => toPolicies(envelope([view({ updatedAt: undefined })]))).toThrow();
    expect(() => toPolicies(envelope([view({ title: null })]))).toThrow();
  });

  it('surfaces the server refusals as normalized errors', async () => {
    stubApi({
      'GET /administration/policies': () => json({ code: 'forbidden' }, 403),
      'POST /administration/policies': () =>
        json({ code: 'validation_failed', fieldErrors: { title: ['Too long'] } }, 422),
      'PATCH /administration/policies/p1': () => json({ code: 'not_found' }, 404),
    });
    await expect(httpPoliciesService.list()).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      httpPoliciesService.create({ title: 'T', category: 'C', summary: 'S' }),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(httpPoliciesService.update('p1', { title: 'N' }, AT)).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});
