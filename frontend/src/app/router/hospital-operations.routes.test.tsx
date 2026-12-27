import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { LiveAnnouncementsSection } from '@/features/admin/announcements/LiveAnnouncementsSection';
import { LiveHolidaysSection } from '@/features/admin/holidays/LiveHolidaysSection';
import { LiveSystemLogsSection } from '@/features/admin/logs/live/LiveSystemLogsSection';
import { LiveQueueSection } from '@/features/admin/operations/LiveQueueSection';
import { LiveWaitingRoomSection } from '@/features/admin/operations/LiveWaitingRoomSection';
import { LivePoliciesSection } from '@/features/admin/policies/LivePoliciesSection';
import { LiveResourcesSection } from '@/features/admin/resources/LiveResourcesSection';
import { LiveRoomsSection } from '@/features/admin/rooms/LiveRoomsSection';
import { LiveScheduleSection } from '@/features/admin/schedule/LiveScheduleSection';
import { adminNavigation, hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

import { RequirePermission, RequireRole } from './guards';
import { HospitalShiftsSection } from './HospitalShiftsSection';
import { OwnHospital } from './OwnHospital';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/**
 * Where rooms and resources are managed (#120, backend #260 / D-02). They
 * belong to one hospital: the Hospital Admin workspace mounts them writable
 * (the routes are `@Roles('admin')` + `@HospitalScope()`, no capability),
 * and the platform tier keeps them as a read-only, filterable view. The
 * guards are UX; the server is the boundary.
 *
 * The queue and waiting room (#120, #122) are a hospital's own too: their
 * writes are `@Roles('admin')` + `@HospitalScope()`, so the Hospital Admin
 * workspace is the one place they are offered.
 */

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

/** The element the lazy route renders: its component and the props it gets. */
async function mounted(found: Found | null): Promise<ReactElement> {
  const lazy = found?.route.lazy;
  if (typeof lazy !== 'function') throw new Error('route is not lazy');
  const loaded = (await lazy()) as { Component?: () => ReactElement };
  if (loaded.Component === undefined) throw new Error('route has no Component');
  return loaded.Component();
}

describe.each([
  ['rooms', routes.hospitalAdmin.rooms],
  ['resources', routes.hospitalAdmin.resources],
] as const)('Hospital Admin %s (#120)', (_name, path) => {
  const found = find(appRoutes, path);

  it('is mounted in the Hospital Admin workspace', () => {
    expect(found?.path).toBe(path);
  });

  it('sits behind the admin role and the hospital scope, with no capability guard', () => {
    const guards = found?.guards ?? [];
    const role = guards.find((element) => element.type === RequireRole);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    expect(guards.some((element) => element.type === RequirePermission)).toBe(false);
  });

  it('has a navigation entry open to every Hospital Admin', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === path);
    expect(item).toBeDefined();
    expect(item?.requiredPermission).toBeUndefined();
  });
});

/**
 * Shifts, working week, announcements and policies (#120): hospital-owned
 * since #261 (D-02). Like rooms, the routes are `@Roles('admin')` +
 * `@HospitalScope()` with no capability, and the server takes the hospital
 * from the administrator's assignment on every write.
 */
async function loadedComponent(found: Found | null): Promise<unknown> {
  const lazy = found?.route.lazy;
  if (typeof lazy !== 'function') throw new Error('route is not lazy');
  return ((await lazy()) as { Component?: unknown }).Component;
}

describe.each([
  ['shifts', routes.hospitalAdmin.shifts],
  ['working week', routes.hospitalAdmin.schedule],
  ['holidays', routes.hospitalAdmin.holidays],
  ['announcements', routes.hospitalAdmin.announcements],
  ['policies', routes.hospitalAdmin.policies],
] as const)('Hospital Admin %s (#120, #261)', (_name, path) => {
  const found = find(appRoutes, path);

  it('is mounted behind the admin role and the hospital scope, with no capability guard', () => {
    expect(found?.path).toBe(path);
    const guards = found?.guards ?? [];
    const role = guards.find((element) => element.type === RequireRole);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    expect(guards.some((element) => element.type === RequirePermission)).toBe(false);
  });

  it('has a navigation entry open to every Hospital Admin', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === path);
    expect(item).toBeDefined();
    expect(item?.requiredPermission).toBeUndefined();
  });
});

