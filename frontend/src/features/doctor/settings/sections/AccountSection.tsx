import { useEffect, useRef, useState } from 'react';

import { zodResolver } from '@hookform/resolvers/zod';
import { AtSign, CheckCircle2, KeyRound, Mail, Phone, UserRoundCog } from 'lucide-react';
import { useForm } from 'react-hook-form';

import { writeRefusal } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { Grid } from '@/components/layout';
import { PasswordStrengthMeter } from '@/components/patterns';
import { Button, Input, PasswordInput } from '@/components/ui';
import { translateIfKey, useT } from '@/i18n';
import { PASSWORD_MIN_LENGTH } from '@/utils/password';

import { useChangePasswordMutation, useSaveAccountMutation } from '../api/useSettingsQueries';
import { SettingsCard } from '../components/SettingsCard';
import { StickySaveBar } from '../components/StickySaveBar';
import { isPasswordLockout } from '../model/password-lockout';
import { CurrentPasswordError } from '../model/settings-service';
import type { SettingsDocument } from '../model/types';
import {
  FIELD_MAX_LENGTH,
  accountSchema,
  passwordSchema,
  type AccountFormValues,
  type PasswordFormValues,
} from '../schemas';
import { settingsService } from '../service';

/**
 * Account section — sign-in identity (email, username, phone) behind the
 * sticky save bar, plus a self-contained change-password form with a live
 * strength meter, show/hide toggles, full validation, and a success state.
 * The mock verifies the current password and surfaces a field-level error
 * when it is wrong.
 */
export function AccountSection({ document }: { document: SettingsDocument }) {
  return (
    <div className="flex flex-col gap-5">
      <AccountDetails document={document} />
      <PasswordChange />
    </div>
  );
}

function AccountDetails({ document }: { document: SettingsDocument }) {
  const t = useT();
  const { toast } = useToast();
  const saveAccount = useSaveAccountMutation();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<AccountFormValues>({
    resolver: zodResolver(accountSchema),
    defaultValues: {
      email: document.account.email,
      username: document.account.username,
      phone: document.account.phone,
    },
  });

  // Re-sync to the persisted account after a save (StrictMode-safe reset — see
  // ProfileSection). Guarded so it only fires when the saved data changes.
  const savedKey = JSON.stringify({
    email: document.account.email,
    username: document.account.username,
    phone: document.account.phone,
  });
  const lastSavedKey = useRef(savedKey);
  useEffect(() => {
    if (lastSavedKey.current !== savedKey) {
      lastSavedKey.current = savedKey;
      reset({
        email: document.account.email,
        username: document.account.username,
        phone: document.account.phone,
      });
    }
  }, [savedKey, document.account, reset]);

  const onSubmit = handleSubmit((values) => {
    saveAccount.mutate(values, {
      onSuccess: () => toast({ variant: 'success', title: t('settings.account.updated') }),
      onError: () =>
        toast({
          variant: 'error',
          title: t('settings.account.updateFailed'),
          description: t('settings.tryAgain'),
        }),
    });
  });

  return (
    <form onSubmit={(event) => void onSubmit(event)} noValidate>
      <SettingsCard
        title={t('settings.account.details')}
        description={t('settings.account.detailsBody')}
        icon={UserRoundCog}
      >
        <Grid columns={{ base: 1, md: 2 }} gap={4}>
          <Input
            label={t('common.email')}
            type="email"
            leadingIcon={Mail}
            required
            readOnly={!settingsService.capabilities.emailEditable}
            helperText={
              settingsService.capabilities.emailEditable
                ? undefined
                : t('settings.account.emailLocked')
            }
            error={translateIfKey(t, errors.email?.message)}
            {...register('email')}
          />
          <Input
            label={t('settings.account.username')}
            leadingIcon={AtSign}
            required
            error={translateIfKey(t, errors.username?.message, {
              count: FIELD_MAX_LENGTH.username,
            })}
            {...register('username')}
          />
          <Input
            label={t('signup.phone')}
            leadingIcon={Phone}
            required
            error={translateIfKey(t, errors.phone?.message, { count: FIELD_MAX_LENGTH.phone })}
            {...register('phone')}
          />
        </Grid>
      </SettingsCard>
      <StickySaveBar
        visible={isDirty}
        saving={saveAccount.isPending}
        onSave={() => void onSubmit()}
        onCancel={() => reset()}
      />
    </form>
  );
}

