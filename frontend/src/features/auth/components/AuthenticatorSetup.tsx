import { useState } from 'react';

import { Button } from '@/components/ui';
import { useT } from '@/i18n';
import { isOtpauthUrl } from '@/utils/otpauth';

import { AuthCard } from './AuthCard';
import { AuthFormError } from './AuthFormError';
import { OtpInput } from './OtpInput';

/**
 * Add the key to an authenticator app, keep the recovery codes, and prove a
 * code from the app. Shared by the administrator invitation and by staff who
 * set up two-factor while signing in (#404).
 *
 * The key and the codes are shown once and live in memory only: never in
 * storage, in the address or in a log. The key is text and an `otpauth://`
 * link; no QR library is bundled.
 */
export interface AuthenticatorSetupProps {
  enrolment: {
    readonly secret: string;
    readonly otpauthUrl: string;
    readonly recoveryCodes: readonly string[];
  };
  submitLabel: string;
  /** Sends the code; the parent moves on once it resolves. */
  onSubmit: (code: string) => Promise<void>;
  /** What to say for a failure, or `null` when the parent leaves this step. */
  describeError: (error: unknown) => string | null;
}

export function AuthenticatorSetup({
  enrolment,
  submitLabel,
  onSubmit,
  describeError,
}: AuthenticatorSetupProps) {
  const t = useT();
  const [code, setCode] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failures, setFailures] = useState(0);

  async function submit(value: string): Promise<void> {
    setFormError(null);
    setSubmitting(true);
    try {
      await onSubmit(value);
    } catch (error) {
      setFormError(describeError(error));
      setCode('');
      setFailures((count) => count + 1);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthCard title={t('invitation.mfaTitle')} subtitle={t('invitation.mfaSubtitle')} focusTitle>
      <div className="flex flex-col gap-4">
        <div className="rounded-surface border border-border bg-surface-sunken p-4">
          <p className="text-caption font-semibold text-text-primary">
            {t('invitation.secretLabel')}
          </p>
          {/* `break-all` because a base32 secret has no spaces to wrap on
              and would otherwise force the card to scroll sideways. */}
          <p
            dir="ltr"
            className="mt-1 select-all break-all font-mono text-body-sm text-text-primary"
          >
            {enrolment.secret}
          </p>
          <p className="mt-3 text-caption text-text-secondary">{t('invitation.secretHelp')}</p>
          {isOtpauthUrl(enrolment.otpauthUrl) ? (
            <a
              href={enrolment.otpauthUrl}
              className="touch-target mt-2 inline-block text-body-sm text-primary underline"
            >
              {t('settings.twoFactor.openApp')}
            </a>
          ) : null}
        </div>

        <div className="rounded-surface border border-border p-4">
          <p className="text-caption font-semibold text-text-primary">
            {t('invitation.recoveryLabel')}
          </p>
          <p className="mt-1 text-caption text-text-secondary">{t('invitation.recoveryHelp')}</p>
          <ul
            dir="ltr"
            className="mt-2 grid grid-cols-2 gap-1 font-mono text-caption text-text-primary"
          >
            {enrolment.recoveryCodes.map((recoveryCode) => (
              <li key={recoveryCode} className="select-all">
                {recoveryCode}
              </li>
            ))}
          </ul>
        </div>

        <div>
          {/* Next to the cells: on a phone the top of this card is out of sight. */}
          <AuthFormError message={formError} />
          <p className="mb-2 text-body-sm text-text-secondary">{t('invitation.codeLabel')}</p>
          <OtpInput
            // Sending disables the cells, which drops the focus. A failure
            // starts them again, empty and with the focus in the first one.
            key={failures}
            value={code}
            onChange={setCode}
            onComplete={(value) => void submit(value)}
            disabled={submitting}
            invalid={formError !== null}
            // The key and the recovery codes come first; the title has the focus.
            autoFocus={failures > 0}
            aria-label={t('invitation.codeLabel')}
          />
        </div>

        <Button
          type="button"
          fullWidth
          loading={submitting}
          disabled={code.length !== 6}
          onClick={() => void submit(code)}
        >
          {submitLabel}
        </Button>
      </div>
    </AuthCard>
  );
}
