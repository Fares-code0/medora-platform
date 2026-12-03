import { useState } from 'react';

import { Stack } from '@/components/layout';
import { Button, Modal, Select, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

/**
 * Confirm-with-reason — UX P4, composed from Modal + Select + Textarea
 * per COMPONENT_LIBRARY §5 (the reason-capture variant is feature-
 * composed). Any action affecting another human (reject, cancel)
 * requires a reason category; it is stored with the mutation and will
 * be audit-logged once the audit dispatcher lands.
 */
export interface ReasonDialogProps {
  open: boolean;
  title: string;
  /** Consequence line, e.g. "The patient will be notified immediately." */
  consequence: string;
  confirmLabel: string;
  reasonOptions: readonly string[];
  /**
   * The label shown for a reason, in the active language. The option's value
   * — what `onConfirm` receives and the server stores — is unchanged.
   */
  reasonLabel?: (reason: string) => string;
  loading: boolean;
  onConfirm: (reason: string, details: string) => void;
  onClose: () => void;
}

export function ReasonDialog({
  open,
  title,
  consequence,
  confirmLabel,
  reasonOptions,
  reasonLabel = (reason) => reason,
  loading,
  onConfirm,
  onClose,
}: ReasonDialogProps) {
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
      title={title}
      description={consequence}
      dismissible={!loading}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={loading}>
            {t('appointments.reason.keep')}
          </Button>
          <Button
            variant="destructive"
            disabled={reason === null}
            loading={loading}
            onClick={() => {
              if (reason !== null) onConfirm(reason, details);
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <Select
          label={t('appointments.reason.label')}
          required
          placeholder={t('appointments.reason.placeholder')}
          options={reasonOptions.map((option) => ({ value: option, label: reasonLabel(option) }))}
          value={reason}
          onChange={setReason}
        />
        <Textarea
          label={t('appointments.reason.details')}
          placeholder={t('appointments.reason.detailsPlaceholder')}
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          rows={3}
        />
      </Stack>
    </Modal>
  );
}
