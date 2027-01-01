import { useState } from 'react';

import { Stack } from '@/components/layout';
import { Button, Modal, Select, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import {
  CANCELLATION_REASONS,
  cancellationReasonLabel,
  END_DETAILS_MAX,
} from '../model/prescription-service';
import { END_ACT_LABEL_KEY, type EndAct } from '../model/selectors';

/**
 * End a prescription with a reason (D-19, UX P4, DEC-002) — cancel one that
 * has not taken effect, or discontinue a therapy under way. `endActFor`
 * chooses the act from the status; the dialog says what that act is, because
 * the two write the same `discontinued` status and differ only in what the
 * record says happened. A reason category is required for either; it is
 * kept on the prescription's timeline and in the server's audit event.
 */

export interface EndPrescriptionDialogProps {
  open: boolean;
  act: EndAct;
  prescriptionId: string;
  medicationLabel: string;
  loading: boolean;
  onConfirm: (reason: string, details: string) => void;
  onClose: () => void;
}

const COPY: Readonly<
  Record<
    EndAct,
    { readonly titleKey: MessageKey; readonly leadKey: MessageKey; readonly recordKey: MessageKey }
  >
> = {
  cancel: {
    titleKey: 'pharmacy.end.cancel.title',
    leadKey: 'pharmacy.end.cancel.lead',
    recordKey: 'pharmacy.end.cancel.record',
  },
  discontinue: {
    titleKey: 'pharmacy.end.discontinue.title',
    leadKey: 'pharmacy.end.discontinue.lead',
    recordKey: 'pharmacy.end.discontinue.record',
  },
};

export function EndPrescriptionDialog({
  open,
  act,
  prescriptionId,
  medicationLabel,
  loading,
  onConfirm,
  onClose,
}: EndPrescriptionDialogProps) {
  const t = useT();
  const [reason, setReason] = useState<string | null>(null);
  const [details, setDetails] = useState('');

  const close = () => {
    setReason(null);
    setDetails('');
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      size="sm"
      role="alertdialog"
      title={t(COPY[act].titleKey, { id: prescriptionId })}
      description={t(COPY[act].leadKey, { medication: medicationLabel })}
      dismissible={!loading}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={loading}>
            {t('pharmacy.end.keep')}
          </Button>
          <Button
            variant="destructive"
            disabled={reason === null}
            loading={loading}
            onClick={() => {
              if (reason !== null) onConfirm(reason, details);
            }}
          >
            {t(END_ACT_LABEL_KEY[act])}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <p className="text-body-sm text-text-secondary">{t(COPY[act].recordKey)}</p>
        <Select
          label={t('pharmacy.field.reason')}
          required
          placeholder={t('pharmacy.end.reasonPlaceholder')}
          options={CANCELLATION_REASONS.map((option) => ({
            value: option,
            label: cancellationReasonLabel(t, option),
          }))}
          value={reason}
          onChange={setReason}
        />
        <Textarea
          label={t('pharmacy.end.details')}
          placeholder={t('pharmacy.end.detailsPlaceholder')}
          maxLength={END_DETAILS_MAX}
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          rows={3}
        />
      </Stack>
    </Modal>
  );
}
