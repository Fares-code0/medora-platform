import { useEffect, useState, type ReactNode } from 'react';

import { ConfirmationDialog, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { REASON_MAX, reasonError } from '../model/staffing';

import { RefusalAlert } from './RefusalAlert';

/**
 * Confirm ending an employment or an affiliation (#120 Part B).
 *
 * Destructive on the server: the person's sessions and refresh tokens are
 * revoked and their access at this hospital ends. So it is a confirmation
 * with a stated consequence, and it carries the reason the API requires
 * (12–500 characters). A refusal (404 another hospital's or gone, 409
 * already ended) is shown in place and nothing is assumed to have changed.
 */
export function EndAccessDialog({
  open,
  titleKey,
  bodyKey,
  confirmKey,
  subject,
  submitting,
  error,
  failure,
  onClose,
  onConfirm,
}: {
  open: boolean;
  titleKey: MessageKey;
  bodyKey: MessageKey;
  confirmKey: MessageKey;
  /** Whom it is about, where the texts do not say. */
  subject?: ReactNode;
  submitting: boolean;
  error: unknown;
  /** Shown for a failure instead of the plain refusal. */
  failure?: ReactNode;
  onClose: () => void;
  onConfirm: (reason: string) => void;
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
    const found = reasonError(reason);
    setInvalid(found);
    if (found === undefined) onConfirm(reason.trim());
  };

  return (
    <ConfirmationDialog
      open={open}
      onClose={onClose}
      onConfirm={confirm}
      title={t(titleKey)}
      description={t(bodyKey)}
      confirmLabel={t(confirmKey)}
      cancelLabel={t('hospitalAdmin.action.cancel')}
      tone="destructive"
      loading={submitting}
    >
      <div className="flex flex-col gap-3">
        {subject}
        {error === null || error === undefined
          ? null
          : (failure ?? <RefusalAlert titleKey="hospitalAdmin.staffing.notEnded" error={error} />)}
        <Textarea
          name="reason"
          label={t('hospitalAdmin.staffing.reason')}
          helperText={t('hospitalAdmin.staffing.reasonHelp')}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={invalid === undefined ? undefined : t(invalid)}
          maxLength={REASON_MAX}
          showCount
          rows={3}
        />
      </div>
    </ConfirmationDialog>
  );
}
