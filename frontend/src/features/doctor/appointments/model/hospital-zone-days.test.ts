import { describe, expect, it } from 'vitest';

import { clinicToday } from './booking';
import { addDays, groupByDate } from './calendar';
import { dayDiffIn, formatTimeIn } from './clinic-time';
import type { AppointmentListFilters } from './filters';
import { MOCK_APPOINTMENTS } from './mock-data';
import { filterAppointments } from './selectors';
import type { Appointment } from './types';

/**
 * #101: staff dates are hospital-local civil dates. "Today", the From/To
 * date-only filters and the day counts read each visit on its own hospital's
 * wall clock — never the device's — including across daylight-saving changes.
 *
 * Europe/Berlin is used for DST because the EU rule is stable in every
 * tzdata release: in 2099 it springs forward at 01:00 UTC on 29 March and
 * falls back at 01:00 UTC on 25 October. Asia/Riyadh is fixed UTC+3.
 */

const NO_FILTERS: AppointmentListFilters = {
  status: null,
  doctor: null,
  department: null,
  from: null,
  to: null,
  visitType: null,
  priority: null,
  newPatient: false,
  followUp: false,
};

function visit(id: string, dateTime: string, timeZone?: string): Appointment {
  return {
    ...(MOCK_APPOINTMENTS[0] as Appointment),
    id,
    dateTime,
    ...(timeZone === undefined ? {} : { timeZone }),
  };
}

describe('today on the hospital clock', () => {
  it('is the hospital civil day, not the device day, near midnight', () => {
    // 22:30 UTC on 5 Oct is already 01:30 on 6 Oct in Riyadh.
    const now = new Date('2099-10-05T22:30:00.000Z');
    expect(clinicToday(now, 'Asia/Riyadh')).toBe('2099-10-06');
    expect(clinicToday(now, 'UTC')).toBe('2099-10-05');
    // Tomorrow is one civil day on from that, whatever the device says.
    expect(addDays(clinicToday(now, 'Asia/Riyadh'), 1)).toBe('2099-10-07');
  });

  it('counts the DST-shortened day as one civil day', () => {
    // 23:30 UTC on 28 Mar is 00:30 CET on 29 Mar; 22:30 UTC on 29 Mar is
    // 00:30 CEST on 30 Mar. Only 23 hours apart, yet one civil day.
    expect(
      dayDiffIn('2099-03-29T22:30:00.000Z', 'Europe/Berlin', new Date('2099-03-28T23:30:00.000Z')),
    ).toBe(1);
  });

  it('counts the DST-lengthened day as one civil day', () => {
    // 22:30 UTC on 24 Oct is 00:30 CEST on 25 Oct; 23:30 UTC on 25 Oct is
    // 00:30 CET on 26 Oct. Twenty-five hours apart, still one civil day.
    expect(
      dayDiffIn('2099-10-25T23:30:00.000Z', 'Europe/Berlin', new Date('2099-10-24T22:30:00.000Z')),
    ).toBe(1);
  });
});

describe('times across a DST change', () => {
  it('jumps the skipped hour in spring', () => {
    expect(formatTimeIn('2099-03-29T00:59:00.000Z', 'Europe/Berlin')).toBe('01:59');
    expect(formatTimeIn('2099-03-29T01:00:00.000Z', 'Europe/Berlin')).toBe('03:00');
  });

  it('repeats the hour in autumn', () => {
    expect(formatTimeIn('2099-10-25T00:30:00.000Z', 'Europe/Berlin')).toBe('02:30');
    expect(formatTimeIn('2099-10-25T01:30:00.000Z', 'Europe/Berlin')).toBe('02:30');
  });
});

describe('date-only filters against datetime visits', () => {
  // Both at 22:00 UTC on 5 Oct: 01:00 on 6 Oct in Riyadh, 00:00 on 6 Oct in
  // Berlin (CEST, UTC+2) — and still 5 Oct on a UTC clinic clock.
  const riyadh = visit('APT-R', '2099-10-05T22:00:00.000Z', 'Asia/Riyadh');
  const berlin = visit('APT-B', '2099-10-05T22:00:00.000Z', 'Europe/Berlin');
  const noZone = visit('APT-N', '2099-10-05T22:00:00.000Z');

  it("files each visit under its own hospital's civil day", () => {
    const rows = filterAppointments(
      [riyadh, berlin, noZone],
      '',
      { ...NO_FILTERS, from: '2099-10-06', to: '2099-10-06' },
      'UTC',
    );
    expect(rows.map((row) => row.id)).toEqual(['APT-R', 'APT-B']);
  });

  it('falls back to the clinic zone for a visit with no zone of its own', () => {
    const rows = filterAppointments(
      [riyadh, berlin, noZone],
      '',
      { ...NO_FILTERS, from: '2099-10-05', to: '2099-10-05' },
      'UTC',
    );
    expect(rows.map((row) => row.id)).toEqual(['APT-N']);
  });
});

describe('the calendar grid and the date filter agree (#101)', () => {
  // 22:00 UTC on 5 Oct is 01:00 on 6 Oct at its Riyadh hospital, but the grid
  // files visits on the clinic clock (UTC here), as the server windows them.
  const riyadh = visit('APT-R', '2099-10-05T22:00:00.000Z', 'Asia/Riyadh');
  const onSixth = { ...NO_FILTERS, from: '2099-10-06', to: '2099-10-06' };

  it('draws every visit that passes a grid filter inside the filtered range', () => {
    const rows = filterAppointments([riyadh], '', onSixth, 'UTC', 'clinic');
    const filed = [...groupByDate(rows, 'UTC').keys()];
    expect(filed.every((day) => day >= onSixth.from && day <= onSixth.to)).toBe(true);
    // On the clinic clock the visit is a 5 Oct visit, so the 6 Oct grid excludes it…
    expect(rows).toEqual([]);
    // …and the 5 Oct grid both keeps it and draws it on 5 Oct.
    const fifth = filterAppointments(
      [riyadh],
      '',
      { ...NO_FILTERS, from: '2099-10-05', to: '2099-10-05' },
      'UTC',
      'clinic',
    );
    expect([...groupByDate(fifth, 'UTC').keys()]).toEqual(['2099-10-05']);
  });

  it('keeps the list on the day each row prints (its own hospital day)', () => {
    // The list shows this row as 6 Oct (Riyadh), so a 6 Oct list filter keeps it.
    expect(filterAppointments([riyadh], '', onSixth, 'UTC', 'appointment')).toEqual([riyadh]);
  });
});
