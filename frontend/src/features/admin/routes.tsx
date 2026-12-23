import type { ComponentType } from 'react';

import { Navigate, type RouteObject } from 'react-router-dom';

import { selectService } from '@/api/seam';
import type { MessageKey } from '@/i18n';
import type { RouteHandle } from '@/layouts';
import { routes } from '@/routes';

import type { AdminSectionSlug } from './administration.types';

/**
 * Administration area routes (Phase 17; admin-only since Phase 19; folded
 * into the shared AppShell in Phase B). These are ordinary child routes of
 * the admin shell rather than a descendant <Routes>, so `useMatches()` sees
 * them — which is what makes the breadcrumb and the document title work from
 * `handle.titleKey` like every other area of the app.
 *
 * Each section is its own `route.lazy` boundary (the house pattern, §5.3),
 * so the paths and title keys stay cheap and static while the section code
 * splits per route instead of arriving as one large area chunk.
 */

type SectionLoader = () => Promise<{ Component: ComponentType }>;

/*
 * The sections a live build serves from the Medora API (FE-10.10) are
 * declared with `liveSection()` (Jobs, Hospitals), or as a literal
 * `selectService({ mock, http })` where a seeded demo screen remains for the
 * demo build (Overview, Profile, Announcements, Schedule, Holidays, Policies,
 * Templates, System Logs).
 * Every `section()` is built over a seeded demo store, so a live build routes
 * it to "Not connected yet" instead — see `demoOnly`. Doctors and Platform
 * Settings are declared by hand below and connect their own way.
 *
 * Two helpers rather than one `section()` reading a set of live slugs: a
 * runtime set lookup kept every demo loader referenced, so a production build
 * shipped every demo section's chunk (RM M40.4). Split this way, the loaders
 * passed to `section()` are dead in a production build and are not emitted.
 */

/**
 * A section the server does not serve yet: the real screen in the demo
 * build, the section's header over a not-connected state in a live one.
 * Selected through the seam like every other mock/HTTP choice, so the flag
 * is still read in one place.
 */
function demoOnly(slug: AdminSectionSlug, load: SectionLoader): SectionLoader {
  const unconnected: SectionLoader = async () => {
    const { NotConnectedSection } = await import('./components/NotConnectedSection');
    // React Router resolves a route's `lazy` once and keeps the result, so
    // this component is created once per route, not per render.
    function UnconnectedSection() {
      return <NotConnectedSection slug={slug} />;
    }
    return { Component: UnconnectedSection };
  };
  // RM M40.4: a production build never serves the demo screen, so `load` —
  // and the seeded store behind it — is dead code there and is not emitted
  // (scripts/mock-boundary.ts). Every other build selects through the seam.
  if (import.meta.env.MEDORA_MOCKS_STRIPPED === true) return unconnected;
  return selectService<SectionLoader>({ mock: load, http: unconnected });
}

type SectionSlug = Exclude<Parameters<typeof routes.admin.section>[0], undefined>;

/** Declares one demo-backed section route: static path + title key, lazily loaded component. */
function section(slug: SectionSlug, titleKey: MessageKey, load: SectionLoader): RouteObject {
  return { path: slug, handle: { titleKey } satisfies RouteHandle, lazy: demoOnly(slug, load) };
}

/** Declares one section the live API serves — the same shape, never `demoOnly`. */
function liveSection(slug: SectionSlug, titleKey: MessageKey, load: SectionLoader): RouteObject {
  return { path: slug, handle: { titleKey } satisfies RouteHandle, lazy: load };
}

const loadQueue: SectionLoader = async () => {
  const { QueueSection } = await import('./sections/QueueSection');
  return { Component: QueueSection };
};

const loadWaitingRoom: SectionLoader = async () => {
  const { WaitingRoomSection } = await import('./sections/WaitingRoomSection');
  return { Component: WaitingRoomSection };
};

/**
 * Queue and Waiting Room for the reception workspace, which owns them in its
 * sidebar and serves them at its own paths. The seeded demo in a demo build;
 * in a live build the screens over `GET /administration/queue` and
 * `/administration/waiting-room`, which are hospital-scoped and admit
 * reception. Written as literal seam calls so the production rewrite
 * (scripts/mock-boundary.ts) drops the seeded screens from the bundle.
 *
 * The `/admin` routes below are the platform tier, which those endpoints
 * refuse, so they do not mount these: see `HospitalScopeUnavailableSection`.
 */
