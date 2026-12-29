import { matchRoutes, type RouteObject } from 'react-router-dom';
import { expect, it } from 'vitest';

import { RecordIssuesPage } from '@/features/hospital-admin/pages/RecordIssuesPage';
import { hospitalAdminNavigation } from '@/layouts';
import { routes } from '@/routes';

import { RequirePermission } from './guards';
import { RequireAdminScope } from './RequireAdminScope';

import { appRoutes } from './index';

/** `/admin/record-issues` is `@Roles('admin')` + `@HospitalScope()`, no capability. */
it('mounts the record issues queue in the hospital tier only, with a sidebar entry', async () => {
  const matches = (matchRoutes(
    appRoutes as Parameters<typeof matchRoutes>[0],
    routes.hospitalAdmin.recordIssues,
  ) ?? []) as readonly { readonly route: RouteObject }[];
  const elements = matches.flatMap(({ route }) => {
    const element = route.element as { type?: unknown; props?: unknown } | null | undefined;
    return element ? [element] : [];
  });
  expect(elements.find((element) => element.type === RequireAdminScope)?.props).toEqual({
    tier: 'hospital',
  });
  expect(elements.some((element) => element.type === RequirePermission)).toBe(false);

  const lazy = matches.at(-1)?.route.lazy;
  if (typeof lazy !== 'function') throw new Error('route is not lazy');
  expect(await lazy()).toEqual({ Component: RecordIssuesPage });

  const entries = hospitalAdminNavigation.sections.flatMap((section) => section.items);
  expect(entries.filter((entry) => entry.path === routes.hospitalAdmin.recordIssues)).toHaveLength(
    1,
  );
});
