import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { envelope, json, stubApi } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { useHospitalShiftStaff } from './api/staffing-queries';

/**
 * The shift planner's staff directory in the Hospital Admin workspace (#261):
 * this hospital's staff affiliations, every page, one entry per person.
 * Only a person with an active affiliation may be named on a new shift (the
 * server answers 422 "No such staff member" for anyone else). The route needs
 * `roles.manage`; without it nothing is requested.
 */

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const PATH = `/hospitals/${HOSPITAL_ID}/staff-affiliations`;

const { scope, can, invalidateScope } = vi.hoisted(() => ({
  scope: { current: null as unknown as AdminScopeState },
  can: { permissions: [] as string[] },
  invalidateScope: vi.fn(),
}));

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => scope.current,
  useInvalidateAdminScope: () => invalidateScope,
}));

vi.mock('@/app/providers', () => ({
  useCan: () => (permission: Permission) => can.permissions.includes(permission),
  useToast: () => ({ toast: vi.fn() }),
}));

function hospitalScope(): AdminScopeState {
  return {
    status: 'ready',
    scope: { type: 'hospital', hospital: { id: HOSPITAL_ID, name: 'Al Noor' } },
  };
}

scope.current = hospitalScope();
can.permissions = ['roles.manage'];

afterEach(() => {
  scope.current = hospitalScope();
  can.permissions = ['roles.manage'];
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

function affiliation(id: string, staffId: string, displayName: string, active: boolean) {
  return {
    id,
    staffId,
    displayName,
    role: 'nurse',
    department: null,
    startedAt: '2026-10-01T08:00:00.000Z',
    endedAt: active ? null : '2026-11-01T08:00:00.000Z',
    active,
  };
}

function page(items: readonly unknown[], pageNumber: number, totalPages: number) {
  return envelope({ items, page: pageNumber, pageSize: 100, totalItems: items.length, totalPages });
}

/** One client for the hook's whole life, so a re-render keeps its cache. */
function stableWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useHospitalShiftStaff', () => {
  it('reads every page of every affiliation and offers only active people', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: (request) =>
        request.query.get('page') === '1'
          ? page([affiliation('a1', 's1', 'Amira Khalil', true)], 1, 2)
          : page(
              [
                affiliation('a2', 's2', 'Omar Haddad', false),
                // A second, newer affiliation of the same person: one entry, assignable.
                affiliation('a3', 's1', 'Amira Khalil', false),
              ],
              2,
              2,
            ),
    });
    const { result } = renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });
    await waitFor(() => expect(result.current.members).toBeDefined());

    expect(result.current.problem).toBeNull();
    expect(result.current.members).toEqual([
      { id: 's1', name: 'Amira Khalil', assignable: true },
      { id: 's2', name: 'Omar Haddad', assignable: false },
    ]);
    const reads = api.requests.filter((request) => request.path === PATH);
    expect(reads.map((request) => request.query.get('page'))).toEqual(['1', '2']);
    for (const request of reads) {
      expect(request.query.get('status')).toBe('all');
      expect(request.query.get('pageSize')).toBe('100');
    }
  });

  it('requests nothing and is unavailable without roles.manage', async () => {
    can.permissions = [];
    const api = stubApi({ [`GET ${PATH}`]: () => page([], 1, 1) });
    const { result } = renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });

    expect(result.current).toMatchObject({ members: undefined, problem: 'forbidden' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.requests.some((request) => request.path === PATH)).toBe(false);
  });

  it('is unavailable when the read is refused, and rechecks the scope on a 403', async () => {
    stubApi({ [`GET ${PATH}`]: () => json({ code: 'forbidden' }, 403) });
    const { result } = renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });

    await waitFor(() => expect(result.current.problem).toBe('forbidden'));
    expect(result.current.members).toBeUndefined();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('reports a server failure as failed, not as missing access, and recovers on retry', async () => {
    let calls = 0;
    stubApi({
      [`GET ${PATH}`]: () => {
        calls += 1;
        return calls === 1
          ? json({ code: 'server_error' }, 500)
          : page([affiliation('a1', 's1', 'Amira Khalil', true)], 1, 1);
      },
    });
    const { result } = renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });
    await waitFor(() => expect(result.current.problem).toBe('failed'));
    expect(invalidateScope).not.toHaveBeenCalled();
    result.current.retry();
    await waitFor(() => expect(result.current.members).toHaveLength(1));
    expect(result.current.problem).toBeNull();
  });

  it('fails rather than shorten a roster past the paging ceiling', async () => {
    stubApi({
      [`GET ${PATH}`]: () => page([affiliation('a1', 's1', 'Amira Khalil', true)], 1, 21),
    });
    const { result } = renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });
    await waitFor(() => expect(result.current.problem).toBe('failed'));
    expect(result.current.members).toBeUndefined();
  });

  it('requests nothing while the session holds no hospital', async () => {
    scope.current = { status: 'ready', scope: null };
    const api = stubApi({ [`GET ${PATH}`]: () => page([], 1, 1) });
    renderHook(() => useHospitalShiftStaff(), { wrapper: stableWrapper() });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.requests.length).toBe(0);
  });
});
