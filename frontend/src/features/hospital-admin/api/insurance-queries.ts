import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useInvalidateAdminScope } from '@/hooks/useAdminScope';
import { isApiError } from '@/types/api';

import type { CoverageChanges, CoverageInput, CoverageQuery } from '../model/insurance';
import { hospitalInsuranceService } from '../service';

import { hospitalAdminKeys, useRecheckScopeOnForbidden, useScopedHospital } from './queries';
import { noHospitalScope } from './staffing-queries';

/**
 * Insurance coverage queries (#120, OD-14). As in `queries.ts`, the hospital
 * is the session's and part of every key, and nothing is optimistic.
 */

export const insuranceKeys = {
  all: (hospitalId: string) => [...hospitalAdminKeys.hospital(hospitalId), 'insurance'] as const,
  coverage: (hospitalId: string) => [...insuranceKeys.all(hospitalId), 'coverage'] as const,
  list: (hospitalId: string, query: CoverageQuery) =>
    [...insuranceKeys.coverage(hospitalId), query] as const,
  insurers: (hospitalId: string) => [...insuranceKeys.all(hospitalId), 'insurers'] as const,
};

export function useCoverageList(query: CoverageQuery) {
  const hospitalId = useScopedHospital()?.id ?? '';
  const result = useQuery({
    queryKey: insuranceKeys.list(hospitalId, query),
    queryFn: ({ signal }) => hospitalInsuranceService.list(hospitalId, query, signal),
    enabled: hospitalId !== '',
    // Never another hospital's rows, not even while this one's load.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === hospitalId ? previous : undefined,
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

/** Every insurer on the platform list, active or not: names for rows, choices for the form. */
export function useInsurers() {
  const hospitalId = useScopedHospital()?.id ?? '';
  const result = useQuery({
    queryKey: insuranceKeys.insurers(hospitalId),
    queryFn: ({ signal }) => hospitalInsuranceService.insurers(signal),
    enabled: hospitalId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

export function useCoverageMutations() {
  const hospitalId = useScopedHospital()?.id ?? '';
  const queryClient = useQueryClient();
  const invalidateScope = useInvalidateAdminScope();

  const scoped = <T>(send: (id: string) => Promise<T>): Promise<T> =>
    hospitalId === '' ? Promise.reject(noHospitalScope()) : send(hospitalId);

  const settle = {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: insuranceKeys.coverage(hospitalId) }),
    // A failed write may still have been applied, or was refused because the
    // rows or the insurer list moved: both are re-read. Not awaited, so the
    // refusal shows at once.
    onError: (error: unknown) => {
      if (isApiError(error) && error.kind === 'forbidden') invalidateScope();
      void queryClient.invalidateQueries({ queryKey: insuranceKeys.all(hospitalId) });
    },
  };

  const add = useMutation({
    mutationFn: (input: CoverageInput) =>
      scoped((id) => hospitalInsuranceService.add(id, input)),
    ...settle,
  });
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: CoverageChanges }) =>
      scoped((hospital) => hospitalInsuranceService.update(hospital, id, changes)),
    ...settle,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      scoped((hospital) => hospitalInsuranceService.remove(hospital, id)),
    ...settle,
  });

  return { add, update, remove };
}
