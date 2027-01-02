import { lazy, Suspense, type ReactNode } from 'react';

import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  type RouteObject,
} from 'react-router-dom';

import { Spinner } from '@/components/feedback';
import { adminRoutes, clinicOperationsLoaders } from '@/features/admin/routes';
import { authRoutes } from '@/features/auth';
import { aiRoutes } from '@/features/doctor/ai';
import { appointmentsRoutes } from '@/features/doctor/appointments';
import { clinicRoutes } from '@/features/doctor/clinic';
import { dashboardRoutes } from '@/features/doctor/dashboard';
import { labsRoutes } from '@/features/doctor/labs';
import { medicalRecordsRoutes } from '@/features/doctor/medical-records';
import { messagingRoutes } from '@/features/doctor/messaging';
import { notificationsRoutes } from '@/features/doctor/notifications';
import { patientsRoutes } from '@/features/doctor/patients';
import { pharmacyRoutes } from '@/features/doctor/pharmacy';
import { reportsRoutes } from '@/features/doctor/reports';
import { settingsRoutes } from '@/features/doctor/settings';
import {
  hospitalAdminDoctorEmploymentsRoute,
  hospitalAdminHomeRoute,
  hospitalAdminManagementRoutes,
  hospitalAdminRecordIssuesRoute,
  hospitalAdminReportsRoute,
  hospitalAdminStaffingRoute,
} from '@/features/hospital-admin';
import { StaffHomePage, type StaffRole } from '@/features/staff';
import { useT } from '@/i18n';
import {
  adminNavigation,
  AppShell,
  doctorNavigation,
  hospitalAdminNavigation,
  laboratoryNavigation,
  pharmacyNavigation,
  receptionNavigation,
  type NavigationConfig,
  type RouteHandle,
  WorkspaceLinksProvider,
} from '@/layouts';
import {
  PRACTITIONER_SETTINGS_SECTIONS,
  routes,
  STAFF_SETTINGS_SECTIONS,
  type DoctorSettingsSection,
} from '@/routes';
import { workspaceFor } from '@/routes/workspaces';

import { NotFoundPage, ForbiddenPage, RouteErrorPage } from '../error-boundary/ErrorPages';
import { TwoFactorDeadlineNotice } from '../TwoFactorDeadlineNotice';

import { RequireAuth, RequirePermission, RequireRole } from './guards';
import { LegacyAdministrationRoute } from './LegacyAdministrationRoute';
import { OwnHospital } from './OwnHospital';
import { RequireAdminScope } from './RequireAdminScope';
import { RootRedirect } from './RootRedirect';
import { ShellBadgesProvider } from './ShellBadgesProvider';

/**
 * The search seams — lazily mounted so neither area's datasets land in the
 * entry chunk. Each fills the shell's domain-free ShellSearchContext, which
 * the shared navbar search reads; a shell that mounts neither gets a field
 * that answers every query with "No matches", which is what the doctor
 * workspace did until D-26.
 */
const AdminSearchProvider = lazy(() =>
  import('./AdminShellSearchProvider').then((module) => ({
    default: module.AdminShellSearchProvider,
  })),
);

/*
 * The doctor's provider is small; the index itself loads only when the search
 * field is first engaged (see DoctorShellSearchProvider, NEW-21).
 */
const DoctorSearchProvider = lazy(() =>
  import('./DoctorShellSearchProvider').then((module) => ({
    default: module.DoctorShellSearchProvider,
  })),
);

/**
 * PHI elevation gate (ADM-10) — wraps the whole admin area so a single
 * justification prompt serves every screen and a grant is visible across
 * them. Lazy for the same reason as the search seam: it pulls the
 * administration query layer.
 */
const AdminPhiAccessProvider = lazy(() =>
  // RM M40.5: a production build gets the server-only gate, which keeps no
  // client-side grant or log; the demo's elevation flow and the seeded store
  // it logs to are not in that bundle. The test folds at build time.
  import.meta.env.MEDORA_MOCKS_STRIPPED === true
    ? import('@/features/admin/phi/ServerPhiAccessProvider').then((module) => ({
        default: module.ServerPhiAccessProvider,
      }))
    : import('@/features/admin/phi').then((module) => ({ default: module.PhiAccessProvider })),
);

