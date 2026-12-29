import type { ReactNode } from 'react';

import { ErrorState, Skeleton } from '@/components/feedback';
import { Fact, FactGrid } from '@/components/patterns';
import { Card } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT } from '@/i18n';

import { formatDateIn, formatTimeIn } from '../model/clinic-time';
import type { Appointment, AppointmentAction } from '../model/types';

import {
  AppointmentHospitalLine,
  AppointmentPatientCell,
  AppointmentPriorityBadge,
  AppointmentStatusBadge,
} from './AppointmentCells';
import { AppointmentRowActions } from './AppointmentRowActions';

/**
 * <md rendering of the appointments list — UX §5.2 stacked key-value
 * cards mirroring the DataTable contract (loading / error / empty /
 * actions) so no functionality is lost on mobile.
 */

export interface AppointmentCardListProps {
  appointments: readonly Appointment[];
  onOpenDetails: (appointment: Appointment) => void;
  onAction: (action: AppointmentAction, appointment: Appointment) => void;
  loading: boolean;
  error?:
    | { readonly title?: string; readonly onRetry?: () => void; readonly error?: unknown }
    | undefined;
  emptyState: ReactNode;
  /** The clinic's zone the times are shown in; `null` (default) for the device's. */
  timeZone?: string | null;
}

export function AppointmentCardList({
  appointments,
  onOpenDetails,
  onAction,
  loading,
  error,
  emptyState,
  timeZone = null,
}: AppointmentCardListProps) {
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
      <ErrorState title={error.title ?? t('appointments.page.loadError')} onRetry={error.onRetry} error={error.error} />
    );
  }

  if (appointments.length === 0) {
    return <>{emptyState}</>;
  }

  return (
    <ul className="flex flex-col gap-3">
      {appointments.map((appointment) => (
        <li key={appointment.id}>
          <Card padding="compact">
            {/* At large text the actions take a line of their own, at the end. */}
            <div className="flex flex-wrap items-start justify-between gap-3 [&>*]:min-w-0 [&>:last-child]:ms-auto">
              <AppointmentPatientCell appointment={appointment} />
              <AppointmentRowActions
                appointment={appointment}
                onOpenDetails={onOpenDetails}
                onAction={onAction}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <AppointmentStatusBadge appointment={appointment} />
              <AppointmentPriorityBadge appointment={appointment} />
            </div>
            {/* Two columns while the labels fit side by side, one at large text. */}
            <FactGrid className="mt-3 grid-cols-[repeat(auto-fit,minmax(max(6.25rem,calc(50%-1rem)),1fr))]">
              <Fact label={t('appointments.card.appointment')}>
                <span className="font-mono">{appointment.id}</span>
              </Fact>
              <Fact label={t('appointments.column.mrn')}>
                <span className="font-mono">{appointment.patient.mrn}</span>
              </Fact>
              <Fact label={t('appointments.card.when')}>
                {t('appointments.card.dateTime', {
                  date: formatDateIn(appointment.dateTime, appointment.timeZone ?? timeZone),
                  time: formatTimeIn(appointment.dateTime, appointment.timeZone ?? timeZone),
                })}
                {/* #101: the hospital under the time, as in the table's Time cell. */}
                <AppointmentHospitalLine appointment={appointment} className="max-w-full" />
              </Fact>
              <Fact label={t('appointments.column.duration')}>
                {t('appointments.durationMinutes', {
                  minutes: appointment.durationMin,
                  count: appointment.durationMin,
                })}
              </Fact>
              <Fact label={t('appointments.card.type')}>{visitTypeLabel(t, appointment.visitType)}</Fact>
              <Fact label={t('appointments.column.department')}>{appointment.department}</Fact>
            </FactGrid>
          </Card>
        </li>
      ))}
    </ul>
  );
}
