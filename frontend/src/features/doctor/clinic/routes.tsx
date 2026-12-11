import type { ComponentType } from 'react';

import type { RouteObject } from 'react-router-dom';

import { selectService } from '@/api/seam';
import type { RouteHandle } from '@/layouts';
import { routes } from '@/routes';

type PageLoader = () => Promise<{ Component: ComponentType }>;

/**
 * The doctor's own clinic board (D-27b). Lazy, like every feature route.
 *
 * What it loads depends on the build (#34, WEB-5):
 * - `mock`: the seeded clinic board, scoped by the mock session's `clinicId`;
 * - `http`: an explicit "not available yet" state. The API gives a doctor no
 *   read of the hospital's queue or waiting room, and a live session carries
 *   no `clinicId`, so the board could only show the seeded store or a
 *   misleading "no clinic" message. The loaders are written inline so a
 *   production build, which rewrites the call to its `http` side
 *   (`scripts/mock-boundary.ts`), does not ship the seeded board.
 */
export const clinicRoutes: readonly RouteObject[] = [
  {
    path: routes.doctor.myClinic,
    handle: { titleKey: 'nav.myClinic' } satisfies RouteHandle,
    lazy: selectService<PageLoader>({
      mock: async () => {
        const { MyClinicPage } = await import('./pages/MyClinicPage');
        return { Component: MyClinicPage };
      },
      http: async () => {
        const { MyClinicUnavailablePage } = await import('./pages/MyClinicUnavailablePage');
        return { Component: MyClinicUnavailablePage };
      },
    }),
  },
];
