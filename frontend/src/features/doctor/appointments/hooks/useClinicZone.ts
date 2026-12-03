import { useAvailabilityQuery } from '../api/useAppointmentsQuery';
import { zoneOrDevice } from '../model/availability';

/**
 * The clinic's zone (`clinicTimezone` from `GET /me/availability`,
 * BR-DEC-005), read once and shared through the query cache with the booking
 * flow and the published-slots page.
 *
 * `zone` is `null` for the device's — when the server names none, or names
 * one this runtime cannot use. `ready` is false only while the first read is
 * in flight: a time picked then would be turned into an instant in a zone
 * that may be about to change. A failed read is ready, in the device's zone,
 * as the booking flow treats it.
 *
 * `enabled: false` is for an account with no practitioner availability (the
 * reception desk: `/me/availability` answers 404 without a `doctors` row).
 * Nothing is read; the zone is the device's and `ready` is true.
 */
export function useClinicZone(options?: { readonly enabled?: boolean }): {
  readonly zone: string | null;
  readonly ready: boolean;
} {
  const enabled = options?.enabled ?? true;
  const availability = useAvailabilityQuery({ enabled });
  return {
    zone: zoneOrDevice(availability.data?.clinicTimezone ?? null),
    ready: !enabled || !availability.isPending,
  };
}
