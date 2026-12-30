import { Fact, FactGrid } from '@/components/patterns';
import { Avatar, LinkButton } from '@/components/ui';
import { useT } from '@/i18n';
import { routes } from '@/routes';

import { inline } from '../../model/localize';
import type { MedicalRecord } from '../../model/types';

import { RecordSectionCard } from './RecordSectionCard';

/**
 * Patient summary — the identity context for the record. Links to the
 * full Patient Profile (UX: records are always traceable to the person).
 */
export function RecordPatientSummaryCard({ record }: { record: MedicalRecord }) {
  const t = useT();
  const { patient } = record;
  return (
    <RecordSectionCard
      title={t('records.detail.patientSummary')}
      actions={
        <LinkButton href={routes.doctor.patient(patient.id)} variant="ghost" size="sm">
          {t('records.action.viewProfile')}
        </LinkButton>
      }
    >
      <div className="flex items-center gap-3">
        <Avatar name={patient.name} size="md" decorative />
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-text-primary">{patient.name}</p>
          <p className="text-caption text-text-primary">
            <span className="font-mono">
              {t('admin.queue.mrn', { mrn: inline(patient.mrn) })}
            </span> ·{' '}
            <span className="font-mono">{patient.id}</span>
          </p>
        </div>
      </div>
      <FactGrid>
        <Fact label={t('records.field.age')}>
          {/* The unit is a word, so the line runs in that word's direction. */}
          <span dir="auto">{t('records.years', { count: patient.age })}</span>
        </Fact>
        <Fact label={t('records.field.gender')}>{t(
            patient.gender === 'female'
              ? 'appointments.patient.female'
              : 'appointments.patient.male',
          )}</Fact>
        <Fact label={t('records.field.bloodType')}>
          <span dir="ltr">{patient.bloodType}</span>
        </Fact>
        <Fact label={t('records.field.phone')} truncate={false}>
          <span className="font-mono" dir="ltr">
            {patient.phone}
          </span>
        </Fact>
      </FactGrid>
    </RecordSectionCard>
  );
}
