import { isValidElement, Suspense, type ReactElement } from 'react';

import { render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes, type RouteObject } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_DOCTOR_PROFILE } from '@/app/providers/DoctorProfileProvider';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import { HospitalReportsPage } from '@/features/hospital-admin/pages/HospitalReportsPage';
import { hospitalAdminNavigation } from '@/layouts';
import { AppSidebar } from '@/layouts/Sidebar/AppSidebar';
import { routes } from '@/routes';
import type { Permission } from '@/types/auth';

import { RequirePermission, RequireRole } from './guards';
import { HospitalAppointmentsSection } from './HospitalAppointmentsSection';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/**
 * Hospital Admin appointments and reports (#120 journeys 5 and 6).
 *
 * Appointments: `/admin/appointments` is `can:appointments.reassign` +
 * `@HospitalScope()` for the list, the summary, nudge and reassign; the
 * administrative cancel additionally needs `appointments.cancelAdministratively`
 * (a method `@Can` narrows the class's). The route and its navigation entry
 * carry `appointments.reassign`; the screen gates each action itself
 * (`AppointmentOversightSection.test.tsx`, `live-oversight.test.tsx`).
 *
 * Reports: no administrator-level, hospital-scoped report endpoint exists
 * (#289), so the page states that and calls no API. The guards are UX; the
 * server is the boundary.
 */

const auth = vi.hoisted(() => ({
  granted: [] as string[],
}));

vi.mock('@/app/providers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuth: () => ({
    status: 'authenticated',
    user: { id: 'admin-1', name: 'Hana Admin', email: 'h@medora.health', role: 'admin' },
    previousUserId: null,
    signedOut: false,
  }),
  useCan: () => (permission: Permission) => auth.granted.includes(permission),
  useDoctorProfile: () => ({ profile: DEFAULT_DOCTOR_PROFILE }),
}));

// The sidebar's active-hospital line reads the API; it is covered elsewhere.
vi.mock('@/layouts/Sidebar/useActiveHospital', () => ({ useActiveHospital: () => null }));

afterEach(() => {
  auth.granted = [];
  vi.unstubAllGlobals();
});

interface Found {
  readonly path: string;
  readonly route: RouteObject;
  readonly guards: readonly ReactElement[];
}

function find(
  tree: readonly RouteObject[],
  target: string,
  base = '',
  guards: readonly ReactElement[] = [],
): Found | null {
  for (const route of tree) {
    const path =
      route.path === undefined
        ? base
        : route.path.startsWith('/')
          ? route.path
          : `${base}/${route.path}`;
    const here = isValidElement(route.element) ? [...guards, route.element] : guards;
    if (path === target && route.lazy !== undefined) return { path, route, guards: here };
    const inner = route.children === undefined ? null : find(route.children, target, path, here);
    if (inner !== null) return inner;
  }
  return null;
}

function scopes(found: Found | null): readonly (string | undefined)[] {
  return (found?.guards ?? [])
    .filter((element) => element.type === RequireAdminScope)
    .map((element) => (element.props as { tier?: string }).tier);
}

function permissionsOf(found: Found | null): readonly (string | undefined)[] {
  return (found?.guards ?? [])
    .filter((element) => element.type === RequirePermission)
    .map((element) => (element.props as { permission?: string }).permission);
}

function roleOf(found: Found | null): string | undefined {
  const role = (found?.guards ?? []).find((element) => element.type === RequireRole);
  return (role?.props as { role?: string } | undefined)?.role;
}

async function componentOf(found: Found | null): Promise<unknown> {
  const lazy = found?.route.lazy;
  if (typeof lazy !== 'function') throw new Error('route is not lazy');
  const loaded = (await lazy()) as { Component?: unknown };
  return loaded.Component;
}

function navItem(path: string) {
  return hospitalAdminNavigation.sections
    .flatMap((section) => section.items)
    .find((entry) => entry.path === path);
}

