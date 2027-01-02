/**
 * Public API — database access (RM M4).
 *
 * The generated Prisma client is deliberately not re-exported here.
 * Modules import their own model types from `generated/prisma` directly;
 * funnelling every one of ~110 model types through this barrel would
 * make it the widest import in the codebase and rebuild half the app on
 * any schema change.
 */
export { noteCommittedWrite, withoutCountingWrites } from './commit-tracking';
export { retryableWhenBusy } from './database-busy.interceptor';
export { DatabaseModule } from './database.module';
export {
  conflictingFields,
  isExclusionViolation,
  isLastPlatformAdminViolation,
  isLockNotGranted,
  isDatabaseBusy,
  isPoolExhausted,
  isRawUniqueViolation,
  isUniqueViolation,
  isCheckViolation,
  isUnknownTimezoneRefusal,
} from './prisma-errors';
export { PrismaService } from './prisma.service';
export { DATABASE_BUSY_RETRY_AFTER_SECONDS } from './database-busy.interceptor';
export {
  applySoftDeleteFilter,
  FILTERED_READ_OPERATIONS,
  ONLY_DELETED,
  type SoftDeletedClient,
  softDeletableModelsOf,
  withSoftDelete,
} from './soft-delete';
export {
  type ActorId,
  auditCreate,
  auditSoftDelete,
  auditUpdate,
  type CreateAuditColumns,
  type SoftDeleteColumns,
  type UpdateAuditColumns,
} from './audit-columns';
export { criticalNotSeen } from './late-critical-results';
export { lockHospitalRooms } from './hospital-rooms-lock';
export {
  countPatientLabOrders,
  patientLabOrderPublicIds,
  patientLabOrders,
  type PatientLabOrderStatus,
} from './patient-lab-order-status';
export { withPatientPrescribingLock } from './patient-prescribing-lock';
export { hospitalStampFor, type HospitalStamp, type StampClient } from './hospital-stamp';
export {
  currentTenantContext,
  runAsSystem,
  runAsSystemUntil,
  runAsSystemWithin,
  runInTenantScope,
  runWithTenantContext,
  setTenantContext,
  systemTransactionStatement,
  type TenantContext,
  type TenantScope,
} from './tenant-context';
export { type ScopeSwapClient, withSystemScopeStatement } from './system-scope-statement';