function PasswordChange() {
  const t = useT();
  const { toast } = useToast();
  const { logout } = useAuth();
  const changePassword = useChangePasswordMutation();
  const [succeeded, setSucceeded] = useState(false);
  // Set once the server has ended the session: nothing more is sent from
  // this form, and the session is ended here exactly once.
  const signingOut = useRef(false);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { current: '', next: '', confirm: '' },
  });

  const nextPassword = watch('next');

  const onSubmit = handleSubmit(async (values) => {
    // Enter can submit again before the button shows it is busy.
    if (signingOut.current || isSubmitting) return;
    setSucceeded(false);
    try {
      await changePassword.mutateAsync({ current: values.current, next: values.next });
      reset({ current: '', next: '', confirm: '' });
      setSucceeded(true);
      toast({ variant: 'success', title: t('settings.account.passwordChanged') });
    } catch (error) {
      if (error instanceof CurrentPasswordError) {
        setError('current', { message: 'settings.account.currentIncorrect' });
      } else if (isPasswordLockout(error)) {
        // The guess that reached the sign-in lockout, or any attempt while
        // the account is locked: the server has locked the account and ended
        // this session (owner decision D1). Say so, then sign out here too —
        // as after turning 2FA off — rather than "try again" on a session
        // that no longer exists.
        signingOut.current = true;
        reset({ current: '', next: '', confirm: '' });
        await logout();
        // After, not before: ending the session clears the toasts on screen,
        // and this one has to reach the sign-in page.
        toast({
          variant: 'error',
          title: t('settings.account.lockedOut'),
          description: t('settings.account.lockedOutBody'),
        });
      } else {
        toast({
          variant: 'error',
          title: t('settings.account.passwordFailed'),
          description: writeRefusal(error) ?? t('settings.tryAgain'),
        });
      }
    }
  });

  return (
    <form onSubmit={(event) => void onSubmit(event)} noValidate>
      <SettingsCard
        title={t('common.password')}
        description={t('settings.account.passwordBody')}
        icon={KeyRound}
      >
        {succeeded ? (
          <div className="mb-4 flex items-center gap-2 rounded-surface border border-success-subtle bg-success-subtle px-3 py-2 text-body-sm text-success">
            <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            {t('settings.account.passwordUpdated')}
          </div>
        ) : null}
        <div className="grid max-w-md grid-cols-1 gap-4">
          <PasswordInput
            label={t('settings.account.currentPassword')}
            autoComplete="current-password"
            error={translateIfKey(t, errors.current?.message)}
            {...register('current')}
          />
          <div>
            <PasswordInput
              label={t('reset.newPassword')}
              autoComplete="new-password"
              error={translateIfKey(t, errors.next?.message, { count: PASSWORD_MIN_LENGTH })}
              {...register('next')}
            />
            <PasswordStrengthMeter password={nextPassword} />
          </div>
          <PasswordInput
            label={t('settings.account.confirmPassword')}
            autoComplete="new-password"
            error={translateIfKey(t, errors.confirm?.message)}
            {...register('confirm')}
          />
          <div>
            <Button
              type="submit"
              loading={isSubmitting}
              className="h-auto min-h-8 max-w-full whitespace-normal"
            >
              {t('settings.account.updatePassword')}
            </Button>
          </div>
        </div>
      </SettingsCard>
    </form>
  );
}
