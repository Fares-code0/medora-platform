import { Stack } from '@/components/layout';
import { Fact, FactGrid } from '@/components/patterns';
import { Avatar, Card } from '@/components/ui';
import { useT, useTx } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { primaryEmergencyContact, type PatientProfileBundle } from '../../model/profile-types';

import {
  AllergiesCard,
  CurrentMedicationsCard,
  EmergencyContactCard,
  UpcomingAppointmentCard,
} from './ProfileSummaryCards';

/**
 * Persistent patient summary — the P2 left column (sticky on lg+,
 * stacked below the tabs on smaller screens). Photo, contact identity,
 * blood group, allergies, current medications, emergency contact, and
 * the next appointment.
 */
export function PatientSummarySidebar({
  bundle,
  onViewMedications,
}: {
  bundle: PatientProfileBundle;
  onViewMedications: () => void;
}) {
  const t = useT();
  const tx = useTx();
  const { patient, profile } = bundle;

  return (
    <Stack gap={4}>
      <Card padding="compact">
        <div className="flex flex-col items-center gap-3 text-center">
          <Avatar name={patient.name} size="xl" />
          <div>
            <p className="text-body font-semibold text-text-primary">{patient.name}</p>
            <p className="font-mono text-caption text-text-primary">
              {tx('appointments.drawer.mrnLine', {
                mrn: <span dir="ltr">{patient.mrn}</span>,
                id: <span dir="ltr">{patient.id}</span>,
              })}
            </p>
          </div>
        </div>
        <FactGrid className="mt-4">
          <Fact label={t('patients.field.phone')} truncate={false}>
            <span className="font-mono" dir="ltr">
              {patient.phone}
            </span>
          </Fact>
          <Fact label={t('staff.directory.column.dateOfBirth')}>
            {formatDate(patient.dateOfBirth)}
          </Fact>
          <Fact label={t('patients.sidebar.bloodGroup')}>
            <span dir="ltr">{patient.bloodType}</span>
          </Fact>
          <Fact label={t('patients.sidebar.registered')}>{formatDate(patient.registeredAt)}</Fact>
        </FactGrid>
      </Card>

      <AllergiesCard allergies={profile.allergies} />
      <CurrentMedicationsCard
        medications={profile.medications}
        activeCount={profile.activeMedicationCount}
        onViewAll={onViewMedications}
      />
      <UpcomingAppointmentCard appointments={profile.appointments} />
      <EmergencyContactCard contact={primaryEmergencyContact(profile.emergencyContacts)} />
    </Stack>
  );
}
