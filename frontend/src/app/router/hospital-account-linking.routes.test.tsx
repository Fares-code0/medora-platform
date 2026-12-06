import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

import { RequirePermission, RequireRole } from './guards';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/**
 * Where patient account linking is mounted (#125): only inside the Hospital
 * Admin workspace — the API is hospital-tier and refuses a Platform Admin —
 * and behind both capabilities its two endpoints require. The guards are UX;
 * the server is the boundary, and this pins that the UX matches it.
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

describe('patient account linking route (#125)', () => {
  const found = find(appRoutes, routes.hospitalAdmin.accountLinking);

  it('is mounted at /hospital-admin/patients', () => {
    expect(found?.path).toBe('/hospital-admin/patients');
  });

  it('sits behind the admin role, the hospital scope and both API capabilities', () => {
    const guards = found?.guards ?? [];
    const role = guards.find((element) => element.type === RequireRole);
    const scope = guards.find((element) => element.type === RequireAdminScope);
    const permissions = guards
      .filter((element) => element.type === RequirePermission)
      .map((element) => (element.props as { permission: string }).permission);

    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect((scope?.props as { tier?: string } | undefined)?.tier).toBe('hospital');
    expect(permissions).toEqual(
      expect.arrayContaining(['patients.manageAccounts', 'patients.view']),
    );
  });

  it('is never reachable from the platform tier', () => {
    expect(find(appRoutes, `${routes.admin.root}/patients/link`)).toBeNull();
    const guards = found?.guards ?? [];
    expect(
      guards.some(
        (element) =>
          element.type === RequireAdminScope &&
          (element.props as { tier?: string }).tier === 'platform',
      ),
    ).toBe(false);
  });

  it('has a navigation entry gated on the linking capability', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === routes.hospitalAdmin.accountLinking);
    expect(item?.requiredPermission).toBe('patients.manageAccounts');
  });
});
