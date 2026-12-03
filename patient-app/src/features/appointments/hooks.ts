import { useRef } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { usePagedQuery, type PagedQuery } from '@/api/paged';
import { createKeyFactory } from '@/api/query-keys';
import { isApiError } from '@/types/api';
import { resolveHospitalZone } from '@/utils/datetime';
import { randomId } from '@/utils/id';

import type {
  Appointment,
  BookingRequest,
  CancelRequest,
  RescheduleSubmission,
} from './model/types';
import { appointmentService } from './service';

export const appointmentKeys = createKeyFactory('appointments');

/**
 * A patient's appointments, one page at a time.
 *
 * Both segments page, not only Past. Upcoming is the shorter of the two
 * for most patients and the longer one for a patient in a course of
 * treatment, and a list that silently stops at the page boundary is the
 * same defect either way.
 *
 * The scope is part of the query key, so switching segment reads its own
 * cache rather than paging into the other one.
 */
export function useAppointments(scope: 'upcoming' | 'past'): PagedQuery<Appointment> {
  return usePagedQuery({
    queryKey: appointmentKeys.list({ scope }),
    queryFn: (page) => appointmentService.list(scope, page),
  });
}

export function useAppointment(id: string) {
  return useQuery({
    queryKey: appointmentKeys.detail(id),
    queryFn: () => appointmentService.getById(id),
  });
}

export function useSlots(doctorId: string, fromIso: string, toIso: string, enabled = true) {
  return useQuery({
    // Under the appointments domain so a booking invalidates it and a
    // sign-out clears it with everything else.
    queryKey: [...appointmentKeys.all, 'slots', doctorId, fromIso, toIso],
    queryFn: () => appointmentService.listSlots(doctorId, fromIso, toIso),
    enabled,
    // Slots go stale the moment somebody else books one. Short, and
    // refetched on focus, so a patient returning to the step does not
    // submit against a list from ten minutes ago.
    staleTime: 15_000,
  });
}

/**
 * The clinic's IANA zone, for screens whose own payload carries none.
 *
 * Slot lists have no zone in their contract, but `GET /me/appointments`
 * sends `clinicTimezone` on every page — an empty one too — and it is the
 * zone the Detail, Card and Reschedule screens already format in. So the
 * booking flow and the doctor's availability preview read it from page 1
 * of the upcoming list, and build "which day" and every rendered time in
 * it, instead of in the device's zone.
 *
 * `zone` is `null` when the server sent none or the read failed: the
 * device's zone then applies, the same fallback `useDateFormat` has for a
 * `null` `clinicTimezone`. `settled` is false only while the first read is
 * in flight, so a caller can wait before building a day window that would
 * otherwise move under it.
 */
export function useClinicTimezone(): { readonly zone: string | null; readonly settled: boolean } {
  const query = useQuery({
    queryKey: [...appointmentKeys.all, 'clinic-timezone'],
    queryFn: async () => (await appointmentService.list('upcoming', 1)).clinicTimezone ?? null,
    // The clinic does not move; a booking session need not re-ask.
    staleTime: 10 * 60_000,
  });
  return { zone: query.data ?? null, settled: !query.isPending };
}

/**
 * The zone a booking day is counted in: the doctor's hospital zone when the
 * caller already has one, else the platform zone (`useClinicTimezone`), else
 * null (the formatters' device fallback, used only when the server named none).
 *
 * Honest status: today's backend does NOT send a hospital zone on a doctor
 * (`hospital` is `{id, name}`), so in practice this is the platform zone. The
 * doctor-zone argument is a future contract and is never fetched for: nothing
 * waits on a doctor read. Each slot carries its own `hospital.timezone`, and
 * the screens label a slot with its own date whenever that differs from the
 * strip day.
 */
export function useBookingDayZone(doctorZone?: string | null): {
  readonly zone: string | null;
  readonly settled: boolean;
} {
  const platform = useClinicTimezone();
  return { zone: resolveHospitalZone(doctorZone, platform.zone), settled: platform.settled };
}

/** The optional visit-type select. Reference data, so it may sit for a while. */
export function useVisitTypes() {
  return useQuery({
    queryKey: [...appointmentKeys.all, 'visit-types'],
    queryFn: () => appointmentService.listVisitTypes(),
    staleTime: 10 * 60_000,
  });
}

/** Reschedule requests for one appointment, newest first. */
export function useRescheduleRequests(appointmentId: string) {
  return useQuery({
    queryKey: [...appointmentKeys.detail(appointmentId), 'reschedule-requests'],
    queryFn: () => appointmentService.listRescheduleRequests(appointmentId),
  });
}

