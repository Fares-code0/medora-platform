import type { MessageKey, TranslateFn } from '@/i18n';

import { PLATFORM_ROLE_LABEL, PLATFORM_ROLE_LABEL_KEY, type PlatformRole } from '../permissions';

/** The roles the app has a name for: the matrix's five, and patients. */
const KNOWN: Readonly<Record<string, { readonly label: string; readonly labelKey: MessageKey }>> = {
  ...Object.fromEntries(
    (Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).map((role) => [
      role,
      { label: PLATFORM_ROLE_LABEL[role], labelKey: PLATFORM_ROLE_LABEL_KEY[role] },
    ]),
  ),
  patient: { label: 'Patient', labelKey: 'adminx.role.patient' },
};

/**
 * A role's name in the UI language. The server's own label wins, except where
 * it is just the English name of a role the app can translate. `undefined`
 * for a code that neither the server nor the app names.
 */
export function roleName(
  t: TranslateFn,
  code: string,
  serverLabel?: string,
): string | undefined {
  const known = Object.hasOwn(KNOWN, code) ? KNOWN[code] : undefined;
  if (known !== undefined && (serverLabel === undefined || serverLabel === known.label)) {
    return t(known.labelKey);
  }
  return serverLabel;
}
