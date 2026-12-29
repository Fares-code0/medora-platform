import { type DataTableColumn } from '@/components/ui';
import type { TranslateFn } from '@/i18n';
import { formatDate, localizedRelativeDayLabel } from '@/utils/dates';

import { type LabTest } from '../model/types';

import {
  LabCategoryCell,
  LabFlagCell,
  LabPatientCell,
  LabPriorityBadge,
  LabReviewCell,
  LabStatusBadge,
  LabTestNameCell,
} from './LabCells';
import { LabRowActions, type LabRowActionsProps } from './LabRowActions';

/**
 * Column set for the laboratory DataTable. Configuration only — cell
 * components live in LabCells / LabRowActions. Built via a factory
 * because the actions column needs the page's navigation callback.
 *
 * **Column order follows UX §2.6**: "flag badge · patient · test/panel name ·
 * result summary · collected date · received date · review status · ⋯". Flag
 * leads because the first question a doctor asks a worklist is "is anything
 * wrong here", and the result summary ("3 of 24 abnormal") rides inside the
 * flag cell rather than taking a column of its own.
 *
 * The Category, Ordered-by and Priority columns the Phase-7 table carried are
 * kept — they are filterable and were already load-bearing — but flag and
 * review now sit at the two ends where they are scanned.
 */
export function buildLabColumns(callbacks: {
  /** The headers' language. */
  t: TranslateFn;
  onOpenTest: (test: LabTest) => void;
  /** Per-row review affordances; omitted, the ⋯ menu is navigation only. */
  rowReview?: ((test: LabTest) => LabRowActionsProps['review']) | undefined;
}): ReadonlyArray<DataTableColumn<LabTest>> {
  const { t } = callbacks;
  return [
    { id: 'flag', header: t('labs.field.flag'), width: '150px', cell: (test) => <LabFlagCell test={test} /> },
    { id: 'id', header: t('labs.field.labId'), sortable: true, mono: true, cell: (test) => test.id },
    {
      id: 'patient',
      header: t('labs.field.patient'),
      sortable: true,
      width: '200px',
      cell: (test) => <LabPatientCell test={test} />,
      /*
       * The row's identity for assistive tech: a screen reader reading any
       * other cell in this row announces the patient with it. Without it a
       * 13-column worklist reads "Completed" with no way to hear whose result
       * that is (DS §8.19 / DataTable's `rowHeader`, built in wave 2c-a and
       * until now used by nothing).
       */
      rowHeader: true,
    },
    { id: 'mrn', header: t('labs.field.mrn'), sortable: true, mono: true, cell: (test) => test.patient.mrn },
    {
      id: 'testName',
      header: t('labs.field.testName'),
      sortable: true,
      width: '220px',
      cell: (test) => <LabTestNameCell test={test} />,
    },
    {
      id: 'category',
      header: t('labs.field.category'),
      sortable: true,
      cell: (test) => <LabCategoryCell test={test} />,
    },
    {
      id: 'orderedBy',
      header: t('labs.field.orderedBy'),
      sortable: true,
      cell: (test) => <span className="whitespace-nowrap text-text-secondary">{test.orderedBy}</span>,
    },
    {
      id: 'requestedDate',
      header: t('labs.field.requested'),
      sortable: true,
      cell: (test) => (
        <div className="min-w-0">
          <p className="whitespace-nowrap text-body-sm tabular-nums">
            {formatDate(test.requestedDate)}
          </p>
          <p className="text-caption text-text-tertiary">{localizedRelativeDayLabel(test.requestedDate)}</p>
        </div>
      ),
    },
    {
      id: 'completedDate',
      header: t('labs.field.completed'),
      sortable: true,
      cell: (test) =>
        test.completedDate ? (
          <div className="min-w-0">
            <p className="whitespace-nowrap text-body-sm tabular-nums">
              {formatDate(test.completedDate)}
            </p>
            <p className="text-caption text-text-tertiary">{localizedRelativeDayLabel(test.completedDate)}</p>
          </div>
        ) : (
          <span className="text-text-tertiary">—</span>
        ),
    },
    { id: 'status', header: t('labs.field.status'), sortable: true, cell: (test) => <LabStatusBadge test={test} /> },
    {
      id: 'priority',
      header: t('labs.field.priority'),
      sortable: true,
      cell: (test) => <LabPriorityBadge test={test} />,
    },
    {
      id: 'review',
      header: t('labs.field.review'),
      width: '160px',
      cell: (test) => <LabReviewCell test={test} />,
    },
    {
      id: 'actions',
      header: t('labs.field.actions'),
      align: 'right',
      width: '190px',
      cell: (test) => (
        <LabRowActions
          test={test}
          onOpenTest={callbacks.onOpenTest}
          review={callbacks.rowReview?.(test)}
        />
      ),
    },
  ];
}
