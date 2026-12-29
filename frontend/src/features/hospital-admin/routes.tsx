import type { RouteObject } from 'react-router-dom';

import type { MessageKey } from '@/i18n';
import type { RouteHandle } from '@/layouts';

import type { EntityKind } from './model/types';

/**
 * The Hospital Admin workspace's routes (#120), mounted by the app router
 * under `/hospital-admin` behind the admin-role and hospital-scope guards.
 *
 * The management routes are composed by the app router inside a
 * `settings.manageSystem` guard — the capability every hospital
 * administration endpoint requires — so a deep link does not outlive a
 * withdrawn grant. The landing page stays open: it explains a missing grant
 * instead of answering 403.
 */

function collection(kind: EntityKind, titleKey: MessageKey): RouteObject {
  return {
    path: kind,
    handle: { titleKey } satisfies RouteHandle,
    children: [
      {
        index: true,
        lazy: async () => {
          const { EntityListPage } = await import('./pages/EntityListPage');
          return { Component: () => <EntityListPage kind={kind} /> };
        },
      },
      {
        path: ':id',
        handle: { titleKey: 'hospitalAdmin.detail.crumb' } satisfies RouteHandle,
        lazy: async () => {
          const { EntityDetailPage } = await import('./pages/EntityDetailPage');
          return { Component: () => <EntityDetailPage kind={kind} /> };
        },
      },
    ],
  };
}

export const hospitalAdminHomeRoute: RouteObject = {
  index: true,
  lazy: async () => {
    const { HospitalAdminHomePage } = await import('./pages/HospitalAdminHomePage');
    return { Component: HospitalAdminHomePage };
  },
};

export const hospitalAdminManagementRoutes: readonly RouteObject[] = [
  collection('clinics', 'hospitalAdmin.nav.clinics'),
  collection('locations', 'hospitalAdmin.nav.locations'),
  collection('departments', 'hospitalAdmin.nav.departments'),
  // Insurance coverage (WEB-14, OD-14): the same capability as the rest of this list.
  {
    path: 'insurance',
    handle: { titleKey: 'hospitalAdmin.nav.insurance' } satisfies RouteHandle,
    lazy: async () => {
      const { InsuranceCoveragePage } = await import('./pages/InsuranceCoveragePage');
      return { Component: InsuranceCoveragePage };
    },
  },
];

/**
 * Staffing (#120 Part B). The landing page stays open inside the workspace:
 * it shows each part only for the capability its endpoints require
 * (`doctors.manage`, `roles.manage`) and explains a missing one.
 */
export const hospitalAdminStaffingRoute: RouteObject = {
  path: 'staffing',
  handle: { titleKey: 'hospitalAdmin.nav.staffing' } satisfies RouteHandle,
  lazy: async () => {
    const { StaffingPage } = await import('./pages/StaffingPage');
    return { Component: StaffingPage };
  },
};

/**
 * Reported record issues (API §6.9). `/admin/record-issues` is
 * `@Roles('admin')` + `@HospitalScope()` and asks for no capability, so
 * nothing gates the page beyond the workspace.
 */
export const hospitalAdminRecordIssuesRoute: RouteObject = {
  path: 'record-issues',
  handle: { titleKey: 'hospitalAdmin.nav.recordIssues' } satisfies RouteHandle,
  lazy: async () => {
    const { RecordIssuesPage } = await import('./pages/RecordIssuesPage');
    return { Component: RecordIssuesPage };
  },
};

/**
 * Hospital reports (#120 journey 6): an explicit unavailable state. No
 * administrator-level, hospital-scoped report endpoint exists (#289); the
 * page calls no API. Gated only by the workspace (admin role, hospital scope).
 */
export const hospitalAdminReportsRoute: RouteObject = {
  path: 'reports',
  handle: { titleKey: 'nav.reports' } satisfies RouteHandle,
  lazy: async () => {
    const { HospitalReportsPage } = await import('./pages/HospitalReportsPage');
    return { Component: HospitalReportsPage };
  },
};

/**
 * One doctor's employment record. Composed by the app router inside a
 * `doctors.manage` guard — the capability `GET /doctors/{id}/employments`
 * requires — so a deep link does not outlive a withdrawn grant.
 */
export const hospitalAdminDoctorEmploymentsRoute: RouteObject = {
  path: 'staffing/doctors/:doctorId',
  handle: { titleKey: 'hospitalAdmin.staffing.employment.title' } satisfies RouteHandle,
  lazy: async () => {
    const { DoctorEmploymentsPage } = await import('./pages/DoctorEmploymentsPage');
    return { Component: DoctorEmploymentsPage };
  },
};
