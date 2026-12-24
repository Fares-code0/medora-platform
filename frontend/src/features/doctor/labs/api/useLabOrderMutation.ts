import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';

import { labStudyKeys } from '@/features/shared-domain/lab-studies';

import { createLabOrderKeys, type OrderableLabRequest } from '../model/ordering';
import type { LabTest } from '../model/types';
import { labService } from '../service';

import { labKeys } from './useLabTestsQuery';

/**
 * Placing an order (DX-23).
 *
 * Pessimistic, like every other write in this module. An order that appears
 * in the worklist before the write lands tells a doctor the lab has been
 * asked for something it has not.
 *
 * Invalidates the shared `labStudyKeys` as well, so the new order shows on
 * the patient's profile tab without a reload — the D-05 store means both
 * screens read it, but only an invalidation makes them look again. A failure
 * invalidates too: a batch that stopped part-way, or lost its answer, may have
 * placed orders.
 *
 * The idempotency keys live with this hook, so with the form that calls it: a
 * retry from the same form reuses them, and a newly opened form orders anew.
 *
 * `networkMode: 'always'`: the default holds an order pressed while offline and
 * sends it on reconnection, by when the form may be gone and the order made
 * again from a new one.
 */
export function useOrderLabsMutation() {
  const queryClient = useQueryClient();
  const [keyFor] = useState(createLabOrderKeys);

  return useMutation<readonly LabTest[], Error, OrderableLabRequest>({
    networkMode: 'always',
    mutationFn: (request) => labService.orderLabs(request, keyFor),
    onSuccess: (created) => {
      for (const test of created) queryClient.setQueryData(labKeys.detail(test.id), test);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: labKeys.lists() });
      void queryClient.invalidateQueries({ queryKey: labStudyKeys.all });
    },
  });
}
