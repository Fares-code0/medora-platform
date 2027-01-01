import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useCan } from '@/app/providers';
import { useInvalidateAdminScope } from '@/hooks/useAdminScope';
import { isApiError, type ApiError } from '@/types/api';

import type {
  EndAccessInput,
  RosterKind,
  RosterQuery,
  StartAffiliationInput,
  StartEmploymentInput,
} from '../model/staffing';
import { hospitalAdminService, hospitalStaffingService } from '../service';

import { hospitalAdminKeys, useRecheckScopeOnForbidden, useScopedHospital } from './queries';

/**
 * Staffing queries for the Hospital Admin workspace (#120 Part B).
 *
 * As in `queries.ts`, the hospital is the session's and is part of every key,
 * so one hospital's answer is never served for another. A write is sent for
 * the hospital the session holds at the moment it is sent; with none (the
 * scope was withdrawn while the page was open) it is refused here, before
 * any request, exactly as the server would refuse it.
 *
 * Nothing is optimistic. Every write re-reads what it changed.
 */

export const staffingKeys = {
  employments: (hospitalId: string, doctorId: string) =>
    [...hospitalAdminKeys.hospital(hospitalId), 'staffing', 'employments', doctorId] as const,
  roster: (hospitalId: string, kind: RosterKind, query: RosterQuery) =>
    [
      ...hospitalAdminKeys.hospital(hospitalId),
      'staffing',
      'roster',
      kind,
      query.status,
      query.q ?? '',
      query.page,
    ] as const,
  directory: (hospitalId: string) =>
    [...hospitalAdminKeys.hospital(hospitalId), 'staffing', 'directory'] as const,
  departmentOptions: (hospitalId: string) =>
    [...hospitalAdminKeys.hospital(hospitalId), 'staffing', 'department-options'] as const,
};

/** The refusal a write gets when the session holds no hospital any more. */
export function noHospitalScope(): ApiError & Error {
  const error: ApiError = { kind: 'forbidden', code: 'hospital_scope_required' };
  return Object.assign(new Error('API error: forbidden'), error);
}

function isForbidden(error: unknown): boolean {
  return isApiError(error) && error.kind === 'forbidden';
}

/** A doctor's employments at this hospital, as the server confines them. */
export function useDoctorEmployments(doctorId: string, enabled = true) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const query = useQuery({
    queryKey: staffingKeys.employments(hospitalId, doctorId),
    queryFn: ({ signal }) => hospitalStaffingService.listEmployments(doctorId, signal),
    enabled: enabled && hospitalId !== '' && doctorId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(query.error);
  return query;
}

/**
 * One page of this hospital's doctor employments or staff affiliations
 * (#200). Under the `staffing` key, so every staffing write re-reads it.
 */
export function useStaffingRoster(kind: RosterKind, query: RosterQuery, enabled = true) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const queryKey = staffingKeys.roster(hospitalId, kind, query);
  // Only `q` and `page` are the last two parts of the key.
  const sameList = JSON.stringify(queryKey.slice(0, -2));
  const roster = useQuery({
    queryKey,
    queryFn: ({ signal }) => hospitalStaffingService.listRoster(hospitalId, kind, query, signal),
    enabled: enabled && hospitalId !== '',
    // The previous rows stay in view only while the next page of the same
    // hospital's same list loads: never across hospitals (a switched or lost
    // scope), kinds or statuses.
    placeholderData: (previous, previousQuery) =>
      previousQuery !== undefined &&
      JSON.stringify(previousQuery.queryKey.slice(0, -2)) === sameList
        ? previous
        : undefined,
    retry: false,
  });
  useRecheckScopeOnForbidden(roster.error);
  return roster;
}

/** A person the shift planner can name; see {@link useHospitalShiftStaff}. */
export interface HospitalShiftStaffMember {
  readonly id: string;
  readonly name: string;
  readonly assignable: boolean;
}

