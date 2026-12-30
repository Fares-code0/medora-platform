import { useEffect, useState } from 'react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import { Button, Checkbox, Modal, Textarea } from '@/components/ui';
import { useT, useTx } from '@/i18n';
import { formatDate } from '@/utils/dates';

import {
  REVIEW_BLOCKED_META,
  assessReviewability,
  criticalResults,
  type ReviewableTest,
} from '../model/review';
import { LAB_RESULT_FLAG_META, type LabTest } from '../model/types';

/**
 * "Mark reviewed" (D-11, UX §2.6) — and the shape of it changes with the
 * result, which is the whole point.
 *
 * A result with nothing out of range is one button: there is nothing to
 * acknowledge, and making a doctor tick a box to confirm a normal CBC is how
 * confirmation steps stop being read. A result carrying a **critical** value
 * is a different screen: every critical analyte is listed with its own
 * checkbox, and a note saying what was done about it is required.
 *
 * **Fail closed.** The confirm button is not merely disabled while the ticks
 * are missing — there is no `ReviewableTest` to submit, because
 * `assessReviewability` is the only producer of one and it refuses. The
 * button reflects that state; it does not create it. `onConfirm` is typed to
 * take the value, so a future refactor that re-enables the button cannot
 * accidentally submit anything.
 *
 * The dialog stays open and busy while the write runs (`ConfirmationDialog`'s
 * `loading` contract), and the caller closes it only on success — a failed
 * write leaves the doctor looking at the same unreviewed result, which is
 * what UX §2.6 asks for.
 */

export interface MarkReviewedDialogProps {
  open: boolean;
  test: LabTest | null;
  reviewer: string;
  onClose: () => void;
  onConfirm: (reviewable: ReviewableTest) => void;
  submitting: boolean;
  /** Set when the last attempt failed; the dialog stays open and says so. */
  errorMessage: string | null;
  /** The write may have been applied, so the alert must not say it was not. */
  outcomeUnknown?: boolean;
}

export function MarkReviewedDialog({
  open,
  test,
  reviewer,
  onClose,
  onConfirm,
  submitting,
  errorMessage,
  outcomeUnknown = false,
}: MarkReviewedDialogProps) {
  const t = useT();
  const tx = useTx();
  const [acknowledged, setAcknowledged] = useState<readonly string[]>([]);
  const [note, setNote] = useState('');

  /*
   * Reset per result, not per open: the dialog is reused across rows, and an
   * acknowledgment ticked for one patient's potassium must never carry into
   * the next patient's. Keyed on the id so re-opening the SAME result after a
   * failed write keeps what was typed.
   */
  useEffect(() => {
    setAcknowledged([]);
    setNote('');
  }, [test?.id]);

  if (test === null) return null;

  const critical = criticalResults(test);
  const { reviewable, blockedBy } = assessReviewability({
    test,
    reviewedBy: reviewer,
    acknowledgedCriticalIds: acknowledged,
    note,
  });

  const toggle = (resultId: string) =>
    setAcknowledged((previous) =>
      previous.includes(resultId)
        ? previous.filter((id) => id !== resultId)
        : [...previous, resultId],
    );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(critical.length > 0 ? 'labs.markReview.titleCritical' : 'labs.markReview.title')}
      description={t('labs.testWithMrn', {
        test: test.testName,
        id: test.id,
        patient: test.patient.name,
        mrn: test.patient.mrn,
      })}
      size="md"
      role="alertdialog"
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.goBack')}
          </Button>
          <Button
            loading={submitting}
            disabled={reviewable === null}
            onClick={() => {
              if (reviewable !== null) onConfirm(reviewable);
            }}
          >
            {t(critical.length > 0 ? 'labs.markReview.confirmCritical' : 'labs.action.markReviewed')}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {errorMessage !== null ? (
          <Alert variant="error" critical title={outcomeUnknown ? t('ui.refusal.unknownTitle') : t('labs.markReview.failed')}>
            {errorMessage}
            {outcomeUnknown ? null : ` ${t('labs.markReview.nothingRecorded')}`}
          </Alert>
        ) : null}

        {critical.length > 0 ? (
          <>
            <Alert
              variant="error"
              critical
              title={t('labs.markReview.criticalCount', { count: critical.length })}
            >
              {t('labs.markReview.criticalBody')}
            </Alert>

            <fieldset className="min-w-0">
              <legend className="mb-2 text-body-sm font-medium text-text-primary">
                {t('labs.markReview.criticalLegend')}
              </legend>
              <Stack gap={2}>
                {critical.map((result) => (
                  <div
                    key={result.id}
                    className="rounded-surface border border-error bg-error-subtle p-3"
                  >
                    <Checkbox
                      checked={acknowledged.includes(result.id)}
                      onChange={() => toggle(result.id)}
                      disabled={submitting}
                      label={`${result.analyte} ${result.value}${result.unit ? ` ${result.unit}` : ''}`}
                      description={t('labs.markReview.acknowledge', {
                        range: `${result.referenceRange.text}${result.unit ? ` ${result.unit}` : ''}`,
                      })}
                    />
                    <div className="mt-2 ps-7">
                      <StatusBadge
                        status={LAB_RESULT_FLAG_META[result.flag].kind}
                        label={t(LAB_RESULT_FLAG_META[result.flag].labelKey)}
                      />
                    </div>
                  </div>
                ))}
              </Stack>
            </fieldset>

            <Textarea
              label={t('labs.markReview.noteLabel')}
              required
              rows={3}
              value={note}
              disabled={submitting}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t('labs.markReview.notePlaceholder')}
              helperText={t('labs.markReview.noteHelp')}
            />
          </>
        ) : (
          <p className="text-body-sm text-text-secondary">
            {tx('labs.markReview.normalBody', {
              count: test.results.length,
              reviewer: <span className="font-medium text-text-primary">{reviewer}</span>,
              date: formatDate(test.collectedDate ?? test.requestedDate),
            })}
          </p>
        )}

        {reviewable === null && blockedBy !== 'no-reviewer' ? (
          <p role="status" className="text-caption text-text-tertiary">
            {t(REVIEW_BLOCKED_META[blockedBy])}
          </p>
        ) : null}
      </Stack>
    </Modal>
  );
}
