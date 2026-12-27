import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  malformedResponse,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';
import type { MessageKey } from '@/i18n';

/**
 * Rooms over HTTP: API section 18 (M23.2),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * Rooms are hospital-owned (D-02, ADR-061 §10 item 40; backend #260). Every
 * route is `@Roles('admin')` + `@HospitalScope()`:
 * - a Hospital Admin lists, creates, edits and deletes its own hospital's
 *   rooms (the server assigns the hospital; another hospital's room is 404);
 * - a Platform Admin may only list — across hospitals, audited, optionally
 *   narrowed by `?hospitalId=` — and every write answers 403.
 * The rows carry no hospital id, so a cross-hospital list cannot say which
 * hospital a room belongs to; the filter is how a reader narrows it.
 *
 * | Port method | Endpoint                                   |
 * | ----------- | ------------------------------------------ |
 * | `list`      | `GET /administration/rooms[?hospitalId=]`  |
 * | `create`    | `POST /administration/rooms` (201)         |
 * | `update`    | `PATCH /administration/rooms/:id`          |
 * | `remove`    | `DELETE /administration/rooms/:id` (204)   |
 *
 * A room's department is one of its own hospital's (#287), sent as
 * `hospitalDepartmentId`. The server derives the catalogue `departmentId` from
 * that department's link and answers 422 on `hospitalDepartmentId` when it is
 * another hospital's or has no link. `departmentId` is never sent: alone, it
 * would clear the room's hospital department.
 * `capacity` is a positive integer up to 500.
 */

export const ROOM_KINDS = ['consultation', 'lab', 'procedure', 'pharmacy', 'waiting'] as const;
export type LiveRoomKind = (typeof ROOM_KINDS)[number];

export const ROOM_STATUSES = ['available', 'occupied', 'cleaning', 'maintenance'] as const;
export type LiveRoomStatus = (typeof ROOM_STATUSES)[number];

export const ROOM_KIND_KEY: Record<LiveRoomKind, MessageKey> = {
  consultation: 'admin.rooms.kind.consultation',
  lab: 'admin.rooms.kind.lab',
  procedure: 'admin.rooms.kind.procedure',
  pharmacy: 'admin.rooms.kind.pharmacy',
  waiting: 'admin.rooms.kind.waiting',
};

export const ROOM_STATUS_KEY: Record<LiveRoomStatus, MessageKey> = {
  available: 'admin.rooms.status.available',
  occupied: 'admin.rooms.status.occupied',
  cleaning: 'admin.rooms.status.cleaning',
  maintenance: 'admin.rooms.status.maintenance',
};

export const ROOM_LIMITS = { name: 80, note: 300, capacityMax: 500 } as const;

export interface LiveRoom {
  readonly id: string;
  readonly name: string;
  readonly kind: LiveRoomKind;
  readonly status: LiveRoomStatus;
  readonly capacity: number;
  readonly note: string;
  /** The catalogue department, which the server derives. */
  readonly departmentId: string;
  /** This hospital's department; null on a room saved before #287. */
  readonly hospitalDepartmentId: string | null;
}

export interface NewRoom {
  readonly name: string;
  readonly kind: LiveRoomKind;
  readonly status: LiveRoomStatus;
  readonly capacity: number;
  readonly note: string;
  readonly hospitalDepartmentId: string;
}

/** A department of one hospital, as a room form needs it. */
export interface RoomDepartment {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  /** Linked to a catalogue department; without a link it can hold no room. */
  readonly linked: boolean;
}

/** Only the fields to change; `PATCH` leaves the rest alone. */
export type RoomChanges = Partial<NewRoom>;

/** Which workspace shows the board: the platform reads, a hospital manages. */
export type OperationalScope = 'platform' | 'hospital';

/**
 * The same choice for a section whose cache is keyed by hospital. In the
 * hospital scope it needs that hospital's id, as the session reports it, for
 * the cache key only: it is never sent. (Rooms also read that hospital's
 * departments, whose route names the hospital in its path.)
 */
export type OwnedSectionProps =
  { readonly scope: 'platform' } | { readonly scope: 'hospital'; readonly ownHospitalId: string };

/** Platform reads only: narrow the cross-hospital list to one hospital. */
export interface OperationalListQuery {
  readonly hospitalId?: string;
}

export interface RoomsService {
  list(query?: OperationalListQuery): Promise<readonly LiveRoom[]>;
  create(draft: NewRoom): Promise<LiveRoom>;
  update(id: string, changes: RoomChanges): Promise<LiveRoom>;
  remove(id: string): Promise<void>;
}

function toRoom(value: unknown): LiveRoom {
  const what = 'rooms[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    kind: readEnum(record, 'kind', ROOM_KINDS, what),
    status: readEnum(record, 'status', ROOM_STATUSES, what),
    capacity: readNumber(record, 'capacity', what),
    note: readOptionalString(record, 'note', what) ?? '',
    departmentId: readString(record, 'departmentId', what),
    hospitalDepartmentId: readOptionalString(record, 'hospitalDepartmentId', what),
  };
}

export function toRooms(body: unknown): readonly LiveRoom[] {
  const data = readData(body, 'rooms');
  if (!Array.isArray(data)) throw malformedResponse('rooms');
  return (data as readonly unknown[]).map(toRoom);
}

export function toRoomRow(body: unknown): LiveRoom {
  return toRoom(readData(body, 'room'));
}

const PATH = '/administration/rooms';

export const httpRoomsService: RoomsService = {
  list: async (query = {}) =>
    toRooms(
      await apiClient.get(
        PATH,
        query.hospitalId === undefined ? undefined : { hospitalId: query.hospitalId },
      ),
    ),
  create: async (draft) => toRoomRow(await apiClient.post(PATH, draft)),
  update: async (id, changes) =>
    toRoomRow(await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

/**
 * `GET /hospitals/:id/departments`, every page: `settings.manageSystem` +
 * `@HospitalScope()`, so a Hospital Admin reads its own hospital's only.
 */
export async function listRoomDepartments(
  hospitalId: string,
  signal?: AbortSignal,
): Promise<readonly RoomDepartment[]> {
  const what = 'hospital departments';
  const rows = await fetchAllPages(
    (page, pageSize) =>
      apiClient.get(
        `/hospitals/${encodeURIComponent(hospitalId)}/departments`,
        { page, pageSize },
        signal === undefined ? {} : { signal },
      ),
    what,
  );
  return rows.map((row) => {
    const record = asRecord(row, what);
    return {
      id: readString(record, 'id', what),
      name: readString(record, 'name', what),
      active: readString(record, 'status', what) === 'ACTIVE',
      linked: readOptionalString(record, 'catalogueDepartmentId', what) !== null,
    };
  });
}

export const roomKeys = {
  departments: (hospitalId: string) => ['admin', 'room-departments', hospitalId] as const,
  /** Prefix of every rooms list; invalidating it refreshes each filter. */
  list: ['admin', 'rooms', 'live'] as const,
  filtered: (hospitalId: string | null) => ['admin', 'rooms', 'live', hospitalId ?? 'all'] as const,
};
