import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Modal } from '@/components/ui';
import { useT } from '@/i18n';

import {
  BULK_REFUSAL_META,
  assessReviewability,
  partitionForBulkReview,
  type ReviewableTest,
} from '../model/review';
import type { LabTest } from '../model/types';

/**
 * Bulk review (D-11, UX §2.6: "bulk allowed only for Normal").
 *
 * The rule is enforced by `partitionForBulkReview`, and this dialog exists to
 * show its *other* half. A bulk action that silently reviewed the four normal
 * results and quietly skipped the three abnormal ones would leave a doctor
 * believing their queue was clear; so the refused results are listed, by name
 * and with the reason, and they stay selected afterwards. The count on the
 * button is the count that will actually change.
 *
 * Every eligible test still goes through `assessReviewability` individually,
 * so the bulk path produces the same unforgeable value the single path does —
 * the eligibility rule cannot be applied here and skipped in the service.
 */

export interface BulkReviewDialogProps {
  open: boolean;
  tests: readonly LabTest[];
  reviewer: string;
  onClose: () => void;
  onConfirm: (reviewables: readonly ReviewableTest[]) => void;
  submitting: boolean;
  errorMessage: string | null;
  /** The write may have been applied, so the alert must not say it was not. */
  outcomeUnknown?: boolean;
}

export function BulkReviewDialog({
  open,
  tests,
  reviewer,
  onClose,
  onConfirm,
  submitting,
  errorMessage,
  outcomeUnknown = false,
}: BulkReviewDialogProps) {
  const t = useT();
  const { eligible, refused } = partitionForBulkReview(tests);

  const reviewables = eligible
    .map(
      (test) =>
        assessReviewability({
          test,
          reviewedBy: reviewer,
          acknowledgedCriticalIds: [],
          note: '',
        }).reviewable,
    )
    .filter((value): value is ReviewableTest => value !== null);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('labs.bulk.title', { count: reviewables.length })}
      description={t('labs.bulk.description')}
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
            disabled={reviewables.length === 0}
            onClick={() => onConfirm(reviewables)}
          >
            {t('labs.bulk.confirm', { count: reviewables.length })}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        {errorMessage !== null ? (
          <Alert variant="error" critical title={outcomeUnknown ? t('ui.refusal.unknownTitle') : t('labs.bulk.failed')}>
            {errorMessage}
            {outcomeUnknown ? null : ` ${t('labs.bulk.stillAwaiting')}`}
          </Alert>
        ) : null}

        {reviewables.length > 0 ? (
          <div>
            <p className="text-body-sm font-medium text-text-primary">
              {t('labs.bulk.willReview')}
            </p>
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {eligible.map((test) => (
                <li key={test.id} className="py-2 first:pt-0 last:pb-0">
                  <p className="text-body-sm text-text-primary">
                    {test.patient.name} — {test.testName}
                  </p>
                  <p className="text-caption text-text-tertiary">
                    <span className="font-mono">{test.id}</span> ·{' '}
                    {t('labs.bulk.valuesInRange', { count: test.results.length })}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Alert variant="warning" title={t('labs.bulk.none.title')}>
            {t('labs.bulk.none.body')}
          </Alert>
        )}

        {refused.length > 0 ? (
          <div>
            <p className="text-body-sm font-medium text-text-primary">
              {t('labs.bulk.willNot')}
            </p>
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {refused.map(({ test, reason }) => (
                <li key={test.id} className="py-2 first:pt-0 last:pb-0">
                  <p className="text-body-sm text-text-primary">
                    {test.patient.name} — {test.testName}
                  </p>
                  <p className="text-caption text-text-tertiary">
                    <span className="font-mono">{test.id}</span> · {t(BULK_REFUSAL_META[reason])}
                  </p>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-caption text-text-tertiary">
              {t('labs.bulk.staySelected')}
            </p>
          </div>
        ) : null}
      </Stack>
    </Modal>
  );
}
