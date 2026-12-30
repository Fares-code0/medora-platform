import type { ReactNode } from 'react';

import { ErrorState, Skeleton } from '@/components/feedback';
import { StatusBadge, Fact, FactGrid } from '@/components/patterns';
import { Card, Checkbox } from '@/components/ui';
import {
  PATIENT_STATUS_META,
  RISK_LEVEL_META,
  type Patient,
} from '@/features/shared-domain/patient-identity';
import { useDirection, useT, useTx } from '@/i18n';
import { formatDate, formatTime, dayDiffFromToday } from '@/utils/dates';

import { PatientNameCell } from './PatientNameCell';
import { PatientRowActions } from './PatientRowActions';

/**
 * <md rendering of the patient list — UX §5.2: P1 tables with >4 columns
 * collapse to stacked key-value cards, primary fact as the card title.
 * Mirrors the DataTable contract (loading / error / empty / selection /
 * actions) so no functionality is lost on mobile.
 */

function PatientCard({
  patient,
  selected,
  onToggleSelect,
}: {
  patient: Patient;
  selected: boolean;
  onToggleSelect: (id: string) => void;
}) {
  const t = useT();
  const tx = useTx();
  const direction = useDirection();
  const next = patient.nextAppointment;
  return (
    <Card padding="compact" className={selected ? 'border-primary' : undefined}>
      {/* At large text the actions take a line of their own, at the end. */}
      <div className="flex flex-wrap items-start justify-between gap-3 [&>*]:min-w-0 [&>:last-child]:ms-auto">
        <div className="flex items-start gap-3">
          <Checkbox
            aria-label={t('patients.cards.select', { name: patient.name })}
            checked={selected}
            onChange={() => onToggleSelect(patient.id)}
          />
          <div className="min-w-0">
            <PatientNameCell patient={patient} />
            <p className="mt-1 font-mono text-caption text-text-primary">
              {tx('appointments.drawer.mrnLine', {
                mrn: <span dir="ltr">{patient.mrn}</span>,
                id: <span dir="ltr">{patient.id}</span>,
              })}
            </p>
          </div>
        </div>
        <PatientRowActions patient={patient} />
      </div>

      {/* A long Arabic label at 200% text wraps inside its badge. */}
      <div className="mt-3 flex flex-wrap items-center gap-2 [&>*]:whitespace-normal [&>.rounded-pill]:h-auto [&>.rounded-pill]:min-h-[18px]">
        <StatusBadge
          status={PATIENT_STATUS_META[patient.status].kind}
          label={t(PATIENT_STATUS_META[patient.status].labelKey)}
        />
        <StatusBadge
          status={RISK_LEVEL_META[patient.riskLevel].kind}
          label={t('patient.riskLabel', {
            level: t(RISK_LEVEL_META[patient.riskLevel].labelKey),
          })}
        />
      </div>

      {/* Two columns while the labels fit side by side, one at large text. */}
      <FactGrid className="mt-3 grid-cols-[repeat(auto-fit,minmax(max(6.25rem,calc(50%-1rem)),1fr))]">
        <Fact label={t('patients.cards.ageGender')}>
          <span dir={direction}>
            {patient.age} ·{' '}
            {t(
              patient.gender === 'female'
                ? 'appointments.patient.female'
                : 'appointments.patient.male',
            )}
          </span>
        </Fact>
        <Fact label={t('patients.field.bloodType')}>
          <span dir="ltr">{patient.bloodType}</span>
        </Fact>
        <Fact label={t('patients.field.phone')} truncate={false}>
          <span dir="ltr">{patient.phone}</span>
        </Fact>
        <Fact label={t('patients.field.lastVisit')}>
          {patient.lastVisit === null ? '—' : formatDate(patient.lastVisit)}
        </Fact>
        <Fact label={t('patients.field.nextAppointment')}>
          {next === null
            ? '—'
            : dayDiffFromToday(next) === 0
              ? t('patients.todayAt', { time: formatTime(next) })
              : formatDate(next)}
        </Fact>
      </FactGrid>
    </Card>
  );
}

export interface PatientCardListProps {
  patients: readonly Patient[];
  selectedIds: readonly string[];
  onToggleSelect: (id: string) => void;
  loading: boolean;
  error?:
    | { readonly title?: string; readonly onRetry?: () => void; readonly error?: unknown }
    | undefined;
  emptyState: ReactNode;
}

export function PatientCardList({
  patients,
  selectedIds,
  onToggleSelect,
  loading,
  error,
  emptyState,
}: PatientCardListProps) {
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
        title={error.title ?? t('patients.cards.loadError')}
        onRetry={error.onRetry}
        error={error.error}
      />
    );
  }

  if (patients.length === 0) {
    return <>{emptyState}</>;
  }

  const selectedSet = new Set(selectedIds);
  return (
    <ul className="flex flex-col gap-3">
      {patients.map((patient) => (
        <li key={patient.id}>
          <PatientCard
            patient={patient}
            selected={selectedSet.has(patient.id)}
            onToggleSelect={onToggleSelect}
          />
        </li>
      ))}
    </ul>
  );
}
