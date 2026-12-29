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
  /** A queue row as the server embeds it since #94 (`StaffRescheduleRequestView`). */
  const ROW = {
    ...VIEW,
    patient: {
      id: 'PT-1',
      name: 'Layla Haddad',
      mrn: 'MRN-1',
      phone: '+970000000',
      age: 40,
      gender: 'female',
    },
    appointment: { startsAt: '2099-10-05T09:00:00.000Z', durationMin: 30, status: 'confirmed' },
    doctor: { id: 'DR-1', name: 'Dr. Sara' },
    hospital: { id: 'H-1', name: 'Gaza North', timezone: 'Asia/Gaza' },
  };
  const page = (items: readonly unknown[]) =>
    envelope({ items, page: 2, pageSize: 20, totalItems: 21, totalPages: 2 });

  it('reads that a note exists without its text', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () => page([{ ...ROW, note: null, hasNote: true }]),
    });
    const { items } = await httpRescheduleRequestService.list('pending', 1);
    expect(items[0]).toMatchObject({ note: null, hasNote: true });
  });

  it('asks for one page of one status and reads the envelope', async () => {
    const { requests } = stubApi({ 'GET /appointments/reschedule-requests': () => page([ROW]) });

    const list = await httpRescheduleRequestService.list('pending', 2);

    expect(requests[0]?.query.get('status')).toBe('pending');
    expect(requests[0]?.query.get('page')).toBe('2');
    expect(requests[0]?.query.get('pageSize')).toBe('20');
    expect(list).toMatchObject({ page: 2, pageSize: 20, totalItems: 21, totalPages: 2 });
    expect(list.items[0]).toEqual({
      ...VIEW,
      context: {
        patientName: 'Layla Haddad',
        appointment: { startsAt: '2099-10-05T09:00:00.000Z', durationMin: 30 },
        hospital: { name: 'Gaza North', timezone: 'Asia/Gaza' },
        doctor: { name: 'Dr. Sara' },
      },
    });
  });

  it('reads a row without a doctor as naming none', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () => page([{ ...ROW, doctor: undefined }]),
    });
    const list = await httpRescheduleRequestService.list('pending', 1);
    expect(list.items[0]?.context).not.toHaveProperty('doctor');
  });

  it('keeps only the embeds it shows: no MRN, phone, age or gender in the cache', async () => {
    stubApi({ 'GET /appointments/reschedule-requests': () => page([ROW]) });
    const list = await httpRescheduleRequestService.list('pending', 1);
    expect(JSON.stringify(list)).not.toMatch(/MRN-1|\+970000000|female/);
  });

  it('degrades one unusable hospital zone to the clinic clock, not the whole page (QA L5)', async () => {
    stubApi({
      'GET /appointments/reschedule-requests': () =>
        page([
          { ...ROW, hospital: { ...ROW.hospital, timezone: 'Mars/Base' } },
          { ...ROW, id: 'rr-2' },
        ]),
    });
    const list = await httpRescheduleRequestService.list('pending', 1);
    expect(list.items.map((item) => item.context?.hospital.timezone)).toEqual([null, 'Asia/Gaza']);
  });

  it('reads a row without embeds as the narrow view', async () => {
    stubApi({ 'GET /appointments/reschedule-requests': () => page([VIEW]) });
    const list = await httpRescheduleRequestService.list('pending', 1);
    expect(list.items[0]).toEqual(VIEW);
  });

  it.each([
    ['a bare array (the legacy body)', envelope([VIEW])],
    ['a half-embedded row', page([{ ...ROW, hospital: undefined }])],
    ['a patient without a name', page([{ ...ROW, patient: { id: 'PT-1' } }])],
  ])('refuses %s as malformed', async (_label, body) => {
    stubApi({ 'GET /appointments/reschedule-requests': () => body });
    await expect(httpRescheduleRequestService.list('pending', 1)).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
  });

  it('reports 409 request_expired as a conflict with its code', async () => {
    stubApi({
      'POST /appointments/reschedule-requests/rr-1/reject': () =>
        json({ message: 'Conflict', code: 'request_expired', detail: 'expired' }, 409),
    });
    await expect(httpRescheduleRequestService.reject('rr-1', 'Fully booked')).rejects.toMatchObject(
      {
        kind: 'conflict',
        code: 'request_expired',
      },
    );
  });

  it.each(['hospital_scope_required', 'clinical_standing_required', 'forbidden'])(
    'reports 403 %s with its code',
    async (code) => {
      stubApi({
        'GET /appointments/reschedule-requests': () => json({ message: 'no', code }, 403),
      });
      await expect(httpRescheduleRequestService.list('pending', 1)).rejects.toMatchObject({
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
