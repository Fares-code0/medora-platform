import { useEffect } from 'react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAdminScope, useInvalidateAdminScope } from '@/hooks/useAdminScope';
import { isApiError } from '@/types/api';

import type { ActiveStatus, EntityKind, EntityOf, InputOf, ListQuery } from '../model/types';
import { hospitalAdminService } from '../service';

export type { EntityOf, InputOf } from '../model/types';

/**
 * Queries for the Hospital Admin workspace (#120).
 *
 * The hospital is the session's (`adminScope.hospital`), read here and
 * nowhere else, and it is part of every key: a scope that moves to another
 * hospital can never be answered from the previous one's cache. The guard
 * only renders this workspace for a hospital scope, so `useScopedHospital`
 * has one in practice; with none, every query stays idle.
 *
 * A 403 from any of these means the server no longer agrees with the scope
 * the page was rendered for (revoked, moved, or a capability withdrawn).
 * The cached scope is then re-read, and the scope guard re-routes on the
 * answer; the page meanwhile shows the refusal, never stale data as current.
 */

export const hospitalAdminKeys = {
  all: ['hospital-admin'] as const,
  hospital: (hospitalId: string) => ['hospital-admin', hospitalId] as const,
  profile: (hospitalId: string) => ['hospital-admin', hospitalId, 'profile'] as const,
  kind: (hospitalId: string, kind: EntityKind) => ['hospital-admin', hospitalId, kind] as const,
  list: (hospitalId: string, kind: EntityKind, query: ListQuery) =>
    ['hospital-admin', hospitalId, kind, 'list', query] as const,
  detail: (hospitalId: string, kind: EntityKind, id: string) =>
    ['hospital-admin', hospitalId, kind, 'detail', id] as const,
  treatingDoctors: (hospitalId: string) => ['hospital-admin', hospitalId, 'treating-doctors'] as const,
  /** The platform's catalogue: the same for every hospital. */
  catalogueDepartments: () => ['hospital-admin', 'catalogue-departments'] as const,
};

/** The hospital the session confines this administrator to, or `null`. */
export function useScopedHospital(): { readonly id: string; readonly name: string } | null {
  const state = useAdminScope();
  return state.status === 'ready' && state.scope?.type === 'hospital' ? state.scope.hospital : null;
}

function isForbidden(error: unknown): boolean {
  return isApiError(error) && error.kind === 'forbidden';
}

/** Re-reads the session's scope when the server refuses a hospital request. */
export function useRecheckScopeOnForbidden(error: unknown): void {
  const invalidate = useInvalidateAdminScope();
  const forbidden = isForbidden(error);
  useEffect(() => {
    if (forbidden) invalidate();
  }, [forbidden, invalidate]);
}

export function useHospitalProfile() {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const query = useQuery({
    queryKey: hospitalAdminKeys.profile(hospitalId),
    queryFn: ({ signal }) => hospitalAdminService.getHospital(hospitalId, signal),
    enabled: hospitalId !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(query.error);
  return query;
}

function api<K extends EntityKind>(kind: K) {
  return hospitalAdminService[kind] as unknown as {
    list: (
      hospitalId: string,
      query: ListQuery,
      signal?: AbortSignal,
    ) => Promise<{
      readonly items: readonly EntityOf[K][];
      readonly page: number;
      readonly pageSize: number;
      readonly totalItems: number;
      readonly totalPages: number;
    }>;
    get: (hospitalId: string, id: string, signal?: AbortSignal) => Promise<EntityOf[K]>;
    create: (hospitalId: string, input: InputOf[K]) => Promise<EntityOf[K]>;
    update: (hospitalId: string, id: string, input: Partial<InputOf[K]>) => Promise<EntityOf[K]>;
    setStatus: (hospitalId: string, id: string, status: ActiveStatus) => Promise<EntityOf[K]>;
  };
}

export function useEntityList<K extends EntityKind>(kind: K, query: ListQuery) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const result = useQuery({
    queryKey: hospitalAdminKeys.list(hospitalId, kind, query),
    queryFn: ({ signal }) => api(kind).list(hospitalId, query, signal),
    enabled: hospitalId !== '',
    // The previous page stays on screen while the next loads (no flash of
    // empty) — but only another page of the SAME hospital's same collection.
    // A hospital change must never show the previous hospital's rows, not
    // even as a placeholder while the new hospital's page loads.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === hospitalId && previousQuery.queryKey[2] === kind
        ? keepPreviousData(previous)
        : undefined,
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

export function useEntity<K extends EntityKind>(kind: K, id: string) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const result = useQuery({
    queryKey: hospitalAdminKeys.detail(hospitalId, kind, id),
    queryFn: ({ signal }) => api(kind).get(hospitalId, id, signal),
    enabled: hospitalId !== '' && id !== '',
    retry: false,
  });
  useRecheckScopeOnForbidden(result.error);
  return result;
}

/** The department catalogue a hospital department can be linked to (#287, #430). */
export function useCatalogueDepartments(enabled = true) {
  return useQuery({
    queryKey: hospitalAdminKeys.catalogueDepartments(),
    queryFn: ({ signal }) => hospitalAdminService.catalogueDepartments(signal),
    enabled,
    retry: false,
  });
}

/**
 * Create, edit and (de)activate. Nothing is optimistic: the list and the
 * detail are invalidated on success and re-read from the server, so what is
 * shown is what the server stored.
 */
export function useEntityMutations<K extends EntityKind>(kind: K) {
  const hospital = useScopedHospital();
  const hospitalId = hospital?.id ?? '';
  const queryClient = useQueryClient();
  const invalidateScope = useInvalidateAdminScope();

  const settle = {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: hospitalAdminKeys.kind(hospitalId, kind) }),
    onError: (error: unknown) => {
      if (isForbidden(error)) invalidateScope();
      // A failed write may still have been stored; the server says which.
      void queryClient.invalidateQueries({ queryKey: hospitalAdminKeys.kind(hospitalId, kind) });
    },
  };

  const create = useMutation({
    mutationFn: (input: InputOf[K]) => api(kind).create(hospitalId, input),
    ...settle,
  });
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<InputOf[K]> }) =>
      api(kind).update(hospitalId, id, input),
    ...settle,
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: ActiveStatus }) =>
      api(kind).setStatus(hospitalId, id, status),
    ...settle,
  });

  return { create, update, setStatus };
}
