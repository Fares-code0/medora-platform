import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { createKeyFactory } from '@/api/query-keys';
import { useAuth } from '@/app/providers';
import { dashboardKeys } from '@/features/doctor/dashboard/api/useDashboardOverviewQuery';
import { patientKeys } from '@/features/shared-domain/patient-identity';
import { isApiError } from '@/types/api';

import type { AppointmentCommand, CreateAppointmentInput } from '../model/appointment-service';
import type { WeeklyAvailability } from '../model/availability';
import type { PublishedSlotListQuery, PublishSlotInput } from '../model/published-slot-service';
import type { RescheduleRequestStatus } from '../model/reschedule-request-service';
import { settleRefused, settleSaved, startSaving } from '../model/time-off-follow-up';
import type { ResolutionAction, TimeOffBlock, TimeOffKind } from '../model/time-off-service';
import {
  appointmentService,
  availabilityService,
  publishedSlotService,
  rescheduleRequestService,
  timeOffService,
} from '../service';

/**
 * Appointments data layer, through the appointments port (FE-10.3): the
 * session mock store or the API, by the seam's flag. Writes are
 * pessimistic — the page shows the result the service returns, and a
 * refused transition leaves the book as it was.
 */

export type { AppointmentCommand, CreateAppointmentInput };

export const appointmentKeys = createKeyFactory('doctor-appointments');

/**
 * Everything an appointment change can make stale, not only this feature's
 * book. The Overview counts and lists appointments (its KPIs, today's
 * schedule and the decision list), and a patient's chart has an Appointments
 * tab. Invalidating the book alone left a request the doctor had just
 * approved still waiting on the Overview until its 30-second stale time ran
 * out, which is exactly the trip Overview → request → approve → back makes.
 */
export function invalidateAfterAppointmentChange(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  void queryClient.invalidateQueries({ queryKey: patientKeys.details() });
}

/**
 * `enabled` exists for the global search index (D-26), which spans five
 * feature datasets and must not fetch any of them until someone actually
 * uses the field. Defaults to true, so every existing caller is unchanged.
 */
export function useAppointmentsQuery(options?: { readonly enabled?: boolean }) {
  return useQuery({
    queryKey: appointmentKeys.lists(),
    queryFn: () => appointmentService.listAppointments(),
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  });
}

/**
 * One appointment's detail (`GET /appointments/:id`) — read only for the
 * drawer that is open, for what the list row does not carry (the patient's
 * open reschedule request, #94). Under `appointmentKeys.all`, so every
 * appointment change and every reschedule decision re-reads it.
 *
 * A refusal (403, 404) is not retried: asking again cannot change it.
 */
export function useAppointmentDetailQuery(
  appointmentId: string | null,
  options?: { readonly enabled?: boolean },
) {
  return useQuery({
    queryKey: appointmentKeys.detail(appointmentId ?? ''),
    queryFn: () => appointmentService.getAppointment(appointmentId ?? ''),
    enabled: appointmentId !== null && (options?.enabled ?? true),
    staleTime: 30_000,
    retry: (failureCount, error) =>
      !(isApiError(error) && (error.kind === 'forbidden' || error.kind === 'not_found')) &&
      failureCount < 2,
  });
}

export function useAppointmentActionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, command }: { id: string; command: AppointmentCommand }) =>
      appointmentService.runAction(id, command),
    // Refused too: the server refuses a transition when the appointment has
    // moved on (the patient cancelled, a colleague acted), and the row still
    // offers the actions of the state it left. Re-reading shows what it is.
    onSettled: () => invalidateAfterAppointmentChange(queryClient),
  });
}

export function useCreateAppointmentMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAppointmentInput) => appointmentService.createAppointment(input),
    onSuccess: () => invalidateAfterAppointmentChange(queryClient),
  });
}

/** Books a block of time off; returns the appointments it would disturb. */
const timeOffKey = [...appointmentKeys.all, 'time-off'] as const;

/**
 * A failure that proves the server booked nothing: it answered, and the
 * answer was a refusal. A dropped connection, a timeout or a 5xx proves
 * nothing — the block may exist — so those keep the `saving` record.
 */
function provesNothingBooked(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.kind === 'validation' ||
      error.kind === 'conflict' ||
      error.kind === 'forbidden' ||
      error.kind === 'auth' ||
      error.kind === 'not_found' ||
      error.kind === 'rate_limited')
  );
}

/**
 * Books a block. The follow-up record (`model/time-off-follow-up.ts`) is
 * kept in the **mutation's** callbacks, not the caller's: TanStack runs
 * these even when the page that started the request has unmounted, so a
 * block confirmed after the doctor navigated away is still recorded as
 * needing its follow-up.
 */
export function useCreateTimeOffMutation() {
  const queryClient = useQueryClient();
  const userId = useAuth().user?.id ?? null;
  return useMutation({
    mutationFn: (input: { from: string; to: string; kind: TimeOffKind }) =>
      timeOffService.createBlock(input),
    onMutate: (input) => ({
      recordId: userId === null ? null : startSaving(userId, input),
    }),
    onSuccess: (created, _input, context) => {
      if (userId !== null && context?.recordId != null) {
        settleSaved(userId, context.recordId, created.block, created.impacted.length);
      }
      void queryClient.invalidateQueries({ queryKey: timeOffKey });
    },
    onError: (error, _input, context) => {
      if (userId !== null && context?.recordId != null && provesNothingBooked(error)) {
        settleRefused(userId, context.recordId);
      }
      // Whatever happened, the list is re-read: a block may exist now.
      void queryClient.invalidateQueries({ queryKey: timeOffKey });
    },
  });
}

