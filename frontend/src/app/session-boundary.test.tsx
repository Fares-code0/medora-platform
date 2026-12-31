import type { ReactNode } from 'react';

import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '@/api/client';
import { activeHospitalKeys } from '@/api/endpoints/session';
import { twoFactorKeys } from '@/api/endpoints/two-factor';
import { useAuth, useToast } from '@/app/providers';
import { AuthProvider } from '@/app/providers/AuthProvider';
import { ToastProvider } from '@/app/providers/ToastProvider';
import { operationsKeys } from '@/features/admin/operations/operations';
import { httpRecordService } from '@/features/doctor/medical-records/http/http-record-service';
import { emptyDraft } from '@/features/doctor/medical-records/model/authoring';
import { useAdminScope } from '@/hooks/useAdminScope';
import { LocaleProvider } from '@/i18n';
import { useActiveHospital } from '@/layouts/Sidebar/useActiveHospital';

/**
 * What crosses a session or hospital boundary (#39, #35), over the real HTTP
 * adapter: only `fetch` is faked, so the client, the auth adapter and the
 * provider are the ones a live build runs. Query keys carry no hospital id,
 * so these are what stands in for hospital-keyed caches.
 */

vi.mock('@/features/auth/service', async () => ({
  authService: (await import('@/api/endpoints/auth')).httpAuthService,
}));
vi.mock('@/api/seam', () => ({
  selectImplementation: <T,>(_mocks: boolean, implementations: { http: T }): T =>
    implementations.http,
  selectService: <T,>(implementations: { http: T }): T => implementations.http,
}));

type Answer = Response | Promise<Response>;
type Route = (init: RequestInit) => Answer;

let routes: Record<string, Route>;
let requests: { route: string; authorization: string | undefined }[];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status < 400 ? { data } : data), { status });
}

const noContent = () => new Response(null, { status: 204 });
const tokenExpired = () => json({ message: 'Unauthorized', code: 'unauthorized' }, 401);

function deferred(): { answer: (response: Response) => void; route: Route } {
  let answer!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { answer, route: () => promise };
}

function account(id: string, role = 'doctor', permissions: readonly string[] = ['records.edit']) {
  return {
    user: { id, name: `Account ${id}`, email: `${id}@medora.test`, role, permissions },
    accessToken: `token-${id}`,
    expiresIn: 900,
  };
}

const RECORD = ['doctor-medical-records', 'detail', 'MR-1'] as const;
const onSuccess = vi.fn();
const onError = vi.fn();

function useProbe() {
  const client = useQueryClient();
  return {
    auth: useAuth(),
    toast: useToast().toast,
    // A save the way the feature hooks write one: the answer goes into the cache.
    save: useMutation({
      mutationFn: () => apiClient.patch<unknown>('/medical-records/MR-1', { note: 'x' }),
      onSuccess: (body) => {
        client.setQueryData(RECORD, body);
        onSuccess();
      },
      onError,
    }),
  };
}

async function signedInAs(session: ReturnType<typeof account>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <AuthProvider>
          <ToastProvider>{children}</ToastProvider>
        </AuthProvider>
      </QueryClientProvider>
    </LocaleProvider>
  );
  const view = renderHook(useProbe, { wrapper });
  await waitFor(() => expect(view.result.current.auth.status).toBe('unauthenticated'));
  const signIn = async (next: ReturnType<typeof account>) => {
    routes['POST /auth/login'] = () => json(next);
    await act(async () => {
      await view.result.current.auth.login(next.user.email, 'Medora123!');
    });
    expect(view.result.current.auth.user?.id).toBe(next.user.id);
  };
  await signIn(session);
  const signOut = () => act(() => view.result.current.auth.logout());
  const save = () => act(() => view.result.current.save.mutate(undefined));
  return { ...view, client, signIn, signOut, save };
}

