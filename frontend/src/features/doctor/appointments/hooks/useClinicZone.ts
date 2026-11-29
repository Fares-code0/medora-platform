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
 */
export function useClinicZone(): { readonly zone: string | null; readonly ready: boolean } {
  const availability = useAvailabilityQuery();
  return {
    zone: zoneOrDevice(availability.data?.clinicTimezone ?? null),
    ready: !availability.isPending,
  };
}
