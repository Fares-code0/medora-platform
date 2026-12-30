import { Fact, FactGrid } from '@/components/patterns';
import { useT } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import type { Prescription } from '../../model/types';

import { PharmacySectionCard } from './PharmacySectionCard';

/** Prescribing doctor — who issued the prescription and from where. */
export function PrescribingDoctorCard({ prescription }: { prescription: Prescription }) {
  const t = useT();
  return (
    <PharmacySectionCard title={t('pharmacy.filter.doctor')}>
      <FactGrid>
        <Fact label={t('pharmacy.field.doctor')}>{prescription.prescribingDoctor}</Fact>
        <Fact label={t('pharmacy.field.department')}>{prescription.department}</Fact>
        <Fact label={t('pharmacy.field.prescribed')}>
          {formatDate(prescription.createdAt)} · {formatTime(prescription.createdAt)}
        </Fact>
      </FactGrid>
    </PharmacySectionCard>
  );
}
