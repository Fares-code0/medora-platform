import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { appRoutes } from '@/app/router';
import { RequirePermission, RequireRole } from '@/app/router/guards';
import { RequireAdminScope } from '@/app/router/RequireAdminScope';
import { hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

/**
 * Where hospital staffing is mounted (#120 Part B): only inside the Hospital
 * Admin workspace, and the doctor employment record behind the capability
 * its endpoint requires. The guards are UX; the server is the boundary.
 */

interface Found {
  readonly path: string;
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
    if (path === target && route.lazy !== undefined) return { path, guards: here };
    const inner = route.children === undefined ? null : find(route.children, target, path, here);
    if (inner !== null) return inner;
  }
  return null;
}

function permissionsOf(found: Found | null): string[] {
  return (found?.guards ?? [])
    .filter((element) => element.type === RequirePermission)
    .map((element) => (element.props as { permission: string }).permission);
}

function tierOf(found: Found | null): string | undefined {
  const scope = (found?.guards ?? []).find((element) => element.type === RequireAdminScope);
  return (scope?.props as { tier?: string } | undefined)?.tier;
}

describe('hospital staffing routes (#120 Part B)', () => {
  const hub = find(appRoutes, routes.hospitalAdmin.staffing);
  const record = find(appRoutes, '/hospital-admin/staffing/doctors/:doctorId');

  it('mounts the staffing page inside the Hospital Admin workspace only', () => {
    expect(hub?.path).toBe('/hospital-admin/staffing');
    expect(tierOf(hub)).toBe('hospital');
    const role = (hub?.guards ?? []).find((element) => element.type === RequireRole);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(find(appRoutes, `${routes.admin.root}/staffing`)).toBeNull();
  });

  it('puts the doctor employment record behind doctors.manage and the hospital tier', () => {
    expect(record?.path).toBe('/hospital-admin/staffing/doctors/:doctorId');
    expect(tierOf(record)).toBe('hospital');
    expect(permissionsOf(record)).toContain('doctors.manage');
  });

  it('builds the record path from the doctor id, encoded', () => {
    expect(routes.hospitalAdmin.doctorEmployments('a/b')).toBe(
      '/hospital-admin/staffing/doctors/a%2Fb',
    );
  });

  it('has a navigation entry in the Hospital Admin workspace', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === routes.hospitalAdmin.staffing);
    expect(item?.labelKey).toBe('hospitalAdmin.nav.staffing');
  });
});