function renderSidebar() {
  render(
    <ThemeProvider>
      <MemoryRouter
        initialEntries={[routes.hospitalAdmin.root]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AppSidebar config={hospitalAdminNavigation} />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

/** The route's own permission guard, around a stand-in page, reached by URL. */
function renderDeepLink(found: Found | null, path: string) {
  const guard = (found?.guards ?? []).find((element) => element.type === RequirePermission);
  if (guard === undefined) throw new Error('route has no permission guard');
  render(
    <MemoryRouter
      initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route element={guard}>
          <Route path={path} element={<h1>Appointment book</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('Hospital Admin appointments (#120)', () => {
  const found = find(appRoutes, routes.hospitalAdmin.appointments);

  it('is mounted at /hospital-admin/appointments', () => {
    expect(found?.path).toBe('/hospital-admin/appointments');
  });

  it('sits behind the admin role, the hospital scope and appointments.reassign only', () => {
    expect(roleOf(found)).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    // The class capability the API asks of every route on the screen; cancel's
    // own capability is checked per action, never granted by this guard.
    expect(permissionsOf(found)).toEqual(['appointments.reassign']);
  });

  // Patient identifiers on the rows render through the ADM-10 gate
  // (`MaskedIdentifier` needs it), as on reception's mount.
  it('mounts the screen inside the PHI access gate', () => {
    const gate = (found?.guards ?? []).find((element) => element.type === Suspense);
    const provider = (gate?.props as { children?: unknown } | undefined)?.children;
    expect(isValidElement(provider)).toBe(true);
    const inner = (provider as ReactElement<{ children?: unknown }>).props.children;
    expect(isValidElement(inner) && inner.type === Outlet).toBe(true);
  });

  // The oversight screen itself, composed with this hospital's doctors
  // (`HospitalAppointmentsSection.test.tsx`).
  it('renders the oversight screen composed with this hospital’s doctors', async () => {
    expect(await componentOf(found)).toBe(HospitalAppointmentsSection);
  });

  it('refuses a direct visit without appointments.reassign, whatever else is held', () => {
    auth.granted = ['appointments.cancelAdministratively', 'doctors.manage', 'logs.view'];
    renderDeepLink(found, routes.hospitalAdmin.appointments);
    expect(screen.queryByRole('heading', { name: 'Appointment book' })).not.toBeInTheDocument();
    expect(screen.getByText(/403/)).toBeInTheDocument();
  });

  it('admits a direct visit with appointments.reassign', () => {
    auth.granted = ['appointments.reassign'];
    renderDeepLink(found, routes.hospitalAdmin.appointments);
    expect(screen.getByRole('heading', { name: 'Appointment book' })).toBeInTheDocument();
  });

  it('has a navigation entry gated on appointments.reassign', () => {
    expect(navItem(routes.hospitalAdmin.appointments)?.requiredPermission).toBe(
      'appointments.reassign',
    );
  });

  it('hides the sidebar entry without appointments.reassign', () => {
    auth.granted = ['appointments.cancelAdministratively'];
    renderSidebar();
    expect(screen.queryByRole('link', { name: 'Appointments' })).not.toBeInTheDocument();
  });

  it('shows the sidebar entry with appointments.reassign', () => {
    auth.granted = ['appointments.reassign'];
    renderSidebar();
    expect(screen.getByRole('link', { name: 'Appointments' })).toHaveAttribute(
      'href',
      '/hospital-admin/appointments',
    );
  });

  it('leaves the platform /admin/appointments route on the platform tier', () => {
    expect(scopes(find(appRoutes, routes.admin.section('appointments')))).toEqual(['platform']);
  });
});

describe('Hospital Admin reports (#120, blocked on #289)', () => {
  const found = find(appRoutes, routes.hospitalAdmin.reports);

  it('is mounted in the Hospital Admin workspace, behind the admin role and the hospital scope', () => {
    expect(found?.path).toBe('/hospital-admin/reports');
    expect(roleOf(found)).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    // A page that reads nothing needs no capability beyond the workspace's.
    expect(permissionsOf(found)).toEqual([]);
  });

  it('renders the unavailable page', async () => {
    expect(await componentOf(found)).toBe(HospitalReportsPage);
  });

  it('has a navigation entry open to every Hospital Admin', () => {
    const item = navItem(routes.hospitalAdmin.reports);
    expect(item).toBeDefined();
    expect(item?.requiredPermission).toBeUndefined();
  });

  it('states the dependency and makes no request, to /reports or anywhere', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no request expected')));
    vi.stubGlobal('fetch', fetchSpy);

    const { container } = render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <HospitalReportsPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByText('Hospital reports are not available yet')).toBeInTheDocument();
    expect(screen.getByText(/issue 289/)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    // No figures, charts or tables: the only number on the page is the issue.
    expect(container.querySelector('table, canvas, svg[role="img"], [role="figure"]')).toBeNull();
    expect((container.textContent ?? '').replace('issue 289', '')).not.toMatch(/\d/);
  });
});
