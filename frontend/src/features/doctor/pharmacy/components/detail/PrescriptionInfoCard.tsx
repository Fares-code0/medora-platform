import { Fact, FactGrid } from '@/components/patterns';
import { useT } from '@/i18n';
import { formatDate, relativeDayLabel } from '@/utils/dates';

import type { Prescription } from '../../model/types';
import { PrescriptionStatusBadge, RefillStatusBadge } from '../PharmacyCells';

import { PharmacySectionCard } from './PharmacySectionCard';

/** Prescription information — status, refills, and lifecycle dates. */
export function PrescriptionInfoCard({ prescription }: { prescription: Prescription }) {
  const t = useT();
  return (
    <PharmacySectionCard title={t('pharmacy.detail.infoTitle')}>
      <div className="flex flex-wrap items-center gap-2">
        <PrescriptionStatusBadge prescription={prescription} />
        <RefillStatusBadge prescription={prescription} />
      </div>
      <FactGrid>
        <Fact label={t('pharmacy.field.prescriptionId')}>
          <span className="font-mono">{prescription.id}</span>
        </Fact>
        <Fact label={t('pharmacy.field.quantity')}>
          <span className="tabular-nums">{prescription.quantity}</span>
        </Fact>
        <Fact label={t('pharmacy.field.startDate')}>{formatDate(prescription.startDate)}</Fact>
        <Fact label={t('pharmacy.field.endDate')}>
          {formatDate(prescription.endDate)} · {relativeDayLabel(prescription.endDate)}
        </Fact>
        <Fact label={t('pharmacy.field.refills')}>
          <span className="tabular-nums">
            {t('pharmacy.detail.refillsRemaining', {
              remaining: prescription.refillsRemaining,
              allowed: prescription.refillsAllowed,
            })}
          </span>
        </Fact>
        <Fact label={t('pharmacy.field.lastUpdated')}>
          {formatDate(prescription.updatedAt)} · {relativeDayLabel(prescription.updatedAt)}
        </Fact>
      </FactGrid>
    </PharmacySectionCard>
  );
}
