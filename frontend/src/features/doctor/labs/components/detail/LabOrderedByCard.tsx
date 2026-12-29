import { Fact, FactGrid } from '@/components/patterns';
import { useT } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import type { LabTest } from '../../model/types';

import { LabSectionCard } from './LabSectionCard';

/** Ordered by — who requested the test, from where, and why. */
export function LabOrderedByCard({ test }: { test: LabTest }) {
  const t = useT();
  return (
    <LabSectionCard title={t('labs.field.orderedBy')}>
      <FactGrid>
        <Fact label={t('labs.orderedBy.doctor')}>{test.orderedBy}</Fact>
        <Fact label={t('labs.field.department')}>{test.department}</Fact>
        <Fact label={t('labs.orderedBy.placed')}>
          {formatDate(test.requestedDate)} · {formatTime(test.requestedDate)}
        </Fact>
        <Fact label={t('labs.field.clinicalIndication')}>{test.clinicalIndication}</Fact>
      </FactGrid>
    </LabSectionCard>
  );
}
