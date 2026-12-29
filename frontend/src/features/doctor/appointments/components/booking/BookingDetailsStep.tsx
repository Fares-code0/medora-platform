import type { ReactNode } from 'react';

import { Pencil } from 'lucide-react';

import { Stack } from '@/components/layout';
import { Button, Select, Textarea } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { isolateLtr, useT } from '@/i18n';

import {
  REASON_MAX_LENGTH,
  formatBookingDate,
  formatBookingTime,
  type BookingDraft,
  type BookingIssues,
  type BookingStepId,
} from '../../model/booking';
import {
  APPOINTMENT_PRIORITIES,
  APPOINTMENT_PRIORITY_META,
  VISIT_TYPES,
  type AppointmentPriority,
} from '../../model/types';

/**
 * Step 3 — Visit details, then the review.
 *
 * The review restates exactly what will be sent — the clinic-zone date and
 * time the doctor picked, not a re-reading of them — and each part has an
 * Edit that returns to the step owning it. Nothing is booked until the
 * page's "Confirm appointment".
 */
export interface BookingDetailsStepProps {
  readonly draft: BookingDraft;
  readonly onVisitTypeChange: (visitType: string) => void;
  readonly onPriorityChange: (priority: AppointmentPriority) => void;
  readonly onReasonChange: (reason: string) => void;
  readonly onEdit: (step: BookingStepId) => void;
  readonly doctorName: string;
  readonly timeZone: string | null;
  readonly issues: BookingIssues;
  readonly disabled: boolean;
}

function ReviewGroup({
  title,
  onEdit,
  editLabel,
  disabled,
  children,
}: {
  title: string;
  onEdit: () => void;
  editLabel: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="rounded-surface border border-border p-4">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-body-sm font-semibold text-text-primary">{title}</h4>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={Pencil}
          onClick={onEdit}
          disabled={disabled}
          aria-label={editLabel}
        >
          {t('ui.edit')}
        </Button>
      </div>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
        {children}
      </dl>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption font-semibold uppercase tracking-wider text-text-tertiary">
        {label}
      </dt>
      <dd className="mt-0.5 break-words text-body-sm text-text-primary">{children}</dd>
    </div>
  );
}

export function BookingDetailsStep({
  draft,
  onVisitTypeChange,
  onPriorityChange,
  onReasonChange,
  onEdit,
  doctorName,
  timeZone,
  issues,
  disabled,
}: BookingDetailsStepProps) {
  const t = useT();
  return (
    <Stack gap={6}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Select
          label={t('appointments.column.visitType')}
          required
          value={draft.visitType}
          onChange={onVisitTypeChange}
          options={VISIT_TYPES.map((value) => ({ value, label: visitTypeLabel(t, value) }))}
          error={issues.visitType}
          disabled={disabled}
        />
        <Select
          label={t('appointments.column.priority')}
          value={draft.priority}
          onChange={(value) => onPriorityChange(value as AppointmentPriority)}
          options={APPOINTMENT_PRIORITIES.map((value) => ({
            value,
            label: t(APPOINTMENT_PRIORITY_META[value].labelKey),
          }))}
          disabled={disabled}
        />
      </div>
      <Textarea
        label={t('appt.details.reason')}
        required
        rows={3}
        maxLength={REASON_MAX_LENGTH}
        showCount
        value={draft.reason}
        onChange={(event) => onReasonChange(event.target.value)}
        placeholder={t('appt.details.reasonPlaceholder')}
        error={issues.reason}
        disabled={disabled}
      />

      <section aria-labelledby="booking-review-heading">
        <h3 id="booking-review-heading" className="text-body font-semibold text-text-primary">
          {t('appt.details.review')}
        </h3>
        <p className="mt-0.5 text-caption text-text-secondary">{t('appt.details.reviewHint')}</p>
        <Stack gap={3} className="mt-3">
          <ReviewGroup
            title={t('appt.step.patient')}
            editLabel={t('appt.details.editPatient')}
            onEdit={() => onEdit('patient')}
            disabled={disabled}
          >
            <Fact label={t('appointments.column.patient')}>
              {draft.patient === null
                ? '—'
                : `${draft.patient.name} · ${t('admin.queue.mrn', { mrn: isolateLtr(draft.patient.mrn) })}`}
            </Fact>
            <Fact label={t('appointmentDetail.doctor')}>{doctorName}</Fact>
            <Fact label={t('appointments.column.department')}>{draft.department}</Fact>
          </ReviewGroup>
          <ReviewGroup
            title={t('appt.step.schedule')}
            editLabel={t('appt.details.editSchedule')}
            onEdit={() => onEdit('schedule')}
            disabled={disabled}
          >
            <Fact label={t('appointments.column.date')}>
              {draft.date === null ? '—' : formatBookingDate(draft.date)}
            </Fact>
            <Fact label={t('appointments.column.time')}>
              {draft.time === null ? '—' : formatBookingTime(draft.time, draft.durationMin)}
              <span className="block text-caption text-text-secondary">
                {timeZone === null
                  ? t('appt.zone.device')
                  : t('appt.zone.clinic', { zone: isolateLtr(timeZone) })}
              </span>
            </Fact>
            <Fact label={t('appointments.column.duration')}>
              {t('appt.minutes', { count: draft.durationMin })}
            </Fact>
          </ReviewGroup>
        </Stack>
      </section>
    </Stack>
  );
}
