import { useEffect, useState } from 'react';

import { ArrowRightLeft } from 'lucide-react';

import { Alert, Skeleton } from '@/components/feedback';
import {
  Badge,
  Button,
  Modal,
  Radio,
  RadioGroup,
  SearchInput,
  Textarea,
} from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT, type TranslateFn } from '@/i18n';

import type { CandidatesFailure, OversightFailure } from './api/oversight-failure';
import { formatSlot, validateReason } from './oversight';
import type { OversightAppointment, ReassignTarget } from './oversight.types';

/** Past this many doctors the list gets a name search. */
const SEARCH_FROM = 8;

/**
 * Move an appointment to another doctor (ADM-05 · UX §3.5).
 *
 * The doctors are the ones the service would accept for this appointment, read
 * when the dialog opens: the same hospital and specialty, because a cardiology
 * follow-up handed to an endocrinologist is not a reassignment, it is a new
 * clinical problem. A doctor on vacation is labelled and can still be chosen.
 * Being listed does not promise a free slot: that is decided on submit, and a
 * refusal is shown here with the choice and the reason kept (#309).
 *
 * A reason is mandatory. The patient and the receiving doctor are notified,
 * and only after the service confirms the move (#416). The previous doctor gets
 * no notice of any kind (owner decision 2026-12-24, #437).
 */
export function ReassignDialog({
  open,
  appointment,
  candidates,
  candidatesError,
  onRetryCandidates,
  timeZone,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  appointment: OversightAppointment | null;
  /** Who it may be moved to; `undefined` while loading, or when that failed. */
  candidates: readonly ReassignTarget[] | undefined;
  candidatesError: CandidatesFailure | null;
  onRetryCandidates: () => void;
  /** The hospital's zone, or `null` for this device's. */
  timeZone: string | null;
  submitting: boolean;
  error: OversightFailure | null;
  onClose: () => void;
  onConfirm: (doctorId: string, reason: string) => void;
}) {
  const t = useT();
  const [doctorId, setDoctorId] = useState('');
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);

  // A fresh form per appointment: a target and a reason chosen for one case
  // must never carry into the next.
  useEffect(() => {
    if (open) {
      setDoctorId('');
      setQuery('');
      setReason('');
      setReasonError(undefined);
    }
  }, [open, appointment?.id]);

  if (appointment === null) return null;

  const targets = candidates ?? [];
  const term = query.trim().toLocaleLowerCase();
  // The chosen doctor stays in view whatever is typed: it is what will be sent.
  const shown = targets.filter(
    (doctor) => doctor.id === doctorId || doctor.name.toLocaleLowerCase().includes(term),
  );

  const submit = () => {
    if (doctorId === '') {
      setReasonError(undefined);
      return;
    }
    const check = validateReason(reason);
    if (!check.ok) {
      setReasonError(check.message);
      return;
    }
    setReasonError(undefined);
    onConfirm(doctorId, reason);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('oversight.reassign.title', { reference: appointment.reference })}
      description={t('oversight.reassign.description', {
        visitType: visitTypeLabel(t, appointment.visitType),
        when: formatSlot(appointment.startsAt, timeZone),
        doctor: appointment.doctorName,
      })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.cancel')}
          </Button>
          <Button
            leadingIcon={ArrowRightLeft}
            loading={submitting}
            onClick={submit}
            disabled={targets.length === 0 || doctorId === ''}
          >
            {t('oversight.reassign.confirm')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error ? (
          <Alert
            variant="error"
            title={error.title ?? (error.unknown ? t('ui.refusal.unknownTitle') : t('oversight.reassign.nothingChanged'))}
          >
            {error.message}
          </Alert>
        ) : null}

        {targets.length > SEARCH_FROM ? (
          <SearchInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery('')}
            placeholder={t('oversight.reassign.search')}
            aria-label={t('oversight.reassign.search')}
          />
        ) : null}

        {candidatesError !== null ? (
          <Alert
            variant="error"
            title={candidatesError.title}
            actions={
              candidatesError.retryable ? (
                <Button variant="secondary" size="sm" onClick={onRetryCandidates}>
                  {t('ui.retry')}
                </Button>
              ) : undefined
            }
          >
            {candidatesError.message}
          </Alert>
        ) : candidates === undefined ? (
          <div role="status" className="flex flex-col gap-2">
            <span className="sr-only">{t('oversight.candidates.loading')}</span>
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : targets.length === 0 ? (
          <Alert variant="info" title={t('oversight.reassign.none.title')}>
            {t('oversight.reassign.none.body')}
          </Alert>
        ) : (
          <RadioGroup
            name="reassign-target"
            label={t('oversight.reassign.moveTo')}
            value={doctorId}
            onChange={setDoctorId}
          >
            {shown.map((doctor) => (
              <Radio
                key={doctor.id}
                value={doctor.id}
                label={doctor.name}
                description={describe(doctor, t)}
              />
            ))}
          </RadioGroup>
        )}
        {targets.length > 0 && shown.length === 0 ? (
          <p role="status" className="text-body-sm text-text-secondary">
            {t('oversight.reassign.noMatch')}
          </p>
        ) : null}

        {targets.length > 0 ? (
          <>
            <Textarea
              label={t('oversight.reassign.reason')}
              placeholder={t('oversight.reassign.reasonPlaceholder')}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              error={reasonError}
            />
            <div className="flex flex-wrap items-center gap-2 text-caption text-text-secondary">
              <Badge variant="info">{t('oversight.reassign.patientNotified')}</Badge>
              <span>{t('oversight.reassign.whenNotified')}</span>
            </div>
          </>
        ) : null}
      </form>
    </Modal>
  );
}

/**
 * Live: "Department: Cardiology · On vacation · Availability is checked when
 * you confirm". The demo has the day's figures: "Cardiology · 3 open slots
 * today · 60% loaded".
 */
function describe({ department, onVacation, capacity }: ReassignTarget, t: TranslateFn): string {
  if (capacity === null) {
    return [
      ...(department === null ? [] : [t('oversight.reassign.department', { name: department })]),
      ...(onVacation ? [t('oversight.reassign.onVacation')] : []),
      t('oversight.reassign.checkedOnSubmit'),
    ].join(' · ');
  }
  const { specialty, openSlotsToday, loadPercent, note } = capacity;
  const parts = [
    specialty,
    t('oversight.reassign.openSlots', { count: openSlotsToday }),
    t('oversight.reassign.load', { percent: loadPercent }),
  ];
  if (note !== null) parts.push(note);
  return parts.join(' · ');
}