/**
 * Content-access gate (ADM-06B) — same reasoning as `AdminPhiAccessProvider`
 * just above: a single justification prompt serves every communications
 * screen and the grant it produces must be visible across them. It has to
 * be a stable element held in a module-level binding, not one built inside
 * a route's own `lazy` (that gets recreated on every route resolution, so
 * `<Outlet />` navigations between the conversation list and the viewer
 * would remount the provider and drop the grant with it — see
 * `features/admin/routes.tsx` for the fuller history). Mounted here, above
 * every route in `adminRoutes`, it outlives that navigation. Lazy for the
 * same reason as its siblings: it pulls the communications query layer.
 */
const AdminContentAccessProvider =
  // RM M40.5: every screen that asks this gate for a grant is demo-only
  // (`features/admin/routes.tsx`), so a production build mounts no gate and
  // carries no browser-side grant store (`communications.api.ts` kept them in
  // localStorage). Content access becomes server-authorised with M20.7's
  // hospital-scoped routes, not before.
  import.meta.env.MEDORA_MOCKS_STRIPPED === true
    ? ({ children }: { children: ReactNode }) => children
    : lazy(() =>
        import('@/features/admin/communications/ContentAccessProvider').then((module) => ({
          default: module.ContentAccessProvider,
        })),
      );

function AreaFallback() {
  const t = useT();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background">
      <Spinner size="lg" label={t('shell.loadingAdministration')} />
    </div>
  );
}

/**
 * Route tree — FRONTEND_ARCHITECTURE.md §5.1 / UX §1.3.
 * The public/auth branch (guest pages + lock screen) is owned by the auth
 * feature and spread in as `authRoutes`. The doctor branch renders one
 * AppShell instance (role layout route, §4) with feature modules mounted as
 * lazy chunks; remaining doctor sections are in-shell placeholders until their
 * features land, each carrying its breadcrumb `handle.crumb`.
 */

/**
 * `/admin/preferences/:section` — the admin's personal settings, which reuse
 * the doctor Settings Center wholesale (same nav, sections, save flows); only
 * the section-path builder differs so deep links stay inside /admin.
 *
 * Composed HERE rather than inside the admin feature because §3.4 forbids one
 * feature module importing another; the app layer is the sanctioned composer
 * (the same reason ShellBadgesProvider and the search providers live here).
 */
const ADMIN_PREFERENCES_TITLE = 'My Preferences';
const ADMIN_PREFERENCES_CAPTION =
  'Your own account, security and display preferences. Platform-wide configuration is under Settings in the sidebar.';

const adminPreferencesRoute: RouteObject = {
  path: 'preferences',
  // "Preferences", not "Settings": the sidebar's Settings is Platform
  // Settings (/admin/settings). Two pages both titled Settings was the
  // ambiguity this naming removes. The crumb is the localized section label.
  handle: { titleKey: 'admin.section.preferences' } satisfies RouteHandle,
  children: [
    {
      index: true,
      // Account, not Profile: the practitioner profile is not offered here (DEC-007).
      element: <Navigate to={`${routes.admin.section('preferences')}/account`} replace />,
    },
    {
      path: ':section',
      lazy: async () => {
        const [{ SettingsPage }, { SETTINGS_SECTIONS }] = await Promise.all([
          import('@/features/doctor/settings/pages/SettingsPage'),
          import('@/features/doctor/settings/model/types'),
        ]);
        const buildSectionPath = (section: DoctorSettingsSection) =>
          `${routes.admin.section('preferences')}/${section}`;
        const sections = SETTINGS_SECTIONS.map((meta) => meta.id).filter(
          (id) => !PRACTITIONER_SETTINGS_SECTIONS.includes(id),
        );
        return {
          Component: () => (
            <SettingsPage
              buildSectionPath={buildSectionPath}
              backHref={routes.admin.root}
              sections={sections}
              title={ADMIN_PREFERENCES_TITLE}
              caption={ADMIN_PREFERENCES_CAPTION}
            />
          ),
        };
      },
    },
  ],
};

/*
 * ── Hospital Admin workspace (#120) ─────────────────────────────────────
 *
 * An administrator whose server-side scope is one hospital
 * (`adminScope.type === 'hospital'` on `GET /auth/session`). Its own tree,
 * shell and navigation, separate from the platform tier at `/admin`: the
 * scope guard sends a Hospital Admin who opens an `/admin` URL here, and a
 * Platform Admin who opens one of these back to `/admin`. The server is the
 * boundary either way — it refuses platform routes to a Hospital Admin and
 * confines every hospital route to that administrator's own hospital.
 */

