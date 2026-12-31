import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Laptop,
  LogOut,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { type LucideIcon } from 'lucide-react';

import { twoFactorKeys } from '@/api/endpoints/two-factor';
import { writeRefusal } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { Badge, Button, ConfirmationDialog, Switch } from '@/components/ui';
import { useT, type MessageKey, type TranslateFn } from '@/i18n';

import {
  useRemoveTrustedDeviceMutation,
  useRevokeOtherSessionsMutation,
  useRevokeSessionMutation,
  useUpdateSecurityMutation,
} from '../api/useSettingsQueries';
import { SettingsCard } from '../components/SettingsCard';
import { SettingsRow } from '../components/SettingsRow';
import {
  TwoFactorDisableDialog,
  TwoFactorEnrolDialog,
  TwoFactorReenrollDialog,
} from '../components/TwoFactorDialogs';
import { formatDate, formatDateTime, selectSecurityPosture } from '../model/selectors';
import {
  UNKNOWN_DEVICE,
  UNKNOWN_LOCATION,
  type SettingsDocument,
  type TrustedDevice,
} from '../model/types';
import { settingsService } from '../service';

const PLATFORM_ICON: Record<TrustedDevice['platform'], LucideIcon> = {
  windows: Monitor,
  mac: Laptop,
  ios: Smartphone,
  android: Smartphone,
  desktop: Monitor,
  mobile: Smartphone,
  tablet: Smartphone,
};

const POSTURE_STYLE: Record<
  ReturnType<typeof selectSecurityPosture>['level'],
  { chip: string; icon: LucideIcon }
> = {
  strong: { chip: 'bg-success-subtle text-success', icon: ShieldCheck },
  good: { chip: 'bg-info-subtle text-info', icon: ShieldCheck },
  'at-risk': { chip: 'bg-error-subtle text-error', icon: ShieldAlert },
};

const deviceName = (t: TranslateFn, device: string): string =>
  device === UNKNOWN_DEVICE ? t('settings.security.unknownDevice') : device;

const locationName = (t: TranslateFn, location: string): string =>
  location === UNKNOWN_LOCATION ? t('settings.security.unknownLocation') : location;