export const clinicOperationsLoaders = {
  queue: selectService<SectionLoader>({
    mock: loadQueue,
    http: async () => {
      const { LiveQueueSection } = await import('./operations/LiveQueueSection');
      return { Component: LiveQueueSection };
    },
  }),
  waitingRoom: selectService<SectionLoader>({
    mock: loadWaitingRoom,
    http: async () => {
      const { LiveWaitingRoomSection } = await import('./operations/LiveWaitingRoomSection');
      return { Component: LiveWaitingRoomSection };
    },
  }),
} as const;

/**
 * A platform-tier route for a hospital function: the seeded demo in a demo
 * build, an explicit "not available at platform level" state in a live one
 * (never "Not connected yet": the API exists, this tier may not use it).
 */
function platformUnavailable(
  slug: SectionSlug,
  titleKey: MessageKey,
  load: SectionLoader,
): RouteObject {
  return {
    path: slug,
    handle: { titleKey } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: load,
      http: async () => {
        const { HospitalScopeUnavailableSection } =
          await import('./operations/HospitalScopeUnavailableSection');
        function Unavailable() {
          return <HospitalScopeUnavailableSection slug={slug} />;
        }
        return { Component: Unavailable };
      },
    }),
  };
}

export const adminRoutes: readonly RouteObject[] = [
  {
    index: true,
    // Kept identical to SECTION_META.overview.labelKey by
    // `administration.meta.test.ts`.
    handle: { titleKey: 'admin.section.overview' } satisfies RouteHandle,
    // Live: the work waiting on the administrator, from the live doctor,
    // appointment and conversation documents.
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { AdminOverviewSection } = await import('./overview/AdminOverviewSection');
        return { Component: AdminOverviewSection };
      },
      http: async () => {
        const { LiveAdminOverviewSection } = await import('./overview/LiveAdminOverviewSection');
        return { Component: LiveAdminOverviewSection };
      },
    }),
  },
  // Hospital figures: `GET /administration/overview` counts rows platform
  // scope cannot read, so a live build says so instead of drawing zeros.
  platformUnavailable('clinic', 'admin.section.clinic', async () => {
    const { ClinicOverviewSection } = await import('./sections/ClinicOverviewSection');
    return { Component: ClinicOverviewSection };
  }),
  /*
   * `/admin/platform` was Platform Overview until ADM-01 absorbed its panels
   * — they are §3.1 rows 3 and 4. The path stays as a redirect because it is
   * in browser histories and in landing preferences saved before the move; a
   * 404 would strand anyone holding either. No crumb: nothing renders here
   * long enough to be breadcrumbed.
   */
  {
    path: 'platform',
    element: <Navigate to={routes.admin.root} replace />,
  },
  /*
   * Doctors management (ADM-02) and the admin doctor profile (ADM-03). The
   * profile is a child route rather than a sibling so `useMatches()` builds
   * "Doctors › Doctor profile" on its own, the way Platform Settings does.
   */
  {
    path: 'doctors',
    handle: { titleKey: 'admin.section.doctors' } satisfies RouteHandle,
    children: [
      {
        index: true,
        lazy: async () => {
          const { DoctorsSection } = await import('./doctors/DoctorsSection');
          return { Component: DoctorsSection };
        },
      },
      {
        path: ':doctorId',
        handle: { titleKey: 'route.doctorProfile' } satisfies RouteHandle,
        lazy: async () => {
          const { DoctorProfilePage } = await import('./doctors/DoctorProfilePage');
          return { Component: DoctorProfilePage };
        },
      },
    ],
  },
  /*
   * Patients management (ADM-04). Same shape as doctors: the account view
   * is a child route so `useMatches()` builds "Patients › Patient account"
   * without the page having to know anything about breadcrumbs.
   */
  {
    path: 'patients',
    handle: { titleKey: 'admin.section.patients' } satisfies RouteHandle,
    children: [
      {
        index: true,
        lazy: demoOnly('patients', async () => {
          const { PatientsSection } = await import('./patients/PatientsSection');
          return { Component: PatientsSection };
        }),
      },
      {
        path: ':patientId',
        handle: { titleKey: 'route.patientAccount' } satisfies RouteHandle,
        lazy: demoOnly('patients', async () => {
          const { PatientProfilePage } = await import('./patients/PatientProfilePage');
          return { Component: PatientProfilePage };
        }),
      },
    ],
  },
  /*
   * ADM-05 lives in its own module (`../appointments`) rather than under
   * `sections/`: it is a screen with a service, a store and four dialogs of
   * its own, the same shape `phi/` took for ADM-10, not another
   * clinic-management section.
   *
   * A hospital function: `GET /admin/appointments` and its summary answer a
   * Platform Admin with 403 `hospital_scope_required`, so a live build says so.
   * Reception and the Hospital Admin workspace mount the live screen.
   */
  platformUnavailable('appointments', 'admin.section.appointments', async () => {
    const { AppointmentOversightSection } =
      await import('./appointments/AppointmentOversightSection');
    return { Component: AppointmentOversightSection };
  }),
  /*
   * Background jobs (#137): process, queue and durable failed-job health.
   * Served by the API (`GET /administration/jobs`), so live; the demo build's
   * service says "Not connected yet" rather than inventing a registry.
   */
  liveSection('jobs', 'admin.section.jobs', async () => {
    const { JobsSection } = await import('./jobs/JobsSection');
    return { Component: JobsSection };
  }),
  /*
   * Hospitals (#121): the platform's hospital inventory and its governance
   * (add, edit, status, hospital administrators). Served by the API, so
   * live; the demo build's service says "Not connected yet" rather than
   * inventing hospitals, and offers no write.
   */
  liveSection('hospitals', 'admin.section.hospitals', async () => {
    const { HospitalsSection } = await import('./hospitals/HospitalsSection');
    return { Component: HospitalsSection };
  }),
  /*
   * Insurance providers (ADR-062 D-261-04): the platform's insurer list.
   * Live, with the demo build saying "Not connected yet", like Hospitals.
   */
  liveSection('insurance', 'admin.section.insurance', async () => {
    const { InsuranceProvidersSection } = await import('./insurance/InsuranceProvidersSection');
    return { Component: InsuranceProvidersSection };
  }),
  platformUnavailable('queue', 'admin.section.queue', loadQueue),
  platformUnavailable('waiting-room', 'admin.section.waitingRoom', loadWaitingRoom),
  // Live: `/administration/staff` (paged) and its writes.
  {
    path: 'staff',
    handle: { titleKey: 'admin.section.staff' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { StaffSection } = await import('./sections/StaffSection');
        return { Component: StaffSection };
      },
      http: async () => {
        const { LiveStaffSection } = await import('./staff/LiveStaffSection');
        return { Component: LiveStaffSection };
      },
    }),
  },
  // Live: `/administration/departments`.
  {
    path: 'departments',
    handle: { titleKey: 'admin.section.departments' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { DepartmentsSection } = await import('./sections/DepartmentsSection');
        return { Component: DepartmentsSection };
      },
      http: async () => {
        const { LiveDepartmentsSection } = await import('./departments/LiveDepartmentsSection');
        return { Component: LiveDepartmentsSection };
      },
    }),
  },
  // Live: `/administration/shifts`. Read-only on the platform tier:
  // hospital-owned since #261 (D-02); a Hospital Admin manages them.
  {
    path: 'shifts',
    handle: { titleKey: 'admin.section.shifts' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { ShiftsSection } = await import('./sections/ShiftsSection');
        return { Component: ShiftsSection };
      },
      http: async () => {
        const { LiveShiftsSection } = await import('./shifts/LiveShiftsSection');
        const { usePlatformShiftStaff } = await import('./shifts/platform-staff');
        return {
          Component: function PlatformShiftsSection() {
            return <LiveShiftsSection scope="platform" staff={usePlatformShiftStaff()} />;
          },
        };
      },
    }),
  },
  /*
   * Working schedule: live over `/administration/working-days`. A literal
   * seam call (not `demoOnly`) for the same reason as Announcements below.
   */
  {
    path: 'schedule',
    handle: { titleKey: 'admin.section.schedule' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { ScheduleSection } = await import('./sections/ScheduleSection');
        return { Component: ScheduleSection };
      },
      http: async () => {
        const { LiveScheduleSection } = await import('./schedule/LiveScheduleSection');
        // The platform-wide default week (#261, D-261-06): writable here.
        return {
          Component: function PlatformScheduleSection() {
            return <LiveScheduleSection scope="platform" />;
          },
        };
      },
    }),
  },
  // Live: `/administration/holidays` (no PATCH, so no Edit live).
  {
    path: 'holidays',
    handle: { titleKey: 'admin.section.holidays' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { HolidaysSection } = await import('./sections/HolidaysSection');
        return { Component: HolidaysSection };
      },
      http: async () => {
        const { LiveHolidaysSection } = await import('./holidays/LiveHolidaysSection');
        // Read-only on the platform tier: hospital-owned since #382 (D-02).
        return {
          Component: function PlatformHolidaysSection() {
            return <LiveHolidaysSection scope="platform" />;
          },
        };
      },
    }),
  },
  // Live: `/administration/rooms`.
  {
    path: 'rooms',
    handle: { titleKey: 'admin.section.rooms' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { RoomsSection } = await import('./sections/RoomsSection');
        return { Component: RoomsSection };
      },
      http: async () => {
        const { LiveRoomsSection } = await import('./rooms/LiveRoomsSection');
        // Read-only on the platform tier: hospital-owned since #260 (D-02).
        return {
          Component: function PlatformRoomsSection() {
            return <LiveRoomsSection scope="platform" />;
          },
        };
      },
    }),
  },
  // Live: `/administration/resources`.
  {
    path: 'resources',
    handle: { titleKey: 'admin.section.resources' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { ResourcesSection } = await import('./sections/ResourcesSection');
        return { Component: ResourcesSection };
      },
      http: async () => {
        const { LiveResourcesSection } = await import('./resources/LiveResourcesSection');
        // Read-only on the platform tier: hospital-owned since #260 (D-02).
        return {
          Component: function PlatformResourcesSection() {
            return <LiveResourcesSection scope="platform" />;
          },
        };
      },
    }),
  },
  /*
   * Announcements: live over `/administration/announcements`. A literal seam
   * call (not `demoOnly`) so the demo build keeps the seeded screen and the
   * production rewrite (scripts/mock-boundary.ts) drops it from the bundle.
   */
  {
    path: 'announcements',
    handle: { titleKey: 'admin.section.announcements' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { AnnouncementsSection } = await import('./sections/AnnouncementsSection');
        return { Component: AnnouncementsSection };
      },
      http: async () => {
        const { LiveAnnouncementsSection } =
          await import('./announcements/LiveAnnouncementsSection');
        // Read-only on the platform tier: hospital-owned since #261 (D-02).
        return {
          Component: function PlatformAnnouncementsSection() {
            return <LiveAnnouncementsSection scope="platform" />;
          },
        };
      },
    }),
  },
  // Live: `/administration/policies`.
  {
    path: 'policies',
    handle: { titleKey: 'admin.section.policies' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { PoliciesSection } = await import('./sections/PoliciesSection');
        return { Component: PoliciesSection };
      },
      http: async () => {
        const { LivePoliciesSection } = await import('./policies/LivePoliciesSection');
        // Read-only on the platform tier: hospital-owned since #261 (D-02).
        return {
          Component: function PlatformPoliciesSection() {
            return <LivePoliciesSection scope="platform" />;
          },
        };
      },
    }),
  },
  /*
   * Document Templates: live over `/administration/document-templates`. A
   * literal seam call, like Announcements, so the demo screen is stripped
   * from a production bundle.
   */
  {
    path: 'templates',
    handle: { titleKey: 'admin.section.templates' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { TemplatesSection } = await import('./sections/TemplatesSection');
        return { Component: TemplatesSection };
      },
      http: async () => {
        const { LiveTemplatesSection } = await import('./templates/LiveTemplatesSection');
        return { Component: LiveTemplatesSection };
      },
    }),
  },
  /*
   * Communication Monitoring (ADM-06B). Same child-route shape as doctors
   * and patients — the viewer is nested under the section so `useMatches()`
   * builds "Communication Monitoring › Conversation" on its own.
   *
   * This parent does NOT carry its own `ContentAccessProvider` any more. It
   * used to, built as the `element` returned from this route's own `lazy` —
   * but that recreates the element on every route resolution, so navigating
   * between the index child and `:conversationId` remounted the provider and
   * reset its `useState` grant, which meant a freshly-granted access denied
   * itself the moment the viewer mounted. The grant still has to survive
   * that navigation (a reviewer's justification on the metadata table must
   * still be visible once they land in the viewer it unlocked), so
   * `ContentAccessProvider` is mounted one level up instead, in
   * `app/router/index.tsx`, as a stable `React.lazy` binding alongside
   * `AdminPhiAccessProvider` — the same fix that provider already needed for
   * the same reason. See that file for the mount.
   */
  {
    path: 'communications',
    // 'Communication Monitoring', not the shorter 'Communications' the task
    // brief's own snippet used — `administration.meta.test.ts` asserts every
    // inlined title key is identical to its `SECTION_META` label (added when
    // `CommunicationsSection` landed), and that label is the longer form.
    // Matching it here is what the test polices; drifting from it is exactly
    // the bug that test exists to catch.
    handle: { titleKey: 'admin.section.communications' } satisfies RouteHandle,
    children: [
      {
        index: true,
        // Live: the metadata table, the second-admin approval and the flags
        // queue over API §9.11 (`communications/live/`). Written as a literal
        // seam call so the production rewrite (scripts/mock-boundary.ts)
        // drops the seeded demo screen from the bundle.
        lazy: selectService<SectionLoader>({
          mock: async () => {
            const { CommunicationsSection } =
              await import('./communications/CommunicationsSection');
            return { Component: CommunicationsSection };
          },
          http: async () => {
            const { LiveCommunicationsSection } =
              await import('./communications/live/LiveCommunicationsSection');
            return { Component: LiveCommunicationsSection };
          },
        }),
      },
      {
        path: ':conversationId',
        handle: { titleKey: 'route.conversation' } satisfies RouteHandle,
        // Live: content behind a justified, second-admin-approved grant.
        lazy: selectService<SectionLoader>({
          mock: async () => {
            const { ConversationViewerPage } =
              await import('./communications/ConversationViewerPage');
            return { Component: ConversationViewerPage };
          },
          http: async () => {
            const { LiveConversationViewerPage } =
              await import('./communications/live/LiveConversationViewerPage');
            return { Component: LiveConversationViewerPage };
          },
        }),
      },
    ],
  },
  /*
   * System Logs (ADM-07). Its own module rather than a `sections/` file, the
   * shape ADM-05 and ADM-01 took: a screen with a service, a taxonomy and a
   * drawer of its own is not a clinic-management section.
   */
  {
    path: 'logs',
    handle: { titleKey: 'admin.section.logs' } satisfies RouteHandle,
    // Live: the audit ledger, `GET /audit-events` (API §14).
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { SystemLogsSection } = await import('./logs/SystemLogsSection');
        return { Component: SystemLogsSection };
      },
      http: async () => {
        const { LiveSystemLogsSection } = await import('./logs/live/LiveSystemLogsSection');
        return { Component: LiveSystemLogsSection };
      },
    }),
  },
  /*
   * Admin Reports (ADM-08), the last §3 screen. Its own module for the same
   * reason ADM-01, ADM-05 and ADM-07 have one: it carries a derivation layer,
   * a service and a widget shell of its own, none of which is clinic
   * management.
   *
   * Still demo-only: every `/reports` route is guarded by
   * `appointments.manageOwn` and scoped to the caller's own `doctors` row,
   * and that capability is outside the admin role's ceiling — no
   * administrator-level report exists in the API yet.
   */
  section('reports', 'admin.section.reports', async () => {
    const { ReportsSection } = await import('./reports/ReportsSection');
    return { Component: ReportsSection };
  }),
  // Live: the caller's own account, `GET /me/profile` (read-only).
  {
    path: 'profile',
    handle: { titleKey: 'admin.section.profile' } satisfies RouteHandle,
    lazy: selectService<SectionLoader>({
      mock: async () => {
        const { AdminProfileSection } = await import('./sections/AdminProfileSection');
        return { Component: AdminProfileSection };
      },
      http: async () => {
        const { LiveProfileSection } = await import('./profile/LiveProfileSection');
        return { Component: LiveProfileSection };
      },
    }),
  },
  {
    path: 'settings',
    handle: { titleKey: 'admin.section.settings' } satisfies RouteHandle,
    children: [
      {
        index: true,
        lazy: async () => {
          const { AdminSettingsSection } = await import('./sections/settings/AdminSettingsSection');
          return { Component: AdminSettingsSection };
        },
      },
      {
        path: ':panel',
        lazy: async () => {
          const { AdminSettingsSection } = await import('./sections/settings/AdminSettingsSection');
          return { Component: AdminSettingsSection };
        },
      },
    ],
  },
];

/*
 * "My Settings" (`/admin/preferences/:section`) reuses the doctor Settings
 * Center wholesale. That is a cross-feature dependency, which §3.4 forbids
 * between feature modules, so the route is composed in the APP layer
 * instead — the same sanctioned seam that wires shell badges and search.
 * See `adminPreferencesRoute` in `app/router/index.tsx`.
 */
