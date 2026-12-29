import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Users } from 'lucide-react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, loadCatalogue, setFormatLocale, translate, type TranslateFn } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { InsightsPanel } from './components/InsightsPanel';
import { KpiRow } from './components/KpiRow';
import { chartLabel } from './model/labels';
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

describe('the labels a report is sent with, in Arabic', () => {
  const t: TranslateFn = (key, params) => translate('ar', key, params);

  it('names the KPIs by id, and keeps the name of one it does not know', () => {
    const base = { value: 1, format: 'number', deltaPercent: 0, tone: 'info', icon: Users, spark: [] } as const;
    render(
      <LocaleProvider>
        <KpiRow
          kpis={[
            { ...base, id: 'patients', label: 'Patients' },
            { ...base, id: 'lab-orders', label: 'Lab orders' },
            { ...base, id: 'growth', label: 'Growth' },
            { ...base, id: 'constructor', label: 'Referrals' },
          ]}
        />
      </LocaleProvider>,
    );
    for (const label of ['المرضى', 'طلبات المختبر', 'النمو', 'Referrals']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText('Lab orders')).not.toBeInTheDocument();
  });

  it('translates fixed chart labels, not the names of data', () => {
    expect(chartLabel(t, 'Mon')).toBe('الاثنين');
    expect(chartLabel(t, 'processing')).toBe('قيد المعالجة');
    expect(chartLabel(t, 'Medication review')).toBe('مراجعة الأدوية');
    expect(chartLabel(t, 'Internal Medicine')).toBe('Internal Medicine');
    expect(chartLabel(t, 'constructor')).toBe('constructor');
  });

  it('lets a sentence the server wrote set its own direction', () => {
    render(
      <LocaleProvider>
        <InsightsPanel
          insights={[
            { id: 'i', kind: 'busiest', title: 'Busiest day', detail: 'Wed had 9 visits.', trend: null, tone: 'info' },
          ]}
        />
      </LocaleProvider>,
    );
    expect(screen.getByText('Wed had 9 visits.')).toHaveAttribute('dir', 'auto');
  });
});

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
      'Patients',
      'Appointments',
      'Mon',
      'Completed',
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
