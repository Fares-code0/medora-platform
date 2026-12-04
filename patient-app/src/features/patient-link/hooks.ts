import { useEffect, useRef } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppState, type AppStateStatus } from 'react-native';

import { clearLinkedPhiCache } from '@/api/query-client';
import { createKeyFactory } from '@/api/query-keys';
import { useOptionalSession } from '@/features/auth/SessionProvider';
import { isApiError } from '@/types/api';

import { isIneligibleProbeRefusal } from './probe';
import { patientLinkService } from './service';

/**
 * `patient-link` is a PHI domain (`PHI_QUERY_DOMAINS`): the linked
 * record's name is in it, so it goes with every sign-out, session loss,
 * background sweep and account switch.
 */
export const patientLinkKeys = createKeyFactory('patient-link');

/**
 * The account's link state — and the app's eligibility probe (C-11).
 *
 * `403 patient_only` from THIS route, and only this route, ends the
 * session as `ineligible` (`eligibility.ts`). Any other failure is this
 * query's own error state; a 403 without that code is not a verdict on
 * the account.
 */
export function usePatientLink() {
  const session = useOptionalSession();
  const query = useQuery({
    queryKey: patientLinkKeys.all,
    queryFn: () => patientLinkService.getState(),
  });

  const endIneligibleSession = session?.endIneligibleSession;
  const ineligible = isIneligibleProbeRefusal(query.error);
  useEffect(() => {
    if (ineligible && endIneligibleSession !== undefined) void endIneligibleSession();
  }, [endIneligibleSession, ineligible]);

  return query;
}

/**
 * Re-reads the link state when the app comes back to the foreground
 * (audit R-22). A desk link is made on the staff side while this app is
 * in the background; without this the patient kept the unlinked state
 * until a remount after the 30 s `staleTime`. Mounted once, by
 * `PatientLinkProbe`.
 */
export function useRefetchLinkOnForeground(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    let previous: string | null = AppState.currentState ?? null;
    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active' && previous !== 'active') {
        void queryClient.invalidateQueries({ queryKey: patientLinkKeys.all });
      }
      previous = next;
    });
    return () => subscription.remove();
  }, [queryClient]);
}

/** How often the link state is re-read while a live code is on screen. */
export const LINK_POLL_WHILE_CODE_SHOWN_MS = 10_000;

/**
 * While a code is live on screen the patient is standing at the desk with
 * the app open, so no foreground transition happens: the state is re-read
 * every `LINK_POLL_WHILE_CODE_SHOWN_MS` until the code expires or the
 * screen turns into the linked card (which unmounts the caller).
 */
export function usePollLinkWhileCodeShown(active: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: patientLinkKeys.all });
    }, LINK_POLL_WHILE_CODE_SHOWN_MS);
    return () => clearInterval(timer);
  }, [active, queryClient]);
}

/** `true` / `false` once known, `null` while unknown — never a guess. */
export function useIsLinked(): boolean | null {
  const { data } = usePatientLink();
  return data === undefined ? null : data.linked;
}

/**
 * The linked record's id: a string when linked, `null` when not linked,
 * `undefined` while the state is not known yet.
 */
export function useLinkedPatientId(): string | null | undefined {
  const { data } = usePatientLink();
  if (data === undefined) return undefined;
  return data.linked ? (data.patient?.id ?? null) : null;
}

/**
 * Clears the previous record's cached PHI when the link changes under a
 * signed-in session — the desk unlinked the account (linked → not), or
 * linked it to a different record. Without this, appointments, health
 * and lab-order status, insurance and AI conversations read for the old
 * record stayed on screen and in the cache for the new state.
 *
 * Nothing is cleared on the first answer of a session, nor when a re-read
 * reports the same record: only a real change in `patient.id` (null when
 * unlinked) counts. Mounted once, by `PatientLinkProbe`.
 */
export function useClearPhiOnLinkChange(): void {
  const queryClient = useQueryClient();
  const linkedId = useLinkedPatientId();
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (linkedId === undefined) return;
    const previous = last.current;
    last.current = linkedId;
    if (previous === undefined || previous === linkedId) return;
    clearLinkedPhiCache(queryClient);
  }, [linkedId, queryClient]);
}

/** Whether a failure is the route's `409 already_linked`. */
export function isAlreadyLinked(error: unknown): boolean {
  return isApiError(error) && error.kind === 'conflict' && error.code === 'already_linked';
}

/**
 * `POST /me/patient-link/code`. Never retried (mutations never are): a
 * second code invalidates the first, so a silent retry could void the
 * code already on screen.
 *
 * `409 already_linked` means staff linked the account since the state was
 * read — the answer is to read it again, which turns the screen into the
 * linked state rather than an error.
 */
export function useIssueLinkCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => patientLinkService.issueCode(),
    onError: (error) => {
      if (isAlreadyLinked(error)) {
        void queryClient.invalidateQueries({ queryKey: patientLinkKeys.all });
      }
    },
  });
}
