import type { ReactNode } from 'react';

import { Activity, BellPlus } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Grid, Stack } from '@/components/layout';
import { StatusBadge, Fact, FactGrid } from '@/components/patterns';
import { Badge, Button, Card } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT } from '@/i18n';
import { formatDate, formatTime, localizedRelativeDayLabel } from '@/utils/dates';

import {
  APPOINTMENT_STATUS_META,
  type ClinicalAlert,
  type EmergencyContact,
  type PatientProfileBundle,
} from '../../model/profile-types';

import {
  AllergiesCard,
  CurrentMedicationsCard,
  EmergencyContactsCard,
  InsuranceCard,
  UpcomingAppointmentCard,
} from './ProfileSummaryCards';

/**
 * Overview tab (UX 2.3) — the at-a-glance clinical picture: alerts
 * first (fail-loud, never hidden), then summary, vitals, conditions,
 * and the shared summary cards.
 *
 * It opens by saying whose record this is (WEB-8): one patient has one
 * Medical Record per hospital (DR-03), and a summary that read as the
 * patient's complete history would invite a decision on missing data.
 */
export function OverviewTab({
  bundle,
  onViewMedications,
  onRecordVitals,
  onRaiseAlert,
  onAddContact,
  onEditContact,
  onRemoveContact,
  onResolveAlert,
}: {
  bundle: PatientProfileBundle;
  onViewMedications: () => void;
  /** Opens the record-vitals dialog; the action is absent without it. */
  onRecordVitals?: (() => void) | undefined;
  /** Opens the raise-alert dialog; the action is absent without it. */
  onRaiseAlert?: (() => void) | undefined;
  /** Opens the contact dialog to add; the action is absent without it. */
  onAddContact?: (() => void) | undefined;
  /** Opens the contact dialog on one contact; the action is absent without it. */
  onEditContact?: ((contact: EmergencyContact) => void) | undefined;
  /** Opens the remove-contact confirmation; the action is absent without it. */
  onRemoveContact?: ((contact: EmergencyContact) => void) | undefined;
  /** Opens the resolve-alert confirmation; the action is absent without it. */
  onResolveAlert?: ((alert: ClinicalAlert) => void) | undefined;
}) {
  const t = useT();
  const { patient, profile } = bundle;
  const recordVitals =
    onRecordVitals === undefined ? undefined : (
      <Button variant="ghost" size="sm" leadingIcon={Activity} onClick={onRecordVitals}>
        {t('patients.overview.recordVitals')}
      </Button>
    );
  const recentVisits = profile.appointments
    .filter((appointment) => appointment.status === 'completed')
    .slice(0, 3);

  return (
    <Stack gap={4}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-text-secondary">{t('patients.overview.provenance')}</p>
        {onRaiseAlert !== undefined ? (
          <Button variant="secondary" size="sm" leadingIcon={BellPlus} onClick={onRaiseAlert}>
            {t('patients.overview.raiseAlert')}
          </Button>
        ) : null}
      </div>
      {profile.alerts.map((alert) => (
        <Alert
          key={alert.id}
          variant={alert.severity === 'critical' ? 'error' : 'warning'}
          critical={alert.severity === 'critical'}
          title={alert.message}
          actions={
            onResolveAlert === undefined ? undefined : (
              <Button
                variant="ghost"
                size="sm"
                // Several banners can share the page; the name says which one.
                aria-label={t('patients.overview.resolveNamed', { message: alert.message })}
                onClick={() => onResolveAlert(alert)}
              >
                {t('patients.overview.resolve')}
              </Button>
            )
          }
        />
      ))}

      {profile.summary === '' ? null : (
        <Card padding="compact" title={t('patients.overview.summary')}>
          <p className="text-body-sm leading-relaxed text-text-secondary">{profile.summary}</p>
        </Card>
      )}

      <Grid columns={{ base: 1, md: 2 }} gap={4}>
        {profile.vitals === null ? (
          <Card padding="compact" title={t('patients.overview.vitals')} headerAction={recordVitals}>
            <p className="text-body-sm text-text-secondary">{t('patients.overview.noVitals')}</p>
          </Card>
        ) : (
          <Card
            padding="compact"
            title={t('patients.overview.vitals')}
            subtitle={t('patients.overview.recordedOn', {
              date: formatDate(profile.vitals.recordedAt),
            })}
            headerAction={recordVitals}
          >
            <FactGrid>
              <Fact label={t('patients.vitals.bloodPressure')}>
                <VitalValue>{profile.vitals.bloodPressure}</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.heartRate')}>
                <VitalValue>{profile.vitals.heartRateBpm} bpm</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.temperature')}>
                <VitalValue>{profile.vitals.temperatureC} °C</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.respiratoryRate')}>
                <VitalValue>{profile.vitals.respiratoryRate} /min</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.spo2')}>
                <VitalValue>{profile.vitals.oxygenSaturation}%</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.bmi')}>
                <VitalValue>{profile.vitals.bmi ?? '—'}</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.weight')}>
                <VitalValue>{profile.vitals.weightKg} kg</VitalValue>
              </Fact>
              <Fact label={t('patients.vitals.height')}>
                <VitalValue>{profile.vitals.heightCm} cm</VitalValue>
              </Fact>
            </FactGrid>
          </Card>
        )}

        <Card
          padding="compact"
          title={t('patients.overview.chronic')}
          subtitle={
            profile.conditionsUnavailable === true
              ? undefined
              : t('patients.overview.chronicCount', { count: patient.chronicConditions.length })
          }
        >
          {profile.conditionsUnavailable === true ? (
            <Alert variant="warning" title={t('patients.overview.chronicUnavailable')} />
          ) : patient.chronicConditions.length === 0 ? (
            <p className="text-body-sm text-text-secondary">{t('patients.overview.noChronic')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {patient.chronicConditions.map((condition) => (
                <Badge key={condition} variant="info" dot>
                  {condition}
                </Badge>
              ))}
            </div>
          )}
        </Card>

        <AllergiesCard allergies={profile.allergies} />
        <CurrentMedicationsCard
          medications={profile.medications}
          activeCount={profile.activeMedicationCount}
          onViewAll={onViewMedications}
        />
        <EmergencyContactsCard
          contacts={profile.emergencyContacts}
          onAdd={onAddContact}
          onEdit={onEditContact}
          onRemove={onRemoveContact}
        />
        <InsuranceCard insurance={profile.insurance} />

        <Card
          padding="compact"
          title={t('patients.overview.recentVisits')}
          subtitle={recentVisits.length === 0 ? undefined : t('patients.overview.recentVisitsHint')}
        >
          {recentVisits.length === 0 ? (
            <p className="text-body-sm text-text-secondary">{t('patients.overview.noVisits')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {recentVisits.map((visit) => {
                const meta = APPOINTMENT_STATUS_META[visit.status];
                return (
                  <li
                    key={visit.id}
                    className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="text-body-sm font-medium text-text-primary">
                        {visitTypeLabel(t, visit.type)} · {visit.department}
                      </p>
                      <p className="text-caption text-text-tertiary">
                        {formatDate(visit.dateTime)} {formatTime(visit.dateTime)} ·{' '}
                        {localizedRelativeDayLabel(visit.dateTime)}
                      </p>
                    </div>
                    <StatusBadge status={meta.kind} label={meta.label} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <UpcomingAppointmentCard appointments={profile.appointments} />
      </Grid>
    </Stack>
  );
}

/**
 * A measurement and its unit, pinned left-to-right. The run is Latin-only and
 * starts with a digit, so on an RTL page the bidi algorithm would put the
 * unit first ("bpm 68", "min/ 13"); `docs/handoff/i18n.md` §5.
 */
function VitalValue({ children }: { children: ReactNode }) {
  return (
    <span className="tabular-nums" dir="ltr">
      {children}
    </span>
  );
}
