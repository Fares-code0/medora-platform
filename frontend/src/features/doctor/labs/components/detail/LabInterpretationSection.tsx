import { useT } from '@/i18n';

import type { LabTest } from '../../model/types';

import { EmptySectionNote, LabSectionCard } from './LabSectionCard';

/** Interpretation — the lab's narrative summary of the released result. */
export function LabInterpretationSection({ test }: { test: LabTest }) {
  const t = useT();
  return (
    <LabSectionCard title={t('labs.interpretation.title')}>
      {test.interpretation === null ? (
        <EmptySectionNote>{t('labs.interpretation.empty')}</EmptySectionNote>
      ) : (
        <p className="text-body-sm text-text-secondary">{test.interpretation}</p>
      )}
    </LabSectionCard>
  );
}