/**
 * The doctor's Notifications page for the front desk and the Hospital Admin:
 * the bell shows the newest few, and a notice they must act on (the
 * appointments a doctor left) has to stay within reach. Own notices only, as
 * in the bell, so no capability beyond the workspace's own guard.
 */
function staffNotificationsRoute(home: string): RouteObject {
  return {
    path: 'notifications',
    handle: { titleKey: 'nav.notifications' } satisfies RouteHandle,
    lazy: async () => {
      const { NotificationsPage } =
        await import('@/features/doctor/notifications/pages/NotificationsPage');
      return { Component: () => <NotificationsPage staffHome={home} /> };
    },
  };
}

const HOSPITAL_ADMIN_LINKS = {
  settings: routes.hospitalAdmin.preferences(),
  sidebarSettings: routes.hospitalAdmin.preferences(),
  profile: null,
} as const;

/** The administrator's own account preferences — the same Settings Center sections as `/admin/preferences`. */
const hospitalAdminPreferencesRoute: RouteObject = {
  path: 'preferences',
  handle: { titleKey: 'admin.section.preferences' } satisfies RouteHandle,
  children: [
    { index: true, element: <Navigate to={routes.hospitalAdmin.preferences()} replace /> },
    {
      path: ':section',
      lazy: async () => {
        const [{ SettingsPage }, { SETTINGS_SECTIONS }] = await Promise.all([
          import('@/features/doctor/settings/pages/SettingsPage'),
          import('@/features/doctor/settings/model/types'),
        ]);
        const sections = SETTINGS_SECTIONS.map((meta) => meta.id).filter(
          (id) => !PRACTITIONER_SETTINGS_SECTIONS.includes(id),
        );
        return {
          Component: () => (
            <SettingsPage
              buildSectionPath={(section) => routes.hospitalAdmin.preferences(section)}
              backHref={routes.hospitalAdmin.root}
              sections={sections}
            />
          ),
        };
      },
    },
  ],
};

