import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';

import {
  PUBLISHED_SLOT_STATUSES,
  type PublishedSlot,
  type PublishedSlotService,
} from '../model/published-slot-service';

/**
 * Published slots over HTTP — `PublishedSlotController`
 * (`backend/src/modules/appointments/controllers/published-slot.controller.ts`).
 * A refusal (422 field errors, `409 slot_conflict` / `slot_booked`, 404 with
 * no clinical employment) comes back as the normalized API error.
 */

const BASE = '/me/published-slots';

export function toPublishedSlot(value: unknown): PublishedSlot {
  const what = 'publishedSlot';
  const dto = asRecord(value, what);
  return {
    id: readString(dto, 'id', what),
    startsAt: readString(dto, 'startsAt', what),
    durationMin: readNumber(dto, 'durationMin', what),
    status: readEnum(dto, 'status', PUBLISHED_SLOT_STATUSES, what),
    appointmentId: readOptionalString(dto, 'appointmentId', what),
    createdAt: readString(dto, 'createdAt', what),
    withdrawnAt: readOptionalString(dto, 'withdrawnAt', what),
  };
}

export const httpPublishedSlotService: PublishedSlotService = {
  async list(query) {
    const page = readPage(
      await apiClient.get(BASE, {
        from: query.from,
        to: query.to,
        page: query.page,
        pageSize: query.pageSize,
      }),
      'published slots',
    );
    return { ...page, items: page.items.map(toPublishedSlot) };
  },

  async publish(slots, options) {
    // The schema is strict: only `startsAt` and `durationMin` are sent.
    const strict = slots.map((slot) => ({
      startsAt: slot.startsAt,
      durationMin: slot.durationMin,
    }));
    const body = await apiClient.post(
      BASE,
      strict.length === 1 ? strict[0] : strict,
      options?.idempotencyKey === undefined
        ? undefined
        : { idempotencyKey: options.idempotencyKey },
    );
    const created = readData(body, 'published slots');
    if (!Array.isArray(created)) throw malformedResponse('published slots');
    return created.map(toPublishedSlot);
  },

  async withdraw(slotId) {
    return toPublishedSlot(
      readData(await apiClient.delete(`${BASE}/${encodeURIComponent(slotId)}`), 'published slot'),
    );
  },
};
