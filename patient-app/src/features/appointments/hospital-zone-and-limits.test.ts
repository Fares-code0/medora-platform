import { appointmentEndpoints } from '@/api/endpoints/appointments';
import { doctorEndpoints } from '@/api/endpoints/doctors';
import { normalizeHttpError } from '@/api/errors';
import { ar, en } from '@/i18n/messages';
import {
  resolveHospitalZone,
  usableTimeZone,
  startOfDayIn,
  formatDateTime,
} from '@/utils/datetime';

import { classifyActionError } from './errors';
import { httpAppointmentService } from './http-appointment-service';

/**
 * Per-hospital zones (#41 / #77) and the post-#98 refusals (#97): the
 * schema, the mapper, the booking-day helper and the classifier.
 */

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function stubFetch(responses: readonly Response[]) {
  let index = 0;
  global.fetch = jest.fn(() => {
    const response = responses[Math.min(index, responses.length - 1)] as Response;
    index += 1;
    return Promise.resolve(response.clone());
  });
}

function item(id: string, startsAt: string, hospital: unknown) {
  return {
    id,
    startsAt,
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    reason: 'Check-up',
    isNewPatient: false,
    isFollowUp: false,
    visitType: 'Follow-up',
    departmentName: null,
    doctor: { id: 'd1', fullName: 'Dr. A', title: null, specialty: 'Cardiology', photoUrl: null },
    ...(hospital === undefined ? {} : { hospital }),
    availableActions: [],
  };
}

function page(items: unknown[], clinicTimezone = 'Asia/Amman') {
  return {
    data: { items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1, clinicTimezone },
  };
}

const TOKYO = { id: 'h-tokyo', name: 'Tokyo General', timezone: 'Asia/Tokyo' };
const NEW_YORK = { id: 'h-ny', name: 'NY Central', timezone: 'America/New_York' };

afterEach(() => jest.restoreAllMocks());

