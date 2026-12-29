import { type DataTableColumn } from '@/components/ui';
import type { TranslateFn } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { type PrescriptionSummary } from '../model/types';

import { MedicationCell, PrescriptionPatientCell, PrescriptionStatusBadge } from './PharmacyCells';
import { PrescriptionRowActions } from './PrescriptionRowActions';

/**
 * Column set for the pharmacy DataTable. Configuration only — cell
 * components live in PharmacyCells / PrescriptionRowActions. Built via a
 * factory because the actions column needs the page's navigation
 * callback.
 */
export function buildPrescriptionColumns(
  callbacks: {
    onOpen: (prescription: PrescriptionSummary) => void;
    onRenew?: ((prescription: PrescriptionSummary) => void) | undefined;
    onEnd?: ((prescription: PrescriptionSummary) => void) | undefined;
  },
  t: TranslateFn,
): ReadonlyArray<DataTableColumn<PrescriptionSummary>> {
  return [
    { id: 'id', header: t('pharmacy.field.rxId'), sortable: true, mono: true, cell: (p) => p.id },
    {
      id: 'patient',
      header: t('pharmacy.field.patient'),
      sortable: true,
      width: '200px',
      cell: (p) => <PrescriptionPatientCell prescription={p} />,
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
      header: t('pharmacy.field.mrn'),
      sortable: true,
      mono: true,
      cell: (p) => p.patient.mrn,
    },
    {
      id: 'medication',
      header: t('pharmacy.field.medication'),
      sortable: true,
      width: '200px',
      cell: (p) => <MedicationCell prescription={p} />,
    },
    {
      id: 'dosage',
      header: t('pharmacy.field.dosage'),
      cell: (p) => (
        <span className="whitespace-nowrap tabular-nums" dir="ltr">
          {p.dosage}
        </span>
      ),
    },
    {
      id: 'frequency',
      header: t('pharmacy.field.frequency'),
      cell: (p) => <span className="whitespace-nowrap">{p.frequency}</span>,
    },
    {
      id: 'duration',
      header: t('pharmacy.field.duration'),
      cell: (p) => (
        <span className="whitespace-nowrap tabular-nums" dir="ltr">
          {p.duration}
        </span>
      ),
    },
    {
      id: 'doctor',
      header: t('pharmacy.field.prescribedBy'),
      sortable: true,
      cell: (p) => (
        <span className="whitespace-nowrap text-text-secondary">{p.prescribingDoctor}</span>
      ),
    },
    {
      id: 'startDate',
      header: t('pharmacy.field.start'),
      sortable: true,
      cell: (p) => (
        <span className="whitespace-nowrap text-body-sm tabular-nums">
          {formatDate(p.startDate)}
        </span>
      ),
    },
    {
      id: 'endDate',
      header: t('pharmacy.field.end'),
      sortable: true,
      cell: (p) => (
        <span className="whitespace-nowrap text-body-sm tabular-nums">{formatDate(p.endDate)}</span>
      ),
    },
    {
      id: 'status',
      header: t('pharmacy.field.status'),
      sortable: true,
      cell: (p) => <PrescriptionStatusBadge prescription={p} />,
    },
    {
      id: 'actions',
      header: t('pharmacy.field.actions'),
      align: 'right',
      width: '110px',
      cell: (p) => (
        <PrescriptionRowActions
          prescription={p}
          onOpen={callbacks.onOpen}
          onRenew={callbacks.onRenew}
          onEnd={callbacks.onEnd}
        />
      ),
    },
  ];
}
