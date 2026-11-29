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
  RESCHEDULE_REQUEST_STATUSES,
  type RescheduleRequest,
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
  };
}

export const httpRescheduleRequestService: RescheduleRequestService = {
  async list(status) {
    const items = readData(await apiClient.get(BASE, { status }), 'reschedule requests');
    if (!Array.isArray(items)) throw malformedResponse('reschedule requests');
    return items.map(toRescheduleRequest);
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