const hospitalAdminWorkspace: RouteObject = {
  element: <RequireRole role="admin" />,
  children: [
    {
      element: <RequireAdminScope tier="hospital" />,
      children: [
        {
          path: routes.hospitalAdmin.root,
          element: (
            <WorkspaceLinksProvider links={HOSPITAL_ADMIN_LINKS}>
              <ShellBadgesProvider
                platformBadges={false}
                notificationsHref={routes.hospitalAdmin.notifications}
              >
                <Suspense fallback={<AreaFallback />}>
                  <AppShell config={hospitalAdminNavigation} />
                </Suspense>
              </ShellBadgesProvider>
            </WorkspaceLinksProvider>
          ),
          children: [
            hospitalAdminHomeRoute,
            {
              // The capability every hospital administration endpoint requires.
              element: <RequirePermission permission="settings.manageSystem" />,
              children: [...hospitalAdminManagementRoutes],
            },
            {
              // Both capabilities the screen's two endpoints require: the
              // masked directory (`patients.view`) and the link itself.
              element: <RequirePermission permission="patients.manageAccounts" />,
              children: [
                {
                  element: <RequirePermission permission="patients.view" />,
                  children: [
                    {
                      path: 'patients',
                      handle: { titleKey: 'hospitalAdmin.nav.accountLinking' } satisfies RouteHandle,
                      lazy: async () => {
                        const { HospitalAccountLinkingPage } =
                          await import('./HospitalAccountLinkingPage');
                        return { Component: HospitalAccountLinkingPage };
                      },
                    },
                  ],
                },
              ],
            },
            // Rooms and resources (#120): hospital-owned since backend #260
            // (D-02). The same live boards the platform tier shows read-only,
            // mounted in the scope that manages them. The routes are
            // `@Roles('admin')` + `@HospitalScope()` and ask for no capability,
            // so no guard beyond the admin role; the server confines every
            // read and write to this administrator's own hospital. A room names
            // one of that hospital's departments (#287).
            {
              path: 'rooms',
              handle: { titleKey: 'admin.section.rooms' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveRoomsSection } =
                  await import('@/features/admin/rooms/LiveRoomsSection');
                return {
                  Component: () => (
                    <OwnHospital>
                      {(id) => <LiveRoomsSection scope="hospital" ownHospitalId={id} />}
                    </OwnHospital>
                  ),
                };
              },
            },
            {
              path: 'resources',
              handle: { titleKey: 'admin.section.resources' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveResourcesSection } =
                  await import('@/features/admin/resources/LiveResourcesSection');
                return { Component: () => <LiveResourcesSection scope="hospital" /> };
              },
            },
            // Shifts, working week, holidays, announcements and policies (#120, #261):
            // hospital-owned since D-02 (backend #376, #377, #382). Like rooms,
            // the routes are `@Roles('admin')` + `@HospitalScope()` with no
            // capability, so no guard beyond the admin role; the server takes
            // the hospital from this administrator's assignment for every
            // write. The shift planner names this hospital's staff
            // affiliations (`roles.manage`) and explains it when it cannot.
            {
              path: 'shifts',
              handle: { titleKey: 'admin.section.shifts' } satisfies RouteHandle,
              lazy: async () => {
                const { HospitalShiftsSection } = await import('./HospitalShiftsSection');
                return { Component: HospitalShiftsSection };
              },
            },
            {
              // GET answers this hospital's week (or the platform default
              // until its first save); PUT saves this hospital's own week.
              path: 'schedule',
              handle: { titleKey: 'admin.section.schedule' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveScheduleSection } =
                  await import('@/features/admin/schedule/LiveScheduleSection');
                return {
                  Component: () => (
                    <OwnHospital>
                      {(id) => <LiveScheduleSection scope="hospital" ownHospitalId={id} />}
                    </OwnHospital>
                  ),
                };
              },
            },
            {
              path: 'holidays',
              handle: { titleKey: 'admin.section.holidays' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveHolidaysSection } =
                  await import('@/features/admin/holidays/LiveHolidaysSection');
                return {
                  Component: () => (
                    <OwnHospital>
                      {(id) => <LiveHolidaysSection scope="hospital" ownHospitalId={id} />}
                    </OwnHospital>
                  ),
                };
              },
            },
            {
              path: 'announcements',
              handle: { titleKey: 'admin.section.announcements' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveAnnouncementsSection } =
                  await import('@/features/admin/announcements/LiveAnnouncementsSection');
                return {
                  Component: () => (
                    <OwnHospital>
                      {(id) => <LiveAnnouncementsSection scope="hospital" ownHospitalId={id} />}
                    </OwnHospital>
                  ),
                };
              },
            },
            {
              path: 'policies',
              handle: { titleKey: 'admin.section.policies' } satisfies RouteHandle,
              lazy: async () => {
                const { LivePoliciesSection } =
                  await import('@/features/admin/policies/LivePoliciesSection');
                return {
                  Component: () => (
                    <OwnHospital>
                      {(id) => <LivePoliciesSection scope="hospital" ownHospitalId={id} />}
                    </OwnHospital>
                  ),
                };
              },
            },
            // Queue and waiting room (#120, #122): a hospital's own (F-01,
            // OD-07). The reads admit admin and reception, the writes (advance,
            // remove, assign a room, call, seat) only admin, all
            // `@HospitalScope()`: this is the one workspace that may make them.
            // The boards show their writes by role, so the same components
            // reception mounts read-only offer them here.
            {
              path: 'queue',
              handle: { titleKey: 'nav.queue' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveQueueSection } =
                  await import('@/features/admin/operations/LiveQueueSection');
                return { Component: LiveQueueSection };
              },
            },
            {
              path: 'waiting-room',
              handle: { titleKey: 'nav.waitingRoom' } satisfies RouteHandle,
              lazy: async () => {
                const { LiveWaitingRoomSection } =
                  await import('@/features/admin/operations/LiveWaitingRoomSection');
                return { Component: LiveWaitingRoomSection };
              },
            },
            // Appointments (#120 journey 5): the admin oversight screen, on
            // this hospital's clock (`HospitalAppointmentsSection`).
            // `/admin/appointments` is `can:appointments.reassign` +
            // `@HospitalScope()` (list, summary, nudge, reassign), so the deep
            // link needs the same capability. Administrative cancel also needs
            // `appointments.cancelAdministratively`, which the screen checks
            // itself. Reassign lists the server's own candidates for the row (#309).
            // Patient identifiers on its rows go through the ADM-10 gate, as on
            // reception's mount, so they render masked rather than unguarded.
            {
              element: <RequirePermission permission="appointments.reassign" />,
              children: [
                {
                  element: (
                    <Suspense fallback={<AreaFallback />}>
                      <AdminPhiAccessProvider>
                        <Outlet />
                      </AdminPhiAccessProvider>
                    </Suspense>
                  ),
                  children: [
                    {
                      path: 'appointments',
                      handle: { titleKey: 'nav.appointments' } satisfies RouteHandle,
                      lazy: async () => {
                        const { HospitalAppointmentsSection } =
                          await import('./HospitalAppointmentsSection');
                        return { Component: HospitalAppointmentsSection };
                      },
                    },
                  ],
                },
              ],
            },
            // Staffing (#120 Part B): employments and affiliations at this hospital.
            hospitalAdminStaffingRoute,
            // Audit (#120): this hospital's slice of the ledger. `GET /audit-events`
            // and `/:eventId` are `can:logs.view` + `@HospitalScope()`: the server
            // returns only this hospital's events and answers another hospital's
            // event 404 (`backend/test/hospital-staffing.e2e-spec.ts`). The export
            // stays platform-tier, and the section does not offer it.
            {
              element: <RequirePermission permission="logs.view" />,
              children: [
                {
                  path: 'audit',
                  handle: { titleKey: 'admin.section.logs' } satisfies RouteHandle,
                  lazy: async () => {
                    const { LiveSystemLogsSection } =
                      await import('@/features/admin/logs/live/LiveSystemLogsSection');
                    return { Component: LiveSystemLogsSection };
                  },
                },
              ],
            },
            {
              element: <RequirePermission permission="doctors.manage" />,
              children: [hospitalAdminDoctorEmploymentsRoute],
            },
            // The record issues doctors report (API §6.9), this hospital's only.
            hospitalAdminRecordIssuesRoute,
            // Reports (#120 journey 6): unavailable until #289; calls no API.
            hospitalAdminReportsRoute,
            staffNotificationsRoute(routes.hospitalAdmin.root),
            hospitalAdminPreferencesRoute,
            { path: '*', element: <NotFoundPage /> },
          ],
        },
      ],
    },
  ],
};

