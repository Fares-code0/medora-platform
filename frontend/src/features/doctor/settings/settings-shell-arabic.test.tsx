import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { envelope, pageOf, stubApi } from '@/test/api-stub';

import { SettingsPage } from './pages/SettingsPage';

/**
 * The Settings shell in Arabic — the page heading, its caption and back link,
 * the section rail (group headings and every section name) and the open
 * section's own heading. The Notifications section inside it was translated
 * first; the frame around it stayed English until this.
 */

vi.mock('./service', async () => {
  const { httpSettingsService } = await import('./http/http-settings-service');
  return { settingsService: httpSettingsService };
});

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u-ar', name: 'Amelia Chen', email: 'doctor@medora.health' } }),
  useDoctorProfile: () => ({ profile: { fullName: 'Amelia Chen' } }),
  useToast: () => ({ toast: () => undefined }),
}));

const ROUTES = {
  'GET /me/account': () =>
    envelope({
      email: 'doctor@medora.health',
      username: null,
      phone: '+20 100 000 0000',
      passwordUpdatedAt: '2026-10-04T15:52:32.384Z',
      twoFactorEnabled: false,
      emailVerified: true,
    }),
  'GET /me/sessions': () => envelope([]),
  'GET /me/devices': () => envelope([]),
  'GET /me/login-history': () => pageOf([]),
  'GET /me/activity': () => pageOf([]),
  'GET /me/settings': () =>
    envelope({
      updatedAt: '2026-10-20T08:00:00.000Z',
      privacy: { dataSharing: false, analytics: true, cookies: true, aiDataUsage: false },
      integrations: [],
    }),
};

function renderInArabic(section = 'privacy') {
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
  stubApi(ROUTES);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/doctor/settings/${section}`]}>
          <Routes>
            <Route path="/doctor/settings/:section" element={<SettingsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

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

describe('the Settings shell in Arabic', () => {
  it('titles the page, its caption and its back link in Arabic', async () => {
    renderInArabic();
    expect(await screen.findByRole('heading', { level: 1, name: 'الإعدادات' })).toBeInTheDocument();
    expect(screen.getByText('أدِر ملفك الشخصي وحسابك وتفضيلات مساحة العمل.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /العودة إلى النظرة العامة/ })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
  });

  it('names the rail groups and every section in Arabic, with no English left in the rail', async () => {
    renderInArabic();
    const rail = await screen.findByRole('navigation', { name: 'الإعدادات' });
    for (const group of ['الحساب', 'مساحة العمل', 'النظام']) {
      expect(within(rail).getAllByText(group).length).toBeGreaterThan(0);
    }
    for (const name of ['الملف الشخصي', 'الأمان', 'الخصوصية', 'الإشعارات', 'المظهر', 'سجل النشاط']) {
      expect(within(rail).getByRole('link', { name: new RegExp(name) })).toBeInTheDocument();
    }
    expect(rail).not.toHaveTextContent(/Profile|Security|Privacy|Notifications|Workspace|System/);
    // The phone/tablet select names itself in Arabic too.
    expect(screen.getByRole('combobox', { name: 'قسم الإعدادات' })).toBeInTheDocument();
  });

  it("heads the open section with its Arabic name and description", async () => {
    renderInArabic('privacy');
    expect(await screen.findByRole('heading', { level: 2, name: 'الخصوصية' })).toBeInTheDocument();
    expect(screen.getByText('مشاركة البيانات والتحليلات وحقوقك في بياناتك.')).toBeInTheDocument();
  });
});
