import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataTable } from '@/components/ui';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { MOCK_APPOINTMENTS } from '../model/mock-data';
import type { Appointment } from '../model/types';

import { buildAppointmentColumns } from './appointment-table-columns';
import { AppointmentCardList } from './AppointmentCardList';
import { CalendarDayView } from './calendar/CalendarDayView';
import { CalendarMonthView } from './calendar/CalendarMonthView';
import { CalendarWeekView } from './calendar/CalendarWeekView';

/**
 * #101: the appointment's hospital on the table rows and the calendar cards,
 * with the drawer's semantics — a server name is shown as sent, `null` reads
 * "No hospital recorded", absent (an older server) shows nothing.
 *
 * Asia/Riyadh is a fixed UTC+3 with no DST, so every tzdata/ICU version
 * agrees on the wall clock and the day each visit is filed under.
 */

const ZONE = 'Asia/Riyadh';
const FSI = '⁨';
const PDI = '⁩';

const BASE: Appointment = {
  ...(MOCK_APPOINTMENTS[0] as Appointment),
  id: 'APT-H1',
  // 06:00Z is 09:00 on Mon 5 Oct 2099 in Riyadh.
  dateTime: '2099-10-05T06:00:00.000Z',
  status: 'confirmed',
  timeZone: ZONE,
  patient: { ...(MOCK_APPOINTMENTS[0] as Appointment).patient, name: 'Layla Haddad' },
};

const LONG_NAME =
  'King Abdulaziz University Hospital — Department of Outpatient Services, North Campus';

const CASES = {
  named: { ...BASE, hospital: { id: 'h-1', name: 'Riyadh North' } },
  none: { ...BASE, id: 'APT-H2', hospital: null },
  absent: { ...BASE, id: 'APT-H3' },
  long: { ...BASE, id: 'APT-H4', hospital: { id: 'h-2', name: LONG_NAME } },
  arabic: { ...BASE, id: 'APT-H5', hospital: { id: 'h-3', name: 'مستشفى الملك فهد' } },
} satisfies Record<string, Appointment>;

function renderTable(rows: readonly Appointment[]) {
  const columns = buildAppointmentColumns({
    onOpenDetails: vi.fn(),
    onAction: vi.fn(),
    timeZone: ZONE,
  });
  return render(
    <LocaleProvider>
      <MemoryRouter>
        <DataTable
          caption="Appointments"
          columns={columns}
          rows={rows}
          getRowId={(appointment) => appointment.id}
        />
      </MemoryRouter>
    </LocaleProvider>,
  );
}

function rowOf(id: string): HTMLElement {
  const cell = screen.getByText(id);
  const row = cell.closest('tr');
  if (row === null) throw new Error(`no row for ${id}`);
  return row;
}

describe('table rows', () => {
  it('shows the server-named hospital under the time, isolated, with a tooltip', () => {
    renderTable([CASES.named]);
    const row = rowOf('APT-H1');
    const line = row.querySelector('[data-hospital]');
    expect(line?.textContent).toBe('Riyadh North');
    expect(line).toHaveAttribute('title', 'Riyadh North');
    expect(line?.querySelector('bdi')?.textContent).toBe('Riyadh North');
    // Still on the hospital's clock.
    expect(within(row).getByText('09:00')).toBeInTheDocument();
  });

  it('says "No hospital recorded" when the server says there is none', () => {
    renderTable([CASES.none]);
    const line = rowOf('APT-H2').querySelector('[data-hospital="none"]');
    expect(line?.textContent).toBe('No hospital recorded');
  });

  it('shows nothing when the server sent no hospital field', () => {
    renderTable([CASES.absent]);
    expect(rowOf('APT-H3').querySelector('[data-hospital]')).toBeNull();
    expect(within(rowOf('APT-H3')).queryByText('No hospital recorded')).toBeNull();
  });

  it('truncates a long name at a fixed width and keeps it whole in the tooltip', () => {
    renderTable([CASES.long]);
    const line = rowOf('APT-H4').querySelector('[data-hospital]');
    expect(line).toHaveClass('truncate');
    expect(line).toHaveClass('max-w-[12rem]');
    expect(line).toHaveAttribute('title', LONG_NAME);
  });

  it('isolates an Arabic hospital name in its own <bdi>', () => {
    renderTable([CASES.arabic]);
    const bdi = rowOf('APT-H5').querySelector('[data-hospital] bdi');
    expect(bdi?.textContent).toBe('مستشفى الملك فهد');
  });
});