/**
 * One idempotency key per ATTEMPT, not per call.
 *
 * The key is held for as long as the attempt is the same attempt: the
 * same `fingerprint` (what is being asked for) after an outcome the
 * patient could not see — a timeout, a dropped connection, a 5xx, where
 * the server may or may not have applied it. Sending the retry under the
 * same key is what lets the server answer with the first result instead
 * of creating a second one; a key regenerated on retry is not an
 * idempotency key.
 *
 * It is released when the outcome is KNOWN — a success, or a definite
 * refusal (409, 422, 404…): the next press is then a new attempt and must
 * not replay a stored refusal. Editing what is asked for changes the
 * fingerprint and so also starts a new key.
 *
 * A `429` is the exception among refusals: it is held (issue #97). The
 * rate limiter runs BEFORE the idempotent replay, so a retry of an attempt
 * whose first response was lost can meet a 429 instead of its stored 201
 * — and the retry after the wait must still carry the same key, or that
 * lost booking becomes two.
 */
function useAttemptKey() {
  const held = useRef<{ readonly fingerprint: string; readonly key: string } | null>(null);
  return {
    keyFor(fingerprint: string): string {
      if (held.current?.fingerprint !== fingerprint) {
        held.current = { fingerprint, key: randomId() };
      }
      return held.current.key;
    },
    /** Releases the key unless the outcome is one the patient could not see, or a 429. */
    settle(error: unknown): void {
      if (error !== undefined && (isOutcomeUnknown(error) || isRateLimited(error))) return;
      held.current = null;
    },
  };
}

/** A 429: the attempt is not over, only paused until `Retry-After`. */
function isRateLimited(error: unknown): boolean {
  return isApiError(error) && error.kind === 'rate_limited';
}

/** True when the request may or may not have been applied. */
function isOutcomeUnknown(error: unknown): boolean {
  if (!isApiError(error)) return true;
  return error.kind === 'network' || error.kind === 'timeout' || error.kind === 'server';
}

/**
 * Booking.
 *
 * Sends an `Idempotency-Key` per attempt so a lost response cannot become
 * two appointments (ADR-014, API §0.5); see `useAttemptKey` for what
 * "per attempt" means.
 *
 * Not retried automatically: `createQueryClient` sets `mutations.retry:
 * false`, and a booking replayed against a slot that no longer exists is
 * worse than a clear failure (audit §12.4).
 */
export function useBookAppointment() {
  const queryClient = useQueryClient();
  const attempt = useAttemptKey();
  return useMutation({
    mutationFn: (request: BookingRequest) =>
      appointmentService.book(
        request,
        attempt.keyFor(
          JSON.stringify([
            request.slotId,
            request.reason,
            request.visitTypeId ?? null,
            request.notes ?? null,
          ]),
        ),
      ),
    onSuccess: () => attempt.settle(undefined),
    onError: (error) => attempt.settle(error),
    onSettled: () => {
      // Success changes the list; a lost race changes the slots. Either
      // way what is cached is no longer the server's answer.
      void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    },
  });
}

/**
 * Cancelling. The cache is refetched on EVERY outcome, not only success
 * (audit R-22): a 409 means the appointment changed under the patient and
 * a 404 that it is gone, and in both the cached `availableActions` are
 * wrong — the failure copy says "It has been refreshed", so it must be.
 * The same rule `useBookAppointment` and `useWithdrawRescheduleRequest`
 * already keep.
 */
export function useCancelAppointment(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CancelRequest) => appointmentService.cancel(id, request),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    },
  });
}

/**
 * Asks for a new time. The appointment is NOT moved — the hospital
 * decides — so on success the detail, the list and the request history
 * are refetched rather than patched: nothing about the appointment is
 * known to have changed except that a request now exists.
 */
export function useRequestReschedule(id: string) {
  const queryClient = useQueryClient();
  const attempt = useAttemptKey();
  return useMutation({
    mutationFn: (submission: RescheduleSubmission) =>
      appointmentService.requestReschedule(
        id,
        submission,
        attempt.keyFor(JSON.stringify([submission.slotId, submission.note ?? null])),
      ),
    onSuccess: () => attempt.settle(undefined),
    onError: (error) => attempt.settle(error),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    },
  });
}

export function useWithdrawRescheduleRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => appointmentService.withdrawRescheduleRequest(requestId),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: appointmentKeys.all });
    },
  });
}
