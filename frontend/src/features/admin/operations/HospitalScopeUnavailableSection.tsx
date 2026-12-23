import { Building2 } from 'lucide-react';

import { EmptyState } from '@/components/feedback';
import { useT, type MessageKey } from '@/i18n';

import type { AdminSectionSlug } from '../administration.types';
import { SectionShell } from '../components/SectionShell';

/**
 * A hospital function reached from the platform tier, in a live build.
 *
 * Distinct from "Not connected yet" (`NotConnectedSection`): the API exists,
 * and it is the platform tier that may not use it. The `/admin` tree is mounted
 * under `RequireAdminScope tier="platform"`, and:
 *
 * - `GET /administration/queue` and `GET /administration/waiting-room` (and
 *   their writes) are `@HospitalScope()`; `OperationsService.hospitalOf` answers
 *   a Platform Admin with 403 `hospital_scope_required`.
 * - `GET /admin/appointments` and its summary are the same:
 *   `AppointmentOversightService.hospitalOf` refuses a Platform Admin.
 * - `GET /administration/overview` is not scope-guarded, but it counts
 *   `appointments`, `queue_entries` and `waiting_room_entries`, which the
 *   row-level policy (`app_rls.clinical_visible`) hides from `platform` scope.
 *   It would answer 200 with every figure at zero, a false "nothing is
 *   happening", so the screen does not call it.
 *
 * Showing the section's header over a plain statement of that, with the
 * dependency named, is the honest state until a hospital-scoped session or a
 * platform-wide aggregate exists. The same screens are live where the scope
 * holds: reception's Queue and Waiting Room (`clinicOperationsLoaders`), and
 * the Hospital Admin workspace's own.
 */
const BODY: Partial<Record<AdminSectionSlug, MessageKey>> = {
  queue: 'admin.operations.unavailable.queue',
  'waiting-room': 'admin.operations.unavailable.waitingRoom',
  appointments: 'admin.operations.unavailable.appointments',
  clinic: 'admin.operations.unavailable.clinic',
};

export function HospitalScopeUnavailableSection({ slug }: { slug: AdminSectionSlug }) {
  const t = useT();
  const body = BODY[slug];
  return (
    <SectionShell slug={slug}>
      <EmptyState
        icon={Building2}
        tone="info"
        title={t('admin.operations.unavailable.title')}
        {...(body === undefined ? {} : { description: t(body) })}
      />
    </SectionShell>
  );
}
