import { useState } from 'react';

import { Database, Download, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';

import { useAuth, useDoctorProfile, useToast } from '@/app/providers';
import { Button, ConfirmationDialog, Switch } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { useSettingsQuery, useUpdatePrivacyMutation } from '../api/useSettingsQueries';
import { SettingsCard } from '../components/SettingsCard';
import { SettingsRow, SettingsRowList } from '../components/SettingsRow';
import { StickySaveBar } from '../components/StickySaveBar';
import { useEditableSection } from '../hooks/useEditableSection';
import { SettingsConflictError } from '../model/settings-service';
import type { PrivacySettings, SettingsDocument } from '../model/types';
import { settingsService } from '../service';

/**
 * Privacy section — data-sharing toggles behind the sticky save bar, plus
 * the data-rights actions: a client-side "download my data" export and a
 * gated "delete account" confirmation. Deletion is UI-only in the mock; the
 * dialog states the consequence and the demo surfaces that no data is
 * actually removed. Live, the consents are the server's (RM M22, `PATCH
 * /me/settings/privacy`), and the danger zone is absent: no route deletes an
 * account (`capabilities.accountDeletion`).
 *
 * A save that the server refuses as stale (409 — the settings changed in
 * another tab or device since this one read them) is said as such and the
 * document reloaded, so the switches show what is actually stored before
 * the doctor decides again.
 */

const TOGGLES: readonly {
  key: keyof PrivacySettings;
  titleKey: MessageKey;
  descriptionKey: MessageKey;
}[] = [
  {
    key: 'dataSharing',
    titleKey: 'settings.privacy.sharing',
    descriptionKey: 'settings.privacy.sharingBody',
  },
  {
    key: 'analytics',
    titleKey: 'settings.privacy.analytics',
    descriptionKey: 'settings.privacy.analyticsBody',
  },
  {
    key: 'cookies',
    titleKey: 'settings.privacy.cookies',
    descriptionKey: 'settings.privacy.cookiesBody',
  },
  {
    key: 'aiDataUsage',
    titleKey: 'settings.privacy.ai',
    descriptionKey: 'settings.privacy.aiBody',
  },
];

export function PrivacySection({ document }: { document: SettingsDocument }) {
  const t = useT();
  const { toast } = useToast();
  const { user } = useAuth();
  const { profile } = useDoctorProfile();
  const updatePrivacy = useUpdatePrivacyMutation();
  const settingsQuery = useSettingsQuery();
  const refetchSettings = settingsQuery.refetch;
  const { draft, setDraft, patch, dirty, reset } = useEditableSection<PrivacySettings>(
    document.privacy,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = () => {
    updatePrivacy.mutate(draft, {
      onSuccess: () => toast({ variant: 'success', title: t('settings.privacy.saved') }),
      onError: (error) => {
        if (error instanceof SettingsConflictError) {
          toast({
            variant: 'error',
            title: t('settings.privacy.conflict'),
            description: t('settings.privacy.conflictBody'),
          });
          // Re-read, then show what is stored. The draft must be replaced
          // explicitly: when the stored consents equal the ones this screen
          // loaded, the document does not change and the draft would keep
          // the unsaved edit — under a toast saying it shows what is stored.
          void refetchSettings().then((result) => {
            if (result.data) setDraft(result.data.privacy);
          });
          return;
        }
        toast({
          variant: 'error',
          title: t('settings.couldNotSave'),
          description: t('settings.tryAgain'),
        });
      },
    });
  };

  const downloadData = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      account: { id: user?.id ?? 'anonymous', email: document.account.email },
      profile,
      privacy: document.privacy,
      workflow: document.workflow,
      integrations: document.integrations,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement('a');
    anchor.href = url;
    anchor.download = 'medora-my-data.json';
    anchor.click();
    URL.revokeObjectURL(url);
    toast({
      variant: 'success',
      title: t('settings.privacy.exportStarted'),
      description: 'medora-my-data.json',
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <SettingsCard
          title={t('settings.privacy.title')}
          description={t('settings.privacy.description')}
          icon={ShieldCheck}
        >
          <SettingsRowList>
            {TOGGLES.map((toggle) => (
              <SettingsRow
                key={toggle.key}
                title={t(toggle.titleKey)}
                description={t(toggle.descriptionKey)}
                control={
                  <Switch
                    aria-label={t(toggle.titleKey)}
                    checked={draft[toggle.key]}
                    onCheckedChange={(checked) => patch({ [toggle.key]: checked })}
                  />
                }
              />
            ))}
          </SettingsRowList>
        </SettingsCard>
        <StickySaveBar
          visible={dirty}
          saving={updatePrivacy.isPending}
          onSave={save}
          onCancel={reset}
        />
      </form>

      <SettingsCard
        title={t('settings.privacy.yourData')}
        description={t('settings.privacy.yourDataBody')}
        icon={Database}
      >
        <SettingsRow
          title={t('settings.privacy.downloadData')}
          description={t('settings.privacy.downloadDataBody')}
          control={
            <Button variant="secondary" size="sm" leadingIcon={Download} onClick={downloadData}>
              {t('settings.privacy.download')}
            </Button>
          }
        />
      </SettingsCard>

      {/* Danger zone — demo only: no route deletes an account. */}
      {settingsService.capabilities.accountDeletion ? (
        <div className="rounded-surface border border-error-subtle bg-error-subtle/40 p-5">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-surface bg-error-subtle text-error"
            >
              <TriangleAlert className="h-4 w-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-h5 font-semibold text-text-primary">
                {t('settings.privacy.delete')}
              </h2>
              <p className="mt-0.5 max-w-prose text-body-sm text-text-secondary">
                {t('settings.privacy.deleteBody')}
              </p>
              <div className="mt-3">
                <Button
                  variant="destructive"
                  size="sm"
                  leadingIcon={Trash2}
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('settings.privacy.deleteMine')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmationDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          toast({
            variant: 'info',
            title: t('settings.privacy.deleteDisabled'),
            description: t('settings.privacy.deleteDisabledBody'),
          });
        }}
        title={t('settings.privacy.deleteConfirm')}
        description={t('settings.privacy.deleteConfirmBody')}
        confirmLabel={t('settings.privacy.delete')}
      />
    </div>
  );
}
