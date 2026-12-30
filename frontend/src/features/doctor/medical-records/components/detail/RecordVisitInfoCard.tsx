import { Fact, FactGrid } from '@/components/patterns';
import { useT } from '@/i18n';
import { formatDate, localizedRelativeDayLabel } from '@/utils/dates';

import { visitTypeLabel } from '../../model/localize';
import type { MedicalRecord } from '../../model/types';
import { RecordPriorityBadge, RecordStatusBadge } from '../MedicalRecordCells';

import { RecordSectionCard } from './RecordSectionCard';

/** Visit information — encounter metadata plus record lifecycle dates. */
export function RecordVisitInfoCard({ record }: { record: MedicalRecord }) {
  const t = useT();
  return (
    <RecordSectionCard title={t('records.detail.visitInfo')}>
      <div className="flex flex-wrap items-center gap-2">
        <RecordStatusBadge record={record} />
        <RecordPriorityBadge record={record} />
      </div>
      <FactGrid>
        {/* A day, not an instant — the records service stores no visit time. */}
        <Fact label={t('records.field.visitDate')}>{formatDate(record.visitDate)}</Fact>
        <Fact label={t('appointments.column.visitType')}>{visitTypeLabel(t, record.visitType)}</Fact>
        <Fact label={t('appointments.column.department')}>{record.department}</Fact>
        <Fact label={t('records.field.doctor')}>{record.doctor}</Fact>
        <Fact label={t('records.field.followUp')}>
          {record.followUpDate ? formatDate(record.followUpDate) : t('records.detail.followUpNone')}
        </Fact>
        <Fact label={t('records.field.created')}>{formatDate(record.createdAt)}</Fact>
        <Fact label={t('records.field.lastUpdated')}>
          {formatDate(record.updatedAt)} · {localizedRelativeDayLabel(record.updatedAt)}
        </Fact>
      </FactGrid>
    </RecordSectionCard>
  );
}
