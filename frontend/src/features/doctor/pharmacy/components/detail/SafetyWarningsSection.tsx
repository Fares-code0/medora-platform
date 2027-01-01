import { Alert } from '@/components/feedback';
import { useT } from '@/i18n';

import {
  SAFETY_WARNING_SEVERITY_META,
  warningKindLabelKey,
  type Prescription,
  type SafetyWarning,
} from '../../model/types';

import { EmptySectionNote, PharmacySectionCard } from './PharmacySectionCard';

/**
 * Safety features UI — frontend placeholders for drug-interaction,
 * allergy-conflict, duplicate-therapy, and dosage warnings. Each warning
 * renders as an inline `Alert`; critical warnings use the error variant
 * and are non-dismissible per the Design System healthcare-alert rules
 * (DS §8.22 — critical clinical alerts can never be dismissed). No AI
 * logic is implemented; the checks are canned placeholders.
 *
 * The server stores warnings with the signature, so a draft has none stored,
 * whatever a check found: it never reads as a clear result (#477).
 */

function WarningAlert({ warning }: { warning: SafetyWarning }) {
  const t = useT();
  const severity = SAFETY_WARNING_SEVERITY_META[warning.severity];
  const kindLabel = t(warningKindLabelKey(warning));
  return (
    <Alert variant={severity.alert} critical={warning.severity === 'critical'} title={warning.title}>
      <p>
        <span className="font-medium text-text-primary">{kindLabel}.</span> {warning.detail}
      </p>
      {warning.against !== undefined && warning.against.length > 0 ? (
        <p className="mt-2 text-caption text-text-secondary">
          <span className="font-medium text-text-primary">{t('rx.foundAgainst')}</span>{' '}
          {warning.against.join(' · ')}
        </p>
      ) : null}
    </Alert>
  );
}

export function SafetyWarningsSection({ prescription }: { prescription: Prescription }) {
  const t = useT();
  const { warnings } = prescription;

  return (
    <PharmacySectionCard
      title={t('pharmacy.detail.safetyTitle')}
      caption={t('rx.safety.caption')}
    >
      {warnings.length === 0 ? (
        <EmptySectionNote>
          {t(prescription.status === 'draft' ? 'rx.safety.draft' : 'rx.safety.none')}
        </EmptySectionNote>
      ) : (
        <div className="flex flex-col gap-3">
          {warnings.map((warning) => (
            <WarningAlert key={warning.id} warning={warning} />
          ))}
        </div>
      )}
      <p className="mt-3 border-t border-border pt-3 text-body-sm text-text-secondary">
        <span className="font-medium text-text-primary">{t('rx.dose.notChecked')}.</span>{' '}
        {t('rx.dose.notChecked.record')}
      </p>
    </PharmacySectionCard>
  );
}