export function SecuritySection({ document }: { document: SettingsDocument }) {
  const { toast } = useToast();
  const t = useT();
  const { logout } = useAuth();
  const queryClient = useQueryClient();
  const updateSecurity = useUpdateSecurityMutation();
  const revokeSession = useRevokeSessionMutation();
  const revokeOthers = useRevokeOtherSessionsMutation();
  const removeDevice = useRemoveTrustedDeviceMutation();

  const [confirmDisable2fa, setConfirmDisable2fa] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [reenrolling, setReenrolling] = useState(false);
  // Live, two-factor is switched through the server's enrolment flow.
  const enrolment = settingsService.capabilities.twoFactorEnrolment;
  const [confirmLogoutOthers, setConfirmLogoutOthers] = useState(false);

  const { security, account } = document;
  const posture = selectSecurityPosture(security, account.passwordUpdatedAt);
  const postureStyle = POSTURE_STYLE[posture.level];
  const PostureIcon = postureStyle.icon;
  const otherSessions = security.activeSessions.filter((session) => !session.current).length;
  // Known only from `GET /me/2fa` (R2), which shipped with re-enrolment (R4):
  // a count is what says this server can replace the authenticator.
  const recoveryCodes = security.recoveryCodesRemaining;
  const showRecovery = enrolment && security.twoFactorEnabled && recoveryCodes !== null;

  // A session or device that may keep its access must not look dealt with.
  // Not "was not revoked": the re-read after a successful revoke can fail too.
  const failed = (title: MessageKey) => (error: Error) =>
    toast({
      variant: 'error',
      title: t(title),
      description: writeRefusal(error) ?? t('settings.security.failedRetry'),
    });

  // Per row: `mutation.isPending` knows only the last one pressed.
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set());
  const run = (id: string, action: Promise<unknown>, title: MessageKey) => {
    setWorking((ids) => new Set(ids).add(id));
    void action
      .catch(failed(title))
      .finally(() => setWorking((ids) => new Set([...ids].filter((other) => other !== id))));
  };

  const setTwoFactor = (enabled: boolean) => {
    updateSecurity.mutate(
      { twoFactorEnabled: enabled },
      {
        onSuccess: () =>
          toast({
            variant: 'success',
            title: enabled
              ? t('settings.security.twoFactorOn')
              : t('settings.security.twoFactorOff'),
          }),
      },
    );
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Security status */}
      <div className="rounded-surface border border-border bg-surface p-5">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-surface ${postureStyle.chip}`}
          >
            <PostureIcon className="h-5 w-5" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <h2 className="text-h5 font-semibold text-text-primary">{t(posture.headlineKey)}</h2>
            <ul className="mt-2 flex flex-col gap-1.5">
              {posture.items.map((item) => (
                <li key={item.labelKey} className="flex items-center gap-2 text-body-sm">
                  {item.ok ? (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-success"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      className="h-4 w-4 shrink-0 text-text-disabled"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  <span className={item.ok ? 'text-text-secondary' : 'text-text-primary'}>
                    {t(item.labelKey)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Two-factor authentication */}
      <SettingsCard
        title={t('settings.security.twoFactor')}
        description={t('settings.security.twoFactorBody')}
        icon={ShieldCheck}
      >
        <SettingsRow
          title={t('settings.security.app')}
          description={
            security.twoFactorEnabled ? t('settings.security.appOn') : t('settings.security.appOff')
          }
          control={
            <Switch
              aria-label={t('settings.security.twoFactor')}
              checked={security.twoFactorEnabled}
              onCheckedChange={(checked) => {
                if (enrolment) {
                  if (checked) setEnrolling(true);
                  else setDisabling(true);
                  return;
                }
                if (checked) setTwoFactor(true);
                else setConfirmDisable2fa(true);
              }}
            />
          }
        />
        {showRecovery ? (
          <>
            <SettingsRow
              title={t('invitation.recoveryLabel')}
              description={t(recoveryCodesDescription(recoveryCodes))}
              control={
                <Badge
                  variant={
                    recoveryCodes === 0 ? 'error' : recoveryCodes <= 2 ? 'warning' : 'neutral'
                  }
                >
                  {t('settings.security.codesLeft', { count: recoveryCodes })}
                </Badge>
              }
            />
            <SettingsRow
              title={t('settings.security.replaceApp')}
              description={t('settings.security.replaceAppBody')}
              control={
                <Button variant="secondary" size="sm" onClick={() => setReenrolling(true)}>
                  {t('settings.security.replace')}
                </Button>
              }
            />
          </>
        ) : null}
      </SettingsCard>

      {/* Trusted devices */}
      <SettingsCard
        title={t('settings.security.devices')}
        description={t('settings.security.devicesBody')}
        icon={Laptop}
        flush
      >
        <ul className="divide-y divide-border px-5">
          {security.trustedDevices.map((device) => {
            const Icon = PLATFORM_ICON[device.platform];
            return (
              <li key={device.id} className="flex items-center gap-3 py-3.5">
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-surface bg-surface-sunken text-text-secondary"
                >
                  <Icon className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-body-sm font-medium text-text-primary">{device.name}</p>
                  <p className="text-caption text-text-tertiary">
                    {t('settings.security.deviceDates', {
                      added: formatDate(device.addedAt),
                      seen: formatDate(device.lastSeenAt),
                    })}
                  </p>
                </div>
                {device.current ? (
                  <Badge variant="success" dot>
                    {t('settings.security.current')}
                  </Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={working.has(device.id)}
                    onClick={() =>
                      run(
                        device.id,
                        removeDevice.mutateAsync(device.id),
                        'settings.security.deviceNotRemoved',
                      )
                    }
                  >
                    {t('ui.remove')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </SettingsCard>

      {/* Active sessions */}
      <SettingsCard
        title={t('settings.security.sessions')}
        description={t('settings.security.sessionsBody')}
        icon={Monitor}
        action={
          otherSessions > 0 ? (
            <Button
              variant="destructive-secondary"
              size="sm"
              leadingIcon={LogOut}
              onClick={() => setConfirmLogoutOthers(true)}
            >
              {t('settings.security.signOutOthers')}
            </Button>
          ) : undefined
        }
        flush
      >
        <ul className="divide-y divide-border px-5">
          {security.activeSessions.map((session) => {
            const Icon = /iphone|ios|android|app/i.test(session.browser) ? Smartphone : Monitor;
            return (
              <li key={session.id} className="flex items-center gap-3 py-3.5">
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-surface bg-surface-sunken text-text-secondary"
                >
                  <Icon className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-body-sm font-medium text-text-primary">
                    {deviceName(t, session.device)}
                    {session.current ? (
                      <Badge variant="success" dot>
                        {t('settings.security.thisDevice')}
                      </Badge>
                    ) : null}
                  </p>
                  <p className="text-caption text-text-tertiary">
                    {session.browser} · {locationName(t, session.location)} · {session.ipAddress}
                  </p>
                  <p className="text-caption text-text-tertiary">
                    {t('settings.security.started', { date: formatDateTime(session.startedAt) })}
                  </p>
                </div>
                {!session.current ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={working.has(session.id)}
                    onClick={() =>
                      run(
                        session.id,
                        revokeSession.mutateAsync(session.id),
                        'settings.security.sessionNotRevoked',
                      )
                    }
                  >
                    {t('settings.security.revoke')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </SettingsCard>

      {/* Login history */}
      <SettingsCard
        title={t('settings.security.history')}
        description={t('settings.security.historyBody')}
        icon={Monitor}
        flush
      >
        <ul className="divide-y divide-border px-5">
          {security.loginHistory.map((event) => (
            <li key={event.id} className="flex items-center gap-3 py-3">
              {event.status === 'success' ? (
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-success"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <XCircle
                  className="h-4 w-4 shrink-0 text-error"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-body-sm text-text-primary">
                  {event.status === 'success'
                    ? t('settings.security.signInOk')
                    : t('settings.security.signInFailed')}
                </p>
                <p className="text-caption text-text-tertiary">
                  {deviceName(t, event.device)} · {locationName(t, event.location)}
                </p>
              </div>
              <time className="shrink-0 text-caption text-text-tertiary">
                {formatDateTime(event.at)}
              </time>
            </li>
          ))}
        </ul>
      </SettingsCard>

      <ConfirmationDialog
        open={confirmDisable2fa}
        onClose={() => setConfirmDisable2fa(false)}
        onConfirm={() => {
          setConfirmDisable2fa(false);
          setTwoFactor(false);
        }}
        title={t('settings.twoFactor.disable.title')}
        description={t('settings.security.disableBody')}
        confirmLabel={t('settings.twoFactor.turnOff')}
      />

      <TwoFactorEnrolDialog
        open={enrolling}
        onClose={() => setEnrolling(false)}
        onEnabled={() => {
          toast({ variant: 'success', title: t('settings.security.twoFactorOn') });
          // The days-left notice in the shell goes with it.
          void queryClient.invalidateQueries({ queryKey: twoFactorKeys.all });
        }}
        onSignedOut={() => void logout()}
      />
      <TwoFactorDisableDialog
        open={disabling}
        onClose={() => setDisabling(false)}
        onDisabled={() => {
          // The server has already ended this session (see TwoFactorDialogs).
          // The toast follows the sign-out, which clears those on screen.
          void (async () => {
            await logout();
            toast({
              variant: 'success',
              title: t('settings.security.twoFactorOff'),
              description: t('settings.security.signedOutEverywhere'),
            });
          })();
        }}
        onSignedOut={() => void logout()}
      />

      <TwoFactorReenrollDialog
        open={reenrolling}
        onClose={() => setReenrolling(false)}
        onReplaced={() =>
          toast({
            variant: 'success',
            title: t('settings.security.replaced'),
            description: t('settings.security.replacedBody'),
          })
        }
        onSignedOut={() => void logout()}
      />

      <ConfirmationDialog
        open={confirmLogoutOthers}
        onClose={() => setConfirmLogoutOthers(false)}
        tone="primary"
        onConfirm={() => {
          setConfirmLogoutOthers(false);
          revokeOthers.mutate(undefined, {
            onSuccess: () =>
              toast({ variant: 'success', title: t('settings.security.othersSignedOut') }),
            onError: failed('settings.security.othersNotRevoked'),
          });
        }}
        title={t('settings.security.othersConfirm')}
        description={t('settings.security.othersConfirmBody')}
        confirmLabel={t('settings.security.signOutOthers')}
      />
    </div>
  );
}

/**
 * The server issues new recovery codes only with a new authenticator — no
 * route regenerates them alone — so running low points at re-enrolment.
 */
function recoveryCodesDescription(remaining: number): MessageKey {
  if (remaining === 0) {
    return 'settings.security.codesNone';
  }
  if (remaining <= 2) {
    return 'settings.security.codesLow';
  }
  return 'settings.security.codesOk';
}
