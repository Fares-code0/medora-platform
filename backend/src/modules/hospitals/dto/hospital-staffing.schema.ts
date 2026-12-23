import { z } from 'zod';

const uuid = z.string().uuid();
/** Every lifecycle change states why: it ends or grants access (§2.6, §2.13). */
const reason = z.string().trim().min(12).max(500);

export const startEmploymentSchema = z.object({
  doctorId: uuid,
  departmentId: uuid.optional(),
  reason,
});
export type StartEmploymentInput = z.infer<typeof startEmploymentSchema>;

export const endAccessSchema = z.object({ reason });
export type EndAccessInput = z.infer<typeof endAccessSchema>;

export const transferSchema = z.object({
  toHospitalId: uuid,
  departmentId: uuid.optional(),
  reason,
});
export type TransferInput = z.infer<typeof transferSchema>;

export const startAffiliationSchema = z.object({
  staffId: uuid,
  departmentId: uuid.optional(),
  reason,
});
export type StartAffiliationInput = z.infer<typeof startAffiliationSchema>;

/** A user by public id (`usr_…`), the identifier the admin surfaces use. */
export const grantAdminSchema = z.object({
  userId: z.string().trim().min(1).max(64),
  reason,
});
export type GrantAdminInput = z.infer<typeof grantAdminSchema>;

/* ── List queries (#200) ──────────────────────────────────────── */

/** API §0.2's `ListParams`: `page` 1-based, `pageSize` default 20, max 100. */
const listPage = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
/** `?q=` — a name search, bounded so a pathological string cannot reach the database. */
const nameSearch = z.string().trim().min(1).max(120).optional();

/** Employments and affiliations: `active` (default) hides ended records. */
export const listStaffingQuerySchema = z.object({
  ...listPage,
  status: z.enum(['active', 'ended', 'all']).default('active'),
  q: nameSearch,
});
export type ListStaffingQuery = z.infer<typeof listStaffingQuerySchema>;

/** Hospital and Platform administrators: `active` (default) hides revoked assignments and grants. */
export const listAdminsQuerySchema = z.object({
  ...listPage,
  status: z.enum(['active', 'revoked', 'all']).default('active'),
  q: nameSearch,
});
export type ListAdminsQuery = z.infer<typeof listAdminsQuerySchema>;