describe('usableTimeZone / resolveHospitalZone', () => {
  it('accepts real IANA names and rejects the rest', () => {
    expect(usableTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(usableTimeZone('Mars/Olympus')).toBeNull();
    expect(usableTimeZone('')).toBeNull();
    expect(usableTimeZone(null)).toBeNull();
  });

  it('prefers the hospital, then the platform, never the device', () => {
    expect(resolveHospitalZone('Asia/Tokyo', 'Asia/Amman')).toBe('Asia/Tokyo');
    expect(resolveHospitalZone('Mars/Olympus', 'Asia/Amman')).toBe('Asia/Amman');
    expect(resolveHospitalZone(undefined, 'Asia/Amman')).toBe('Asia/Amman');
    expect(resolveHospitalZone(null, null)).toBeNull();
  });
});

describe('the wire schemas', () => {
  it('keep hospital.timezone on appointments, slots and doctors', async () => {
    stubFetch([json(200, page([item('a', '2026-10-01T09:00:00Z', TOKYO)]))]);
    const list = await appointmentEndpoints.list({ upcoming: true });
    expect(list.data.items[0]?.hospital?.timezone).toBe('Asia/Tokyo');

    stubFetch([
      json(200, {
        data: [{ id: 's1', startsAt: '2026-10-01T09:00:00Z', durationMin: 30, hospital: NEW_YORK }],
      }),
    ]);
    const slots = await appointmentEndpoints.slots('d1', 'a', 'b');
    expect(slots.data[0]?.hospital.timezone).toBe('America/New_York');

    stubFetch([
      json(200, {
        data: {
          items: [
            {
              id: 'd1',
              hospital: TOKYO,
              fullName: 'Dr A',
              title: null,
              specialty: 'x',
              departmentName: null,
              photoUrl: null,
              yearsOfExperience: null,
              languages: [],
              ratingAvg: null,
            },
          ],
          page: 1,
          pageSize: 20,
          totalItems: 1,
          totalPages: 1,
        },
      }),
    ]);
    const doctors = await doctorEndpoints.search({});
    expect(doctors.data.items[0]?.hospital?.timezone).toBe('Asia/Tokyo');
  });

  it('still parse a payload from before the field existed', async () => {
    stubFetch([json(200, page([item('a', '2026-10-01T09:00:00Z', { id: 'h', name: 'H' })]))]);
    const list = await appointmentEndpoints.list({ upcoming: true });
    expect(list.data.items[0]?.hospital?.timezone ?? null).toBeNull();
  });
});

describe('list times are per hospital', () => {
  it('stamps each item with its own hospital zone, not the page zone', async () => {
    stubFetch([
      json(
        200,
        page([
          item('a', '2026-10-01T09:00:00Z', TOKYO),
          item('b', '2026-10-01T09:00:00Z', NEW_YORK),
          item('c', '2026-10-01T09:00:00Z', { id: 'h', name: 'Bad', timezone: 'Mars/Olympus' }),
          item('d', '2026-10-01T09:00:00Z', null),
          item('e', '2026-10-01T09:00:00Z', undefined),
        ]),
      ),
    ]);
    const result = await httpAppointmentService.list('upcoming');
    expect(result.items.map((i) => i.clinicTimezone)).toEqual([
      'Asia/Tokyo',
      'America/New_York',
      'Asia/Amman', // invalid hospital zone -> platform zone
      'Asia/Amman', // no hospital -> platform zone
      'Asia/Amman',
    ]);
    // Two hospitals, one instant, two wall clocks.
    const [a, b] = result.items;
    expect(formatDateTime(a?.startsAt ?? '', 'en', a?.clinicTimezone ?? undefined)).not.toBe(
      formatDateTime(b?.startsAt ?? '', 'en', b?.clinicTimezone ?? undefined),
    );
    expect(result.items[0]?.hospital).toEqual(TOKYO);
    // The unusable zone is not carried on as if it were one.
    expect(result.items[2]?.hospital?.timezone ?? null).toBeNull();
  });

  it('renders a DST-day appointment at the right local hour', async () => {
    // 2026-03-08 07:30Z is 03:30 EDT (clocks jumped at 07:00Z), not 02:30.
    stubFetch([json(200, page([item('a', '2026-03-08T07:30:00Z', NEW_YORK)]))]);
    const [appt] = (await httpAppointmentService.list('upcoming')).items;
    expect(formatDateTime(appt?.startsAt ?? '', 'en', appt?.clinicTimezone ?? undefined)).toContain(
      '3:30',
    );
  });

  it("maps a slot's hospital zone, falling back to none for an unusable one", async () => {
    stubFetch([
      json(200, {
        data: [
          { id: 's1', startsAt: '2026-10-01T09:00:00Z', durationMin: 30, hospital: NEW_YORK },
          {
            id: 's2',
            startsAt: '2026-10-01T09:00:00Z',
            durationMin: 30,
            hospital: { id: 'h', name: 'H', timezone: 'nope' },
          },
        ],
      }),
    ]);
    const slots = await httpAppointmentService.listSlots('d1', 'a', 'b');
    expect(slots[0]?.hospital.timezone).toBe('America/New_York');
    expect(slots[1]?.hospital.timezone ?? null).toBeNull();
  });

  it("prefers the detail's hospital zone over its clinicTimezone", async () => {
    stubFetch([
      json(200, {
        data: {
          ...item('a', '2026-10-01T09:00:00Z', TOKYO),
          notes: null,
          cancelledReason: null,
          clinicTimezone: 'Asia/Amman',
          pendingRescheduleRequest: null,
          events: [],
        },
      }),
    ]);
    expect((await httpAppointmentService.getById('a')).clinicTimezone).toBe('Asia/Tokyo');
  });
});

describe('booking days are civil days in the hospital zone', () => {
  const NOW = new Date('2026-03-07T12:00:00Z');

  it('starts each day at the hospital midnight, across the DST change', () => {
    // New York: Mar 8 00:00 EST = 05:00Z; Mar 9 00:00 EDT = 04:00Z (a 23-hour day).
    expect(startOfDayIn(1, 'America/New_York', NOW).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDayIn(2, 'America/New_York', NOW).toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('differs between two hospitals at the same instant', () => {
    expect(startOfDayIn(1, 'Asia/Tokyo', NOW).toISOString()).not.toBe(
      startOfDayIn(1, 'America/New_York', NOW).toISOString(),
    );
  });
});

describe('503 / 429 Retry-After parsing', () => {
  it('reads Retry-After on a 503 rate_limit_unavailable as a rate limit', async () => {
    const error = await normalizeHttpError(
      json(503, { code: 'rate_limit_unavailable' }, { 'Retry-After': '12' }),
    );
    expect(error).toMatchObject({
      kind: 'rate_limited',
      code: 'rate_limit_unavailable',
      retryAfterSeconds: 12,
    });
    expect(error).toMatchObject({ ref: 'HTTP-503', status: 503 });
    // Neutral copy: the limiter being down is not "too many requests".
    expect(classifyActionError(error)).toMatchObject({
      kind: 'rate_limited',
      messageKey: 'appointment.error.unavailable',
      messageParams: { seconds: 12 },
      retryAfterSeconds: 12,
    });
    expect(en['appointment.error.unavailable']).toBe(
      'Temporarily unavailable. Try again in {seconds} s.',
    );
    expect(ar['appointment.error.unavailable']).toMatch(/[\u0600-\u06FF]/);
    expect(ar['link.code.unavailable']).toMatch(/[\u0600-\u06FF]/);
  });

  it('keeps the "too many requests" copy for a real 429', async () => {
    const error = await normalizeHttpError(
      json(429, { code: 'rate_limited' }, { 'Retry-After': '9' }),
    );
    expect(classifyActionError(error).messageKey).toBe('appointment.error.rateLimited');
  });

  it('defaults the wait on a 503 rate_limit_unavailable without a header', async () => {
    const error = await normalizeHttpError(json(503, { code: 'rate_limit_unavailable' }));
    expect(error).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 30 });
  });

  it('leaves any other 503 an ordinary busy server error', async () => {
    const error = await normalizeHttpError(json(503, { code: 'service_unavailable' }));
    expect(error).toMatchObject({ kind: 'server', status: 503 });
    expect(classifyActionError(error).kind).toBe('busy');
  });

  it('still reads a 429 wait', async () => {
    const error = await normalizeHttpError(
      json(429, { code: 'rate_limited' }, { 'Retry-After': '7' }),
    );
    expect(classifyActionError(error)).toMatchObject({
      kind: 'rate_limited',
      retryAfterSeconds: 7,
    });
  });
});

describe('the new 409 refusals', () => {
  it('classifies appointment_limit_reached on its own, with EN and AR copy', async () => {
    const error = await normalizeHttpError(
      json(409, { code: 'appointment_limit_reached', detail: 'ignored english' }),
    );
    const failure = classifyActionError(error);
    expect(failure).toMatchObject({
      kind: 'appointment_limit',
      messageKey: 'appointment.error.limitReached',
      detail: null,
    });
    expect(en['appointment.error.limitReached']).toContain('5 upcoming appointments');
    expect(ar['appointment.error.limitReached']).toMatch(/[؀-ۿ]/);
    expect(ar['appointment.error.limitReached']).toContain('5');
  });

  it('classifies request_expired on withdraw, with EN and AR copy', async () => {
    const error = await normalizeHttpError(json(409, { code: 'request_expired' }));
    expect(classifyActionError(error, 'appointment')).toMatchObject({
      kind: 'request_expired',
      messageKey: 'appointment.error.requestExpired',
    });
    expect(en['appointment.error.requestExpired']).toMatch(/expired/);
    expect(ar['appointment.error.requestExpired']).toMatch(/[؀-ۿ]/);
  });

  it('keeps a generic 409 a conflict', async () => {
    const error = await normalizeHttpError(json(409, { code: 'something_else' }));
    expect(classifyActionError(error).kind).toBe('conflict');
  });
});