describe('what the Hospital Admin mounts for them', () => {
  it('renders resources in the writable hospital scope', async () => {
    const element = await mounted(find(appRoutes, routes.hospitalAdmin.resources));
    expect(element.type).toBe(LiveResourcesSection);
    expect((element.props as { scope?: string }).scope).toBe('hospital');
  });

  it('renders rooms, the week, holidays, announcements and policies in the writable hospital scope', async () => {
    for (const [path, Section] of [
      [routes.hospitalAdmin.rooms, LiveRoomsSection],
      [routes.hospitalAdmin.schedule, LiveScheduleSection],
      [routes.hospitalAdmin.holidays, LiveHolidaysSection],
      [routes.hospitalAdmin.announcements, LiveAnnouncementsSection],
      [routes.hospitalAdmin.policies, LivePoliciesSection],
    ] as const) {
      const wrapper = await mounted(find(appRoutes, path));
      expect(wrapper.type).toBe(OwnHospital);
      const { children } = wrapper.props as { children: (id: string) => ReactElement };
      const element = children('h1');
      expect(element.type).toBe(Section);
      expect(element.props).toEqual({ scope: 'hospital', ownHospitalId: 'h1' });
    }
  });

  it('renders the shift planner composed with this hospital’s staff', async () => {
    expect(await loadedComponent(find(appRoutes, routes.hospitalAdmin.shifts))).toBe(
      HospitalShiftsSection,
    );
  });
});

describe.each(['rooms', 'resources'] as const)('platform %s after #260', (slug) => {
  const found = find(appRoutes, routes.admin.section(slug));

  it('stays on the platform tier only', () => {
    expect(found?.path).toBe(`/admin/${slug}`);
    expect(scopes(found)).toEqual(['platform']);
  });

  it('keeps its platform navigation entry', () => {
    const items = adminNavigation.sections.flatMap((section) => section.items);
    expect(items.some((entry) => entry.path === routes.admin.section(slug))).toBe(true);
  });
});

describe.each([
  ['queue', routes.hospitalAdmin.queue, LiveQueueSection],
  ['waiting room', routes.hospitalAdmin.waitingRoom, LiveWaitingRoomSection],
] as const)('Hospital Admin %s (#120, #122)', (_name, path, Section) => {
  const found = find(appRoutes, path);

  it('is mounted in the Hospital Admin workspace, behind the admin role and the hospital scope', () => {
    expect(found?.path).toBe(path);
    const role = (found?.guards ?? []).find((element) => element.type === RequireRole);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    expect((found?.guards ?? []).some((element) => element.type === RequirePermission)).toBe(false);
  });

  it('renders the live board, never a demo one', async () => {
    const lazy = found?.route.lazy;
    if (typeof lazy !== 'function') throw new Error('route is not lazy');
    const loaded = (await lazy()) as { Component?: unknown };
    expect(loaded.Component).toBe(Section);
  });

  it('has a navigation entry open to every Hospital Admin', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === path);
    expect(item).toBeDefined();
    expect(item?.requiredPermission).toBeUndefined();
  });
});

/**
 * This hospital's audit log (#120). `GET /audit-events` and `/:eventId` are
 * `can:logs.view` + `@HospitalScope()`: the server returns only this
 * hospital's events (`backend/test/hospital-staffing.e2e-spec.ts`). The guard
 * mirrors the capability; the server is the boundary.
 */
describe('Hospital Admin audit log (#120)', () => {
  const found = find(appRoutes, routes.hospitalAdmin.audit);

  it('is mounted behind the admin role, the hospital scope and logs.view', () => {
    expect(found?.path).toBe('/hospital-admin/audit');
    const guards = found?.guards ?? [];
    const role = guards.find((element) => element.type === RequireRole);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(scopes(found)).toEqual(['hospital']);
    const permissions = guards
      .filter((element) => element.type === RequirePermission)
      .map((element) => (element.props as { permission?: string }).permission);
    expect(permissions).toContain('logs.view');
  });

  it('renders the live ledger, never the demo one', async () => {
    const lazy = found?.route.lazy;
    if (typeof lazy !== 'function') throw new Error('route is not lazy');
    const loaded = (await lazy()) as { Component?: unknown };
    expect(loaded.Component).toBe(LiveSystemLogsSection);
  });

  it('has a navigation entry gated on logs.view', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === routes.hospitalAdmin.audit);
    expect(item?.requiredPermission).toBe('logs.view');
  });

  it('keeps the platform System Logs on the platform tier', () => {
    expect(scopes(find(appRoutes, routes.admin.section('logs')))).toEqual(['platform']);
  });
});
