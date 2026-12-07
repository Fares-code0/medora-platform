import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readAdminScope } from '@/api/endpoints/session';
import type * as Env from '@/configs/env';
import { envelope, json, stubApi } from '@/test/api-stub';

import { adminScopeKeys, useAdminScope } from './useAdminScope';

/**
 * The administrator's scope (#120) — the session field that routes an
 * administrator to `/admin` or `/hospital-admin`. Read strictly, asked only
 * of a live API and only for an administrator, cached per user, and never
 * guessed on a failure.
 */

const { mode, auth } = vi.hoisted(() => ({
  mode: { mocks: false },
  auth: {
    status: 'authenticated',
    user: null as { id: string; role: string } | null,
  },
}));

vi.mock('@/configs/env', async (importOriginal) => {
  const actual: typeof Env = await importOriginal();
  return {
    ...actual,
    env: {
      ...actual.env,
      get enableMocks() {
        return mode.mocks;
      },
    },
  };
});

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ status: auth.status, user: auth.user }),
}));

afterEach(() => {
  mode.mocks = false;
  auth.status = 'authenticated';
  auth.user = null;
  vi.unstubAllGlobals();
});

function session(adminScope: unknown) {
  return envelope({ id: 'u', role: 'admin', permissions: [], activeHospital: null, adminScope });
}

function setup(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...renderHook(() => useAdminScope(), { wrapper }) };
}

describe('readAdminScope', () => {
  it('reads the platform tier and a hospital scope', () => {
    expect(readAdminScope(session({ type: 'platform' }))).toEqual({ type: 'platform' });
    expect(
      readAdminScope(session({ type: 'hospital', hospital: { id: 'h1', name: 'Al Noor' } })),
    ).toEqual({
      type: 'hospital',
      hospital: { id: 'h1', name: 'Al Noor' },
    });
  });

  it.each([
    ['null', null],
    ['an unknown tier', { type: 'global' }],
    ['a hospital scope with no hospital', { type: 'hospital' }],
    ['a hospital scope with a blank name', { type: 'hospital', hospital: { id: 'h1', name: ' ' } }],
    ['a hospital scope with a numeric id', { type: 'hospital', hospital: { id: 7, name: 'X' } }],
  ])('fails closed on %s — no scope, never the platform tier', (_label, scope) => {
    expect(readAdminScope(session(scope))).toBeNull();
  });

  it('fails closed on a body that is not an envelope', () => {
    expect(readAdminScope({ adminScope: { type: 'platform' } })).toBeNull();
    expect(readAdminScope(null)).toBeNull();
  });
});

describe('useAdminScope', () => {
  it('asks GET /auth/session for an administrator and returns the scope', async () => {
    auth.user = { id: 'admin-1', role: 'admin' };
    const api = stubApi({
      'GET /auth/session': () =>
        session({ type: 'hospital', hospital: { id: 'h1', name: 'Al Noor' } }),
    });
    const { result } = setup();

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toEqual({
      status: 'ready',
      scope: { type: 'hospital', hospital: { id: 'h1', name: 'Al Noor' } },
    });
    expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /auth/session']);
  });

  it('caches the answer under the user, so another account never reads it', async () => {
    auth.user = { id: 'admin-1', role: 'admin' };
    stubApi({ 'GET /auth/session': () => session({ type: 'platform' }) });
    const { client, result } = setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));

    expect(client.getQueryData(adminScopeKeys.forUser('admin-1'))).toEqual({ type: 'platform' });
    expect(client.getQueryData(adminScopeKeys.forUser('admin-2'))).toBeUndefined();
  });

  it('does not ask for any other role', () => {
    auth.user = { id: 'doctor-1', role: 'doctor' };
    const api = stubApi({});
    const { result } = setup();

    expect(result.current).toEqual({ status: 'ready', scope: null });
    expect(api.requests).toEqual([]);
  });

  it('reports an error with a retry instead of guessing a tier', async () => {
    auth.user = { id: 'admin-1', role: 'admin' };
    let calls = 0;
    stubApi({
      'GET /auth/session': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'internal' }, 500) : session({ type: 'platform' });
      },
    });
    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe('error'));
    if (result.current.status !== 'error') throw new Error('unreachable');
    result.current.retry();
    await waitFor(() =>
      expect(result.current).toEqual({ status: 'ready', scope: { type: 'platform' } }),
    );
  });

  it('answers the platform tier in a mock build, with no request and no invented hospital', async () => {
    mode.mocks = true;
    auth.user = { id: 'admin-1', role: 'admin' };
    const api = stubApi({});
    const { result } = setup();

    await waitFor(() =>
      expect(result.current).toEqual({ status: 'ready', scope: { type: 'platform' } }),
    );
    expect(api.requests).toEqual([]);
  });
});
