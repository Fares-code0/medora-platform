import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionPolicy } from '@/configs/session';

/**
 * One browser, several tabs, one server (FRONTEND_ARCHITECTURE.md §6.4).
 *
 * Each tab is its own copy of the app's modules, so it has its own token, its
 * own memory and its own timers, as a real tab does. Storage and the refresh
 * cookie are the browser's, shared by all of them; a write in one tab reaches
 * the others as a `storage` event. Only `fetch` is faked, by a server that
 * keeps sessions and clears the cookie on sign-out.
 */

const STATE_KEY = 'medora.session-state';
const PASSWORD = 'Medora123!';
const CACHED = ['patients', 'list'] as const;
const MINUTE = 60_000;
/** The server's own idle limit, written out: the two must agree. */
const SERVER_LIMIT = 60 * MINUTE;

// ── The server ────────────────────────────────────────────────────────────

let cookie: string | null;
let live: Map<string, string>;
/** When each session was last used, as far as the server has been told. */
let used: Map<string, number>;
let issued: number;
let sent: { readonly route: string; readonly token: string | null }[];
/** Routes that find the access token expired, once. */
let expired: Set<string>;
/** Routes that currently cannot be reached. `*` is the whole server. */
let unreachable: Set<string>;
/** Routes whose request is swallowed: it neither arrives nor fails. */
let hung: Set<string>;
/** Routes that fail on the server, which clears the cookie all the same. */
let failing: Set<string>;
/** Routes whose answer waits until the test lets it go. */
let held: Map<string, (() => void)[]>;
/** The time to set up two-factor has run out: every refresh is refused (#404). */
let unenrolled: boolean;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refused = () => json({ message: 'Unauthorized', code: 'unauthorized' }, 401);
const lockedOut = () => json({ message: 'Locked', code: 'session_locked' }, 401);
const userOf = (token: string | null) => (token === null ? undefined : live.get(token));

function payload(session: string, user: string) {
  return {
    data: {
      user: {
        id: user,
        name: `Account ${user}`,
        email: `${user}@medora.test`,
        role: 'doctor',
        permissions: ['records.edit'],
      },
      accessToken: session,
      expiresIn: 900,
    },
  };
}

/** The answer, and what it does to the cookie once the browser has it. */
function answer(route: string, token: string | null, body: unknown): [Response, (() => void)?] {
  const asked = body as
    { email?: string; password?: string; otpToken?: string; secondsAgo?: number } | undefined;
  const open = (user: string): [Response, () => void] => {
    issued += 1;
    const session = `session-${String(issued)}`;
    live.set(session, user);
    used.set(session, Date.now());
    return [json(payload(session, user)), () => (cookie = session)];
  };
  const idle = Date.now() - (used.get(token ?? '') ?? Date.now()) >= SERVER_LIMIT;
  switch (route) {
    case 'POST /auth/login': {
      const user = (asked?.email ?? '').split('@')[0] ?? '';
      if (asked?.password !== PASSWORD) {
        return [json({ message: 'No', code: 'invalid_credentials' }, 401)];
      }
      return user.startsWith('otp-')
        ? [json({ data: { requiresOtp: true, otpToken: user } })]
        : open(user);
    }
    case 'POST /auth/otp/verify':
      return open(asked?.otpToken ?? '');
    case 'POST /auth/refresh': {
      const presented = cookie;
      const user = userOf(presented);
      if (presented === null || user === undefined) return [refused()];
      if (unenrolled) {
        live.delete(presented);
        return [json({ message: 'No', code: 'two_factor_required' }, 403), () => (cookie = null)];
      }
      return [json(payload(presented, user)), () => (cookie = presented)];
    }
    case 'POST /auth/logout':
      if (token?.startsWith('session-') !== true) return [refused()];
      live.delete(token);
      return [new Response(null, { status: 204 }), () => (cookie = null)];
    case 'POST /me/password/verify':
      if (userOf(token) === undefined) return [refused()];
      if (asked?.password !== PASSWORD) {
        return [json({ message: 'No', code: 'invalid_credentials' }, 401)];
      }
      used.set(token ?? '', Date.now());
      return [new Response(null, { status: 204 })];
    case 'POST /me/sessions/activity': {
      if (userOf(token) === undefined) return [refused()];
      if (idle) return [lockedOut()];
      const at = Date.now() - (asked?.secondsAgo ?? 0) * 1_000;
      used.set(token ?? '', Math.max(at, used.get(token ?? '') ?? 0));
      return [new Response(null, { status: 204 })];
    }
    default:
      if (userOf(token) === undefined) return [refused()];
      return [idle ? lockedOut() : json({ data: null })];
  }
}

function serve(url: URL, init: RequestInit): Promise<Response> {
  const route = `${init.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`;
  const authorization = (init.headers as Record<string, string>)['Authorization'];
  const token = authorization?.replace('Bearer ', '') ?? null;
  sent.push({ route, token });
  if (unreachable.has('*') || unreachable.has(route)) {
    return Promise.reject(new TypeError('Failed to fetch'));
  }
  if (hung.has(route)) {
    return new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    });
  }
  if (failing.has(route)) {
    cookie = null;
    return Promise.resolve(json({ message: 'Failed', code: 'internal_error' }, 500));
  }
  if (expired.delete(route)) return Promise.resolve(refused());
  const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  const [response, onReceived] = answer(route, token, body);
  return new Promise((resolve, reject) => {
    const deliver = () => {
      // A browser drops the answer to an aborted request, its cookie included.
      if (init.signal?.aborted === true) return;
      onReceived?.();
      resolve(response);
    };
    init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    const waiting = held.get(route);
    if (waiting === undefined) deliver();
    else waiting.push(deliver);
  });
}

