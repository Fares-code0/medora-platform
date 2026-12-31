import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpTemplatesService, toTemplates } from './templates';

/** Document templates over HTTP — API §18 (M23.5). */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The row's version, and the tag the server gives it (`optimistic-concurrency.ts`). */
const AT = '2026-12-01T08:00:00.000Z';
const TAG = 'W/"1796112000000"';

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    name: 'Standard prescription',
    kind: 'prescription',
    description: 'Default layout',
    usageCount: 12,
    archived: false,
    updatedAt: AT,
    ...overrides,
  };
}

describe('httpTemplatesService', () => {
  it('lists the bare array and maps each row', async () => {
    stubApi({
      'GET /administration/document-templates': () =>
        envelope([view(), view({ id: 't2', kind: 'lab-request', description: null })]),
    });

    const rows = await httpTemplatesService.list();

    expect(rows[0]).toEqual(view());
    expect(rows[1]?.description).toBeNull();
    expect(rows[1]?.kind).toBe('lab-request');
  });

  it('creates with POST and sends exactly the draft', async () => {
    const api = stubApi({
      'POST /administration/document-templates': () => envelope(view({ id: 'new' })),
    });
    const draft = { name: 'N', kind: 'referral' as const };

    const row = await httpTemplatesService.create(draft);

    expect(api.requests[0]?.method).toBe('POST');
    expect(api.requests[0]?.body).toEqual(draft);
    expect(row.id).toBe('new');
  });

  it('patches only the named fields, with the id encoded in the path', async () => {
    const api = stubApi({
      'PATCH /administration/document-templates/t%2F1': () => envelope(view({ archived: true })),
    });

    const row = await httpTemplatesService.update('t/1', { archived: true }, AT);

    expect(api.unmatched).toEqual([]);
    expect(api.requests[0]?.headers['If-Match']).toBe(TAG);
    expect(api.requests[0]?.body).toEqual({ archived: true });
    expect(row.archived).toBe(true);
  });

  it('deletes with DELETE and accepts the empty 204', async () => {
    const api = stubApi({
      'DELETE /administration/document-templates/t1': () => new Response(null, { status: 204 }),
    });

    await expect(httpTemplatesService.remove('t1')).resolves.toBeUndefined();
    expect(api.requests[0]?.method).toBe('DELETE');
  });

  it('refuses a body that is not the envelope, a non-array list or a mistyped field', async () => {
    stubApi({ 'GET /administration/document-templates': () => [view()] });
    await expect(httpTemplatesService.list()).rejects.toMatchObject({
      code: 'malformed_response',
    });
    vi.unstubAllGlobals();

    stubApi({ 'GET /administration/document-templates': () => envelope({ items: [] }) });
    await expect(httpTemplatesService.list()).rejects.toMatchObject({
      code: 'malformed_response',
    });

    expect(() => toTemplates(envelope([view({ kind: 'letter' })]))).toThrow();
    expect(() => toTemplates(envelope([view({ usageCount: '3' })]))).toThrow();
    expect(() => toTemplates(envelope([view({ archived: 'no' })]))).toThrow();
    expect(() => toTemplates(envelope([view({ name: undefined })]))).toThrow();
  });

  it('surfaces the server refusals as normalized errors', async () => {
    stubApi({
      'GET /administration/document-templates': () => json({ code: 'forbidden' }, 403),
      'POST /administration/document-templates': () =>
        json({ code: 'validation_failed', fieldErrors: { name: ['Too long'] } }, 422),
      'DELETE /administration/document-templates/t1': () => json({ code: 'not_found' }, 404),
    });

    await expect(httpTemplatesService.list()).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      httpTemplatesService.create({ name: 'N', kind: 'discharge' }),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(httpTemplatesService.remove('t1')).rejects.toMatchObject({ kind: 'not_found' });
  });
});
