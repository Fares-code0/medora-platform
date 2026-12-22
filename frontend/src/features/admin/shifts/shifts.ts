import { apiClient } from '@/api/client';
import { asRecord, malformedResponse, readArray, readData, readEnum, readString } from '@/api/http';
import type { MessageKey } from '@/i18n';

import type { OperationalListQuery } from '../rooms/rooms';

/**
 * Shifts over HTTP: API section 18 (M23.3),
 * `backend/src/modules/administration/controllers/administration.controller.ts`
 * (class `@Roles('admin')`, `@HospitalScope()`).
 *
 * Shifts are hospital-owned (#261, D-02): a Hospital Admin reads and writes
 * their own hospital's; a Platform Admin may only read (every hospital's, or
 * one with `?hospitalId=`), and every write answers 403. The server takes the
 * hospital from the caller's assignment; nothing here sends one on a write.
 *
 * | Port method | Endpoint                                      |
 * | ----------- | --------------------------------------------- |
 * | `list`      | `GET /administration/shifts` (bare array)     |
 * | `create`    | `POST /administration/shifts` (201)           |
 * | `remove`    | `DELETE /administration/shifts/:id` (204)     |
 *
 * There is **no PATCH**: an assignment's days cannot be toggled in place, so
 * the live planner is read-only per cell. A removed assignment still holds its
 * (person, hospital, kind) key, so it cannot be assigned again (409). `days` is seven booleans, Monday first.
 */

export const SHIFT_KINDS = ['morning', 'evening', 'on-call', 'vacation', 'leave'] as const;
export type LiveShiftKind = (typeof SHIFT_KINDS)[number];

export const SHIFT_KIND_KEY: Record<LiveShiftKind, MessageKey> = {
  morning: 'admin.shifts.kind.morning',
  evening: 'admin.shifts.kind.evening',
  'on-call': 'admin.shifts.kind.onCall',
  vacation: 'admin.shifts.kind.vacation',
  leave: 'admin.shifts.kind.leave',
};

/** Monday first, matching the server's `days` array. */
export const SHIFT_DAY_KEYS: readonly MessageKey[] = [
  'admin.shifts.day.mon',
  'admin.shifts.day.tue',
  'admin.shifts.day.wed',
  'admin.shifts.day.thu',
  'admin.shifts.day.fri',
  'admin.shifts.day.sat',
  'admin.shifts.day.sun',
];

export interface LiveShift {
  readonly id: string;
  readonly staffId: string;
  readonly kind: LiveShiftKind;
  readonly days: readonly boolean[];
}

export interface NewShift {
  readonly staffId: string;
  readonly kind: LiveShiftKind;
  readonly days: readonly boolean[];
}

export interface ShiftsService {
  list(query?: OperationalListQuery): Promise<readonly LiveShift[]>;
  create(draft: NewShift): Promise<LiveShift>;
  remove(id: string): Promise<void>;
}

function toShift(value: unknown): LiveShift {
  const what = 'shifts[]';
  const record = asRecord(value, what);
  const days = readArray(record, 'days', what);
  if (days.length !== 7 || days.some((day) => typeof day !== 'boolean')) {
    throw malformedResponse(`${what}.days`);
  }
  return {
    id: readString(record, 'id', what),
    staffId: readString(record, 'staffId', what),
    kind: readEnum(record, 'kind', SHIFT_KINDS, what),
    days: days as readonly boolean[],
  };
}

export function toShifts(body: unknown): readonly LiveShift[] {
  const data = readData(body, 'shifts');
  if (!Array.isArray(data)) throw malformedResponse('shifts');
  return (data as readonly unknown[]).map(toShift);
}

export function toShiftRow(body: unknown): LiveShift {
  return toShift(readData(body, 'shift'));
}

const PATH = '/administration/shifts';

export const httpShiftsService: ShiftsService = {
  list: async (query = {}) =>
    toShifts(
      await apiClient.get(
        PATH,
        query.hospitalId === undefined ? undefined : { hospitalId: query.hospitalId },
      ),
    ),
  create: async (draft) => toShiftRow(await apiClient.post(PATH, draft)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const shiftKeys = {
  /** Prefix of every shifts list; invalidating it refreshes each filter. */
  list: ['admin', 'shifts', 'live'] as const,
  filtered: (hospitalId: string | null) =>
    ['admin', 'shifts', 'live', hospitalId ?? 'all'] as const,
};

/** A person a shift can name: the id the server checks, and how to show it. */
export interface ShiftStaffMember {
  readonly id: string;
  readonly name: string;
  /**
   * Whether a new shift may name them. The server accepts only a staff member
   * with an active affiliation at the hospital (422 "No such staff member"),
   * so a person whose affiliation ended is named on old rows but not offered.
   */
  readonly assignable: boolean;
}

/**
 * Who the planner can name, supplied by the workspace that mounts it: the
 * platform roster on `/admin`, the hospital's own staff affiliations in the
 * Hospital Admin workspace. `members` is `undefined` while loading or when
 * the list could not be read, and `problem` says which: `forbidden` (a 403,
 * or a session without the capability the route requires) or `failed`
 * (anything else, which `retry` may cure).
 */
export interface ShiftStaffDirectory {
  readonly members: readonly ShiftStaffMember[] | undefined;
  readonly problem: 'forbidden' | 'failed' | null;
  readonly retry: () => void;
}
