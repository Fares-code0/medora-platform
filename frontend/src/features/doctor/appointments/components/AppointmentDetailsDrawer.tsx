import { MessageSquare, Paperclip, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Fact, FactGrid } from '@/components/patterns';
import { Avatar, Badge, Button, Divider, Drawer, LinkButton } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { isolateLtr, useT, useTx } from '@/i18n';
import { routes } from '@/routes';

import { formatDateIn, formatTimeIn, relativeDayIn } from '../model/clinic-time';
import {
  APPOINTMENT_ACTION_META,
  availableActions,
  type Appointment,
  type AppointmentAction,
} from '../model/types';

import { AppointmentPriorityBadge, AppointmentStatusBadge } from './AppointmentCells';
import { PendingRescheduleSection } from './PendingRescheduleSection';

/**
 * Appointment details — P3 record drawer (UX 2.4): patient identity
 * block, appointment facts, visit reason, notes, attachments
 * placeholder, and the contextual action footer derived from the
 * status machine.
 */
export interface AppointmentDetailsDrawerProps {
  appointment: Appointment | null;
  open: boolean;
  onClose: () => void;
  onAction: (action: AppointmentAction, appointment: Appointment) => void;
  actionPending: boolean;
  /** The clinic's zone the time is shown in; `null` (default) for the device's. */
  timeZone?: string | null;
}

