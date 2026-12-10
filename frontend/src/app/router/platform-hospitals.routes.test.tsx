import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { adminNavigation, hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

import { RequireRole } from './guards';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/**
 * Where the hospital inventory is mounted (#121): the platform tier only.
 * `GET /hospitals` also answers a Hospital Admin (its own hospital), but
 * this screen is the platform's inventory, so the Hospital Admin workspace
 * does not mount it, and `RequireAdminScope` sends a hospital-scoped
 * administrator who opens it by URL to their own workspace. The guards are
 * UX; the server is the boundary.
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

describe('platform hospitals route (#121)', () => {
  const found = find(appRoutes, routes.admin.section('hospitals'));

  it('is mounted at /admin/hospitals', () => {
    expect(found?.path).toBe('/admin/hospitals');
  });

  it('sits behind the admin role and the platform scope', () => {
    const guards = found?.guards ?? [];
    const role = guards.find((element) => element.type === RequireRole);
    const scopes = guards
      .filter((element) => element.type === RequireAdminScope)
      .map((element) => (element.props as { tier?: string }).tier);
    expect((role?.props as { role?: string } | undefined)?.role).toBe('admin');
    expect(scopes).toEqual(['platform']);
  });

  it('is not mounted in the Hospital Admin workspace', () => {
    expect(find(appRoutes, `${routes.hospitalAdmin.root}/hospitals`)).toBeNull();
    const items = hospitalAdminNavigation.sections.flatMap((section) => section.items);
    expect(items.some((entry) => entry.path === routes.admin.section('hospitals'))).toBe(false);
  });

  it('has a platform navigation entry gated on the capability the API requires', () => {
    const item = adminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === routes.admin.section('hospitals'));
    expect(item?.requiredPermission).toBe('settings.manageSystem');
  });
});
