import { useMemo, useState } from 'react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, ConfirmationDialog, Modal, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import { useClinicZone } from '../hooks/useClinicZone';
import { clinicToday, instantForWallClock } from '../model/booking';
import { addDays, groupByDate, slotAvailabilityFor, type DateKey } from '../model/calendar';
import { appointmentZone, formatDateIn, formatTimeIn } from '../model/clinic-time';
import type { Appointment } from '../model/types';

import { SlotPicker } from './SlotPicker';

/**
 * Reschedule flow (UX 2.4) — date picker → availability grid → reason →
 * explicit confirmation. Slots already holding an active appointment that
 * day are blocked and announced. In the mock a pseudo-busy pattern stands
 * in for availability rules; against the API (`simulateBusy` off) the
 * server checks working hours and refuses a slot outside them, which the
 * page reports. The API requires a reason, which the patient is sent
 * (API §5.6). The commit is always owned by a ConfirmationDialog (drag
 * alternatives rule).
 *
 * The picked date and `HH:MM` are the clinic's wall clock (`clinicTimezone`,
 * BR-DEC-005), as in the booking flow: `instantForWallClock` turns them into
 * the instant sent, so a device in another zone books the hour it shows.
 */
export interface RescheduleDialogProps {
  open: boolean;
  appointment: Appointment | null;
  /** Full dataset — used for same-day conflict detection. */
  allAppointments: readonly Appointment[];
  loading: boolean;
  /** Mock-only seeded busy slots — see `slotAvailabilityFor`. */
  simulateBusy: boolean;
  onConfirm: (appointment: Appointment, newDateTimeIso: string, reason: string) => void;
  onClose: () => void;
}

export function RescheduleDialog({
  open,
  appointment,
  allAppointments,
  loading,
  simulateBusy,
  onConfirm,
  onClose,
}: RescheduleDialogProps) {
  const t = useT();
  const clinic = useClinicZone();
  // The new time is picked on the APPOINTMENT's hospital wall clock (its own zone,
  // the clinic's only when it names none): the zone the server validates it in.
  const zone = appointment ? appointmentZone(appointment, clinic.zone) : clinic.zone;
  // `null` until the doctor picks one: the default — tomorrow on the clinic's
  // clock — is read once the clinic's zone is known, not at mount.
  const [pickedDate, setDate] = useState<DateKey | null>(null);
  const date = pickedDate ?? addDays(clinicToday(new Date(), zone), 1);
  const [slot, setSlot] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');

  // Days and booked slots read on the clinic's clock, as the slot labels are.
  const byDate = useMemo(() => groupByDate(allAppointments, zone), [allAppointments, zone]);
  const slots = useMemo(
    () => slotAvailabilityFor(date, byDate.get(date) ?? [], simulateBusy, zone),
    [date, byDate, simulateBusy, zone],
  );
  if (!appointment) return null;

  const close = () => {
    setSlot(null);
    setConfirming(false);
    setReason('');
    onClose();
  };

  // Not until the clinic's zone is known: a time read in the wrong zone
  // would be sent as the wrong instant.
  const selectedIso =
    slot === null || !clinic.ready
      ? null
      : (instantForWallClock(date, slot, zone)?.toISOString() ?? null);
  const dateOf = (iso: string) => formatDateIn(iso, zone);
  const timeOf = (iso: string) => formatTimeIn(iso, zone);

  return (
    <>
      <Modal
        open={open && !confirming}
        onClose={close}
        size="md"
        title={t('appointments.reschedule.title', { reference: appointment.id })}
        description={t('appointments.reschedule.current', {
          date: dateOf(appointment.dateTime),
          time: timeOf(appointment.dateTime),
          patient: appointment.patient.name,
        })}
        dismissible={!loading}
        footer={
          <>
            <Button variant="ghost" onClick={close} disabled={loading}>
              {t('appointments.dialog.cancel')}
            </Button>
            <Button
              disabled={selectedIso === null || reason.trim() === ''}
              onClick={() => setConfirming(true)}
            >
              {t('appointments.reschedule.review')}
            </Button>
          </>
        }
      >
        <Stack gap={4}>
          <SlotPicker
            dateLabel={t('appointments.reschedule.newDate')}
            date={date}
            onDateChange={(next) => {
              setDate(next);
              setSlot(null);
            }}
            slots={slots}
            isSelected={(time) => slot === time}
            onToggle={(time) => setSlot((current) => (current === time ? null : time))}
            simulateBusy={simulateBusy}
          />

          {slot !== null && selectedIso !== null ? (
            <Alert
              variant="info"
              title={t('appointments.reschedule.newTime', {
                date: dateOf(selectedIso),
                time: slot,
              })}
            />
          ) : null}

          <Textarea
            label={t('appointments.reschedule.reason')}
            required
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('appointments.reschedule.reasonPlaceholder')}
          />
        </Stack>
      </Modal>

      <ConfirmationDialog
        open={confirming && selectedIso !== null}
        title={t('appointments.reschedule.confirmTitle')}
        description={
          selectedIso !== null
            ? t('appointments.reschedule.confirmBody', {
                patient: appointment.patient.name,
                date: dateOf(selectedIso),
                time: timeOf(selectedIso),
              })
            : ''
        }
        confirmLabel={t('appointments.reschedule.confirm')}
        tone="primary"
        loading={loading}
        onConfirm={() => {
          if (selectedIso !== null) onConfirm(appointment, selectedIso, reason.trim());
        }}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}
