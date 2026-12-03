import { useMemo, useState } from 'react';

import { Stack } from '@/components/layout';
import { Button, Chip, ConfirmationDialog, Modal, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import { useClinicZone } from '../hooks/useClinicZone';
import { MAX_PROPOSED_SLOTS } from '../model/appointment-service';
import { clinicToday, instantForWallClock } from '../model/booking';
import { addDays, groupByDate, slotAvailabilityFor, type DateKey } from '../model/calendar';
import {
  appointmentZone,
  formatAppointmentDate,
  formatAppointmentTime,
  formatDateIn,
} from '../model/clinic-time';
import type { Appointment } from '../model/types';

import { SlotPicker } from './SlotPicker';

/**
 * Propose other times (API §5.8) — the answer to a request the doctor cannot
 * take at the asked time, short of declining it. Up to three alternatives,
 * picked across any days, then an explicit confirmation; the request then
 * waits on the patient to choose one.
 *
 * The request's own slot is left out of the conflict check, as the server
 * leaves it out (`excludeAppointmentId`): it is the time being replaced, not
 * a booking the alternatives collide with. Every alternative is checked
 * against working hours by the server before any is offered, and a refusal
 * comes back as an error the page reports.
 *
 * Each alternative's day and `HH:MM` are the clinic's wall clock
 * (`clinicTimezone`, BR-DEC-005), turned into the instant sent by
 * `instantForWallClock` as in the booking flow.
 */
export interface ProposeSlotsDialogProps {
  open: boolean;
  appointment: Appointment | null;
  /** Full dataset — used for same-day conflict detection. */
  allAppointments: readonly Appointment[];
  loading: boolean;
  /** Mock-only seeded busy slots — see `slotAvailabilityFor`. */
  simulateBusy: boolean;
  onConfirm: (appointment: Appointment, slotsIso: readonly string[], reason: string) => void;
  onClose: () => void;
}

/** A chosen alternative: the day it is on and its `HH:MM` slot. */
interface ProposedSlot {
  readonly date: DateKey;
  readonly time: string;
}

const keyOf = (slot: ProposedSlot) => `${slot.date}T${slot.time}`;

/** The instant the clinic's wall clock reads `slot` at; `null` in a skipped (DST) hour. */
function toIso(slot: ProposedSlot, zone: string | null): string | null {
  return instantForWallClock(slot.date, slot.time, zone)?.toISOString() ?? null;
}

export function ProposeSlotsDialog({
  open,
  appointment,
  allAppointments,
  loading,
  simulateBusy,
  onConfirm,
  onClose,
}: ProposeSlotsDialogProps) {
  const t = useT();
  const clinic = useClinicZone();
  // The new time is picked on the APPOINTMENT's hospital wall clock (its own zone,
  // the clinic's only when it names none): the zone the server validates it in.
  const zone = appointment ? appointmentZone(appointment, clinic.zone) : clinic.zone;
  // `null` until the doctor picks one: the default — tomorrow on the clinic's
  // clock — is read once the clinic's zone is known, not at mount.
  const [pickedDate, setDate] = useState<DateKey | null>(null);
  const date = pickedDate ?? addDays(clinicToday(new Date(), zone), 1);
  const [chosen, setChosen] = useState<readonly ProposedSlot[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');

  const appointmentId = appointment?.id ?? null;
  const byDate = useMemo(
    // Days and booked slots read on the clinic's clock, as the slot labels are.
    () =>
      groupByDate(
        allAppointments.filter((row) => row.id !== appointmentId),
        zone,
      ),
    [allAppointments, appointmentId, zone],
  );
  const slots = useMemo(
    () => slotAvailabilityFor(date, byDate.get(date) ?? [], simulateBusy, zone),
    [date, byDate, simulateBusy, zone],
  );

  if (!appointment) return null;

  const close = () => {
    setChosen([]);
    setConfirming(false);
    setReason('');
    onClose();
  };

  const isChosen = (time: string) =>
    chosen.some((slot) => slot.date === date && slot.time === time);
  const toggle = (time: string) =>
    setChosen((current) =>
      isChosen(time)
        ? current.filter((slot) => !(slot.date === date && slot.time === time))
        : current.length < MAX_PROPOSED_SLOTS
          ? [...current, { date, time }].sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
          : current,
    );

  const full = chosen.length >= MAX_PROPOSED_SLOTS;
  const label = (slot: ProposedSlot) => {
    const iso = toIso(slot, zone);
    return t('appointments.propose.slotLabel', {
      date: iso === null ? slot.date : formatDateIn(iso, zone),
      time: slot.time,
    });
  };
  // Every alternative as an instant — only once the clinic's zone is known,
  // and only when each one exists in it.
  const chosenIso = chosen.map((slot) => toIso(slot, zone));
  const sendable: readonly string[] | null =
    clinic.ready && chosenIso.every((iso) => iso !== null) ? chosenIso : null;

  return (
    <>
      <Modal
        open={open && !confirming}
        onClose={close}
        size="md"
        title={t('appointments.propose.title', { reference: appointment.id })}
        description={t('appointments.propose.description', {
          patient: appointment.patient.name,
          date: formatAppointmentDate(appointment, zone),
          time: formatAppointmentTime(appointment, zone),
          max: MAX_PROPOSED_SLOTS,
        })}
        dismissible={!loading}
        footer={
          <>
            <Button variant="ghost" onClick={close} disabled={loading}>
              {t('appointments.dialog.cancel')}
            </Button>
            <Button
              disabled={chosen.length === 0 || sendable === null}
              onClick={() => setConfirming(true)}
            >
              {t('appointments.propose.review')}
            </Button>
          </>
        }
      >
        <Stack gap={4}>
          <SlotPicker
            dateLabel={t('appointments.propose.date')}
            date={date}
            onDateChange={setDate}
            slots={slots}
            isSelected={isChosen}
            onToggle={toggle}
            simulateBusy={simulateBusy}
            full={full}
          />

          <section aria-labelledby="proposed-times-heading">
            <h3 id="proposed-times-heading" className="text-body-sm font-medium text-text-primary">
              {t('appointments.propose.heading', {
                chosen: chosen.length,
                max: MAX_PROPOSED_SLOTS,
              })}
            </h3>
            {chosen.length === 0 ? (
              <p className="mt-0.5 text-caption text-text-secondary">
                {t('appointments.propose.empty')}
              </p>
            ) : (
              <ul className="mt-2 flex flex-wrap gap-2" aria-live="polite">
                {chosen.map((slot) => (
                  <li key={keyOf(slot)}>
                    <Chip
                      label={label(slot)}
                      onRemove={() =>
                        setChosen((current) => current.filter((s) => keyOf(s) !== keyOf(slot)))
                      }
                      removeLabel={t('appointments.propose.remove', { slot: label(slot) })}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Textarea
            label={t('appointments.propose.note')}
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('appointments.propose.notePlaceholder')}
          />
        </Stack>
      </Modal>

      <ConfirmationDialog
        open={confirming && sendable !== null}
        title={t('appointments.propose.send')}
        description={t('appointments.propose.confirmBody', {
          count: chosen.length,
          patient: appointment.patient.name,
          times: chosen.map(label).join('; '),
        })}
        confirmLabel={t('appointments.propose.send')}
        tone="primary"
        loading={loading}
        onConfirm={() => {
          if (sendable !== null) onConfirm(appointment, sendable, reason.trim());
        }}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}
