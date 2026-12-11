import { useEffect, useState, type ReactNode } from 'react';

import { Alert } from '@/components/feedback';
import { Button, Modal, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';


import { REASON_MAX, REASON_MIN, failureMessage, failureTitle, reasonError } from './hospitals';

/**
 * The "say why" step of every consequential platform change on this screen
 * (#121): a hospital's status, and an administrator's scope granted or
 * revoked. The API requires the reason (trimmed, 12–500 characters) and
 * records it in the audit trail.
 *
 * `children` carries the rest of the decision (the new status, the account
 * to assign); `ready` says whether it is complete. A refusal keeps the
 * dialog open and says nothing changed; the caller closes it only after the
 * server confirmed.
 */
export function HospitalReasonDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  ready = true,
  submitting,
  error,
  onClose,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  ready?: boolean;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  children?: ReactNode;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<MessageKey | undefined>(undefined);

  useEffect(() => {
    if (open) {
      setReason('');
      setInvalid(undefined);
    }
  }, [open]);

  const confirm = () => {
    // Enter in the assign dialog's search field submits this form (its one
    // text input), and the button's `loading` does not reach that path: one
    // write at a time.
    if (submitting) return;
    const found = reasonError(reason);
    setInvalid(found);
    if (found === undefined && ready) onConfirm(reason.trim());
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      role={destructive ? 'alertdialog' : 'dialog'}
      dismissible={!submitting}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('admin.hospitals.action.cancel')}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'primary'}
            onClick={confirm}
            loading={submitting}
            disabled={!ready}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          confirm();
        }}
      >
        {error === null || error === undefined ? null : (
          <Alert variant="error" title={t(failureTitle(error))}>
            {failureMessage(error)}
          </Alert>
        )}
        {children}
        <Textarea
          name="reason"
          label={t('admin.hospitals.reason.label')}
          helperText={t('admin.hospitals.reason.help', { min: REASON_MIN, max: REASON_MAX })}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setInvalid(undefined);
          }}
          error={invalid === undefined ? undefined : t(invalid, { min: REASON_MIN, max: REASON_MAX })}
          maxLength={REASON_MAX}
          showCount
          rows={3}
        />
      </form>
    </Modal>
  );
}