const hold = (route: string) => held.set(route, []);

/** Stops holding a route; the returned function lets the held answers go. */
function unhold(route: string) {
  const waiting = held.get(route) ?? [];
  held.delete(route);
  return () =>
    act(async () => {
      waiting.forEach((deliver) => {
        deliver();
      });
      await vi.advanceTimersByTimeAsync(50);
    });
}

// ── The browser ───────────────────────────────────────────────────────────

type Listener = (event: Event) => void;
interface TabWindow {
  readonly listeners: Map<string, Set<Listener>>;
}

/** The tab whose code is running: what it registers and writes is its own. */
let current: TabWindow | null;
let tabs: Set<TabWindow>;
/** Set to make every use of storage fail, as it does where it is blocked. */
let storageBlocked: boolean;
let storageEvents: (readonly [TabWindow | null, string, string | null])[];

function deliverStorageEvent(writer: TabWindow | null, key: string, newValue: string | null) {
  const event = new StorageEvent('storage', { key, newValue });
  tabs.forEach((tab) => {
    if (tab === writer) return;
    current = tab;
    act(() => {
      [...(tab.listeners.get('storage') ?? [])].forEach((listener) => {
        listener(event);
      });
    });
    current = null;
  });
}

/** Storage events are tasks: they arrive after the code that wrote is done. */
function drainStorageEvents() {
  for (let next = storageEvents.shift(); next !== undefined; next = storageEvents.shift()) {
    deliverStorageEvent(...next);
  }
}

async function openTab() {
  vi.resetModules();
  const own: TabWindow = { listeners: new Map() };
  tabs.add(own);
  /** Starts something in this tab and gives it a moment, finished or not. */
  const start = async <T,>(operation: () => T | Promise<T>) => {
    current = own;
    let outcome!: Promise<T>;
    await act(async () => {
      outcome = (async () => operation())();
      outcome.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(50);
    });
    current = null;
    drainStorageEvents();
    return { outcome };
  };
  const run = async <T,>(operation: () => T | Promise<T>): Promise<T> =>
    (await start(operation)).outcome;

  const { AuthProvider, useAuth } = await import('@/app/providers/AuthProvider');
  const { apiClient } = await import('@/api/client');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
  const view = await run(() => renderHook(() => useAuth(), { wrapper }));

  return {
    client,
    api: apiClient,
    start,
    run,
    get auth() {
      return view.result.current;
    },
    signIn: (user: string) => run(() => view.result.current.login(`${user}@medora.test`, PASSWORD)),
    signOut: () => run(() => view.result.current.logout()),
    lock: () => run(() => view.result.current.lock()),
    unlock: (password = PASSWORD) => run(() => view.result.current.unlock(password)),
    type: () =>
      run(() => {
        own.listeners.get('keydown')?.forEach((listener) => {
          listener(new KeyboardEvent('keydown', { key: 'a' }));
        });
      }),
    /** An input event with no key: the wheel, or the page moving. */
    fire: (type: string) =>
      run(() => {
        own.listeners.get(type)?.forEach((listener) => {
          listener(new Event(type));
        });
      }),
    close: () => {
      view.unmount();
      tabs.delete(own);
    },
  };
}

type Tab = Awaited<ReturnType<typeof openTab>>;

function reload(tab: Tab): Promise<Tab> {
  tab.close();
  return openTab();
}

async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  drainStorageEvents();
}

const routesSince = (from: number) => sent.slice(from).map(({ route }) => route);
const mark = (state: string, userId: string) => JSON.stringify({ state, userId });

beforeEach(() => {
  vi.useFakeTimers();
  // The live adapters, in each tab's own copy of the modules.
  vi.stubEnv('VITE_ENABLE_MOCKS', 'false');
  window.localStorage.clear();
  window.sessionStorage.clear();
  cookie = null;
  live = new Map();
  used = new Map();
  issued = 0;
  sent = [];
  unreachable = new Set();
  hung = new Set();
  expired = new Set();
  failing = new Set();
  held = new Map();
  unenrolled = false;
  current = null;
  tabs = new Set();
  storageEvents = [];
  storageBlocked = false;
  vi.stubGlobal('fetch', vi.fn(serve));

  const PER_TAB = ['storage', 'mousedown', 'keydown', 'wheel', 'scroll', 'touchstart', 'focus'];
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: unknown, options?: unknown) => {
      if (current === null || !PER_TAB.includes(type)) {
        add(type, listener as Listener, options as AddEventListenerOptions);
        return;
      }
      const own = current.listeners.get(type) ?? new Set();
      own.add(listener as Listener);
      current.listeners.set(type, own);
    },
  );
  vi.spyOn(window, 'removeEventListener').mockImplementation(
    (type: string, listener: unknown, options?: unknown) => {
      tabs.forEach((tab) => tab.listeners.get(type)?.delete(listener as Listener));
      remove(type, listener as Listener, options as EventListenerOptions);
    },
  );

  const real = {
    get: Object.getOwnPropertyDescriptor(Storage.prototype, 'getItem')?.value as (
      this: Storage,
      key: string,
    ) => string | null,
    set: Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')?.value as (
      this: Storage,
      key: string,
      value: string,
    ) => void,
    remove: Object.getOwnPropertyDescriptor(Storage.prototype, 'removeItem')?.value as (
      this: Storage,
      key: string,
    ) => void,
  };
  const write = (storage: Storage, key: string, change: () => void) => {
    if (storageBlocked) throw new DOMException('Denied', 'SecurityError');
    const before = real.get.call(storage, key);
    change();
    const after = real.get.call(storage, key);
    if (storage === window.localStorage && after !== before) {
      storageEvents.push([current, key, after]);
    }
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (storageBlocked) throw new DOMException('Denied', 'SecurityError');
    return real.get.call(this, key);
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    write(this, key, () => real.set.call(this, key, value));
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
    write(this, key, () => real.remove.call(this, key));
  });
});

