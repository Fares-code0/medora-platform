import { PenLine, Save } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Fact, FactGrid } from '@/components/patterns';
import { Button, Card } from '@/components/ui';
import { useT } from '@/i18n';

import type { CompleteDraft } from '../../model/authoring';
import { SIGN_BLOCKED_KEY, type SignabilityResult } from '../../model/safety-check';
import { MEDICATION_ROUTE_KEY } from '../../model/vocabulary';

/**
 * Step 4 — Review & sign.
 *
 * The sign control is rendered from `signability.signable`, and it is
 * **absent** rather than disabled when that is null. A disabled button is a
 * control that exists; someone refactoring the disabled expression, or a
 * test driving `click` past `pointer-events`, re-enables it. Here there is
 * no button to re-enable, and even if one were added it would have nothing
 * to pass: `onSign` takes a `SignablePrescription`, whose only producer is
 * `assessSignability`.
 */

export interface ReviewStepProps {
  draft: CompleteDraft;
  signability: SignabilityResult;
  onSign: (signable: NonNullable<SignabilityResult['signable']>) => void;
  onSaveDraft: () => void;
  signing: boolean;
  savingDraft: boolean;
  /** Whether signing reaches the prescribing service (`capabilities.transmits`). */
  transmits: boolean;
}

export function ReviewStep({
  draft,
  signability,
  onSign,
  onSaveDraft,
  signing,
  savingDraft,
  transmits,
}: ReviewStepProps) {
  const t = useT();
  const { signable } = signability;

  return (
    <Stack gap={4}>
      <Card title={t('pharmacy.review.title')} headingAs="h3" padding="compact">
        <FactGrid columns={2}>
          <Fact label={t('pharmacy.field.patient')}>
            {t('pharmacy.patient.withMrn', { name: draft.patient.name, mrn: draft.patient.mrn })}
          </Fact>
          <Fact label={t('pharmacy.field.medication')}>
            {draft.spec.name} ({draft.spec.genericName})
          </Fact>
          <Fact label={t('pharmacy.field.dose')}>{draft.strength}</Fact>
          <Fact label={t('pharmacy.field.frequency')}>{draft.frequency}</Fact>
          <Fact label={t('pharmacy.field.route')}>{t(MEDICATION_ROUTE_KEY[draft.spec.route])}</Fact>
          <Fact label={t('pharmacy.field.duration')}>
            <span dir="auto">{t('pharmacy.review.days', { count: draft.durationDays })}</span>
          </Fact>
          <Fact label={t('pharmacy.field.quantity')}>{draft.quantity}</Fact>
          <Fact label={t('pharmacy.field.refills')}>{draft.refillsAllowed}</Fact>
        </FactGrid>
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-caption font-semibold uppercase tracking-wider text-text-tertiary">
            {t('pharmacy.field.instructions')}
          </p>
          <p className="mt-0.5 text-body-sm text-text-primary">{draft.instructions}</p>
        </div>
      </Card>

      {signable === null ? (
        <Alert variant="warning" title={t('pharmacy.review.blockedTitle')}>
          <p>{t(SIGN_BLOCKED_KEY[signability.blockedBy])}</p>
          <p className="mt-1">{t('pharmacy.review.blockedBody')}</p>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {signable === null ? null : (
          <Button leadingIcon={PenLine} loading={signing} onClick={() => onSign(signable)}>
            {t('pharmacy.review.sign')}
          </Button>
        )}
        <Button variant="secondary" leadingIcon={Save} loading={savingDraft} onClick={onSaveDraft}>
          {t('pharmacy.new.saveDraft')}
        </Button>
      </div>

      {/* No fake success state: what signing does is said before the doctor
          signs, not only after — and it is said from the adapter in use. */}
      <p className="text-caption text-text-tertiary">
        {transmits ? t('pharmacy.review.transmits') : t('pharmacy.review.local')}
      </p>
    </Stack>
  );
}
