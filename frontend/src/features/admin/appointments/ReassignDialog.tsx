import { useEffect, useState } from 'react';

import { ArrowRightLeft } from 'lucide-react';

import { Alert } from '@/components/feedback';
import {
  Badge,
  Button,
  Modal,
  Radio,
  RadioGroup,
  SearchInput,
  Textarea,
} from '@/components/ui';
import { useT, type TranslateFn } from '@/i18n';

import type { OversightFailure } from './api/oversight-failure';
import { eligibleReassignTargets, formatSlot, validateReason } from './oversight';
import type { OversightAppointment, ReassignTarget } from './oversight.types';

/** Past this many doctors the list gets a name search. */
const SEARCH_FROM = 8;

/**
 * Move an appointment to another doctor (ADM-05 · UX §3.5).
 *
 * The picker shows live availability rather than a flat list of names,
 * because the decision an administrator is actually making is "who has room
 * for this today", and it is filtered to the same specialty — a cardiology
 * follow-up handed to an endocrinologist is not a reassignment, it is a new
 * clinical problem.
 *
 * A Hospital Admin's list is the hospital's active employments, which carry no
 * specialty (#309). A doctor whose specialty is not known is still offered, and
 * labelled as checked on submit; the server refuses a mismatch.
 *
 * A reason is mandatory. The patient is notified, and only after the service
 * confirms the move. Nothing is claimed about the doctors: the server's
 * `appointment.reassigned` notice does not reach them, so the dialog asks the
 * administrator to tell them.
 */
export function ReassignDialog({
  open,
  appointment,
  doctors,
  ownHospitalOnly = false,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  appointment: OversightAppointment | null;
  doctors: readonly ReassignTarget[];
  /** `doctors` is one hospital's employed doctors, so an empty list says that. */
  ownHospitalOnly?: boolean;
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

  const targets = eligibleReassignTargets(doctors, appointment);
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
      title={`Reassign ${appointment.reference}`}
      description={`${appointment.visitType} · ${formatSlot(appointment.startsAt)} · currently with ${appointment.doctorName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            leadingIcon={ArrowRightLeft}
            loading={submitting}
            onClick={submit}
            disabled={targets.length === 0 || doctorId === ''}
          >
            Reassign and notify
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
            title={error.title ?? (error.unknown ? t('ui.refusal.unknownTitle') : 'Nothing was changed')}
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

        {targets.length === 0 && ownHospitalOnly ? (
          <Alert variant="info" title={t('oversight.reassign.none.title')}>
            {doctors.some((doctor) => doctor.id !== appointment.doctorId)
              ? t('oversight.reassign.none.specialty')
              : t('oversight.reassign.none.alone')}
          </Alert>
        ) : targets.length === 0 ? (
          <Alert variant="info" title="No one available to take this">
            No other {appointment.specialty} doctor is available. Try again once the roster changes,
            or cancel administratively and rebook the patient.
          </Alert>
        ) : (
          <RadioGroup
            name="reassign-target"
            label="Move to"
            value={doctorId}
            onChange={setDoctorId}
          >
            {shown.map((doctor) => (
              <Radio
                key={doctor.id}
                value={doctor.id}
                label={doctor.name}
                description={capacityLine(doctor, t)}
              />
            ))}
          </RadioGroup>
        )}
        {targets.length > 0 && shown.length === 0 ? (
          <p role="status" className="text-body-sm text-text-secondary">
            {t('oversight.reassign.noMatch')}
          </p>
        ) : null}
        {targets.some((doctor) => doctor.specialty === null) ? (
          <p className="text-caption text-text-secondary">{t('oversight.reassign.unknownNote')}</p>
        ) : null}

        {targets.length > 0 ? (
          <>
            <Textarea
              label="Why is this being moved?"
              placeholder="e.g. Dr. Khalil is on emergency cover until Thursday and cannot keep this slot."
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              error={reasonError}
            />
            <div className="flex flex-wrap items-center gap-2 text-caption text-text-secondary">
              <Badge variant="info">{t('oversight.reassign.patientNotified')}</Badge>
              <span>{t('oversight.reassign.tellDoctors')}</span>
            </div>
          </>
        ) : null}
      </form>
    </Modal>
  );
}

/**
 * "Cardiology · 3 open slots today · 60% loaded". Capacity is left out where
 * the roster does not carry it — the live API checks it on submit instead,
 * and says so if the doctor is full (FE-10.10).
 */
function capacityLine(doctor: ReassignTarget, t: TranslateFn): string {
  if (doctor.specialty === null) {
    return [
      ...(doctor.department === null
        ? []
        : [t('oversight.reassign.department', { name: doctor.department })]),
      t('oversight.reassign.checkedOnSubmit'),
    ].join(' · ');
  }
  const parts = [doctor.specialty];
  if (doctor.openSlotsToday !== null) {
    parts.push(
      `${String(doctor.openSlotsToday)} open ${doctor.openSlotsToday === 1 ? 'slot' : 'slots'} today`,
    );
  } else {
    parts.push('capacity checked when you confirm');
  }
  if (doctor.loadPercent !== null) parts.push(`${String(doctor.loadPercent)}% loaded`);
  if (doctor.note !== null) parts.push(doctor.note);
  return parts.join(' · ');
}