describe.each([
  [
    'day',
    (appointments: readonly Appointment[]) => (
      <CalendarDayView
        date="2099-10-05"
        appointments={appointments}
        onOpen={vi.fn()}
        timeZone={ZONE}
      />
    ),
  ],
  [
    'week',
    (appointments: readonly Appointment[]) => (
      <CalendarWeekView
        date="2099-10-05"
        appointments={appointments}
        onOpen={vi.fn()}
        onOpenDay={vi.fn()}
        timeZone={ZONE}
      />
    ),
  ],
])('%s view cards', (_view, view) => {
  const renderView = (appointments: readonly Appointment[]) =>
    render(<LocaleProvider>{view(appointments)}</LocaleProvider>);

  const card = () => screen.getByRole('button', { name: /Layla Haddad/ });

  it('shows the hospital as a visible line, part of the card’s name', () => {
    renderView([CASES.named]);
    const line = card().querySelector('[data-hospital]');
    expect(line?.textContent).toBe('Riyadh North');
    expect(card()).toHaveAccessibleName(expect.stringContaining('Riyadh North'));
  });

  it('says "No hospital recorded" for null', () => {
    renderView([CASES.none]);
    expect(card().querySelector('[data-hospital="none"]')?.textContent).toBe(
      'No hospital recorded',
    );
  });

  it('shows nothing for an absent hospital', () => {
    renderView([CASES.absent]);
    expect(card().querySelector('[data-hospital]')).toBeNull();
  });

  it('truncates a long name and keeps it whole in the tooltip', () => {
    renderView([CASES.long]);
    const line = card().querySelector('[data-hospital]');
    expect(line).toHaveClass('truncate');
    expect(line).toHaveAttribute('title', LONG_NAME);
  });

  it('isolates an Arabic name in its own <bdi>', () => {
    renderView([CASES.arabic]);
    expect(card().querySelector('[data-hospital] bdi')?.textContent).toBe('مستشفى الملك فهد');
  });
});

/** The <md list that replaces the table on a phone: the same line, under "When". */
describe('mobile card list', () => {
  const renderList = (appointments: readonly Appointment[]) =>
    render(
      <LocaleProvider>
        <MemoryRouter>
          <AppointmentCardList
            appointments={appointments}
            onOpenDetails={vi.fn()}
            onAction={vi.fn()}
            loading={false}
            emptyState={null}
            timeZone={ZONE}
          />
        </MemoryRouter>
      </LocaleProvider>,
    );

  const item = () => screen.getByRole('listitem');

  it('shows the server-named hospital under the time, truncated, with a tooltip', () => {
    renderList([CASES.named]);
    const line = item().querySelector('[data-hospital]');
    expect(line?.textContent).toBe('Riyadh North');
    expect(line).toHaveClass('truncate');
    expect(line).toHaveAttribute('title', 'Riyadh North');
    expect(line?.querySelector('bdi')?.textContent).toBe('Riyadh North');
    // Still on the hospital's clock.
    expect(within(item()).getByText(/09:00/)).toBeInTheDocument();
  });

  it('says "No hospital recorded" for null', () => {
    renderList([CASES.none]);
    expect(item().querySelector('[data-hospital="none"]')?.textContent).toBe(
      'No hospital recorded',
    );
  });

  it('shows nothing for an absent hospital', () => {
    renderList([CASES.absent]);
    expect(item().querySelector('[data-hospital]')).toBeNull();
    expect(within(item()).queryByText('No hospital recorded')).toBeNull();
  });

  it('keeps a long name whole in the tooltip', () => {
    renderList([CASES.long]);
    const line = item().querySelector('[data-hospital]');
    expect(line).toHaveClass('truncate');
    expect(line).toHaveAttribute('title', LONG_NAME);
  });

  it('isolates an Arabic name in its own <bdi>', () => {
    renderList([CASES.arabic]);
    expect(item().querySelector('[data-hospital] bdi')?.textContent).toBe('مستشفى الملك فهد');
  });
});

