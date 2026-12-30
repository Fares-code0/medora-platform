import type { ReactNode } from 'react';

import { ErrorState, Skeleton } from '@/components/feedback';
import { Fact, FactGrid } from '@/components/patterns';
import { Card } from '@/components/ui';
import { useT } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { type PrescriptionSummary } from '../model/types';

import {
  MedicationFlags,
  PrescriptionPatientCell,
  PrescriptionStatusBadge,
  RefillStatusBadge,
} from './PharmacyCells';
import { PrescriptionRowActions } from './PrescriptionRowActions';

/**
 * <md rendering of the pharmacy list — UX §5.2 stacked key-value cards
 * mirroring the DataTable contract (loading / error / empty / actions) so
 * no functionality is lost on mobile.
 */

export interface PrescriptionCardListProps {
  prescriptions: readonly PrescriptionSummary[];
  onOpen: (prescription: PrescriptionSummary) => void;
  onRenew?: ((prescription: PrescriptionSummary) => void) | undefined;
  onEnd?: ((prescription: PrescriptionSummary) => void) | undefined;
  loading: boolean;
  error?:
    | { readonly title?: string; readonly onRetry?: () => void; readonly error?: unknown }
    | undefined;
  emptyState: ReactNode;
}

export function PrescriptionCardList({
  prescriptions,
  onOpen,
  onRenew,
  onEnd,
  loading,
  error,
  emptyState,
}: PrescriptionCardListProps) {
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
        title={error.title ?? t('pharmacy.page.loadError')}
        onRetry={error.onRetry}
        error={error.error}
      />
    );
  }

  if (prescriptions.length === 0) {
    return <>{emptyState}</>;
  }

  return (
    <ul className="flex flex-col gap-3">
      {prescriptions.map((prescription) => (
        <li key={prescription.id}>
          <Card padding="compact">
            {/* At large text the actions take a line of their own, at the end. */}
            <div className="flex flex-wrap items-start justify-between gap-3 [&>*]:min-w-0 [&>:last-child]:ms-auto">
              <PrescriptionPatientCell prescription={prescription} />
              <PrescriptionRowActions
                prescription={prescription}
                onOpen={onOpen}
                onRenew={onRenew}
                onEnd={onEnd}
              />
            </div>
            {/* A long Arabic label at 200% text wraps inside its badge. */}
            <div className="mt-3 flex flex-wrap items-center gap-2 [&>*]:whitespace-normal [&>.rounded-pill]:h-auto [&>.rounded-pill]:min-h-[18px]">
              <PrescriptionStatusBadge prescription={prescription} />
              <RefillStatusBadge prescription={prescription} />
              <MedicationFlags prescription={prescription} />
            </div>
            {/* Two columns while the labels fit side by side, one at large text. */}
            <FactGrid className="mt-3 grid-cols-[repeat(auto-fit,minmax(max(6.25rem,calc(50%-1rem)),1fr))]">
              <Fact label={t('pharmacy.field.rxId')}>
                <span className="font-mono">{prescription.id}</span>
              </Fact>
              <Fact label={t('pharmacy.field.mrn')}>
                <span className="font-mono">{prescription.patient.mrn}</span>
              </Fact>
              <Fact label={t('pharmacy.field.medication')}>
                {prescription.medication.name} · {prescription.dosage}
              </Fact>
              <Fact label={t('pharmacy.field.frequency')}>{prescription.frequency}</Fact>
              <Fact label={t('pharmacy.field.start')}>{formatDate(prescription.startDate)}</Fact>
              <Fact label={t('pharmacy.field.prescribedBy')}>{prescription.prescribingDoctor}</Fact>
            </FactGrid>
          </Card>
        </li>
      ))}
    </ul>
  );
}
