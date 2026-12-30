import type { ReactNode } from 'react';

import { ErrorState, Skeleton } from '@/components/feedback';
import { Fact, FactGrid } from '@/components/patterns';
import { Card } from '@/components/ui';
import { useT } from '@/i18n';
import { formatDate, localizedRelativeDayLabel } from '@/utils/dates';

import { primaryDiagnosis, type MedicalRecordSummary } from '../model/types';

import { RecordPatientCell, RecordPriorityBadge, RecordStatusBadge } from './MedicalRecordCells';
import { MedicalRecordRowActions } from './MedicalRecordRowActions';

/**
 * <md rendering of the records list — UX §5.2 stacked key-value cards
 * mirroring the DataTable contract (loading / error / empty / actions)
 * so no functionality is lost on mobile.
 */

export interface MedicalRecordCardListProps {
  records: readonly MedicalRecordSummary[];
  onOpenRecord: (record: MedicalRecordSummary) => void;
  loading: boolean;
  error?:
    | { readonly title?: string; readonly onRetry?: () => void; readonly error?: unknown }
    | undefined;
  emptyState: ReactNode;
}

export function MedicalRecordCardList({
  records,
  onOpenRecord,
  loading,
  error,
  emptyState,
}: MedicalRecordCardListProps) {
  const t = useT();
  if (loading) {
    return (
      <div aria-busy="true" className="flex flex-col gap-3">
        {Array.from({ length: 4 }, (_, index) => (
          <Card key={index} padding="compact">
            <div className="flex flex-col gap-3">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-16 w-full rounded-surface" />
            </div>
          </Card>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <ErrorState
        title={error.title ?? t('records.list.loadError')}
        onRetry={error.onRetry}
        error={error.error}
      />
    );
  }

  if (records.length === 0) {
    return <>{emptyState}</>;
  }

  return (
    <ul className="flex flex-col gap-3">
      {records.map((record) => (
        <li key={record.id}>
          <Card padding="compact">
            {/* At large text the actions take a line of their own, at the end. */}
            <div className="flex flex-wrap items-start justify-between gap-3 [&>*]:min-w-0 [&>:last-child]:ms-auto">
              <RecordPatientCell record={record} />
              <MedicalRecordRowActions
                record={record}
                onOpenRecord={onOpenRecord}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <RecordStatusBadge record={record} />
              <RecordPriorityBadge record={record} />
            </div>
            {/* Two columns while the labels fit side by side, one at large text. */}
            <FactGrid className="mt-3 grid-cols-[repeat(auto-fit,minmax(max(6.25rem,calc(50%-1rem)),1fr))]">
              <Fact label={t('records.field.record')}>
                <span className="font-mono">{record.id}</span>
              </Fact>
              <Fact label={t('appointments.column.mrn')}>
                <span className="font-mono">{record.patient.mrn}</span>
              </Fact>
              <Fact label={t('records.field.visit')}>
                {formatDate(record.visitDate)} · {localizedRelativeDayLabel(record.visitDate)}
              </Fact>
              <Fact label={t('records.field.diagnosis')}>{primaryDiagnosis(record)?.label ?? '—'}</Fact>
              <Fact label={t('appointments.column.department')}>{record.department}</Fact>
            </FactGrid>
          </Card>
        </li>
      ))}
    </ul>
  );
}
