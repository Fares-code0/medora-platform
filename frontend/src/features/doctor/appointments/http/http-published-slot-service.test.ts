import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpPublishedSlotService } from './http-published-slot-service';

/** Published slots over HTTP — `PublishedSlotController` (DR-10). */

afterEach(() => {
  vi.unstubAllGlobals();
});

const VIEW = {
  id: 'ps-1',
  startsAt: '2099-10-06T09:00:00.000Z',
  durationMin: 30,
  status: 'published',
  appointmentId: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  withdrawnAt: null,
};

const PAGE = { items: [VIEW], page: 2, pageSize: 20, totalItems: 21, totalPages: 2 };

describe('httpPublishedSlotService', () => {
  it('lists a window with from, to, page and pageSize', async () => {
    const { requests } = stubApi({ 'GET /me/published-slots': () => envelope(PAGE) });

    const page = await httpPublishedSlotService.list({
      from: '2099-10-01T00:00:00.000Z',
      to: '2099-11-01T00:00:00.000Z',
      page: 2,
      pageSize: 20,
    });

    const query = requests[0]?.query;
    expect(query?.get('from')).toBe('2099-10-01T00:00:00.000Z');
    expect(query?.get('to')).toBe('2099-11-01T00:00:00.000Z');
    expect(query?.get('page')).toBe('2');
    expect(query?.get('pageSize')).toBe('20');
    expect(page).toEqual(PAGE);
  });

  it('omits an open end of the window', async () => {
    const { requests } = stubApi({ 'GET /me/published-slots': () => envelope(PAGE) });
    await httpPublishedSlotService.list({ page: 1, pageSize: 20 });
    expect(requests[0]?.query.has('from')).toBe(false);
    expect(requests[0]?.query.has('to')).toBe(false);
  });

  it('reads a booked slot with its appointment reference', async () => {
    stubApi({
      'GET /me/published-slots': () =>
        envelope({ ...PAGE, items: [{ ...VIEW, status: 'booked', appointmentId: 'APT-1' }] }),
    });
    const page = await httpPublishedSlotService.list({ page: 1, pageSize: 20 });
    expect(page.items[0]).toMatchObject({ status: 'booked', appointmentId: 'APT-1' });
  });

  it('refuses a body that is not a page, or a status the contract does not name', async () => {
    stubApi({ 'GET /me/published-slots': () => envelope([VIEW]) });
    await expect(httpPublishedSlotService.list({ page: 1, pageSize: 20 })).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
    stubApi({
      'GET /me/published-slots': () => envelope({ ...PAGE, items: [{ ...VIEW, status: 'held' }] }),
    });
    await expect(httpPublishedSlotService.list({ page: 1, pageSize: 20 })).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('publishes one slot as an object, with only startsAt and durationMin, and the key', async () => {
    const { requests } = stubApi({
      'POST /me/published-slots': () => json(envelope([VIEW]), 201),
    });

    const created = await httpPublishedSlotService.publish(
      [{ startsAt: VIEW.startsAt, durationMin: 30, extra: 'x' } as never],
      { idempotencyKey: 'key-1' },
    );

    expect(requests[0]?.body).toEqual({ startsAt: VIEW.startsAt, durationMin: 30 });
    expect(requests[0]?.headers['Idempotency-Key']).toBe('key-1');
    expect(created).toEqual([VIEW]);
  });

  it('publishes a series as an array', async () => {
    const second = { ...VIEW, id: 'ps-2', startsAt: '2099-10-06T09:30:00.000Z' };
    const { requests } = stubApi({
      'POST /me/published-slots': () => json(envelope([VIEW, second]), 201),
    });

    const created = await httpPublishedSlotService.publish([
      { startsAt: VIEW.startsAt, durationMin: 30 },
      { startsAt: second.startsAt, durationMin: 30 },
    ]);

    expect(requests[0]?.body).toEqual([
      { startsAt: VIEW.startsAt, durationMin: 30 },
      { startsAt: second.startsAt, durationMin: 30 },
    ]);
    expect(requests[0]?.headers['Idempotency-Key']).toBeUndefined();
    expect(created).toHaveLength(2);
  });

  it('reports 409 slot_conflict with its detail, and 422 with its field errors', async () => {
    stubApi({
      'POST /me/published-slots': () =>
        json(
          {
            message: 'Conflict',
            code: 'slot_conflict',
            detail: 'Slot 2: The doctor is unavailable at that time',
          },
          409,
        ),
    });
    await expect(
      httpPublishedSlotService.publish([{ startsAt: VIEW.startsAt, durationMin: 30 }]),
    ).rejects.toMatchObject({
      kind: 'conflict',
      code: 'slot_conflict',
      detail: 'Slot 2: The doctor is unavailable at that time',
    });

    stubApi({
      'POST /me/published-slots': () =>
        json(
          {
            message: 'A slot must start in the future',
            code: 'validation_failed',
            fieldErrors: { startsAt: ['A slot must start in the future'] },
          },
          422,
        ),
    });
    await expect(
      httpPublishedSlotService.publish([{ startsAt: VIEW.startsAt, durationMin: 30 }]),
    ).rejects.toMatchObject({
      kind: 'validation',
      fieldErrors: { startsAt: ['A slot must start in the future'] },
    });
  });

  it('withdraws by id with DELETE', async () => {
    const { requests } = stubApi({
      'DELETE /me/published-slots/ps-1': () =>
        envelope({ ...VIEW, status: 'withdrawn', withdrawnAt: '2099-10-02T08:00:00.000Z' }),
    });

    const withdrawn = await httpPublishedSlotService.withdraw('ps-1');

    expect(requests[0]?.method).toBe('DELETE');
    expect(withdrawn.status).toBe('withdrawn');
  });

  it('reports 409 slot_booked on withdrawing a booked slot', async () => {
    stubApi({
      'DELETE /me/published-slots/ps-1': () =>
        json(
          {
            message: 'Conflict',
            code: 'slot_booked',
            detail: 'The slot is booked; cancel or reschedule the appointment instead',
          },
          409,
        ),
    });
    await expect(httpPublishedSlotService.withdraw('ps-1')).rejects.toMatchObject({
      kind: 'conflict',
      code: 'slot_booked',
    });
  });
});
