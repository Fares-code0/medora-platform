import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '@/i18n';

import { MOCK_APPOINTMENTS } from '../../model/mock-data';
import type { Appointment } from '../../model/types';

import { CalendarDayView } from './CalendarDayView';
import { CalendarWeekView } from './CalendarWeekView';

/**
 * #101: the server windows day/week/month by civil days in the doctor's
 * hospital zone; the calendar must place and time each visit on that same
 * clock, not the device's.
 */

// 20:00 UTC on Mon 5 Oct 2099 is 10:00 on Tue 6 Oct in Kiritimati (UTC+14).
const LATE: Appointment = {
  ...(MOCK_APPOINTMENTS[0] as Appointment),
  id: 'APT-LATE',
  dateTime: '2099-10-05T20:00:00.000Z',
  status: 'confirmed',
};

describe('calendar views in the clinic zone', () => {
  it('puts a visit after the clinic midnight on the next day', () => {
    const { rerender } = render(
      <CalendarDayView
        date="2099-10-06"
        appointments={[LATE]}
        onOpen={vi.fn()}
        timeZone="Pacific/Kiritimati"
      />,
    );
    expect(screen.getAllByText(/10:00/).length).toBeGreaterThan(0);

    rerender(
      <CalendarDayView
        date="2099-10-05"
        appointments={[LATE]}
        onOpen={vi.fn()}
        timeZone="Pacific/Kiritimati"
      />,
    );
    expect(screen.queryByText(/10:00/)).not.toBeInTheDocument();
  });

  it('files the visit under the clinic day in the week view', () => {
    render(
      <CalendarWeekView
        date="2099-10-05"
        appointments={[LATE]}
        onOpen={vi.fn()}
        onOpenDay={vi.fn()}
        timeZone="Pacific/Kiritimati"
      />,
    );
    // On the clinic clock, not the device's (20:00 UTC).
    expect(screen.getAllByText(/10:00/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/20:00/)).not.toBeInTheDocument();
  });

  it('labels a visit kept on another hospital clock, and only that one (QA M3)', () => {
    const elsewhere: Appointment = { ...LATE, id: 'APT-UTC', timeZone: 'UTC' };
    const here: Appointment = { ...LATE, id: 'APT-HERE', timeZone: 'Pacific/Kiritimati' };
    render(
      <LocaleProvider>
        <CalendarDayView
          date="2099-10-06"
          appointments={[elsewhere, here]}
          onOpen={vi.fn()}
          timeZone="Pacific/Kiritimati"
        />
      </LocaleProvider>,
    );

    // Both sit in the clinic's 10:00 row; the UTC one reads 20:00 and says whose clock that is.
    expect(screen.getAllByText(/20:00/).length).toBeGreaterThan(0);
    const notes = document.querySelectorAll('[data-zone-note]');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toMatch(/UTC.*time/);
  });
});
