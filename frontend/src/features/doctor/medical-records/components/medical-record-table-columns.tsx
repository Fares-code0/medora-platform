import { type DataTableColumn } from '@/components/ui';
import { formatLocale, translate, type TranslateFn } from '@/i18n';
import { formatDate, localizedRelativeDayLabel } from '@/utils/dates';

import { type MedicalRecordSummary } from '../model/types';

import {
  RecordDiagnosisCell,
  RecordPatientCell,
  RecordPriorityBadge,
  RecordStatusBadge,
} from './MedicalRecordCells';
import { MedicalRecordRowActions } from './MedicalRecordRowActions';

/**
 * Column set for the medical-records DataTable. Configuration only —
 * cell components live in MedicalRecordCells / MedicalRecordRowActions.
 * Built via a factory because the actions column needs the page's
 * navigation callback.
 *
 * There is no Doctor column. These are the signed-in doctor's records, so
 * naming the doctor on every row spent width the clinical columns needed on
 * what the context already says. The author is still on the record itself,
 * and the Filters drawer still narrows by doctor.
 *
 * Status and priority follow the visit and its diagnosis rather than the
 * department, so the clinical read of a row is on screen beside the summary
 * rail instead of behind the horizontal scroll.
 *
 * Identifiers never wrap — an MRN broken at its hyphen reads as two values.
 */
export function buildMedicalRecordColumns(callbacks: {
  onOpenRecord: (record: MedicalRecordSummary) => void;
  /** The page's translator; without one, the active format locale is read directly. */
  t?: TranslateFn;
}): ReadonlyArray<DataTableColumn<MedicalRecordSummary>> {
  const t: TranslateFn = callbacks.t ?? ((key, params) => translate(formatLocale(), key, params));
  return [
    {
      id: 'id',
      header: t('records.field.recordId'),
      sortable: true,
      mono: true,
      cell: (r) => <span className="whitespace-nowrap">{r.id}</span>,
    },
    {
      id: 'patient',
      header: t('appointments.column.patient'),
      sortable: true,
      width: '220px',
      // A floor on the content as well as the column: the name truncates, so
      // without it an overflowing table squeezed the column to the avatar.
      cell: (r) => (
        <div className="min-w-[12rem]">
          <RecordPatientCell record={r} />
        </div>
      ),
      /*
       * The row's identity for assistive tech: a screen reader reading any
       * other cell in this row announces the patient with it. Without it a
       * 13-column worklist reads "Completed" with no way to hear whose result
       * that is (DS §8.19 / DataTable's `rowHeader`, built in wave 2c-a and
       * until now used by nothing).
       */
      rowHeader: true,
    },
    {
      id: 'mrn',
      header: t('appointments.column.mrn'),
      sortable: true,
      mono: true,
      cell: (r) => <span className="whitespace-nowrap">{r.patient.mrn}</span>,
    },
    {
      id: 'visitDate',
      header: t('records.field.visitDate'),
      sortable: true,
      cell: (r) => (
        <div className="min-w-0">
          <p className="whitespace-nowrap text-body-sm tabular-nums">{formatDate(r.visitDate)}</p>
          <p className="text-caption text-text-tertiary">{localizedRelativeDayLabel(r.visitDate)}</p>
        </div>
      ),
    },
    {
      id: 'diagnosis',
      header: t('records.field.diagnosis'),
      sortable: true,
      width: '220px',
      cell: (r) => <RecordDiagnosisCell record={r} />,
    },
    {
      id: 'status',
      header: t('appointments.column.status'),
      sortable: true,
      cell: (r) => <RecordStatusBadge record={r} />,
    },
    {
      id: 'priority',
      header: t('appointments.column.priority'),
      sortable: true,
      cell: (r) => <RecordPriorityBadge record={r} />,
    },
    {
      id: 'department',
      header: t('appointments.column.department'),
      sortable: true,
      cell: (r) => <span className="whitespace-nowrap">{r.department}</span>,
    },
    {
      id: 'updatedAt',
      header: t('records.field.lastUpdated'),
      sortable: true,
      cell: (r) => (
        <div className="min-w-0">
          <p className="whitespace-nowrap text-body-sm tabular-nums">{formatDate(r.updatedAt)}</p>
          <p className="text-caption text-text-tertiary">{localizedRelativeDayLabel(r.updatedAt)}</p>
        </div>
      ),
    },
    {
      id: 'actions',
      header: t('appointments.column.actions'),
      align: 'right',
      width: '110px',
      cell: (r) => <MedicalRecordRowActions record={r} onOpenRecord={callbacks.onOpenRecord} />,
    },
  ];
}
