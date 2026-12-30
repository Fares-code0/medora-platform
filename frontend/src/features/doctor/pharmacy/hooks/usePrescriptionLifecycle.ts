import { useCallback, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';

import { writeFailure, writeRefusal } from '@/api/write-refusal';
import { useDoctorProfile, useToast } from '@/app/providers';
import { useT, type MessageKey, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';

import {
  useDiscardPrescriptionDraftMutation,
  useEndPrescriptionMutation,
  useRenewPrescriptionMutation,
} from '../api/usePrescriptionMutations';
import { prescriptionKeys } from '../api/usePrescriptionsQuery';
import {
  PRESCRIPTION_NOT_DRAFT,
  PRESCRIPTION_NOT_FOUND,
  cancellationReasonLabel,
} from '../model/prescription-service';
import { endActFor, isDiscardableDraft, type EndAct } from '../model/selectors';
import type { PrescriptionSummary } from '../model/types';

/**
 * The D-19 lifecycle actions, in one place so the row menu and the detail
 * page cannot drift apart: renew (opens the authoring flow pre-filled) and
 * end with a reason — cancel or discontinue, chosen by the status (DEC-002) —
 * pessimistic: the status changes only once the server has ended it, and a
 * refusal keeps the dialog open over an unchanged prescription.
 *
 * An unsigned draft has no therapy to end: `openEnd` opens the discard
 * confirmation for it instead (BR-DEC-002), equally pessimistic.
 *
 * Sign & send and save-as-draft are deliberately *not* here — they belong to
 * the authoring flow, where the safety verdict that gates them lives.
 */

/** What a refused discard means, in the doctor's words. */
function discardFailure(t: TranslateFn, error: unknown): string {
  if (error instanceof Error && error.message === PRESCRIPTION_NOT_DRAFT) {
    return t('pharmacy.discard.notDraft');
  }
  if (error instanceof Error && error.message === PRESCRIPTION_NOT_FOUND) {
    return t('pharmacy.discard.notFound');
  }
  return writeRefusal(error) ?? t('pharmacy.unchangedRetry');
}

/** What the toast says once an act is done, or refused. */
const END_TOAST: Readonly<
  Record<EndAct, { readonly doneKey: MessageKey; readonly failedKey: MessageKey }>
> = {
  cancel: { doneKey: 'pharmacy.end.cancel.done', failedKey: 'pharmacy.end.cancel.failed' },
  discontinue: {
    doneKey: 'pharmacy.end.discontinue.done',
    failedKey: 'pharmacy.end.discontinue.failed',
  },
};

export function usePrescriptionLifecycle(options: { onDiscarded?: () => void } = {}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const t = useT();
  const { profile } = useDoctorProfile();
  const { onDiscarded } = options;

  const renew = useRenewPrescriptionMutation();
  const end = useEndPrescriptionMutation();
  const discard = useDiscardPrescriptionDraftMutation();

  const [discarding, setDiscarding] = useState<PrescriptionSummary | null>(null);

  const [ending, setEnding] = useState<{
    readonly prescription: PrescriptionSummary;
    readonly act: EndAct;
  } | null>(null);

  /**
   * Opens the dialog for the act the status allows — the end dialog, or the
   * discard confirmation for an unsigned draft; does nothing for none.
   */
  const openEnd = useCallback((prescription: PrescriptionSummary) => {
    const act = endActFor(prescription);
    if (act !== null) setEnding({ prescription, act });
    else if (isDiscardableDraft(prescription)) setDiscarding(prescription);
  }, []);

  const onRenew = useCallback(
    (prescription: PrescriptionSummary) => {
      renew.mutate(prescription.id, {
        onSuccess: (draft) => {
          toast({
            variant: 'info',
            title: t('pharmacy.renew.started', { id: prescription.id }),
            description: t('pharmacy.renew.startedBody'),
          });
          navigate(routes.doctor.newPrescription({ draftId: draft.id }));
        },
        onError: (error) =>
          toast({
            variant: 'error',
            title: t('pharmacy.renew.failed'),
            description: writeFailure(error, t('pharmacy.tryAgain')),
          }),
      });
    },
    [renew, toast, navigate, t],
  );

  const onConfirmEnd = useCallback(
    (reason: string, details: string) => {
      if (ending === null) return;
      const { prescription, act } = ending;
      end.mutate(
        {
          act,
          prescriptionId: prescription.id,
          reason,
          details,
          actor: profile.fullName || 'Doctor',
        },
        {
          onSuccess: () => {
            toast({
              variant: 'success',
              title: t(END_TOAST[act].doneKey, { id: prescription.id }),
              description: t('pharmacy.end.doneBody', {
                medication: prescription.medication.name,
                reason: cancellationReasonLabel(t, reason),
              }),
            });
            setEnding(null);
          },
          onError: (error) =>
            toast({
              variant: 'error',
              title: t(END_TOAST[act].failedKey),
              description: writeRefusal(error) ?? t('pharmacy.unchangedRetry'),
            }),
        },
      );
    },
    [end, ending, profile.fullName, toast, t],
  );

  const onConfirmDiscard = useCallback(() => {
    if (discarding === null) return;
    const prescription = discarding;
    discard.mutate(prescription.id, {
      onSuccess: () => {
        toast({
          variant: 'success',
          title: t('pharmacy.discard.done', { id: prescription.id }),
          description: t('pharmacy.discard.doneBody', {
            medication: prescription.medication.name,
          }),
        });
        setDiscarding(null);
        onDiscarded?.();
        // After the page that showed it has moved on: its detail is a 404 now.
        queryClient.removeQueries({
          queryKey: prescriptionKeys.detail(prescription.id),
          exact: true,
        });
      },
      onError: (error) =>
        toast({
          variant: 'error',
          title: t('pharmacy.discard.failed'),
          description: discardFailure(t, error),
        }),
    });
  }, [discard, discarding, onDiscarded, queryClient, toast, t]);

  return {
    discarding,
    discardPending: discard.isPending,
    closeDiscard: useCallback(() => setDiscarding(null), []),
    onConfirmDiscard,
    renewPending: renew.isPending,
    endPending: end.isPending,
    ending,
    onRenew,
    openEnd,
    closeEnd: useCallback(() => setEnding(null), []),
    onConfirmEnd,
  };
}
