import { useMemo } from 'react';

import { useQuery } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { fetchAllPages } from '@/api/http';
import { useCan } from '@/app/providers';
import { AppointmentOversightSection } from '@/features/admin/appointments/AppointmentOversightSection';
import type { HospitalOversight } from '@/features/admin/appointments/oversight.types';
import {
  hospitalAdminKeys,
  useRecheckScopeOnForbidden,
  useScopedHospital,
} from '@/features/hospital-admin/api/queries';
import { parseRosterEntry } from '@/features/hospital-admin/http/staffing-service';
import { isApiError } from '@/types/api';

/**
 * The Hospital Admin workspace's appointment book (#120 journey 5, #309): the
 * admin oversight screen, with this hospital's own doctors to reassign to.
 * Composed here because neither feature may import the other
 * (FRONTEND_ARCHITECTURE.md §3.4).
 *
 * `GET /doctors` is platform-tier and refuses a Hospital Admin. The candidates
 * are the hospital's active employments (`GET /hospitals/:id/doctor-employments`,
 * `doctors.manage` + `@HospitalScope()`), whose `doctorId` is the id
 * `POST /admin/appointments/:id/reassign` takes. A `failed` read can be
 * retried; without the capability nothing is requested.
 */
export function HospitalAppointmentsSection() {
  const hospital = useScopedHospital();
  // The scope guard renders this only with a hospital; without one, nothing.
  if (hospital === null) return null;
  // Remounted per hospital, so an open dialog never outlives its hospital.
  return <HospitalBook key={hospital.id} hospitalId={hospital.id} />;
}

function HospitalBook({ hospitalId }: { hospitalId: string }) {
  return <AppointmentOversightSection hospital={useHospitalDoctors(hospitalId)} />;
}

function useHospitalDoctors(hospitalId: string): HospitalOversight {
  const allowed = useCan()('doctors.manage');
  const { data, error, isError, refetch } = useQuery({
    // Under the workspace's `staffing` key, so a staffing write re-reads it.
    queryKey: [...hospitalAdminKeys.hospital(hospitalId), 'staffing', 'reassign-doctors'],
    queryFn: async ({ signal }) => {
      const rows = await fetchAllPages(
        (page, pageSize) =>
          apiClient.get(
            `/hospitals/${encodeURIComponent(hospitalId)}/doctor-employments`,
            { page, pageSize, status: 'active' },
            { signal },
          ),
        'doctor employments',
      );
      return rows
        .map((row) => parseRosterEntry(row, 'employments'))
        .filter((entry) => entry.active);
    },
    enabled: allowed,
    retry: false,
  });
  useRecheckScopeOnForbidden(error);

  return useMemo(() => {
    const retry = () => void refetch();
    if (!allowed) return { hospitalId, doctors: undefined, problem: 'forbidden', retry };
    if (data === undefined) {
      const refused = isApiError(error) && error.kind === 'forbidden';
      const problem = !isError ? null : refused ? 'forbidden' : 'failed';
      return { hospitalId, doctors: undefined, problem, retry };
    }
    const doctors = data.map((entry) => ({
      id: entry.subjectId,
      name: entry.displayName,
      department: entry.department?.name ?? null,
    }));
    return { hospitalId, doctors, problem: null, retry };
  }, [allowed, data, error, isError, refetch, hospitalId]);
}
