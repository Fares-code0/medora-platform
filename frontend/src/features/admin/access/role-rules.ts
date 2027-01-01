import { say } from '../localized';
import { PLATFORM_ROLES, type PlatformRole } from '../permissions';

/**
 * A custom role's rules (API §15.4), restated from the server's
 * `createRoleSchema` (`backend/src/modules/users/dto/roles.schema.ts`) in its
 * own words (in the UI language), plus the 409 it answers for a code already in use. Checked
 * before sending so a refusal is never the first the user hears of a rule;
 * the server still decides.
 */

export interface RoleDraft {
  readonly code: string;
  readonly label: string;
  readonly baseRole: string;
  /** Empty until chosen; absent where the build does not ask for one. */
  readonly hospitalId?: string;
}

/** The platform roles a custom role may copy: the server refuses `admin` (multi-hospital §2.8). */
export const BASE_ROLES: readonly PlatformRole[] = PLATFORM_ROLES.filter(
  (role) => role !== 'admin',
);

export type RoleDraftErrors = Partial<Record<keyof RoleDraft, string>>;

const CODE_PATTERN = /^[a-z][a-z0-9_-]*$/i;

/** Not a role: the audit log uses this word for events nobody signed in caused. */
const RESERVED_CODE = 'system';

/** The server normalises a code rather than rejecting it for case. */
export function normalizeRoleCode(code: string): string {
  return code.trim().toLowerCase();
}

export function validateRoleDraft(
  draft: RoleDraft,
  existingCodes: readonly string[],
): RoleDraftErrors {
  const errors: RoleDraftErrors = {};
  const code = draft.code.trim();
  if (code.length < 2) errors.code = say('adminx.roles.error.codeShort');
  else if (code.length > 30) errors.code = say('adminx.roles.error.codeLong');
  else if (!CODE_PATTERN.test(code)) {
    errors.code = say('adminx.roles.error.codePattern');
  } else if (normalizeRoleCode(code) === RESERVED_CODE) {
    errors.code = say('adminx.roles.error.codeReserved');
  } else if (existingCodes.some((existing) => existing.toLowerCase() === code.toLowerCase())) {
    errors.code = say('adminx.roles.error.codeTaken', { code: normalizeRoleCode(code) });
  }

  const label = draft.label.trim();
  if (label.length < 2) errors.label = say('adminx.roles.error.labelShort');
  else if (label.length > 60) errors.label = say('adminx.roles.error.labelLong');

  // The server accepts any existing role as a template; the client offers
  // these platform roles only, because a custom role's own bundle is a copy
  // the matrix cannot show (it has no column for it).
  if (!(BASE_ROLES as readonly string[]).includes(draft.baseRole)) {
    errors.baseRole = say('adminx.roles.create.chooseBase');
  }
  if (draft.hospitalId === '') errors.hospitalId = say('adminx.roles.create.hospital');
  return errors;
}
