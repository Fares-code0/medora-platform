import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { LocaleProvider, loadCatalogue, setFormatLocale, translate, type Locale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { CalendarAppointmentCard } from '../components/calendar/CalendarAppointmentCard';
import { CalendarDateNavigator } from '../components/calendar/CalendarDateNavigator';
import { CalendarMonthView } from '../components/calendar/CalendarMonthView';
import type { Appointment } from '../model/types';
import { appointmentService } from '../service';

import { AppointmentsPage } from './AppointmentsPage';

/**
 * The appointment book outside English (QA, localization follow-ups).
 *
 * Headless QA in Arabic found the page's own chrome left in English — the
 * heading, the view tabs, the KPI labels, the search placeholder (clipped at
 * its start in RTL, "ch patient, MRN…") — and the month view's "+N more".
 * These are catalogue messages now; the patient's name, the MRN and the
 * appointment ID are data and stay as the server sent them.
 */

const LOAD = { timeout: 10_000 };
const LOCALES: readonly Locale[] = ['en', 'ar', 'fr', 'fa', 'tr'];

beforeAll(async () => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
  for (const locale of LOCALES) await loadCatalogue(locale);
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  setFormatLocale('en');
});

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'APT-3001',
    patient: {
      id: 'PT-1004',
      name: 'Omar Farouk',
      mrn: '4472-90',
      phone: '+20 101 662 7408',
      age: 60,
      gender: 'male',
    },
    dateTime: '2099-10-09T08:00:00.000Z',
    durationMin: 30,
    visitType: 'Medication review',
    department: 'Cardiology',
    doctor: 'Dr. Amelia Chen',
    status: 'pending',
    priority: 'normal',
    isNewPatient: false,
    isFollowUp: false,
    reason: 'Routine review',
    notes: null,
    allowedActions: ['approve', 'reject'],
    ...overrides,
  };
}

