import { useMemo, useState } from 'react';

import { Stethoscope } from 'lucide-react';

import { ErrorState, Skeleton } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Radio, RadioGroup, SearchInput, Select } from '@/components/ui';
import { usePatientDirectoryQuery, type Patient } from '@/features/shared-domain/patient-identity';
import { isolateLtr, useIsRtl, useT } from '@/i18n';

import { toAppointmentPatient, type BookingIssues } from '../../model/booking';
import { DEPARTMENTS, type AppointmentPatientSnapshot } from '../../model/types';

/**
 * Step 1 — Patient & doctor.
 *
 * The patient is a radio group over the directory (the doctor's own caseload
 * when live), searchable by name, MRN or id — the record flow's picker, for
 * its reason: single choice, arrow-key operable, no custom keyboard code.
 *
 * The doctor is shown, not chosen. `POST /appointments` books into the
 * *caller's* schedule and the API has no way to read or book another
 * doctor's, so a doctor picker here would offer choices the server cannot
 * honour.
 */
export interface BookingPatientStepProps {
  readonly selectedPatientId: string | null;
  readonly onSelectPatient: (patient: AppointmentPatientSnapshot) => void;
  readonly department: string;
  /** The doctor's own department, on offer whether or not the list has it. */
  readonly ownDepartment: string;
  readonly onDepartmentChange: (department: string) => void;
  readonly doctorName: string;
  readonly doctorSpecialty: string;
  readonly issues: BookingIssues;
}

const NO_PATIENTS: readonly Patient[] = [];

export function BookingPatientStep({
  selectedPatientId,
  onSelectPatient,
  department,
  ownDepartment,
  onDepartmentChange,
  doctorName,
  doctorSpecialty,
  issues,
}: BookingPatientStepProps) {
  const t = useT();
  const rtl = useIsRtl();
  const [query, setQuery] = useState('');
  const directory = usePatientDirectoryQuery();
  const patients = directory.data ?? NO_PATIENTS;

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return patients;
    return patients.filter(
      (patient) =>
        patient.name.toLowerCase().includes(needle) ||
        patient.mrn.toLowerCase().includes(needle) ||
        patient.id.toLowerCase().includes(needle),
    );
  }, [patients, query]);

  const departments =
    ownDepartment === '' || DEPARTMENTS.includes(ownDepartment)
      ? DEPARTMENTS
      : [ownDepartment, ...DEPARTMENTS];

  return (
    <Stack gap={6}>
      <section aria-labelledby="booking-patient-heading">
        <h3 id="booking-patient-heading" className="text-body font-semibold text-text-primary">
          {t('appointments.column.patient')}
        </h3>
        <div className="mt-3">
          {directory.isPending ? (
            <Stack gap={3} aria-busy="true" aria-label={t('appt.patient.loading')}>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </Stack>
          ) : directory.isError ? (
            <ErrorState
              title={t('appt.patient.loadError')}
              error={directory.error}
              onRetry={() => void directory.refetch()}
            />
          ) : patients.length === 0 ? (
            <p className="text-body-sm text-text-secondary">{t('appt.patient.empty')}</p>
          ) : (
            <Stack gap={4}>
              <SearchInput
                label={t('appt.patient.find')}
                placeholder={t('appt.patient.findPlaceholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onClear={() => setQuery('')}
                helperText={t('appt.patient.shown', {
                  shown: matches.length,
                  total: patients.length,
                })}
              />
              {matches.length === 0 ? (
                <p className="text-body-sm text-text-secondary" role="status">
                  {t('appt.patient.noMatch', { query: query.trim() })}
                </p>
              ) : null}
              <RadioGroup
                label={t('appointments.column.patient')}
                name="booking-patient"
                required
                value={selectedPatientId}
                onChange={(value) => {
                  const patient = patients.find((candidate) => candidate.id === value);
                  if (patient !== undefined) onSelectPatient(toAppointmentPatient(patient));
                }}
                error={issues.patient}
              >
                <div className="max-h-[22rem] overflow-y-auto pe-1">
                  {matches.map((patient) => (
                    <Radio
                      key={patient.id}
                      value={patient.id}
                      label={t('appt.patient.option', {
                        name: patient.name,
                        mrn: rtl ? isolateLtr(patient.mrn) : patient.mrn,
                      })}
                      description={[
                        isolateLtr(patient.id),
                        t('appointments.patient.age', { count: patient.age }),
                        t(
                          patient.gender === 'female'
                            ? 'appointments.patient.femaleShort'
                            : 'appointments.patient.maleShort',
                        ),
                        ...(patient.phone === '' ? [] : [isolateLtr(patient.phone)]),
                      ].join(' · ')}
                    />
                  ))}
                </div>
              </RadioGroup>
            </Stack>
          )}
        </div>
      </section>

      <section aria-labelledby="booking-doctor-heading">
        <h3 id="booking-doctor-heading" className="text-body font-semibold text-text-primary">
          {t('appointmentDetail.doctor')}
        </h3>
        <div className="mt-3 flex items-start gap-3 rounded-surface border border-border bg-surface-sunken p-4">
          <Stethoscope aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="text-body-sm font-medium text-text-primary">{doctorName}</p>
            <p className="text-caption text-text-secondary">
              {doctorSpecialty === ''
                ? t('appt.patient.yourSchedule')
                : t('appt.patient.specialtySchedule', { specialty: doctorSpecialty })}
            </p>
            <p className="mt-1 text-caption text-text-secondary">{t('appt.patient.ownSchedule')}</p>
          </div>
        </div>
      </section>

      <Select
        label={t('appointments.column.department')}
        required
        placeholder={t('records.new.visit.departmentPlaceholder')}
        value={department === '' ? null : department}
        onChange={onDepartmentChange}
        options={departments.map((value) => ({ value, label: value }))}
        error={issues.department}
        containerClassName="max-w-md"
      />
    </Stack>
  );
}
