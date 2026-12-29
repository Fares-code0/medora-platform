import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, RouterProvider, Routes, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppProviders } from '@/app/providers';
import { loadCatalogue, setFormatLocale, withoutIsolates } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { AvailabilitySection } from './appointments/components/availability/AvailabilitySection';
import { validateWeek } from './appointments/model/availability';
import { bookingFailureFrom } from './appointments/model/booking';
import { NewAppointmentPage } from './appointments/pages/NewAppointmentPage';
import { alertDetail } from './dashboard/model/critical-alerts';
import { noShowRateStatistic, satisfactionSlices, trendSeries } from './dashboard/model/pulse';
import { MessagesPage } from './messaging/pages/MessagesPage';

/** The booking flow, working hours, messages and the Overview's labels in Arabic (WEB-05). */

const LOAD = { timeout: 10_000 };

beforeAll(async () => {
  await loadCatalogue('ar');
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  setPreference('locale', 'ar');
  setFormatLocale('ar');
});

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

function expectNoEnglish(texts: readonly string[]) {
  for (const text of texts) expect(screen.queryByText(text)).not.toBeInTheDocument();
}

describe('booking an appointment in Arabic', () => {
  it('names the page, its steps and the patient step, and keeps the MRN readable', async () => {
    const router = createMemoryRouter(
      [{ path: '/doctor/appointments/new', element: <NewAppointmentPage /> }],
      { initialEntries: ['/doctor/appointments/new'] },
    );
    render(
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    const patient = await screen.findByRole('radio', { name: /Khaled Nassar/ }, LOAD);
    const label = patient.closest('label')?.textContent ?? '';
    expect(withoutIsolates(label)).toContain('Khaled Nassar — رقم الملف 4411-27');
    // The hyphenated number is an isolated left-to-right run.
    expect(label).toContain('\u20664411-27\u2069');

    expect(screen.getByRole('heading', { level: 1, name: 'موعد جديد' })).toBeInTheDocument();
    const steps = screen.getByRole('navigation', { name: 'خطوات الحجز' });
    for (const name of [/المريض والطبيب/, /التاريخ والوقت/, /تفاصيل الزيارة/]) {
      expect(within(steps).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('complementary', { name: 'ملخص الحجز' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'متابعة' })).toBeInTheDocument();
    expectNoEnglish([
      'New appointment',
      'Patient & doctor',
      'Booking summary',
      'Not chosen yet',
      'Continue',
    ]);
  }, 20_000);

  it('explains a refusal in Arabic without softening it', () => {
    expect(bookingFailureFrom({ kind: 'network' }, null)).toEqual({
      kind: 'general',
      title: 'انقطع الاتصال',
      message:
        'لم نتمكن من التأكد مما إذا كان الموعد قد حُجز. لم تتغيّر بياناتك المُدخلة — إعادة محاولة هذا الحجز نفسه لن تُنشئ موعدًا ثانيًا.',
    });
  });
});

describe('working hours in Arabic', () => {
  it('names the editor, its days and its ranges', async () => {
    render(
      <MemoryRouter>
        <AppProviders>
          <AvailabilitySection />
        </AppProviders>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'الساعات الأسبوعية' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'الاثنين' })).toBeInTheDocument();
    expect(screen.getByLabelText('الاثنين: بداية فترة العمل 1')).toBeInTheDocument();
    expectNoEnglish(['Weekly hours', 'Monday', 'Working hours', 'Add window', 'Closed']);
  }, 20_000);

  it('words a rule the week breaks', () => {
    const errors = validateWeek({
      week: [{ weekday: 'Mon', open: true, windows: [], breaks: [] }],
      defaultDurationMin: 30,
      bufferMin: 0,
      clinicTimezone: null,
    });
    expect(errors.days.Mon).toEqual(['يحتاج اليوم المفتوح إلى فترة عمل واحدة على الأقل']);
  });
});

describe('messages in Arabic', () => {
  it('names the page, its folders and its search', async () => {
    render(
      <MemoryRouter initialEntries={['/doctor/messages']}>
        <AppProviders>
          <Routes>
            <Route path="/doctor/messages" element={<MessagesPage />} />
          </Routes>
        </AppProviders>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('list', { name: 'المحادثات: الوارد' }, LOAD)).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'الرسائل' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'البحث في المحادثات والرسائل' })).toBeVisible();
    expect(screen.getAllByText('المسودات').length).toBeGreaterThan(0);
    expect(screen.getByText('اختر محادثة')).toBeInTheDocument();
    expectNoEnglish(['Messages', 'Inbox', 'Drafts', 'New message', 'Select a conversation']);
  }, 20_000);
});

describe('the Overview’s built labels in Arabic', () => {
  it('words the no-show rate, the charts and an alert’s age', () => {
    expect(
      noShowRateStatistic({ noShows: 3, appointments: 72 }, { noShows: 2, appointments: 72 }),
    ).toMatchObject({
      label: 'نسبة عدم الحضور (30 يومًا)',
      caption: '3 من 72 موعدًا',
      delta: { label: '1.4 نقطة مئوية', comparison: 'مقارنةً بالفترة السابقة (30 يومًا)' },
    });
    expect(trendSeries([]).map((series) => series.name)).toEqual(['المكتملة', 'الملغاة']);
    expect(
      satisfactionSlices([
        { rating: 1, count: 1 },
        { rating: 5, count: 2 },
      ]).map((slice) => slice.label),
    ).toEqual(['5 نجوم', 'نجمة واحدة']);
    expect(
      alertDetail(
        'unreviewed-critical-lab',
        '2026-10-04T08:00:00Z',
        Date.parse('2026-10-04T11:00:00Z'),
      ),
    ).toBe('طُلب قبل 3 ساعات');
  });
});
