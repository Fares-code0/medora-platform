import {
  CalendarPlus,
  EllipsisVertical,
  FileText,
  FlaskConical,
  MessageSquare,
  Pill,
  UserRound,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Dropdown, IconButton, Tooltip, type MenuEntry } from '@/components/ui';
import type { Patient } from '@/features/shared-domain/patient-identity';
import { useT } from '@/i18n';
import { routes } from '@/routes';

/**
 * Per-patient actions — DS §8.19 row-action convention: always visible,
 * never hover-only. Two inline shortcuts (message, schedule) plus the ⋯
 * menu with the full action set.
 *
 * Every destination carries this patient, through the same contract the
 * profile header uses, so a row action and its header twin cannot land in
 * different places: records, labs and prescriptions filter on `?patient=`
 * (each list's own deep-link param), "Send message" opens the patient's
 * thread (D-24) and "Schedule appointment" opens booking with the patient
 * chosen (NEW-06). Before NEW-06/07 the last two went to the bare inbox and
 * book, labs used a `?patientId=` nothing reads, and prescriptions carried
 * no patient at all.
 */
export function PatientRowActions({ patient }: { patient: Patient }) {
  const t = useT();
  const navigate = useNavigate();
  const sendMessage = () => navigate(routes.doctor.composeMessage({ patientId: patient.id }));
  const schedule = () => navigate(routes.doctor.bookAppointment({ patientId: patient.id }));

  const entries: readonly MenuEntry[] = [
    {
      id: 'profile',
      label: t('patients.row.viewProfile'),
      icon: UserRound,
      onSelect: () => navigate(routes.doctor.patient(patient.id)),
    },
    {
      id: 'record',
      label: t('patients.row.openRecord'),
      icon: FileText,
      onSelect: () => navigate(`${routes.doctor.medicalRecords}?patient=${patient.id}`),
    },
    {
      id: 'labs',
      label: t('patients.row.viewLabs'),
      icon: FlaskConical,
      onSelect: () => navigate(`${routes.doctor.labs}?patient=${patient.id}`),
    },
    {
      id: 'prescriptions',
      label: t('patients.row.viewPrescriptions'),
      icon: Pill,
      onSelect: () => navigate(`${routes.doctor.pharmacy}?patient=${patient.id}`),
    },
    { type: 'separator', id: 'sep-contact' },
    {
      id: 'message',
      label: t('appointmentDetail.sendMessage'),
      icon: MessageSquare,
      onSelect: sendMessage,
    },
    {
      id: 'schedule',
      label: t('patients.row.schedule'),
      icon: CalendarPlus,
      onSelect: schedule,
    },
  ];

  return (
    // Row click opens the profile; action clicks must not bubble into it.
    <div
      className="flex flex-wrap items-center justify-end gap-1 md:flex-nowrap"
      onClick={(event) => event.stopPropagation()}
    >
      <Tooltip content={t('appointmentDetail.sendMessage')}>
        <IconButton
          icon={MessageSquare}
          size="sm"
          aria-label={t('patients.row.messageTo', { name: patient.name })}
          onClick={sendMessage}
        />
      </Tooltip>
      <Tooltip content={t('patients.row.schedule')}>
        <IconButton
          icon={CalendarPlus}
          size="sm"
          aria-label={t('patients.row.scheduleFor', { name: patient.name })}
          onClick={schedule}
        />
      </Tooltip>
      <Dropdown
        align="end"
        menuLabel={t('appointments.row.actionsFor', { reference: patient.name })}
        entries={entries}
        trigger={
          <IconButton
            icon={EllipsisVertical}
            size="sm"
            aria-label={t('appointments.row.moreActionsFor', { reference: patient.name })}
          />
        }
      />
    </div>
  );
}