/*
 * ── Staff workspaces (DEC-006a) ────────────────────────────────────────────
 *
 * Reception, Laboratory and Pharmacy, each in its own guarded area under the
 * shared AppShell. The screens they share with other areas are composed here,
 * where §3.4 allows importing more than one feature: appointment oversight
 * (admin), the test catalogue (labs), the Settings Center (doctor settings,
 * filtered to `STAFF_SETTINGS_SECTIONS`). The guard decides which tree is
 * drawn; the server decides, per request, what the role may read or do.
 */

function staffSettingsRoute(role: StaffRole): RouteObject {
  const workspace = workspaceFor(role);
  return {
    path: 'settings',
    handle: { titleKey: 'shell.settings' } satisfies RouteHandle,
    children: [
      { index: true, element: <Navigate to={workspace.settings()} replace /> },
      {
        path: ':section',
        lazy: async () => {
          const { SettingsPage } = await import('@/features/doctor/settings/pages/SettingsPage');
          return {
            Component: () => (
              <SettingsPage
                buildSectionPath={(section) => workspace.settings(section)}
                backHref={workspace.home}
                sections={STAFF_SETTINGS_SECTIONS}
              />
            ),
          };
        },
      },
    ],
  };
}

/*
 * Capability-guarded to match the sidebar: an administrator can revoke
 * `patients.view` from a staff role, and a deep link must not outlive that.
 */
const staffDirectoryRoute: RouteObject = {
  element: <RequirePermission permission="patients.view" />,
  children: [
    {
      path: 'patients',
      handle: { titleKey: 'route.patientDirectory' } satisfies RouteHandle,
      lazy: async () => {
        const { MaskedDirectoryPage } = await import('@/features/staff');
        return { Component: MaskedDirectoryPage };
      },
    },
  ],
};

