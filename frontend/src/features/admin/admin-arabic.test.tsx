import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCatalogue, LocaleProvider, setFormatLocale, translate } from '@/i18n';

import { roleName } from './access/role-name';
import { ACCOUNT_LABEL, ACCOUNT_LABEL_KEY, VERIFICATION_LABEL } from './doctors/doctors';
import { DoctorsSection } from './doctors/DoctorsSection';
import { deriveActionQueue } from './overview/overview';
import { STATUS_LABEL, STATUS_LABEL_KEY } from './patients/patients';
import {
  lockOf,
  PERMISSION_CAPABILITIES,
  PERMISSION_GROUP_LABEL_KEY,
  PERMISSION_GROUPS,
  PLATFORM_ROLE_LABEL,
  PLATFORM_ROLE_LABEL_KEY,
  PLATFORM_ROLES,
} from './permissions';
import { PHI_JUSTIFICATION_CATEGORIES, validateReason } from './phi/phi-access';
import { UsersPanel } from './sections/settings/AccessPanels';
import { AdminSettingsSection } from './sections/settings/AdminSettingsSection';
import { PermissionMatrixPanel } from './sections/settings/PermissionMatrixPanel';
import { useAdminSearchIndex } from './useAdminSearchIndex';

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', email: 'admin@medora.health' } }),
  useCan: () => () => true,
  useToast: () => ({ toast: () => undefined }),
}));

/** The administration area in Arabic, and the labels it keeps in both forms (WEB-05). */

beforeAll(() => loadCatalogue('ar'));

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  setFormatLocale('en');
  window.localStorage.clear();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
});

function renderArabic(element: React.ReactElement) {
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
  const router = createMemoryRouter([{ path: '/', element }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

describe('administration in Arabic', () => {
  it('renders the doctors list', async () => {
    renderArabic(<DoctorsSection />);

    const table = await screen.findByRole('table', { name: 'الأطباء على المنصة' });
    expect(within(table).getByRole('columnheader', { name: /التخصص/ })).toBeInTheDocument();
    expect(within(table).getAllByText('موثّق').length).toBeGreaterThan(0);
    expect(screen.getByRole('tab', { name: /بانتظار التحقق/ })).toBeInTheDocument();
    for (const english of ['Specialty', 'Verified', 'Pending verification', 'Invite doctor']) {
      expect(screen.queryByText(english)).not.toBeInTheDocument();
    }
  });

  it('renders the permission matrix and its roles', async () => {
    renderArabic(<PermissionMatrixPanel />);

    const table = await screen.findByRole('table');
    expect(within(table).getByText('وصف الأدوية')).toBeInTheDocument();
    expect(
      within(table).getByRole('switch', {
        name: 'وصف الأدوية، الدور: الصيدلية — مقفلة على الإيقاف. يقتصر وصف الأدوية على الممارسين المخوّلين بالوصف.',
      }),
    ).toBeDisabled();
    expect(await screen.findByText('لا أدوار مخصّصة بعد.')).toBeInTheDocument();
    for (const english of ['Prescribe', 'Capability', 'Administrator', 'Clinical data', 'Roles']) {
      expect(screen.queryByText(english)).not.toBeInTheDocument();
    }
  });

  it('names the connected settings panels in the menu', async () => {
    renderArabic(<AdminSettingsSection />);

    const menu = await screen.findByRole('navigation', { name: 'أقسام إعدادات المنصة' });
    for (const label of ['المستخدمون والصلاحيات', 'الأدوار والصلاحيات']) {
      expect(within(menu).getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(within(menu).getByText('الوصول والأمان')).toBeInTheDocument();
    expect(screen.queryByText('Back to Overview')).not.toBeInTheDocument();
  });

  it('finds the connected panels and the account pages in search', () => {
    window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAdminSearchIndex(), {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <LocaleProvider>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </LocaleProvider>
      ),
    });
    const ids = (term: string) => result.current.search(term).map((entry) => entry.id);
    expect(ids('المستخدمون')).toContain('set-users');
    expect(ids('الأدوار')).toContain('set-roles');
    expect(ids('ملفي الشخصي')).toContain('nav-profile');
    expect(ids('الحساب')).toEqual(['nav-preferences', 'nav-profile']);
  });

  it('renders the users panel', async () => {
    renderArabic(<UsersPanel />);

    expect(await screen.findByRole('button', { name: 'دعوة عضو في الطاقم' })).toBeInTheDocument();
    expect((await screen.findAllByText(/آخر نشاط/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Users & Permissions')).not.toBeInTheDocument();
    expect(screen.queryByText(/last active/)).not.toBeInTheDocument();
  });

  it('words the helpers that run outside React in the active language', () => {
    setFormatLocale('ar');
    expect(VERIFICATION_LABEL.verified).toBe('موثّق');
    expect(validateReason('').message).toBe('يجب كتابة السبب.');
    expect(deriveActionQueue([], [], [], 0)[1]?.label).toBe('تراخيص تنتهي خلال أقل من 30 يومًا');
  });
});

describe('labels kept in both forms render the same English', () => {
  const en = (key: Parameters<typeof translate>[1]) => translate('en', key);

  it('permission catalogue', () => {
    for (const capability of PERMISSION_CAPABILITIES) {
      expect(en(capability.labelKey)).toBe(capability.label);
      expect(en(capability.descriptionKey)).toBe(capability.description);
      expect(capability.lockReasonKey && en(capability.lockReasonKey)).toBe(capability.lockReason);
      for (const role of PLATFORM_ROLES) {
        const lock = lockOf(capability.id, role);
        if (lock !== null) expect(en(lock.reasonKey)).toBe(lock.reason);
      }
    }
    for (const group of PERMISSION_GROUPS) expect(en(PERMISSION_GROUP_LABEL_KEY[group])).toBe(group);
    for (const role of PLATFORM_ROLES) {
      expect(en(PLATFORM_ROLE_LABEL_KEY[role])).toBe(PLATFORM_ROLE_LABEL[role]);
    }
  });

  it('PHI categories, patient status and account status', () => {
    for (const entry of PHI_JUSTIFICATION_CATEGORIES) {
      expect(en(entry.labelKey)).toBe(entry.label);
      expect(en(entry.descriptionKey)).toBe(entry.description);
    }
    for (const status of ['active', 'inactive', 'locked'] as const) {
      expect(en(STATUS_LABEL_KEY[status])).toBe(STATUS_LABEL[status]);
    }
    for (const status of ['active', 'suspended', 'vacation'] as const) {
      expect(en(ACCOUNT_LABEL_KEY[status])).toBe(ACCOUNT_LABEL[status]);
    }
  });
});

describe('roleName', () => {
  const t = (key: Parameters<typeof translate>[1]) => translate('ar', key);

  it('translates a role the app knows, and keeps any other server name', () => {
    expect(roleName(t, 'doctor', 'Doctor')).toBe('طبيب');
    expect(roleName(t, 'patient')).toBe('مريض');
    expect(roleName(t, 'doctor', 'Physician')).toBe('Physician');
    expect(roleName(t, 'ward-clerk', 'Ward clerk')).toBe('Ward clerk');
    expect(roleName(t, 'ward-clerk')).toBeUndefined();
  });
});
