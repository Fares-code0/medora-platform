import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import {
  httpOversightService,
  toOversightAppointment,
  toOversightSummary,
  toReassignTarget,
} from './http-oversight-service';

/** Appointment oversight over HTTP (FE-10.10) — API §5.10–5.11. */

afterEach(() => {
  vi.unstubAllGlobals();
});

function rowView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'APT-10001',
    reference: 'APT-10001',
    startsAt: '2026-10-06T09:00:00.000Z',
    durationMin: 30,
    visitType: 'Consultation',
    department: null,
    specialty: 'Cardiology',
    doctorId: 'doc-uuid-1',
    doctorName: 'Dr. Omar Khalil',
    patientId: 'PT-1003',
    status: 'pending',
    stateSince: '2026-10-03T09:00:00.000Z',
    ageInStateHours: 72,
    rescheduleCount: 0,
    lastNudgedAt: null,
    flags: ['stuck-pending'],
    ...overrides,
  };
}

function candidateView(overrides: Record<string, unknown> = {}) {
  return {
    doctorId: 'doc-uuid-2',
    displayName: 'Dr. Salma Ibrahim',
    department: { id: 'dep-1', name: 'Cardiology' },
    availability: 'active',
    ...overrides,
  };
}

describe('mapping', () => {
  it('withholds the patient identity the server never sends', () => {
    expect(toOversightAppointment(rowView())).toMatchObject({
      id: 'APT-10001',
      department: '—',
      patientId: 'PT-1003',
      patientName: null,
      patientMrn: null,
      complaint: null,
      events: [],
      notifications: [],
    });
  });

  it('reads the server’s awaiting-patient status', () => {
    expect(toOversightAppointment(rowView({ status: 'awaiting-patient' })).status).toBe(
      'awaiting-patient',
    );
    expect(() => toOversightAppointment(rowView({ status: 'lost' }))).toThrow();
  });

  it('reads a reassignment candidate, with capacity unknown rather than invented', () => {
    expect(toReassignTarget(candidateView())).toEqual({
      id: 'doc-uuid-2',
      name: 'Dr. Salma Ibrahim',
      department: 'Cardiology',
      onVacation: false,
      capacity: null,
    });
    expect(toReassignTarget(candidateView({ department: null }))).toMatchObject({
      department: null,
    });
    expect(toReassignTarget(candidateView({ availability: 'vacation' }))).toMatchObject({
      onVacation: true,
    });
  });

  it.each([undefined, null, 'on-call'])('takes a candidate whose availability is %s', (value) => {
    expect(toReassignTarget(candidateView({ availability: value })).onVacation).toBe(false);
  });

  it('renders the server’s rate fractions as one-decimal percents', () => {
    expect(
      toOversightSummary({
        today: 4,
        pending: 2,
        upcoming: 9,
        completedThisWeek: 3,
        pendingOverDay: 1,
        cancellationRate7d: 0.125,
        noShowRate7d: 0.0333,
        window7dTotal: 30,
      }),
    ).toEqual({
      todayTotal: 4,
      pendingOverThreshold: 1,
      cancellationRate7d: 12.5,
      noShowRate7d: 3.3,
      window7dTotal: 30,
    });
  });
});

