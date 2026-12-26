import type { MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

/**
 * A hospital's insurance coverage (#120, WEB-14, OD-14), field for field what
 * `backend/src/modules/hospitals/services/insurance-admin.service.ts` serves.
 *
 * A coverage row names its insurer by `providerId` only; the name comes from
 * the platform's insurer list. The insurer and the plan code identify a row,
 * so the API lets neither change after creation. Dates are calendar dates
 * (`YYYY-MM-DD`), never instants.
 */

export interface Coverage {
  readonly id: string;
  readonly hospitalId: string;
  readonly providerId: string;
  readonly planCode: string;
  readonly planName: string;
  readonly active: boolean;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly createdAt: string;
}

/** An insurer on the platform list, as coverage needs it. */
export interface InsurerOption {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface CoverageQuery {
  readonly page: number;
  readonly active?: boolean;
  readonly providerId?: string;
}

/** The API's default page size. */
export const COVERAGE_PAGE_SIZE = 20;
/** Limits of `createCoverageSchema`. */
export const PLAN_CODE_MAX = 60;
export const PLAN_NAME_MAX = 120;

export interface CoverageInput {
  readonly providerId: string;
  readonly planCode: string;
  readonly planName: string;
  readonly active: boolean;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
}

export type CoverageChanges = Partial<Omit<CoverageInput, 'providerId' | 'planCode'>>;

/** The form as typed: a blank date is "no limit". */
export interface CoverageDraft {
  readonly providerId: string;
  readonly planCode: string;
  readonly planName: string;
  readonly active: boolean;
  readonly startsOn: string;
  readonly endsOn: string;
}

export type CoverageField = keyof CoverageDraft;

export const EMPTY_COVERAGE_DRAFT: CoverageDraft = {
  providerId: '',
  planCode: '',
  planName: '',
  active: true,
  startsOn: '',
  endsOn: '',
};

export function draftFromCoverage(row: Coverage): CoverageDraft {
  return {
    providerId: row.providerId,
    planCode: row.planCode,
    planName: row.planName,
    active: row.active,
    startsOn: row.startsOn ?? '',
    endsOn: row.endsOn ?? '',
  };
}

function textError(value: string, max: number): MessageKey | undefined {
  const length = value.trim().length;
  if (length === 0) return 'hospitalAdmin.form.required';
  return length > max ? 'hospitalAdmin.form.tooLong' : undefined;
}

export function validateCoverage(
  draft: CoverageDraft,
): Readonly<Partial<Record<CoverageField, MessageKey>>> {
  const errors: Partial<Record<CoverageField, MessageKey>> = {};
  if (draft.providerId === '') errors.providerId = 'hospitalAdmin.insurance.form.insurerRequired';
  const code = textError(draft.planCode, PLAN_CODE_MAX);
  if (code !== undefined) errors.planCode = code;
  const name = textError(draft.planName, PLAN_NAME_MAX);
  if (name !== undefined) errors.planName = name;
  // ISO calendar dates order as text.
  if (draft.startsOn !== '' && draft.endsOn !== '' && draft.endsOn < draft.startsOn) {
    errors.endsOn = 'hospitalAdmin.insurance.form.endBeforeStart';
  }
  return errors;
}

const dateOrNull = (value: string): string | null => (value === '' ? null : value);

export function coverageInput(draft: CoverageDraft): CoverageInput {
  return {
    providerId: draft.providerId,
    planCode: draft.planCode.trim(),
    planName: draft.planName.trim(),
    active: draft.active,
    startsOn: dateOrNull(draft.startsOn),
    endsOn: dateOrNull(draft.endsOn),
  };
}

/** Only what changed; the API refuses an empty change and either identity field. */
export function coverageChanges(row: Coverage, draft: CoverageDraft): CoverageChanges {
  const next = coverageInput(draft);
  return {
    ...(next.planName === row.planName ? {} : { planName: next.planName }),
    ...(next.active === row.active ? {} : { active: next.active }),
    ...(next.startsOn === row.startsOn ? {} : { startsOn: next.startsOn }),
    ...(next.endsOn === row.endsOn ? {} : { endsOn: next.endsOn }),
  };
}

/**
 * Whether a failed write may still have been applied: no answer, or an answer
 * that is not a refusal. The screen must not then say nothing was saved.
 */
export function outcomeUnknown(error: unknown): boolean {
  return !isApiError(error) || error.kind === 'network' || error.kind === 'server';
}

/** The plan is a duplicate, as opposed to a write that lost to another one. */
export function isConflict(error: unknown): boolean {
  return isApiError(error) && error.kind === 'conflict' && !isStale(error);
}

export function isStale(error: unknown): boolean {
  return isApiError(error) && error.code === 'stale_write';
}
