import type { ReactNode } from 'react';

import { useScopedHospital } from '@/features/hospital-admin/api/queries';

/**
 * Gives a hospital-owned section the id of the hospital the server says this
 * administrator runs (`GET /auth/session`). The section uses it to key its
 * cache, so one hospital's list can never answer for another's. Only Rooms
 * sends it, in the path of `GET /hospitals/:id/departments`; everywhere else
 * the server resolves the hospital itself. `RequireAdminScope` has
 * already admitted a hospital scope here; without one, nothing is rendered.
 */
export function OwnHospital({ children }: { children: (hospitalId: string) => ReactNode }) {
  const hospital = useScopedHospital();
  return hospital === null ? null : children(hospital.id);
}