/**
 * This hospital's staff, for the shift planner (#261): every affiliation,
 * one entry per staff member. `assignable` is true for a person with an
 * active affiliation, the only kind the server accepts on a new shift.
 *
 * The route needs `roles.manage`. Without it nothing is requested and the
 * problem is `forbidden`, as it is when the read is refused; any other failure
 * is `failed` and can be retried. Under the `staffing` key, so a staffing
 * write re-reads it.
 */
export function useHospitalShiftStaff(): {
  readonly members: readonly HospitalShiftStaffMember[] | undefined;
  readonly problem: 'forbidden' | 'failed' | null;
  readonly retry: () => void;
} {
  const can = useCan();
  const allowed = can('roles.manage');
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const query = useQuery({
    queryKey: staffingKeys.directory(hospitalId),
    queryFn: ({ signal }) => hospitalStaffingService.listAllAffiliations(hospitalId, signal),
    enabled: allowed && hospitalId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(query.error);

  const retry = () => void query.refetch();
  if (!allowed) return { members: undefined, problem: 'forbidden', retry: () => undefined };
  if (query.data === undefined) {
    const problem = !query.isError ? null : isForbidden(query.error) ? 'forbidden' : 'failed';
    return { members: undefined, problem, retry };
  }

  const byStaff = new Map<string, HospitalShiftStaffMember>();
  for (const entry of query.data) {
    const known = byStaff.get(entry.subjectId);
    byStaff.set(entry.subjectId, {
      id: entry.subjectId,
      name: known?.name ?? entry.displayName,
      assignable: (known?.assignable ?? false) || entry.active,
    });
  }
  return { members: [...byStaff.values()], problem: null, retry };
}

/**
 * This hospital's active departments, to name one on a new employment or
 * affiliation. The route needs `settings.manageSystem`; without it the
 * department is simply not offered (it is optional on the API).
 */
export function useDepartmentOptions(enabled: boolean) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  return useQuery({
    queryKey: staffingKeys.departmentOptions(hospitalId),
    queryFn: ({ signal }) =>
      hospitalAdminService.departments.list(
        hospitalId,
        { page: 1, pageSize: 100, status: 'ACTIVE' },
        signal,
      ),
    enabled: enabled && hospitalId !== '',
    retry: false,
  });
}

export function useStaffingMutations() {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const queryClient = useQueryClient();
  const invalidateScope = useInvalidateAdminScope();

  const scoped = <T>(send: (hospitalId: string) => Promise<T>): Promise<T> =>
    hospitalId === '' ? Promise.reject(noHospitalScope()) : send(hospitalId);

  const onError = (error: unknown) => {
    if (isForbidden(error)) invalidateScope();
  };
  const refreshStaffing = () => {
    // A doctor who leaves stops treating the hospital's patients.
    void queryClient.invalidateQueries({ queryKey: hospitalAdminKeys.treatingDoctors(hospitalId) });
    return queryClient.invalidateQueries({
      queryKey: [...hospitalAdminKeys.hospital(hospitalId), 'staffing'],
    });
  };

  const startEmployment = useMutation({
    mutationFn: (input: StartEmploymentInput) =>
      scoped((id) => hospitalStaffingService.startEmployment(id, input)),
    onSuccess: refreshStaffing,
    onError,
  });
  const endEmployment = useMutation({
    mutationFn: ({ employmentId, input }: { employmentId: string; input: EndAccessInput }) =>
      scoped((id) => hospitalStaffingService.endEmployment(id, employmentId, input)),
    onSuccess: refreshStaffing,
    onError,
  });
  const startAffiliation = useMutation({
    mutationFn: (input: StartAffiliationInput) =>
      scoped((id) => hospitalStaffingService.startAffiliation(id, input)),
    onSuccess: refreshStaffing,
    onError,
  });
  const endAffiliation = useMutation({
    mutationFn: ({ affiliationId, input }: { affiliationId: string; input: EndAccessInput }) =>
      scoped((id) => hospitalStaffingService.endAffiliation(id, affiliationId, input)),
    onSuccess: refreshStaffing,
    onError,
  });

  return { startEmployment, endEmployment, startAffiliation, endAffiliation };
}
