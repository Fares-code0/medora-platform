import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Providers from '@/app/providers';
import { LocaleProvider } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { setPreference } from '@/services/preferences';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';
import { AuthError } from '@/types/auth';

import LoginPage from './LoginPage';

/**
 * #404: a staff member refused for want of a second factor sets one up from
 * the sign-in page, without a session. The adapter is the real HTTP one over
 * the server's shapes (`backend/docs/STAFF_TWO_FACTOR.md`).
 */

vi.mock('../sign-in-enrolment-service', async () => {
  const { httpSignInEnrolmentService } = await import('@/api/endpoints/two-factor');
  return { signInEnrolmentService: httpSignInEnrolmentService };
});

const login = vi.fn<ReturnType<typeof Providers.useAuth>['login']>();
vi.mock('@/app/providers', async (importOriginal) => {
  const actual: typeof Providers = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({ login, sessionEnded: false, signOutUnconfirmed: false }),
  };
});

const SECRET = 'JBSWY3DPEHPK3PXP';
const TOKEN = 'enrolment.jwt.token';
const ENROLMENT = {
  secret: SECRET,
  otpauthUrl: `otpauth://totp/Medora:nurse?secret=${SECRET}`,
  recoveryCodes: ['a1b2c-3d4e5', 'f6g7h-8i9j0'],
  enrolmentToken: TOKEN,
};
const EMAIL = 'reception@clinic.test';
const PASSWORD = 'Correct-horse-1';

beforeEach(() => {
  login.mockRejectedValue(new AuthError('two_factor_required'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  login.mockReset();
  setPreference('locale', 'en');
  window.localStorage.clear();
  window.sessionStorage.clear();
});

type Routes = Record<string, (request: StubbedRequest) => unknown>;

/** Signs in, is refused, and asks to set two-factor up. */
async function startSetup(routes: Routes) {
  const api = stubApi(routes);
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    </LocaleProvider>,
  );
  await user.type(screen.getByLabelText('Email address'), EMAIL);
  await user.type(screen.getByLabelText('Password', { selector: 'input' }), PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  const offer = await screen.findByRole('alert');
  expect(offer).toHaveTextContent(/requires two-factor authentication\. Set it up to sign in/);
  await user.click(
    within(offer).getByRole('button', { name: 'Set up two-factor authentication' }),
  );
  return { api, user };
}

async function enterCode(user: ReturnType<typeof userEvent.setup>, code: string) {
  const cells = screen.getAllByRole('textbox');
  for (const [index, digit] of [...code].entries()) await user.type(cells[index]!, digit);
}

describe('setting up two-factor from a refused sign-in', () => {
  it('shows the key and the recovery codes, proves a code, then goes back to sign in', async () => {
    const written = vi.spyOn(Storage.prototype, 'setItem');
    const logged = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'debug')];
    const { api, user } = await startSetup({
      'POST /auth/2fa/setup': () => envelope(ENROLMENT),
      'POST /auth/2fa/enable': () => new Response(null, { status: 204 }),
    });

    const title = await screen.findByRole('heading', { name: 'Set up two-factor authentication' });
    // The step replaced the form: assistive technology starts at its title.
    expect(title).toHaveFocus();
    expect(screen.getByText(SECRET)).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('a1b2c-3d4e5')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open in an authenticator app/ })).toHaveAttribute(
      'href',
      ENROLMENT.otpauthUrl,
    );
    expect(screen.getByRole('group', { name: 'Enter the 6-digit code' })).toBeInTheDocument();

    await enterCode(user, '123456');

    expect(
      await screen.findByRole('heading', { name: 'Two-factor authentication on' }),
    ).toHaveFocus();
    // The code just proved is used up (#413), and the app may still show it.
    expect(
      screen.getByText(
        'Wait for the next code in your authenticator app, then sign in with your password and that code. Each code works only once.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(api.requests.map(({ path, body }) => [path, body])).toEqual([
      ['/auth/2fa/setup', { email: EMAIL, password: PASSWORD }],
      ['/auth/2fa/enable', { enrolmentToken: TOKEN, code: '123456' }],
    ]);

    await user.click(screen.getByRole('button', { name: 'Go to sign in' }));
    expect(screen.getByLabelText('Email address')).toHaveValue(EMAIL);
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();

    // None of it reached storage or the console.
    const kept = JSON.stringify([
      written.mock.calls,
      ...logged.map((spy) => spy.mock.calls),
      Object.values({ ...window.localStorage }),
      Object.values({ ...window.sessionStorage }),
    ]);
    for (const secret of [SECRET, TOKEN, 'a1b2c-3d4e5', PASSWORD]) expect(kept).not.toContain(secret);
  });

  it('keeps the key on the screen after a wrong code, and starts the code again', async () => {
    const { user } = await startSetup({
      'POST /auth/2fa/setup': () => envelope(ENROLMENT),
      'POST /auth/2fa/enable': () => json({ code: 'otp_invalid' }, 401),
    });
    await screen.findByText(SECRET);
    await enterCode(user, '000000');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code did not match or was already used. Wait for the next code in the app, then try again.',
    );
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    const cells = screen.getAllByRole('textbox');
    for (const cell of cells) expect(cell).toHaveValue('');
    expect(cells[0]).toHaveFocus();
  });

  it.each([
    [{ code: 'token_invalid' }, 401, /no longer valid\. Enter your password/],
    [{ code: 'conflict', detail: 'Server English' }, 409, /does not need to be set up here/],
  ])('goes back to the form when the setup cannot go on (%o)', async (body, status, message) => {
    const { user } = await startSetup({
      'POST /auth/2fa/setup': () => envelope(ENROLMENT),
      'POST /auth/2fa/enable': () => json(body, status),
    });
    await screen.findByText(SECRET);
    await enterCode(user, '123456');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.getByLabelText('Email address')).toHaveValue(EMAIL);
  });

  const CONTACT = 'This account requires two-factor authentication. Contact your administrator.';
  it.each([
    ['an administrator', { code: 'two_factor_required' }, 403, CONTACT],
    ['a server that does not offer it', { code: 'not_found' }, 404, CONTACT],
    ['a password changed since', { code: 'invalid_credentials' }, 401, /Incorrect email or password/],
    ['a throttled form', { code: 'rate_limited' }, 429, /Too many sign-in attempts/],
    // A patient, whom sign-in refuses again, or an account that has enrolled since.
    [
      'an account that cannot enrol here',
      { code: 'conflict' },
      409,
      'This account cannot set up two-factor authentication here. Try to sign in again. If that is refused, contact your administrator.',
    ],
    ['a server fault', { code: 'service_unavailable', ref: 'ERR-1' }, 503, /setup could not start/],
  ])('names the refusal for %s, and offers nothing more', async (_who, body, status, message) => {
    await startSetup({ 'POST /auth/2fa/setup': () => json(body, status) });
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Set up two-factor authentication' }),
      ).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('is in Arabic, with the key still left to right', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    stubApi({ 'POST /auth/2fa/setup': () => envelope(ENROLMENT) });
    const user = userEvent.setup();
    render(
      <LocaleProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </LocaleProvider>,
    );
    await user.type(screen.getByLabelText('البريد الإلكتروني'), EMAIL);
    await user.type(screen.getByLabelText('كلمة المرور', { selector: 'input' }), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }));
    await user.click(await screen.findByRole('button', { name: 'إعداد المصادقة الثنائية' }));
    expect(await screen.findByRole('heading', { name: 'إعداد المصادقة الثنائية' })).toBeVisible();
    expect(screen.getByText(SECRET)).toHaveAttribute('dir', 'ltr');
  });
});