describe('httpOversightService', () => {
  // `GET /doctors` is platform-tier: neither caller of this screen may read it.
  it('reads the whole book, and no doctor roster', async () => {
    const { requests } = stubApi({ 'GET /admin/appointments': () => pageOf([rowView()]) });
    await expect(httpOversightService.list()).resolves.toMatchObject({
      appointments: [{ id: 'APT-10001' }],
      doctors: [],
    });
    expect(requests.map((request) => request.path)).toEqual(['/admin/appointments']);
    expect(requests[0]?.query.get('sort')).toBe('startsAt:asc');
  });

  it('fails the load when the book is refused', async () => {
    stubApi({
      'GET /admin/appointments': () => json({ code: 'forbidden', message: 'Forbidden' }, 403),
    });
    await expect(httpOversightService.list()).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('reads every page of one appointment’s candidates, 100 at a time', async () => {
    const { requests } = stubApi({
      'GET /admin/appointments/APT-1/reassignment-candidates': (request) => {
        const page = Number(request.query.get('page'));
        return envelope({
          items: [candidateView({ doctorId: `doc-${String(page)}` })],
          page,
          pageSize: 100,
          totalItems: 101,
          totalPages: 2,
        });
      },
    });
    const candidates = await httpOversightService.candidates('APT-1');
    expect(candidates.map((entry) => entry.id)).toEqual(['doc-1', 'doc-2']);
    expect(requests.map((request) => request.query.get('pageSize'))).toEqual(['100', '100']);
  });

  it('reads the KPI strip from the summary route', async () => {
    stubApi({
      'GET /admin/appointments/summary': () =>
        envelope({
          today: 0,
          pending: 0,
          upcoming: 0,
          completedThisWeek: 0,
          pendingOverDay: 0,
          cancellationRate7d: 0,
          noShowRate7d: 0,
          window7dTotal: 0,
        }),
    });
    await expect(httpOversightService.summary()).resolves.toMatchObject({ window7dTotal: 0 });
  });

  it('nudges one row at a time with the server’s template', async () => {
    const { requests } = stubApi({
      'POST /admin/appointments/APT-1/nudge': () => envelope(rowView({ id: 'APT-1' })),
      'POST /admin/appointments/APT-2/nudge': () => envelope(rowView({ id: 'APT-2' })),
    });
    await expect(
      httpOversightService.nudge({ ids: ['APT-1', 'APT-2'], actor: 'A', message: 'x' }),
    ).resolves.toBeNull();
    expect(requests.map((request) => request.body)).toEqual([
      { template: 'awaiting-confirmation' },
      { template: 'awaiting-confirmation' },
    ]);
  });

  it('says how many reminders went out when only some did', async () => {
    stubApi({
      'POST /admin/appointments/APT-1/nudge': () => envelope(rowView({ id: 'APT-1' })),
      'POST /admin/appointments/APT-2/nudge': () =>
        json(
          {
            code: 'nudge_cooldown',
            message: 'Conflict',
            detail: 'This appointment was nudged less than 60 minutes ago',
          },
          409,
        ),
    });
    await expect(
      httpOversightService.nudge({ ids: ['APT-1', 'APT-2'], actor: 'A', message: 'x' }),
    ).rejects.toThrow(
      '1 of 2 reminders were sent. The rest were refused: This appointment was nudged less than 60 minutes ago.',
    );
  });

  it('passes a single refusal through unchanged', async () => {
    stubApi({
      'POST /admin/appointments/APT-1/nudge': () =>
        json({ code: 'nudge_not_applicable', message: 'Conflict', detail: 'Completed' }, 409),
    });
    await expect(
      httpOversightService.nudge({ ids: ['APT-1'], actor: 'A', message: 'x' }),
    ).rejects.toMatchObject({ kind: 'conflict', detail: 'Completed' });
  });

  it('reassigns and cancels with the bodies the API validates', async () => {
    const { requests } = stubApi({
      'POST /admin/appointments/APT-1/reassign': () => envelope(rowView()),
      'POST /admin/appointments/APT-1/cancel-administratively': () => envelope(rowView()),
    });
    await httpOversightService.reassign({
      id: 'APT-1',
      toDoctorId: 'doc-uuid-2',
      actor: 'A',
      reason: '  On emergency cover until Thursday.  ',
    });
    await httpOversightService.cancelAdministratively({
      id: 'APT-1',
      category: 'clinic-closure',
      actor: 'A',
      reason: 'The clinic is closed for maintenance.',
    });
    expect(requests[0]?.body).toEqual({
      doctorId: 'doc-uuid-2',
      reason: 'On emergency cover until Thursday.',
    });
    expect(requests[1]?.body).toEqual({
      category: 'clinic-closure',
      reason: 'The clinic is closed for maintenance.',
    });
  });

  it('passes a reassignment refusal through for the dialog', async () => {
    stubApi({
      'POST /admin/appointments/APT-1/reassign': () =>
        json({ code: 'validation_failed', fieldErrors: { doctorId: ['Unknown doctor'] } }, 422),
    });
    await expect(
      httpOversightService.reassign({ id: 'APT-1', toDoctorId: 'x', actor: 'A', reason: 'r' }),
    ).rejects.toMatchObject({ kind: 'validation' });
  });

  it('serves no history, and says so through its capabilities', () => {
    expect(httpOversightService.capabilities).toEqual({
      history: false,
      nudgeReaches: 'patient',
    });
  });
});