export function AppointmentDetailsDrawer({
  appointment,
  open,
  onClose,
  onAction,
  actionPending,
  timeZone = null,
}: AppointmentDetailsDrawerProps) {
  const navigate = useNavigate();
  const t = useT();
  const tx = useTx();
  if (!appointment) return null;

  // The appointment's own zone (#101) when the server sent one, else the clinic's.
  const zone = appointment.timeZone ?? timeZone;

  const actions = availableActions(appointment);
  const primary = actions.filter((action) => !APPOINTMENT_ACTION_META[action].destructive);
  const destructive = actions.filter((action) => APPOINTMENT_ACTION_META[action].destructive);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('appointmentDetail.title', { reference: isolateLtr(appointment.id) })}
      size="md"
    >
      <div className="flex flex-col gap-6">
        {/* Patient summary */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar name={appointment.patient.name} size="md" decorative />
            <div className="min-w-0">
              <p dir="auto" className="truncate text-body font-semibold text-text-primary">
                {appointment.patient.name}
              </p>
              {/* Only the identifiers are monospaced and pinned LTR; the label
                  around them is ordinary text in the active language. */}
              <p className="text-caption text-text-primary">
                {tx('appointments.drawer.mrnLine', {
                  mrn: (
                    <span dir="ltr" className="font-mono">
                      {appointment.patient.mrn}
                    </span>
                  ),
                  id: (
                    <span dir="ltr" className="font-mono">
                      {appointment.patient.id}
                    </span>
                  ),
                })}
              </p>
              <p className="text-caption text-text-secondary">
                {/* Words in the active language; the phone number stays one LTR run. */}
                {t('appointments.drawer.demographics', {
                  age: t('appointments.patient.age', { count: appointment.patient.age }),
                  sex: t(
                    appointment.patient.gender === 'female'
                      ? 'appointments.patient.female'
                      : 'appointments.patient.male',
                  ),
                })}{' '}
                ·{' '}
                <span dir="ltr" className="font-mono">
                  {appointment.patient.phone}
                </span>
              </p>
            </div>
          </div>
          <LinkButton
            href={routes.doctor.patient(appointment.patient.id)}
            variant="ghost"
            size="sm"
            leadingIcon={UserRound}
          >
            {t('appointmentDetail.viewPatient')}
          </LinkButton>
        </div>

        <Divider />

        {/* Appointment information */}
        <div className="flex flex-wrap items-center gap-2">
          <AppointmentStatusBadge appointment={appointment} />
          <AppointmentPriorityBadge appointment={appointment} />
          {appointment.isNewPatient ? (
            <Badge variant="info">{t('appointmentDetail.newPatient')}</Badge>
          ) : null}
          {appointment.isFollowUp ? (
            <Badge variant="neutral">{t('appointmentDetail.followUp')}</Badge>
          ) : null}
        </div>

        <FactGrid>
          <Fact label={t('appointmentDetail.date')}>
            {t('appointments.drawer.dateLine', {
              date: formatDateIn(appointment.dateTime, zone),
              relative: relativeDayIn(appointment.dateTime, zone),
            })}
          </Fact>
          <Fact label={t('appointmentDetail.time')}>
            {t('appointments.drawer.timeLine', {
              time: formatTimeIn(appointment.dateTime, zone),
              duration: t('appointments.durationMinutes', {
                minutes: appointment.durationMin,
                count: appointment.durationMin,
              }),
            })}
          </Fact>
          {/*
           * The hospital only as the server names it (#101). `null` is the
           * server saying there is none; absent is an older server — then the
           * fact is left out rather than borrowing the doctor's current one.
           */}
          {appointment.hospital === undefined ? null : (
            <Fact label={t('appointmentDetail.hospital')}>
              {appointment.hospital === null ? (
                t('appointmentDetail.hospitalNone')
              ) : (
                <bdi>{appointment.hospital.name}</bdi>
              )}
            </Fact>
          )}
          <Fact label={t('appointmentDetail.visitType')}>{visitTypeLabel(t, appointment.visitType)}</Fact>
          <Fact label={t('appointmentDetail.department')}>{appointment.department}</Fact>
          <Fact label={t('appointmentDetail.doctor')}>{appointment.doctor}</Fact>
          <Fact label={t('appointmentDetail.reference')}>
            <span className="font-mono">{appointment.id}</span>
          </Fact>
        </FactGrid>

        {/*
         * `platform_fallback` (#101): the server could not use a hospital zone
         * for this visit, so its times are on the platform's default clock.
         * Said plainly, so a time that looks an hour off is not trusted blindly.
         */}
        {appointment.timeZoneSource === 'platform_fallback' ? (
          <p role="note" className="text-caption text-text-secondary">
            {appointment.timeZone === undefined
              ? t('appointmentDetail.zone.fallbackUnknown')
              : t('appointmentDetail.zone.fallback', { zone: isolateLtr(appointment.timeZone) })}
          </p>
        ) : null}

        <PendingRescheduleSection appointmentId={appointment.id} timeZone={zone} />

        <div>
          <h3 className="text-body-sm font-semibold text-text-primary">
            {t('appointmentDetail.visitReason')}
          </h3>
          <p className="mt-1 text-body-sm leading-relaxed text-text-secondary">
            {appointment.reason}
          </p>
        </div>

        <div>
          <h3 className="text-body-sm font-semibold text-text-primary">
            {t('appointmentDetail.notes')}
          </h3>
          <p className="mt-1 text-body-sm leading-relaxed text-text-secondary">
            {appointment.notes ?? t('appointmentDetail.noNotes')}
          </p>
        </div>

        <div>
          <h3 className="flex items-center gap-2 text-body-sm font-semibold text-text-primary">
            <Paperclip aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
            {t('appointmentDetail.attachments')}
          </h3>
          <p className="mt-1 text-body-sm text-text-secondary">
            {t('appointmentDetail.noAttachments')}
          </p>
        </div>

        <Divider />

        {/* Contextual actions from the status machine */}
        <div className="flex flex-wrap items-center gap-2">
          {primary.map((action, index) => (
            <Button
              key={action}
              variant={index === 0 ? 'primary' : 'secondary'}
              leadingIcon={APPOINTMENT_ACTION_META[action].icon}
              loading={actionPending}
              onClick={() => onAction(action, appointment)}
            >
              {t(APPOINTMENT_ACTION_META[action].labelKey)}
            </Button>
          ))}
          {destructive.slice(0, 1).map((action) => (
            <Button
              key={action}
              variant="destructive-secondary"
              leadingIcon={APPOINTMENT_ACTION_META[action].icon}
              loading={actionPending}
              onClick={() => onAction(action, appointment)}
            >
              {t(APPOINTMENT_ACTION_META[action].labelKey)}
            </Button>
          ))}
          <Button
            variant="ghost"
            leadingIcon={MessageSquare}
            onClick={() =>
              navigate(routes.doctor.composeMessage({ patientId: appointment.patient.id }))
            }
          >
            {t('appointmentDetail.sendMessage')}
          </Button>
        </div>
        {destructive.length > 1 ? (
          <div className="flex flex-wrap items-center gap-2">
            {destructive.slice(1).map((action) => (
              <Button
                key={action}
                variant="destructive-secondary"
                leadingIcon={APPOINTMENT_ACTION_META[action].icon}
                loading={actionPending}
                onClick={() => onAction(action, appointment)}
              >
                {t(APPOINTMENT_ACTION_META[action].labelKey)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}
