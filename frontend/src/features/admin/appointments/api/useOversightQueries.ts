/**
 * Appointment oversight — TanStack Query hooks (ADM-05, FE-10.10).
 *
 * The book is one query and the KPI strip another — the live API computes it
 * server-side (API §5.11) rather than from the page in hand. The doctors an
 * appointment may be moved to are read per appointment, when its dialog opens.
 *
 * A write resolves to the patched demo document, seeded straight into the
 * cache, or to `null` from the live adapter, which re-reads the book. The
 * KPI strip is re-read after every write, and after a refused one too: a
 * partly-sent batch of nudges has still changed the book.
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { isApiError } from '@/types/api';

import type { CancelInput, NudgeInput, OversightDocument, ReassignInput } from './oversight.api';
import { oversightService } from './service';

const STALE_MS = 30_000;

export const oversightKeys = {
  all: ['admin', 'appointment-oversight'] as const,
  document: () => [...oversightKeys.all, 'document'] as const,
  summary: () => [...oversightKeys.all, 'summary'] as const,
  /** One hospital's book and strip: a scope that moves never reads another's. */
  hospitalBook: (hospitalId: string) =>
    [...oversightKeys.all, 'hospital', hospitalId, 'book'] as const,
  hospitalSummary: (hospitalId: string) =>
    [...oversightKeys.all, 'hospital', hospitalId, 'summary'] as const,
  /**
   * Outside `all`: a write that failed re-reads the book, and the list in the
   * open dialog must not change under the doctor already chosen in it.
   */
  candidates: (hospitalId: string | undefined, appointmentId: string) =>
    ['admin', 'reassignment-candidates', hospitalId ?? null, appointmentId] as const,
} as const;

/** What this build's oversight service can show. */
export const oversightCapabilities = oversightService.capabilities;

/** The book, keyed by the hospital where the workspace names one. */
export function useOversightDocument(hospitalId?: string) {
  return useQuery<OversightDocument>({
    queryKey:
      hospitalId === undefined ? oversightKeys.document() : oversightKeys.hospitalBook(hospitalId),
    queryFn: () => oversightService.list(),
    staleTime: STALE_MS,
  });
}

export function useOversightSummary(hospitalId?: string) {
  return useQuery({
    queryKey:
      hospitalId === undefined ? oversightKeys.summary() : oversightKeys.hospitalSummary(hospitalId),
    queryFn: () => oversightService.summary(),
    staleTime: STALE_MS,
  });
}

/**
 * Who one appointment may be moved to; `null` while no dialog is open. Read on
 * every opening and held still while it is open. A 404 or 409 means the row on
 * screen is out of date, so the book is read again.
 */
export function useReassignCandidates(appointmentId: string | null, hospitalId?: string) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: oversightKeys.candidates(hospitalId, appointmentId ?? ''),
    queryFn: async ({ signal }) => {
      try {
        return await oversightService.candidates(appointmentId ?? '', signal);
      } catch (error) {
        if (isApiError(error) && (error.kind === 'not_found' || error.kind === 'conflict')) {
          void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
        }
        throw error;
      }
    },
    enabled: appointmentId !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

function settle(queryClient: QueryClient, result: OversightDocument | null): void {
  if (result === null) {
    void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
    return;
  }
  queryClient.setQueryData(oversightKeys.document(), result);
  void queryClient.invalidateQueries({ queryKey: oversightKeys.summary() });
}

export function useOversightMutations() {
  const queryClient = useQueryClient();
  const onSuccess = (result: OversightDocument | null) => settle(queryClient, result);
  const onError = () => {
    void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
  };

  const nudge = useMutation({
    networkMode: 'always',
    mutationFn: (input: NudgeInput) => oversightService.nudge(input),
    onSuccess,
    onError,
  });

  const reassign = useMutation({
    networkMode: 'always',
    mutationFn: (input: ReassignInput) => oversightService.reassign(input),
    onSuccess,
    onError,
  });

  const cancel = useMutation({
    networkMode: 'always',
    mutationFn: (input: CancelInput) => oversightService.cancelAdministratively(input),
    onSuccess,
    onError,
  });

  return { nudge, reassign, cancel };
}