afterEach(() => {
  tabs.clear();
  storageBlocked = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// ── The lock ──────────────────────────────────────────────────────────────

describe('the lock across a reload', () => {
  it('comes back locked, having asked only who the session belongs to', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.lock();
    const before = sent.length;

    const again = await reload(tab);

    expect(again.auth.status).toBe('locked');
    expect(again.auth.user?.id).toBe('dr-a');
    expect(routesSince(before)).toEqual(['POST /auth/refresh']);
  });

  it('comes back locked in a new tab, and after a restart that keeps only localStorage', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.lock();
    expect((await openTab()).auth.status).toBe('locked');

    tab.close();
    window.sessionStorage.clear();
    expect((await openTab()).auth.status).toBe('locked');
  });

  it('is still locked at the first start that reaches the server after one that did not', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.lock();
    unreachable.add('*');
    const offline = await reload(tab);
    expect(offline.auth.status).toBe('unauthenticated');

    unreachable.clear();
    expect((await reload(offline)).auth.status).toBe('locked');
  });

  it('needs the right password, and stays open across a reload once it was given', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.lock();
    const again = await reload(tab);

    await expect(again.unlock('wrong')).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(again.auth.status).toBe('locked');
    await again.unlock();
    expect(again.auth.status).toBe('authenticated');

    expect((await reload(again)).auth.status).toBe('authenticated');
  });

  it.each(['dr-a', 'dr-b'])('is ended by a sign-in as %s', async (next) => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.lock();
    const again = await reload(tab);
    await again.signIn(next);
    expect(again.auth.status).toBe('authenticated');

    const reloaded = await reload(again);
    expect(reloaded.auth.status).toBe('authenticated');
    expect(reloaded.auth.user?.id).toBe(next);
  });

  it('does not lock an account when another account left it behind', async () => {
    const tab = await openTab();
    await tab.signIn('dr-b');
    window.localStorage.setItem(STATE_KEY, mark('locked', 'dr-a'));

    expect((await reload(tab)).auth.status).toBe('authenticated');
  });

  it('ignores a stored value it cannot read', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    for (const value of ['{', 'null', '7', '{"state":"locked"}', '{"state":"x","userId":"dr-a"}']) {
      window.localStorage.setItem(STATE_KEY, value);
      const again = await openTab();
      expect(again.auth.status).toBe('authenticated');
      again.close();
    }
  });
});

describe('opening the app after the browser was left idle', () => {
  const IDLE = sessionPolicy.idleLockMs;

  it.each([
    ['locks a session that was left open', IDLE + MINUTE, 'locked'],
    ['opens one that was in use until shortly before', IDLE - MINUTE, 'authenticated'],
  ])('%s', async (_name, away, status) => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    tab.close();
    await pass(away);
    window.sessionStorage.clear();
    const again = await openTab();
    expect(again.auth.status).toBe(status);

    // A lock made at the start is as good as any other.
    if (status === 'authenticated') return;
    const other = await openTab();
    expect(other.auth.status).toBe('locked');
    await again.unlock();
    expect((await reload(again)).auth.status).toBe('authenticated');
  });

  it('does not open a tab left on its lock screen after the unlocked one is closed', async () => {
    const used = await openTab();
    await used.signIn('dr-a');
    const left = await openTab();
    await used.lock();
    await used.unlock();
    used.close();
    await pass(3 * 60 * MINUTE);

    expect(left.auth.status).toBe('locked');
    expect((await reload(left)).auth.status).toBe('locked');
  });

  it.each([null, String(Date.now() + 10 * 365 * 24 * 60 * MINUTE)])(
    'locks where the last activity (%s) says nothing',
    async (value) => {
      const tab = await openTab();
      await tab.signIn('dr-a');
      tab.close();
      if (value === null) window.localStorage.removeItem('medora.last-activity');
      else window.localStorage.setItem('medora.last-activity', value);
      expect((await openTab()).auth.status).toBe('locked');
    },
  );

  it('does not lock an account that has just signed in', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.signOut();
    await pass(3 * IDLE);
    await tab.signIn('dr-b');
    expect((await reload(tab)).auth.status).toBe('authenticated');
  });
});

