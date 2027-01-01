import { useState } from 'react';

import { zodResolver } from '@hookform/resolvers/zod';
import { Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import { useAuth } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Button, Checkbox, Input, PasswordInput } from '@/components/ui';
import { env } from '@/configs/env';
import { translateIfKey, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';
import { isAuthError, type AuthErrorCode, type SignInEnrolment } from '@/types/auth';

import { AuthCard, AuthenticatorSetup, AuthFormError } from '../components';
import { DemoAccessPanel } from '../dev/DemoAccessPanel';
import { authErrorKey, unsupportedRoleKey } from '../error-message';
import { demoAccounts, MOCK_PASSWORD } from '../mock/users';
import { loginSchema, type LoginValues } from '../schemas/login';
import { signInEnrolmentService } from '../sign-in-enrolment-service';

import { resolveDestination } from './resolveDestination';

/**
 * The sign-in refusals with a message of their own (FE-10 finding F34).
 * `email_unverified` and `otp_required` are not here: they navigate to the
 * step that resolves them. Anything else is the generic message.
 */
const LOGIN_ERROR_MESSAGE: Partial<Record<AuthErrorCode, MessageKey>> = {
  invalid_credentials: 'login.error.invalid',
  account_inactive: 'login.error.inactive',
  two_factor_required: 'login.error.twoFactorRequired',
  rate_limited: 'login.error.rateLimited',
};

/**
 * Setting up two-factor after sign-in was refused for want of it (#404).
 * Everything here is in memory only: the key, the recovery codes and the
 * enrolment token are never put in storage, in the address or in a log, and
 * they are gone when the step ends or the page is left.
 */
type Step = 'sign-in' | 'offered' | SignInEnrolment | 'enrolled';

export default function LoginPage() {
  const t = useT();
  const { login, sessionEnded, previousUserId, signOutUnconfirmed } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('sign-in');
  const [settingUp, setSettingUp] = useState(false);
  // The seeded credentials only exist behind the mock adapter — against a
  // real backend the hint advertises accounts that do not exist.
  const [hintOpen, setHintOpen] = useState(env.enableMocks);

  const {
    register,
    handleSubmit,
    resetField,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '', rememberMe: false },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    setStep('sign-in');
    try {
      // The destination follows the role of the session that was actually
      // established. It used to be looked up in the mock's seed list,
      // which returns nothing for any real account.
      const signedIn = await login(values.email, values.password, {
        rememberMe: values.rememberMe,
      });
      // A returnTo is honoured only for the account it was captured for.
      navigate(
        resolveDestination(params.get('returnTo'), signedIn?.role, {
          userId: signedIn?.id,
          previousUserId,
        }),
        { replace: true },
      );
    } catch (error) {
      // Before the coded refusals: it is an `AuthError` too, and its code
      // would otherwise read as a wrong password (DEC-013).
      const unsupported = unsupportedRoleKey(error);
      if (unsupported !== undefined) {
        setFormError(t(unsupported));
        return;
      }
      if (isAuthError(error)) {
        if (error.code === 'email_unverified') {
          navigate(routes.verifyEmail);
          return;
        }
        if (error.code === 'otp_required') {
          navigate(routes.verifyOtp);
          return;
        }
        if (error.code === 'two_factor_required') {
          setStep('offered');
          return;
        }
      }
      // A suspended clinician, a privileged account without its second
      // factor, and a throttled form each need to be told which one it
      // is: "something went wrong, try again" sends the first two back
      // to retry what will never work and the third into a longer lockout.
      setFormError(t(authErrorKey(error, LOGIN_ERROR_MESSAGE, 'login.error.generic')));
    }
  });

  // The server knows whether this account may enrol here; sign-in's refusal
  // does not say. The password is the one still in the form.
  const setUpTwoFactor = handleSubmit(async (values) => {
    setSettingUp(true);
    try {
      const enrolment = await signInEnrolmentService.setup(values.email, values.password);
      resetField('password');
      setStep(enrolment);
    } catch (error) {
      setStep('sign-in');
      if (isApiError(error) && error.kind === 'conflict') {
        // One answer for two cases: it has enrolled since, and can sign in, or
        // it is a patient's, whom sign-in will refuse again.
        setFormError(t('login.twoFactor.notHere'));
      } else if (isApiError(error) && error.kind === 'not_found') {
        // This server does not enrol anyone at sign-in.
        setFormError(t('login.error.twoFactorRequired'));
      } else {
        setFormError(t(authErrorKey(error, LOGIN_ERROR_MESSAGE, 'settings.twoFactor.error.setup')));
      }
    } finally {
      setSettingUp(false);
    }
  });

  /** Back to the form, which still holds the email address. */
  const startAgain = (message: string | null) => {
    setStep('sign-in');
    setFormError(message);
  };

  if (step === 'enrolled') {
    return (
      <AuthCard title={t('settings.security.twoFactorOn')} surface="card" focusTitle>
        <Alert variant="success" title={t('login.twoFactor.done')} />
        <div className="mt-6">
          <Button type="button" size="lg" fullWidth onClick={() => startAgain(null)}>
            {t('invitation.successCta')}
          </Button>
        </div>
      </AuthCard>
    );
  }
  if (typeof step === 'object') {
    return (
      <AuthenticatorSetup
        enrolment={step}
        submitLabel={t('settings.twoFactor.turnOn')}
        onSubmit={async (code) => {
          await signInEnrolmentService.enable(step.enrolmentToken, code);
          setStep('enrolled');
        }}
        describeError={(error) => {
          // It expired, or was started again in another window.
          if (isAuthError(error) && error.code === 'token_invalid') {
            startAgain(t('login.twoFactor.expired'));
            return null;
          }
          // Already on: an earlier code was accepted and its answer was lost.
          if (isApiError(error) && error.kind === 'conflict') {
            startAgain(t('login.twoFactor.notNeeded'));
            return null;
          }
          return t(
            authErrorKey(
              error,
              { otp_invalid: 'settings.twoFactor.error.codeMismatch' },
              'login.twoFactor.unconfirmed',
            ),
          );
        }}
      />
    );
  }

  return (
    <AuthCard
      surface="card"
      title={t('login.title')}
      subtitle={t('login.subtitle')}
      footer={
        <p className="text-center text-body-sm text-text-secondary">
          {t('login.noAccount')}{' '}
          <Link to={routes.signup} className="font-semibold text-primary hover:underline">
            {t('login.signupLink')}
          </Link>
        </p>
      }
    >
      {/* The constant compiles this branch, and the mock accounts it lists,
          out of a production build (RM M40.4, scripts/mock-boundary.ts);
          `hintOpen` alone is runtime state the bundler cannot fold. */}
      {import.meta.env.MEDORA_MOCKS_STRIPPED !== true && hintOpen ? (
        <div className="mb-5">
          <Alert variant="info" title={t('login.demoTitle')} onDismiss={() => setHintOpen(false)}>
            <p className="mb-1">{t('login.demoBody')}</p>
            {/* Latin-only credentials; see `AuthFooter` for why `dir` is
                pinned rather than inherited. */}
            <ul dir="ltr" className="font-mono text-caption break-words">
              {demoAccounts.map((a) => (
                <li key={a.email} className="mb-1 last:mb-0">
                  {t(a.labelKey)}: {a.email}
                  {/* Only the two accounts whose sign-in is deliberately
                      suspended carry a note. `font-sans` because it is
                      prose inside a monospaced list of addresses. */}
                  {a.noteKey === undefined ? null : (
                    <span className="block font-sans text-text-secondary">{t(a.noteKey)}</span>
                  )}
                </li>
              ))}
              <li>{t('login.demoPassword', { password: MOCK_PASSWORD })}</li>
            </ul>
          </Alert>
        </div>
      ) : null}

      {sessionEnded && formError === null ? (
        <div className="mb-4">
          <Alert variant="info" title={t('login.sessionEnded')} />
        </div>
      ) : null}

      {signOutUnconfirmed ? (
        <div className="mb-4">
          <Alert variant="warning" title={t('login.signOutUnconfirmed.title')}>
            {t('login.signOutUnconfirmed.body')}
          </Alert>
        </div>
      ) : null}

      <AuthFormError message={formError} />
      {step === 'offered' ? (
        <div className="mb-4">
          <Alert
            variant="error"
            title={t('login.twoFactor.required')}
            actions={
              <Button
                type="button"
                size="sm"
                loading={settingUp}
                onClick={() => void setUpTwoFactor()}
              >
                {t('invitation.mfaTitle')}
              </Button>
            }
          />
        </div>
      ) : null}

      <form onSubmit={(e) => void onSubmit(e)} noValidate className="flex flex-col gap-4">
        <Input
          size="lg"
          label={t('common.email')}
          type="email"
          autoComplete="email"
          autoFocus
          leadingIcon={Mail}
          placeholder={t('common.emailPlaceholder')}
          error={translateIfKey(t, errors.email?.message)}
          {...register('email')}
        />
        <PasswordInput
          size="lg"
          label={t('common.password')}
          autoComplete="current-password"
          error={translateIfKey(t, errors.password?.message)}
          {...register('password')}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox label={t('login.remember')} {...register('rememberMe')} />
          <Link
            to={routes.forgotPassword}
            className="touch-target text-body-sm font-medium text-primary [--touch-y:13px] hover:underline"
          >
            {t('login.forgot')}
          </Link>
        </div>
        <Button type="submit" size="lg" fullWidth loading={isSubmitting && !settingUp} disabled={settingUp}>
          {t('login.submit')}
        </Button>
      </form>

      {/* Development only. `import.meta.env.DEV` is `false` in every build
          Vite produces, so this branch and the module behind it are gone
          from a production bundle — see `dev/DemoAccessPanel.tsx`. */}
      {import.meta.env.DEV ? (
        <DemoAccessPanel
          onSignedIn={(user) =>
            navigate(
              resolveDestination(params.get('returnTo'), user.role, {
                userId: user.id,
                previousUserId,
              }),
              { replace: true },
            )
          }
        />
      ) : null}
    </AuthCard>
  );
}
