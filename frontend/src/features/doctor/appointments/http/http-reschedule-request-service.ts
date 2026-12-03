import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';

import {
  RESCHEDULE_QUEUE_PAGE_SIZE,
  RESCHEDULE_REQUEST_STATUSES,
  type RescheduleRequest,
  type RescheduleRequestPage,
  type RescheduleRequestService,
} from '../model/reschedule-request-service';

/**
 * Reschedule requests over HTTP — `RescheduleRequestController`
 * (`backend/src/modules/appointments/controllers/reschedule-request.controller.ts`).
 * A refusal (404, `409 slot_taken`, a request no longer pending) comes back
 * as the normalized API error, never as a local status change.
 */

const BASE = '/appointments/reschedule-requests';

export function toRescheduleRequest(value: unknown): RescheduleRequest {
  const what = 'rescheduleRequest';
  const dto = asRecord(value, what);
  const slot = asRecord(dto.requestedSlot, `${what}.requestedSlot`);
  return {
    id: readString(dto, 'id', what),
    appointmentId: readString(dto, 'appointmentId', what),
    status: readEnum(dto, 'status', RESCHEDULE_REQUEST_STATUSES, what),
    requestedSlot: {
      id: readString(slot, 'id', `${what}.requestedSlot`),
      startsAt: readString(slot, 'startsAt', `${what}.requestedSlot`),
      durationMin: readNumber(slot, 'durationMin', `${what}.requestedSlot`),
    },
    note: readOptionalString(dto, 'note', what),
    decisionReason: readOptionalString(dto, 'decisionReason', what),
    createdAt: readString(dto, 'createdAt', what),
    decidedAt: readOptionalString(dto, 'decidedAt', what),
    ...readStaffContext(dto, what),
  };
}

/**
 * The `StaffRescheduleRequestView` extras (`patient`, `appointment`,
 * `doctor`, `hospital`). Additive on the server, so an answer without them
 * (the patient-shaped view) is read as "not carried"; a block that is
 * present but malformed is dropped (the row stays), never guessed. The
 * request's own required fields still throw.
 */
function readStaffContext(
  dto: Record<string, unknown>,
  what: string,
): Pick<RescheduleRequest, 'patient' | 'appointment' | 'doctor' | 'hospital'> {
  /** One optional block: absent or malformed is "not carried"; the row stays. */
  const optional = <T>(key: string, read: (block: Record<string, unknown>, at: string) => T) => {
    const raw = dto[key];
    if (typeof raw !== 'object' || raw === null) return undefined;
    try {
      return read(raw as Record<string, unknown>, `${what}.${key}`);
    } catch {
      return undefined;
    }
  };
  const patient = optional('patient', (b, at) => ({
    id: readString(b, 'id', at),
    name: readString(b, 'name', at),
    mrn: readString(b, 'mrn', at),
  }));
  const appointment = optional('appointment', (b, at) => ({
    startsAt: readString(b, 'startsAt', at),
    durationMin: readNumber(b, 'durationMin', at),
    status: readString(b, 'status', at),
  }));
  const doctor = optional('doctor', (b, at) => ({
    id: readString(b, 'id', at),
    name: readString(b, 'name', at),
  }));
  const hospital = optional('hospital', (b, at) => ({
    id: readString(b, 'id', at),
    name: readString(b, 'name', at),
    timezone: readString(b, 'timezone', at),
  }));
  return {
    ...(patient === undefined ? {} : { patient }),
    ...(appointment === undefined ? {} : { appointment }),
    ...(doctor === undefined ? {} : { doctor }),
    ...(hospital === undefined ? {} : { hospital }),
  };
}

export const httpRescheduleRequestService: RescheduleRequestService = {
  async list(status, page = 1) {
    // Sending `page`/`pageSize` opts in to the page envelope.
    const data = readData(
      await apiClient.get(BASE, { status, page, pageSize: RESCHEDULE_QUEUE_PAGE_SIZE }),
      'reschedule requests',
    );
    // An older server ignores the parameters and answers the bare array.
    if (Array.isArray(data)) {
      const items = data.map(toRescheduleRequest);
      return {
        items,
        page: 1,
        pageSize: Math.max(items.length, 1),
        totalItems: items.length,
        totalPages: 1,
      } satisfies RescheduleRequestPage;
    }
    const envelope = asRecord(data, 'reschedule requests');
    if (!Array.isArray(envelope.items)) throw malformedResponse('reschedule requests.items');
    return {
      items: envelope.items.map(toRescheduleRequest),
      page: readNumber(envelope, 'page', 'reschedule requests'),
      pageSize: readNumber(envelope, 'pageSize', 'reschedule requests'),
      totalItems: readNumber(envelope, 'totalItems', 'reschedule requests'),
      totalPages: readNumber(envelope, 'totalPages', 'reschedule requests'),
    };
  },

  async approve(requestId) {
    return toRescheduleRequest(
      readData(
        await apiClient.post(`${BASE}/${encodeURIComponent(requestId)}/approve`),
        'reschedule request',
      ),
    );
  },

  async reject(requestId, reason) {
    return toRescheduleRequest(
      readData(
        await apiClient.post(`${BASE}/${encodeURIComponent(requestId)}/reject`, {
          reason: reason.trim(),
        }),
        'reschedule request',
      ),
    );
  },
};