describe('the 60-minute limit', () => {
  const ACTIVITY = 'POST /me/sessions/activity';
  const read = (tab: Tab) => tab.run(() => tab.api.get('/patients'));

  it('is the server’s', () => {
    expect(sessionPolicy.idleLockMs).toBe(SERVER_LIMIT);
  });

  it('locks at 60 minutes unused, and not before', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await pass(59 * MINUTE);
    expect(tab.auth.status).toBe('authenticated');
    await pass(MINUTE);
    expect(tab.auth.status).toBe('locked');
    await tab.unlock();
    await expect(read(tab)).resolves.toBeDefined();
  });

  it('warns in the last minute, until somebody uses the session', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await pass(59 * MINUTE - 1_000);
    expect(tab.auth.lockingSoon).toBe(false);
    await pass(1_000);
    expect(tab.auth.lockingSoon).toBe(true);

    await tab.type();
    expect(tab.auth.lockingSoon).toBe(false);
    await pass(59 * MINUTE);
    expect(tab.auth.lockingSoon).toBe(true);
    await pass(MINUTE);
    expect(tab.auth.status).toBe('locked');
    expect(tab.auth.lockingSoon).toBe(false);
  });

  it('takes the warning away in every tab when one of them is used', async () => {
    const used = await openTab();
    const idle = await openTab();
    await used.signIn('dr-a');
    await idle.signIn('dr-a');
    await pass(59 * MINUTE + 1_000);
    expect(idle.auth.lockingSoon).toBe(true);
    await used.type();
    await pass(1_000);
    expect(idle.auth.lockingSoon).toBe(false);
    // An hour from that use, not from this tab's own last one.
    await pass(MINUTE);
    expect(idle.auth.status).toBe('authenticated');
  });

  it('does not count polling, and tells the server of nothing', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    const from = sent.length;
    for (let minute = 0; minute < 59; minute += 1) {
      await pass(MINUTE);
      await read(tab);
    }
    expect(routesSince(from)).not.toContain(ACTIVITY);
    await pass(MINUTE);
    expect(tab.auth.status).toBe('locked');
  });

  it('keeps a session in use open on both sides, telling the server about once a minute', async () => {
    const tab = await openTab();
    const idle = await openTab();
    await tab.signIn('dr-a');
    await idle.signIn('dr-a');
    const from = sent.length;
    for (let spent = 0; spent < 150 * 60; spent += 20) {
      await pass(20_000);
      await tab.type();
    }
    expect(tab.auth.status).toBe('authenticated');
    expect(idle.auth.status).toBe('authenticated');
    const told = routesSince(from).filter((route) => route === ACTIVITY).length;
    expect(told).toBeGreaterThan(100);
    expect(told).toBeLessThanOrEqual(151);
  });

  it('goes on counting through a reload', async () => {
    let tab = await openTab();
    await tab.signIn('dr-a');
    await pass(40 * MINUTE);
    tab = await reload(tab);
    expect(tab.auth.status).toBe('authenticated');
    await pass(19 * MINUTE);
    expect(tab.auth.status).toBe('authenticated');
    await pass(MINUTE);
    expect(tab.auth.status).toBe('locked');
    expect((await reload(tab)).auth.status).toBe('locked');
  });

  it('counts the wheel, and not a scroll nobody made', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await pass(50 * MINUTE);
    await tab.fire('wheel');
    await pass(50 * MINUTE);
    await tab.fire('scroll');
    expect(tab.auth.status).toBe('authenticated');
    await pass(10 * MINUTE);
    expect(tab.auth.status).toBe('locked');
  });

  it('locks when the server says so, without a refresh, and opens on the password', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    unreachable.add(ACTIVITY);
    for (let minute = 0; minute < 61; minute += 1) {
      await pass(MINUTE);
      await tab.type();
    }
    unreachable.clear();
    expect(tab.auth.status).toBe('authenticated');
    const from = sent.length;

    await expect(read(tab)).rejects.toMatchObject({ code: 'session_locked' });

    expect(tab.auth.status).toBe('locked');
    expect(routesSince(from)).not.toContain('POST /auth/refresh');
    await tab.unlock();
    expect(tab.auth.status).toBe('authenticated');
    await expect(read(tab)).resolves.toBeDefined();
  });

  it('tells the server at once of use that follows a reload near the limit', async () => {
    let tab = await openTab();
    await tab.signIn('dr-a');
    await pass(59 * MINUTE + 40_000);
    tab = await reload(tab);
    await pass(10_000);
    const from = sent.length;
    await tab.type();
    expect(routesSince(from)).toContain(ACTIVITY);
    await pass(MINUTE);
    await expect(read(tab)).resolves.toBeDefined();
    expect(tab.auth.status).toBe('authenticated');
  });

  it('a tab the server refuses does not lock one that is in use', async () => {
    const idle = await openTab();
    await idle.signIn('dr-a');
    const tab = await openTab();
    used.set('session-1', Date.now() - SERVER_LIMIT);
    await expect(read(idle)).rejects.toMatchObject({ code: 'session_locked' });
    drainStorageEvents();
    expect(idle.auth.status).toBe('locked');
    expect(tab.auth.status).toBe('authenticated');
    // The server decides for each: unused as well, this one is refused too.
    await expect(read(tab)).rejects.toMatchObject({ code: 'session_locked' });
    expect(tab.auth.status).toBe('locked');
  });

  it('locks within a minute of waking, whatever the browser announces', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    unreachable.add('*');
    sleep(2 * SERVER_LIMIT);
    await pass(MINUTE);
    expect(tab.auth.status).toBe('locked');
  });

  /** The computer sleeps: the time of day moves on, the timers do not. */
  const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it.each(['keydown', 'wheel', 'focus'])('locks on waking, before a %s counts', async (event) => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    unreachable.add('*');
    sleep(9 * SERVER_LIMIT);
    expect(tab.auth.status).toBe('authenticated');
    const from = sent.length;
    await tab.fire(event);
    expect(tab.auth.status).toBe('locked');
    expect(sent).toHaveLength(from);
  });

  it('wakes open when another tab was used meanwhile', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    sleep(2 * SERVER_LIMIT);
    window.localStorage.setItem('medora.last-activity', String(Date.now() - MINUTE));
    await tab.fire('focus');
    expect(tab.auth.status).toBe('authenticated');
  });

  it.each([
    ['storage was cleared', () => window.localStorage.clear()],
    ['the clock was set back', () => vi.setSystemTime(Date.now() - 10 * MINUTE)],
  ])('a reload after %s does not tell the server of use', async (_what, change) => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    change();
    const from = sent.length;
    const again = await reload(tab);
    await pass(5 * MINUTE);
    expect(again.auth.status).toBe('authenticated');
    expect(routesSince(from)).not.toContain(ACTIVITY);
    await again.type();
    expect(routesSince(from)).toContain(ACTIVITY);
  });

  it('a tab already locked does not lock one that has been opened since', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    const other = await openTab();
    used.set('session-1', Date.now() - SERVER_LIMIT);
    hold('GET /patients');
    await other.start(() => other.api.get('/patients'));
    await tab.lock();
    await tab.unlock();
    await unhold('GET /patients')();
    drainStorageEvents();
    expect(other.auth.status).toBe('locked');
    expect(tab.auth.status).toBe('authenticated');
  });

  it('unlocks with an access token that has run out meanwhile', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await pass(SERVER_LIMIT);
    expired.add('POST /me/password/verify');
    await tab.unlock();
    expect(tab.auth.status).toBe('authenticated');
    expect(sent.map(({ route }) => route)).toContain('POST /auth/refresh');
    await expect(read(tab)).resolves.toBeDefined();
  });

  it('is not locked again by an answer from before the unlock', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    used.set('session-1', Date.now() - SERVER_LIMIT);
    hold('GET /patients');
    const late = await tab.start(() => tab.api.get('/patients'));
    await tab.lock();
    await tab.unlock();
    await unhold('GET /patients')();
    await late.outcome.catch(() => undefined);
    expect(tab.auth.status).toBe('authenticated');
  });

  it('leaves another account’s session alone', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    hold('GET /patients');
    used.set('session-1', Date.now() - SERVER_LIMIT);
    // Its answer reaches nobody: the session it was for is over.
    await tab.start(() => tab.api.get('/patients'));
    await tab.signOut();
    await tab.signIn('dr-b');
    await unhold('GET /patients')();
    expect(tab.auth.status).toBe('authenticated');
    expect(tab.auth.user?.id).toBe('dr-b');
  });
});

