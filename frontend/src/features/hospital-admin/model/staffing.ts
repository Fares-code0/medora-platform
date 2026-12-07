import type { MessageKey } from '@/i18n';

/**
 * Hospital staffing, as the Hospital Admin workspace sees it (#120 Part B;
 * backend `hospitals/controllers/hospital-staffing.controller.ts`,
 * `dto/hospital-staffing.schema.ts`, `services/hospital-staffing.service.ts`).
 *
 * Only the hospital-tier routes are modelled here. A transfer between
 * hospitals and every administrator grant (`hospitals/:id/admins`,
 * `platform/admins`) are `@PlatformScope()` on the API: a Hospital Admin is
 * refused them, so this workspace offers none of them.
 */

/** One employment as `GET /doctors/{doctorId}/employments` returns it. */
export interface Employment {
  readonly id: string;
  readonly doctorId: string;
  readonly hospital: { readonly id: string; readonly name: string };
  readonly hospitalDepartmentId: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** `endedAt === null` on the server: the one employment that yields clinical context. */
  readonly active: boolean;
}

/** What every staffing write answers: the row it touched and the sessions it ended. */
export interface StaffingResult {
  readonly id: string;
  readonly hospitalId: string;
  readonly sessionsRevoked: number;
}

export interface StartEmploymentInput {
  readonly doctorId: string;
  readonly departmentId?: string;
  readonly reason: string;
}

export interface StartAffiliationInput {
  readonly staffId: string;
  readonly departmentId?: string;
  readonly reason: string;
}

export interface EndAccessInput {
  readonly reason: string;
}

/** The server's `reason`: trimmed, 12 to 500 characters (§2.6, §2.13). */
export const REASON_MIN = 12;
export const REASON_MAX = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The API's ids here are uuids; anything else is refused before a request. */
export function isUuid(value: string): boolean {
  return UUID.test(value.trim());
}

export function reasonError(reason: string): MessageKey | undefined {
  const trimmed = reason.trim();
  if (trimmed === '') return 'hospitalAdmin.form.required';
  if (trimmed.length < REASON_MIN) return 'hospitalAdmin.staffing.reasonTooShort';
  if (trimmed.length > REASON_MAX) return 'hospitalAdmin.form.tooLong';
  return undefined;
}

export function idError(value: string): MessageKey | undefined {
  if (value.trim() === '') return 'hospitalAdmin.form.required';
  return isUuid(value) ? undefined : 'hospitalAdmin.staffing.idInvalid';
}

/** A start form: who, optionally which department, and why. */
export interface StartDraft {
  readonly subjectId: string;
  readonly departmentId: string;
  readonly reason: string;
}

export const EMPTY_START_DRAFT: StartDraft = { subjectId: '', departmentId: '', reason: '' };

export function validateStart(draft: StartDraft): Readonly<Record<string, MessageKey>> {
  const found: Record<string, MessageKey> = {};
  const subject = idError(draft.subjectId);
  if (subject !== undefined) found['subjectId'] = subject;
  const reason = reasonError(draft.reason);
  if (reason !== undefined) found['reason'] = reason;
  return found;
}

/** The body the server takes: trimmed, the department only when one was chosen. */
export function startBody(draft: StartDraft): {
  readonly subjectId: string;
  readonly departmentId?: string;
  readonly reason: string;
} {
  const department = draft.departmentId.trim();
  return {
    subjectId: draft.subjectId.trim().toLowerCase(),
    ...(department === '' ? {} : { departmentId: department }),
    reason: draft.reason.trim(),
  };
}
