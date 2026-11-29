import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpRescheduleRequestService } from './http-reschedule-request-service';

/** Reschedule requests over HTTP — `RescheduleRequestController` (ADR-049). */

afterEach(() => {
  vi.unstubAllGlobals();
});

const VIEW = {
  id: 'rr-1',
  appointmentId: 'APT-3001',
  status: 'pending',
  requestedSlot: { id: 'slot-9', startsAt: '2099-10-06T09:00:00.000Z', durationMin: 30 },
  note: 'Morning please',
  decisionReason: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  decidedAt: null,
};

describe('httpRescheduleRequestService', () => {
  it('lists one status of the queue', async () => {
    const { requests } = stubApi({
      'GET /appointments/reschedule-requests': () => envelope([VIEW]),
    });

    const list = await httpRescheduleRequestService.list('pending');

    expect(requests[0]?.query.get('status')).toBe('pending');
    expect(list).toEqual([VIEW]);
  });

  it('refuses a body that is not a list', async () => {
    stubApi({ 'GET /appointments/reschedule-requests': () => envelope({ items: [] }) });
    await expect(httpRescheduleRequestService.list('pending')).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
  });

  it('approves with no body', async () => {
    const { requests } = stubApi({
      'POST /appointments/reschedule-requests/rr-1/approve': () =>
        envelope({ ...VIEW, status: 'approved', decidedAt: '2099-10-02T08:00:00.000Z' }),
    });

    const approved = await httpRescheduleRequestService.approve('rr-1');

    expect(requests[0]?.body).toBeUndefined();
    expect(approved.status).toBe('approved');
  });

  it('reports 409 slot_taken as a conflict with its code', async () => {
    stubApi({
      'POST /appointments/reschedule-requests/rr-1/approve': () =>
        json(
          {
            message: 'The requested slot is no longer available; reject the request instead',
            code: 'slot_taken',
            detail: 'The requested slot is no longer available; reject the request instead',
          },
          409,
        ),
    });

    await expect(httpRescheduleRequestService.approve('rr-1')).rejects.toMatchObject({
      kind: 'conflict',
      code: 'slot_taken',
    });
  });

  it('rejects with the trimmed reason', async () => {
    const { requests } = stubApi({
      'POST /appointments/reschedule-requests/rr-1/reject': () =>
        envelope({ ...VIEW, status: 'rejected', decisionReason: 'Fully booked' }),
    });

    const rejected = await httpRescheduleRequestService.reject('rr-1', '  Fully booked ');

    expect(requests[0]?.body).toEqual({ reason: 'Fully booked' });
    expect(rejected.decisionReason).toBe('Fully booked');
  });
});
