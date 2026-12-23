import { useMemo } from 'react';

import { StyleSheet, View } from 'react-native';

import { isolate } from '@/accessibility/bidi';
import { Button, Card, Chip, Text } from '@/components';
import { SkeletonCard } from '@/components/feedback/Skeleton';
import { useClinicTimezone, useSlots } from '@/features/appointments/hooks';
import type { BookableSlot } from '@/features/appointments/model/types';
import { useT, useDateFormat } from '@/i18n';
import { useTheme } from '@/theme';
import { isDeviceTimeZone, startOfDayIn } from '@/utils/datetime';

/** How far ahead the preview asks. A week is what "soon" means here. */
const PREVIEW_DAYS = 7;
/** How many times are shown. Three fits one row at large text sizes. */
const PREVIEW_LIMIT = 3;

/**
 * The next few times this doctor is free — checklist G-09.
 *
 * ── It renders slots; it never computes them ─────────────────────────
 *
 * The times come from `useSlots`, which will read
 * `GET /patient/doctors/:id/slots` — doctor-published slots only, signed
 * in (DR-10, DR-09; `docs/multi-hospital/API_CONTRACT_CHANGES.md` §6).
 * The `/public/*` route and BE-06's computed availability it replaces are
 * superseded. Which times are offered is the server's decision, and there
 * is no slot generator in this tree (audit §6, checklist I-04).
 *
 * Two client-side rules are applied to the server's answer, and neither
 * is arithmetic about availability:
 *
 * - **The first three.** A preview is a preview; the booking flow is
 *   where the whole list lives.
 * - **Nothing already past.** A slot whose time has gone is not an
 *   offer. A correct server never returns one, so this is a guard
 *   rather than a rule — and without it a canned development fixture
 *   would render this morning as bookable this afternoon.
 *
 * ── Three outcomes ───────────────────────────────────────────────────
 *
 * | Outcome | What renders |
 * |---|---|
 * | Slots | The times, each opening the booking flow on that slot |
 * | **Empty** | "No open times in the next 7 days" — a real answer, and the Book button stays, because asking is still allowed |
 * | **Failed** | Nothing. The profile is the screen; its availability is an addition |
 *
 * The failed case is every production build today (the slots route is
 * not built — DR-10), which is why the Book button above this section is not
 * inside it: a patient can always ask, whether or not this client can
 * see a calendar.
 */
export interface AvailabilityPreviewProps {
  readonly doctorId: string;
  /** Opens the booking flow on this time. `undefined` starts at the date step. */
  readonly onPick: (slot?: BookableSlot) => void;
}

export function AvailabilityPreview({ doctorId, onPick }: AvailabilityPreviewProps) {
  const theme = useTheme();
  const { formatDate, formatDateTime, formatTime } = useDateFormat();
  const t = useT();
  /**
   * The platform zone (the device's when the server names none) bounds the
   * week — no hospital is known before the slots arrive. Every time below
   * reads in its own slot's `hospital.timezone`, as the booking flow does.
   */
  const { zone, settled } = useClinicTimezone();

  /**
   * The window is computed ONCE per mount and zone, not per render.
   *
   * `new Date()` inline would put a new millisecond in the query key on
   * every render, and a key that changes every render is a query that
   * never settles — the section would sit on its skeleton for as long as
   * the screen is open. Caught by `availability-preview.test.tsx`, which
   * waited for a time that was never going to arrive.
   */
  const { from, to } = useMemo(
    () => ({
      from: new Date().toISOString(),
      to: startOfDayIn(PREVIEW_DAYS, zone).toISOString(),
    }),
    // Only the zone: the window is otherwise fixed for the life of the
    // mount, and the slots are not asked until the zone has settled, so it
    // is built once. It does not depend on `doctorId` — `useSlots` keys on
    // that itself, so a different doctor is a different query over the
    // same week.
    [zone],
  );
  const slots = useSlots(doctorId, from, to, settled);

  if (!settled || slots.isPending) return <SkeletonCard testID="doctor-availability-loading" />;
  // An addition to the profile, not part of it. See the table above.
  if (slots.isError) return null;

  const now = Date.now();
  const upcoming = slots.data
    .filter((slot) => new Date(slot.startsAt).getTime() > now)
    .slice(0, PREVIEW_LIMIT);

  // A doctor can publish at several hospitals: each time then says where.
  const severalHospitals = new Set(slots.data.map((slot) => slot.hospital.id)).size > 1;
  const whenOf = (slot: BookableSlot) =>
    t('doctor.availability.slot', {
      // Each time in its own hospital's zone (issue #41).
      date: formatDate(slot.startsAt, slot.hospital.timezone),
      time: formatTime(slot.startsAt, slot.hospital.timezone),
    });

  if (upcoming.length === 0) {
    return (
      <Card tone="sunken" testID="doctor-availability-empty">
        <Text variant="bodySm" color="textSecondary">
          {t('doctor.availability.empty')}
        </Text>
      </Card>
    );
  }

  return (
    <Card testID="doctor-availability">
      <Text variant="label" color="textSecondary">
        {t('doctor.availability.title')}
      </Text>

      <View style={[styles.row, { columnGap: theme.space[2], rowGap: theme.space[2] }]}>
        {upcoming.map((slot) => (
          <Chip
            key={slot.id}
            testID={`doctor-availability-${slot.id}`}
            label={
              severalHospitals
                ? t('booking.slot.a11y', {
                    when: whenOf(slot),
                    hospital: isolate(slot.hospital.name),
                  })
                : whenOf(slot)
            }
            accessibilityLabel={t('booking.slot.a11y', {
              when: formatDateTime(slot.startsAt, slot.hospital.timezone),
              hospital: isolate(slot.hospital.name),
            })}
            onPress={() => onPick(slot)}
          />
        ))}
      </View>

      {upcoming.every((slot) => isDeviceTimeZone(slot.hospital.timezone)) ? null : (
        <Text variant="caption" color="textTertiary" testID="doctor-availability-zone">
          {t('appointment.clinicTime')}
        </Text>
      )}

      {/*
        The times above are what the server said a moment ago, and
        somebody else can take one while this screen is open. The booking
        flow re-reads the day and only pre-selects a time still on the
        server's list, so the worst case is a patient landing on the time
        step with nothing chosen rather than on a slot that is gone.
      */}
      <Button
        label={t('doctor.availability.seeAll')}
        tone="secondary"
        size="sm"
        testID="doctor-availability-see-all"
        onPress={() => onPick()}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap' },
});
