import { z } from 'zod';

import { BREAK_GLASS_IN_FORCE } from '../break-glass.policy';

/** The data categories a grant or a request may name (§2.11, §2.12). */
export const DATA_CATEGORIES = ['identity', 'records', 'labs', 'prescriptions', 'allergies'] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];

const categories = z
  .array(z.enum(DATA_CATEGORIES))
  .min(1, 'Name at least one category')
  .max(DATA_CATEGORIES.length)
  .transform((list) => [...new Set(list)]);
const reason = z.string().trim().min(12, 'State the reason (at least 12 characters)').max(1000);
const patientId = z.string().trim().min(1).max(40);

/**
 * Exceptional Access keeps its pre-Round-3 bounds (duration 1..1440, default
 * 60, reason of 12 trimmed characters); an Emergency Override carries the
 * owner-approved rules (ADR-059): at most 30 minutes (default 30; renewal is a
 * new request) and a reason of at least 12 NON-WHITESPACE characters (the
 * database guard trigger enforces the same, per kind, on INSERT).
 */
export const requestExceptionalAccessSchema = z
  .object({
    kind: z.enum(['EXCEPTIONAL', 'EMERGENCY']),
    patientId,
    hospitalId: z.string().uuid(),
    categories,
    reason,
    durationMinutes: z
      .number()
      .int()
      .min(BREAK_GLASS_IN_FORCE.minDurationMinutes)
      .max(BREAK_GLASS_IN_FORCE.maxDurationMinutes)
      .optional(),
    /** Re-authentication: the requester's current password. */
    password: z.string().min(1).max(256),
  })
  .superRefine((value, context) => {
    if (value.kind !== 'EMERGENCY') return;
    if (
      value.durationMinutes !== undefined &&
      value.durationMinutes > BREAK_GLASS_IN_FORCE.emergencyMaxDurationMinutes
    ) {
      context.addIssue({
        code: 'custom',
        path: ['durationMinutes'],
        message: `An Emergency Override lasts at most ${BREAK_GLASS_IN_FORCE.emergencyMaxDurationMinutes} minutes`,
      });
    }
    // Unicode spaces and zero-width characters do not count (the database strips the same set).
    if (
      value.reason.replace(/[\s\u0085\u200B-\u200D\u2060\uFEFF]/g, '').length <
      BREAK_GLASS_IN_FORCE.minReasonNonWhitespaceChars
    ) {
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: `State the reason (at least ${BREAK_GLASS_IN_FORCE.minReasonNonWhitespaceChars} non-space characters)`,
      });
    }
  })
  .transform((value) => ({
    ...value,
    durationMinutes:
      value.durationMinutes ??
      (value.kind === 'EMERGENCY'
        ? BREAK_GLASS_IN_FORCE.emergencyDefaultDurationMinutes
        : BREAK_GLASS_IN_FORCE.defaultDurationMinutes),
  }));
export type RequestExceptionalAccessInput = z.infer<typeof requestExceptionalAccessSchema>;

export const decisionSchema = z.object({ note: z.string().trim().max(1000).optional() });
export type DecisionInput = z.infer<typeof decisionSchema>;

/**
 * An approver may only narrow (XH-01, D1): keep a subset of the requested
 * categories, and end the window earlier than the requested duration. Both
 * optional; omitted, the request is approved as asked. The service checks
 * subset and bound against the grant.
 */
const endsAt = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));

export const approveExceptionalAccessSchema = decisionSchema.extend({
  categories: categories.optional(),
  endsAt: endsAt.optional(),
});
export type ApproveExceptionalAccessInput = z.infer<typeof approveExceptionalAccessSchema>;

/** API §0's common list parameters: `page` 1-based, `pageSize` default 20, max 100. */
export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** The target Hospital Admin's grant queue (XH-05; BG3 `review`). */
export const grantQueueQuerySchema = listQuerySchema.extend({
  view: z.enum(['pending', 'active', 'review']).default('pending'),
});
export type GrantQueueQuery = z.infer<typeof grantQueueQuerySchema>;

export const requestQueueQuerySchema = listQuerySchema.extend({
  view: z.enum(['pending', 'approved']).default('pending'),
});
export type RequestQueueQuery = z.infer<typeof requestQueueQuerySchema>;

export const reviewSchema = z.object({
  outcome: z.enum(['JUSTIFIED', 'UNJUSTIFIED']),
  note: z.string().trim().max(1000).optional(),
});
export type ReviewInput = z.infer<typeof reviewSchema>;

export const categoryQuerySchema = z.object({ category: z.enum(DATA_CATEGORIES) });
export type CategoryQuery = z.infer<typeof categoryQuerySchema>;

export const createInformationRequestSchema = z.object({
  patientId,
  targetHospitalId: z.string().uuid(),
  items: categories,
  reason,
});
export type CreateInformationRequestInput = z.infer<typeof createInformationRequestSchema>;

export const approveInformationRequestSchema = z.object({
  approvedItems: categories,
  /** Time-bound sharing (§2.12): at most 30 days. */
  shareDays: z.number().int().min(1).max(30).default(7),
  /** Optional earlier end inside `shareDays` (XH-01: narrowing only). */
  endsAt: endsAt.optional(),
  note: z.string().trim().max(1000).optional(),
});
export type ApproveInformationRequestInput = z.infer<typeof approveInformationRequestSchema>;