describe('with the clock set back while the app is open', () => {
  async function twoTabsAnHourBack() {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    return { first, second };
  }

  it('a lock and a sign-out still reach the other tab', async () => {
    const { first, second } = await twoTabsAnHourBack();
    await second.lock();
    expect(first.auth.status).toBe('locked');
    await second.signOut();
    expect(first.auth.status).toBe('unauthenticated');
  });

  it('another account signing in still ends the first one’s tab', async () => {
    const { first, second } = await twoTabsAnHourBack();
    await second.signIn('dr-b');
    expect(first.auth.status).toBe('unauthenticated');
    expect(second.auth.user?.id).toBe('dr-b');
  });

  it('the idle lock still falls on time, and spares a tab in use', async () => {
    const { first, second } = await twoTabsAnHourBack();
    for (let spent = 0; spent < sessionPolicy.idleLockMs * 2; spent += MINUTE) {
      await pass(MINUTE);
      await second.type();
    }
    expect(first.auth.status).toBe('authenticated');
    expect(second.auth.status).toBe('authenticated');

    await pass(sessionPolicy.idleLockMs + MINUTE);
    expect(first.auth.status).toBe('locked');
    expect(second.auth.status).toBe('locked');
  });
});

describe('the lock across tabs', () => {
  it('reaches the other tabs, and empties what they had cached', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    second.client.setQueryData(CACHED, ['Synthetic Patient A']);

    await first.lock();

    expect(second.auth.status).toBe('locked');
    expect(second.client.getQueryData(CACHED)).toBeUndefined();
  });

  it('once lifted in one tab, is lifted in the others by the password or a reload', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    const third = await openTab();
    await first.lock();
    await first.unlock();

    // Each tab was left on its own lock screen, and stays there until used.
    expect(second.auth.status).toBe('locked');
    await second.unlock();
    expect(second.auth.status).toBe('authenticated');
    expect((await reload(third)).auth.status).toBe('authenticated');
    expect(first.auth.status).toBe('authenticated');
  });

  it('does not lock a tab again when word of a lifted lock arrives late', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    await first.lock();
    const locked = window.localStorage.getItem(STATE_KEY);
    await first.unlock();
    await second.unlock();

    deliverStorageEvent(null, STATE_KEY, locked);

    expect(first.auth.status).toBe('authenticated');
    expect(second.auth.status).toBe('authenticated');
  });
});

describe('the idle lock with several tabs', () => {
  it('does not lock while one tab is used, however long the others sit idle', async () => {
    const working = await openTab();
    await working.signIn('dr-a');
    const idle = await openTab();

    // Three times the idle limit, with a keystroke a minute in one tab only.
    for (let spent = 0; spent < sessionPolicy.idleLockMs * 3; spent += MINUTE) {
      await pass(MINUTE);
      await working.type();
    }

    expect(working.auth.status).toBe('authenticated');
    expect(idle.auth.status).toBe('authenticated');
    expect((await reload(working)).auth.status).toBe('authenticated');
  });

  it('does not lock when an idle tab’s timer runs late, past its deadline', async () => {
    const working = await openTab();
    await working.signIn('dr-a');
    const idle = await openTab();
    await pass(sessionPolicy.idleLockMs - MINUTE);
    await working.type();

    // A throttled tab sleeps through its deadline, then runs whatever is due.
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    await pass(MINUTE);

    expect(idle.auth.status).toBe('authenticated');
    expect(working.auth.status).toBe('authenticated');
  });

  it('locks every tab once all of them have been idle for the limit', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    await pass(sessionPolicy.idleLockMs / 2);
    await second.type();
    await pass(sessionPolicy.idleLockMs - MINUTE);
    expect(first.auth.status).toBe('authenticated');

    await pass(2 * MINUTE);

    expect(first.auth.status).toBe('locked');
    expect(second.auth.status).toBe('locked');
    expect((await reload(first)).auth.status).toBe('locked');
  });
});

