import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { adminNavigation, hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

import { RequirePermission, RequireRole } from './guards';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/**
 * Where insurance is mounted (#120, #129): the insurer list on the platform
 * tier, a hospital's coverage in the Hospital Admin workspace, neither in the
 * other. `RequireAdminScope` redirects the wrong tier
 * (`RequireAdminScope.test.tsx`); the server is the boundary.
 */

function guardsOf(
  tree: readonly RouteObject[],
  target: string,
  base = '',
  guards: readonly ReactElement[] = [],
): readonly ReactElement[] | null {
  for (const route of tree) {
    const path =
      route.path === undefined
        ? base
        : route.path.startsWith('/')
          ? route.path
          : `${base}/${route.path}`;
    const here = isValidElement(route.element) ? [...guards, route.element] : guards;
    if (path === target && route.lazy !== undefined) return here;
    const inner = route.children && guardsOf(route.children, target, path, here);
    if (inner) return inner;
  }
  return null;
}

function props(guards: readonly ReactElement[] | null, type: unknown, key: string): unknown[] {
  return (guards ?? [])
    .filter((element) => element.type === type)
    .map((element) => (element.props as Record<string, unknown>)[key]);
}

describe('insurance routes', () => {
  it('mounts a hospital’s coverage behind the hospital tier and settings.manageSystem', () => {
    const guards = guardsOf(appRoutes, '/hospital-admin/insurance');
    expect(props(guards, RequireRole, 'role')).toContain('admin');
    expect(props(guards, RequireAdminScope, 'tier')).toEqual(['hospital']);
    expect(props(guards, RequirePermission, 'permission')).toEqual(['settings.manageSystem']);
  });

  it('mounts the insurer list on the platform tier only', () => {
    const guards = guardsOf(appRoutes, '/admin/insurance');
    expect(props(guards, RequireRole, 'role')).toContain('admin');
    expect(props(guards, RequireAdminScope, 'tier')).toEqual(['platform']);
  });

  it.each([
    [hospitalAdminNavigation, routes.hospitalAdmin.insurance, 'hospitalAdmin.nav.insurance'],
    [adminNavigation, routes.admin.section('insurance'), 'nav.insuranceProviders'],
  ] as const)('has one sidebar entry per workspace, gated on the capability', (config, path, key) => {
    const entries = config.sections
      .flatMap((section) => section.items)
      .filter((item) => item.path.endsWith('/insurance'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      path,
      labelKey: key,
      requiredPermission: 'settings.manageSystem',
    });
  });
});
