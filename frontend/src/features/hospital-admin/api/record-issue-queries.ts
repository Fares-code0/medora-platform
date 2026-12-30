import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { RecordIssueMove, RecordIssueQuery } from '../model/record-issues';
import { hospitalRecordIssuesService } from '../service';

import { hospitalAdminKeys, useRecheckScopeOnForbidden, useScopedHospital } from './queries';

/** As in `queries.ts`: the hospital is part of every key, and nothing is optimistic. */
const recordIssueKeys = {
  all: (hospitalId: string) =>
    [...hospitalAdminKeys.hospital(hospitalId), 'record-issues'] as const,
  list: (hospitalId: string, query: RecordIssueQuery) =>
    [...recordIssueKeys.all(hospitalId), query] as const,
};

export function useRecordIssues(query: RecordIssueQuery) {
  const hospitalId = useScopedHospital()?.id ?? '';
  const result = useQuery({
    queryKey: recordIssueKeys.list(hospitalId, query),
    queryFn: ({ signal }) => hospitalRecordIssuesService.list(query, signal),
    enabled: hospitalId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

export function useMoveRecordIssue() {
  const hospitalId = useScopedHospital()?.id ?? '';
  const queryClient = useQueryClient();
  const result = useMutation({
    mutationFn: ({ id, status }: { id: string; status: RecordIssueMove }) =>
      hospitalRecordIssuesService.move(id, status),
    // After a failure too: another administrator may have moved the issue, or
    // the answer was lost after it was applied. Not awaited, so the outcome
    // shows at once.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: recordIssueKeys.all(hospitalId) });
    },
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}
