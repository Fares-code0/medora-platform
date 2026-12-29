import { useCallback, useEffect, useRef, useState } from 'react';

import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type {
  NativeStackNavigationProp,
  NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { BackHandler, StyleSheet, View } from 'react-native';

import { announce, headingA11y } from '@/accessibility/a11y';
import { isolate } from '@/accessibility/bidi';
import {
  AsyncBoundary,
  Button,
  Card,
  Chip,
  ConfirmSheet,
  Divider,
  Icon,
  Input,
  Screen,
  Text,
  useToast,
} from '@/components';
import { DoctorCard } from '@/features/doctors/components/DoctorCard';
import { useDoctor, useDoctorSearch } from '@/features/doctors/hooks';
import { useT, useDateFormat } from '@/i18n';
import type { RootStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';
import { isCancelled } from '@/types/api';
import { dayOffsetIn, isDeviceTimeZone, startOfDayIn } from '@/utils/datetime';
import { useRetryWait } from '@/utils/useRetryWait';

import {
  bookingReasonLabel,
  bookingReasonsFor,
  bookingReasonText,
  REASON_MAX,
  type BookingReasonCode,
} from '../booking-reasons';
import { ActionFailureCard } from '../components/ActionFailureCard';
import { AppointmentLocation } from '../components/AppointmentLocation';
import { DayGrid } from '../components/DayGrid';
import { OptionRow } from '../components/OptionRow';
import { classifyActionError, waitsBeforeRetry, type ActionFailure } from '../errors';
import {
  isOutcomeUnknown,
  useBookAppointment,
  useClinicTimezone,
  useSlots,
  useVisitTypes,
} from '../hooks';
import { openPatientLink } from '../link-account';
import type { BookableSlot } from '../model/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Booking'>;

/**
 * The booking flow.
 *
 * A full-screen modal stack rather than a tab-nested one, so no tab bar
 * competes for the thumb during a five-step task (audit §13). The steps
 * are Doctor -> Date -> Time -> Reason -> Confirm, with a stepper, back
 * navigation, and a discard guard on exit.
 *
 * ── The two constraints that shaped this file ────────────────────────
 *
 * 1. **No client-side slot generation.** The times on the Time step come
 *    from `useSlots`, which reads `GET /patient/doctors/:id/slots` —
 *    doctor-published, unbooked, future slots only (DR-10), each carrying
 *    its hospital. Which slots exist is the server's decision — this
 *    screen renders what it is given and computes nothing (checklist I-04).
 *
 * 2. **A failure must not cost the patient their input.** Somebody else
 *    can take the slot between the Time step and Confirm (`409
 *    slot_taken`): the flow refreshes the times and returns to the Time
 *    step with the reason intact, rather than restarting (checklist
 *    I-05). A `422 insurance_not_covered` stays on Confirm and shows the
 *    server's detail. A dropped connection offers a retry that re-sends
 *    under the SAME idempotency key (`useBookAppointment`), so a lost
 *    response cannot become two appointments. Nothing here signs anyone out.
 *
 * The days offered are 14 of the HOSPITAL's dates — a display
 * convenience for choosing which day to ASK about. It is not an
 * availability calculation: a day with no slots comes back empty from the
 * server and renders as an empty state.
 *
 * Which zone (issue #41): every slot carries `hospital.timezone`, and each
 * time is rendered in its own slot's zone. Before any slot has arrived the
 * flow only knows the platform zone (`useClinicTimezone`; the device's
 * when the server names none), so the first day window is asked in that.
 * The first answer whose slots all sit in one hospital zone then fixes the
 * strip and the day window to that zone, once — a doctor published at
 * hospitals in two zones keeps the platform window, and each time still
 * reads in its own hospital's zone under that hospital's heading.
 */

type Step = 'doctor' | 'date' | 'time' | 'reason' | 'confirm';

const STEP_ORDER: readonly Step[] = ['doctor', 'date', 'time', 'reason', 'confirm'];
/** The server's own limit on the note (`patientBookSchema.notes`). */
const NOTES_MAX = 1000;
const DATE_STRIP_DAYS = 14;

/**
 * Which day of the strip an ISO time falls on, or `null` if it is not on
 * it at all — in the past, or further out than the strip reaches.
 *
 * `null` is not a failure: the flow starts on the date step instead, and
 * the patient chooses. A stale link must not be able to put this screen
 * on a day it cannot show.
 */
function dayOffsetOf(iso: string, timeZone: string | null): number | null {
  const offset = dayOffsetIn(iso, timeZone);
  return offset !== null && offset >= 0 && offset < DATE_STRIP_DAYS ? offset : null;
}

interface HospitalGroup {
  readonly id: string;
  readonly name: string;
  readonly slots: readonly BookableSlot[];
}

/** The server's slots, kept in its order, under the hospital each belongs to. */
function groupByHospital(slots: readonly BookableSlot[]): readonly HospitalGroup[] {
  const groups = new Map<string, { id: string; name: string; slots: BookableSlot[] }>();
  for (const slot of slots) {
    const group = groups.get(slot.hospital.id);
    if (group === undefined) {
      groups.set(slot.hospital.id, { ...slot.hospital, slots: [slot] });
    } else {
      group.slots.push(slot);
    }
  }
  return [...groups.values()];
}

function hasSeveralHospitals(slots: readonly BookableSlot[]): boolean {
  return new Set(slots.map((slot) => slot.hospital.id)).size > 1;
}

/**
 * Whether one answer spans hospitals in different zones. The day window is
 * then the platform's, so a time alone could belong to the previous or the
 * next local day at its hospital: each chip then carries its own date.
 */
function hasSeveralZones(slots: readonly BookableSlot[]): boolean {
  return new Set(slots.map((slot) => slot.hospital.timezone)).size > 1;
}

export function BookingFlow({ route }: Props) {
  const theme = useTheme();
  const { formatDate, formatDateTime, formatDayMonth, formatTime, formatWeekday } = useDateFormat();
  const t = useT();
  const toast = useToast();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const preselectedDoctorId = route.params?.doctorId;
  /**
   * A time the doctor's profile offered (G-09). It is a REQUEST to start
   * there, never a selection: `slotId` stays null until the server's own
   * list for that day comes back carrying it, because the preview is a
   * moment old and somebody else may have taken it.
   */
  const requestedStartsAt = route.params?.startsAt;
  const requestedHospitalId = route.params?.hospitalId;
  const clinic = useClinicTimezone();
  /** The doctor's hospital zone, once the server's slots have named one (see above). */
  const [hospitalZone, setHospitalZone] = useState<string | null>(null);
  const zone = hospitalZone ?? clinic.zone;
  const requestedOffset =
    requestedStartsAt === undefined ? null : dayOffsetOf(requestedStartsAt, zone);

  const [step, setStep] = useState<Step>(
    preselectedDoctorId === undefined ? 'doctor' : requestedOffset === null ? 'date' : 'time',
  );
  const [doctorId, setDoctorId] = useState<string | undefined>(preselectedDoctorId);
  const [dayOffset, setDayOffset] = useState(requestedOffset ?? 1);
  const [slotId, setSlotId] = useState<string | null>(null);
  const [slotStartsAt, setSlotStartsAt] = useState<string | null>(null);
  const [reasonCode, setReasonCode] = useState<BookingReasonCode | null>(null);
  /** The patient's own words, for "Other" only; kept if they change their mind and back. */
  const [otherReason, setOtherReason] = useState('');
  const [notes, setNotes] = useState('');
  const [slotHospital, setSlotHospital] = useState<string | null>(null);
  /** The chosen slot's own hospital zone: Confirm states the time in it. */
  const [slotZone, setSlotZone] = useState<string | null>(null);
  /** Set once the patient picks a day themselves; a zone adopted later must not move it. */
  const dayPicked = useRef(false);
  const adoptedHospitalZone = useRef(false);
  const [visitTypeId, setVisitTypeId] = useState<string | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  /**
   * The attempts whose answer was lost, so each may have reached the hospital:
   * leaving must not then claim that nothing was sent. An answer to one
   * attempt says nothing about another, so the others stay.
   */
  const [unanswered, setUnanswered] = useState<readonly number[]>([]);
  const maybeSent = unanswered.length > 0;
  /** The request sent last: only an unchanged one is the same attempt (and key). */
  const lastSent = useRef({ request: '', attempt: 0 });
  /**
   * A 429's wait: Send request stays disabled until it ends (issue #97).
   * Held apart from `failure`, which Back clears.
   */
  const [limited, setLimited] = useState<ActionFailure | null>(null);
  const waiting = useRetryWait(limited, limited?.retryAfterSeconds ?? null);

  /**
   * The requested time's day, re-read in the clinic's zone once that zone
   * is known — the first render could only use the device's. Once only:
   * after that the day is the patient's choice.
   */
  const adoptedZone = useRef(false);
  useEffect(() => {
    if (!clinic.settled || adoptedZone.current) return;
    adoptedZone.current = true;
    if (requestedOffset !== null) setDayOffset(requestedOffset);
  }, [clinic.settled, requestedOffset]);

  const doctors = useDoctorSearch({});
  const from = startOfDayIn(dayOffset, zone).toISOString();
  const to = startOfDayIn(dayOffset + 1, zone).toISOString();
  // Not asked until the zone is known, so the day window is the clinic's
  // and does not move (a new query) a moment later.
  const slots = useSlots(
    doctorId ?? '',
    from,
    to,
    doctorId !== undefined && step !== 'doctor' && clinic.settled,
  );
  const booking = useBookAppointment();
  const visitTypes = useVisitTypes();
  /** A second press before the first settles must not send a second request. */
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Adopt the requested time, but only once the SERVER has said it is
   * still on offer. Runs once per arriving list; a slot that is gone
   * leaves the patient on the time step with nothing chosen, which is
   * the honest outcome and the one the booking rules already handle.
   */
  const offered = slots.data;
  useEffect(() => {
    if (requestedStartsAt === undefined || offered === undefined) return;
    const matches = offered.filter(
      (slot) =>
        slot.startsAt === requestedStartsAt &&
        (requestedHospitalId === undefined || slot.hospital.id === requestedHospitalId),
    );
    // The same time at two hospitals is two different visits: without the
    // hospital they tapped, the patient chooses, from the headings here.
    const [match] = matches;
    if (match === undefined || matches.length > 1) return;
    setSlotId((current) => (current === null ? match.id : current));
    setSlotStartsAt((current) => (current === null ? match.startsAt : current));
    setSlotHospital((current) => (current === null ? match.hospital.name : current));
    setSlotZone((current) => (current === null ? match.hospital.timezone : current));
  }, [offered, requestedHospitalId, requestedStartsAt]);

  /**
   * Adopt the doctor's hospital zone for the strip and the day window,
   * once, from the first answer whose slots all name the same zone. The
   * requested time's day is re-read in it unless the patient has already
   * picked a day.
   */
  useEffect(() => {
    if (adoptedHospitalZone.current || offered === undefined || offered.length === 0) return;
    const zones = new Set(offered.map((slot) => slot.hospital.timezone));
    const [only] = zones;
    if (zones.size !== 1 || only === undefined) return;
    adoptedHospitalZone.current = true;
    if (only === zone) return;
    setHospitalZone(only);
    if (!dayPicked.current && requestedStartsAt !== undefined) {
      const offset = dayOffsetOf(requestedStartsAt, only);
      if (offset !== null) setDayOffset(offset);
    }
  }, [offered, zone, requestedStartsAt]);

  const stepIndex = STEP_ORDER.indexOf(step);
  const listedDoctor = doctors.data?.items.find((item) => item.id === doctorId);
  // A doctor opened from a profile may be on a page the search has not
  // loaded, so their name is read from their own record.
  const profile = useDoctor(
    doctorId ?? '',
    doctorId !== undefined && listedDoctor === undefined && !doctors.isPending,
  );
  const doctorName =
    listedDoctor?.fullName ?? profile.data?.fullName ?? t('booking.confirm.doctorUnnamed');

  const reasonOptions = bookingReasonsFor(listedDoctor?.specialty ?? profile.data?.specialty);
  // A doctor's record that arrives late can change the list: what the
  // patient already chose stays on it.
  const shownReasons =
    reasonCode === null || reasonOptions.includes(reasonCode)
      ? reasonOptions
      : [reasonCode, ...reasonOptions];
  const reason = bookingReasonText(reasonCode, otherReason, t);

  const goBack = () => {
    setFailure(null);
    if (stepIndex <= 0) {
      setDiscardOpen(true);
      return;
    }
    const previous = STEP_ORDER[stepIndex - 1];
    if (previous !== undefined) setStep(previous);
  };

  // Android's own Back does what the button above the steps does. Left to
  // the navigator it closes the whole modal, past the discard guard, and
  // everything typed goes with it. An open sheet is a `Modal` and takes
  // its Back first.
  const latestGoBack = useRef(goBack);
  useEffect(() => {
    latestGoBack.current = goBack;
  });
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        latestGoBack.current();
        return true;
      });
      return () => subscription.remove();
    }, []),
  );

  const submit = async () => {
    if (doctorId === undefined || slotId === null || slotStartsAt === null) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setFailure(null);
    const finish = () => {
      toast.show(t('booking.submitted.toast'), 'success', {
        detail: t('booking.submitted.a11y'),
      });
      // The patient left while it was being sent: nothing here to close.
      if (!mounted.current) return;
      // Close the whole booking modal and land on the EXISTING Home tab.
      //
      // `navigate('Tabs', …)` from here used to push a second `Tabs` route
      // on top of this full-screen modal: since React Navigation 7, a
      // stack's NAVIGATE only reuses a route that is the current one, or
      // when `pop` is set. The duplicate tabs opened on AppointmentDetail
      // and, above a modal, presented as a sheet over "Check and send",
      // with the real tab bar buried underneath. `popTo` pops back to the
      // root's own `Tabs` (and past Emergency, when booking began there);
      // `pop: true` returns the Home stack to its root rather than pushing
      // another HomeRoot. The new appointment is in the Appointments tab:
      // `useBookAppointment` invalidates the appointment queries.
      navigation.popTo('Tabs', {
        screen: 'HomeTab',
        params: { screen: 'HomeRoot', pop: true },
      });
    };
    const trimmedNotes = notes.trim();
    const request = {
      doctorId,
      slotId,
      startsAt: slotStartsAt,
      reason,
      ...(visitTypeId === null ? {} : { visitTypeId }),
      // Omitted rather than sent empty. `notes` is optional on
      // `BookingRequest`, and `notes: ''` is a different statement from
      // "the patient added nothing" — the clinic would read a blank note
      // where there is none.
      ...(trimmedNotes === '' ? {} : { notes: trimmedNotes }),
    };
    const sent = JSON.stringify(request);
    if (lastSent.current.request !== sent) {
      lastSent.current = { request: sent, attempt: lastSent.current.attempt + 1 };
    }
    const { attempt } = lastSent.current;
    try {
      await booking.mutateAsync(request);
      finish();
    } catch (error) {
      if (isCancelled(error)) return;
      let classified = classifyActionError(error);
      // An earlier attempt whose answer was lost did go through.
      if (classified.kind === 'already_applied') {
        finish();
        return;
      }
      if (!mounted.current) return;
      const others = unanswered.filter((lost) => lost !== attempt);
      const earlierLost = others.length > 0;
      // Turned away before the server looked at the request: this says
      // nothing about an earlier attempt that was lost, so that stands.
      if (
        classified.kind !== 'busy' &&
        classified.kind !== 'limit_unavailable' &&
        classified.kind !== 'rate_limited'
      ) {
        setUnanswered(isOutcomeUnknown(error) ? [...others, attempt] : others);
      }
      // The time may have gone to the patient's own earlier request.
      if (classified.kind === 'slot_taken' && earlierLost) {
        classified = { ...classified, messageKey: 'appointment.error.slotTakenUnsure' };
      }
      setFailure(classified);
      setLimited(waitsBeforeRetry(classified) ? classified : null);
      announce(
        classified.kind === 'slot_taken' && !earlierLost
          ? t('booking.slotTaken.a11y')
          : t(classified.messageKey, classified.messageParams),
      );
      if (classified.kind === 'slot_taken' || classified.kind === 'conflict') {
        // A taken slot sends the patient back one step with their reason
        // intact — never to the start of the flow. The times are fresh:
        // the mutation invalidated them, and the list is asked again here.
        setSlotId(null);
        setSlotStartsAt(null);
        setSlotHospital(null);
        setSlotZone(null);
        setStep('time');
        void slots.refetch();
      } else if (classified.kind === 'visit_type') {
        setStep('reason');
      }
      // insurance, not-linked, offline, in-progress, busy, rate-limited and generic
      // stay on Confirm with everything entered; Send request is the retry
      // (after the wait, for a 429).
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Screen edges={['top', 'bottom']} testID="booking-flow">
      <View style={[styles.row, { columnGap: theme.space[2] }]}>
        <Button
          label={t('action.back')}
          tone="ghost"
          icon="back"
          onPress={goBack}
          testID="booking-back"
        />
        <View style={styles.grow} />
        <Text variant="caption" color="textTertiary">
          {t('booking.step', { position: stepIndex + 1, total: STEP_ORDER.length })}
        </Text>
      </View>

      {/* The stepper is decorative; the "Step n of 5" text above is the
          accessible statement of progress. */}
      <View style={[styles.row, { columnGap: theme.space[1] }]} accessible={false}>
        {STEP_ORDER.map((entry, index) => (
          <View
            key={entry}
            style={[
              styles.stepDot,
              {
                backgroundColor:
                  index <= stepIndex ? theme.colors.primary : theme.colors.surfaceSunken,
              },
            ]}
          />
        ))}
      </View>

      {failure === null ? null : (
        <ActionFailureCard
          failure={failure}
          testID="booking-failure"
          onLinkAccount={() => openPatientLink(navigation)}
        />
      )}

      {step === 'doctor' ? (
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h2" {...headingA11y(t('booking.doctor.title'))}>
            {t('booking.doctor.title')}
          </Text>
          <AsyncBoundary
            query={doctors}
            testID="booking-doctors"
            isEmpty={(data) => data.items.length === 0}
            empty={{
              title: t('booking.doctor.empty.title'),
              body: t('booking.doctor.empty.body'),
            }}
          >
            {(data) => (
              <View style={{ rowGap: theme.space[3] }}>
                {data.items.map((doctor) => (
                  <DoctorCard
                    key={doctor.id}
                    testID={`booking-doctor-${doctor.id}`}
                    doctor={doctor}
                    onPress={() => {
                      if (doctor.id !== doctorId) {
                        // A different doctor may work at a hospital in
                        // another zone: forget the adopted zone so the strip
                        // and the day window are re-learned from THEIR slots,
                        // and drop a time chosen from the previous doctor's.
                        adoptedHospitalZone.current = false;
                        setHospitalZone(null);
                        setSlotId(null);
                        setSlotStartsAt(null);
                        setSlotHospital(null);
                        setSlotZone(null);
                        // A reason the new doctor's specialty does not offer
                        // would be sent without ever being shown.
                        setReasonCode((current) =>
                          current !== null && bookingReasonsFor(doctor.specialty).includes(current)
                            ? current
                            : null,
                        );
                      }
                      setDoctorId(doctor.id);
                      setStep('date');
                    }}
                  />
                ))}
                {doctors.hasMore ? (
                  <Button
                    label={t('discover.loadMore')}
                    hint={t('discover.loadMore.hint', {
                      shown: data.items.length,
                      total: data.totalItems,
                    })}
                    tone="secondary"
                    disabled={doctors.isLoadingMore}
                    loading={doctors.isLoadingMore}
                    testID="booking-doctors-load-more"
                    onPress={doctors.loadMore}
                  />
                ) : null}
              </View>
            )}
          </AsyncBoundary>
        </View>
      ) : null}

      {step === 'date' ? (
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h2" {...headingA11y(t('booking.date.title'))}>
            {t('booking.date.title')}
          </Text>
          <DayGrid
            label={t('booking.date.title')}
            selected={dayOffset}
            days={Array.from({ length: DATE_STRIP_DAYS }, (_, index) => {
              const offset = index + 1;
              const day = startOfDayIn(offset, zone).toISOString();
              return {
                offset,
                weekday: formatWeekday(day, zone),
                date: formatDayMonth(day, zone),
                accessibilityLabel: formatDate(day, zone),
              };
            })}
            onSelect={(offset) => {
              dayPicked.current = true;
              if (offset !== dayOffset) {
                // A time belongs to its day. Kept, it would let Continue
                // go on with the other day's time while this day's list
                // shows nothing chosen.
                setSlotId(null);
                setSlotStartsAt(null);
                setSlotHospital(null);
                setSlotZone(null);
              }
              setDayOffset(offset);
            }}
          />
          <Button
            label={t('booking.date.next')}
            size="lg"
            fullWidth
            testID="booking-to-time"
            onPress={() => setStep('time')}
          />
        </View>
      ) : null}

      {step === 'time' ? (
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h2" {...headingA11y(t('booking.time.title'))}>
            {t('booking.time.title')}
          </Text>
          <Text variant="bodySm" color="textTertiary">
            {t('booking.time.note')}
          </Text>
          <AsyncBoundary
            query={slots}
            testID="booking-slots"
            isEmpty={(data) => data.length === 0}
            empty={{
              icon: 'calendar',
              title: t('booking.time.empty.title'),
              body: t('booking.time.empty.body'),
            }}
          >
            {(data) => (
              <View style={{ rowGap: theme.space[3] }}>
                {data.every((slot) => isDeviceTimeZone(slot.hospital.timezone)) ? null : (
                  <Text variant="caption" color="textTertiary" testID="booking-time-zone">
                    {t('appointment.clinicTime')}
                  </Text>
                )}
                {groupByHospital(data).map((group) => (
                  <View key={group.id} style={{ rowGap: theme.space[2] }}>
                    {/*
                      A heading per hospital, only when the day has times at
                      more than one: a doctor can be published at several, and
                      the same clock time at two of them is not one choice.
                    */}
                    {!hasSeveralHospitals(data) ? null : (
                      <Text variant="label" color="textSecondary" {...headingA11y(group.name)}>
                        {group.name}
                      </Text>
                    )}
                    {/* One time per row, in the server's order; the page scrolls. */}
                    <View
                      accessibilityRole="radiogroup"
                      accessibilityLabel={t('booking.time.title')}
                      testID={`booking-slots-${group.id}`}
                      style={{ rowGap: theme.space[2] }}
                    >
                      {group.slots.map((slot) => (
                        <OptionRow
                          key={slot.id}
                          testID={`booking-slot-${slot.id}`}
                          label={
                            hasSeveralZones(data)
                              ? formatDateTime(slot.startsAt, slot.hospital.timezone)
                              : formatTime(slot.startsAt, slot.hospital.timezone)
                          }
                          accessibilityLabel={t('booking.slot.a11y', {
                            when: formatDateTime(slot.startsAt, slot.hospital.timezone),
                            hospital: isolate(slot.hospital.name),
                          })}
                          selected={slotId === slot.id}
                          onPress={() => {
                            setSlotId(slot.id);
                            setSlotStartsAt(slot.startsAt);
                            setSlotHospital(slot.hospital.name);
                            setSlotZone(slot.hospital.timezone);
                          }}
                        />
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            )}
          </AsyncBoundary>
          <Button
            label={t('booking.time.next')}
            size="lg"
            fullWidth
            disabled={slotId === null}
            testID="booking-to-reason"
            onPress={() => setStep('reason')}
          />
        </View>
      ) : null}

      {step === 'reason' ? (
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h2" {...headingA11y(t('booking.reason.title'))}>
            {t('booking.reason.title')}
          </Text>
          <Text variant="bodySm" color="textTertiary">
            {t('booking.reason.help')}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={t('booking.reason.label')}
            testID="booking-reasons"
            style={{ rowGap: theme.space[2] }}
          >
            {shownReasons.map((code) => (
              <OptionRow
                key={code}
                testID={`booking-reason-option-${code}`}
                label={bookingReasonLabel(code, t)}
                selected={reasonCode === code}
                onPress={() => setReasonCode(code)}
              />
            ))}
          </View>
          {reasonCode !== 'other' ? null : (
            <Input
              label={t('booking.reason.otherLabel')}
              testID="booking-reason"
              value={otherReason}
              onChangeText={(value) => setOtherReason(value.slice(0, REASON_MAX))}
              multiline
              hint={t('booking.reason.hint', { used: otherReason.length, max: REASON_MAX })}
            />
          )}
          {visitTypes.data !== undefined &&
          (visitTypes.data.length > 1 ||
            (failure?.kind === 'visit_type' && visitTypes.data.length > 0)) ? (
            <View style={{ rowGap: theme.space[1] }} testID="booking-visit-types">
              <Text variant="label" color="textSecondary">
                {t('booking.visitType.label')}
              </Text>
              <View style={[styles.wrap, { columnGap: theme.space[2], rowGap: theme.space[2] }]}>
                {visitTypes.data.map((type) => (
                  <Chip
                    key={type.id}
                    testID={`booking-visit-type-${type.id}`}
                    label={type.name}
                    selected={visitTypeId === type.id}
                    // Tapping the chosen one clears it: the select is optional.
                    onPress={() => setVisitTypeId(visitTypeId === type.id ? null : type.id)}
                  />
                ))}
              </View>
              <Text variant="caption" color="textTertiary">
                {t('booking.visitType.hint')}
              </Text>
            </View>
          ) : null}
          {/*
            Optional, and capped where the server caps it: a longer note is
            refused at submit with nothing that names the field.
          */}
          <Input
            label={t('booking.notes.label')}
            testID="booking-notes"
            value={notes}
            onChangeText={(value) => setNotes(value.slice(0, NOTES_MAX))}
            multiline
            hint={t('booking.notes.hint', { used: notes.length, max: NOTES_MAX })}
          />
          <Button
            label={t('booking.reason.next')}
            size="lg"
            fullWidth
            disabled={reasonCode === null}
            testID="booking-to-confirm"
            onPress={() => setStep('confirm')}
          />
        </View>
      ) : null}

      {step === 'confirm' ? (
        <View style={{ rowGap: theme.space[3] }}>
          <Text variant="h2" {...headingA11y(t('booking.confirm.title'))}>
            {t('booking.confirm.title')}
          </Text>
          <Card>
            <Text variant="label" color="textTertiary">
              {t('booking.confirm.doctor')}
            </Text>
            <Text variant="body" testID="booking-confirm-doctor">
              {doctorName}
            </Text>
            {slotHospital === null ? null : (
              <>
                <Divider />
                <Text variant="label" color="textTertiary">
                  {t('booking.confirm.hospital')}
                </Text>
                <Text variant="body" testID="booking-confirm-hospital">
                  {slotHospital}
                </Text>
                <Divider />
                {/*
                  Backend dependency (#41): a slot names its hospital but
                  no location — expected `location: { id, name,
                  addressLine, city } | null` on the slot payload. `null`
                  until then; never guessed from the hospital directory.
                */}
                <AppointmentLocation location={null} testID="booking-confirm-location" />
              </>
            )}
            <Divider />
            <Text variant="label" color="textTertiary">
              {t('booking.confirm.when')}
            </Text>
            <Text variant="body">
              {slotStartsAt === null ? '' : formatDateTime(slotStartsAt, slotZone ?? zone)}
            </Text>
            {isDeviceTimeZone(slotZone ?? zone) ? null : (
              <Text variant="caption" color="textTertiary" testID="booking-confirm-zone">
                {t('appointment.clinicTime')}
              </Text>
            )}
            <Divider />
            <Text variant="label" color="textTertiary">
              {t('booking.confirm.reason')}
            </Text>
            <Text variant="body">{reason}</Text>
            {/*
              Shown only when there is something to show, and shown at all
              because a patient should not confirm a message to their clinic
              that this screen is holding and not displaying.
            */}
            {visitTypeId === null ? null : (
              <>
                <Divider />
                <Text variant="label" color="textTertiary">
                  {t('booking.confirm.visitType')}
                </Text>
                <Text variant="body">
                  {visitTypes.data?.find((type) => type.id === visitTypeId)?.name ?? ''}
                </Text>
              </>
            )}
            {notes.trim() === '' ? null : (
              <>
                <Divider />
                <Text variant="label" color="textTertiary">
                  {t('booking.confirm.notes')}
                </Text>
                <Text variant="body" testID="booking-confirm-notes">
                  {notes.trim()}
                </Text>
              </>
            )}
          </Card>

          <Card tone="info">
            <View style={[styles.row, { columnGap: theme.space[2] }]}>
              <Icon name="info" size={16} color="info" />
              <Text variant="bodySm" color="textSecondary" style={styles.grow}>
                {t('booking.confirm.note')}
              </Text>
            </View>
          </Card>

          <Button
            label={t('booking.submit')}
            size="lg"
            fullWidth
            loading={booking.isPending}
            disabled={waiting}
            testID="booking-submit"
            onPress={() => void submit()}
          />
        </View>
      ) : null}

      <ConfirmSheet
        visible={discardOpen}
        testID="booking-discard"
        title={t('booking.discard.title')}
        detail={t(
          maybeSent || booking.isPending
            ? 'booking.discard.detailUnsure'
            : 'booking.discard.detail',
        )}
        confirmLabel={t('booking.discard.confirm')}
        tone="destructive"
        cancelLabel={t('booking.discard.cancel')}
        onConfirm={() => {
          setDiscardOpen(false);
          navigation.goBack();
        }}
        onCancel={() => setDiscardOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  row: { alignItems: 'center', flexDirection: 'row' },
  stepDot: { borderRadius: 2, flex: 1, height: 4 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
});
