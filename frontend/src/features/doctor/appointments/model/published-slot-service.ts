import type { Paginated } from '@/types/api';

/**
 * The doctor's published online slots (DR-10, OD-08) — the port.
 *
 * Typed from the backend's contract
 * (`backend/src/modules/appointments/services/published-slot.service.ts`,
 * `PublishedSlotView` / `PublishedSlotPage`), its schema
 * (`dto/published-slot.schema.ts`) and its controller
 * (`controllers/published-slot.controller.ts`), all under
 * `appointments.manageOwn`:
 *
 * - `GET    /me/published-slots?from&to&page&pageSize` — the caller's own
 *   slots at the active hospital, `startsAt` ascending, `from` inclusive and
 *   `to` exclusive, `pageSize` at most 100. An account with no active
 *   clinical employment gets an empty page;
 * - `POST   /me/published-slots` — one `{ startsAt, durationMin }` or an
 *   array of up to 100, all or nothing; strict, so nothing else is sent.
 *   `durationMin` is 5–480; a slot must start in the future (422), at most
 *   90 clinic days ahead (422 `beyond_publishing_horizon`), must not
 *   run past the clinic's midnight, and must not overlap time off, a live
 *   appointment (buffer included), another of the doctor's live slots or
 *   another slot in the same request (all `409 slot_conflict`);
 * - `DELETE /me/published-slots/:slotId` — withdraws an unbooked slot,
 *   idempotently; a booked one is `409 slot_booked`.
 *
 * The hospital is derived from the session, never sent. The view carries no
 * patient: a booked slot names its appointment by `APT-…` reference only.
 */

export const PUBLISHED_SLOT_STATUSES = ['published', 'booked', 'withdrawn', 'past'] as const;

export type PublishedSlotStatus = (typeof PUBLISHED_SLOT_STATUSES)[number];

export interface PublishedSlot {
  readonly id: string;
  /** ISO 8601 instant. */
  readonly startsAt: string;
  readonly durationMin: number;
  readonly status: PublishedSlotStatus;
  /** The doctor's own appointment reference when booked; never the patient. */
  readonly appointmentId: string | null;
  readonly createdAt: string;
  readonly withdrawnAt: string | null;
}

export interface PublishedSlotListQuery {
  /** ISO instant, inclusive. */
  readonly from?: string | undefined;
  /** ISO instant, exclusive. */
  readonly to?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

export interface PublishSlotInput {
  /** ISO 8601 instant. */
  readonly startsAt: string;
  readonly durationMin: number;
}

/** The server's bounds (`publishedSlotInput`, `MAX_SLOTS_PER_REQUEST`). */
export const SLOT_DURATION_MIN = 5;
export const SLOT_DURATION_MAX = 480;
export const MAX_SLOTS_PER_REQUEST = 100;
/** Clinic calendar days after today a slot may still be on (`PUBLISHING_HORIZON_DAYS`). */
export const PUBLISHING_HORIZON_DAYS = 90;

export interface PublishedSlotService {
  list(query: PublishedSlotListQuery): Promise<Paginated<PublishedSlot>>;
  /** All or nothing. One slot is sent as an object, several as an array. */
  publish(
    slots: readonly PublishSlotInput[],
    options?: { readonly idempotencyKey?: string },
  ): Promise<readonly PublishedSlot[]>;
  withdraw(slotId: string): Promise<PublishedSlot>;
}
