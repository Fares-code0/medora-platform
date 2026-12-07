import { isValidElement, type ReactElement } from 'react';

import type { RouteObject } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { DEFAULT_PERMISSION_MATRIX, type PlatformRole } from '@/features/admin/permissions';
import {
  adminNavigation,
  doctorNavigation,
  hospitalAdminNavigation,
  laboratoryNavigation,
  pharmacyNavigation,
  receptionNavigation,
} from '@/layouts';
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

  // The API caps `patients.manageAccounts` to the `admin` category
  // (`authz-policy.ts` ADMIN_ONLY): no staff role, custom role or override can
  // hold it, so no staff workspace may offer linking. Pinned per role.
  it.each(['doctor', 'reception', 'nurse', 'laboratory', 'pharmacy'])(
    'is refused to the %s role, and holds no capability any staff role is seeded with',
    (role) => {
      const roles = (found?.guards ?? [])
        .filter((element) => element.type === RequireRole)
        .map((element) => (element.props as { role?: string }).role);
      expect(roles).toEqual(['admin']);
      expect(roles).not.toContain(role);
      if (role !== 'nurse') {
        const seeded = DEFAULT_PERMISSION_MATRIX[role as Exclude<PlatformRole, 'admin'>];
        expect(seeded).not.toContain('patients.manageAccounts');
      }
    },
  );

  it('appears in no staff navigation', () => {
    for (const config of [
      doctorNavigation,
      receptionNavigation,
      laboratoryNavigation,
      pharmacyNavigation,
      adminNavigation,
    ]) {
      const items = config.sections.flatMap((section) => section.items);
      expect(items.some((entry) => entry.path === routes.hospitalAdmin.accountLinking)).toBe(false);
      expect(items.some((entry) => entry.requiredPermission === 'patients.manageAccounts')).toBe(
        false,
      );
    }
  });

  it('has a navigation entry gated on the linking capability', () => {
    const item = hospitalAdminNavigation.sections
      .flatMap((section) => section.items)
      .find((entry) => entry.path === routes.hospitalAdmin.accountLinking);
    expect(item?.requiredPermission).toBe('patients.manageAccounts');
  });
});
