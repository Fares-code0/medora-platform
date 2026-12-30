import { useState } from 'react';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { ConfirmationDialog, Textarea } from '@/components/ui';
import { type TranslateFn, useT } from '@/i18n';
import { formatDate } from '@/utils/dates';

import {
  useRemoveEmergencyContactMutation,
  useRemoveHistoryEventMutation,
  useResolveAlertMutation,
} from '../../api/usePatientProfileQuery';
import { RETRACTION_REASON_MAX } from '../../model/profile-service';
import {
  HISTORY_KIND_META,
  type ClinicalAlert,
  type EmergencyContact,
  type MedicalHistoryEvent,
} from '../../model/profile-types';

/**
 * Taking something back off the chart (DEC-003). All three are confirmed and
 * pessimistic — the item leaves the chart only after the server answers and
 * the chart has refetched — and each says exactly what the server keeps.
 *
 * **Reasons (BR-DEC-003).** The server now persists a reason on each of these
 * rows, so each dialog asks for one:
 *
 * - removing a **history event** — mandatory (DEC-003), and the server
 *   refuses the removal without one;
 * - removing a **contact** — required here: DEC-003 asks for a reason "if the
 *   backend can record it", and it now can. The server accepts its absence
 *   only so older clients keep working;
 * - resolving an **alert** — optional: DEC-003 asks for a confirmation, not a
 *   reason, and the server accepts either.
 *
 * Nothing claims more than the server does: the reason is stored with the
 * row, but no read returns removed history or contacts yet (BR-DEC-003
 * point 4), so the chart cannot show them as removed — the dialogs say the
 * entry leaves the chart, not that it is marked. Correcting a history event
 * has no route (point 1) and is not offered.
 */

function failureOf(t: TranslateFn, error: unknown): string {
  if (typeof error === 'object' && error !== null && 'detail' in error) {
    const { detail } = error as { readonly detail?: unknown };
    if (typeof detail === 'string' && detail !== '') return detail;
  }
  return writeRefusal(error) ?? t('patients.error.nothingChanged');
}

/**
 * The reason field and its rule. `required` refuses an empty reason before
 * anything is sent; the length is the server's ceiling either way.
 */
function useReason(required: boolean) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [showIssue, setShowIssue] = useState(false);
  const trimmed = reason.trim();
  const issue =
    required && trimmed === ''
      ? t('patients.reason.required')
      : trimmed.length > RETRACTION_REASON_MAX
        ? t('patients.reason.tooLong', { max: RETRACTION_REASON_MAX })
        : undefined;
  return {
    reason: trimmed,
    /** True when the reason may be sent; otherwise the field shows why not. */
    check: () => {
      setShowIssue(true);
      return issue === undefined;
    },
    reset: () => {
      setReason('');
      setShowIssue(false);
    },
    field: {
      value: reason,
      onChange: (event: { target: { value: string } }) => setReason(event.target.value),
      error: showIssue ? issue : undefined,
      maxLength: RETRACTION_REASON_MAX,
      helperText: `${String(trimmed.length)} / ${String(RETRACTION_REASON_MAX)}`,
      rows: 2,
    },
  };
}

