import type { ReactElement } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_RELEASE_CHANNEL, APP_RELEASE_DATE } from '@/constants';
import {
  LocaleProvider,
  formatDateWith,
  isMessageKey,
  setFormatLocale,
  translate,
  translateIfKey,
} from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';

import { TwoFactorDisableDialog } from './components/TwoFactorDialogs';
import { SEED_SETTINGS } from './model/mock-data';
import type { SettingsDocument } from './model/types';
import { FIELD_MAX_LENGTH, accountSchema, passwordSchema, profileSchema } from './schemas';
import { AboutSection } from './sections/AboutSection';
import { AccountSection } from './sections/AccountSection';
import { PrivacySection } from './sections/PrivacySection';
import { SecuritySection } from './sections/SecuritySection';

/** The open sections of Settings in Arabic (WEB-05); the frame around them is
 *  `settings-shell-arabic.test.tsx`. */

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u-ar' }, logout: () => Promise.resolve() }),
  useDoctorProfile: () => ({ profile: { fullName: 'Amelia Chen' } }),
  useToast: () => ({ toast: () => undefined }),
}));

const settings: SettingsDocument = {
  ...SEED_SETTINGS,
  security: {
    ...SEED_SETTINGS.security,
    loginHistory: [
      {
        id: 'l-1',
        at: '2026-10-04T15:52:32.384Z',
        device: 'Unknown device',
        location: 'Location unknown',
        status: 'failed',
      },
    ],
  },
};

function renderInArabic(ui: ReactElement) {
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
  return render(
    <LocaleProvider>
      <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
    </LocaleProvider>,
  );
}

beforeAll(async () => {
  // jsdom has no dialog methods.
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
  await loadCatalogue('ar');
});
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

describe('Settings sections in Arabic', () => {
  it('shows Security, with the unnamed device and location translated', () => {
    const { container } = renderInArabic(<SecuritySection document={settings} />);
    expect(screen.getByRole('switch', { name: 'المصادقة الثنائية' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'الجلسات النشطة' })).toBeInTheDocument();
    expect(screen.getByText('محاولة تسجيل دخول فاشلة')).toBeInTheDocument();
    expect(screen.getByText('جهاز غير معروف · الموقع غير معروف')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(
      /Two-factor|Active sessions|Trusted devices|Failed sign-in|Unknown device|Location unknown|Added|Started/,
    );
  });

  it('keeps the irreversible-action warning on the delete-account zone', () => {
    const { container } = renderInArabic(<PrivacySection document={settings} />);
    expect(
      screen.getByText('إزالة حسابك وكل البيانات المرتبطة به نهائيًا. لا يمكن التراجع عن ذلك.'),
    ).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/Delete|undone|Data sharing|Download/);
  });

  it('says what turning two-factor off does', () => {
    renderInArabic(
      <TwoFactorDisableDialog open onClose={() => undefined} onDisabled={() => undefined} />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('ستقل حماية حسابك');
    expect(dialog).toHaveTextContent('بما في ذلك هذا الجهاز');
    expect(dialog).not.toHaveTextContent(/Turn off|Keep it on|password/i);
  });

  it('translates the validation messages the schemas carry as keys', async () => {
    renderInArabic(<AccountSection document={settings} />);
    fireEvent.click(screen.getByRole('button', { name: 'تحديث كلمة المرور' }));
    expect(await screen.findByText('أدخل كلمة المرور الحالية')).toBeInTheDocument();
    expect(screen.getByText('أعد إدخال كلمة المرور الجديدة')).toBeInTheDocument();
  });

  it('shows About with the release month in Arabic', () => {
    const { container } = renderInArabic(<AboutSection />);
    expect(screen.getByRole('heading', { name: 'حول ميدورا' })).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/About|Released|July|Demo environment|Legal/);
  });
});

describe('Settings copy in English', () => {
  it('renders the release constants exactly', () => {
    expect(translate('en', 'settings.about.channel')).toBe(APP_RELEASE_CHANNEL);
    setFormatLocale('en');
    expect(
      formatDateWith(new Date(`1 ${APP_RELEASE_DATE}`), { month: 'long', year: 'numeric' }),
    ).toBe(APP_RELEASE_DATE);
  });

  it('gives every schema refusal as a key, and says the length limit as before', () => {
    const long = 'x'.repeat(700);
    const issues = [
      ...(accountSchema.safeParse({ email: 'x', username: long, phone: long }).error?.issues ?? []),
      ...(passwordSchema.safeParse({ current: '', next: '', confirm: '' }).error?.issues ?? []),
      ...(profileSchema.safeParse({
        photo: null,
        languages: Array<string>(20).fill('x'),
        fullName: long,
        title: long,
        specialty: long,
        licenseNumber: long,
        employeeId: long,
        department: long,
        hospital: long,
        yearsOfExperience: 'x',
        biography: long,
        education: Array<string>(20).fill('x'),
        certifications: Array<string>(20).fill('x'),
        skills: Array<string>(20).fill('x'),
        linkedinUrl: 'x',
        websiteUrl: 'x',
        emergencyContactName: long,
        emergencyContactPhone: long,
        contactEmail: 'x',
        contactPhone: long,
        officeLocation: long,
        officeHours: long,
      }).error?.issues ?? []),
    ];
    expect(issues.length).toBeGreaterThan(25);
    expect(issues.map((issue) => issue.message).filter((m) => !isMessageKey(m))).toEqual([]);

    const username = accountSchema.shape.username.safeParse(long).error?.issues[0]?.message;
    expect(
      translateIfKey((key, params) => translate('en', key, params), username, {
        count: FIELD_MAX_LENGTH.username,
      }),
    ).toBe('String must contain at most 30 character(s)');
  });
});
