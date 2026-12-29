import { TriangleAlert } from 'lucide-react';

import { Fact, FactGrid } from '@/components/patterns';
import { Badge } from '@/components/ui';
import { useT } from '@/i18n';

import type { Prescription } from '../../model/types';
import { MEDICATION_CATEGORY_KEY, MEDICATION_FORM_KEY } from '../../model/vocabulary';

import { PharmacySectionCard } from './PharmacySectionCard';

/** Medication details — the formulary facts for the prescribed drug. */
export function MedicationDetailsSection({ prescription }: { prescription: Prescription }) {
  const t = useT();
  const { medication } = prescription;
  return (
    <PharmacySectionCard title={t('pharmacy.detail.medicationTitle')}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="neutral">{t(MEDICATION_CATEGORY_KEY[medication.category])}</Badge>
        {medication.isHighRisk ? (
          <Badge variant="warning" emphasis="outline" icon={TriangleAlert}>
            {t('pharmacy.flag.highRisk')}
          </Badge>
        ) : null}
        {medication.isControlled ? (
          <Badge variant="neutral">{t('pharmacy.flag.controlled')}</Badge>
        ) : null}
      </div>
      <FactGrid>
        <Fact label={t('pharmacy.field.medicationName')}>{medication.name}</Fact>
        <Fact label={t('pharmacy.field.genericName')}>{medication.genericName}</Fact>
        <Fact label={t('pharmacy.field.category')}>
          {t(MEDICATION_CATEGORY_KEY[medication.category])}
        </Fact>
        <Fact label={t('pharmacy.field.strength')}>
          <span dir="ltr">{medication.strength}</span>
        </Fact>
        <Fact label={t('pharmacy.field.form')}>{t(MEDICATION_FORM_KEY[medication.form])}</Fact>
        <Fact label={t('pharmacy.field.manufacturer')}>{medication.manufacturer}</Fact>
      </FactGrid>
    </PharmacySectionCard>
  );
}