// ── The sign-out ──────────────────────────────────────────────────────────

describe('a sign-out', () => {
  it('empties the tab at once, before the server has answered', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    tab.client.setQueryData(CACHED, ['Synthetic Patient A']);
    hold('POST /auth/logout');

    await tab.start(() => tab.auth.logout());

    expect(tab.auth.status).toBe('unauthenticated');
    expect(tab.auth.user).toBeNull();
    expect(tab.client.getQueryCache().getAll()).toHaveLength(0);
    // The ended session's own credential is what ends it on the server.
    expect(sent.at(-1)).toEqual({ route: 'POST /auth/logout', token: 'session-1' });
    expect(live.size).toBe(0);
  });

  it('leaves nothing behind once the server has confirmed it', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    await tab.signOut();

    expect(tab.auth.signOutUnconfirmed).toBe(false);
    expect(window.localStorage.getItem(STATE_KEY)).toBeNull();
    expect((await reload(tab)).auth.status).toBe('unauthenticated');
  });

  it('is finished with the cookie when the access token has expired', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    tab.api.setAccessToken('an-expired-token');

    await tab.signOut();

    expect(live.size).toBe(0);
    expect(tab.auth.signOutUnconfirmed).toBe(false);
  });

  it('reaches the other tabs, as a sign-out and not as an ended session', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    second.client.setQueryData(CACHED, ['Synthetic Patient A']);

    await first.signOut();

    expect(second.auth.status).toBe('unauthenticated');
    expect(second.client.getQueryCache().getAll()).toHaveLength(0);
    expect(second.auth.signedOut).toBe(true);
    expect(second.auth.sessionEnded).toBe(false);
  });

  it('reaches a tab that is still starting', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    hold('POST /auth/refresh');
    const second = await openTab();
    expect(second.auth.status).toBe('booting');

    await first.signOut();
    await unhold('POST /auth/refresh')();

    expect(second.auth.status).toBe('unauthenticated');
  });

  it('is not undone by a tab that had its answer before it heard of the sign-out', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    hold('POST /auth/refresh');
    const second = await openTab();
    unreachable.add('POST /auth/logout');
    // Recorded, but the event has yet to arrive when the answer does.
    window.localStorage.setItem(STATE_KEY, mark('signed-out', 'dr-a'));
    storageEvents = [];
    await unhold('POST /auth/refresh')();

    expect(second.auth.status).toBe('unauthenticated');
    expect(JSON.parse(window.localStorage.getItem(STATE_KEY) ?? 'null')).toMatchObject({
      state: 'signed-out',
    });
    expect(second.auth.signOutUnconfirmed).toBe(true);
    unreachable.clear();
    await pass(MINUTE);
    expect(live.size).toBe(0);
  });

  it('reaches a locked tab', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    await first.lock();
    await first.signOut();

    expect(second.auth.status).toBe('unauthenticated');
  });

  it.each(['dr-a', 'dr-b'])(
    'does not end a later session of %s when word of it arrives late',
    async (next) => {
      const tab = await openTab();
      await tab.signIn('dr-a');
      await pass(1_000);
      await tab.signIn(next);

      deliverStorageEvent(null, STATE_KEY, mark('signed-out', 'dr-a'));

      expect(tab.auth.status).toBe('authenticated');
      expect(tab.auth.user?.id).toBe(next);
    },
  );
});

