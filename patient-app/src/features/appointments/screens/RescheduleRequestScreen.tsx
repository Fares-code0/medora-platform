import { useEffect, useMemo, useRef, useState } from 'react';

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { StyleSheet, View } from 'react-native';

import { announce, headingA11y } from '@/accessibility/a11y';
import { isolate } from '@/accessibility/bidi';
import { AsyncBoundary, Button, Card, Icon, Input, Screen, Text, useToast } from '@/components';
import { SkeletonCard } from '@/components/feedback/Skeleton';
import { useDraft } from '@/drafts/draft-store';
import { useDateFormat, useT } from '@/i18n';
import type { AppointmentsStackParamList } from '@/navigation/routes';
import { useTheme } from '@/theme';
import { isCancelled } from '@/types/api';
import { isDeviceTimeZone } from '@/utils/datetime';
import { useRetryWait } from '@/utils/useRetryWait';

import { ActionFailureCard } from '../components/ActionFailureCard';
import { OptionRow } from '../components/OptionRow';
import { RescheduleRequestPanel } from '../components/RescheduleRequestPanel';
import { classifyActionError, type ActionFailure } from '../errors';
import { useAppointment, useRequestReschedule, useSlots } from '../hooks';
import type { AppointmentDetail, BookableSlot } from '../model/types';

type Props = NativeStackScreenProps<AppointmentsStackParamList, 'RescheduleRequest'>;

/** How far ahead the screen asks. The server's own window cap is 31 days. */
const WINDOW_DAYS = 14;
/** The server's limit on the optional note. */
const NOTE_MAX = 300;

interface RescheduleDraft {
  readonly slotId: string | null;
  readonly note: string;
}
const EMPTY_DRAFT: RescheduleDraft = { slotId: null, note: '' };

/**
 * Ask the hospital to move an appointment.
 *
 * ── It is a request, and the screen says so before and after ─────────
 * The appointment stays booked at its original time until the hospital
 * approves, and the time chosen here is NOT held for the patient — it
 * stays open to other people, and may be gone by the time staff look.
 * Both sentences sit above the form, not in a footnote.
 *
 * ── What it offers ───────────────────────────────────────────────────
 * The same doctor's published, unbooked, future times, as the server
 * lists them, in the appointment's own time zone. Slots at a different
 * hospital are not offered (the server refuses a cross-hospital move);
 * that is narrowing a list the server sent, not computing availability.
 * Whether a patient may ask at all is `availableActions` — if the server
 * no longer lists `reschedule`, the form is replaced by an explanation:
 * the open request itself when there is one. That is what a patient sees
 * whose request was filed and whose answer was lost.
 *
 * ── Failure keeps the form ───────────────────────────────────────────
 * A taken time refreshes the list and clears only the selection; the
 * note stays. An open request, a changed appointment, a dropped
 * connection each say so in words. Nothing signs the patient out.
 */
export function RescheduleRequestScreen({ navigation, route }: Props) {
  const t = useT();
  const appointment = useAppointment(route.params.appointmentId);

  // The request resolves later than the tap. If the patient has left in the
  // meantime, to another tab (which pops this stack to its root) or to
  // another screen, a `goBack()` now would not be this screen's back: it
  // would reach the tab router and throw them to Home. Only go back from a
  // screen that is still mounted and in front.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const leave = () => {
    if (mounted.current && navigation.isFocused()) navigation.goBack();
  };

  return (
    <Screen
      testID="reschedule-screen"
      onRefresh={() => void appointment.refetch()}
      refreshing={appointment.isRefetching}
    >
      <Text variant="h1" {...headingA11y(t('reschedule.title'))}>
        {t('reschedule.title')}
      </Text>
      {/*
        `keepDataOnRefreshError`: every attempt re-reads the appointment, so
        a dropped connection fails that read too. Swapping in the error state
        would unmount the form, and with it the message about what failed and
        the idempotency key its retry must be sent under.
      */}
      <AsyncBoundary
        query={appointment}
        testID="reschedule-appointment"
        loading={<SkeletonCard />}
        keepDataOnRefreshError
      >
        {(data) =>
          data.availableActions.includes('reschedule') ? (
            <RescheduleForm appointment={data} onDone={leave} />
          ) : data.pendingRescheduleRequest !== null ? (
            <>
              <RescheduleRequestPanel
                appointmentId={data.id}
                pending={data.pendingRescheduleRequest}
                timeZone={data.clinicTimezone}
              />
              <Button
                label={t('action.back')}
                tone="secondary"
                testID="reschedule-back"
                onPress={() => navigation.goBack()}
              />
            </>
          ) : (
            <Card tone="info" testID="reschedule-unavailable">
              <Text variant="body">{t('reschedule.unavailable')}</Text>
              <Button
                label={t('action.back')}
                tone="secondary"
                testID="reschedule-back"
                onPress={() => navigation.goBack()}
              />
            </Card>
          )
        }
      </AsyncBoundary>
    </Screen>
  );
}

