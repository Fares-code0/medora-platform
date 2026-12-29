import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { ReportsPage } from './pages/ReportsPage';

/** Reports & Analytics for an Arabic reader (WEB-05), over the demo service. */

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u-ar', name: 'Amelia Chen', email: 'a.chen@clinic.example' } }),
  useToast: () => ({ toast: () => undefined }),
}));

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
});

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

function renderPage(path = '/doctor/reports') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <ReportsPage />
        </MemoryRouter>
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

describe('Reports & Analytics in Arabic', () => {
  it('shows the page, its charts, insights and rails in Arabic', async () => {
    renderPage();

    expect(await screen.findByText('اتجاه الأداء', undefined, { timeout: 5000 })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'التقارير والتحليلات' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'نظرة عامة تنفيذية' })).toBeInTheDocument();
    expect(screen.getByText('أعلى عبء عمل')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'التقارير المحفوظة' })).toBeInTheDocument();
    for (const english of [
      'Reports & Analytics',
      'Performance trend',
      'Highest workload',
      'Saved reports',
      'Scheduled reports',
      'vs previous period',
      'Less',
    ]) {
      expect(screen.queryByText(english), english).not.toBeInTheDocument();
    }
  });

  it('translates the filter chips and options but keeps their values', async () => {
    renderPage('/doctor/reports?status=Completed&gender=female&medication=constructor');

    expect(await screen.findByText('الحالة: مكتمل')).toBeInTheDocument();
    expect(screen.getByText('الجنس: أنثى')).toBeInTheDocument();
    // A value the app does not know is shown as it is.
    expect(screen.getByText('الدواء: constructor')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^عوامل التصفية/ }));
    const drawer = screen.getByRole('dialog', { name: 'عوامل التصفية المتقدمة' });
    expect(within(drawer).getByRole('combobox', { name: 'الحالة' })).toHaveTextContent('مكتمل');
  });
});
