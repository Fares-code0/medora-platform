import { MOCK_APPOINTMENTS } from '../model/mock-data';
import {
  RESCHEDULE_QUEUE_PAGE_SIZE,
  type RescheduleRequest,
  type RescheduleRequestService,
} from '../model/reschedule-request-service';

import {
  mockUpdateAppointment,
  registerMockPendingRescheduleLookup,
} from './mock-appointment-service';

/**
 * Reschedule requests over a session-lifetime in-memory store — the mock
 * adapter. It does what the server does and nothing more: approving moves
 * the same appointment in the mock book onto the requested time with status
 * `rescheduled`; rejecting leaves the appointment untouched; only a pending
 * request can be decided.
 */

const MOCK_LATENCY_MS = 300;
const DAY_MS = 86_400_000;

const delay = () => new Promise((resolve) => setTimeout(resolve, MOCK_LATENCY_MS));

function conflict(detail: string): Error {
  return Object.assign(new Error(detail), { kind: 'conflict', detail });
}

function notFound(): Error {
  return Object.assign(new Error('Reschedule request not found'), { kind: 'not_found' });
}

/** One pending request, against the first upcoming appointment the patient could move. */
function seed(): Map<string, RescheduleRequest> {
  const now = Date.now();
  const movable = MOCK_APPOINTMENTS.find(
    (appointment) =>
      (appointment.status === 'scheduled' || appointment.status === 'confirmed') &&
      new Date(appointment.dateTime).getTime() > now,
  );
  if (movable === undefined) return new Map();
  const request: RescheduleRequest = {
    id: 'rr-mock-1',
    appointmentId: movable.id,
    status: 'pending',
    requestedSlot: {
      id: 'slot-mock-1',
      startsAt: new Date(new Date(movable.dateTime).getTime() + DAY_MS).toISOString(),
      durationMin: movable.durationMin,
    },
    note: null,
    decisionReason: null,
    createdAt: new Date(now - 3_600_000).toISOString(),
    decidedAt: null,
  };
  return new Map([[request.id, request]]);
}

const store = seed();

registerMockPendingRescheduleLookup(
  (appointmentId) =>
    Array.from(store.values()).find(
      (request) => request.appointmentId === appointmentId && request.status === 'pending',
    ) ?? null,
);

function pending(requestId: string): RescheduleRequest {
  const request = store.get(requestId);
  if (request === undefined) throw notFound();
  if (request.status !== 'pending') {
    throw conflict(`The reschedule request is ${request.status}, not pending`);
  }
  return request;
}

export const mockRescheduleRequestService: RescheduleRequestService = {
  async list(status, page) {
    await delay();
    const all = Array.from(store.values()).filter((request) => request.status === status);
    const pageSize = RESCHEDULE_QUEUE_PAGE_SIZE;
    return {
      items: all.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      totalItems: all.length,
      totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
    };
  },

  async approve(requestId) {
    await delay();
    const request = pending(requestId);
    mockUpdateAppointment(request.appointmentId, {
      status: 'rescheduled',
      dateTime: request.requestedSlot.startsAt,
    });
    const next: RescheduleRequest = {
      ...request,
      status: 'approved',
      decidedAt: new Date().toISOString(),
    };
    store.set(requestId, next);
    return next;
  },

  async reject(requestId, reason) {
    await delay();
    const request = pending(requestId);
    const next: RescheduleRequest = {
      ...request,
      status: 'rejected',
      decisionReason: reason.trim(),
      decidedAt: new Date().toISOString(),
    };
    store.set(requestId, next);
    return next;
  },
};
