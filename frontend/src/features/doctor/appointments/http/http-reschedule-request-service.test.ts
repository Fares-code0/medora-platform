import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { isExpired } from '../model/reschedule-request-service';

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
  it('asks for the page envelope and reads it', async () => {
    const { requests } = stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({ items: [VIEW], page: 2, pageSize: 20, totalItems: 21, totalPages: 2 }),
    });

    const page = await httpRescheduleRequestService.list('approved', 2);

    expect(requests[0]?.query.get('status')).toBe('approved');
    expect(requests[0]?.query.get('page')).toBe('2');
    expect(requests[0]?.query.get('pageSize')).toBe('20');
    expect(page).toEqual({ items: [VIEW], page: 2, pageSize: 20, totalItems: 21, totalPages: 2 });
  });

  it('defaults to page 1', async () => {
    const { requests } = stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 }),
    });
    await httpRescheduleRequestService.list('pending');
    expect(requests[0]?.query.get('page')).toBe('1');
  });

  it('tolerates the legacy bare array of an older server as one page', async () => {
    stubApi({ 'GET /appointments/reschedule-requests': () => envelope([VIEW]) });

    const page = await httpRescheduleRequestService.list('pending');

    expect(page.items).toEqual([VIEW]);
    expect(page).toMatchObject({ page: 1, totalItems: 1, totalPages: 1 });
  });

  it('reads the embedded staff context: patient, appointment, doctor and hospital timezone', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({
          items: [
            {
              ...VIEW,
              patient: {
                id: 'PT-1',
                name: 'Layla Haddad',
                mrn: 'MRN-1',
                age: 31,
                gender: 'female',
                phone: '+966500000000',
              },
              appointment: {
                startsAt: '2099-10-05T09:00:00.000Z',
                durationMin: 30,
                status: 'confirmed',
              },
              doctor: { id: 'DR-1', name: 'Dr. Noor' },
              hospital: { id: 'H-1', name: 'Riyadh General', timezone: 'Asia/Riyadh' },
            },
          ],
          page: 1,
          pageSize: 20,
          totalItems: 1,
          totalPages: 1,
        }),
    });

    const [item] = (await httpRescheduleRequestService.list('pending')).items;

    expect(item).toMatchObject({
      patient: { id: 'PT-1', name: 'Layla Haddad', mrn: 'MRN-1' },
      appointment: { startsAt: '2099-10-05T09:00:00.000Z', durationMin: 30, status: 'confirmed' },
      doctor: { id: 'DR-1', name: 'Dr. Noor' },
      hospital: { id: 'H-1', name: 'Riyadh General', timezone: 'Asia/Riyadh' },
    });
  });

  it('drops a malformed embedded block but keeps the row; a malformed request still throws', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({
          items: [{ ...VIEW, patient: { id: 1 }, hospital: 'nope' }],
          page: 1,
          pageSize: 20,
          totalItems: 1,
          totalPages: 1,
        }),
    });
    const [item] = (await httpRescheduleRequestService.list('pending')).items;
    expect(item?.id).toBe('rr-1');
    expect(item?.patient).toBeUndefined();
    expect(item?.hospital).toBeUndefined();

    stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({
          items: [{ ...VIEW, createdAt: 5 }],
          page: 1,
          pageSize: 20,
          totalItems: 1,
          totalPages: 1,
        }),
    });
    await expect(httpRescheduleRequestService.list('pending')).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('reads an expired request as superseded with the reason "expired"', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () =>
        envelope({
          items: [{ ...VIEW, status: 'superseded', decisionReason: 'expired' }],
          page: 1,
          pageSize: 20,
          totalItems: 1,
          totalPages: 1,
        }),
    });
    const [item] = (await httpRescheduleRequestService.list('superseded')).items;
    expect(item && isExpired(item)).toBe(true);
  });

  it('refuses a body that is neither a page nor a list', async () => {
    stubApi({ 'GET /appointments/reschedule-requests': () => envelope({ rows: [] }) });
    await expect(httpRescheduleRequestService.list('pending')).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
  });

  it('reports 409 request_expired with its code', async () => {
    stubApi({
      'POST /appointments/reschedule-requests/rr-1/approve': () =>
        json({ message: 'expired', code: 'request_expired', detail: 'expired' }, 409),
    });
    await expect(httpRescheduleRequestService.approve('rr-1')).rejects.toMatchObject({
      kind: 'conflict',
      code: 'request_expired',
    });
  });

  it.each(['hospital_scope_required', 'clinical_standing_required', 'forbidden'])(
    'reports 403 %s with its code',
    async (code) => {
      stubApi({
        'GET /appointments/reschedule-requests': () => json({ message: 'no', code }, 403),
      });
      await expect(httpRescheduleRequestService.list('pending')).rejects.toMatchObject({
        kind: 'forbidden',
        code,
      });
    },
  );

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
