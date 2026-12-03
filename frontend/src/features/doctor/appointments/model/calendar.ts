import { hashString } from '@/features/shared-domain/patient-identity';
import { wallClockIn } from '@/i18n';

import { appointmentZone } from './clinic-time';
import type { Appointment } from './types';

/**
 * Pure calendar math for the Day/Week/Month views and the reschedule
 * slot picker. Date keys are local-timezone `YYYY-MM-DD` strings — the
 * clinical day boundary is the clinic's local day. No date library
 * until one is warranted.
 */

export type DateKey = string;

export function toDateKey(date: Date): DateKey {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

export function todayKey(): DateKey {
  return toDateKey(new Date());
}

export function parseDateKey(key: DateKey): Date {
  const [year = 1970, month = 1, day = 1] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(parseDateKey(value).getTime());
}

export function addDays(key: DateKey, days: number): DateKey {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

export function addMonths(key: DateKey, months: number): DateKey {
  const date = parseDateKey(key);
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  return toDateKey(date);
}

/** Monday-first week. */
export function startOfWeek(key: DateKey): DateKey {
  const date = parseDateKey(key);
  const shift = (date.getDay() + 6) % 7;
  return addDays(key, -shift);
}

export function weekDays(key: DateKey): readonly DateKey[] {
  const start = startOfWeek(key);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export interface MonthCell {
  readonly key: DateKey;
  readonly inMonth: boolean;
}

/** Full month grid: complete Monday-first weeks covering the month. */
export function monthGrid(key: DateKey): ReadonlyArray<readonly MonthCell[]> {
  const anchor = parseDateKey(key);
  const month = anchor.getMonth();
  const firstKey = toDateKey(new Date(anchor.getFullYear(), month, 1));
  let cursor = startOfWeek(firstKey);

  const weeks: MonthCell[][] = [];
  do {
    const week = Array.from({ length: 7 }, (_, index) => {
      const cellKey = addDays(cursor, index);
      return { key: cellKey, inMonth: parseDateKey(cellKey).getMonth() === month };
    });
    weeks.push(week);
    cursor = addDays(cursor, 7);
  } while (parseDateKey(cursor).getMonth() === month);

  return weeks;
}

/**
 * The appointment's civil day. With `timeZone` (the clinic's; `null` for the
 * device's) it is read on that zone's wall clock — the reschedule and
 * propose dialogs, whose slots are clinic-clock times. Without it, the
 * device's local day, as the calendar views read it.
 */
export function appointmentDateKey(appointment: Appointment, timeZone?: string | null): DateKey {
  const instant = new Date(appointment.dateTime);
  return timeZone === undefined ? toDateKey(instant) : wallClockIn(instant, timeZone).date;
}

/**
 * The appointment's civil day in ITS OWN hospital's zone (#101 D8), falling
 * back to `fallback` (`null`: the device's) for one that names none.
 */
export function appointmentOwnDateKey(
  appointment: Appointment,
  fallback: string | null = null,
): DateKey {
  const zone = appointmentZone(appointment, fallback);
  const instant = new Date(appointment.dateTime);
  return zone === null ? toDateKey(instant) : wallClockIn(instant, zone).date;
}

/**
 * Group per day, each appointment read in its own zone — what the calendar
 * views use, so a doctor of two hospitals sees each visit on its own day.
 */
export function groupByOwnDate(
  appointments: readonly Appointment[],
  fallback: string | null = null,
): ReadonlyMap<DateKey, readonly Appointment[]> {
  const map = new Map<DateKey, Appointment[]>();
  for (const appointment of appointments) {
    const key = appointmentOwnDateKey(appointment, fallback);
    const bucket = map.get(key);
    if (bucket) bucket.push(appointment);
    else map.set(key, [appointment]);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => a.dateTime.localeCompare(b.dateTime));
  }
  return map;
}

/**
 * Group (already filtered) appointments per day, sorted by start time; the
 * day read in `timeZone` when one is given (see `appointmentDateKey`).
 */
export function groupByDate(
  appointments: readonly Appointment[],
  timeZone?: string | null,
): ReadonlyMap<DateKey, readonly Appointment[]> {
  const map = new Map<DateKey, Appointment[]>();
  for (const appointment of appointments) {
    const key = appointmentDateKey(appointment, timeZone);
    const bucket = map.get(key);
    if (bucket) bucket.push(appointment);
    else map.set(key, [appointment]);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => a.dateTime.localeCompare(b.dateTime));
  }
  return map;
}

/* ── Reschedule slot picker (mock availability) ─────────────────── */

/** Half-hour clinic slots 09:00–16:30. */
export const RESCHEDULE_SLOTS: readonly string[] = Array.from({ length: 16 }, (_, index) => {
  const hour = 9 + Math.floor(index / 2);
  return `${String(hour).padStart(2, '0')}:${index % 2 === 0 ? '00' : '30'}`;
});

export interface SlotAvailability {
  readonly time: string;
  readonly available: boolean;
  /** True when an existing appointment occupies the slot (mock conflict). */
  readonly conflict: boolean;
}

/**
 * Slot availability: real appointments on that day block their slots
 * (conflict detection). With `simulateBusy` — the mock only — a
 * deterministic pseudo-busy pattern seeded from the date is added so
 * different days look organically different; over HTTP it is off, because
 * a slot marked busy by a seed would be invented unavailability, and the
 * server alone decides what its working hours allow.
 *
 * With `timeZone` (the clinic's; `null` for the device's) a booking's slot is
 * read on that zone's wall clock, matching the clinic-clock slot labels;
 * without it, on the device's clock as before.
 */
export function slotAvailabilityFor(
  dateKey: DateKey,
  dayAppointments: readonly Appointment[],
  simulateBusy = true,
  timeZone?: string | null,
): readonly SlotAvailability[] {
  const slotOf = (hours: number, minutes: number) =>
    `${String(hours).padStart(2, '0')}:${minutes < 30 ? '00' : '30'}`;
  const booked = new Set(
    dayAppointments
      .filter((a) => a.status !== 'cancelled' && a.status !== 'no-show')
      .map((a) => {
        const date = new Date(a.dateTime);
        if (timeZone === undefined) return slotOf(date.getHours(), date.getMinutes());
        const { minutes } = wallClockIn(date, timeZone);
        return slotOf(Math.floor(minutes / 60), minutes % 60);
      }),
  );
  const seed = hashString(dateKey);
  return RESCHEDULE_SLOTS.map((time, index) => {
    const conflict = booked.has(time);
    const pseudoBusy = simulateBusy && (seed >> (index % 28)) % 5 === 0;
    return { time, conflict, available: !conflict && !pseudoBusy };
  });
}
