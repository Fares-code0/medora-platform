import { Fact, FactGrid } from '@/components/patterns';
import { useT } from '@/i18n';

import type { Prescription } from '../../model/types';
import { MEDICATION_ROUTE_KEY } from '../../model/vocabulary';

import { PharmacySectionCard } from './PharmacySectionCard';

/** Dosage & administration — dose, frequency, route, duration, and sig. */
export function DosageSection({ prescription }: { prescription: Prescription }) {
  const t = useT();
  return (
    <PharmacySectionCard title={t('pharmacy.detail.dosageTitle')}>
      <FactGrid>
        <Fact label={t('pharmacy.field.dosage')}>
          <span dir="ltr">{prescription.dosage}</span>
        </Fact>
        <Fact label={t('pharmacy.field.frequency')}>{prescription.frequency}</Fact>
        <Fact label={t('pharmacy.field.route')}>{t(MEDICATION_ROUTE_KEY[prescription.route])}</Fact>
        <Fact label={t('pharmacy.field.duration')}>
          <span dir="ltr">{prescription.duration}</span>
        </Fact>
      </FactGrid>
      <div className="mt-4 rounded-surface border border-border bg-surface-sunken p-3">
        <p className="text-caption font-semibold uppercase tracking-wider text-text-tertiary">
          {t('pharmacy.field.instructions')}
        </p>
        <p className="mt-1 text-body-sm text-text-primary">{prescription.instructions}</p>
      </div>
    </PharmacySectionCard>
  );
}