/** Lets every already-answered response run through the client and React. */
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  onSuccess.mockReset();
  onError.mockReset();
  requests = [];
  routes = {
    'POST /auth/refresh': tokenExpired,
    'POST /auth/logout': noContent,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, init: RequestInit) => {
      const route = `${init.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`;
      requests.push({
        route,
        authorization: (init.headers as Record<string, string>)['Authorization'],
      });
      const answer = routes[route];
      if (answer === undefined) throw new Error(`unexpected request: ${route}`);
      return Promise.resolve(answer(init));
    }),
  );
});

afterEach(() => {
  apiClient.setAccessToken(null);
  vi.unstubAllGlobals();
});

describe('a request still in flight when its session ends', () => {
  it('writes nothing into the cache when the save answers after sign-out', async () => {
    const { client, save, signOut } = await signedInAs(account('dr-a'));
    const late = deferred();
    routes['PATCH /medical-records/MR-1'] = late.route;
    save();

    await signOut();
    late.answer(json({ id: 'MR-1', patient: 'Synthetic Patient A' }));
    await flush();

    expect(client.getQueryData(RECORD)).toBeUndefined();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('writes nothing into the next account’s cache', async () => {
    const { client, save, signIn, signOut } = await signedInAs(account('dr-a'));
    const late = deferred();
    routes['PATCH /medical-records/MR-1'] = late.route;
    save();

    await signOut();
    await signIn(account('dr-b'));
    late.answer(json({ id: 'MR-1', patient: 'Synthetic Patient A' }));
    await flush();

    expect(client.getQueryData(RECORD)).toBeUndefined();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('writes nothing into the cache of an account that signs in over the locked session', async () => {
    const pending = deferred();
    routes['PATCH /medical-records/MR-1'] = pending.route;
    const { result, client, save, signIn } = await signedInAs(account('dr-a'));
    save();
    await flush();
    act(() => result.current.auth.lock());
    await signIn(account('dr-b'));
    pending.answer(json({ data: { id: 'MR-1' } }));
    await flush();

    expect(onSuccess).not.toHaveBeenCalled();
    expect(client.getQueryData(RECORD)).toBeUndefined();
  });

  it('is not replayed under the next account when it answers 401', async () => {
    const { save, signIn, signOut } = await signedInAs(account('dr-a'));
    const late = deferred();
    routes['PATCH /medical-records/MR-1'] = late.route;
    save();

    await signOut();
    await signIn(account('dr-b'));
    routes['POST /auth/refresh'] = () => json(account('dr-b'));
    const before = requests.length;
    late.answer(tokenExpired());
    await flush();

    expect(requests.slice(before)).toEqual([]);
  });

  it('goes out as the account that asked, even when that account signs out in the same instant', async () => {
    const { client, save, signIn, signOut } = await signedInAs(account('dr-a'));
    const late = deferred();
    routes['PATCH /medical-records/MR-1'] = late.route;
    save();
    await signOut();
    const own = requests.find(({ route }) => route === 'POST /auth/logout')?.authorization;
    const saved = requests.filter(({ route }) => route === 'PATCH /medical-records/MR-1');
    expect(saved.map(({ authorization }) => authorization)).toEqual([own]);

    await signIn(account('dr-b'));
    late.answer(json({ id: 'MR-1', patient: 'Synthetic Patient A' }));
    await flush();
    expect(client.getQueryData(RECORD)).toBeUndefined();
  });

  it('is neither refreshed nor replayed when it was sent between two sessions', async () => {
    const { signIn, signOut } = await signedInAs(account('dr-a'));
    await signOut();
    await flush();
    const late = deferred();
    routes['PATCH /medical-records/MR-1'] = late.route;
    const settled = vi.fn();
    void apiClient.patch('/medical-records/MR-1', {}).then(settled, settled);
    await flush();
    await signIn(account('dr-b'));
    routes['POST /auth/refresh'] = () => json(account('dr-b'));
    const before = requests.length;
    late.answer(tokenExpired());
    await flush();

    expect(requests.slice(before)).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
  });

  it('reports nothing on the sign-in screen when its own refresh is refused', async () => {
    const { result, save } = await signedInAs(account('dr-a'));
    routes['PATCH /medical-records/MR-1'] = tokenExpired;
    save();
    await flush();

    expect(result.current.auth.sessionEnded).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('still delivers the save when the token is only refreshed', async () => {
    const { save } = await signedInAs(account('dr-a'));
    let calls = 0;
    routes['PATCH /medical-records/MR-1'] = () => {
      calls += 1;
      return calls === 1 ? tokenExpired() : json({ id: 'MR-1' });
    };
    routes['POST /auth/refresh'] = () => json({ ...account('dr-a'), accessToken: 'rotated' });
    save();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(requests.at(-1)?.authorization).toBe('Bearer rotated');
  });
});

describe('a token refresh still in flight when the user signs out', () => {
  async function signOutDuringRefresh(answer: Response) {
    const view = await signedInAs(account('dr-a'));
    const refresh = deferred();
    routes['GET /patients'] = tokenExpired;
    routes['POST /auth/refresh'] = refresh.route;
    // Never settles: its session ends before the refresh answers.
    void apiClient.get('/patients');
    await waitFor(() => expect(requests.at(-1)?.route).toBe('POST /auth/refresh'));
    await view.signOut();
    refresh.answer(answer);
    await flush();
    return view;
  }

  it('does not hold up a sign-in made before it answers', async () => {
    const view = await signedInAs(account('dr-a'));
    const refresh = deferred();
    routes['GET /patients'] = tokenExpired;
    routes['POST /auth/refresh'] = refresh.route;
    void apiClient.get('/patients');
    await waitFor(() => expect(requests.at(-1)?.route).toBe('POST /auth/refresh'));
    await view.signOut();
    const login = deferred();
    routes['POST /auth/login'] = login.route;
    let signedIn = Promise.resolve();
    act(() => {
      signedIn = view.result.current.auth.login('dr-b@medora.test', 'Medora123!').then(() => undefined);
    });
    // The old refresh puts a token in the client, which is then dropped.
    refresh.answer(json(account('dr-a')));
    await flush();
    login.answer(json(account('dr-b')));
    await act(() => signedIn);

    expect(view.result.current.auth.user?.id).toBe('dr-b');
  });

  it('signs out when the sign-out itself meets the refused refresh', async () => {
    const { result, signOut } = await signedInAs(account('dr-a'));
    routes['POST /auth/logout'] = tokenExpired;
    await signOut();

    expect(result.current.auth.signedOut).toBe(true);
    expect(result.current.auth.sessionEnded).toBe(false);
  });

  it('does not sign the account back in, nor keep its new token', async () => {
    const { result } = await signOutDuringRefresh(json(account('dr-a')));

    expect(result.current.auth.status).toBe('unauthenticated');
    expect(result.current.auth.user).toBeNull();
    routes['GET /probe'] = () => json(null);
    await apiClient.get('/probe');
    expect(requests.at(-1)?.authorization).toBeUndefined();
  });

  it('is still a sign-out, not an ended session, when the refresh is refused', async () => {
    const { result } = await signOutDuringRefresh(tokenExpired());

    expect(result.current.auth.sessionEnded).toBe(false);
    expect(result.current.auth.signedOut).toBe(true);
  });
});

describe('an account whose access changes mid-session', () => {
  it('keeps its unsaved draft when a refresh brings other permissions', async () => {
    const { result, client, signOut } = await signedInAs(account('dr-a'));
    client.setQueryData(RECORD, { id: 'MR-1' });
    const draft = await httpRecordService.saveDraft(
      emptyDraft('draft-of-a', '2026-12-01T09:00:00.000Z'),
    );
    routes['GET /patients'] = tokenExpired;
    routes['POST /auth/refresh'] = () => json(account('dr-a', 'doctor', []));

    void apiClient.get('/patients').catch(() => undefined);
    await flush();

    expect(result.current.auth.user?.permissions).toEqual([]);
    // What was fetched under the old permissions goes; what was typed stays.
    expect(client.getQueryData(RECORD)).toBeUndefined();
    expect(await httpRecordService.listDrafts()).toEqual([draft]);

    await signOut();
    expect(await httpRecordService.listDrafts()).toEqual([]);
  });

  it('ends the session when the refreshed role is one this client does not know', async () => {
    const { result, client } = await signedInAs(account('dr-a'));
    client.setQueryData(RECORD, { id: 'MR-1' });
    routes['GET /patients'] = tokenExpired;
    routes['POST /auth/refresh'] = () => json(account('dr-a', 'nurse', []));

    void apiClient.get('/patients');
    await flush();

    expect(result.current.auth.status).toBe('unauthenticated');
    expect(result.current.auth.sessionEnded).toBe(true);
    expect(client.getQueryData(RECORD)).toBeUndefined();
  });

  it('keeps the session and the cache when one action is refused', async () => {
    const { result, client, save } = await signedInAs(account('dr-a'));
    client.setQueryData(RECORD, { id: 'MR-1', note: 'as stored' });
    routes['PATCH /medical-records/MR-1'] = () =>
      json({ message: 'Forbidden', code: 'clinical_standing_required' }, 403);
    save();

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      kind: 'forbidden',
      code: 'clinical_standing_required',
    });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(client.getQueryData(RECORD)).toEqual({ id: 'MR-1', note: 'as stored' });
    expect(result.current.auth.status).toBe('authenticated');
    expect(requests.filter(({ route }) => route.startsWith('PATCH'))).toHaveLength(1);
  });
});

describe('a doctor whose active hospital changes mid-session', () => {
  const session = (activeHospital: { id: string; name: string } | null) => () =>
    json({ ...account('dr-a').user, activeHospital, adminScope: null });
  const CITY = { id: 'hos-1', name: 'City Hospital' };
  const HARBOUR = { id: 'hos-2', name: 'Harbour Hospital' };
  const UNUSED = ['doctor-patients', 'list'] as const;

  /** The hooks read `useAuth`, so they run inside the signed-in tree itself. */
  async function mountedAtCity() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    routes['POST /auth/refresh'] = () => json(account('dr-a'));
    routes['GET /auth/session'] = session(CITY);
    let page = 0;
    const readList = vi.fn(() => Promise.resolve(`rows-${String((page += 1))}`));
    const view = renderHook(
      () => ({
        hospital: useActiveHospital(),
        list: useQuery({ queryKey: ['doctor-labs', 'list'], queryFn: readList, staleTime: Infinity }),
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>
            <AuthProvider>{children}</AuthProvider>
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(view.result.current.hospital).toEqual(CITY));
    await waitFor(() => expect(view.result.current.list.data).toBeDefined());
    client.setQueryData(UNUSED, ['Synthetic Patient A']);
    readList.mockClear();
    const reread = () =>
      act(() => client.invalidateQueries({ queryKey: activeHospitalKeys.all }));
    return { ...view, client, readList, reread };
  }

  it.each([
    ['another hospital', HARBOUR],
    ['no single hospital', null],
  ])('drops what the old hospital’s scope fetched, for %s', async (_label, next) => {
    const { client, result, readList, reread } = await mountedAtCity();
    routes['GET /auth/session'] = session(next);

    await reread();

    await waitFor(() => expect(result.current.hospital).toEqual(next));
    expect(client.getQueryData(UNUSED)).toBeUndefined();
    await waitFor(() => expect(readList).toHaveBeenCalledTimes(1));
  });

  it('keeps the cache when the hospital is re-read unchanged', async () => {
    const { client, readList, reread } = await mountedAtCity();

    await reread();
    await flush();

    expect(client.getQueryData(UNUSED)).toEqual(['Synthetic Patient A']);
    expect(readList).not.toHaveBeenCalled();
  });

  it('keeps the cache when the two-factor status changes: that is not the scope', async () => {
    const { client, readList } = await mountedAtCity();
    const status = twoFactorKeys.forUser('dr-a');
    for (const daysRemaining of [3, 2]) {
      await act(() => client.fetchQuery({ queryKey: status, queryFn: () => ({ daysRemaining }) }));
    }
    await flush();

    expect(client.getQueryData(status)).toEqual({ daysRemaining: 2 });
    expect(client.getQueryData(UNUSED)).toEqual(['Synthetic Patient A']);
    expect(readList).not.toHaveBeenCalled();
  });
});

describe('a hospital administrator moved to another hospital', () => {
  // Like every hospital board, its key names no hospital.
  const QUEUE = operationsKeys.queue;
  const scopedTo = (id: string) => () =>
    json({
      ...account('adm', 'admin', []).user,
      activeHospital: null,
      adminScope: { type: 'hospital', hospital: { id, name: `Hospital ${id}` } },
    });

  it('starts at the new hospital with nothing of the old one’s', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const admin = account('adm', 'admin', ['settings.manageSystem']);
    routes['POST /auth/refresh'] = () => json(admin);
    routes['GET /auth/session'] = scopedTo('hos-1');
    const { result } = renderHook(() => ({ auth: useAuth(), scope: useAdminScope() }), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <AuthProvider>{children}</AuthProvider>
        </QueryClientProvider>
      ),
    });
    const hospital = (id: string) => ({
      status: 'ready',
      scope: { type: 'hospital', hospital: { id, name: `Hospital ${id}` } },
    });
    await waitFor(() => expect(result.current.scope).toEqual(hospital('hos-1')));
    client.setQueryData(QUEUE, [{ ticket: 'A-1' }]);

    // Reassigning revokes the account's sessions: the next request is a 401
    // whose refresh is refused.
    routes['GET /administration/queue'] = tokenExpired;
    routes['POST /auth/refresh'] = tokenExpired;
    void apiClient.get('/administration/queue');
    await flush();
    expect(result.current.auth.status).toBe('unauthenticated');
    expect(client.getQueryCache().getAll().filter((query) => query.state.data !== undefined)).toEqual(
      [],
    );

    routes['GET /auth/session'] = scopedTo('hos-2');
    routes['POST /auth/login'] = () => json(admin);
    await act(async () => {
      await result.current.auth.login(admin.user.email, 'Medora123!');
    });
    await waitFor(() => expect(result.current.scope).toEqual(hospital('hos-2')));
    expect(client.getQueryData(QUEUE)).toBeUndefined();
  });
});

describe('a toast on screen when the session ends or locks', () => {
  const NAMED = 'scan-synthetic-patient.pdf was not uploaded';

  it.each(['sign-out', 'lock'] as const)('is taken down on %s', async (end) => {
    const { result, signOut } = await signedInAs(account('dr-a'));
    act(() => result.current.toast({ variant: 'error', title: NAMED }));
    expect(document.body.textContent).toContain(NAMED);

    if (end === 'lock') act(() => result.current.auth.lock());
    else await signOut();

    await waitFor(() => expect(document.body.textContent).not.toContain(NAMED));
  });

  it('waits for the unlock when it arrives behind the lock screen', async () => {
    const { result } = await signedInAs(account('dr-a'));
    act(() => result.current.auth.lock());
    act(() => result.current.toast({ variant: 'error', title: NAMED }));
    expect(document.body.textContent).not.toContain(NAMED);

    routes['POST /me/password/verify'] = noContent;
    await act(() => result.current.auth.unlock('Medora123!'));
    await waitFor(() => expect(document.body.textContent).toContain(NAMED));
  });

  it('is dropped when the locked session ends instead', async () => {
    const { result, signIn, signOut } = await signedInAs(account('dr-a'));
    act(() => result.current.auth.lock());
    act(() => result.current.toast({ variant: 'error', title: NAMED }));
    await signOut();
    await signIn(account('dr-b'));

    expect(document.body.textContent).not.toContain(NAMED);
  });

  it('is dropped when another account signs in over the locked session', async () => {
    const { result, signIn } = await signedInAs(account('dr-a'));
    act(() => result.current.auth.lock());
    act(() => result.current.toast({ variant: 'error', title: NAMED }));
    await signIn(account('dr-b'));

    expect(result.current.auth.status).toBe('authenticated');
    expect(document.body.textContent).not.toContain(NAMED);
  });

  it('can still say something after the session has ended', async () => {
    const { result, signOut } = await signedInAs(account('dr-a'));
    await signOut();
    act(() => result.current.toast({ variant: 'success', title: 'Two-factor authentication off' }));
    expect(document.body.textContent).toContain('Two-factor authentication off');
  });
});
