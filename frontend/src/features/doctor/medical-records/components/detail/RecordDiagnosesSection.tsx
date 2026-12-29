import { Badge } from '@/components/ui';
import { useT, useTx } from '@/i18n';

import type { MedicalRecord } from '../../model/types';

import { EmptySectionNote, RecordSectionCard } from './RecordSectionCard';

/** Diagnoses — ICD-10 code + label; the primary diagnosis is flagged. */
export function RecordDiagnosesSection({ record }: { record: MedicalRecord }) {
  const t = useT();
  const tx = useTx();
  return (
    <RecordSectionCard title={t('records.field.diagnoses')}>
      {record.diagnoses.length === 0 ? (
        <EmptySectionNote>{t('records.detail.noDiagnoses')}</EmptySectionNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {record.diagnoses.map((diagnosis) => (
            <li
              key={diagnosis.code}
              className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="text-body-sm font-medium text-text-primary">{diagnosis.label}</p>
                <p className="text-caption text-text-primary">
                  {tx('records.detail.icd10', {
                    code: <span className="font-mono">{diagnosis.code}</span>,
                  })}
                </p>
              </div>
              {diagnosis.isPrimary ? <Badge variant="info">{t('records.detail.primary')}</Badge> : null}
            </li>
          ))}
        </ul>
      )}
    </RecordSectionCard>
  );
}
