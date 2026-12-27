import { AppointmentOversightSection } from '@/features/admin/appointments/AppointmentOversightSection';
import { useHospitalProfile, useScopedHospital } from '@/features/hospital-admin/api/queries';
import { useInvalidateAdminScope } from '@/hooks/useAdminScope';
import { isUsableTimeZone } from '@/i18n';

/**
 * The Hospital Admin workspace's appointment book (#120 journey 5, #309): the
 * admin oversight screen, keyed by this hospital and read on its clock.
 * Composed here because neither feature may import the other
 * (FRONTEND_ARCHITECTURE.md §3.4).
 *
 * The oversight rows carry an instant and no zone, so the zone is the hospital
 * profile's (`GET /hospitals/:id`). A profile that cannot be read costs only
 * the zone: the book still loads, in the device's, and says so.
 */
export function HospitalAppointmentsSection() {
  const hospital = useScopedHospital();
  // The scope guard renders this only with a hospital; without one, nothing.
  if (hospital === null) return null;
  // Remounted per hospital, so an open dialog never outlives its hospital.
  return <HospitalBook key={hospital.id} hospitalId={hospital.id} />;
}

function HospitalBook({ hospitalId }: { hospitalId: string }) {
  const profile = useHospitalProfile();
  const onForbidden = useInvalidateAdminScope();
  const zone = profile.data?.timezone;
  // Only the first read holds the book back: re-reading a profile that failed is
  // "pending" again, and must not take the rows off the screen.
  const firstRead = profile.isPending && !profile.isFetched;
  const timeZone =
    zone !== undefined && isUsableTimeZone(zone) ? zone : firstRead ? undefined : null;
  return <AppointmentOversightSection hospital={{ hospitalId, timeZone, onForbidden }} />;
}
