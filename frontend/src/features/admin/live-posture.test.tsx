import type { ComponentType, ReactElement, ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { clinicOperationsApi } from '@/features/shared-domain/clinic-operations/store';
import { adminNavigation } from '@/layouts';
import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { adminRoutes, clinicOperationsLoaders } from './routes';
import { AdminSettingsSection } from './sections/settings/AdminSettingsSection';
import { useAdminSearchIndex } from './useAdminSearchIndex';

/**
 * The administration area in a live build (FE-10.10).
 *
 * Every seam in this file selects its HTTP side, as a live build does. The
 * claim is the FE-10 §18 posture for the admin area: a section the API does
 * not serve says "Not connected yet" rather than rendering its seeded demo
 * store — fictional patients, staff and settings next to a real sign-in —
 * while the sections FE-10.10 connected load their real screens.
 */

vi.mock('@/api/seam', () => ({
  selectService: <T,>(implementations: { readonly mock: T; readonly http: T }) =>
    implementations.http,
  selectImplementation: <T,>(_: boolean, implementations: { readonly mock: T; readonly http: T }) =>
    implementations.http,
}));

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', email: 'admin@medora.health' } }),
  useCan: () => () => true,
  useToast: () => ({ toast: () => undefined }),
}));

beforeAll(() => {
  vi.stubGlobal(
    'Request',
    class {
      readonly url: string;
      readonly signal: AbortSignal | undefined;
      constructor(url: string, init?: { signal?: AbortSignal }) {
        this.url = url;
        this.signal = init?.signal;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'Request',
    class {
      readonly url: string;
      constructor(url: string) {
        this.url = url;
      }
    },
  );
});

/** A route object's own path, or `index` for the area's landing route. */
function findRoute(path: string): RouteObject {
  const route = adminRoutes.find((entry) => (path === 'index' ? entry.index : entry.path === path));
  if (route === undefined) throw new Error(`no admin route ${path}`);
  return route;
}

async function componentOf(route: RouteObject): Promise<ComponentType> {
  if (typeof route.lazy !== 'function') throw new Error('route is not lazy');
  const loaded = (await route.lazy()) as { Component?: ComponentType };
  if (loaded.Component === undefined) throw new Error('route has no Component');
  return loaded.Component;
}

function renderAt(element: React.ReactNode, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const router = createMemoryRouter(
    [
      { path: '/', element },
      { path: '/admin/settings/:panel', element },
    ],
    { initialEntries: [path] },
  );
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('sections the API does not serve', () => {
  it.each([
    // System Logs left this list when it connected to `GET /audit-events`
    // (see "sections connected to the API" below).
    ['reports', 'Reports'],
  ])('%s renders its header over "Not connected yet"', async (path, label) => {
    const Component = await componentOf(findRoute(path));
    renderAt(<Component />);

    expect(screen.getByRole('heading', { name: label })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Not connected yet' })).toBeInTheDocument();
  });

  // Communication Monitoring left this test when it connected to API §9.11;
  // its children are asserted live below. The patient roster stays gated.
  it('gates the patient roster, child routes included', async () => {
    for (const parent of ['patients']) {
      const children = findRoute(parent).children ?? [];
      expect(children).toHaveLength(2);
      for (const child of children) {
        const Component = await componentOf(child);
        const { unmount } = renderAt(<Component />);
        expect(screen.getByRole('heading', { name: 'Not connected yet' })).toBeInTheDocument();
        unmount();
      }
    }
  });
});

describe('sections connected to the API', () => {
  it('loads the real doctor screens', async () => {
    const doctors = findRoute('doctors').children ?? [];
    const names = await Promise.all(doctors.map(async (child) => (await componentOf(child)).name));
    expect(names).toEqual(['DoctorsSection', 'DoctorProfilePage']);
  });

  it('loads the live screens for Staff, Departments, Shifts, Rooms and Resources', async () => {
    const names = await Promise.all(
      ['staff', 'departments', 'shifts', 'rooms', 'resources'].map(
        async (path) => (await componentOf(findRoute(path))).name,
      ),
    );
    expect(names).toEqual([
      'LiveStaffSection',
      'LiveDepartmentsSection',
      // Hospital-owned since #261 (D-02): the platform mounts it read-only.
      'PlatformShiftsSection',
      // Hospital-owned since #260: the platform mounts them read-only.
      'PlatformRoomsSection',
      'PlatformResourcesSection',
    ]);
  });

  it('mounts Rooms and Resources in the read-only platform scope', async () => {
    for (const [path, live] of [
      ['rooms', 'LiveRoomsSection'],
      ['resources', 'LiveResourcesSection'],
      // Hospital-owned since #261 (D-02).
      ['announcements', 'LiveAnnouncementsSection'],
      // Hospital-owned since #382; the schedule is the platform default, writable.
      ['holidays', 'LiveHolidaysSection'],
      ['schedule', 'LiveScheduleSection'],
      ['policies', 'LivePoliciesSection'],
    ] as const) {
      const Wrapper = (await componentOf(findRoute(path))) as () => ReactElement;
      const element = Wrapper();
      expect((element.type as { name?: string }).name).toBe(live);
      expect((element.props as { scope?: string }).scope).toBe('platform');
    }
  });

  it('mounts Shifts read-only on the platform tier, named from the platform roster (#261)', async () => {
    const api = stubApi({
      'GET /administration/shifts': () =>
        envelope([
          {
            id: 'sh1',
            staffId: 's1',
            kind: 'morning',
            days: [true, false, false, false, false, false, false],
          },
        ]),
      'GET /administration/staff': () => pageOf([]),
    });
    const Component = await componentOf(findRoute('shifts'));
    renderAt(<Component />);
    expect(await screen.findByText(/Shifts belong to a hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign shift' })).not.toBeInTheDocument();
    expect(api.requests.some((request) => request.path === '/administration/staff')).toBe(true);
  });

  it('says names are missing when the platform roster fails, and reloads it', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/shifts': () => envelope([]),
      'GET /administration/staff': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : pageOf([]);
      },
    });
    const Component = await componentOf(findRoute('shifts'));
    renderAt(<Component />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reload staff list' }));
    await waitFor(() => expect(screen.queryByText(/names are missing/)).not.toBeInTheDocument());
    expect(calls).toBe(2);
  });

  it('loads the live audit-ledger screen for System Logs', async () => {
    expect((await componentOf(findRoute('logs'))).name).toBe('LiveSystemLogsSection');
  });

  it('loads the live oversight screens for Communication Monitoring, viewer included', async () => {
    const children = findRoute('communications').children ?? [];
    const names = await Promise.all(children.map(async (child) => (await componentOf(child)).name));
    expect(names).toEqual(['LiveCommunicationsSection', 'LiveConversationViewerPage']);
  });

  it('renders the audit ledger from the API, never the seeded log', async () => {
    stubApi({
      'GET /audit-events': () => ({
        data: {
          items: [
            {
              id: 'ev-1',
              occurredAt: '2026-12-01T10:00:00.000Z',
              actorId: null,
              actorRole: 'system',
              category: 'system',
              eventType: 'job.completed',
              severity: 'info',
              summary: 'Nightly retention sweep finished',
              target: null,
              hospitalId: null,
              ipAddress: null,
              device: null,
              sessionId: null,
              incidentRef: null,
            },
          ],
          hasMore: false,
          pivot: { byCategory: { system: 1 }, bySeverity: { info: 1 } },
          meta: { retentionDays: 365 },
        },
      }),
    });
    const Component = await componentOf(findRoute('logs'));
    renderAt(<Component />);
    expect(
      await screen.findByText('Nightly retention sweep finished', undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Platform monitor')).not.toBeInTheDocument();
  });

  it('badges the Doctors item with the pending verification count', () => {
    const items = adminNavigation.sections.flatMap((section) => section.items);
    expect(items.find((item) => item.id === 'doctors')?.badgeSource).toBe('pendingRequests');
  });
});

describe('the clinic-operations store', () => {
  it('answers not connected for reads and writes alike', async () => {
    await expect(clinicOperationsApi.staff.list()).rejects.toMatchObject({
      code: 'not_connected',
    });
    await expect(clinicOperationsApi.queue.list()).rejects.toMatchObject({
      code: 'not_connected',
    });
    await expect(clinicOperationsApi.phiAccess.list()).rejects.toMatchObject({
      code: 'not_connected',
    });
  });
});

describe('platform settings', () => {
  it('offers only the connected panels, and none from the settings document', async () => {
    const { requests } = stubApi({ 'GET /admin/users': () => pageOf([]) });
    renderAt(<AdminSettingsSection />, '/admin/settings/users');

    const menu = await screen.findByRole('navigation', { name: 'Settings panels' });
    expect(
      within(menu)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Users & Permissions', 'Roles & Permissions']);
    // A group with nothing to offer is not drawn.
    expect(within(menu).queryByText('Communication')).not.toBeInTheDocument();
    expect(requests.some((request) => request.path.includes('settings'))).toBe(false);
  });

  // The bare address and an old bookmark of a hidden panel both land on Users.
  it.each(['/', '/admin/settings/general', '/admin/settings/audit', '/admin/settings/about'])(
    'opens Users from %s, never "Not connected yet"',
    async (path) => {
      const { requests } = stubApi({ 'GET /admin/users': () => pageOf([]) });
      renderAt(<AdminSettingsSection />, path);
      await waitFor(() =>
        expect(requests.some((request) => request.path === '/admin/users')).toBe(true),
      );
      expect(screen.queryByText('Not connected yet')).not.toBeInTheDocument();
    },
  );

  it('finds only the connected panels in search', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAdminSearchIndex(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    const panels = result.current
      .search('settings ·')
      .filter((entry) => entry.id.startsWith('set-'))
      .map((entry) => entry.id);
    expect(panels).toEqual(['set-users', 'set-roles']);
  });

  it('still serves the Users panel from the live API', async () => {
    const { requests } = stubApi({
      'GET /admin/users': () =>
        pageOf([
          {
            id: 'usr_doctor',
            name: 'Dr. Amelia Chen',
            email: 'doctor@medora.health',
            role: 'doctor',
            active: true,
            lastActiveAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ]),
    });
    renderAt(<AdminSettingsSection />, '/admin/settings/users');

    expect(
      await screen.findByText('Dr. Amelia Chen', undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Not connected yet' })).not.toBeInTheDocument();
    // The settings document was never asked for — only the live users list
    // and the role list that names custom roles (API §15.1, DEC-013).
    expect(
      requests.every((request) => request.path === '/admin/users' || request.path === '/roles'),
    ).toBe(true);
  });
});

describe('Overview, Profile and the hospital functions, in a live build', () => {
  it('loads the live Overview and Profile screens', async () => {
    expect((await componentOf(findRoute('index'))).name).toBe('LiveAdminOverviewSection');
    expect((await componentOf(findRoute('profile'))).name).toBe('LiveProfileSection');
  });

  it.each([
    ['clinic', 'Hospital Overview'],
    ['queue', 'Queue Management'],
    ['waiting-room', 'Waiting Room'],
    ['appointments', 'Appointment Oversight'],
  ])(
    '/admin/%s says it is unavailable at platform level, not "Not connected yet"',
    async (slug, label) => {
      const Component = await componentOf(findRoute(slug));
      renderAt(<Component />);
      expect(screen.getByRole('heading', { name: label })).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Not available at platform level' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Not connected yet' })).not.toBeInTheDocument();
    },
  );

  // `GET /admin/appointments` and its summary answer the platform tier 403
  // `hospital_scope_required`: the route must not ask for either.
  it('/admin/appointments asks the API for nothing', async () => {
    const api = stubApi({});
    const Component = await componentOf(findRoute('appointments'));
    renderAt(<Component />);
    expect(screen.getByText(/no platform-wide book/)).toBeInTheDocument();
    expect(api.requests).toHaveLength(0);
  });

  it('offers no sidebar entry or phone tab for the appointment book', () => {
    const items = adminNavigation.sections.flatMap((section) => section.items);
    expect(items.some((item) => item.path === '/admin/appointments')).toBe(false);
    expect(adminNavigation.bottomTabIds).not.toContain('appointments');
  });
});

/**
 * The reception workspace serves Queue and Waiting Room through
 * `clinicOperationsLoaders`: in a live build the real screens, because the
 * endpoints are hospital-scoped and admit reception. The `/admin` routes (the
 * platform tier) do not mount them; see above.
 */
describe('Queue and Waiting Room for reception, in a live build', () => {
  it('load the live screens', async () => {
    const queue = await clinicOperationsLoaders.queue();
    const waiting = await clinicOperationsLoaders.waitingRoom();
    expect(queue.Component.name).toBe('LiveQueueSection');
    expect(waiting.Component.name).toBe('LiveWaitingRoomSection');
  });
});