describe('a sign-out the server did not confirm', () => {
  async function signedOutOffline() {
    const tab = await openTab();
    await tab.signIn('dr-a');
    unreachable.add('*');
    await tab.signOut();
    expect(tab.auth.status).toBe('unauthenticated');
    return tab;
  }

  it('is said, and neither a reload nor a restart signs the user back in', async () => {
    const tab = await signedOutOffline();
    expect(tab.auth.signOutUnconfirmed).toBe(true);

    const again = await reload(tab);
    expect(again.auth.status).toBe('unauthenticated');
    expect(again.auth.signOutUnconfirmed).toBe(true);

    window.sessionStorage.clear();
    unreachable.clear();
    const later = await reload(again);
    expect(later.auth.status).toBe('unauthenticated');
    expect(later.auth.user).toBeNull();
    // This start could reach the server, so it finished the sign-out.
    expect(live.size).toBe(0);
    expect(later.auth.signOutUnconfirmed).toBe(false);
    expect((await reload(later)).auth.status).toBe('unauthenticated');
  });

  it.each(['when the browser is back online', 'on its own'])('is retried %s', async (how) => {
    const tab = await signedOutOffline();
    await pass(MINUTE);
    expect(tab.auth.signOutUnconfirmed).toBe(true);

    unreachable.clear();
    if (how === 'on its own') await pass(MINUTE);
    else {
      window.dispatchEvent(new Event('online'));
      await pass(50);
    }

    expect(live.size).toBe(0);
    expect(tab.auth.signOutUnconfirmed).toBe(false);
    const settled = sent.length;
    await pass(10 * MINUTE);
    expect(sent).toHaveLength(settled);
  });

  it.each(['dr-a', 'dr-b'])(
    'is settled by the next sign-in, and no retry touches the session of %s',
    async (next) => {
      const tab = await signedOutOffline();
      const other = await openTab();
      expect(other.auth.signOutUnconfirmed).toBe(true);
      unreachable.clear();

      await tab.signIn(next);
      expect(tab.auth.signOutUnconfirmed).toBe(false);
      expect(other.auth.signOutUnconfirmed).toBe(false);
      const session = cookie;
      window.dispatchEvent(new Event('online'));
      await pass(5 * MINUTE);

      expect(userOf(session)).toBe(next);
      expect(cookie).toBe(session);
      expect((await reload(tab)).auth.user?.id).toBe(next);
    },
  );

  it('leaves alone a session signed in while a retry was under way', async () => {
    const tab = await signedOutOffline();
    unreachable.clear();
    hold('POST /auth/refresh');
    window.dispatchEvent(new Event('online'));
    await pass(50);
    const signingIn = await tab.start(() => tab.auth.login('dr-a@medora.test', PASSWORD));
    await unhold('POST /auth/refresh')();
    await signingIn.outcome;
    await pass(MINUTE);

    expect(tab.auth.status).toBe('authenticated');
    expect(userOf(cookie)).toBe('dr-a');
    expect((await reload(tab)).auth.status).toBe('authenticated');
  });

  it('leaves alone the cookie of an account signed in from another tab during a retry', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    const other = await openTab();
    failing.add('POST /auth/logout');
    await tab.signOut();
    failing.clear();
    hold('POST /auth/refresh');
    window.dispatchEvent(new Event('online'));
    await pass(50);
    await other.signIn('dr-b');
    await unhold('POST /auth/refresh')();
    await pass(MINUTE);

    expect(userOf(cookie)).toBe('dr-b');
    expect((await reload(other)).auth.user?.id).toBe('dr-b');
  });

  it('gives way to an account the browser has been signed in to since', async () => {
    const tab = await openTab();
    await tab.signIn('dr-b');
    window.localStorage.setItem(STATE_KEY, mark('signed-out', 'dr-a'));

    const again = await reload(tab);
    await pass(50);

    expect(live.size).toBe(1);
    expect(again.auth.status).toBe('authenticated');
    expect(again.auth.user?.id).toBe('dr-b');
  });

  it('holds from the first moment while the request hangs, and is said once it gives up', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    hung.add('POST /auth/logout');
    await tab.signOut();
    expect(tab.auth.status).toBe('unauthenticated');

    // Closed and opened again before the request had failed.
    const again = await reload(tab);
    expect(again.auth.status).toBe('unauthenticated');
    await pass(MINUTE);
    expect(again.auth.status).toBe('unauthenticated');
    expect(again.auth.signOutUnconfirmed).toBe(true);

    hung.clear();
    await pass(MINUTE);
    expect(live.size).toBe(0);
    expect(again.auth.signOutUnconfirmed).toBe(false);
  });

  it('is not taken for complete when the server failed but cleared the cookie', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    failing.add('POST /auth/logout');
    await tab.signOut();
    await pass(MINUTE);
    expect(live.size).toBe(1);
    expect(tab.auth.signOutUnconfirmed).toBe(true);

    failing.clear();
    await pass(MINUTE);
    expect(live.size).toBe(0);
    expect(tab.auth.signOutUnconfirmed).toBe(false);
  });

  it('lets a sign-in through when an answer stalls half-way', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    hung.add('POST /auth/logout');
    const fetchNow = fetch;
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) =>
      url.pathname.endsWith('/auth/logout')
        ? Promise.resolve(new Response(new ReadableStream(), { status: 200 }))
        : fetchNow(url, init),
    );
    await tab.start(() => tab.auth.logout());
    const signingIn = await tab.start(() => tab.auth.login('dr-b@medora.test', PASSWORD));
    await pass(31_000);
    await signingIn.outcome;
    expect(tab.auth.user?.id).toBe('dr-b');
  });

  it('delays the next sign-in by no more than its own time limit', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    hung.add('POST /auth/logout');
    await tab.signOut();

    const signingIn = await tab.start(() => tab.auth.login('dr-b@medora.test', PASSWORD));
    await pass(10_000);
    await signingIn.outcome;

    expect(tab.auth.user?.id).toBe('dr-b');
    expect(tab.auth.signOutUnconfirmed).toBe(false);
    expect(userOf(cookie)).toBe('dr-b');
  });

  it('outlasts a wrong password, and is settled by a second factor', async () => {
    const tab = await signedOutOffline();
    unreachable.clear();
    unreachable.add('POST /auth/refresh');
    await expect(tab.run(() => tab.auth.login('dr-a@medora.test', 'wrong'))).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
    expect(tab.auth.signOutUnconfirmed).toBe(true);

    await expect(tab.signIn('otp-dr')).rejects.toMatchObject({ code: 'otp_required' });
    await tab.run(() => tab.auth.verifyOtp('123456'));
    unreachable.clear();

    expect(tab.auth.signOutUnconfirmed).toBe(false);
    expect((await reload(tab)).auth.user?.id).toBe('otp-dr');
  });
});

// ── Whose answer it is ────────────────────────────────────────────────────

/** #404: the server ends a staff session once the time to enrol has run out. */
describe('a refresh refused for want of two-factor', () => {
  it('ends the session here too, says so, and leaves nothing to come back to', async () => {
    const tab = await openTab();
    await tab.signIn('dr-a');
    tab.client.setQueryData(CACHED, ['Synthetic Patient A']);
    unenrolled = true;
    expired.add('GET /patients');
    void tab.api.get('/patients').catch(() => undefined);
    await pass(50);

    expect(tab.auth.status).toBe('unauthenticated');
    expect(tab.auth.sessionEnded).toBe(true);
    expect(tab.client.getQueryData(CACHED)).toBeUndefined();
    expect((await reload(tab)).auth.status).toBe('unauthenticated');
  });
});