describe('the appointments page in Arabic', () => {
  it('names the page, its views, its summary and its search in Arabic', async () => {
    setPreference('locale', 'ar');
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    render(
      <MemoryRouter initialEntries={['/doctor/appointments']}>
        <AppProviders>
          <Routes>
            <Route path="/doctor/appointments" element={<AppointmentsPage />} />
          </Routes>
        </AppProviders>
      </MemoryRouter>,
    );

    // Data stays as sent.
    expect(await screen.findByText('Omar Farouk', undefined, LOAD)).toBeInTheDocument();

    expect(screen.getByRole('heading', { level: 1, name: 'المواعيد' })).toBeInTheDocument();
    const views = screen.getByRole('tablist', { name: 'عرض المواعيد' });
    for (const name of ['قائمة', 'يوم', 'أسبوع', 'شهر']) {
      expect(within(views).getByRole('tab', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('searchbox', { name: 'البحث في المواعيد' })).toHaveAttribute(
      'placeholder',
      'ابحث بالمريض أو رقم الملف أو الموعد أو الهاتف…',
    );
    for (const label of ['اليوم', 'القادمة', 'بانتظار الموافقة', 'المُعاد جدولتها']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getByRole('button', { name: 'موعد جديد' })).toBeInTheDocument();

    for (const english of [
      'Appointments',
      'List',
      'Day',
      'Week',
      'Month',
      'Upcoming',
      'Pending approval',
      'New appointment',
      'Filters',
    ]) {
      expect(screen.queryByText(english, { exact: true })).not.toBeInTheDocument();
    }
  }, 20_000);
});

describe('the month view in five languages', () => {
  const DAY = '2099-10-14';
  // Five visits on one day: three chips, then "+2 more".
  const crowded = Array.from({ length: 5 }, (_, index) =>
    appointment({
      id: `APT-40${String(index)}`,
      dateTime: `${DAY}T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
    }),
  );

  const MORE: Readonly<Record<Locale, string>> = {
    en: '+2 more',
    ar: '+2 أخرى',
    fr: '+2 autres',
    fa: '+2 مورد دیگر',
    tr: '+2 tane daha',
  };

  it.each(LOCALES)('counts the overflow in %s, with the count inside the message', (locale) => {
    setPreference('locale', locale);
    render(
      <LocaleProvider>
        <CalendarMonthView
          date={DAY}
          appointments={crowded}
          onOpen={() => undefined}
          onOpenDay={() => undefined}
          timeZone="UTC"
        />
      </LocaleProvider>,
    );

    expect(screen.getByRole('button', { name: MORE[locale] })).toBeInTheDocument();
    // The weekday headings come from the language's own formatter.
    if (locale !== 'en') expect(screen.queryByText('Mon', { exact: true })).not.toBeInTheDocument();
    else expect(screen.getByText('Mon', { exact: true })).toBeInTheDocument();
  });

  it('picks the plural form by the language, not by appending an "s"', () => {
    expect(translate('en', 'appointments.calendar.more', { count: 1 })).toBe('+1 more');
    expect(translate('ar', 'appointments.calendar.more', { count: 1 })).toBe('+1 آخر');
    expect(translate('ar', 'appointments.calendar.more', { count: 5 })).toBe('+5 أخرى');
    expect(translate('fr', 'appointments.calendar.more', { count: 1 })).toBe('+1 autre');
    expect(translate('fr', 'appointments.calendar.more', { count: 4 })).toBe('+4 autres');
  });
});

describe('the Hospital Overview speaks of the hospital, in five languages', () => {
  const PULSE: Readonly<Record<Locale, string>> = {
    en: 'Hospital pulse',
    ar: 'نبض المستشفى',
    fr: 'Pouls de l’hôpital',
    fa: 'نبض بیمارستان',
    tr: 'Hastane nabzı',
  };
  const OCCUPANCY: Readonly<Record<Locale, string>> = {
    en: 'Hospital occupancy',
    ar: 'إشغال المستشفى',
    fr: 'Taux d’occupation de l’hôpital',
    fa: 'اشغال بیمارستان',
    tr: 'Hastane doluluğu',
  };

  it.each(LOCALES)('names the pulse and occupancy widgets in %s', (locale) => {
    expect(translate(locale, 'admin.clinic.pulse')).toBe(PULSE[locale]);
    expect(translate(locale, 'admin.clinic.occupancy')).toBe(OCCUPANCY[locale]);
  });

  it('describes the page as the hospital’s activity, not the clinic’s', () => {
    const description = translate('en', 'admin.section.clinic.description');
    expect(description).toMatch(/hospital/);
    expect(description).not.toMatch(/clinic/i);
  });
});

describe('the week range in the language’s own punctuation', () => {
  // 2026-12-02 is a Wednesday; its Monday-first week is 30 Nov – 6 Dec 2026.
  const RANGE: Readonly<Record<Locale, string>> = {
    en: 'Nov 30 – Dec 6, 2026',
    ar: '30 نوفمبر – 6 ديسمبر 2026',
    fr: '30 nov. – 6 déc. 2026',
    fa: '30 نوامبر تا 6 دسامبر 2026',
    tr: '30 Kas – 6 Ara 2026',
  };

  it.each(LOCALES)('labels the week in %s with no Latin comma outside English', (locale) => {
    setPreference('locale', locale);
    render(
      <LocaleProvider>
        <CalendarDateNavigator view="week" date="2026-12-02" onDateChange={() => undefined} />
      </LocaleProvider>,
    );
    // Intl may separate the range with thin or no-break spaces; `\s` matches both.
    const label = screen.getByText((_, el) => el?.getAttribute('aria-live') === 'polite');
    expect(label.textContent?.replace(/\s+/g, ' ')).toBe(RANGE[locale]);
    if (locale === 'ar' || locale === 'fa') expect(label.textContent).not.toContain(',');
  });
});

describe('the day/week card’s time line', () => {
  it.each(['ar', 'fa'] as const)(
    'keeps only the clock digits monospaced in %s, with the duration in the normal face',
    (locale) => {
      setPreference('locale', locale);
      const { container } = render(
        <LocaleProvider>
          <CalendarAppointmentCard
            appointment={appointment()}
            density="full"
            onOpen={() => undefined}
            timeZone="UTC"
          />
        </LocaleProvider>,
      );
      const line = container.querySelector('[data-time-line]');
      expect(line).not.toBeNull();
      // One line that truncates rather than wraps, not itself monospaced.
      expect(line?.className).toContain('truncate');
      expect(line?.className).toContain('whitespace-nowrap');
      expect(line?.className).not.toContain('font-mono');
      const time = line?.querySelector('[data-time]');
      expect(time?.className).toContain('font-mono');
      expect(time?.textContent).toBe('08:00');
      // The duration words are outside the monospaced run.
      expect(line?.textContent).toMatch(locale === 'ar' ? /لمدة 30 دقيقة/ : /به مدت 30 دقیقه/);
      expect(time?.textContent).not.toMatch(/\p{Script=Arabic}/u);
      // The visit type keeps its own width; the badge wraps beneath it.
      const visitType = container.querySelector('[data-visit-type]');
      expect(visitType?.className).toContain('shrink-0');
      expect(visitType?.parentElement?.className).toContain('flex-wrap');
    },
  );
});
