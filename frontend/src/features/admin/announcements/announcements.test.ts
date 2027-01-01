import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import {
  endOfLocalDay,
  httpAnnouncementsService,
  isExpired,
  localDay,
  toAnnouncements,
} from './announcements';

/** Announcements over HTTP — API §18 (M23.5). */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The row's version, and the tag the server gives it (`optimistic-concurrency.ts`). */
const AT = '2026-12-01T08:00:00.000Z';
const TAG = 'W/"1796112000000"';

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    title: 'Fire drill',
    body: 'Friday at 10:00.',
    priority: 'high',
    pinned: true,
    archived: false,
    createdAt: '2026-12-01T08:00:00.000Z',
    expiresAt: '2026-12-31T21:59:59.000Z',
    updatedAt: AT,
    ...overrides,
  };
}

describe('httpAnnouncementsService', () => {
  it('lists with includeExpired=true and maps the bare array', async () => {
    const api = stubApi({
      'GET /administration/announcements': () =>
        envelope([view(), view({ id: 'a2', expiresAt: null })]),
    });

    const rows = await httpAnnouncementsService.list();

    expect(api.requests[0]?.query.get('includeExpired')).toBe('true');
    expect(rows.map((row) => row.id)).toEqual(['a1', 'a2']);
    expect(rows[0]).toEqual({
      id: 'a1',
      title: 'Fire drill',
      body: 'Friday at 10:00.',
      priority: 'high',
      pinned: true,
      archived: false,
      createdAt: '2026-12-01T08:00:00.000Z',
      expiresAt: '2026-12-31T21:59:59.000Z',
      updatedAt: AT,
    });
    expect(rows[1]?.expiresAt).toBeNull();
  });

  it('creates with POST and sends exactly the draft', async () => {
    const api = stubApi({
      'POST /administration/announcements': () => envelope(view({ id: 'new' })),
    });
    const draft = {
      title: 'T',
      body: 'B',
      priority: 'low' as const,
      pinned: false,
      expiresAt: null,
    };

    const row = await httpAnnouncementsService.create(draft);

    expect(api.requests[0]?.method).toBe('POST');
    expect(api.requests[0]?.body).toEqual(draft);
    expect(row.id).toBe('new');
  });

  it('patches only the named fields, with the id encoded in the path', async () => {
    const api = stubApi({
      'PATCH /administration/announcements/a%2F1': () => envelope(view({ archived: true })),
    });

    const row = await httpAnnouncementsService.update('a/1', { archived: true, pinned: false }, AT);

    expect(api.unmatched).toEqual([]);
    expect(api.requests[0]?.headers['If-Match']).toBe(TAG);
    expect(api.requests[0]?.body).toEqual({ archived: true, pinned: false });
    expect(row.archived).toBe(true);
  });

  it('refuses a body that is not the envelope, a non-array list or a mistyped field', async () => {
    stubApi({ 'GET /administration/announcements': () => [view()] });
    await expect(httpAnnouncementsService.list()).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
    vi.unstubAllGlobals();

    stubApi({ 'GET /administration/announcements': () => envelope({ items: [] }) });
    await expect(httpAnnouncementsService.list()).rejects.toMatchObject({
      code: 'malformed_response',
    });

    expect(() => toAnnouncements(envelope([view({ priority: 'urgent' })]))).toThrow();
    expect(() => toAnnouncements(envelope([view({ pinned: 'yes' })]))).toThrow();
    expect(() => toAnnouncements(envelope([view({ createdAt: undefined })]))).toThrow();
  });

  it('surfaces the server refusals as normalized errors', async () => {
    stubApi({
      'GET /administration/announcements': () => json({ code: 'forbidden' }, 403),
      'POST /administration/announcements': () =>
        json({ code: 'validation_failed', fieldErrors: { expiresAt: ['In the past'] } }, 422),
      'PATCH /administration/announcements/a1': ({ headers }) =>
        // A server that sends no version gets no precondition.
        'If-Match' in headers ? json({}, 400) : json({ code: 'not_found' }, 404),
    });

    await expect(httpAnnouncementsService.list()).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      httpAnnouncementsService.create({
        title: 'T',
        body: 'B',
        priority: 'normal',
        pinned: false,
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(httpAnnouncementsService.update('a1', { pinned: true }, null)).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});

describe('date helpers', () => {
  it('reads expiry against now', () => {
    const base = toAnnouncements(envelope([view()]))[0]!;
    expect(isExpired(base, Date.parse('2026-12-02T00:00:00Z'))).toBe(false);
    expect(isExpired(base, Date.parse('2027-01-01T00:00:00Z'))).toBe(true);
    expect(isExpired({ ...base, expiresAt: null }, Date.parse('2099-01-01T00:00:00Z'))).toBe(false);
  });

  it('round-trips a local calendar day through end-of-day', () => {
    const iso = endOfLocalDay('2026-12-31');
    expect(iso).not.toBeNull();
    expect(localDay(iso!)).toBe('2026-12-31');
    expect(endOfLocalDay('31/12/2026')).toBeNull();
  });
});
