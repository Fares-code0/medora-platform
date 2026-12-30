import { Fact, FactGrid } from '@/components/patterns';
import { Avatar, LinkButton } from '@/components/ui';
import { useDirection, useT } from '@/i18n';
import { routes } from '@/routes';

import type { LabTest } from '../../model/types';

import { LabSectionCard } from './LabSectionCard';

/**
 * Patient summary — the identity context for the lab order. Links to the
 * full Patient Profile (UX: results are always traceable to the person).
 */
export function LabPatientSummaryCard({ test }: { test: LabTest }) {
  const t = useT();
  const dir = useDirection();
  const { patient } = test;
  return (
    <LabSectionCard
      title={t('labs.patientCard.title')}
      actions={
        <LinkButton href={routes.doctor.patient(patient.id)} variant="ghost" size="sm">
          {t('labs.action.viewProfile')}
        </LinkButton>
      }
    >
      <div className="flex items-center gap-3">
        <Avatar name={patient.name} size="md" decorative />
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-text-primary">{patient.name}</p>
          <p className="text-caption text-text-primary">
            <span className="font-mono">{t('labs.mrn', { mrn: patient.mrn })}</span> ·{' '}
            <span className="font-mono">{patient.id}</span>
          </p>
        </div>
      </div>
      <FactGrid>
        <Fact label={t('labs.patientCard.age')}>
          <span dir={dir}>{t('labs.patientCard.years', { count: patient.age })}</span>
        </Fact>
        <Fact label={t('labs.patientCard.gender')}>{t(
            patient.gender === 'female'
              ? 'appointments.patient.female'
              : 'appointments.patient.male',
          )}</Fact>
        <Fact label={t('labs.patientCard.bloodType')}>
          <span dir="ltr">{patient.bloodType}</span>
        </Fact>
        <Fact label={t('labs.patientCard.phone')} truncate={false}>
          <span className="font-mono" dir="ltr">
            {patient.phone}
          </span>
        </Fact>
      </FactGrid>
    </LabSectionCard>
  );
}