describe('month view chips', () => {
  const renderMonth = (appointments: readonly Appointment[]) =>
    render(
      <LocaleProvider>
        <CalendarMonthView
          date="2099-10-05"
          appointments={appointments}
          onOpen={vi.fn()}
          onOpenDay={vi.fn()}
          timeZone={ZONE}
        />
      </LocaleProvider>,
    );

  const chip = () => screen.getByRole('button', { name: /Layla Haddad/ });
  const tooltip = () => chip().querySelector('[data-chip-tooltip]');

  it('names the hospital in the label and tooltip, not as a visible line', () => {
    renderMonth([CASES.named]);
    const label = chip().getAttribute('aria-label') ?? '';
    expect(label).toContain(`${FSI}Riyadh North${PDI}`);
    expect(label).toContain(`${FSI}Layla Haddad${PDI}`);
    // The tooltip is the same text without the invisible isolates, on the
    // content rather than the button, so a screen reader hears it once.
    expect(chip()).not.toHaveAttribute('title');
    expect(tooltip()).toHaveAttribute('title', label.replace(/[⁨⁩]/g, ''));
    // The cell is too narrow for it: the drawer shows it in full.
    expect(chip().querySelector('[data-hospital]')).toBeNull();
    expect(chip().textContent).not.toContain('Riyadh North');
  });

  it('says "No hospital recorded" in the label for null', () => {
    renderMonth([CASES.none]);
    expect(chip().getAttribute('aria-label')).toContain('No hospital recorded');
  });

  it('adds nothing to the label for an absent hospital', () => {
    renderMonth([CASES.absent]);
    const label = chip().getAttribute('aria-label') ?? '';
    expect(label).not.toContain('No hospital recorded');
    expect(label).toMatch(/Layla Haddad⁩, Confirmed$/);
  });

  it('keeps a long name whole in the label and tooltip', () => {
    renderMonth([CASES.long]);
    expect(chip().getAttribute('aria-label')).toContain(LONG_NAME);
    expect(tooltip()?.getAttribute('title')).toContain(LONG_NAME);
  });

  it('isolates an Arabic hospital name first-strong, never forced LTR', () => {
    renderMonth([CASES.arabic]);
    const label = chip().getAttribute('aria-label') ?? '';
    expect(label).toContain(`${FSI}مستشفى الملك فهد${PDI}`);
    expect(label).not.toContain('⁦');
  });

  it('gives the visible patient name its own direction, so it truncates at its own end', () => {
    renderMonth([CASES.named]);
    expect(within(chip()).getByText('Layla Haddad')).toHaveAttribute('dir', 'auto');
  });

  describe('in Arabic', () => {
    afterEach(() => {
      window.localStorage.clear();
      setFormatLocale('en');
    });

    it('joins the label with the Arabic comma, not a Latin one', async () => {
      await loadCatalogue('ar');
      setPreference('locale', 'ar');
      renderMonth([CASES.named]);
      const label = chip().getAttribute('aria-label') ?? '';
      expect(label).toContain(`${FSI}Layla Haddad${PDI}، ${FSI}Riyadh North${PDI}، `);
      expect(label).not.toContain(', ');
    });
  });
});