function RescheduleForm({
  appointment,
  onDone,
}: {
  appointment: AppointmentDetail;
  onDone: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const { formatDate, formatDateTime, formatTime } = useDateFormat();
  const timeZone = appointment.clinicTimezone;

  // The picked time and the note, held in memory so they survive leaving
  // the tab (`drafts/draft-store.ts`). A restored slot is only a candidate:
  // it counts as picked once it has been checked against the slots offered now.
  const [draft, setDraft, clearDraft] = useDraft<RescheduleDraft>(
    `reschedule:${appointment.id}`,
    EMPTY_DRAFT,
  );
  const { slotId, note } = draft;
  const setSlotId = (next: string | null) => setDraft((current) => ({ ...current, slotId: next }));
  const setNote = (next: string) => setDraft((current) => ({ ...current, note: next }));
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const inFlight = useRef(false);
  /** A 429's wait: Send stays disabled until it ends (issue #97). */
  const waiting = useRetryWait(failure, failure?.retryAfterSeconds ?? null);

  // Fixed for the life of the mount: a window that moved on every render
  // would be a new query key on every render.
  const { from, to } = useMemo(() => {
    const now = Date.now();
    return {
      from: new Date(now).toISOString(),
      to: new Date(now + WINDOW_DAYS * 86_400_000).toISOString(),
    };
  }, []);
  const slots = useSlots(appointment.doctor.id, from, to);
  const request = useRequestReschedule(appointment.id);

  const hospitalId = appointment.hospital?.id;
  const offered = useMemo(
    () =>
      (slots.data ?? [])
        .filter((slot) => hospitalId === undefined || slot.hospital.id === hospitalId)
        // Ordering what the server sent, not judging it.
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    [slots.data, hospitalId],
  );
  const days = useMemo(
    () => groupByDay(offered, (iso) => formatDate(iso, timeZone)),
    [offered, formatDate, timeZone],
  );

  // A slot restored from memory may have been taken since: once the offered
  // slots are known, check it, and drop it quietly if it is not among them.
  // The note stays. Only a RESTORED slot is checked: one picked in this
  // visit is the patient's choice and a taken one is answered by the server
  // (`slot_taken`, below), exactly as before drafts existed. Until the check
  // has run the restored slot is not shown as picked, nor can it be sent.
  const restoredSlotId = useRef(draft.slotId);
  const [verified, setVerified] = useState(draft.slotId === null);
  const slotsLoaded = slots.data !== undefined;
  useEffect(() => {
    if (verified || !slotsLoaded) return;
    const restored = restoredSlotId.current;
    if (restored !== null && !offered.some((slot) => slot.id === restored)) {
      setDraft((current) => (current.slotId === restored ? { ...current, slotId: null } : current));
    }
    setVerified(true);
  }, [verified, slotsLoaded, offered, setDraft]);
  const pickedId = verified ? slotId : null;
  const chosen = offered.find((slot) => slot.id === pickedId);

  const submit = async () => {
    if (pickedId === null || inFlight.current) return;
    inFlight.current = true;
    setFailure(null);
    const finish = () => {
      clearDraft();
      toast.show(t('reschedule.submitted.toast'), 'success');
      announce(t('reschedule.submitted.a11y'));
      onDone();
    };
    try {
      const trimmed = note.trim();
      await request.mutateAsync({ slotId: pickedId, ...(trimmed === '' ? {} : { note: trimmed }) });
      finish();
    } catch (error) {
      if (isCancelled(error)) return;
      const classified = classifyActionError(error);
      // An earlier attempt whose answer was lost did go through.
      if (classified.kind === 'already_applied') {
        finish();
        return;
      }
      setFailure(classified);
      announce(t(classified.messageKey, classified.messageParams));
      if (classified.kind === 'slot_taken') {
        // Keep what the patient wrote; only the time is no longer theirs to pick.
        setSlotId(null);
        void slots.refetch();
      }
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <View style={{ rowGap: theme.space[4] }}>
      <Card>
        <Text variant="label" color="textTertiary">
          {t('reschedule.current')}
        </Text>
        <Text variant="body" testID="reschedule-current">
          {formatDateTime(appointment.startsAt, timeZone)}
        </Text>
        {appointment.hospital === null ? null : (
          <Text variant="caption" color="textTertiary">
            {appointment.hospital.name}
          </Text>
        )}
        {isDeviceTimeZone(timeZone) ? null : (
          <Text variant="caption" color="textTertiary" testID="reschedule-zone">
            {t('appointment.clinicTime')}
          </Text>
        )}
      </Card>

      <Card tone="warning" testID="reschedule-explainer">
        <View style={[styles.row, { columnGap: theme.space[2] }]}>
          <Icon name="info" size={16} color="warning" />
          <View style={[styles.grow, { rowGap: theme.space[1] }]}>
            <Text variant="bodyStrong">{t('reschedule.explainer.title')}</Text>
            <Text variant="bodySm" color="textSecondary">
              {t('reschedule.stays')}
            </Text>
            <Text variant="bodySm" color="textSecondary">
              {t('reschedule.notHeld')}
            </Text>
          </View>
        </View>
      </Card>

      <View style={{ rowGap: theme.space[3] }}>
        <Text variant="h2" {...headingA11y(t('reschedule.pick.title'))}>
          {t('reschedule.pick.title')}
        </Text>
        <AsyncBoundary
          query={slots}
          testID="reschedule-slots"
          loading={<SkeletonCard />}
          isEmpty={() => offered.length === 0}
          empty={{
            icon: 'calendar',
            title: t('reschedule.pick.empty.title'),
            body: t('reschedule.pick.empty.body'),
          }}
        >
          {() => (
            <View style={{ rowGap: theme.space[3] }}>
              {days.map((day) => (
                <View key={day.label} style={{ rowGap: theme.space[2] }}>
                  <Text variant="label" color="textSecondary" {...headingA11y(day.label)}>
                    {day.label}
                  </Text>
                  {/* One time per row, as in the booking flow; the page scrolls. */}
                  <View
                    accessibilityRole="radiogroup"
                    accessibilityLabel={day.label}
                    testID="reschedule-day-times"
                    style={{ rowGap: theme.space[2] }}
                  >
                    {day.slots.map((slot) => (
                      <OptionRow
                        key={slot.id}
                        testID={`reschedule-slot-${slot.id}`}
                        label={formatTime(slot.startsAt, timeZone)}
                        accessibilityLabel={formatDateTime(slot.startsAt, timeZone)}
                        selected={pickedId === slot.id}
                        disabled={request.isPending}
                        onPress={() => setSlotId(slot.id)}
                      />
                    ))}
                  </View>
                </View>
              ))}
            </View>
          )}
        </AsyncBoundary>
      </View>

      <Input
        label={t('reschedule.note.label')}
        testID="reschedule-note"
        value={note}
        onChangeText={(value) => setNote(value.slice(0, NOTE_MAX))}
        multiline
        disabled={request.isPending}
        hint={t('reschedule.note.hint', { used: note.length, max: NOTE_MAX })}
      />

      {chosen === undefined ? null : (
        <Text variant="bodySm" color="textSecondary" testID="reschedule-chosen">
          {t('reschedule.chosen', { when: isolate(formatDateTime(chosen.startsAt, timeZone)) })}
        </Text>
      )}

      {failure === null ? null : (
        <ActionFailureCard failure={failure} testID="reschedule-failure" />
      )}

      <Button
        label={t('reschedule.submit')}
        size="lg"
        fullWidth
        disabled={pickedId === null || waiting}
        loading={request.isPending}
        testID="reschedule-submit"
        onPress={() => void submit()}
      />
    </View>
  );
}

/**
 * Groups the server's slots under the date they fall on IN THE CLINIC'S
 * zone. The date label comes from the formatter and the slots keep the
 * server's order; nothing is computed about availability.
 */
function groupByDay(
  slots: readonly BookableSlot[],
  label: (iso: string) => string,
): { readonly label: string; readonly slots: readonly BookableSlot[] }[] {
  const days: { label: string; slots: BookableSlot[] }[] = [];
  for (const slot of slots) {
    const text = label(slot.startsAt);
    const last = days[days.length - 1];
    if (last?.label === text) last.slots.push(slot);
    else days.push({ label: text, slots: [slot] });
  }
  return days;
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  row: { alignItems: 'flex-start', flexDirection: 'row' },
});
