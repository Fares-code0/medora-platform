import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readBoolean,
  readData,
  readEnum,
  readOptionalString,
  readString,
} from '@/api/http';

/**
 * The clinic working week over HTTP — API §18 (M23.3),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * | Port method | Endpoint                          |
 * | ----------- | --------------------------------- |
 * | `list`      | `GET /administration/working-days` |
 * | `replace`   | `PUT /administration/working-days` |
 *
 * ## What the wire does and does not carry
 *
 * - **Seven rows**, one per weekday, `day` being `Mon … Sun`, or none at all
 *   while neither the hospital nor the platform has saved a week. The first
 *   `PUT` creates them; after that they change but are never added or removed.
 * - `PUT` takes the **whole week** (exactly seven rows, each weekday once) and
 *   answers with the stored week. There is no per-day route and no `If-Match`:
 *   concurrent edits are last-write-wins, so a save re-reads the week and
 *   sends the server's other six rows unchanged (see `LiveScheduleSection`).
 * - `startTime` / `endTime` are `HH:MM` (24 h), and the server requires
 *   `startTime < endTime` for **every** row, closed days included (422).
 * - `breakLabel` is free text (at most 80 characters) or `null`; it is a label,
 *   not a time range.
 */

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const BREAK_LABEL_MAX = 80;

export interface WorkingDay {
  readonly day: Weekday;
  readonly open: boolean;
  /** `HH:MM`, 24 h. */
  readonly startTime: string;
  /** `HH:MM`, 24 h. */
  readonly endTime: string;
  readonly breakLabel: string | null;
}

export interface ScheduleService {
  /** Empty where no week has been saved. */
  list(): Promise<readonly WorkingDay[]>;
  replace(week: readonly WorkingDay[]): Promise<readonly WorkingDay[]>;
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeOfDay(value: string): boolean {
  return TIME_OF_DAY.test(value);
}

function readTime(record: Record<string, unknown>, key: string, what: string): string {
  const value = readString(record, key, what);
  if (!isTimeOfDay(value)) throw malformedResponse(what);
  return value;
}

function toWorkingDay(value: unknown): WorkingDay {
  const what = 'working-days[]';
  const record = asRecord(value, what);
  return {
    day: readEnum(record, 'day', WEEKDAYS, what),
    open: readBoolean(record, 'open', what),
    startTime: readTime(record, 'startTime', what),
    endTime: readTime(record, 'endTime', what),
    breakLabel: readOptionalString(record, 'breakLabel', what),
  };
}

/** The seven rows, Monday first. Anything but one row per weekday is malformed. */
export function toWorkingWeek(body: unknown): readonly WorkingDay[] {
  const data = readData(body, 'working-days');
  if (!Array.isArray(data)) throw malformedResponse('working-days');
  const rows = (data as readonly unknown[]).map(toWorkingDay);
  if (rows.length !== WEEKDAYS.length) throw malformedResponse('working-days');
  const byDay = new Map(rows.map((row) => [row.day, row] as const));
  if (byDay.size !== WEEKDAYS.length) throw malformedResponse('working-days');
  return WEEKDAYS.map((day) => byDay.get(day) as WorkingDay);
}

/** The body a `PUT` sends: the week, Monday first, nothing the server would not accept. */
export function toPutBody(week: readonly WorkingDay[]): readonly WorkingDay[] {
  return WEEKDAYS.map((day) => week.find((row) => row.day === day) as WorkingDay).map((row) => ({
    day: row.day,
    open: row.open,
    startTime: row.startTime,
    endTime: row.endTime,
    breakLabel: row.breakLabel,
  }));
}

export type DayProblem = 'time' | 'order' | 'break';

/** The server's rules for one row, so a refusal is caught before it is sent. */
export function dayProblem(day: WorkingDay): DayProblem | null {
  if (!isTimeOfDay(day.startTime) || !isTimeOfDay(day.endTime)) return 'time';
  if (day.startTime >= day.endTime) return 'order';
  if (day.breakLabel !== null && day.breakLabel.length > BREAK_LABEL_MAX) return 'break';
  return null;
}

/** Whether two rows say the same thing (a blank break and no break are the same). */
export function sameDay(a: WorkingDay, b: WorkingDay): boolean {
  return (
    a.day === b.day &&
    a.open === b.open &&
    a.startTime === b.startTime &&
    a.endTime === b.endTime &&
    (a.breakLabel ?? '') === (b.breakLabel ?? '')
  );
}

/**
 * What is edited where no week is stored: every day closed, so nothing is
 * presented as opening hours. The times only fill the fields of a day that is
 * opened; the server wants a valid pair on closed days too.
 */
export const UNSET_WEEK: readonly WorkingDay[] = WEEKDAYS.map((day) => ({
  day,
  open: false,
  startTime: '08:00',
  endTime: '16:00',
  breakLabel: null,
}));

/** The stored week, or an empty list where none has been saved yet. */
function toStoredWeek(body: unknown): readonly WorkingDay[] {
  const data = readData(body, 'working-days');
  return Array.isArray(data) && data.length === 0 ? [] : toWorkingWeek(body);
}

const PATH = '/administration/working-days';

export const httpScheduleService: ScheduleService = {
  list: async () => toStoredWeek(await apiClient.get(PATH)),
  replace: async (week) => toWorkingWeek(await apiClient.put(PATH, toPutBody(week))),
};

export const scheduleKeys = {
  /** One hospital's own week, or with `null` the platform-wide default. */
  week: (hospitalId: string | null) =>
    ['admin', 'schedule', 'live', hospitalId ?? 'default'] as const,
};
