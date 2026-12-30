import type { ReactNode } from 'react';

import { isolateLtr, useT } from '@/i18n';

import { formatBookingDate, formatBookingTime, type BookingDraft } from '../../model/booking';

/**
 * The running summary beside the flow. Dates and times are shown as the
 * clinic wall clock the doctor chose — the same values the request is built
 * from — never re-read through the device's zone.
 */

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
      <dt className="shrink-0 text-caption font-semibold uppercase tracking-wider text-text-tertiary">
        {label}
      </dt>
      <dd className="ms-auto min-w-0 text-end text-body-sm text-text-primary">{children}</dd>
    </div>
  );
}

export interface BookingSummaryProps {
  readonly draft: BookingDraft;
  readonly doctorName: string;
  readonly timeZone: string | null;
}

export function BookingSummary({ draft, doctorName, timeZone }: BookingSummaryProps) {
  const t = useT();
  const notYet = <span className="text-text-tertiary">{t('appt.summary.notChosen')}</span>;
  return (
    <aside
      aria-labelledby="booking-summary-heading"
      className="rounded-surface border border-border bg-surface p-4 lg:sticky lg:top-4"
    >
      <h2 id="booking-summary-heading" className="text-body font-semibold text-text-primary">
        {t('appt.summary.title')}
      </h2>
      <dl className="mt-2 divide-y divide-border">
        <Row label={t('appointments.column.patient')}>
          {draft.patient === null ? (
            notYet
          ) : (
            <>
              <span className="block truncate font-medium">{draft.patient.name}</span>
              <span className="block text-caption text-text-secondary">
                {t('admin.queue.mrn', { mrn: isolateLtr(draft.patient.mrn) })}
              </span>
            </>
          )}
        </Row>
        <Row label={t('appointmentDetail.doctor')}>{doctorName}</Row>
        <Row label={t('appointments.column.department')}>
          {draft.department === '' ? notYet : draft.department}
        </Row>
        <Row label={t('appointments.column.date')}>
          {draft.date === null ? notYet : formatBookingDate(draft.date)}
        </Row>
        <Row label={t('appointments.column.time')}>
          {draft.time === null ? (
            notYet
          ) : (
            <>
              <span className="block tabular-nums">
                {formatBookingTime(draft.time, draft.durationMin)}
              </span>
              <span className="block text-caption text-text-secondary">
                {timeZone === null ? t('appointments.export.deviceTime') : isolateLtr(timeZone)}
              </span>
            </>
          )}
        </Row>
        <Row label={t('appointments.column.duration')}>
          {t('appointments.durationMinutes', {
            minutes: draft.durationMin,
            count: draft.durationMin,
          })}
        </Row>
      </dl>
    </aside>
  );
}
