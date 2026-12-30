import { EmptyState } from '@/components/feedback';
import { StatusBadge } from '@/components/patterns';
import { DataTable, type DataTableColumn } from '@/components/ui';
import { type TranslateFn, useT } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { MEDICATION_STATUS_META, type MedicationRecord } from '../../model/profile-types';

/**
 * Medications tab — read-only medication list (prescribing flows are the
 * Phase 7 pharmacy feature). Columns per the Phase 4 spec.
 */

const buildColumns = (t: TranslateFn): ReadonlyArray<DataTableColumn<MedicationRecord>> => [
  {
    id: 'name',
    header: t('patients.medications.medication'),
    cell: (medication) => <span className="font-medium">{medication.name}</span>,
  },
  {
    id: 'dosage',
    header: t('patients.medications.dosage'),
    cell: (medication) => <span dir="ltr">{medication.dosage}</span>,
  },
  {
    id: 'frequency',
    header: t('patients.medications.frequency'),
    cell: (medication) => medication.frequency,
  },
  {
    id: 'start',
    header: t('patients.medications.start'),
    cell: (medication) => (
      <span className="whitespace-nowrap tabular-nums">{formatDate(medication.startDate)}</span>
    ),
  },
  {
    id: 'end',
    header: t('patients.medications.end'),
    cell: (medication) =>
      medication.endDate === null ? (
        <span className="text-text-tertiary">{t('patients.medications.ongoing')}</span>
      ) : (
        <span className="whitespace-nowrap tabular-nums">{formatDate(medication.endDate)}</span>
      ),
  },
  {
    id: 'prescriber',
    header: t('patients.medications.prescribedBy'),
    cell: (medication) => (
      <span className="whitespace-nowrap text-text-secondary">{medication.prescribedBy}</span>
    ),
  },
  {
    id: 'status',
    header: t('appointments.column.status'),
    cell: (medication) => {
      const meta = MEDICATION_STATUS_META[medication.status];
      return <StatusBadge status={meta.kind} label={t(meta.labelKey)} />;
    },
  },
];

export function MedicationsTab({ medications }: { medications: readonly MedicationRecord[] }) {
  const t = useT();
  return (
    <DataTable
      caption={t('patients.medications.tableCaption')}
      columns={buildColumns(t)}
      rows={medications}
      getRowId={(medication) => medication.id}
      emptyState={
        <EmptyState
          title={t('patients.medications.emptyTitle')}
          description={t('patients.medications.emptyBody')}
        />
      }
    />
  );
}
