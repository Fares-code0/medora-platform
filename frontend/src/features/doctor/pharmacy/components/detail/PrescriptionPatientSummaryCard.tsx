import { Fact, FactGrid } from '@/components/patterns';
import { Avatar, LinkButton } from '@/components/ui';
import { useT } from '@/i18n';
import { routes } from '@/routes';

import type { Prescription } from '../../model/types';

import { PharmacySectionCard } from './PharmacySectionCard';

/**
 * Patient summary — the identity context for the prescription. Links to
 * the full Patient Profile (UX: prescriptions are always traceable to the
 * person).
 */
export function PrescriptionPatientSummaryCard({ prescription }: { prescription: Prescription }) {
  const t = useT();
  const { patient } = prescription;
  return (
    <PharmacySectionCard
      title={t('pharmacy.patient.summaryTitle')}
      actions={
        <LinkButton href={routes.doctor.patient(patient.id)} variant="ghost" size="sm">
          {t('pharmacy.patient.viewProfile')}
        </LinkButton>
      }
    >
      <div className="flex items-center gap-3">
        <Avatar name={patient.name} size="md" decorative />
        <div className="min-w-0">
          <p className="truncate text-body font-semibold text-text-primary">{patient.name}</p>
          <p className="text-caption text-text-primary">
            <span className="font-mono">
              {t('pharmacy.patient.mrnValue', { mrn: patient.mrn })}
            </span>{' '}
            · <span className="font-mono">{patient.id}</span>
          </p>
        </div>
      </div>
      <FactGrid>
        <Fact label={t('pharmacy.field.age')}>
          {/* Words, not a bare value: the direction is the language’s. */}
          <span dir="auto">{t('pharmacy.patient.ageYears', { count: patient.age })}</span>
        </Fact>
        <Fact label={t('pharmacy.field.gender')}>
          {t(patient.gender === 'female' ? 'pharmacy.patient.female' : 'pharmacy.patient.male')}
        </Fact>
        <Fact label={t('pharmacy.field.bloodType')}>
          <span dir="ltr">{patient.bloodType}</span>
        </Fact>
        <Fact label={t('pharmacy.field.allergies')}>
          {patient.allergies.length > 0
            ? patient.allergies.join(t('pharmacy.listSeparator'))
            : t('pharmacy.patient.noneRecorded')}
        </Fact>
      </FactGrid>
    </PharmacySectionCard>
  );
}
