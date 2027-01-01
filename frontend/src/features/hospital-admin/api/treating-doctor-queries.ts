import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AssignDoctorInput, EndAssignmentInput } from '../model/treating-doctors';
import { hospitalTreatingDoctorsService } from '../service';

import { hospitalAdminKeys, useRecheckScopeOnForbidden, useScopedHospital } from './queries';

/** As in `queries.ts`: the hospital is part of every key, and nothing is optimistic. */
const keyOf = (hospitalId: string, patientId: string) =>
  [...hospitalAdminKeys.treatingDoctors(hospitalId), patientId] as const;

export function useTreatingDoctors(patientId: string) {
  const hospitalId = useScopedHospital()?.id ?? '';
  const result = useQuery({
    queryKey: keyOf(hospitalId, patientId),
    queryFn: ({ signal }) => hospitalTreatingDoctorsService.list(patientId, signal),
    enabled: hospitalId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

/**
 * `networkMode: 'always'`: the default holds a decision made while offline and
 * sends it on reconnection, by when the dialog may be gone.
 */
export function useTreatingDoctorMutations(patientId: string) {
  const hospitalId = useScopedHospital()?.id ?? '';
  const queryClient = useQueryClient();
  // After a failure too: another administrator may have been first, or the
  // answer was lost after the change was made.
  const onSettled = () => {
    void queryClient.invalidateQueries({ queryKey: keyOf(hospitalId, patientId) });
  };
  const assign = useMutation({
    networkMode: 'always',
    mutationFn: (input: AssignDoctorInput) => hospitalTreatingDoctorsService.assign(patientId, input),
    onSettled,
  });
  const end = useMutation({
    networkMode: 'always',
    mutationFn: (input: EndAssignmentInput) => hospitalTreatingDoctorsService.end(patientId, input),
    onSettled,
  });
  useRecheckScopeOnForbidden(assign.error ?? end.error);
  return { assign, end };
}
