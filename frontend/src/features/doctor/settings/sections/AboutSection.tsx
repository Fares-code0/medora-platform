import { useState } from 'react';

import { Copy, FileText, Info, LifeBuoy, Mail, MessageCircleQuestion, Scale } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Badge, Button, LinkButton, Modal } from '@/components/ui';
import { APP_RELEASE_CHANNEL, APP_RELEASE_DATE, APP_VERSION } from '@/constants';
import { formatDateWith, useT } from '@/i18n';
import { copyText } from '@/utils/clipboard';

import { SettingsCard } from '../components/SettingsCard';
import { SettingsRow, SettingsRowList } from '../components/SettingsRow';

/**
 * About section — version and build identity, help & support entry points,
 * and the legal documents. Everything works against the demo environment:
 * diagnostics copy to the clipboard, support routes through mail links, and
 * the legal documents open in-app.
 */

const LEGAL_DOCUMENTS = {
  terms: {
    titleKey: 'settings.about.terms.title',
    bodyKey: 'settings.about.terms.body',
  },
  privacy: {
    titleKey: 'settings.about.privacy.title',
    bodyKey: 'settings.about.privacy.body',
  },
} as const;

type LegalDocument = keyof typeof LEGAL_DOCUMENTS;

export function AboutSection() {
  const t = useT();
  const { toast } = useToast();
  const [openDocument, setOpenDocument] = useState<LegalDocument | null>(null);

  // The constant is an English month and year ("July 2026").
  const releaseDate = formatDateWith(new Date(`1 ${APP_RELEASE_DATE}`), {
    month: 'long',
    year: 'numeric',
  });

  // English in every locale: the support team reads it.
  const copyDiagnostics = () => {
    const diagnostics = [
      `Medora ${APP_VERSION} · ${APP_RELEASE_CHANNEL}`,
      `Released ${APP_RELEASE_DATE}`,
      `User agent: ${navigator.userAgent}`,
      `Viewport: ${String(window.innerWidth)}×${String(window.innerHeight)}`,
      `Language: ${navigator.language}`,
    ].join('\n');
    void copyText(diagnostics).then(
      () =>
        toast({
          variant: 'success',
          title: t('settings.about.copied'),
          description: t('settings.about.copiedBody'),
        }),
      () => toast({ variant: 'error', title: t('settings.about.copyFailed') }),
    );
  };

  const doc = openDocument ? LEGAL_DOCUMENTS[openDocument] : null;

  return (
    <div className="flex flex-col gap-5">
      <SettingsCard
        title={t('settings.about.title')}
        description={t('settings.about.description')}
        icon={Info}
      >
        <SettingsRowList>
          <SettingsRow
            title={t('settings.about.version')}
            description={t('settings.about.released', { date: releaseDate })}
            control={
              <span className="flex items-center gap-2">
                <span className="font-mono text-body-sm text-text-primary">{APP_VERSION}</span>
                <Badge variant="info">{t('settings.about.channel')}</Badge>
              </span>
            }
          />
          <SettingsRow
            title={t('settings.about.diagnostics')}
            description={t('settings.about.diagnosticsBody')}
            control={
              <Button variant="secondary" size="sm" leadingIcon={Copy} onClick={copyDiagnostics}>
                {t('settings.about.copy')}
              </Button>
            }
          />
        </SettingsRowList>
      </SettingsCard>

      <SettingsCard
        title={t('settings.about.help')}
        description={t('settings.about.helpBody')}
        icon={LifeBuoy}
      >
        <SettingsRowList>
          <SettingsRow
            title={t('settings.about.contact')}
            description={t('settings.about.contactBody')}
            control={
              <LinkButton
                href="mailto:support@medora.health"
                variant="secondary"
                size="sm"
                leadingIcon={Mail}
              >
                support@medora.health
              </LinkButton>
            }
          />
          <SettingsRow
            title={t('settings.about.report')}
            description={t('settings.about.reportBody')}
            control={
              <LinkButton
                href={`mailto:support@medora.health?subject=${encodeURIComponent(`Problem report — Medora ${APP_VERSION}`)}`}
                variant="secondary"
                size="sm"
                leadingIcon={MessageCircleQuestion}
              >
                {t('settings.about.report')}
              </LinkButton>
            }
          />
        </SettingsRowList>
      </SettingsCard>

      <SettingsCard
        title={t('settings.about.legal')}
        description={t('settings.about.legalBody')}
        icon={Scale}
      >
        <SettingsRowList>
          {(Object.keys(LEGAL_DOCUMENTS) as readonly LegalDocument[]).map((key) => (
            <SettingsRow
              key={key}
              title={t(LEGAL_DOCUMENTS[key].titleKey)}
              control={
                <Button
                  variant="ghost"
                  size="sm"
                  leadingIcon={FileText}
                  onClick={() => setOpenDocument(key)}
                >
                  {t('settings.about.read')}
                </Button>
              }
            />
          ))}
        </SettingsRowList>
      </SettingsCard>

      <Modal
        open={doc !== null}
        onClose={() => setOpenDocument(null)}
        title={doc === null ? '' : t(doc.titleKey)}
        description={t('settings.about.release', {
          version: APP_VERSION,
          channel: t('settings.about.channel'),
        })}
        footer={
          <Button variant="secondary" onClick={() => setOpenDocument(null)}>
            {t('ui.close')}
          </Button>
        }
      >
        <p className="max-w-prose text-body text-text-secondary">
          {doc === null ? null : t(doc.bodyKey)}
        </p>
      </Modal>
    </div>
  );
}
