import { apiClient } from '@/api/client';
import {
  asRecord,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import { isUsableTimeZone } from '@/i18n';

import {
  RESCHEDULE_QUEUE_PAGE_SIZE,
  RESCHEDULE_REQUEST_STATUSES,
  type RescheduleRequest,
  type RescheduleRequestContext,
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
    ...(dto.hasNote === true ? { hasNote: true } : {}),
    decisionReason: readOptionalString(dto, 'decisionReason', what),
    createdAt: readString(dto, 'createdAt', what),
    decidedAt: readOptionalString(dto, 'decidedAt', what),
  };
}

/**
 * A queue row's embeds (#94). A row that carries none (an older server)
 * keeps the narrow view; one that carries them malformed is a malformed
 * response, never a half-read patient.
 */
function contextOf(dto: Record<string, unknown>, what: string): RescheduleRequestContext | null {
  if (dto.patient === undefined && dto.appointment === undefined && dto.hospital === undefined) {
    return null;
  }
  const patient = asRecord(dto.patient, `${what}.patient`);
  const appointment = asRecord(dto.appointment, `${what}.appointment`);
  const hospital = asRecord(dto.hospital, `${what}.hospital`);
  const zone = readString(hospital, 'timezone', `${what}.hospital`);
  // An unusable zone degrades this row to the clinic's clock (as
  // `http-appointment-service` does) instead of refusing the whole page.
  const timezone = isUsableTimeZone(zone) ? zone : null;
  // The doctor is optional: a row without one simply does not name them.
  const doctor =
    dto.doctor === undefined || dto.doctor === null
      ? undefined
      : { name: readString(asRecord(dto.doctor, `${what}.doctor`), 'name', `${what}.doctor`) };
  return {
    patientName: readString(patient, 'name', `${what}.patient`),
    appointment: {
      startsAt: readString(appointment, 'startsAt', `${what}.appointment`),
      durationMin: readNumber(appointment, 'durationMin', `${what}.appointment`),
    },
    hospital: { name: readString(hospital, 'name', `${what}.hospital`), timezone },
    ...(doctor === undefined ? {} : { doctor }),
  };
}

function toQueueItem(value: unknown): RescheduleRequest {
  const request = toRescheduleRequest(value);
  const context = contextOf(asRecord(value, 'rescheduleRequest'), 'rescheduleRequest');
  return context === null ? request : { ...request, context };
}

export const httpRescheduleRequestService: RescheduleRequestService = {
  async list(status, page) {
    const data = readPage(
      await apiClient.get(BASE, { status, page, pageSize: RESCHEDULE_QUEUE_PAGE_SIZE }),
      'reschedule requests',
    );
    return { ...data, items: data.items.map(toQueueItem) };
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
