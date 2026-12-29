import { BellRing } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button, Modal } from '@/components/ui';
import { useT } from '@/i18n';

import type { OversightFailure } from './api/oversight-failure';
import { oversightCapabilities } from './api/useOversightQueries';
import { nudgeMessage } from './oversight';
import type { OversightAppointment } from './oversight.types';

/**
 * Nudge a doctor sitting on a Pending request (ADM-05 · UX §3.5).
 *
 * The message is templated and shown in full before sending, not composed:
 * a reminder that reads the same whoever sends it is process, and process is
 * what makes chasing a colleague unremarkable. It also carries no patient
 * identifier — the reference is enough for a doctor to find the request.
 *
 * The live API reminds the patient instead, in its own words, so there the
 * dialog says that and asks for the doctor to be told directly.
 *
 * This is the one action §3.5 allows in bulk, because the worst outcome of a
 * mistaken batch is a redundant reminder.
 */
export function NudgeDialog({
  open,
  appointments,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  appointments: readonly OversightAppointment[];
  submitting: boolean;
  error: OversightFailure | null;
  onClose: () => void;
  onConfirm: (message: string) => void;
}) {
  const t = useT();
  const toPatient = oversightCapabilities.nudgeReaches === 'patient';
  const now = Date.now();
  const single = appointments.length === 1 ? appointments[0] : undefined;
  const message =
    single === undefined
      ? t('oversight.nudge.messageMany')
      : nudgeMessage(single, now);

  const title =
    single === undefined
      ? t('oversight.nudge.titleMany', { count: appointments.length })
      : toPatient
        ? t('oversight.nudge.titleOne', { reference: single.reference })
        : t('oversight.nudge.titleDoctor', { doctor: single.doctorName });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={t('oversight.nudge.description')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.cancel')}
          </Button>
          <Button
            leadingIcon={BellRing}
            loading={submitting}
            onClick={() => onConfirm(message)}
            disabled={appointments.length === 0}
          >
            {t(single === undefined ? 'oversight.nudge.sendMany' : 'oversight.nudge.action')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error ? (
          <Alert
            variant="error"
            title={error.title ?? (error.unknown ? t('oversight.nudge.notAllConfirmed') : t('oversight.nudge.nothingSent'))}
          >
            {error.message}
          </Alert>
        ) : null}

        <div className="rounded-surface border border-border bg-surface-sunken p-4">
          <p className="text-body-sm text-text-secondary">
            {toPatient ? t('oversight.nudge.toPatient') : message}
          </p>
        </div>

        {single === undefined ? (
          <div>
            <p className="mb-2 text-caption font-semibold text-text-secondary">
              {toPatient
                ? t('oversight.nudge.tellThese')
                : t('oversight.nudge.goingTo', {
                    count: new Set(appointments.map((a) => a.doctorId)).size,
                  })}
            </p>
            <ul className="flex flex-col gap-1">
              {appointments.map((appointment) => (
                <li
                  key={appointment.id}
                  className="flex items-center justify-between text-caption text-text-tertiary"
                >
                  <span className="font-medium text-text-secondary">{appointment.reference}</span>
                  <span>{appointment.doctorName}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