export function ResolveAlertDialog({
  patientId,
  alert,
  onClose,
}: {
  patientId: string;
  /** The alert being resolved; `null` keeps the dialog closed. */
  alert: ClinicalAlert | null;
  onClose: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const resolve = useResolveAlertMutation(patientId);
  const why = useReason(false);

  const close = () => {
    resolve.reset();
    why.reset();
    onClose();
  };

  return (
    <ConfirmationDialog
      open={alert !== null}
      onClose={close}
      tone="primary"
      title={t('patients.resolve.title')}
      description={alert?.message}
      confirmLabel={t('patients.resolve.confirm')}
      loading={resolve.isPending}
      onConfirm={() => {
        if (alert === null || !why.check()) return;
        resolve.mutate(
          { id: alert.id, reason: why.reason },
          {
            onSuccess: () => {
              close();
              toast({
                variant: 'success',
                title: t('patients.resolve.done'),
                description:
                  why.reason === ''
                    ? t('patients.resolve.doneBody')
                    : t('patients.resolve.doneBodyReason'),
              });
            },
          },
        );
      }}
    >
      <div className="flex flex-col gap-3 text-body-sm text-text-secondary">
        <p>{t('patients.resolve.body')}</p>
        <Textarea
          label={t('patients.reason.optional')}
          placeholder={t('patients.resolve.placeholder')}
          disabled={resolve.isPending}
          {...why.field}
        />
        {resolve.isError ? (
          <Alert variant="error" title={failureTitle(resolve.error, t('patients.resolve.failed'))}>
            {failureOf(t, resolve.error)}
          </Alert>
        ) : null}
      </div>
    </ConfirmationDialog>
  );
}

export function RemoveContactDialog({
  patientId,
  contact,
  remainingCount,
  onClose,
}: {
  patientId: string;
  /** The contact being removed; `null` keeps the dialog closed. */
  contact: EmergencyContact | null;
  /** How many contacts stay on file after this one goes. */
  remainingCount: number;
  onClose: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const remove = useRemoveEmergencyContactMutation(patientId);
  const why = useReason(true);

  const close = () => {
    remove.reset();
    why.reset();
    onClose();
  };

  return (
    <ConfirmationDialog
      open={contact !== null}
      onClose={close}
      title={
        contact === null
          ? t('patients.removeContact.titleUnnamed')
          : t('patients.removeContact.title', { name: contact.name })
      }
      description={
        contact === null
          ? undefined
          : t('patients.contact.line', {
              relationship: contact.relationship,
              phone: contact.phone,
            })
      }
      confirmLabel={t('patients.removeContact.confirm')}
      loading={remove.isPending}
      onConfirm={() => {
        if (contact === null || !why.check()) return;
        remove.mutate(
          { id: contact.id, reason: why.reason },
          {
            onSuccess: () => {
              close();
              toast({
                variant: 'success',
                title: t('patients.removeContact.done', { name: contact.name }),
                description: t('patients.removeContact.doneBody'),
              });
            },
          },
        );
      }}
    >
      <div className="flex flex-col gap-3 text-body-sm text-text-secondary">
        <p>{t('patients.removeContact.body')}</p>
        {contact?.isPrimary === true ? (
          <Alert variant="warning" title={t('patients.removeContact.primaryTitle')}>
            {remainingCount > 0
              ? t('patients.removeContact.primaryOthers')
              : t('patients.removeContact.primaryLast')}
          </Alert>
        ) : null}
        <Textarea
          label={t('appointments.reason.label')}
          required
          placeholder={t('patients.removeContact.placeholder')}
          disabled={remove.isPending}
          {...why.field}
        />
        {remove.isError ? (
          <Alert
            variant="error"
            title={failureTitle(remove.error, t('patients.removeContact.failed'))}
          >
            {failureOf(t, remove.error)}
          </Alert>
        ) : null}
      </div>
    </ConfirmationDialog>
  );
}

export function RemoveHistoryEventDialog({
  patientId,
  event,
  onClose,
}: {
  patientId: string;
  /** The event being removed; `null` keeps the dialog closed. */
  event: MedicalHistoryEvent | null;
  onClose: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const remove = useRemoveHistoryEventMutation(patientId);
  const why = useReason(true);

  const close = () => {
    remove.reset();
    why.reset();
    onClose();
  };

  return (
    <ConfirmationDialog
      open={event !== null}
      onClose={close}
      title={t('patients.removeHistory.title')}
      description={
        event === null
          ? undefined
          : `${event.title} · ${t(HISTORY_KIND_META[event.kind].labelKey)} · ${formatDate(event.date)}`
      }
      confirmLabel={t('patients.removeHistory.confirm')}
      loading={remove.isPending}
      onConfirm={() => {
        if (event === null || !why.check()) return;
        remove.mutate(
          { id: event.id, reason: why.reason },
          {
            onSuccess: () => {
              close();
              toast({
                variant: 'success',
                title: t('patients.removeHistory.done'),
                description: t('patients.removeHistory.doneBody', { title: event.title }),
              });
            },
          },
        );
      }}
    >
      <div className="flex flex-col gap-3 text-body-sm text-text-secondary">
        <p>{t('patients.removeHistory.body')}</p>
        <p>{t('patients.removeHistory.limits')}</p>
        <Textarea
          label={t('appointments.reason.label')}
          required
          placeholder={t('patients.removeHistory.placeholder')}
          disabled={remove.isPending}
          {...why.field}
        />
        {remove.isError ? (
          <Alert
            variant="error"
            title={failureTitle(remove.error, t('patients.removeHistory.failed'))}
          >
            {failureOf(t, remove.error)}
          </Alert>
        ) : null}
      </div>
    </ConfirmationDialog>
  );
}
