import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readBoolean,
  readData,
  readEnum,
  readString,
} from '@/api/http';

import type { OperationalListQuery } from '../rooms/rooms';

/**
 * Holidays over HTTP: API section 18 (M23.3),
 * `backend/src/modules/administration/controllers/administration.controller.ts`
 * (class `@Roles('admin')`, `@HospitalScope()`).
 *
 * Holidays are hospital-owned (#382, D-02): a Hospital Admin manages their own
 * hospital's; a Platform Admin may only read them (`?hospitalId=` narrows the
 * list to one hospital), and every write answers 403. Legacy holidays with no
 * hospital appear only in a Platform Admin's unfiltered list.
 *
 * | Port method | Endpoint                              |
 * | ----------- | ------------------------------------- |
 * | `list`      | `GET /administration/holidays`        |
 * | `create`    | `POST /administration/holidays` (201) |
 * | `remove`    | `DELETE /administration/holidays/:id` (204) |
 *
 * There is **no PATCH**: a holiday cannot be edited, so the live screen offers
 * no Edit. A removal is soft on the server and the row still occupies the
 * hospital's unique `(name, date)` index, so re-adding a removed holiday answers 409.
 */

export const HOLIDAY_KINDS = ['public', 'clinic'] as const;
export type HolidayKind = (typeof HOLIDAY_KINDS)[number];

export const HOLIDAY_NAME_MAX = 120;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface LiveHoliday {
  readonly id: string;
  readonly name: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly kind: HolidayKind;
  readonly recurring: boolean;
}

export interface NewHoliday {
  readonly name: string;
  readonly date: string;
  readonly kind: HolidayKind;
  readonly recurring: boolean;
}

export interface HolidaysService {
  list(query?: OperationalListQuery): Promise<readonly LiveHoliday[]>;
  create(draft: NewHoliday): Promise<LiveHoliday>;
  remove(id: string): Promise<void>;
}

function toHoliday(value: unknown): LiveHoliday {
  const what = 'holidays[]';
  const record = asRecord(value, what);
  const date = readString(record, 'date', what);
  if (!DAY.test(date)) throw malformedResponse(`${what}.date`);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    date,
    kind: readEnum(record, 'kind', HOLIDAY_KINDS, what),
    recurring: readBoolean(record, 'recurring', what),
  };
}

export function toHolidays(body: unknown): readonly LiveHoliday[] {
  const data = readData(body, 'holidays');
  if (!Array.isArray(data)) throw malformedResponse('holidays');
  return (data as readonly unknown[]).map(toHoliday);
}

export function toHolidayRow(body: unknown): LiveHoliday {
  return toHoliday(readData(body, 'holiday'));
}

/** True when `value` is a real calendar day written `YYYY-MM-DD`. */
export function isCalendarDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

const PATH = '/administration/holidays';

export const httpHolidaysService: HolidaysService = {
  list: async (query = {}) =>
    toHolidays(
      await apiClient.get(
        PATH,
        query.hospitalId === undefined ? undefined : { hospitalId: query.hospitalId },
      ),
    ),
  create: async (draft) => toHolidayRow(await apiClient.post(PATH, draft)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const holidayKeys = {
  /** Prefix of every holidays list; invalidating it refreshes each filter. */
  list: ['admin', 'holidays', 'live'] as const,
  filtered: (hospitalId: string | null) =>
    ['admin', 'holidays', 'live', hospitalId ?? 'all'] as const,
};
