import { render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, setFormatLocale } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';

import { MOCK_APPOINTMENTS } from '../model/mock-data';
import type { Appointment } from '../model/types';

import { buildAppointmentColumns } from './appointment-table-columns';
import { AppointmentPatientCell } from './AppointmentCells';

/**
 * "30 min" and "61 · M" start with a digit. While they were English inside an
 * RTL page, the bidi algorithm reordered them to "min 30" and "M · 61", so
 * each was pinned left-to-right (NEW-32, pass 8). They are catalogue messages
 * now: Arabic reads «30 دقيقة» and «61 سنة · ذكر», whose first strong
 * character is Arabic, so the line takes the page's own direction and needs
 * no pin. English is unchanged. jsdom has no bidi layout, so the text and the
 * absence of a forced direction are what is asserted.
 */

const SEED = MOCK_APPOINTMENTS[0];
if (SEED === undefined) throw new Error('appointment seed is empty');
const APPOINTMENT: Appointment = SEED;

beforeAll(async () => {
  await loadCatalogue('ar');
});

afterEach(() => {
  setFormatLocale('en');
  window.localStorage.clear();
});

function durationCell() {
  const column = buildAppointmentColumns({ onOpenDetails: vi.fn(), onAction: vi.fn() }).find(
    (c) => c.id === 'duration',
  );
  if (column === undefined) throw new Error('no duration column');
  return render(<>{column.cell(APPOINTMENT)}</>);
}

function renderPatientCell() {
  return render(
    <LocaleProvider>
      <AppointmentPatientCell appointment={APPOINTMENT} />
    </LocaleProvider>,
  );
}

describe('appointments — number-led values', () => {
  it('reads the duration as "N min" in English', () => {
    const { container } = durationCell();
    expect(container.textContent).toBe(`${String(APPOINTMENT.durationMin)} min`);
  });

  it('reads the duration in Arabic words, with no left-to-right pin', () => {
    setFormatLocale('ar');
    const { container } = durationCell();
    expect(container.textContent).toBe(`${String(APPOINTMENT.durationMin)} دقيقة`);
    expect(container.querySelector('[dir="ltr"]')).toBeNull();
  });

  it('reads the age · sex line in English as before', () => {
    const { container } = renderPatientCell();
    expect(container.textContent).toContain(
      `${String(APPOINTMENT.patient.age)} · ${APPOINTMENT.patient.gender === 'female' ? 'F' : 'M'}`,
    );
  });

  it('reads the age · sex line in Arabic words, with no left-to-right pin', () => {
    window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
    const { container } = renderPatientCell();
    const sex = APPOINTMENT.patient.gender === 'female' ? 'أنثى' : 'ذكر';
    expect(container.textContent).toContain(`${String(APPOINTMENT.patient.age)} سنة · ${sex}`);
    expect(container.querySelector('[dir="ltr"]')).toBeNull();
  });
});
