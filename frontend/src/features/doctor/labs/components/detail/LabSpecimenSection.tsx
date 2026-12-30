import { Fact, FactGrid } from '@/components/patterns';
import { Badge } from '@/components/ui';
import { useT } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import {
  LAB_SPECIMEN_CONDITION_KEYS,
  LAB_SPECIMEN_TYPE_KEYS,
  type LabTest,
} from '../../model/types';

import { EmptySectionNote, LabSectionCard } from './LabSectionCard';

/** Specimen information — collection and receipt details for the sample. */
export function LabSpecimenSection({ test }: { test: LabTest }) {
  const t = useT();
  const { specimen } = test;
  const conditionAbnormal = specimen !== null && specimen.condition !== 'Acceptable';

  return (
    <LabSectionCard title={t('labs.specimen.title')}>
      {specimen === null ? (
        <EmptySectionNote>{t('labs.specimen.none')}</EmptySectionNote>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral">{t(LAB_SPECIMEN_TYPE_KEYS[specimen.type])}</Badge>
            <Badge variant={conditionAbnormal ? 'warning' : 'success'}>
              {t(LAB_SPECIMEN_CONDITION_KEYS[specimen.condition])}
            </Badge>
          </div>
          <FactGrid>
            <Fact label={t('labs.field.container')}>{specimen.container}</Fact>
            <Fact label={t('labs.specimen.volume')}>
              <span dir="ltr">{specimen.volume}</span>
            </Fact>
            <Fact label={t('labs.specimen.site')}>{specimen.collectionSite}</Fact>
            <Fact label={t('labs.specimen.collectedBy')}>{specimen.collectedBy}</Fact>
            <Fact label={t('labs.specimen.collectedAt')}>
              {formatDate(specimen.collectedAt)} · {formatTime(specimen.collectedAt)}
            </Fact>
            <Fact label={t('labs.specimen.receivedAt')}>
              {specimen.receivedAt
                ? `${formatDate(specimen.receivedAt)} · ${formatTime(specimen.receivedAt)}`
                : t('labs.specimen.awaitingReceipt')}
            </Fact>
          </FactGrid>
        </>
      )}
    </LabSectionCard>
  );
}
