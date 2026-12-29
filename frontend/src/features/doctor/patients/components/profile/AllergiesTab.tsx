import { Plus } from 'lucide-react';

import { Alert, EmptyState } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import { Button, DataTable, type DataTableColumn } from '@/components/ui';
import { type TranslateFn, useT } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { ALLERGY_SEVERITY_META, type AllergyRecord } from '../../model/profile-types';

/**
 * Allergies tab. Critical (severe) allergies additionally render as a
 * non-dismissible error alert above the table — combined with the fixed
 * header strip, severe allergies are visible from every tab (UX 1.5).
 */

const buildColumns = (t: TranslateFn): ReadonlyArray<DataTableColumn<AllergyRecord>> => [
  {
    id: 'allergen',
    header: t('patients.allergies.allergy'),
    cell: (allergy) => <span className="font-medium">{allergy.allergen}</span>,
  },
  {
    id: 'severity',
    header: t('patients.allergies.severity'),
    cell: (allergy) => {
      const meta = ALLERGY_SEVERITY_META[allergy.severity];
      return <StatusBadge status={meta.kind} label={t(meta.labelKey)} />;
    },
  },
  { id: 'reaction', header: t('patients.allergies.reaction'), cell: (allergy) => allergy.reaction },
  {
    id: 'notes',
    header: t('patients.tab.notes'),
    cell: (allergy) =>
      allergy.notes === null ? <span className="text-text-tertiary">—</span> : allergy.notes,
  },
  {
    id: 'recorded',
    header: t('patients.allergies.recorded'),
    cell: (allergy) => (
      <span className="whitespace-nowrap tabular-nums">{formatDate(allergy.recordedAt)}</span>
    ),
  },
];

export interface AllergiesTabProps {
  allergies: readonly AllergyRecord[];
  /** Opens the record-allergy dialog; the button is absent without it. */
  onRecord?: (() => void) | undefined;
}

export function AllergiesTab({ allergies, onRecord }: AllergiesTabProps) {
  const t = useT();
  const severe = allergies.filter((allergy) => allergy.severity === 'severe');

  return (
    <Stack gap={4}>
      {onRecord !== undefined ? (
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" leadingIcon={Plus} onClick={onRecord}>
            {t('patients.allergies.record')}
          </Button>
        </div>
      ) : null}
      {severe.length > 0 ? (
        <Alert
          variant="error"
          critical
          title={t('patients.allergies.severeTitle', {
            list: severe.map((allergy) => allergy.allergen).join(t('patients.listSeparator')),
          })}
        >
          {t('patients.allergies.severeBody')}
        </Alert>
      ) : null}
      <DataTable
        caption={t('patients.allergies.tableCaption')}
        columns={buildColumns(t)}
        rows={allergies}
        getRowId={(allergy) => allergy.id}
        emptyState={
          <EmptyState
            title={t('patients.allergies.emptyTitle')}
            description={t('patients.allergies.emptyBody')}
          />
        }
      />
    </Stack>
  );
}
