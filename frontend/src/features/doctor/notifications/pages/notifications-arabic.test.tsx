import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, useLocale } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { envelope, pageOf, stubApi } from '@/test/api-stub';

import type * as Capabilities from '../model/capabilities';

import { NotificationsPage } from './NotificationsPage';

/**
 * The Notifications page in Arabic. Before this, the view names (Inbox,
 * Unread…), the summary line, the group headings and every drawer were
 * English literals, and the summary's "3 this week" — English laid into a
 * right-to-left line — read as "this week 3". Each part is now one Arabic
 * message with the count where Arabic puts it («هذا الأسبوع: 3»), and the
 * page follows a language change without a reload.
 */

vi.mock('../model/capabilities', async (importOriginal) => {
  const actual: typeof Capabilities = await importOriginal();
  return { ...actual, notificationCapabilities: actual.HTTP_NOTIFICATION_CAPABILITIES };
});

vi.mock('../service', async () => {
  const { httpNotificationService } = await import('../http/http-notification-service');
  return { notificationService: httpNotificationService };
});

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Amelia Chen', email: 'doctor@medora.health' } }),
  useToast: () => ({ toast: () => undefined }),
}));

function daysAgo(days: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

function row(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title,
    body: `${title} — details`,
    category: 'laboratory',
    priority: 'normal',
    kind: 'alert',
    sender: 'Laboratory',
    readAt: null,
    archived: false,
    favorite: false,
    pinned: false,
    createdAt: daysAgo(0),
    related: {
      patientId: null,
      recordId: null,
      labOrderId: null,
      prescriptionId: null,
      appointmentId: null,
    },
    ...overrides,
  };
}

const ROWS = [
  row('ntf-1', 'Critical result: Hemoglobin', { priority: 'critical' }),
  row('ntf-2', 'Refill approved', { readAt: daysAgo(1), createdAt: daysAgo(1) }),
];

function SwitchToEnglish() {
  const { setLocale } = useLocale();
  return (
    <button type="button" onClick={() => setLocale('en')}>
      switch-to-english
    </button>
  );
}

function renderInArabic() {
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
  stubApi({
    // Status-aware, as the server is: archived rows are their own list.
    'GET /notifications': (request: { query: URLSearchParams }) =>
      pageOf(request.query.get('status') === 'archived' ? [] : ROWS),
    'GET /notifications/badge-counts': () => envelope({ notifications: 1, messages: 0 }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/doctor/notifications']}>
          <NotificationsPage />
          <SwitchToEnglish />
        </MemoryRouter>
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

const ENGLISH_CHROME = [
  'Inbox',
  'Unread',
  'Read',
  'Starred',
  'Archived',
  'All categories',
  'Newest first',
  'Pinned',
  'Today',
  'Yesterday',
  'Earlier this week',
  'Older',
];

beforeAll(async () => {
  await loadCatalogue('ar');
});

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('the Notifications page in Arabic', () => {
  it('lays the document out right-to-left', async () => {
    renderInArabic();
    // Generous, as the views suite's: the first render lazy-loads the service.
    await screen.findByText('Critical result: Hemoglobin', undefined, { timeout: 5000 });
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
    expect(document.documentElement).toHaveAttribute('lang', 'ar');
  });

  it('names every view, group and toolbar choice in Arabic, with no English chrome left', async () => {
    renderInArabic();
    // Generous, as the views suite's: the first render lazy-loads the service.
    await screen.findByText('Critical result: Hemoglobin', undefined, { timeout: 5000 });

    const views = screen.getByRole('navigation', { name: 'طرق عرض الإشعارات' });
    for (const name of ['الوارد', 'غير مقروءة', 'مقروءة', 'المميّزة بنجمة', 'المؤرشفة']) {
      expect(within(views).getByRole('button', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    expect(screen.getByRole('heading', { name: 'اليوم' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'أمس' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /الفئة/ })).toHaveTextContent('كل الفئات');

    // The notification titles are data and stay as the server sent them;
    // only the interface around them is asserted.
    for (const english of ENGLISH_CHROME) {
      expect(screen.queryByText(english, { exact: true })).not.toBeInTheDocument();
    }
  });

  it('words the summary in Arabic order — label, then count — never "this week 3"', async () => {
    renderInArabic();
    // Generous, as the views suite's: the first render lazy-loads the service.
    await screen.findByText('Critical result: Hemoglobin', undefined, { timeout: 5000 });

    const header = screen.getByRole('heading', { level: 1 }).closest('header');
    expect(header).not.toBeNull();
    const summary = within(header!);
    await waitFor(() => expect(header).toHaveTextContent(/:/));
    expect(summary.getByText('غير مقروءة: 1')).toBeInTheDocument();
    expect(summary.getByText('حرجة: 1')).toBeInTheDocument();
    expect(summary.getByText('اليوم: 1')).toBeInTheDocument();
    expect(summary.getByText('هذا الأسبوع: 2')).toBeInTheDocument();
    expect(header).not.toHaveTextContent(/this week|today|unread|critical/i);
  });

  it('follows a language change in place, without a reload', async () => {
    renderInArabic();
    // Generous, as the views suite's: the first render lazy-loads the service.
    await screen.findByText('Critical result: Hemoglobin', undefined, { timeout: 5000 });
    expect(screen.getByRole('button', { name: /^الوارد/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'switch-to-english' }));

    await waitFor(() => expect(document.documentElement).toHaveAttribute('dir', 'ltr'));
    expect(screen.getByRole('button', { name: /^Inbox/ })).toBeInTheDocument();
    expect(screen.getByText('1 unread')).toBeInTheDocument();
    expect(screen.getByText('Critical result: Hemoglobin')).toBeInTheDocument();
  });
});
