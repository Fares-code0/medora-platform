import { LiveShiftsSection } from '@/features/admin/shifts/LiveShiftsSection';
import { useHospitalShiftStaff } from '@/features/hospital-admin/api/staffing-queries';

import { OwnHospital } from './OwnHospital';

/**
 * The Hospital Admin workspace's shift planner (#120, #261): the live board
 * of `/admin/shifts` in the scope that manages it, named from this
 * hospital's own staff affiliations rather than the platform roster (a
 * platform route a Hospital Admin is refused). Composed here because neither
 * feature may import the other (FRONTEND_ARCHITECTURE.md §3.4).
 */
export function HospitalShiftsSection() {
  const staff = useHospitalShiftStaff();
  return (
    <OwnHospital>
      {(id) => <LiveShiftsSection scope="hospital" ownHospitalId={id} staff={staff} />}
    </OwnHospital>
  );
}
