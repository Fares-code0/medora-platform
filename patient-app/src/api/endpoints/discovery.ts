import { z } from 'zod';

import { envelopeSchema, paginatedSchema, parseResponse } from '@/schemas/envelope';

import { apiClient } from '../client';

/**
 * Cross-hospital comparison search — `GET /patient/discovery/search`
 * (`backend/src/modules/doctors/discovery/`, API_CONTRACT_CHANGES §5).
 *
 * ── What the server answers, verified against the module ─────────────
 * One row per DOCTOR (their first active employment), each carrying its
 * hospital, the hospital's location, the doctor's earliest free published
 * slot, the caller's own insurance coverage at that hospital, and — only
 * when `near` is sent — a server-computed distance. Patients only: any
 * other role gets 403.
 *
 * ── An allow-list, on purpose ─────────────────────────────────────────
 * `clinic` and `rating` are always `null` on the server today (clinics are
 * not linked to employments; ratings wait on DSC-03), so they are not
 * parsed: a field that is never read cannot be shown by accident when it
 * starts arriving. The location's coordinates are not in the payload
 * either — distance is computed on the server — so this client never
 * holds a hospital's coordinates and never computes a distance itself.
 *
 * ── `near` ────────────────────────────────────────────────────────────
 * The only route that receives the patient's position, and only when the
 * patient chose Nearby. The server uses it for the request's distances
 * and does not store or log it (`discovery.controller.ts`). The caller
 * coarsens it before it gets here (`compare/location.ts`).
 */

const locationSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  city: z.string(),
  region: z.string().nullable(),
  countryCode: z.string(),
});

const rowSchema = z.object({
  hospital: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  location: locationSchema.nullable(),
  doctor: z.object({
    id: z.string().min(1),
    fullName: z.string().min(1),
    title: z.string().nullable(),
  }),
  specialty: z.object({ name: z.string() }),
  distanceKm: z.number().nonnegative().nullable(),
  nextAvailableSlot: z
    .object({
      slotId: z.string().min(1),
      startsAt: z.string().min(1),
      durationMinutes: z.number(),
      timezone: z.string().min(1),
    })
    .nullable(),
  insurance: z.object({ covered: z.boolean() }).nullable(),
});

const searchResponseSchema = envelopeSchema(paginatedSchema(rowSchema));

export type WireDiscoveryRow = z.infer<typeof rowSchema>;

/** The server's sort keys. `distance` is refused without `near`. */
export type DiscoverySort = 'nextAvailable' | 'name' | 'distance';

export interface DiscoverySearchQuery {
  readonly q?: string | undefined;
  readonly hospitalId?: string | undefined;
  /** `"lat,lng"`, already coarsened. */
  readonly near?: string | undefined;
  readonly sort?: DiscoverySort | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
}

export const discoveryEndpoints = {
  async search(query: DiscoverySearchQuery, signal?: AbortSignal) {
    const raw = await apiClient.get<unknown>('patient/discovery/search', {
      params: {
        q: query.q,
        hospitalId: query.hospitalId,
        near: query.near,
        sort: query.sort,
        page: query.page,
        pageSize: query.pageSize,
      },
      ...(signal ? { signal } : {}),
    });
    return parseResponse('GET /patient/discovery/search', searchResponseSchema, raw);
  },
};
