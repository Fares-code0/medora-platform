import { useCallback, useState } from 'react';

import { createEntryKeys } from '@/api/entry-keys';
import { createUnconfirmed, writeRefusal } from '@/api/write-refusal';
import { useDoctorProfile, useToast } from '@/app/providers';
import { useT, type TranslateFn } from '@/i18n';
import { isApiError } from '@/types/api';

import {
  useAmendRecordMutation,
  useSetRecordStatusMutation,
  useSignNoteMutation,
} from '../api/useRecordMutations';
import { inline } from '../model/localize';
import type { SignableNote } from '../model/record-lifecycle';
import {
  RECORD_STATUS_META,
  type MedicalRecord,
  type MedicalRecordStatus,
  type RecordClinicalNote,
} from '../model/types';

/**
 * The D-21 lifecycle actions in one place, so the record page and any future
 * entry point cannot drift apart — the shape `usePrescriptionLifecycle` and
 * `useLabReviewActions` established.
 *
 * **Failure keeps the dialog open and says why.** Each of these is a claim
 * about a clinical record, so none closes on error and none shows a success
 * toast the write did not earn. The message is handed back to the dialog as
 * well as toasted, because a toast is gone in seconds and the doctor is still
 * looking at the thing that did not happen.
 */
/**
 * The reason a write was refused, in words a doctor can act on: the server's
 * own explanation for a conflict (a transition off the map, a note signed
 * meanwhile), and a plain sentence for the rest — never "API error: …".
 */
function failureMessage(t: TranslateFn, error: Error): string {
  if (!isApiError(error)) return error.message;
  const shared = writeRefusal(error);
  if (shared !== undefined) return shared;
  switch (error.kind) {
    case 'conflict':
      // Server details are phrases; the dialogs follow them with a sentence.
      return /[.!?]$/.test(error.detail) ? error.detail : `${error.detail}.`;
    case 'forbidden':
      return t('records.refusal.forbidden');
    case 'not_found':
      return t('records.refusal.notFound');
    case 'validation':
      return Object.values(error.fieldErrors)[0]?.[0] ?? t('records.refusal.validation');
    default:
      return t('records.refusal.other');
  }
}

/**
 * Whether the client knows the write did not happen. After a lost connection,
 * an answer the API did not give itself, or the API's own 500 (it commits
 * before its last steps), it does not, and saying "unchanged" would invite the
 * doctor to sign or amend twice.
 */
const outcomeKnown = (error: Error): boolean => !createUnconfirmed(error);

/**
 * The refusal, followed by `unchanged` only when that is known to be true.
 * Otherwise that the outcome is not known, and what to check (`checkFirst`):
 * never `failureMessage`, whose text for a 500 is "Nothing was changed".
 */
function refusalWithOutcome(
  t: TranslateFn,
  error: Error,
  unchanged: string,
  checkFirst?: string,
): string {
  if (outcomeKnown(error)) return `${failureMessage(t, error)} ${unchanged}`;
  const unknown = writeRefusal(error) ?? t('ui.refusal.unknownWrite');
  return checkFirst === undefined ? unknown : `${unknown} ${checkFirst}`;
}

export function useRecordLifecycleActions() {
  const t = useT();
  const { toast } = useToast();
  const { profile } = useDoctorProfile();
  const clinician = profile.fullName || 'Doctor';

  const signNote = useSignNoteMutation();
  const amendRecord = useAmendRecordMutation();
  const setStatus = useSetRecordStatusMutation();

  const [signing, setSigning] = useState<RecordClinicalNote | null>(null);
  const [amending, setAmending] = useState<MedicalRecord | null>(null);
  const [signError, setSignError] = useState<string | null>(null);
  const [amendError, setAmendError] = useState<string | null>(null);
  const [amendKeys] = useState(createEntryKeys);

  const openSign = useCallback((note: RecordClinicalNote) => {
    setSignError(null);
    setSigning(note);
  }, []);

  const openAmend = useCallback((record: MedicalRecord) => {
    // A new opening is a new addendum, even with the same text.
    amendKeys.forget();
    setAmendError(null);
    setAmending(record);
  }, [amendKeys]);

  const confirmSign = useCallback(
    (signable: SignableNote) => {
      signNote.mutate(signable, {
        onSuccess: (updated) => {
          toast({
            variant: 'success',
            title: t('records.sign.done.title'),
            description: t('records.sign.done.body', {
              name: inline(clinician),
              id: updated.id,
            }),
          });
          setSigning(null);
          setSignError(null);
        },
        onError: (error) => {
          setSignError(
            refusalWithOutcome(t, error, t('records.sign.unchanged'), t('records.sign.checkFirst')),
          );
          toast({
            variant: 'error',
            title: t('records.sign.refused'),
            description: outcomeKnown(error)
              ? t('records.sign.unchanged')
              : t('records.sign.checkFirst'),
          });
        },
      });
    },
    [signNote, clinician, toast, t],
  );

  const confirmAmend = useCallback(
    (title: string, body: string) => {
      const record = amending;
      if (record === null) return;
      amendRecord.mutate(
        {
          recordId: record.id,
          title,
          body,
          author: clinician,
          idempotencyKey: amendKeys.keyFor([record.id, title.trim(), body.trim()]),
        },
        {
          onSuccess: () => {
            toast({
              variant: 'success',
              title: t('records.amend.done.title'),
              description: t('records.amend.done.body'),
            });
            setAmending(null);
            setAmendError(null);
          },
          onError: (error) => {
            setAmendError(
              refusalWithOutcome(t, error, t('records.unchanged'), t('records.amend.checkFirst')),
            );
            toast({
              variant: 'error',
              title: t('records.amend.refused'),
              description: outcomeKnown(error)
                ? t('records.unchanged')
                : t('records.amend.checkFirst'),
            });
          },
        },
      );
    },
    [amendRecord, amendKeys, amending, clinician, toast, t],
  );

  const changeStatus = useCallback(
    (record: MedicalRecord, status: MedicalRecordStatus) => {
      setStatus.mutate(
        { recordId: record.id, status, actor: clinician },
        {
          onSuccess: (updated) =>
            toast({
              variant: 'success',
              title: t('records.status.changed', {
                id: updated.id,
                status: t(RECORD_STATUS_META[status].labelKey).toLowerCase(),
              }),
            }),
          onError: (error) =>
            toast({
              variant: 'error',
              title: t('records.status.refused'),
              description: refusalWithOutcome(t, error, t('records.unchanged')),
            }),
        },
      );
    },
    [setStatus, clinician, toast, t],
  );

  return {
    clinician,
    signing,
    amending,
    signError,
    amendError,
    signSubmitting: signNote.isPending,
    amendSubmitting: amendRecord.isPending,
    statusSubmitting: setStatus.isPending,
    openSign,
    openAmend,
    closeSign: useCallback(() => {
      if (!signNote.isPending) setSigning(null);
    }, [signNote.isPending]),
    closeAmend: useCallback(() => {
      if (!amendRecord.isPending) setAmending(null);
    }, [amendRecord.isPending]),
    confirmSign,
    confirmAmend,
    changeStatus,
  } as const;
}