describe('a token refresh that outlives its session', () => {
  it.each(['granted', 'refused'])(
    'neither replaces nor ends the next account’s session when %s',
    async (how) => {
      const tab = await openTab();
      await tab.signIn('dr-a');
      hold('POST /auth/refresh');
      if (how === 'granted') tab.api.setAccessToken('an-expired-token');
      else live.clear();
      void tab.api.get('/patients').catch(() => undefined);
      await pass(50);
      expect(sent.at(-1)?.route).toBe('POST /auth/refresh');
      const letGo = unhold('POST /auth/refresh');

      await tab.signOut();
      await tab.signIn('dr-b');
      await letGo();

      expect(tab.auth.status).toBe('authenticated');
      expect(tab.auth.user?.id).toBe('dr-b');
      await tab.run(() => tab.api.get('/patients'));
      expect(userOf(sent.at(-1)?.token ?? null)).toBe('dr-b');
      expect((await reload(tab)).auth.user?.id).toBe('dr-b');
    },
  );

  it('does not undo a sign-in made while the page was still starting', async () => {
    const first = await openTab();
    await first.signIn('dr-a');
    first.close();
    hold('POST /auth/refresh');
    const tab = await openTab();
    const letGo = unhold('POST /auth/refresh');
    await tab.signIn('dr-b');
    await letGo();

    expect(tab.auth.user?.id).toBe('dr-b');
    expect(tab.auth.status).toBe('authenticated');
  });
});

describe('another account signing in from a second tab', () => {
  it('ends the first account’s tab, and is not undone by it', async () => {
    const first = await openTab();
    const second = await openTab();
    await first.signIn('dr-a');
    first.client.setQueryData(CACHED, ['Synthetic Patient A']);

    await second.signIn('dr-b');

    expect(first.auth.status).toBe('unauthenticated');
    expect(first.auth.sessionEnded).toBe(true);
    expect(first.client.getQueryCache().getAll()).toHaveLength(0);
    expect(second.auth.user?.id).toBe('dr-b');
    expect((await reload(second)).auth.user?.id).toBe('dr-b');
  });
});

describe('where the browser has Web Locks', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'locks');
  });
  const provide = (request: (name: string, run: () => Promise<unknown>) => Promise<unknown>) =>
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });

  it('a sign-in waits for a sign-out still on its way in another tab', async () => {
    let turn: Promise<unknown> = Promise.resolve();
    provide((_name, run) => {
      const mine = turn.then(run);
      turn = mine.catch(() => undefined);
      return mine;
    });
    const first = await openTab();
    await first.signIn('dr-a');
    const second = await openTab();
    hold('POST /auth/logout');
    await first.signOut();
    const letGo = unhold('POST /auth/logout');

    const signingIn = await second.start(() => second.auth.login('dr-b@medora.test', PASSWORD));
    expect(sent.at(-1)?.route).toBe('POST /auth/logout');
    await letGo();
    await signingIn.outcome;

    expect(userOf(cookie)).toBe('dr-b');
    expect((await reload(second)).auth.user?.id).toBe('dr-b');
  });

  it.each(['dr-a', 'dr-b'])(
    'a retry between the sign-in of %s and the release of the lock leaves it alone',
    async (user) => {
      let turn: Promise<unknown> = Promise.resolve();
      provide((_name, run) => {
        const mine = turn
          .then(run)
          .then(() => new Promise((released) => setTimeout(released, 200)));
        turn = mine;
        return mine;
      });
      const tab = await openTab();
      const first = await tab.start(() => tab.auth.login('dr-a@medora.test', PASSWORD));
      await pass(MINUTE / 60);
      await first.outcome;
      unreachable.add('*');
      await tab.signOut();
      await pass(MINUTE / 60);
      unreachable.clear();

      const signingIn = await tab.start(() => tab.auth.login(`${user}@medora.test`, PASSWORD));
      expect(tab.auth.status).toBe('unauthenticated');
      const from = sent.length;
      window.dispatchEvent(new Event('online'));
      await pass(MINUTE);
      await signingIn.outcome;

      expect(routesSince(from)).not.toContain('POST /auth/logout');
      expect(tab.auth.status).toBe('authenticated');
      expect(userOf(cookie)).toBe(user);
      expect((await reload(tab)).auth.user?.id).toBe(user);
    },
  );

  it('signs in and out all the same when the browser refuses the lock', async () => {
    provide(() => Promise.reject(new DOMException('Denied', 'SecurityError')));
    const tab = await openTab();
    await tab.signIn('dr-a');
    expect(tab.auth.status).toBe('authenticated');
    await tab.signOut();
    expect(live.size).toBe(0);
  });
});

describe('with browser storage unavailable', () => {
  it('signs in, locks, unlocks and signs out as before', async () => {
    storageBlocked = true;
    const tab = await openTab();
    await tab.signIn('dr-a');
    expect(tab.auth.status).toBe('authenticated');
    await tab.lock();
    expect(tab.auth.status).toBe('locked');
    await tab.unlock();
    expect(tab.auth.status).toBe('authenticated');
    await pass(sessionPolicy.idleLockMs + 1_000);
    expect(tab.auth.status).toBe('locked');
    await tab.signOut();
    expect(tab.auth.status).toBe('unauthenticated');
    expect(live.size).toBe(0);
  });

  it('still says, and retries, a sign-out the server did not confirm', async () => {
    storageBlocked = true;
    const tab = await openTab();
    await tab.signIn('dr-a');
    unreachable.add('*');
    await tab.signOut();
    expect(tab.auth.signOutUnconfirmed).toBe(true);

    unreachable.clear();
    await pass(MINUTE);
    expect(live.size).toBe(0);
    expect(tab.auth.signOutUnconfirmed).toBe(false);
  });
});
