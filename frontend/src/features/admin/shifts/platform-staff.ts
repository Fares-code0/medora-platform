import { useQuery } from '@tanstack/react-query';

import { isApiError } from '@/types/api';

import { httpStaffService, staffKeys } from '../staff/staff';

import type { ShiftStaffDirectory } from './shifts';

/**
 * The names the platform-tier planner shows: `GET /administration/staff`,
 * every page. The platform board is read-only (#261), so no one is offered
 * for a new shift; `assignable` is never consulted there.
 */
export function usePlatformShiftStaff(): ShiftStaffDirectory {
  const staff = useQuery({ queryKey: staffKeys.all, queryFn: () => httpStaffService.listAll() });
  return {
    members: staff.data?.map((member) => ({ id: member.id, name: member.name, assignable: true })),
    // A failed refetch keeps the names already read, so nothing is missing.
    problem:
      !staff.isError || staff.data !== undefined
        ? null
        : isApiError(staff.error) && staff.error.kind === 'forbidden'
          ? 'forbidden'
          : 'failed',
    retry: () => void staff.refetch(),
  };
}
