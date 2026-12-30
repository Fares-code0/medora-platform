import { useEffect, useState } from 'react';

import { Ban } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button, Modal, Radio, RadioGroup, Textarea } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT } from '@/i18n';

import type { OversightFailure } from './api/oversight-failure';
import { CANCEL_CATEGORIES, formatSlot, validateReason } from './oversight';
import type { CancelCategory, OversightAppointment } from './oversight.types';

/**
 * Administrative cancellation (ADM-05 · UX §3.5).
 *
 * The clinic cancelling on a patient, which is why this is the one row
 * action with no bulk equivalent and why it costs a category *and* a
 * sentence. The category makes the cancellations reviewable in aggregate;
 * the sentence makes this one defensible when the patient asks why.
 *
 * What the patient is told is shown before confirming. It must match the
 * `appointment.cancelled_administratively` notice: this dialog once showed an
 * apology and a promise of contact that nobody sent (#449).
 */
export function CancelDialog({
  open,
  appointment,
  timeZone,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  appointment: OversightAppointment | null;
  /** The hospital's zone, or `null` for this device's. */
  timeZone: string | null;
  submitting: boolean;
  error: OversightFailure | null;
  onClose: () => void;
  onConfirm: (category: CancelCategory, reason: string) => void;
}) {
  const t = useT();
  const [category, setCategory] = useState<CancelCategory>('doctor-unavailable');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (open) {
      setCategory('doctor-unavailable');
      setReason('');
      setReasonError(undefined);
    }
  }, [open, appointment?.id]);

  if (appointment === null) return null;

  const submit = () => {
    const check = validateReason(reason);
    if (!check.ok) {
      setReasonError(check.message);
      return;
    }
    setReasonError(undefined);
    onConfirm(category, reason);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="alertdialog"
      dismissible={false}
      title={t('oversight.cancel.title', { reference: appointment.reference })}
      description={`${visitTypeLabel(t, appointment.visitType)} · ${formatSlot(appointment.startsAt, timeZone)} · ${appointment.doctorName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('oversight.cancel.keep')}
          </Button>
          <Button variant="destructive" leadingIcon={Ban} loading={submitting} onClick={submit}>
            {t('oversight.cancel.confirm')}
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
            title={error.title ?? (error.unknown ? t('ui.refusal.unknownTitle') : t('oversight.cancel.nothingCancelled'))}
          >
            {error.message}
          </Alert>
        ) : null}

        <RadioGroup
          name="administrative-cancel-category"
          label={t('oversight.cancel.category')}
          value={category}
          onChange={(next) => setCategory(next as CancelCategory)}
        >
          {CANCEL_CATEGORIES.map((entry) => (
            <Radio
              key={entry.id}
              value={entry.id}
              label={t(entry.labelKey)}
              description={t(entry.descriptionKey)}
            />
          ))}
        </RadioGroup>

        <Textarea
          label={t('oversight.cancel.reason')}
          placeholder={t('oversight.cancel.reasonPlaceholder')}
          rows={3}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={reasonError}
        />

        <div className="rounded-surface border border-border bg-surface-sunken p-4">
          <p className="text-caption font-semibold uppercase tracking-[0.12em] text-text-tertiary">
            {t('oversight.cancel.previewTitle')}
          </p>
          <p className="mt-1.5 text-body-sm text-text-secondary">
            {t('oversight.cancel.preview')}
          </p>
        </div>
      </form>
    </Modal>
  );
}