/** The doctor's blocks, read now rather than from cache — the duplicate check before a create. */
export function useFreshTimeOffFetcher() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.fetchQuery({
      queryKey: timeOffKey,
      queryFn: () => timeOffService.listBlocks(),
      staleTime: 0,
    });
}

/** What an existing block disturbs now — the interrupted follow-up's re-read. */
export function usePreviewImpactFetcher() {
  return (block: TimeOffBlock) => timeOffService.previewImpact(block);
}

/** The doctor's upcoming time off (API §3.9), soonest first. */
export function useUpcomingTimeOffQuery(options?: { readonly enabled?: boolean }) {
  return useQuery({
    queryKey: timeOffKey,
    queryFn: () => timeOffService.listBlocks(),
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  });
}

/**
 * Cancels a block — pessimistic: the row leaves the list from the refetch,
 * so a refused delete never shows the time as freed.
 */
export function useRemoveTimeOffMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (blockId: string) => timeOffService.removeBlock(blockId),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: timeOffKey });
    },
  });
}

/** Acts on a block's impact; the book is refetched whatever the outcome. */
export function useResolveTimeOffMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      blockId,
      ...input
    }: {
      blockId: string;
      action: ResolutionAction;
      confirmedCount: number;
      reason?: string;
    }) => timeOffService.resolve(blockId, input),
    // Resolving a block can cancel or move the appointments inside it.
    onSettled: () => invalidateAfterAppointmentChange(queryClient),
  });
}

/** The doctor's weekly working hours (DEC-005, API §3.8). */
export const availabilityKey = [...appointmentKeys.all, 'availability'] as const;

export function useAvailabilityQuery(options?: { readonly enabled?: boolean }) {
  return useQuery({
    queryKey: availabilityKey,
    queryFn: () => availabilityService.get(),
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  });
}

/**
 * Replaces the week — pessimistic: the editor shows the grid from the
 * refetch, so a refused save never looks kept. It moves no appointment.
 */
export function useReplaceAvailabilityMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (next: WeeklyAvailability) => availabilityService.replace(next),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: availabilityKey }),
  });
}

/**
 * The doctor's whole book, fetched now rather than from cache — what the
 * availability editor checks a proposed week against before saving it.
 * Rejects when the book cannot be read in full, so the caller can say the
 * check did not run instead of reporting "none affected".
 */
export function useFreshAppointmentsFetcher() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.fetchQuery({
      queryKey: appointmentKeys.lists(),
      queryFn: () => appointmentService.listAppointments(),
      staleTime: 0,
    });
}

/**
 * Patients' reschedule requests (ADR-049). Under `appointmentKeys.all`, so
 * every appointment change — `invalidateAfterAppointmentChange` — re-reads
 * the queue too: a request is superseded when its appointment moves.
 */
export const rescheduleRequestsKey = [...appointmentKeys.all, 'reschedule-requests'] as const;

export function useRescheduleRequestsQuery(status: RescheduleRequestStatus = 'pending', page = 1) {
  return useQuery({
    queryKey: [...rescheduleRequestsKey, status, page] as const,
    queryFn: () => rescheduleRequestService.list(status, page),
    staleTime: 30_000,
    // Paging within one status keeps the old page on screen (so the pager and
    // focus stay put); a different status never shows another status's rows.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[rescheduleRequestsKey.length] === status ? previous : undefined,
  });
}

/**
 * Approves or rejects one request — pessimistic. Re-read whatever the
 * outcome: a `409 slot_taken` leaves the request pending, and any other
 * refusal means it has moved on (withdrawn, superseded, decided elsewhere).
 */
export function useRescheduleRequestDecisionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (
      decision:
        | { readonly kind: 'approve'; readonly requestId: string }
        | { readonly kind: 'reject'; readonly requestId: string; readonly reason: string },
    ) =>
      decision.kind === 'approve'
        ? rescheduleRequestService.approve(decision.requestId)
        : rescheduleRequestService.reject(decision.requestId, decision.reason),
    onSettled: () => invalidateAfterAppointmentChange(queryClient),
  });
}

/**
 * The doctor's published slots (DR-10). Under `appointmentKeys.all`, so an
 * appointment change — a booking cancelled, a visit moved — re-reads the
 * slots it frees or takes too.
 */
export const publishedSlotsKey = [...appointmentKeys.all, 'published-slots'] as const;

export function usePublishedSlotsQuery(query: PublishedSlotListQuery, enabled = true) {
  return useQuery({
    queryKey: [...publishedSlotsKey, query] as const,
    queryFn: () => publishedSlotService.list(query),
    // An invalid window is not read at all — never as an unbounded one.
    enabled,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

/** Publishes one slot or a series, all or nothing — pessimistic. */
export function usePublishSlotsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      readonly slots: readonly PublishSlotInput[];
      readonly idempotencyKey: string;
    }) => publishedSlotService.publish(input.slots, { idempotencyKey: input.idempotencyKey }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: publishedSlotsKey }),
  });
}

/**
 * Withdraws one slot. Re-read whatever the outcome: a `409 slot_booked`
 * means the list showed a slot as open that a patient has since taken.
 */
export function useWithdrawSlotMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (slotId: string) => publishedSlotService.withdraw(slotId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: publishedSlotsKey }),
  });
}
