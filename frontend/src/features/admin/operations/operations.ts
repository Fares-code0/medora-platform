import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';

/**
 * The hospital's queue and waiting room over HTTP: API section 18 (M23.4),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * | Port method  | Endpoint                                           | Who                |
 * | ------------ | -------------------------------------------------- | ------------------ |
 * | `queue`      | `GET  /administration/queue`                       | admin or reception |
 * | `advance`    | `POST /administration/queue/:id/advance` (204)     | admin              |
 * | `remove`     | `POST /administration/queue/:id/remove` (204)      | admin              |
 * | `assignRoom` | `POST /administration/queue/:id/assign-room` (200) | admin              |
 * | `waiting`    | `GET  /administration/waiting-room`                | admin or reception |
 * | `call`       | `POST /administration/waiting-room/:id/call` (200) | admin              |
 * | `seat`       | `POST /administration/waiting-room/:id/seat` (200) | admin              |
 *
 * Every route is `@HospitalScope()`: the queue and the waiting room are one
 * hospital's own, so a Platform Admin is refused with 403
 * `hospital_scope_required` (the `/admin` routes therefore do not mount these
 * screens; see `HospitalScopeUnavailableSection`). A reception or a Hospital
 * Admin session is confined to its hospital by the server.
 *
 * The server masks the MRN (`patientMrn`), withholds the visit reason
 * (ADR-054) and derives `waitingMinutes` and `delayed` from timestamps; none
 * of that is recomputed here. `call` moves `waiting` to `called`, `seat` moves
 * `called` to `in-room`; any other move is a 409 `invalid_status_transition`.
 */

export const QUEUE_PRIORITIES = ['routine', 'priority', 'urgent'] as const;
export type QueuePriority = (typeof QUEUE_PRIORITIES)[number];

export const WAITING_STATUSES = ['waiting', 'called', 'in-room'] as const;
export type WaitingStatus = (typeof WAITING_STATUSES)[number];

export interface LiveQueueEntry {
  readonly id: string;
  readonly ticket: string;
  /** Already masked by the server; `null` for a walk-in with no record. */
  readonly patientMrn: string | null;
  readonly patientName: string;
  readonly priority: QueuePriority;
  readonly enqueuedAt: string;
  readonly waitingMinutes: number;
  readonly estimatedMinutes: number;
  readonly roomId: string | null;
  readonly delayed: boolean;
}

export interface LiveWaitingEntry {
  readonly id: string;
  readonly patientMrn: string | null;
  readonly patientName: string;
  readonly appointmentId: string | null;
  readonly appointmentTime: string | null;
  readonly checkedInAt: string;
  readonly waitingMinutes: number;
  readonly area: string;
  readonly status: WaitingStatus;
}

export interface OperationsService {
  queue(): Promise<readonly LiveQueueEntry[]>;
  advance(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /**
   * Puts a queued patient in one of this hospital's rooms (`{ roomId }`). The
   * server checks the room is the caller's hospital's own (422 otherwise) and
   * answers the entry as it now stands.
   */
  assignRoom(id: string, roomId: string): Promise<LiveQueueEntry>;
  waiting(): Promise<readonly LiveWaitingEntry[]>;
  call(id: string): Promise<LiveWaitingEntry>;
  seat(id: string): Promise<LiveWaitingEntry>;
}

function toQueueEntry(value: unknown): LiveQueueEntry {
  const what = 'queue[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    ticket: readString(record, 'ticket', what),
    patientMrn: readOptionalString(record, 'patientMrn', what),
    patientName: readString(record, 'patientName', what),
    priority: readEnum(record, 'priority', QUEUE_PRIORITIES, what),
    enqueuedAt: readString(record, 'enqueuedAt', what),
    waitingMinutes: readNumber(record, 'waitingMinutes', what),
    estimatedMinutes: readNumber(record, 'estimatedMinutes', what),
    roomId: readOptionalString(record, 'roomId', what),
    delayed: readBoolean(record, 'delayed', what),
  };
}

function toWaitingEntry(value: unknown): LiveWaitingEntry {
  const what = 'waitingRoom[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    patientMrn: readOptionalString(record, 'patientMrn', what),
    patientName: readString(record, 'patientName', what),
    appointmentId: readOptionalString(record, 'appointmentId', what),
    appointmentTime: readOptionalString(record, 'appointmentTime', what),
    checkedInAt: readString(record, 'checkedInAt', what),
    waitingMinutes: readNumber(record, 'waitingMinutes', what),
    area: readString(record, 'area', what),
    status: readEnum(record, 'status', WAITING_STATUSES, what),
  };
}

export function toQueue(body: unknown): readonly LiveQueueEntry[] {
  const data = readData(body, 'queue');
  if (!Array.isArray(data)) throw malformedResponse('queue');
  return (data as readonly unknown[]).map(toQueueEntry);
}

export function toWaitingRoom(body: unknown): readonly LiveWaitingEntry[] {
  const data = readData(body, 'waitingRoom');
  if (!Array.isArray(data)) throw malformedResponse('waitingRoom');
  return (data as readonly unknown[]).map(toWaitingEntry);
}

function toQueueEntryRow(body: unknown): LiveQueueEntry {
  return toQueueEntry(readData(body, 'queue entry'));
}

function toWaitingEntryRow(body: unknown): LiveWaitingEntry {
  return toWaitingEntry(readData(body, 'waitingRoom entry'));
}

const PATH = '/administration';
const enc = encodeURIComponent;

export const httpOperationsService: OperationsService = {
  queue: async () => toQueue(await apiClient.get(`${PATH}/queue`)),
  advance: async (id) => {
    await apiClient.post<unknown>(`${PATH}/queue/${enc(id)}/advance`);
  },
  remove: async (id) => {
    await apiClient.post<unknown>(`${PATH}/queue/${enc(id)}/remove`);
  },
  assignRoom: async (id, roomId) =>
    toQueueEntryRow(await apiClient.post(`${PATH}/queue/${enc(id)}/assign-room`, { roomId })),
  waiting: async () => toWaitingRoom(await apiClient.get(`${PATH}/waiting-room`)),
  call: async (id) =>
    toWaitingEntryRow(await apiClient.post(`${PATH}/waiting-room/${enc(id)}/call`)),
  seat: async (id) =>
    toWaitingEntryRow(await apiClient.post(`${PATH}/waiting-room/${enc(id)}/seat`)),
};

export const operationsKeys = {
  queue: ['admin', 'operations', 'queue', 'live'] as const,
  waiting: ['admin', 'operations', 'waiting-room', 'live'] as const,
};
