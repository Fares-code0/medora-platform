/**
 * Public API — authorization (RM M7.1, M7.2).
 *
 * The three placeholder implementations are deliberately not exported.
 * Modules inject `ROLE_REPOSITORY`, `PERMISSION_CACHE` and
 * `PATIENT_ASSIGNMENT_REPOSITORY` and depend on the interfaces, so M5
 * and M6 can replace what sits behind each token without touching a
 * single call site — the same contract `shared/audit` has held since M2.
 */

export {
  PERMISSIONS,
  PERMISSION_CAPABILITIES,
  PERMISSION_GROUPS,
  PHI_CAPABILITIES,
  PLATFORM_ROLES,
  SEEDED_MATRIX,
  bundleFor,
  findCapability,
  isPermission,
  isPlatformRole,
  orderCapabilities,
  type CapabilityMeta,
  type Permission,
  type PermissionGroup,
  type PermissionMatrix,
  type PlatformRole,
} from './permission-catalogue';

export {
  applyLocks,
  diffMatrix,
  hasCapability,
  lockOf,
  lockViolations,
  normalizeMatrix,
  orphanedCapabilities,
  setCapability,
  type CellLock,
  type LockViolation,
  type MatrixChange,
} from './permission-matrix';

export {
  NO_OVERRIDES,
  PATIENT_ASSIGNMENT_REPOSITORY,
  PATIENT_SELF_REPOSITORY,
  principalOf,
  PERMISSION_CACHE,
  ROLE_REPOSITORY,
  type EffectivePermissions,
  type ClinicalEmployment,
  type ClinicalReach,
  type PatientAssignmentRepository,
  type PatientSelfRepository,
  type PermissionCache,
  type PermissionOverrides,
  type Principal,
  type RoleRepository,
  type Standing,
  type StandingKind,
} from './authz.types';

export {
  AUTHENTICATED_METADATA,
  Authenticated,
  OUTSIDE_STANDING_METADATA,
  OutsideClinicalStanding,
  CAN_METADATA,
  Can,
  HospitalScope,
  HOSPITAL_SCOPE_METADATA,
  PlatformScope,
  PLATFORM_SCOPE_METADATA,
  IS_PUBLIC_KEY,
  Public,
  ROLES_METADATA,
  Roles,
} from './authz.decorators';
export { CARE_ROLE, liveCareAssignment } from './live-care-assignment';
export { AuthorizationGuard } from './authorization.guard';
export { PermissionResolver } from './permission-resolver.service';
export { PatientScopeService } from './patient-scope.service';
export {
  HOSPITAL_CONTEXT_REPOSITORY,
  HospitalContextService,
  type HospitalContextRepository,
} from './hospital-context.service';
export { PatientSelfScopeService } from './patient-self-scope.service';
export { AuthzKernelModule } from './authz.module';

export { ReauthenticationPort, type ReauthenticationVerifier } from './reauthentication.port';

export {
  ADMIN_DENIED_PHI,
  ADMIN_ONLY,
  applyServerPolicy,
  categoryOf,
  ceilingFor,
  isRoleCategory,
  type RoleCategory,
} from './authz-policy';

export { AdminScopeService, type AdminScope } from './admin-scope.service';
export {
  HospitalOperationalAccess,
  type HospitalReadFilter,
  type UnknownHospital,
} from './hospital-operational-access.service';

export { NotPhi, PhiRead, NOT_PHI_METADATA, PHI_READ_METADATA, type PhiReadSpec } from './phi-read.decorator';
export { TenantContextResolver } from './tenant-context.resolver';

export { worksAtNow } from './current-staff';
