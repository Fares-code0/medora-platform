import type { ReactNode } from 'react';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider, useAuth } from '@/app/providers/AuthProvider';
import { QueryProvider } from '@/app/providers/QueryProvider';
import type { SessionUser } from '@/types/auth';

import { DEFAULT_DASHBOARD_WIDGET_IDS } from '../model/widgets';

import { useDashboardWidgets } from './useDashboardWidgets';

/**
 * `useDashboardWidgets` reads `user` from `useAuth()`, which throws outside an
 * `AuthProvider`; `AuthProvider` calls into the query client on logout, so it
 * needs `QueryProvider` above it — the nesting order of `AppProviders`.
 */
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryProvider>
      <AuthProvider>{children}</AuthProvider>
    </QueryProvider>
  );
}

const ANONYMOUS_KEY = 'medora.anonymous.dashboardWidgets';

const DOCTOR: SessionUser = {
  id: 'doctor-42',
  name: 'Dr Test',
  email: 'doctor@medora.health',
  role: 'doctor',
  permissions: [],
};

/*
 * Each case below builds a selection from nothing, so it starts from a
 * dashboard the doctor emptied (a stored empty list). The first-visit cases
 * take the seed away.
 */
beforeEach(() => {
  window.localStorage.setItem(ANONYMOUS_KEY, '[]');
});

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('useDashboardWidgets', () => {
  it('starts on the five defaults for a doctor who never saved a layout, without saving them', () => {
    window.localStorage.removeItem(ANONYMOUS_KEY);
    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    expect(result.current.activeIds).toEqual([...DEFAULT_DASHBOARD_WIDGET_IDS]);
    expect(result.current.activeIds).toHaveLength(5);
    expect(window.localStorage.getItem(ANONYMOUS_KEY)).toBeNull();
  });

  it('keeps a dashboard the doctor emptied empty, rather than refilling it', () => {
    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    expect(result.current.activeIds).toEqual([]);
  });

  it('adds in order, ignores a second add, and remembers across a remount', () => {
    const { result, unmount } = renderHook(() => useDashboardWidgets(), { wrapper });

    act(() => {
      result.current.add('notifications');
      result.current.add('todays-schedule');
      result.current.add('notifications');
    });
    expect(result.current.activeIds).toEqual(['notifications', 'todays-schedule']);
    expect(result.current.isActive('todays-schedule')).toBe(true);
    expect(result.current.isActive('practice-pulse')).toBe(false);
    unmount();

    const remounted = renderHook(() => useDashboardWidgets(), { wrapper });
    expect(remounted.result.current.activeIds).toEqual(['notifications', 'todays-schedule']);
  });

  it('removes one widget and leaves the rest in order', () => {
    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    act(() => {
      result.current.add('notifications');
      result.current.add('practice-pulse');
      result.current.add('quick-actions');
    });
    act(() => {
      result.current.remove('practice-pulse');
    });

    expect(result.current.activeIds).toEqual(['notifications', 'quick-actions']);
    expect(JSON.parse(window.localStorage.getItem(ANONYMOUS_KEY) ?? 'null')).toEqual([
      'notifications',
      'quick-actions',
    ]);
  });

  it('restores a removed widget to its old position, clamped to the list', () => {
    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    act(() => {
      result.current.add('notifications');
      result.current.add('practice-pulse');
      result.current.add('quick-actions');
      result.current.remove('practice-pulse');
    });
    act(() => {
      result.current.restore('practice-pulse', 1);
      result.current.restore('ai-assistant', 99);
    });

    expect(result.current.activeIds).toEqual([
      'notifications',
      'practice-pulse',
      'quick-actions',
      'ai-assistant',
    ]);
  });

  it('clears everything', () => {
    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    act(() => {
      result.current.add('notifications');
      result.current.add('practice-pulse');
    });
    act(() => {
      result.current.clear();
    });

    expect(result.current.activeIds).toEqual([]);
  });

  it('falls back to the defaults when the stored value is unreadable, and to empty when it is the wrong shape', () => {
    window.localStorage.setItem(ANONYMOUS_KEY, '{not json');
    expect(renderHook(() => useDashboardWidgets(), { wrapper }).result.current.activeIds).toEqual([
      ...DEFAULT_DASHBOARD_WIDGET_IDS,
    ]);

    window.localStorage.setItem(ANONYMOUS_KEY, JSON.stringify({ analytics: true }));
    expect(renderHook(() => useDashboardWidgets(), { wrapper }).result.current.activeIds).toEqual(
      [],
    );
  });

  it('drops ids this build does not ship and collapses duplicates', () => {
    window.localStorage.setItem(
      ANONYMOUS_KEY,
      JSON.stringify(['retired-widget', 'notifications', 42, 'notifications', 'ai-assistant']),
    );

    const { result } = renderHook(() => useDashboardWidgets(), { wrapper });

    expect(result.current.activeIds).toEqual(['notifications', 'ai-assistant']);
  });

  it("namespaces a signed-in doctor's selection under their own key", async () => {
    window.localStorage.removeItem(ANONYMOUS_KEY);
    window.localStorage.setItem('medora.doctor-42.dashboardWidgets', '[]');
    // The shape AuthProvider's boot restore reads, as `persistSession`
    // writes it on a real login. Inlined because a doctor-feature test may
    // not import the auth feature's session store (import/no-restricted-paths).
    window.localStorage.setItem(
      'medora.session',
      JSON.stringify({
        token: 'test-token',
        user: DOCTOR,
        exp: Date.now() + 60_000,
        rememberMe: true,
      }),
    );

    const { result } = renderHook(
      () => ({ widgets: useDashboardWidgets(), user: useAuth().user }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.user?.id).toBe('doctor-42');
    });

    act(() => {
      result.current.widgets.add('todays-schedule');
    });

    expect(window.localStorage.getItem('medora.doctor-42.dashboardWidgets')).toBe(
      JSON.stringify(['todays-schedule']),
    );
    expect(window.localStorage.getItem(ANONYMOUS_KEY)).toBeNull();
  });
});
