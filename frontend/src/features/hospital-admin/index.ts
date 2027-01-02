/**
 * The Hospital Admin workspace (#120) — an administrator whose server-side
 * scope is one hospital. See `routes.tsx` for how it is mounted and
 * `service.ts` for the API it reads.
 */
export {
  hospitalAdminDoctorEmploymentsRoute,
  hospitalAdminHomeRoute,
  hospitalAdminManagementRoutes,
  hospitalAdminRecordIssuesRoute,
  hospitalAdminReportsRoute,
  hospitalAdminStaffingRoute,
} from './routes';

/** For the patient's drawer, which the router composes from several features. */
export { TreatingDoctorsPanel } from './components/TreatingDoctorsPanel';