function staffWorkspace(
  role: StaffRole,
  config: NavigationConfig,
  extra: readonly RouteObject[],
  wrap: (shell: JSX.Element) => JSX.Element = (shell) => shell,
): RouteObject {
  return {
    element: <RequireRole role={role} />,
    children: [
      {
        path: workspaceFor(role).root,
        element: (
          <ShellBadgesProvider>
            <Suspense fallback={<AreaFallback />}>{
              wrap(
                <AppShell
                  config={config}
                  notice={<TwoFactorDeadlineNotice href={workspaceFor(role).settings('security')} />}
                />,
              )
            }</Suspense>
          </ShellBadgesProvider>
        ),
        children: [
          { index: true, element: <StaffHomePage role={role} /> },
          ...extra,
          staffDirectoryRoute,
          staffSettingsRoute(role),
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  };
}

const receptionWorkspace = staffWorkspace(
  'reception',
  receptionNavigation,
  [
    staffNotificationsRoute(routes.reception.root),
    {
      // Same capability as the sidebar item: a revoked grant closes the deep link too.
      element: <RequirePermission permission="appointments.reassign" />,
      children: [
        {
          // ADM-05's screen, unchanged: its actions are capability-gated, so a
          // role without `appointments.cancelAdministratively` gets no cancel.
          path: 'appointments',
          handle: { titleKey: 'nav.appointments' } satisfies RouteHandle,
          lazy: async () => {
            const { AppointmentOversightSection } = await import(
              '@/features/admin/appointments/AppointmentOversightSection'
            );
            return { Component: AppointmentOversightSection };
          },
        },
      ],
    },
    /*
     * The admin area's Queue and Waiting Room screens, unchanged — the same
     * components through the same demo/live loader. Reception owns them in
     * the sidebar; the server admits reception to their two read endpoints
     * and nothing else under /administration.
     */
    {
      path: 'queue',
      handle: { titleKey: 'admin.section.queue' } satisfies RouteHandle,
      lazy: clinicOperationsLoaders.queue,
    },
    {
      path: 'waiting-room',
      handle: { titleKey: 'admin.section.waitingRoom' } satisfies RouteHandle,
      lazy: clinicOperationsLoaders.waitingRoom,
    },
    /*
     * The reschedule-request queue (ADR-049, #94): the doctor's screen in its
     * desk form. Same capability as the API and the sidebar item, so a
     * revoked grant closes the deep link too. The server scopes the queue to
     * the receptionist's hospital (403 `hospital_scope_required` without
     * one); the page sends no hospital and offers no picker.
     */
    {
      element: <RequirePermission permission="appointments.manageOwn" />,
      children: [
        {
          path: 'reschedule-requests',
          handle: { titleKey: 'route.rescheduleRequests' } satisfies RouteHandle,
          lazy: async () => {
            const { RescheduleRequestsPage } =
              await import('@/features/doctor/appointments/pages/RescheduleRequestsPage');
            return { Component: () => <RescheduleRequestsPage workspace="reception" /> };
          },
        },
      ],
    },
  ],
  // Identifiers on the oversight rows go through the ADM-10 gate; reception
  // holds no reveal capability, so they stay masked.
  (shell) => <AdminPhiAccessProvider>{shell}</AdminPhiAccessProvider>,
);

const laboratoryWorkspace = staffWorkspace('laboratory', laboratoryNavigation, [
  {
    element: <RequirePermission permission="labs.review" />,
    children: [
      {
        path: 'catalogue',
        handle: { titleKey: 'nav.testCatalogue' } satisfies RouteHandle,
        lazy: async () => {
          const { loadLabCataloguePage } = await import('@/features/doctor/labs');
          return { Component: await loadLabCataloguePage() };
        },
      },
    ],
  },
]);

const pharmacyWorkspace = staffWorkspace('pharmacy', pharmacyNavigation, []);

/**
 * Development-only tools — on the local dev server, never in a build.
 *
 * Gated on `import.meta.env.MEDORA_THEME_PLAYGROUND`, a compile-time constant
 * vite.config.ts sets to `true` ONLY for `vite` (the dev server) with
 * `VITE_APP_ENV=development`. NOT `import.meta.env.DEV`: the public Vercel demo
 * runs `npm run build:demo`, which sets NODE_ENV=development and makes `DEV`
 * true, and a `DEV` gate once compiled this route into that deployment.
 *
 * In every `vite build` the constant is `false`, this array is `[]`, and Rollup
 * drops the dynamic import with the whole feature; the
 * themePlaygroundBoundaryPlugin then fails the build if any playground code
 * survives anyway (scripts/theme-playground-boundary.ts). The path is a literal
 * (it mirrors `THEME_PLAYGROUND_PATH`) because importing it from the feature
 * would put the feature in the production graph. Public, not behind
 * `RequireAuth`: it shows sample data only and touches no API or preference.
 */
const devOnlyRoutes: readonly RouteObject[] =
  import.meta.env.MEDORA_THEME_PLAYGROUND === true
    ? [
        {
          path: '/dev/theme-playground',
          lazy: async () => {
            const { ThemePlaygroundPage } = await import('@/features/theme-playground');
            return { Component: ThemePlaygroundPage };
          },
        },
      ]
    : [];

/**
 * The tree itself, exported so the composition it declares can be asserted:
 * `features/admin/routes.test.tsx` checks that the admin area really is
 * mounted under `/admin` here, which no test that re-declares the nesting for
 * itself can see. `AppRouter` is its only other consumer.
 */
export const appRoutes: readonly RouteObject[] = [
  {
    errorElement: <RouteErrorPage />,
    children: [
      // ── Public ────────────────────────────────────────────────
      { path: routes.root, element: <RootRedirect /> },
      ...authRoutes,
      { path: routes.forbidden, element: <ForbiddenPage /> },
      { path: routes.notFound, element: <NotFoundPage /> },
      ...devOnlyRoutes,

      // ── Protected: authenticated staff ───────────────────────
      {
        element: <RequireAuth />,
        children: [
          // Pre-Phase-B admin URLs. The area used to live under /doctor
          // because Phase 17 built it doctor-facing; it has been admin-only
          // since Phase 19 and moved to /admin in Phase B. Existing links
          // and bookmarks are redirected rather than 404'd.
          {
            path: `${routes.legacy.administrationRoot}/*`,
            element: <LegacyAdministrationRoute />,
          },
          // ── Doctor workspace (AppShell) ─────────────────────────
          {
            element: <RequireRole role="doctor" />,
            children: [
              {
                path: routes.doctor.root,
                element: (
                  <ShellBadgesProvider>
                    <Suspense fallback={<AreaFallback />}>
                      <DoctorSearchProvider>
                        <AppShell
                          config={doctorNavigation}
                          notice={
                            <TwoFactorDeadlineNotice href={routes.doctor.settings('security')} />
                          }
                        />
                      </DoctorSearchProvider>
                    </Suspense>
                  </ShellBadgesProvider>
                ),
                children: [
                  { index: true, element: <Navigate to={routes.doctor.overview} replace /> },
                  dashboardRoutes,
                  ...patientsRoutes,
                  ...appointmentsRoutes,
                  ...medicalRecordsRoutes,
                  ...labsRoutes,
                  ...pharmacyRoutes,
                  // D-09: defence in depth — the page itself is the unavailable
                  // state in a production build, and still needs `ai.use`.
                  { element: <RequirePermission permission="ai.use" />, children: [...aiRoutes] },
                  ...clinicRoutes,
                  ...messagingRoutes,
                  ...notificationsRoutes,
                  ...settingsRoutes,
                  ...reportsRoutes,
                  { path: '*', element: <NotFoundPage /> },
                ],
              },
            ],
          },
          // ── Admin workspace (same AppShell, admin config) ───────
          // The platform tier (#120): a Hospital Admin is sent to
          // /hospital-admin, and an administrator with no scope is told so.
          {
            element: <RequireRole role="admin" />,
            children: [
              {
                element: <RequireAdminScope tier="platform" />,
                children: [
                  {
                    path: routes.admin.root,
                    element: (
                      <ShellBadgesProvider>
                        <Suspense fallback={<AreaFallback />}>
                          <AdminSearchProvider>
                            <AdminPhiAccessProvider>
                              <AdminContentAccessProvider>
                                <AppShell config={adminNavigation} />
                              </AdminContentAccessProvider>
                            </AdminPhiAccessProvider>
                          </AdminSearchProvider>
                        </Suspense>
                      </ShellBadgesProvider>
                    ),
                    children: [
                      ...adminRoutes,
                      adminPreferencesRoute,
                      { path: '*', element: <NotFoundPage /> },
                    ],
                  },
                ],
              },
            ],
          },
          hospitalAdminWorkspace,
          receptionWorkspace,
          laboratoryWorkspace,
          pharmacyWorkspace,
        ],
      },

      // ── Fallback ──────────────────────────────────────────────
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

const router = createBrowserRouter([...appRoutes]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
